import { WorkerEntrypoint } from "cloudflare:workers";
import { Hono, type Context } from "hono";
import type { BotApi as BotApiContract } from "../../src/contract";
import {
  eventSelect,
  getEvent,
  join,
  leave,
  listEvents,
  status,
  type MockEnv,
  type MockEventRow,
} from "./api";
import { page } from "./page";

/** Same interface the real website exports, backed by fake data. */
export class BotApi
  extends WorkerEntrypoint<MockEnv>
  implements BotApiContract
{
  getEvent(eventId: string) {
    return getEvent(this.env, eventId);
  }
  listEvents() {
    return listEvents(this.env);
  }
  async join(eventId: string, discordUserId: string) {
    const result = await join(this.env, eventId, discordUserId);
    console.log(
      JSON.stringify({ rpc: "join", eventId, discordUserId, result }),
    );
    return result;
  }
  async leave(eventId: string, discordUserId: string) {
    const result = await leave(this.env, eventId, discordUserId);
    console.log(
      JSON.stringify({ rpc: "leave", eventId, discordUserId, result }),
    );
    return result;
  }
}

type C = Context<{ Bindings: MockEnv }>;
const app = new Hono<{ Bindings: MockEnv }>();

/** Ask the local bot to refresh a post now. Fine if the bot isn't running. */
function notifyBot(c: C, eventId: string) {
  c.executionCtx.waitUntil(
    c.env.BOT.eventChanged(eventId, "updated").catch((error: unknown) =>
      console.warn(
        `Bot not reachable (is \`pnpm dev:mock\` running?): ${error}`,
      ),
    ),
  );
}

const int = (value: unknown, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : fallback;
};
const text = (value: unknown) =>
  String(value ?? "")
    .trim()
    .slice(0, 200);

app.get("/", async (c) => {
  const [events, members] = await Promise.all([
    c.env.DB.prepare(`${eventSelect} ORDER BY e.starts_at`).all<MockEventRow>(),
    c.env.DB.prepare("SELECT * FROM mock_member ORDER BY name").all<{
      discord_id: string;
      name: string;
      kind: string;
      access: string;
    }>(),
  ]);
  return c.html(
    page(
      events.results.map((row) => ({ ...row, state: status(row) })),
      members.results,
    ),
  );
});

app.post("/events", async (c) => {
  const form = await c.req.parseBody();
  const id = crypto.randomUUID().slice(0, 8);
  await c.env.DB.prepare(
    `INSERT INTO mock_event (id, title, starts_at, meeting_point, meeting_point_url, spots, min_medic, min_new, max_new)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      text(form.title) || null,
      int(form.starts_at, Date.now() + 86_400_000),
      text(form.meeting_point) || "Main Street Library",
      text(form.meeting_point_url) || null,
      Math.max(1, int(form.spots, 8)),
      int(form.min_medic, 2),
      int(form.min_new, 2),
      int(form.max_new, 4),
    )
    .run();
  notifyBot(c, id);
  return c.redirect(`/#event-${id}`);
});

app.post("/events/samples", async (c) => {
  const day = 86_400_000;
  const tonight = new Date();
  tonight.setUTCHours(5, 0, 0, 0); // 9 PM Pacific
  const base = tonight.getTime() + day;
  const samples = [
    [null, base, "Main Street Library", 8],
    [null, base + 2 * day, "Victory Square", 2],
    ["Patrol + orientation", base + 7 * day, "Oppenheimer Park", 12],
  ] as const;
  for (const [title, startsAt, place, spots] of samples) {
    const id = crypto.randomUUID().slice(0, 8);
    await c.env.DB.prepare(
      `INSERT INTO mock_event (id, title, starts_at, meeting_point, spots, min_medic, min_new, max_new)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        id,
        title,
        startsAt,
        place,
        spots,
        spots > 2 ? 2 : 0,
        spots > 2 ? 2 : 0,
        spots > 2 ? 4 : 1,
      )
      .run();
    notifyBot(c, id);
  }
  return c.redirect("/");
});

app.post("/events/:id", async (c) => {
  const id = c.req.param("id");
  const form = await c.req.parseBody();
  const db = c.env.DB;
  switch (form.action) {
    case "save":
      await db
        .prepare(
          `UPDATE mock_event SET title = ?, starts_at = ?, meeting_point = ?, meeting_point_url = ?,
          spots = ?, min_medic = ?, min_new = ?, max_new = ? WHERE id = ?`,
        )
        .bind(
          text(form.title) || null,
          int(form.starts_at, Date.now()),
          text(form.meeting_point) || "Meeting point",
          text(form.meeting_point_url) || null,
          Math.max(1, int(form.spots, 1)),
          int(form.min_medic),
          int(form.min_new),
          int(form.max_new),
          id,
        )
        .run();
      break;
    case "toggle-open":
    case "toggle-cancelled":
    case "toggle-hidden": {
      const column = String(form.action).slice("toggle-".length);
      await db
        .prepare(`UPDATE mock_event SET ${column} = 1 - ${column} WHERE id = ?`)
        .bind(id)
        .run();
      break;
    }
    case "end-now":
      await db
        .prepare("UPDATE mock_event SET starts_at = ? WHERE id = ?")
        .bind(Date.now() - 60_000, id)
        .run();
      break;
    case "add-fake": {
      const kind = ["medic", "new"].includes(String(form.kind))
        ? String(form.kind)
        : "regular";
      // Fake signups bypass capacity on purpose, to set up "full" quickly.
      await db
        .prepare(
          "INSERT INTO mock_signup (event_id, person, kind) VALUES (?, ?, ?)",
        )
        .bind(id, `fake:${crypto.randomUUID()}`, kind)
        .run();
      break;
    }
    case "remove-fake":
      await db
        .prepare(
          `DELETE FROM mock_signup WHERE rowid = (SELECT rowid FROM mock_signup
          WHERE event_id = ? AND person LIKE 'fake:%' LIMIT 1)`,
        )
        .bind(id)
        .run();
      break;
    case "delete":
      await db.prepare("DELETE FROM mock_event WHERE id = ?").bind(id).run();
      break;
  }
  notifyBot(c, id);
  return c.redirect(`/#event-${id}`);
});

app.post("/sync-all", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT id FROM mock_event").all<{
    id: string;
  }>();
  for (const { id } of results) notifyBot(c, id);
  return c.redirect("/");
});

/** Where the bot's "Connect Discord" button points. Stands in for the real link flow. */
app.get("/link", (c) => {
  const discordId = text(c.req.query("discord"));
  return c.html(page([], [], discordId));
});

app.post("/members", async (c) => {
  const form = await c.req.parseBody();
  const discordId = text(form.discord_id);
  if (!/^\d{17,20}$/.test(discordId))
    return c.text("Discord user IDs are 17–20 digits.", 400);
  await c.env.DB.prepare(
    `INSERT INTO mock_member (discord_id, name, kind, access) VALUES (?, ?, ?, ?)
    ON CONFLICT(discord_id) DO UPDATE SET name = excluded.name, kind = excluded.kind, access = excluded.access`,
  )
    .bind(
      discordId,
      text(form.name) || "Test volunteer",
      ["medic", "new"].includes(String(form.kind))
        ? String(form.kind)
        : "regular",
      ["not_approved", "signed_out"].includes(String(form.access))
        ? String(form.access)
        : "ok",
    )
    .run();
  return c.redirect("/#members");
});

app.post("/members/:id/delete", async (c) => {
  await c.env.DB.prepare("DELETE FROM mock_member WHERE discord_id = ?")
    .bind(c.req.param("id"))
    .run();
  return c.redirect("/#members");
});

export default app;
