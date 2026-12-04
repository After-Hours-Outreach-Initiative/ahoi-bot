import {
  ButtonStyle,
  ComponentType,
  type APIActionRowComponent,
  type APIComponentInMessageActionRow,
} from "discord-api-types/v10";
import type { BotEvent } from "../contract";
import { encodeButton } from "../discord/components";

export interface MessagePayload {
  content: string;
  components: APIActionRowComponent<APIComponentInMessageActionRow>[];
  allowed_mentions: { parse: [] };
}

/** Escape Discord markdown so event text can't format, link or ping. */
export function escapeMarkdown(text: string): string {
  return text
    .replace(/[\\*_~`|>#[\]()<:@-]/g, "\\$&")
    .replace(/\s+/g, " ")
    .trim();
}

function safeUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
      return undefined;
    return parsed.href.replace(/\)/g, "%29");
  } catch {
    return undefined;
  }
}

/** Pure: BotEvent → Discord message. Layout changes belong here and in its tests. */
export function renderEvent(event: BotEvent): MessagePayload {
  const unix = Math.floor(Date.parse(event.startsAt) / 1000);
  const title = escapeMarkdown(event.title || "Patrol");
  const lines = [
    event.status === "cancelled" ? `## CANCELLED: ~~${title}~~` : `## ${title}`,
    `📅 <t:${unix}:F> (<t:${unix}:R>)`,
  ];
  if (event.location?.name) {
    const name = escapeMarkdown(event.location.name);
    const url = safeUrl(event.location.url);
    lines.push(`📍 ${url ? `[${name}](<${url}>)` : name}`);
  }
  lines.push(`👥 **${event.signupCount} / ${event.capacity}** signed up`);
  if (event.groups?.length)
    lines.push(
      event.groups
        .map((g) => `${escapeMarkdown(g.label)} ${g.filled} / ${g.capacity}`)
        .join(" · "),
    );
  const notes: Record<BotEvent["status"], string | undefined> = {
    open: undefined,
    full: "This patrol is full.",
    closed: "Sign-ups are closed.",
    cancelled: "This patrol was cancelled.",
    ended: "This patrol has ended.",
  };
  const note = notes[event.status];
  if (note) lines.push(`*${note}*`);

  const buttons: APIComponentInMessageActionRow[] = [
    {
      type: ComponentType.Button,
      style: ButtonStyle.Success,
      label: "Join",
      custom_id: encodeButton("join", event.id),
      disabled: event.status !== "open",
    },
  ];
  if (event.status !== "cancelled" && event.status !== "ended")
    buttons.push({
      type: ComponentType.Button,
      style: ButtonStyle.Secondary,
      label: "Leave",
      custom_id: encodeButton("leave", event.id),
    });
  const eventUrl = safeUrl(event.url);
  if (eventUrl)
    buttons.push({
      type: ComponentType.Button,
      style: ButtonStyle.Link,
      label: "View on website",
      url: eventUrl,
    });

  return {
    content: lines.join("\n"),
    components: [{ type: ComponentType.ActionRow, components: buttons }],
    allowed_mentions: { parse: [] },
  };
}

export async function payloadHash(payload: MessagePayload): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
