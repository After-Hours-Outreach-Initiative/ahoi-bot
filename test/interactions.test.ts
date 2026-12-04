import {
  ComponentType,
  InteractionResponseType,
  InteractionType,
  MessageFlags,
} from "discord-api-types/v10";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BotApi } from "../src/contract";
import { handleInteraction } from "../src/interactions/router";
import { fakeDiscord, fakeQueue, fakeWebsite, testEnv } from "./helpers";

const hex = (buffer: ArrayBuffer) =>
  [...new Uint8Array(buffer)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
  "sign",
  "verify",
])) as CryptoKeyPair;
const publicKey = hex(
  (await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer,
);

const GUILD = "200000000000000000";
const USER = "400000000000000000";

async function signed(body: unknown, tamper = false) {
  const raw = JSON.stringify(body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = hex(
    await crypto.subtle.sign(
      { name: "Ed25519" },
      keys.privateKey,
      new TextEncoder().encode(timestamp + raw),
    ),
  );
  return new Request("https://bot.example/interactions", {
    method: "POST",
    headers: {
      "X-Signature-Ed25519": signature,
      "X-Signature-Timestamp": timestamp,
    },
    body: tamper ? raw.replace("}", ',"x":1}') : raw,
  });
}

const click = (customId: string, guildId = GUILD) => ({
  type: InteractionType.MessageComponent,
  token: "interaction-token",
  guild_id: guildId,
  member: { user: { id: USER, username: "tester" } },
  data: { component_type: ComponentType.Button, custom_id: customId },
});

async function run(
  body: unknown,
  website: Partial<BotApi> = {},
  tamper = false,
) {
  const { queue, sent } = fakeQueue();
  const env = testEnv({
    DISCORD_PUBLIC_KEY: publicKey,
    WEBSITE: fakeWebsite(website),
    SYNC_QUEUE: queue,
  });
  const pending: Promise<unknown>[] = [];
  const discord = fakeDiscord();
  const response = await handleInteraction(await signed(body, tamper), env, {
    waitUntil: (p) => void pending.push(p),
  });
  await Promise.all(pending);
  const json = response.status === 200 ? await response.json<any>() : undefined;
  return { response, json, discord, sent, website: env.WEBSITE };
}

afterEach(() => vi.restoreAllMocks());

describe("interactions", () => {
  it("rejects a bad signature with 401", async () => {
    const { response } = await run({ type: InteractionType.Ping }, {}, true);
    expect(response.status).toBe(401);
  });

  it("answers PING with PONG", async () => {
    const { json } = await run({ type: InteractionType.Ping });
    expect(json).toEqual({ type: InteractionResponseType.Pong });
  });

  it("ignores other servers", async () => {
    const { json, website } = await run(
      click("v1:join:evt_1", "999999999999999999"),
    );
    expect(json.data.content).toMatch(
      /only works in the After Hours Outreach server/,
    );
    expect(website.join).not.toHaveBeenCalled();
  });

  it("joins: defers privately, calls the website, edits the reply, refreshes the post", async () => {
    const { json, discord, sent, website } = await run(click("v1:join:evt_1"));
    expect(json).toEqual({
      type: InteractionResponseType.DeferredChannelMessageWithSource,
      data: { flags: MessageFlags.Ephemeral },
    });
    expect(website.join).toHaveBeenCalledWith("evt_1", USER);
    expect(discord).toHaveLength(1);
    expect(discord[0]!.method).toBe("PATCH");
    expect(discord[0]!.path).toBe(
      "/webhooks/100000000000000000/interaction-token/messages/@original",
    );
    expect(discord[0]!.auth).toBeNull();
    expect(discord[0]!.body.content).toMatch(/You're signed up/);
    expect(sent).toEqual([{ eventId: "evt_1" }]);
  });

  it.each([
    ["already_joined", /already signed up/],
    ["full", /full/],
    ["closed", /closed/],
    ["not_allowed", /can't sign up/],
    ["not_found", /no longer exists/],
  ] as const)(
    "join %s → a matching reply, no refresh",
    async (status, text) => {
      const { discord, sent } = await run(click("v1:join:evt_1"), {
        join: async () => ({ status }),
      });
      expect(discord[0]!.body.content).toMatch(text);
      expect(sent).toEqual([]);
    },
  );

  it("shows the website's reason when it gives one", async () => {
    const { discord } = await run(click("v1:join:evt_1"), {
      join: async () => ({
        status: "not_allowed",
        message: "Your application is awaiting organizer approval.",
      }),
    });
    expect(discord[0]!.body.content).toBe(
      "Your application is awaiting organizer approval.",
    );
  });

  it("not linked → Connect Discord button", async () => {
    const { discord } = await run(click("v1:join:evt_1"), {
      join: async () => ({
        status: "not_linked",
        url: "https://site.example/link",
      }),
    });
    const button = discord[0]!.body.components[0].components[0];
    expect(button).toMatchObject({
      label: "Connect Discord",
      url: "https://site.example/link",
    });
  });

  it("replaces the thinking reply with an error if the website throws", async () => {
    const { discord } = await run(click("v1:join:evt_1"), {
      join: async () => {
        throw new Error("down");
      },
    });
    expect(discord[0]!.body.content).toMatch(/Something went wrong/);
  });

  it("leave asks first, privately, without calling the website", async () => {
    const { json, website } = await run(click("v1:leave:evt_1"));
    expect(json.type).toBe(InteractionResponseType.ChannelMessageWithSource);
    expect(json.data.flags).toBe(MessageFlags.Ephemeral);
    expect(
      json.data.components[0].components.map((b: any) => b.custom_id),
    ).toEqual(["v1:leave-confirm:evt_1", "v1:cancel"]);
    expect(website.leave).not.toHaveBeenCalled();
  });

  it("leave confirm → website leave, result replaces the question without buttons", async () => {
    const { json, discord, sent, website } = await run(
      click("v1:leave-confirm:evt_1"),
    );
    expect(json).toEqual({
      type: InteractionResponseType.DeferredMessageUpdate,
    });
    expect(website.leave).toHaveBeenCalledWith("evt_1", USER);
    expect(discord[0]!.body).toMatchObject({
      content: "You've left this patrol.",
      components: [],
    });
    expect(sent).toEqual([{ eventId: "evt_1" }]);
  });

  it("cancel → no changes", async () => {
    const { json, website } = await run(click("v1:cancel"));
    expect(json).toEqual({
      type: InteractionResponseType.UpdateMessage,
      data: { content: "No changes made.", components: [] },
    });
    expect(website.leave).not.toHaveBeenCalled();
  });

  it("outdated buttons say so and refresh the post", async () => {
    const { json, sent } = await run(click("v0:join:evt_1"));
    expect(json.data.content).toMatch(/outdated/);
    expect(sent).toEqual([{ eventId: "evt_1" }]);
  });
});
