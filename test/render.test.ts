import type { APIButtonComponent } from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import type { ChannelPatrol } from "../src/contract";
import {
  escapeMarkdown,
  payloadHash,
  renderPatrol,
} from "../src/render/patrol";
import { samplePatrol } from "./helpers";

const text = (overrides: Partial<ChannelPatrol> = {}) =>
  renderPatrol(samplePatrol(overrides)).content;
const labels = (state: ChannelPatrol["state"]) =>
  (renderPatrol(samplePatrol({ state })).components[0]?.components ?? []).map(
    (button) => (button as APIButtonComponent & { label: string }).label,
  );

describe("renderPatrol", () => {
  it("renders an open patrol", () => {
    expect(text()).toBe(
      [
        "**[Patrol](<https://afterhoursoutreach.ca/events>)**",
        "<t:1798437600:F> · Oppenheimer Park",
        "**3 / 12 signed up**",
        "Medics: 1 / 2 min · New volunteers: 0 / 4 max",
        "Vince C., Ashe H., Ivan Z. (medic)",
      ].join("\n"),
    );
  });

  it("offers only the buttons each state allows, and never pings", () => {
    expect(labels("open")).toEqual(["Join", "Leave"]);
    expect(labels("scheduled")).toEqual(["Leave"]);
    for (const state of ["started", "previous", "cancelled"] as const)
      expect(labels(state)).toEqual([]);
    expect(renderPatrol(samplePatrol()).allowed_mentions).toEqual({
      parse: [],
    });
  });

  it("describes each state", () => {
    expect(text({ state: "scheduled" })).toContain("Sign-ups aren't open");
    expect(text({ state: "started" })).toContain("In progress");
    expect(text({ state: "previous" })).toMatch(/^\*\*Previous patrol: \[/);
    const cancelled = text({ state: "cancelled", people: [] });
    expect(cancelled).toMatch(/^\*\*CANCELLED:\*\* ~~\[Patrol\]/);
    expect(cancelled).not.toMatch(/signed up/);
  });

  it("shows medics as a minimum and new volunteers as a maximum", () => {
    expect(text({ medics: { signedUp: 3, min: 2 } })).toContain("Medics: 3 ✅");
    expect(text({ medics: { signedUp: 0, min: 0 } })).toContain("Medics: 0 ·");
    for (const signedUp of [4, 5])
      expect(text({ newVolunteers: { signedUp, max: 4 } })).toContain(
        `New volunteers: ${signedUp} / 4 (full)`,
      );
  });

  it("says when it is full, even past the limit, and keeps Join clickable", () => {
    for (const signedUp of [12, 13]) {
      const payload = renderPatrol(samplePatrol({ signedUp }));
      expect(payload.content).toContain(
        `**${signedUp} / 12 signed up** · This patrol is full.`,
      );
      expect(payload.components[0]!.components[0]).not.toHaveProperty(
        "disabled",
      );
    }
  });

  it("says who the last spots are held for", () => {
    expect(text({ heldFor: ["medics"] })).toContain(
      "Remaining spots are held for medics.",
    );
    expect(text({ heldFor: ["medics", "new_volunteers"] })).toContain(
      "held for medics and new volunteers.",
    );
  });

  it("neutralizes formatting, links and mentions in website text", () => {
    const content = text({
      title: "**x** [a](https://evil.example) @everyone",
      location: "<@123> https://evil.example\n# big",
      people: [{ name: "`_Vi_` @here", medic: false }],
    });
    expect(content.split("\n")).toHaveLength(5);
    expect(content).not.toMatch(/(?<!\\)@|(?<!\\)<@|https:\/\/evil/);
    expect(escapeMarkdown("a\n b")).toBe("a b");
    expect(text({ url: "javascript:alert(1)" })).toMatch(/^\*\*Patrol\*\*/);
  });

  it("cuts a long list to Discord's limit and counts the rest", () => {
    const people = Array.from({ length: 300 }, (_, i) => ({
      name: `Volunteer${i} X.`,
      medic: true,
    }));
    const content = text({ people });
    expect(content.length).toBeLessThanOrEqual(2000);
    const more = Number(content.match(/, \+(\d+) more$/)![1]);
    expect(content.match(/Volunteer/g)!.length + more).toBe(300);
    expect(text({ people: people.slice(0, 20) })).not.toMatch(/more$/);
  });

  it("hashes equal payloads equally", async () => {
    const hash = (patrol: ChannelPatrol) => payloadHash(renderPatrol(patrol));
    expect(await hash(samplePatrol())).toBe(await hash(samplePatrol()));
    expect(await hash(samplePatrol())).not.toBe(
      await hash(samplePatrol({ signedUp: 4 })),
    );
  });
});
