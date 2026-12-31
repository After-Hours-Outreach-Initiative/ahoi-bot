import {
  ButtonStyle,
  ComponentType,
  type APIActionRowComponent,
  type APIComponentInMessageActionRow,
} from "discord-api-types/v10";
import type { ChannelPatrol, HeldGroup, PatrolSummary } from "../contract";
import { encodeButton, type ButtonAction } from "../discord/components";

export type Components =
  APIActionRowComponent<APIComponentInMessageActionRow>[];

export interface MessagePayload {
  content: string;
  components: Components;
  allowed_mentions: { parse: [] };
}

const messageLimit = 2000;

/** Escape Discord markdown so website text can't format, link or ping. */
export function escapeMarkdown(text: string): string {
  return text
    .replace(/[\\*_~`|>#[\]()<:@-]/g, "\\$&")
    .replace(/\s+/g, " ")
    .trim();
}

function safeUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
      return undefined;
    return parsed.href.replace(/\(/g, "%28").replace(/\)/g, "%29");
  } catch {
    return undefined;
  }
}

/** Shown in each reader's own time zone and language. */
const when = (patrol: PatrolSummary) =>
  `<t:${Math.floor(Date.parse(patrol.startsAt) / 1000)}:F>`;

/** One line naming a patrol, used in replies. */
export const patrolLine = (patrol: PatrolSummary) =>
  `**${escapeMarkdown(patrol.title)}** · ${when(patrol)} · ${escapeMarkdown(patrol.location)}`;

const groupNames: Record<HeldGroup, string> = {
  medics: "medics",
  new_volunteers: "new volunteers",
};
export const heldNames = (groups: HeldGroup[]) =>
  groups.map((group) => groupNames[group]).join(" and ");

const buttonStyles: Record<
  ButtonAction,
  ButtonStyle.Success | ButtonStyle.Secondary
> = {
  join: ButtonStyle.Success,
  leave: ButtonStyle.Secondary,
};
const buttonLabels = { join: "Join", leave: "Leave" };

export function patrolButtons(
  patrolId: string,
  ...actions: ButtonAction[]
): Components {
  if (!actions.length) return [];
  return [
    {
      type: ComponentType.ActionRow,
      components: actions.map((action) => ({
        type: ComponentType.Button,
        style: buttonStyles[action],
        label: buttonLabels[action],
        custom_id: encodeButton(action, patrolId),
      })),
    },
  ];
}

/** As many names as fit, then "+N more". */
function names(patrol: ChannelPatrol, room: number) {
  const all = patrol.people.map(
    ({ name, medic }) => escapeMarkdown(name) + (medic ? " (medic)" : ""),
  );
  let text = "";
  for (const [index, name] of all.entries()) {
    const next = text ? `${text}, ${name}` : name;
    const rest = all.length - index - 1;
    if (next.length + (rest ? `, +${rest} more`.length : 0) > room)
      return text
        ? `${text}, +${all.length - index} more`
        : `+${all.length} more`;
    text = next;
  }
  return text;
}

/** Pure: patrol → Discord message. Layout changes belong here and in its tests. */
export function renderPatrol(patrol: ChannelPatrol): MessagePayload {
  const { state, signedUp, spots, medics, newVolunteers } = patrol;
  const title = escapeMarkdown(patrol.title);
  const url = safeUrl(patrol.url);
  const linked = url ? `[${title}](<${url}>)` : title;
  const upcoming = state === "open" || state === "scheduled";
  const lines = [
    state === "cancelled"
      ? `**CANCELLED:** ~~${linked}~~`
      : state === "previous"
        ? `**Previous patrol: ${linked}**`
        : `**${linked}**`,
    `${when(patrol)} · ${escapeMarkdown(patrol.location)}`,
  ];
  if (state !== "cancelled")
    lines.push(
      `**${signedUp} / ${spots} signed up**${upcoming && signedUp >= spots ? " · This patrol is full." : ""}`,
    );
  if (upcoming || state === "started")
    lines.push(
      [
        medics.signedUp >= medics.min
          ? `Medics: ${medics.signedUp}${medics.min ? " ✅" : ""}`
          : `Medics: ${medics.signedUp} / ${medics.min} min`,
        `New volunteers: ${newVolunteers.signedUp} / ${newVolunteers.max} ${
          newVolunteers.signedUp >= newVolunteers.max ? "(full)" : "max"
        }`,
      ].join(" · "),
    );
  if (state === "open" && patrol.heldFor.length)
    lines.push(`*Remaining spots are held for ${heldNames(patrol.heldFor)}.*`);
  if (state === "scheduled") lines.push("*Sign-ups aren't open.*");
  if (state === "started") lines.push("*In progress. Sign-ups are closed.*");
  if (state !== "cancelled" && patrol.people.length)
    lines.push(names(patrol, messageLimit - lines.join("\n").length - 1));

  return {
    content: lines.join("\n"),
    components: patrolButtons(
      patrol.id,
      // Join stays clickable when full, so people get an explanation.
      ...(state === "open"
        ? (["join", "leave"] as const)
        : state === "scheduled"
          ? (["leave"] as const)
          : []),
    ),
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
