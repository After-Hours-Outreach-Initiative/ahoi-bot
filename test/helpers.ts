import { env } from "cloudflare:workers";
import { vi } from "vitest";
import type { BotApi, ChannelPatrol, PatrolSummary } from "../src/contract";
import type { BotEnv, SyncMessage } from "../src/env";

export const CHANNEL = "300000000000000000";
export const BOT = "100000000000000000";

export const samplePatrol = (
  overrides: Partial<ChannelPatrol> = {},
): ChannelPatrol => ({
  id: "evt_1",
  title: "Patrol",
  startsAt: "2026-12-28T06:00:00.000Z",
  endsAt: "2026-12-28T09:00:00.000Z",
  location: "Oppenheimer Park",
  url: "https://afterhoursoutreach.ca/events",
  state: "open",
  signedUp: 3,
  spots: 12,
  medics: { signedUp: 1, min: 2 },
  newVolunteers: { signedUp: 0, max: 4 },
  heldFor: [],
  people: [
    { name: "Vince C.", medic: false },
    { name: "Ashe H.", medic: false },
    { name: "Ivan Z.", medic: true },
  ],
  ...overrides,
});

export const sampleSummary = (
  overrides: Partial<PatrolSummary> = {},
): PatrolSummary => {
  const { people: _people, ...summary } = samplePatrol(overrides);
  return summary;
};

/** A plain-object BotApi. Override any method per test. */
export function fakeWebsite(overrides: Partial<BotApi> = {}): BotApi {
  return {
    getChannel: vi.fn(async () => ({ patrols: [samplePatrol()] })),
    join: vi.fn(async () => ({
      status: "joined" as const,
      patrol: sampleSummary(),
    })),
    leave: vi.fn(async () => ({
      status: "left" as const,
      patrol: sampleSummary(),
    })),
    ...overrides,
  };
}

export function fakeQueue() {
  const sent: SyncMessage[] = [];
  return {
    sent,
    queue: { send: vi.fn(async (body: SyncMessage) => void sent.push(body)) },
  };
}

export function testEnv(
  overrides: Partial<Record<keyof BotEnv, unknown>> = {},
): BotEnv {
  return { ...env, WEBSITE: fakeWebsite(), ...overrides } as unknown as BotEnv;
}

export interface DiscordCall {
  method: string;
  path: string;
  body: any;
  auth: string | null;
}

export interface FakeMessage {
  id: string;
  author: { id: string };
  body: any;
  nonce?: string;
}

let sequence = 0n;
/** Message IDs carry their creation time and always increase, like Discord's. */
export const messageId = (at = Date.now()) =>
  String(((BigInt(at) - 1_420_070_400_000n) << 22n) + ++sequence);

/**
 * Replace fetch with a fake Discord holding one channel. `respond` can answer
 * a call itself, for example with an error.
 */
export function fakeDiscord(
  respond: (call: DiscordCall) => Response | undefined = () => undefined,
) {
  const calls: DiscordCall[] = [];
  const messages: FakeMessage[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : (input as Request).url,
    );
    const call: DiscordCall = {
      method: init?.method ?? "GET",
      path: url.pathname.replace("/api/v10", ""),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get("Authorization"),
    };
    calls.push(call);
    const custom = respond(call);
    if (custom) return custom;
    const [, channel, id] =
      call.path.match(/^\/channels\/(\d+)\/messages(?:\/(\d+))?$/) ?? [];
    if (!channel) return new Response(null, { status: 204 });
    if (call.method === "GET")
      return Response.json(
        messages
          .slice(-Number(url.searchParams.get("limit")))
          .reverse()
          .map(({ id, author }) => ({ id, author })),
      );
    if (call.method === "POST") {
      const { nonce, enforce_nonce, ...body } = call.body;
      let message = messages.find((m) => enforce_nonce && m.nonce === nonce);
      if (!message) {
        message = { id: messageId(), author: { id: BOT }, body, nonce };
        messages.push(message);
      }
      return Response.json({ id: message.id });
    }
    const index = messages.findIndex((message) => message.id === id);
    if (index < 0)
      return Response.json({ message: "Unknown Message" }, { status: 404 });
    if (call.method === "DELETE") messages.splice(index, 1);
    else messages[index]!.body = call.body;
    return new Response(null, { status: 204 });
  });
  return {
    calls,
    messages,
    /** Calls that change something. */
    writes: () => calls.filter(({ method }) => method !== "GET"),
    /** First line of each post, oldest first. */
    titles: () =>
      messages.map(({ body }) => String(body.content).split("\n")[0]),
  };
}
