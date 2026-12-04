import type {
  BotEvent,
  EventStatus,
  JoinResult,
  LeaveResult,
} from "../../src/contract";

/** Fake website rules, loosely matching the real site's reserved spots. */

export interface MockEnv {
  DB: D1Database;
  MOCK_URL: string;
  BOT: Fetcher & {
    eventChanged(eventId: string, reason: string): Promise<void>;
  };
}

export interface MockEventRow {
  id: string;
  title: string | null;
  starts_at: number;
  meeting_point: string;
  meeting_point_url: string | null;
  spots: number;
  min_medic: number;
  min_new: number;
  max_new: number;
  open: number;
  hidden: number;
  cancelled: number;
  confirmed: number;
  medics: number;
  newcomers: number;
}

export const eventSelect = `SELECT e.*,
  (SELECT count(*) FROM mock_signup s WHERE s.event_id = e.id) AS confirmed,
  (SELECT count(*) FROM mock_signup s WHERE s.event_id = e.id AND s.kind = 'medic') AS medics,
  (SELECT count(*) FROM mock_signup s WHERE s.event_id = e.id AND s.kind = 'new') AS newcomers
  FROM mock_event e`;

const ENDED_VISIBLE_MS = 2 * 86_400_000;

export function status(row: MockEventRow, now = Date.now()): EventStatus {
  if (row.cancelled) return "cancelled";
  if (row.starts_at <= now) return "ended";
  if (!row.open) return "closed";
  if (row.confirmed >= row.spots) return "full";
  return "open";
}

export function toBotEvent(env: MockEnv, row: MockEventRow): BotEvent {
  return {
    id: row.id,
    title: row.title || undefined,
    startsAt: new Date(row.starts_at).toISOString(),
    location: {
      name: row.meeting_point,
      url: row.meeting_point_url || undefined,
    },
    capacity: row.spots,
    signupCount: row.confirmed,
    groups: [
      { label: "Medics", filled: row.medics, capacity: row.min_medic },
      { label: "New volunteers", filled: row.newcomers, capacity: row.max_new },
    ],
    status: status(row),
    url: `${env.MOCK_URL}/#event-${row.id}`,
  };
}

export function findEvent(db: D1Database, id: string) {
  return db
    .prepare(`${eventSelect} WHERE e.id = ?`)
    .bind(id)
    .first<MockEventRow>();
}

export async function listEvents(env: MockEnv) {
  const { results } = await env.DB.prepare(
    `${eventSelect} WHERE e.hidden = 0 AND e.starts_at > ? ORDER BY e.starts_at`,
  )
    .bind(Date.now() - ENDED_VISIBLE_MS)
    .all<MockEventRow>();
  return results.map((row) => toBotEvent(env, row));
}

export async function getEvent(env: MockEnv, id: string) {
  const row = await findEvent(env.DB, id);
  return row && !row.hidden ? toBotEvent(env, row) : null;
}

type Member = { discord_id: string; kind: string; access: string };

async function member(env: MockEnv, discordUserId: string) {
  return env.DB.prepare("SELECT * FROM mock_member WHERE discord_id = ?")
    .bind(discordUserId)
    .first<Member>();
}

/** Shared checks for join and leave, in the order the real site applies them. */
async function access(env: MockEnv, discordUserId: string) {
  const who = await member(env, discordUserId);
  if (!who)
    return {
      result: {
        status: "not_linked" as const,
        url: `${env.MOCK_URL}/link?discord=${encodeURIComponent(discordUserId)}`,
      },
    };
  if (who.access === "signed_out")
    return {
      result: {
        status: "sign_in_required" as const,
        message:
          "You haven't signed in to the website for a while. Sign in, then try again.",
        url: env.MOCK_URL,
      },
    };
  return { who };
}

export async function join(
  env: MockEnv,
  eventId: string,
  discordUserId: string,
): Promise<JoinResult> {
  const row = await findEvent(env.DB, eventId);
  if (!row || row.hidden) return { status: "not_found" };
  const checked = await access(env, discordUserId);
  if (!checked.who) return checked.result;
  if (checked.who.access === "not_approved")
    return {
      status: "not_allowed",
      message: "Your application is awaiting organizer approval.",
    };
  const state = status(row);
  if (state === "cancelled" || state === "ended" || state === "closed")
    return { status: "closed" };

  // One atomic statement: capacity is checked and the signup inserted together.
  const kind = checked.who.kind;
  const inserted = await env.DB.prepare(
    `INSERT INTO mock_signup (event_id, person, kind)
    SELECT e.id, ?1, ?2 FROM mock_event e,
      (SELECT count(*) AS c, coalesce(sum(kind = 'medic'), 0) AS m,
        coalesce(sum(kind = 'new'), 0) AS n FROM mock_signup WHERE event_id = ?3) s
    WHERE e.id = ?3 AND CASE ?2
      WHEN 'medic' THEN e.spots - s.c - max(0, e.min_new - s.n) > 0
      WHEN 'new' THEN s.n < e.max_new AND e.spots - s.c - max(0, e.min_medic - s.m) > 0
      ELSE e.spots - s.c - max(0, e.min_medic - s.m) - max(0, e.min_new - s.n) > 0 END
    ON CONFLICT DO NOTHING`,
  )
    .bind(discordUserId, kind, eventId)
    .run();
  if (inserted.meta.changes) return { status: "joined" };

  const already = await env.DB.prepare(
    "SELECT 1 FROM mock_signup WHERE event_id = ? AND person = ?",
  )
    .bind(eventId, discordUserId)
    .first();
  if (already) return { status: "already_joined" };
  const fresh = (await findEvent(env.DB, eventId))!;
  if (fresh.confirmed < fresh.spots)
    return {
      status: "full",
      message:
        kind === "new"
          ? "The spots for new volunteers are taken."
          : "The remaining spots are held for medics and new volunteers.",
    };
  return { status: "full" };
}

export async function leave(
  env: MockEnv,
  eventId: string,
  discordUserId: string,
): Promise<LeaveResult> {
  const row = await findEvent(env.DB, eventId);
  if (!row || row.hidden) return { status: "not_found" };
  const checked = await access(env, discordUserId);
  if (!checked.who) return checked.result;
  if (row.starts_at <= Date.now())
    return {
      status: "locked",
      message: "This patrol has already started. Please contact an organizer.",
    };
  const removed = await env.DB.prepare(
    "DELETE FROM mock_signup WHERE event_id = ? AND person = ?",
  )
    .bind(eventId, discordUserId)
    .run();
  return { status: removed.meta.changes ? "left" : "not_joined" };
}
