import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelPatrol, PatrolChannel } from "../src/contract";
import { consumeSyncBatch, syncChannel } from "../src/sync/channel";
import { takeLease } from "../src/sync/store";
import {
  BOT,
  fakeDiscord,
  fakeWebsite,
  messageId,
  samplePatrol,
  testEnv,
  type DiscordCall,
} from "./helpers";

const day = 86_400_000;
const start = Date.parse("2026-12-28T06:00:00Z");
const patrol = (
  id: string,
  days: number,
  overrides: Partial<ChannelPatrol> = {},
) =>
  samplePatrol({
    id,
    title: id,
    startsAt: new Date(start + days * day).toISOString(),
    ...overrides,
  });

function setup(respond?: (call: DiscordCall) => Response | undefined) {
  let patrols: ChannelPatrol[] = [];
  let fail = false;
  const discord = fakeDiscord(respond);
  const bot = testEnv({
    WEBSITE: fakeWebsite({
      getChannel: async () => {
        if (fail) throw new Error("website down");
        return { patrols };
      },
    }),
  });
  const show = (...next: ChannelPatrol[]) => {
    fail = false;
    patrols = next;
    return syncChannel(bot);
  };
  return {
    discord,
    bot,
    show,
    goDown: () => void (fail = true),
    names: () =>
      discord.titles().map((title) =>
        title!
          .replace(/\(<[^>]*>\)|[*[\]~]/g, "")
          .replace("Previous patrol: ", "previous ")
          .replace("CANCELLED: ", "cancelled "),
      ),
  };
}

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => {}));
afterEach(async () => {
  vi.restoreAllMocks();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM channel_post"),
    env.DB.prepare(
      "UPDATE sync_state SET lease = NULL, lease_until = 0, not_before = 0",
    ),
  ]);
});

describe("syncChannel", () => {
  it("posts in date order, then changes nothing until something changes", async () => {
    const { discord, show, names } = setup();
    const all = [patrol("a", 1), patrol("b", 2), patrol("c", 3)];
    expect(await show(...all)).toMatchObject({ result: "done", posted: 3 });
    expect(names()).toEqual(["a", "b", "c"]);
    const writes = discord.writes().length;
    expect(await show(...all)).toEqual({
      result: "done",
      posted: 0,
      edited: 0,
      deleted: 0,
    });
    expect(discord.writes()).toHaveLength(writes);
    await show(all[0]!, patrol("b", 2, { signedUp: 4 }), all[2]!);
    expect(discord.writes()).toHaveLength(writes + 1);
    expect(discord.writes().at(-1)).toMatchObject({
      method: "PATCH",
      body: { allowed_mentions: { parse: [] } },
    });
  });

  it("rolls over: ended becomes previous, the old previous goes, the next is posted", async () => {
    const { discord, show, names } = setup();
    await show(
      patrol("z", 0, { state: "previous" }),
      patrol("a", 1),
      patrol("b", 2),
      patrol("c", 3),
    );
    const kept = discord.messages.slice(1).map(({ id }) => id);
    await show(
      patrol("a", 1, { state: "previous" }),
      patrol("b", 2),
      patrol("c", 3),
      patrol("d", 4),
    );
    expect(names()).toEqual(["previous a", "b", "c", "d"]);
    expect(discord.messages.slice(0, 3).map(({ id }) => id)).toEqual(kept);
    expect(discord.messages[0]!.body.components).toEqual([]);
  });

  it("reposts later patrols when an earlier one is added or a date moves", async () => {
    const { discord, show, names } = setup();
    await show(patrol("a", 1), patrol("c", 3), patrol("d", 4));
    const first = discord.messages[0]!.id;
    await show(patrol("a", 1), patrol("b", 2), patrol("c", 3));
    expect(names()).toEqual(["a", "b", "c"]);
    expect(discord.messages[0]!.id).toBe(first);
    await show(patrol("b", 2), patrol("c", 3), patrol("a", 5));
    expect(names()).toEqual(["b", "c", "a"]);
  });

  it("marks a posted patrol cancelled until its start, and never posts one that wasn't", async () => {
    const { show, names } = setup();
    await show(patrol("a", 1), patrol("b", 2));
    const cancelled = (id: string, days: number) =>
      patrol(id, days, { state: "cancelled", people: [] });
    await show(cancelled("a", 1), patrol("b", 2), cancelled("x", 3));
    expect(names()).toEqual(["cancelled a", "b"]);
    await show(patrol("a", 1), patrol("b", 2)); // Restored.
    expect(names()).toEqual(["a", "b"]);
    await show(cancelled("a", 1), patrol("b", 2));
    await show(patrol("b", 2));
    expect(names()).toEqual(["b"]);
  });

  it("leaves the channel alone when the website or Discord can't be read", async () => {
    let unreadable = false;
    const { discord, bot, show, goDown, names } = setup((call) =>
      unreadable && call.method === "GET"
        ? Response.json({ message: "Missing Access" }, { status: 403 })
        : undefined,
    );
    await show(patrol("a", 1), patrol("b", 2));
    const writes = discord.writes().length;
    goDown();
    await expect(syncChannel(bot)).rejects.toThrow("website down");
    unreadable = true;
    await expect(show()).rejects.toThrow("Missing Access");
    unreadable = false;
    for (const broken of [
      null,
      {},
      { patrols: [{}] },
      { patrols: [patrol("a", 1), patrol("a", 1)] },
    ])
      await expect(
        syncChannel({
          ...bot,
          WEBSITE: fakeWebsite({
            getChannel: async () => broken as unknown as PatrolChannel,
          }),
        } as typeof bot),
      ).rejects.toThrow("invalid channel");
    expect(discord.writes()).toHaveLength(writes);
    expect(names()).toEqual(["a", "b"]);
    // A real empty answer does clear it.
    await show();
    expect(names()).toEqual([]);
  });

  it("puts back posts deleted by hand, in order", async () => {
    const { discord, show, names } = setup();
    const all = [patrol("a", 1), patrol("b", 2), patrol("c", 3)];
    await show(...all);
    discord.messages.splice(1, 1);
    await show(...all);
    expect(names()).toEqual(["a", "b", "c"]);
  });

  it("does not post twice when a run dies between posting and saving", async () => {
    const { discord, bot, show, names } = setup();
    await show(patrol("a", 1));
    const real = bot.DB;
    // The save after posting fails, as if the Worker had been stopped.
    const dying = {
      ...bot,
      WEBSITE: fakeWebsite({
        getChannel: async () => ({ patrols: [patrol("a", 1), patrol("b", 2)] }),
      }),
      DB: {
        prepare: (sql: string) => {
          if (sql.includes("posting_since = NULL")) throw new Error("stopped");
          return real.prepare(sql);
        },
      },
    } as unknown as typeof bot;
    await expect(syncChannel(dying)).rejects.toThrow("stopped");
    expect(names()).toEqual(["a", "b"]);
    const { id } = discord.messages[1]!;
    await show(patrol("a", 1), patrol("b", 2), patrol("c", 3));
    expect(names()).toEqual(["a", "b", "c"]);
    expect(discord.messages[1]!.id).toBe(id);
  });

  it("recovers when posting itself failed, and never touches other messages", async () => {
    let refuse = true;
    const { discord, show, names } = setup((call) =>
      refuse && call.method === "POST"
        ? Response.json({ message: "Internal" }, { status: 500 })
        : undefined,
    );
    const others = [
      { id: messageId(Date.now() - day), author: { id: BOT } },
      { id: messageId(), author: { id: "999999999999999999" } },
    ].map((message) => ({ ...message, body: { content: "other" } }));
    discord.messages.push(...others);
    await expect(show(patrol("a", 1))).rejects.toThrow("500");
    refuse = false;
    await show(patrol("a", 1));
    expect(names()).toEqual(["other", "other", "a"]);
    await show();
    expect(names()).toEqual(["other", "other"]);
  });

  it("starts fresh in a newly configured channel without touching the old one", async () => {
    const { discord, bot, show } = setup();
    await show(patrol("a", 1));
    discord.calls.length = 0;
    const other = "300000000000000009";
    await syncChannel({ ...bot, DISCORD_EVENTS_CHANNEL_ID: other });
    expect(discord.writes().map(({ method, path }) => [method, path])).toEqual([
      ["POST", `/channels/${other}/messages`],
    ]);
  });

  it("does nothing at all until a channel is configured", async () => {
    const { discord, bot } = setup();
    const website = fakeWebsite();
    expect(
      await syncChannel({
        ...bot,
        WEBSITE: website,
        DISCORD_EVENTS_CHANNEL_ID: "",
      } as typeof bot),
    ).toEqual({ result: "idle" });
    expect(discord.calls).toEqual([]);
    expect(website.getChannel).not.toHaveBeenCalled();
  });

  it("runs one at a time, and a dead run's lease expires", async () => {
    const { discord, bot, show, names } = setup();
    const [first, second] = await Promise.all([
      show(patrol("a", 1)),
      syncChannel(bot),
    ]);
    expect([first.result, second.result].sort()).toEqual(["busy", "done"]);
    expect(names()).toHaveLength(1);
    expect((await takeLease(env.DB)).lease).toBeTruthy();
    discord.calls.length = 0;
    expect(await syncChannel(bot)).toMatchObject({ result: "busy" });
    expect(discord.calls).toEqual([]);
    await env.DB.prepare("UPDATE sync_state SET lease_until = 1").run();
    expect(await syncChannel(bot)).toMatchObject({ result: "done" });
  });

  it("waits as long as Discord asks, then finishes the rest", async () => {
    let limited = false;
    const { discord, bot, show, names } = setup((call) => {
      if (!limited || call.method !== "POST") return;
      return Response.json(
        { message: "rate limited", retry_after: 2.5 },
        { status: 429 },
      );
    });
    await show(patrol("a", 1));
    limited = true;
    expect(await show(patrol("a", 1), patrol("b", 2))).toEqual({
      result: "rate_limited",
      retryMs: 2500,
    });
    discord.calls.length = 0;
    expect(await syncChannel(bot)).toMatchObject({ result: "busy" });
    expect(discord.calls).toEqual([]);
    limited = false;
    await env.DB.prepare("UPDATE sync_state SET not_before = 0").run();
    await syncChannel(bot);
    expect(names()).toEqual(["a", "b"]);
  });
});

describe("consumeSyncBatch", () => {
  const batch = () => ({ ackAll: vi.fn(), retryAll: vi.fn() });
  const consume = (
    b: ReturnType<typeof batch>,
    bot: ReturnType<typeof testEnv>,
  ) =>
    consumeSyncBatch(
      b as unknown as Parameters<typeof consumeSyncBatch>[0],
      bot,
    );

  it("syncs once per batch, retries only waits, and leaves failures to the next minute", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const { bot, goDown } = setup();
    const done = batch();
    await consume(done, bot);
    expect(done.ackAll).toHaveBeenCalledOnce();
    expect(done.retryAll).not.toHaveBeenCalled();
    goDown();
    const failed = batch();
    await consume(failed, bot);
    expect(failed.ackAll).toHaveBeenCalledOnce();
    await takeLease(env.DB);
    const waiting = batch();
    await consume(waiting, bot);
    expect(waiting.ackAll).not.toHaveBeenCalled();
    expect(waiting.retryAll).toHaveBeenCalledWith({
      delaySeconds: expect.any(Number),
    });
  });
});
