import { describe, expect, it } from "vitest";
import { decodeButton, encodeButton } from "../src/discord/components";

describe("button custom_id", () => {
  it("round-trips actions", () => {
    expect(decodeButton(encodeButton("join", "evt_1"))).toEqual({
      kind: "ok",
      action: "join",
      eventId: "evt_1",
    });
    expect(decodeButton(encodeButton("leave-confirm", "a:b"))).toEqual({
      kind: "ok",
      action: "leave-confirm",
      eventId: "a:b",
    });
    expect(decodeButton(encodeButton("cancel"))).toEqual({
      kind: "ok",
      action: "cancel",
    });
  });

  it("treats other versions as outdated and keeps the event ID", () => {
    expect(decodeButton("v2:join:evt_1")).toEqual({
      kind: "outdated",
      eventId: "evt_1",
    });
    expect(decodeButton("v1:rsvp:evt_1")).toEqual({
      kind: "outdated",
      eventId: "evt_1",
    });
  });

  it("rejects malformed IDs", () => {
    expect(decodeButton("")).toEqual({ kind: "invalid" });
    expect(decodeButton("hello")).toEqual({ kind: "invalid" });
    expect(decodeButton("v1:join")).toEqual({ kind: "invalid" });
  });

  it("refuses IDs over Discord's 100-character limit", () => {
    expect(() => encodeButton("join", "x".repeat(100))).toThrow();
  });
});
