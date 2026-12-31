import {
  ComponentType,
  InteractionResponseType,
  InteractionType,
  MessageFlags,
  type APIInteraction,
} from "discord-api-types/v10";
import { decodeButton } from "../discord/components";
import { verifyDiscordSignature } from "../discord/verify";
import type { BotEnv } from "../env";
import { requestSync } from "../sync/channel";
import { signupReply } from "./replies";
import { ephemeral, finishLater } from "./respond";

/**
 * POST /interactions. Verifies the signature over the raw body (REQUIRED),
 * answers PING, ignores other servers, and dispatches button clicks.
 */
export async function handleInteraction(
  request: Request,
  env: BotEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
): Promise<Response> {
  const rawBody = await request.text();
  const valid = await verifyDiscordSignature(
    env.DISCORD_PUBLIC_KEY,
    request.headers.get("X-Signature-Ed25519"),
    request.headers.get("X-Signature-Timestamp"),
    rawBody,
  );
  if (!valid) return new Response("Invalid request signature", { status: 401 });

  const interaction = JSON.parse(rawBody) as APIInteraction;

  if (interaction.type === InteractionType.Ping)
    return Response.json({ type: InteractionResponseType.Pong });

  if (interaction.guild_id !== env.DISCORD_GUILD_ID)
    return ephemeral("This bot only works in the After Hours Outreach server.");

  if (
    interaction.type !== InteractionType.MessageComponent ||
    interaction.data.component_type !== ComponentType.Button
  )
    return ephemeral("That isn't supported.");

  // Discord signs this ID, so it can't be faked. Usernames are never trusted.
  const userId = interaction.member?.user.id ?? interaction.user?.id;
  if (!userId) return ephemeral("That isn't supported.");

  const button = decodeButton(interaction.data.custom_id);
  if (button.kind === "outdated") {
    ctx.waitUntil(requestSync(env));
    return ephemeral("This button is outdated. The post will refresh shortly.");
  }
  if (button.kind === "invalid") return ephemeral("That isn't supported.");

  const { action, patrolId } = button;
  const log = { action, patrolId, discordUserId: userId };
  finishLater(env, ctx, interaction.token, log, async () => {
    const result = await env.WEBSITE[action](patrolId, userId);
    console.log(JSON.stringify({ ...log, result: result.status }));
    if (!accountProblems.has(result.status)) await requestSync(env);
    return signupReply(action, patrolId, result);
  });
  // Discord needs an answer within 3 seconds, so acknowledge first. A button in
  // a private reply updates that reply; one on a post gets a new private reply.
  return Response.json(
    (interaction.message.flags ?? 0) & MessageFlags.Ephemeral
      ? { type: InteractionResponseType.DeferredMessageUpdate }
      : {
          type: InteractionResponseType.DeferredChannelMessageWithSource,
          data: { flags: MessageFlags.Ephemeral },
        },
  );
}

/** Results that say nothing about the patrol, so its post can't be stale. */
const accountProblems = new Set<string>([
  "not_linked",
  "sign_in_required",
  "not_allowed",
]);
