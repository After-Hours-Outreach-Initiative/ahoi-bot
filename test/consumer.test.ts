import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncMessage } from "../src/contract";
import { consumeSyncBatch, syncEvent } from "../src/sync/consumer";
import { reconcile } from "../src/sync/reconcile";
import { getRow } from "../src/sync/store";
import {
  fakeDiscord,
  fakeQueue,
  fakeWebsite,
  sampleEvent,
  testEnv,
} from "./helpers";

const CHANNEL = "300000000000000000";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM event_messages").run();
});
afterEach(() => vi.restoreAllMocks());

describe("syncEvent", () => {
  it("posts a new event and stores the message ID", async () => {
    const discord = fakeDiscord();
    expect(await syncEvent(testEnv(), "evt_1")).toBe("posted");
    expect(discord).toHaveLength(1);
    expect(discord[0]).toMatchObject({
      method: "POST",
      path: `/channels/${CHANNEL}/messages`,
      auth: "Bot test-bot-token",
    });
    expect(discord[0]!.body.allowed_mentions).toEqual({ parse: [] });
    expect(await getRow(env.DB, "evt_1")).toMatchObject({
      message_id: "msg_1",
      retired: 0,
    });
  });

  it("does nothing when the post is already current", async () => {
    fakeDiscord();
    await syncEvent(testEnv(), "evt_1");
    const discord = fakeDiscord();
    expect(await syncEvent(testEnv(), "evt_1")).toBe("unchanged");
    expect(discord).toHaveLength(0);
  });

  it("edits the post when the event changed", async () => {
    fakeDiscord();
    await syncEvent(testEnv(), "evt_1");
    const discord = fakeDiscord();
    const website = fakeWebsite({
      getEvent: async () => sampleEvent({ signupCount: 8 }),
    });
    expect(await syncEvent(testEnv({ WEBSITE: website }), "evt_1")).toBe(
      "edited",
    );
    expect(discord[0]).toMatchObject({
      method: "PATCH",
      path: `/channels/${CHANNEL}/messages/msg_1`,
    });
  });

  it("re-posts when someone deleted the post by hand", async () => {
    fakeDiscord();
    await syncEvent(testEnv(), "evt_1");
    const discord = fakeDiscord((call) =>
      call.method === "PATCH"
        ? Response.json({ message: "Unknown Message" }, { status: 404 })
        : undefined,
    );
    const website = fakeWebsite({
      getEvent: async () => sampleEvent({ signupCount: 8 }),
    });
    expect(await syncEvent(testEnv({ WEBSITE: website }), "evt_1")).toBe(
      "reposted",
    );
    expect(discord.map((c) => c.method)).toEqual(["PATCH", "POST"]);
    expect((await getRow(env.DB, "evt_1"))!.message_id).toBe("msg_1");
  });

  it("deletes the post when the website no longer has the event", async () => {
    fakeDiscord();
    await syncEvent(testEnv(), "evt_1");
    const discord = fakeDiscord();
    const website = fakeWebsite({ getEvent: async () => null });
    expect(await syncEvent(testEnv({ WEBSITE: website }), "evt_1")).toBe(
      "deleted",
    );
    expect(discord[0]).toMatchObject({
      method: "DELETE",
      path: `/channels/${CHANNEL}/messages/msg_1`,
    });
    expect(await getRow(env.DB, "evt_1")).toBeNull();
  });

  it("posts fresh in a new channel after go-live", async () => {
    fakeDiscord();
    await syncEvent(testEnv(), "evt_1");
    const discord = fakeDiscord();
    const result = await syncEvent(
      testEnv({ DISCORD_EVENTS_CHANNEL_ID: "500000000000000000" }),
      "evt_1",
    );
    expect(result).toBe("posted");
    expect(discord[0]!.path).toBe("/channels/500000000000000000/messages");
  });
});

describe("consumeSyncBatch", () => {
  function batch(...ids: string[]) {
    const messages = ids.map((eventId, i) => ({
      id: `m${i}`,
      body: { eventId },
      ack: vi.fn(),
      retry: vi.fn(),
    }));
    return {
      messages,
      batch: { messages } as unknown as MessageBatch<SyncMessage>,
    };
  }

  it("dedupes events within a batch", async () => {
    const discord = fakeDiscord();
    const { messages, batch: b } = batch("evt_1", "evt_1", "evt_1");
    await consumeSyncBatch(b, testEnv());
    expect(discord).toHaveLength(1);
    for (const m of messages) expect(m.ack).toHaveBeenCalled();
  });

  it("retries after Discord's retry_after on 429, and holds the rest of the batch", async () => {
    fakeDiscord(() =>
      Response.json(
        { retry_after: 2.4, message: "rate limited" },
        { status: 429 },
      ),
    );
    const website = fakeWebsite({
      getEvent: vi.fn(async (id: string) => sampleEvent({ id })),
    });
    const { messages, batch: b } = batch("evt_1", "evt_2");
    await consumeSyncBatch(b, testEnv({ WEBSITE: website }));
    for (const m of messages)
      expect(m.retry).toHaveBeenCalledWith({ delaySeconds: 3 });
    expect(website.getEvent).toHaveBeenCalledTimes(1);
  });

  it("retries after 10 seconds on server errors", async () => {
    fakeDiscord(() => new Response("oops", { status: 502 }));
    const { messages, batch: b } = batch("evt_1");
    await consumeSyncBatch(b, testEnv());
    expect(messages[0]!.retry).toHaveBeenCalledWith({ delaySeconds: 10 });
  });
});

describe("reconcile", () => {
  it("queues new and changed events only, and retires dropped ones once", async () => {
    fakeDiscord();
    await syncEvent(testEnv(), "evt_1"); // already current
    const old = fakeWebsite({
      getEvent: async () => sampleEvent({ id: "evt_old" }),
    });
    await syncEvent(testEnv({ WEBSITE: old }), "evt_old"); // will drop out of the list

    const { queue, sent } = fakeQueue();
    const website = fakeWebsite({
      listEvents: async () => [sampleEvent(), sampleEvent({ id: "evt_new" })],
    });
    expect(
      await reconcile(testEnv({ WEBSITE: website, SYNC_QUEUE: queue })),
    ).toEqual({
      listed: 2,
      queued: 2,
    });
    expect(sent).toEqual([
      { eventId: "evt_new" },
      { eventId: "evt_old", retire: true },
    ]);

    // After the retiring sync, the dropped event is left alone.
    await syncEvent(testEnv({ WEBSITE: old }), "evt_old", true);
    sent.length = 0;
    await reconcile(testEnv({ WEBSITE: website, SYNC_QUEUE: queue }));
    expect(sent).toEqual([{ eventId: "evt_new" }]);
  });
});
