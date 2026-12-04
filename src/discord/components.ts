/**
 * Button custom_id encoding: "v1:<action>[:<eventId>]", at most 100 characters.
 * Bump the version when the meaning of an action changes; old buttons then
 * decode as "outdated" instead of doing the wrong thing.
 */
export type ButtonAction = "join" | "leave" | "leave-confirm" | "cancel";

const actions = new Set<string>(["join", "leave", "leave-confirm", "cancel"]);

export type DecodedButton =
  | { kind: "ok"; action: ButtonAction; eventId?: string }
  | { kind: "outdated"; eventId?: string }
  | { kind: "invalid" };

export function encodeButton(action: ButtonAction, eventId?: string): string {
  const id = eventId === undefined ? `v1:${action}` : `v1:${action}:${eventId}`;
  if (id.length > 100) throw new Error("custom_id longer than 100 characters");
  return id;
}

export function decodeButton(customId: string): DecodedButton {
  const [version, action, ...rest] = customId.split(":");
  const eventId = rest.length ? rest.join(":") : undefined;
  if (!version || !action) return { kind: "invalid" };
  if (version !== "v1" || !actions.has(action))
    return /^v\d+$/.test(version)
      ? { kind: "outdated", eventId }
      : { kind: "invalid" };
  const typed = action as ButtonAction;
  if (typed !== "cancel" && !eventId) return { kind: "invalid" };
  return { kind: "ok", action: typed, eventId };
}
