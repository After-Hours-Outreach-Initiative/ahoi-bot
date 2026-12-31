import type {
  ChannelPatrol,
  HeldGroup,
  PatrolChannel,
  PatrolState,
  PatrolSummary,
  SignupResult,
} from "../../src/contract";

/** Fake website rules, matching the real site's closely enough to demo. */

export interface MockEnv {
  DB: D1Database;
  MOCK_URL: string;
  BOT: Fetcher & { patrolsChanged(): Promise<void> };
}

export interface MockEventRow {
  id: string;
  title: string | null;
  starts_at: number;
  ends_at: number;
  cutoff_minutes: number;
  meeting_point: string;
  spots: number;
  min_medic: number;
  min_new: number;
  max_new: number;
  open: number;
  hidden: number;
  cancelled: number;
}

interface Signup {
  event_id: string;
  person: string;
  kind: string;
  name: string;
}

export type MockPatrol = MockEventRow & { shown: ChannelPatrol };

export function state(row: MockEventRow, now = Date.now()): PatrolState {
  if (row.cancelled) return "cancelled";
  if (row.ends_at <= now) return "previous";
  if (row.starts_at + row.cutoff_minutes * 60_000 <= now) return "started";
  return row.open ? "open" : "scheduled";
}

function toPatrol(
  env: MockEnv,
  row: MockEventRow,
  signups: Signup[],
): ChannelPatrol {
  const medics = signups.filter(({ kind }) => kind === "medic").length;
  const fresh = signups.filter(({ kind }) => kind === "new").length;
  const medicsHeld = Math.max(0, row.min_medic - medics);
  const newHeld = Math.max(0, row.min_new - fresh);
  const left = row.spots - signups.length;
  const heldFor: HeldGroup[] = [];
  if (left > 0 && left <= medicsHeld + newHeld) {
    if (medicsHeld) heldFor.push("medics");
    if (newHeld) heldFor.push("new_volunteers");
  }
  return {
    id: row.id,
    title: row.title || "Patrol",
    startsAt: new Date(row.starts_at).toISOString(),
    endsAt: new Date(row.ends_at).toISOString(),
    location: row.meeting_point,
    url: `${env.MOCK_URL}/#event-${row.id}`,
    state: state(row),
    signedUp: signups.length,
    spots: row.spots,
    medics: { signedUp: medics, min: row.min_medic },
    newVolunteers: { signedUp: fresh, max: row.max_new },
    heldFor,
    people: row.cancelled
      ? []
      : signups.map(({ name, kind }) => ({ name, medic: kind === "medic" })),
  };
}

/** Every mock patrol, hidden ones too, oldest first. */
export async function allPatrols(env: MockEnv): Promise<MockPatrol[]> {
  const [events, signups] = await Promise.all([
    env.DB.prepare(
      "SELECT * FROM mock_event ORDER BY starts_at, id",
    ).all<MockEventRow>(),
    env.DB.prepare(
      "SELECT * FROM mock_signup ORDER BY created_at, rowid",
    ).all<Signup>(),
  ]);
  return events.results.map((row) => ({
    ...row,
    shown: toPatrol(
      env,
      row,
      signups.results.filter(({ event_id }) => event_id === row.id),
    ),
  }));
}

/** The same selection as the real site: three current, one previous, and
 * cancelled ones until their original start. */
export async function getChannel(env: MockEnv): Promise<PatrolChannel> {
  const visible = (await allPatrols(env)).filter(({ hidden }) => !hidden);
  const previous = visible
    .filter(({ shown }) => shown.state === "previous")
    .sort((a, b) => a.ends_at - b.ends_at)
    .slice(-1);
  const current = visible
    .filter(({ shown }) =>
      ["open", "scheduled", "started"].includes(shown.state),
    )
    .slice(0, 3);
  const cancelled = visible.filter(
    (row) => row.cancelled && row.starts_at > Date.now(),
  );
  return {
    patrols: [...previous, ...current, ...cancelled]
      .sort((a, b) => a.starts_at - b.starts_at || (a.id < b.id ? -1 : 1))
      .map(({ shown }) => shown),
  };
}

async function summary(
  env: MockEnv,
  id: string,
): Promise<PatrolSummary | undefined> {
  const row = (await allPatrols(env)).find((patrol) => patrol.id === id);
  if (!row || row.hidden) return undefined;
  const { people: _people, ...rest } = row.shown;
  return rest;
}

type Member = {
  discord_id: string;
  name: string;
  kind: string;
  access: string;
};

const signedUp = (env: MockEnv, eventId: string, person: string) =>
  env.DB.prepare("SELECT 1 FROM mock_signup WHERE event_id = ? AND person = ?")
    .bind(eventId, person)
    .first();

export async function change(
  env: MockEnv,
  action: "join" | "leave",
  eventId: string,
  discordUserId: string,
): Promise<SignupResult> {
  const patrol = await summary(env, eventId);
  if (!patrol) return { status: "not_found" };
  const who = await env.DB.prepare(
    "SELECT * FROM mock_member WHERE discord_id = ?",
  )
    .bind(discordUserId)
    .first<Member>();
  if (!who)
    return {
      status: "not_linked",
      patrol,
      url: `${env.MOCK_URL}/link?discord=${encodeURIComponent(discordUserId)}`,
    };
  if (who.access === "signed_out")
    return { status: "sign_in_required", patrol, url: env.MOCK_URL };
  if (who.access !== "ok")
    return {
      status: "not_allowed",
      patrol,
      message:
        who.access === "inactive"
          ? "Your volunteer account is inactive. Contact an organizer at info@example.org."
          : "Your application is awaiting organizer approval.",
    };
  if (
    patrol.state !== "open" &&
    !(action === "leave" && patrol.state === "scheduled")
  )
    return { status: "closed", patrol };

  if (action === "leave") {
    const removed = await env.DB.prepare(
      "DELETE FROM mock_signup WHERE event_id = ? AND person = ?",
    )
      .bind(eventId, discordUserId)
      .run();
    return {
      status: removed.meta.changes ? "left" : "not_joined",
      patrol: await summary(env, eventId),
    };
  }

  if (await signedUp(env, eventId, discordUserId))
    return { status: "already_joined", patrol };
  // One atomic statement: capacity is checked and the signup inserted together.
  const inserted = await env.DB.prepare(
    `INSERT INTO mock_signup (event_id, person, kind, name, created_at)
    SELECT e.id, ?1, ?2, ?4, ?5 FROM mock_event e,
      (SELECT count(*) AS c, coalesce(sum(kind = 'medic'), 0) AS m,
        coalesce(sum(kind = 'new'), 0) AS n FROM mock_signup WHERE event_id = ?3) s
    WHERE e.id = ?3 AND CASE ?2
      WHEN 'medic' THEN e.spots - s.c - max(0, e.min_new - s.n) > 0
      WHEN 'new' THEN s.n < e.max_new AND e.spots - s.c - max(0, e.min_medic - s.m) > 0
      ELSE e.spots - s.c - max(0, e.min_medic - s.m) - max(0, e.min_new - s.n) > 0 END
    ON CONFLICT DO NOTHING`,
  )
    .bind(discordUserId, who.kind, eventId, who.name, Date.now())
    .run();
  const current = (await summary(env, eventId))!;
  if (inserted.meta.changes) return { status: "joined", patrol: current };
  if (await signedUp(env, eventId, discordUserId))
    return { status: "already_joined", patrol: current };
  if (current.signedUp >= current.spots)
    return { status: "full", patrol: current };
  if (
    who.kind === "new" &&
    current.newVolunteers.signedUp >= current.newVolunteers.max
  )
    return { status: "new_volunteers_full", patrol: current };
  return { status: "held", patrol: current };
}
