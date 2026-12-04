import {
  ButtonStyle,
  ComponentType,
  InteractionResponseType,
} from "discord-api-types/v10";
import type { LeaveResult } from "../contract";
import { encodeButton } from "../discord/components";
import type { BotEnv } from "../env";
import { ephemeral, finishLater, type Reply } from "./respond";

export function leaveReply(result: LeaveResult): Reply {
  const { message, url } = result;
  switch (result.status) {
    case "left":
      return { content: "You've left this patrol." };
    case "not_joined":
      return { content: "You weren't signed up for this patrol." };
    case "locked":
      return {
        content:
          message ??
          "It's too late to leave this patrol. Please contact an organizer.",
      };
    case "not_linked":
      return {
        content: "Your Discord account isn't connected to a website account.",
        link: url ? { label: "Connect Discord", url } : undefined,
      };
    case "sign_in_required":
      return {
        content: message ?? "Sign in to the website, then try again.",
        link: url ? { label: "Sign in", url } : undefined,
      };
    case "not_found":
      return { content: "This patrol no longer exists." };
  }
}

/** Step 1: ask first. Only the clicker sees this. */
export function handleLeavePrompt(eventId: string) {
  return ephemeral({ content: "Leave this patrol?" }, [
    {
      type: ComponentType.ActionRow,
      components: [
        {
          type: ComponentType.Button,
          style: ButtonStyle.Danger,
          label: "Yes, leave",
          custom_id: encodeButton("leave-confirm", eventId),
        },
        {
          type: ComponentType.Button,
          style: ButtonStyle.Secondary,
          label: "Cancel",
          custom_id: encodeButton("cancel"),
        },
      ],
    },
  ]);
}

/** Step 2: confirmed. The result replaces the question, without buttons. */
export function handleLeaveConfirm(
  env: BotEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
  token: string,
  eventId: string,
  userId: string,
) {
  const log = { action: "leave", eventId, discordUserId: userId };
  finishLater(env, ctx, token, log, async () => {
    const result = await env.WEBSITE.leave(eventId, userId);
    console.log(JSON.stringify({ ...log, result: result.status }));
    if (result.status === "left") await env.SYNC_QUEUE.send({ eventId });
    return leaveReply(result);
  });
  return Response.json({ type: InteractionResponseType.DeferredMessageUpdate });
}

export function handleCancel() {
  return Response.json({
    type: InteractionResponseType.UpdateMessage,
    data: { content: "No changes made.", components: [] },
  });
}
