/**
 * Button custom_id encoding: "v1:<action>:<patrolId>", at most 100 characters.
 * Bump the version when the meaning of an action changes; old buttons then
 * decode as "outdated" instead of doing the wrong thing.
 */
export type ButtonAction = "join" | "leave";

const actions = new Set<string>(["join", "leave"]);

export type DecodedButton =
  | { kind: "ok"; action: ButtonAction; patrolId: string }
  | { kind: "outdated" }
  | { kind: "invalid" };

export function encodeButton(action: ButtonAction, patrolId: string): string {
  const id = `v1:${action}:${patrolId}`;
  if (id.length > 100) throw new Error("custom_id longer than 100 characters");
  return id;
}

export function decodeButton(customId: string): DecodedButton {
  const [version = "", action = "", ...rest] = customId.split(":");
  const patrolId = rest.join(":");
  if (!/^v\d+$/.test(version) || !action) return { kind: "invalid" };
  if (version !== "v1" || !actions.has(action)) return { kind: "outdated" };
  if (!patrolId) return { kind: "invalid" };
  return { kind: "ok", action: action as ButtonAction, patrolId };
}
