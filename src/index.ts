import { WorkerEntrypoint } from "cloudflare:workers";
import { Hono } from "hono";
import type { SyncMessage, SyncReason } from "./contract";
import type { BotEnv } from "./env";
import { handleInteraction } from "./interactions/router";
import { consumeSyncBatch } from "./sync/consumer";
import { reconcile } from "./sync/reconcile";

const app = new Hono<{ Bindings: BotEnv }>();

app.get("/", (c) => c.text("ahoi-bot is running."));

app.post("/interactions", (c) =>
  handleInteraction(c.req.raw, c.env, c.executionCtx),
);

/** Manual full reconcile, e.g. after go-live or clearing the dead-letter queue. */
app.post("/ops/resync", async (c) => {
  if (
    !(await sameSecret(
      c.req.header("Authorization") ?? "",
      `Bearer ${c.env.OPS_TOKEN}`,
    ))
  )
    return c.text("Unauthorized", 401);
  return c.json(await reconcile(c.env));
});

async function sameSecret(a: string, b: string) {
  // Compare digests so timing doesn't leak the token.
  const digest = (s: string) =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  return crypto.subtle.timingSafeEqual(x, y) && b.length > "Bearer ".length;
}

/**
 * RPC entrypoint the website (or the mock) can call through a service binding
 * to update a post right away instead of waiting for the next minute's poll.
 */
export class BotSync extends WorkerEntrypoint<BotEnv> {
  async eventChanged(eventId: string, reason: SyncReason): Promise<void> {
    if (typeof eventId !== "string" || !eventId || eventId.length > 64)
      throw new Error("Invalid eventId");
    console.log(JSON.stringify({ action: "event_changed", eventId, reason }));
    await this.env.SYNC_QUEUE.send({ eventId });
  }
}

export default {
  fetch: app.fetch,

  async queue(batch, env) {
    await consumeSyncBatch(batch, env);
  },

  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      reconcile(env).then(
        (result) =>
          console.log(JSON.stringify({ action: "reconcile", ...result })),
        (error) =>
          console.error(
            JSON.stringify({
              action: "reconcile_failed",
              error: String(error),
            }),
          ),
      ),
    );
  },
} satisfies ExportedHandler<BotEnv, SyncMessage>;
