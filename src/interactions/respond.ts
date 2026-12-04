import {
  ButtonStyle,
  ComponentType,
  InteractionResponseType,
  MessageFlags,
  type APIActionRowComponent,
  type APIComponentInMessageActionRow,
} from "discord-api-types/v10";
import { editOriginal } from "../discord/rest";
import type { BotEnv } from "../env";

export type Components =
  APIActionRowComponent<APIComponentInMessageActionRow>[];

export interface Reply {
  content: string;
  /** Link button shown under the reply, e.g. "Connect Discord". */
  link?: { label: string; url: string };
}

export function replyBody(reply: Reply) {
  const components: Components = reply.link
    ? [
        {
          type: ComponentType.ActionRow,
          components: [
            {
              type: ComponentType.Button,
              style: ButtonStyle.Link,
              label: reply.link.label,
              url: reply.link.url,
            },
          ],
        },
      ]
    : [];
  return {
    content: reply.content,
    components,
    allowed_mentions: { parse: [] },
  };
}

/** Immediate private reply (type 4, ephemeral). */
export function ephemeral(reply: Reply, components?: Components) {
  const body = replyBody(reply);
  return Response.json({
    type: InteractionResponseType.ChannelMessageWithSource,
    data: {
      ...body,
      components: components ?? body.components,
      flags: MessageFlags.Ephemeral,
    },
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
            "Something went wrong. Please try again, or use the website.",
          link: { label: "Open website", url: env.WEBSITE_URL },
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
