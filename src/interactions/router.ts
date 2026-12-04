import {
  ComponentType,
  InteractionResponseType,
  InteractionType,
  type APIInteraction,
} from "discord-api-types/v10";
import { decodeButton } from "../discord/components";
import { verifyDiscordSignature } from "../discord/verify";
import type { BotEnv } from "../env";
import { handleJoin } from "./join";
import { handleCancel, handleLeaveConfirm, handleLeavePrompt } from "./leave";
import { ephemeral } from "./respond";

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
    return ephemeral({
      content: "This bot only works in the After Hours Outreach server.",
    });

  if (
    interaction.type !== InteractionType.MessageComponent ||
    interaction.data.component_type !== ComponentType.Button
  )
    return ephemeral({ content: "That isn't supported." });

  // Discord signs this ID, so it can't be faked. Usernames are never trusted.
  const userId = interaction.member?.user.id ?? interaction.user?.id;
  if (!userId) return ephemeral({ content: "That isn't supported." });

  const button = decodeButton(interaction.data.custom_id);
  if (button.kind === "outdated") {
    if (button.eventId)
      ctx.waitUntil(env.SYNC_QUEUE.send({ eventId: button.eventId }));
    return ephemeral({
      content: "This button is outdated. The post will refresh shortly.",
    });
  }
  if (button.kind === "invalid")
    return ephemeral({ content: "That isn't supported." });

  const token = interaction.token;
  switch (button.action) {
    case "join":
      return handleJoin(env, ctx, token, button.eventId!, userId);
    case "leave":
      return handleLeavePrompt(button.eventId!);
    case "leave-confirm":
      return handleLeaveConfirm(env, ctx, token, button.eventId!, userId);
    case "cancel":
      return handleCancel();
  }
}
