import { ButtonStyle, type APIButtonComponent } from "discord-api-types/v10";
import { describe, expect, it } from "vitest";
import {
  escapeMarkdown,
  payloadHash,
  renderEvent,
} from "../src/render/eventMessage";
import { sampleEvent } from "./helpers";

const buttons = (event = sampleEvent()) =>
  renderEvent(event).components[0]!.components as (APIButtonComponent & {
    label?: string;
  })[];

describe("renderEvent", () => {
  it("renders an open patrol", () => {
    const payload = renderEvent(sampleEvent());
    expect(payload.content).toMatchInlineSnapshot(`
      "## Patrol
      📅 <t:1796446800:F> (<t:1796446800:R>)
      📍 [Main Street Library](<https://maps.example.com/?q=library>)
      👥 **7 / 12** signed up
      Medics 1 / 2 · New volunteers 2 / 4"
    `);
    expect(buttons().map((b) => b.label)).toEqual([
      "Join",
      "Leave",
      "View on website",
    ]);
    expect(buttons()[0]!.disabled).toBe(false);
  });

  it("never pings anyone", () => {
    expect(renderEvent(sampleEvent()).allowed_mentions).toEqual({ parse: [] });
  });

  it("uses the title when given", () => {
    expect(
      renderEvent(sampleEvent({ title: "Patrol + orientation" })).content,
    ).toMatch(/^## Patrol \+ orientation\n/);
  });

  it("disables Join when full and says so", () => {
    const event = sampleEvent({ status: "full", signupCount: 12 });
    expect(buttons(event)[0]!.disabled).toBe(true);
    expect(renderEvent(event).content).toContain("*This patrol is full.*");
  });

  it("marks cancelled patrols and hides Leave", () => {
    const event = sampleEvent({ status: "cancelled" });
    expect(renderEvent(event).content).toMatch(/^## CANCELLED: ~~Patrol~~/);
    expect(buttons(event).map((b) => b.label)).toEqual([
      "Join",
      "View on website",
    ]);
    expect(buttons(event)[0]!.disabled).toBe(true);
  });

  it("marks ended patrols and hides Leave", () => {
    const event = sampleEvent({ status: "ended" });
    expect(renderEvent(event).content).toContain("*This patrol has ended.*");
    expect(buttons(event).map((b) => b.label)).toEqual([
      "Join",
      "View on website",
    ]);
  });

  it("escapes markdown and mentions in website text", () => {
    const payload = renderEvent(
      sampleEvent({
        title: "@everyone **free** [x](https://evil)",
        location: { name: "<@123>" },
      }),
    );
    expect(payload.content).toContain(
      "## \\@everyone \\*\\*free\\*\\* \\[x\\]\\(https\\://evil\\)",
    );
    expect(payload.content).toContain("📍 \\<\\@123\\>");
  });

  it("drops unsafe links", () => {
    const event = sampleEvent({
      url: "javascript:alert(1)",
      location: { name: "Park", url: "javascript:alert(1)" },
    });
    expect(
      buttons(event).find((b) => b.style === ButtonStyle.Link),
    ).toBeUndefined();
    expect(renderEvent(event).content).toContain("📍 Park\n");
  });

  it("hashes identical payloads identically", async () => {
    const a = await payloadHash(renderEvent(sampleEvent()));
    expect(await payloadHash(renderEvent(sampleEvent()))).toBe(a);
    expect(
      await payloadHash(renderEvent(sampleEvent({ signupCount: 8 }))),
    ).not.toBe(a);
  });
});

describe("escapeMarkdown", () => {
  it("collapses newlines so text can't add headings", () => {
    expect(escapeMarkdown("a\n# b")).toBe("a \\# b");
  });
});
