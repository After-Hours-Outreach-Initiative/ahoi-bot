import { WorkerEntrypoint } from "cloudflare:workers";
import { Hono, type Context } from "hono";
import type { BotApi as BotApiContract } from "../../src/contract";
import { allPatrols, change, getChannel, type MockEnv } from "./api";
import { page } from "./page";

/** Same interface the real website exports, backed by fake data. */
export class BotApi
  extends WorkerEntrypoint<MockEnv>
  implements BotApiContract
{
  getChannel() {
    return getChannel(this.env);
  }
  join(patrolId: string, discordUserId: string) {
    return this.#change("join", patrolId, discordUserId);
  }
  leave(patrolId: string, discordUserId: string) {
    return this.#change("leave", patrolId, discordUserId);
  }
  async #change(
    action: "join" | "leave",
    patrolId: string,
    discordUserId: string,
  ) {
    const result = await change(this.env, action, patrolId, discordUserId);
    console.log(JSON.stringify({ rpc: action, patrolId, result }));
    return result;
  }
}

type C = Context<{ Bindings: MockEnv }>;
const app = new Hono<{ Bindings: MockEnv }>();

/** Ask the local bot to refresh the channel now. Fine if it isn't running. */
function notifyBot(c: C) {
  c.executionCtx.waitUntil(
    c.env.BOT.patrolsChanged().catch((error: unknown) =>
      console.warn(
        `Bot not reachable (is \`pnpm dev:mock\` running?): ${error}`,
      ),
    ),
  );
}

const hour = 3_600_000;
const day = 24 * hour;
const fakeNames = [
  "Ashe H.",
  "Ivan Z.",
  "Vince C.",
  "Noor A.",
  "Sam O.",
  "Lee P.",
];
const int = (value: unknown, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : fallback;
};
const text = (value: unknown) =>
  String(value ?? "")
    .trim()
    .slice(0, 200);

app.get("/", async (c) => {
  const [patrols, members] = await Promise.all([
    allPatrols(c.env),
    c.env.DB.prepare("SELECT * FROM mock_member ORDER BY name").all<{
      discord_id: string;
      name: string;
      kind: string;
      access: string;
    }>(),
  ]);
  return c.html(page(patrols, members.results));
});

const insertEvent = `INSERT INTO mock_event
  (id, title, starts_at, ends_at, meeting_point, spots, min_medic, min_new, max_new)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

app.post("/events", async (c) => {
  const form = await c.req.parseBody();
  const id = crypto.randomUUID().slice(0, 8);
  const startsAt = int(form.starts_at, Date.now() + day);
  await c.env.DB.prepare(insertEvent)
    .bind(
      id,
      text(form.title) || null,
      startsAt,
      startsAt + 3 * hour,
      text(form.meeting_point) || "Oppenheimer Park",
      Math.max(1, int(form.spots, 12)),
      int(form.min_medic, 2),
      int(form.min_new, 2),
      int(form.max_new, 4),
    )
    .run();
  notifyBot(c);
  return c.redirect(`/#event-${id}`);
});

app.post("/events/samples", async (c) => {
  const tonight = new Date();
  tonight.setUTCHours(5, 0, 0, 0); // 9 PM Pacific
  const base = tonight.getTime() + day;
  // One that has ended, then more than fit, so ending one brings in the next.
  for (const [title, startsAt, place, spots] of [
    [null, base - 3 * day, "Victory Square", 12],
    [null, base, "Oppenheimer Park", 12],
    ["Small patrol", base + 2 * day, "Victory Square", 2],
    ["Winter patrol", base + 7 * day, "Oppenheimer Park", 12],
    [null, base + 9 * day, "Main Street Library", 12],
  ] as const)
    await c.env.DB.prepare(insertEvent)
      .bind(
        crypto.randomUUID().slice(0, 8),
        title,
        startsAt,
        startsAt + 3 * hour,
        place,
        spots,
        spots > 2 ? 2 : 0,
        spots > 2 ? 2 : 0,
        spots > 2 ? 4 : 1,
      )
      .run();
  notifyBot(c);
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
          `UPDATE mock_event SET title = ?, ends_at = ends_at - starts_at + ?2, starts_at = ?2,
          meeting_point = ?, spots = ?, min_medic = ?, min_new = ?, max_new = ? WHERE id = ?`,
        )
        .bind(
          text(form.title) || null,
          int(form.starts_at, Date.now()),
          text(form.meeting_point) || "Meeting point",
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
    // Move the times so the patrol is in each state right now.
    case "start-now":
    case "pass-cutoff":
    case "end-now": {
      const [startedAgo, left] = {
        "start-now": [60_000, 3 * hour],
        "pass-cutoff": [hour, 2 * hour],
        "end-now": [3 * hour, -60_000],
      }[form.action];
      await db
        .prepare(
          "UPDATE mock_event SET starts_at = ?, ends_at = ?, cutoff_minutes = 30 WHERE id = ?",
        )
        .bind(Date.now() - startedAgo!, Date.now() + left!, id)
        .run();
      break;
    }
    case "add-fake": {
      const kind = ["medic", "new"].includes(String(form.kind))
        ? String(form.kind)
        : "regular";
      // Fake signups bypass capacity on purpose, like an organizer can.
      await db
        .prepare(
          "INSERT INTO mock_signup (event_id, person, kind, name, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .bind(
          id,
          `fake:${crypto.randomUUID()}`,
          kind,
          fakeNames[Math.floor(Math.random() * fakeNames.length)],
          Date.now(),
        )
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
  notifyBot(c);
  return c.redirect(`/#event-${id}`);
});

app.post("/sync-all", (c) => {
  notifyBot(c);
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
      text(form.name) || "Test V.",
      ["medic", "new"].includes(String(form.kind))
        ? String(form.kind)
        : "regular",
      ["not_approved", "signed_out", "inactive"].includes(String(form.access))
        ? String(form.access)
        : "ok",
    )
    .run();
  notifyBot(c);
  return c.redirect("/#members");
});

app.post("/members/:id/delete", async (c) => {
  await c.env.DB.prepare("DELETE FROM mock_member WHERE discord_id = ?")
    .bind(c.req.param("id"))
    .run();
  return c.redirect("/#members");
});

export default app;
