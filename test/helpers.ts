import { env } from "cloudflare:workers";
import { vi } from "vitest";
import type { BotApi, BotEvent, SyncMessage } from "../src/contract";
import type { BotEnv } from "../src/env";
import fixture from "./fixtures/event.json";

export const sampleEvent = (overrides: Partial<BotEvent> = {}): BotEvent => ({
  ...(fixture as BotEvent),
  ...overrides,
});

/** A plain-object BotApi. Override any method per test. */
export function fakeWebsite(overrides: Partial<BotApi> = {}): BotApi {
  return {
    getEvent: vi.fn(async () => sampleEvent()),
    listEvents: vi.fn(async () => [sampleEvent()]),
    join: vi.fn(async () => ({ status: "joined" as const })),
    leave: vi.fn(async () => ({ status: "left" as const })),
    ...overrides,
  };
}

export function fakeQueue() {
  const sent: SyncMessage[] = [];
  return {
    sent,
    queue: {
      send: vi.fn(async (body: SyncMessage) => void sent.push(body)),
      sendBatch: vi.fn(async (batch: Iterable<{ body: SyncMessage }>) => {
        for (const m of batch) sent.push(m.body);
      }),
    },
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

/** Replace fetch with a fake Discord. `respond` picks the response per call. */
export function fakeDiscord(
  respond: (call: DiscordCall) => Response | undefined = () => undefined,
) {
  const calls: DiscordCall[] = [];
  let nextId = 1;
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
    if (call.method === "POST" && call.path.endsWith("/messages"))
      return Response.json({ id: `msg_${nextId++}` });
    return new Response(null, { status: 204 });
  });
  return calls;
}
