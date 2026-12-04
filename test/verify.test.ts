import { describe, expect, it } from "vitest";
import { verifyDiscordSignature } from "../src/discord/verify";

const hex = (buffer: ArrayBuffer) =>
  [...new Uint8Array(buffer)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

async function keypair() {
  const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const publicKey = hex(
    (await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer,
  );
  const sign = async (message: string) =>
    hex(
      await crypto.subtle.sign(
        { name: "Ed25519" },
        keys.privateKey,
        new TextEncoder().encode(message),
      ),
    );
  return { publicKey, sign };
}

describe("verifyDiscordSignature", () => {
  const body = '{"type":1}';
  const timestamp = "1767240000";

  it("accepts a valid signature", async () => {
    const { publicKey, sign } = await keypair();
    const signature = await sign(timestamp + body);
    expect(
      await verifyDiscordSignature(publicKey, signature, timestamp, body),
    ).toBe(true);
  });

  it("rejects a tampered body", async () => {
    const { publicKey, sign } = await keypair();
    const signature = await sign(timestamp + body);
    expect(
      await verifyDiscordSignature(
        publicKey,
        signature,
        timestamp,
        '{"type":2}',
      ),
    ).toBe(false);
  });

  it("rejects a signature from another key", async () => {
    const { publicKey } = await keypair();
    const other = await keypair();
    const signature = await other.sign(timestamp + body);
    expect(
      await verifyDiscordSignature(publicKey, signature, timestamp, body),
    ).toBe(false);
  });

  it("rejects missing or malformed headers", async () => {
    const { publicKey } = await keypair();
    expect(await verifyDiscordSignature(publicKey, null, timestamp, body)).toBe(
      false,
    );
    expect(await verifyDiscordSignature(publicKey, "zz", timestamp, body)).toBe(
      false,
    );
    expect(
      await verifyDiscordSignature(publicKey, "a".repeat(128), null, body),
    ).toBe(false);
  });
});
