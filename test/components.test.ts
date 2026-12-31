import { describe, expect, it } from "vitest";
import { decodeButton, encodeButton } from "../src/discord/components";

describe("button custom_id", () => {
  it("round-trips, including IDs with colons", () => {
    for (const id of ["evt_1", "series:2026-12-27"])
      expect(decodeButton(encodeButton("join", id))).toEqual({
        kind: "ok",
        action: "join",
        patrolId: id,
      });
  });

  it("refuses IDs that would exceed Discord's limit", () => {
    expect(() => encodeButton("leave", "x".repeat(100))).toThrow();
  });

  it("tells outdated buttons from invalid ones", () => {
    for (const old of ["v0:join:evt_1", "v2:join:evt_1", "v1:leave-confirm:e"])
      expect(decodeButton(old)).toEqual({ kind: "outdated" });
    for (const bad of ["", "join", "v1", "v1:join", "x:join:evt_1"])
      expect(decodeButton(bad)).toEqual({ kind: "invalid" });
  });
});
