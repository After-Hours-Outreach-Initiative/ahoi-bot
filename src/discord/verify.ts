const encoder = new TextEncoder();

function fromHex(hex: string, bytes: number) {
  if (hex.length !== bytes * 2 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i++)
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Checks Discord's Ed25519 signature over `timestamp + rawBody`.
 * REQUIRED before parsing the body (dev_plan.md §2.3, §10).
 */
export async function verifyDiscordSignature(
  publicKeyHex: string,
  signatureHex: string | null,
  timestamp: string | null,
  rawBody: string,
): Promise<boolean> {
  if (!signatureHex || !timestamp) return false;
  const publicKey = fromHex(publicKeyHex, 32);
  const signature = fromHex(signatureHex, 64);
  if (!publicKey || !signature) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      publicKey,
      { name: "Ed25519" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "Ed25519" },
      key,
      signature,
      encoder.encode(timestamp + rawBody),
    );
  } catch {
    return false;
  }
}
