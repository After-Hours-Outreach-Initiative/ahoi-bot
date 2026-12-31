import {
  ComponentType,
  InteractionResponseType,
  InteractionType,
  MessageFlags,
} from "discord-api-types/v10";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BotApi, PatrolState, SignupResult } from "../src/contract";
import { handleInteraction } from "../src/interactions/router";
import {
  fakeDiscord,
  fakeQueue,
  fakeWebsite,
  sampleSummary,
  testEnv,
} from "./helpers";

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

const click = (customId: string, guildId = GUILD, flags = 0) => ({
  type: InteractionType.MessageComponent,
  token: "interaction-token",
  guild_id: guildId,
  member: { user: { id: USER, username: "tester" } },
  message: { flags },
  data: { component_type: ComponentType.Button, custom_id: customId },
});

async function run(
  body: unknown,
  website: Partial<BotApi> = {},
  tamper = false,
  overrides: Record<string, unknown> = {},
) {
  const { queue, sent } = fakeQueue();
  const env = testEnv({
    DISCORD_PUBLIC_KEY: publicKey,
    WEBSITE: fakeWebsite(website),
    SYNC_QUEUE: queue,
    ...overrides,
  });
  const pending: Promise<unknown>[] = [];
  const discord = fakeDiscord();
  const response = await handleInteraction(await signed(body, tamper), env, {
    waitUntil: (p) => void pending.push(p),
  });
  await Promise.all(pending);
  const json = response.status === 200 ? await response.json<any>() : undefined;
  return { response, json, discord: discord.calls, sent, website: env.WEBSITE };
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

  const reply = async (
    action: "join" | "leave",
    result: SignupResult,
    flags = 0,
  ) => {
    const ran = await run(click(`v1:${action}:evt_1`, GUILD, flags), {
      [action]: async () => result,
    });
    expect(ran.discord).toHaveLength(1);
    const body = ran.discord[0]!.body;
    expect(body.allowed_mentions).toEqual({ parse: [] });
    return {
      ...ran,
      body,
      buttons: (body.components[0]?.components ?? []) as {
        label: string;
        custom_id?: string;
        url?: string;
      }[],
    };
  };
  const patrol = sampleSummary();
  const named = "**Patrol** · <t:1798437600:F> · Oppenheimer Park";

  it("joins: defers privately, calls the website, edits the reply, refreshes the channel", async () => {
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
    expect(discord[0]!.body.content).toBe(
      `✅ You're signed up. See you there!\n${named}`,
    );
    expect(sent).toEqual([{ sync: true }]);
  });

  it("leaves at once, and buttons in a private reply update that reply", async () => {
    const { json, website } = await run(
      click("v1:leave:evt_1", GUILD, MessageFlags.Ephemeral),
    );
    expect(json).toEqual({
      type: InteractionResponseType.DeferredMessageUpdate,
    });
    expect(website.leave).toHaveBeenCalledWith("evt_1", USER);
  });

  it.each([
    ["join", "joined", /You're signed up/, "Leave"],
    ["join", "already_joined", /already signed up/, "Leave"],
    ["leave", "left", /No worries, thanks for letting us know!/, "Join"],
    ["leave", "not_joined", /You're not on this patrol/, "Join"],
  ] as const)(
    "%s → %s offers the opposite",
    async (action, status, text, label) => {
      const { body, buttons, sent } = await reply(action, { status, patrol });
      expect(body.content).toMatch(text);
      expect(body.content).toContain(named);
      expect(buttons).toMatchObject([
        { label, custom_id: `v1:${label.toLowerCase()}:evt_1` },
      ]);
      expect(sent).toEqual([{ sync: true }]);
    },
  );

  it("explains every kind of full patrol with the website's current numbers", async () => {
    const say = async (result: SignupResult) =>
      (await reply("join", result)).body.content.split("\n")[0];
    expect(
      await say({
        status: "full",
        patrol: sampleSummary({ signedUp: 12 }),
      }),
    ).toBe("This patrol is full (12 / 12).");
    expect(
      await say({ status: "full", patrol, message: "This event is full." }),
    ).toBe("This event is full.");
    expect(
      await say({
        status: "new_volunteers_full",
        patrol: sampleSummary({ newVolunteers: { signedUp: 4, max: 4 } }),
      }),
    ).toBe(
      "All 4 new volunteer spots on this patrol are taken. Try another upcoming patrol.",
    );
    expect(
      await say({
        status: "held",
        patrol: sampleSummary({ heldFor: ["medics"] }),
      }),
    ).toBe("The remaining spots are held for medics.");
    expect(
      await say({
        status: "held",
        patrol: sampleSummary({ heldFor: ["new_volunteers"] }),
      }),
    ).toBe("The remaining spots are held for new volunteers.");
    expect(
      await say({ status: "held", patrol, message: "Held for others." }),
    ).toBe("Held for others.");
  });

  it.each([
    ["join", "scheduled", /aren't open/],
    ["join", "started", /already started/],
    ["join", "previous", /has ended/],
    ["join", "cancelled", /was cancelled/],
    ["leave", "started", /too late to leave.*contact an organizer/],
    ["leave", "previous", /has ended/],
    ["leave", "cancelled", /nothing to leave/],
  ] as ["join" | "leave", PatrolState, RegExp][])(
    "%s on a %s patrol gives the reason and refreshes the channel",
    async (action, state, text) => {
      const { body, buttons, sent } = await reply(action, {
        status: "closed",
        patrol: sampleSummary({ state }),
      });
      expect(body.content).toMatch(text);
      expect(buttons).toEqual([]);
      expect(sent).toEqual([{ sync: true }]);
    },
  );

  it("links people who need to connect or log in, without refreshing", async () => {
    const connect = await reply("join", {
      status: "not_linked",
      patrol,
      url: "https://site.example/link",
    });
    expect(connect.buttons).toMatchObject([
      { label: "Connect your AHOI account", url: "https://site.example/link" },
    ]);
    const login = await reply("leave", {
      status: "sign_in_required",
      patrol,
      url: "https://site.example/in",
    });
    expect(login.body.content).toMatch(
      /^Your AHOI login has expired\. Log in, then click again\./,
    );
    expect(login.buttons).toMatchObject([
      { label: "Log in", url: "https://site.example/in" },
    ]);
    expect([...connect.sent, ...login.sent]).toEqual([]);
  });

  it("shows the website's reason for any other refusal, even an unknown one", async () => {
    for (const status of ["not_allowed", "something_new"]) {
      const { body } = await reply("join", {
        status: status as SignupResult["status"],
        patrol,
        message: "Your account is inactive. Contact info@example.org.",
      });
      expect(body.content).toMatch(/^Your account is inactive\. Contact info@/);
    }
    expect((await reply("join", { status: "not_found" })).body.content).toMatch(
      /no longer exists/,
    );
  });

  it("says nothing was confirmed if the website fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { discord } = await run(click("v1:join:evt_1"), {
      join: async () => {
        throw new Error("down");
      },
    });
    expect(discord[0]!.body.content).toMatch(/nothing was confirmed/);
    expect(discord[0]!.body.components[0].components[0].url).toBe(
      "https://afterhoursoutreach.ca/events",
    );
  });

  it("still confirms a signup when the refresh request fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { discord } = await run(click("v1:join:evt_1"), {}, false, {
      SYNC_QUEUE: {
        send: async () => {
          throw new Error("queue down");
        },
      },
    });
    expect(discord[0]!.body.content).toMatch(/You're signed up/);
  });

  it("outdated buttons say so and refresh the channel", async () => {
    const { json, sent, website } = await run(click("v1:leave-confirm:evt_1"));
    expect(json.data.content).toMatch(/outdated/);
    expect(sent).toEqual([{ sync: true }]);
    expect(website.leave).not.toHaveBeenCalled();
  });

  it("answers nobody before a server is configured", async () => {
    const { json, website } = await run(click("v1:join:evt_1"), {}, false, {
      DISCORD_GUILD_ID: "",
    });
    expect(json.data.content).toMatch(/only works in/);
    expect(website.join).not.toHaveBeenCalled();
  });
});
