import {
  ButtonStyle,
  ComponentType,
  InteractionResponseType,
  MessageFlags,
} from "discord-api-types/v10";
import { editOriginal } from "../discord/rest";
import type { BotEnv } from "../env";
import type { Components } from "../render/patrol";

export interface Reply {
  content: string;
  components?: Components;
  /** Link button shown under the reply, e.g. "Log in". */
  link?: { label: string; url: string };
}

export function replyBody({ content, components = [], link }: Reply) {
  return {
    content,
    components: link
      ? [
          ...components,
          {
            type: ComponentType.ActionRow,
            components: [
              {
                type: ComponentType.Button,
                style: ButtonStyle.Link,
                label: link.label,
                url: link.url,
              },
            ],
          },
        ]
      : components,
    allowed_mentions: { parse: [] },
  };
}

/** Immediate private reply (type 4, ephemeral). */
export function ephemeral(content: string) {
  return Response.json({
    type: InteractionResponseType.ChannelMessageWithSource,
    data: { ...replyBody({ content }), flags: MessageFlags.Ephemeral },
  });
}

/** Run slow work after answering Discord, then replace the "thinking…" reply. */
export function finishLater(
  env: BotEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
  token: string,
  log: Record<string, unknown>,
  work: () => Promise<Reply>,
) {
  ctx.waitUntil(
    (async () => {
      let reply: Reply;
      try {
        reply = await work();
      } catch (error) {
        console.error(
          JSON.stringify({ ...log, result: "error", error: String(error) }),
        );
        reply = {
          content:
            "Something went wrong, and nothing was confirmed. Please try again, or use the website.",
          link: { label: "Open website", url: `${env.WEBSITE_URL}/events` },
        };
      }
      try {
        await editOriginal(env.DISCORD_APPLICATION_ID, token, replyBody(reply));
      } catch (error) {
        console.error(
          JSON.stringify({
            ...log,
            result: "reply_failed",
            error: String(error),
          }),
        );
      }
    })(),
  );
}
