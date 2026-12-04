import { InteractionResponseType, MessageFlags } from "discord-api-types/v10";
import type { JoinResult } from "../contract";
import type { BotEnv } from "../env";
import { finishLater, type Reply } from "./respond";

export function joinReply(result: JoinResult): Reply {
  const { message, url } = result;
  switch (result.status) {
    case "joined":
      return { content: "✅ You're signed up. See you there!" };
    case "already_joined":
      return { content: "You're already signed up for this patrol." };
    case "full":
      return { content: message ?? "Sorry, this patrol is full." };
    case "closed":
      return { content: message ?? "Sign-ups for this patrol are closed." };
    case "not_linked":
      return {
        content:
          "Connect your Discord account to your website account first. You only need to do this once.",
        link: url ? { label: "Connect Discord", url } : undefined,
      };
    case "sign_in_required":
      return {
        content: message ?? "Sign in to the website, then click Join again.",
        link: url ? { label: "Sign in", url } : undefined,
      };
    case "not_allowed":
      return { content: message ?? "You can't sign up for this patrol yet." };
    case "not_found":
      return { content: "This patrol no longer exists." };
  }
}

export function handleJoin(
  env: BotEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
  token: string,
  eventId: string,
  userId: string,
) {
  const log = { action: "join", eventId, discordUserId: userId };
  finishLater(env, ctx, token, log, async () => {
    const result = await env.WEBSITE.join(eventId, userId);
    console.log(JSON.stringify({ ...log, result: result.status }));
    if (result.status === "joined") await env.SYNC_QUEUE.send({ eventId });
    return joinReply(result);
  });
  // Deferred private reply: Discord needs an answer within 3 seconds.
  return Response.json({
    type: InteractionResponseType.DeferredChannelMessageWithSource,
    data: { flags: MessageFlags.Ephemeral },
  });
}
