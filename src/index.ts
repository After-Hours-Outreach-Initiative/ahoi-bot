import { WorkerEntrypoint } from "cloudflare:workers";
import { Hono } from "hono";
import type { BotSync as BotSyncContract } from "./contract";
import type { BotEnv, SyncMessage } from "./env";
import { handleInteraction } from "./interactions/router";
import { consumeSyncBatch, requestSync, syncChannel } from "./sync/channel";

const app = new Hono<{ Bindings: BotEnv }>();

app.get("/", (c) => c.text("ahoi-bot is running."));

app.post("/interactions", (c) =>
  handleInteraction(c.req.raw, c.env, c.executionCtx),
);

/** Sync right away and report the result, e.g. after go-live. */
app.post("/ops/resync", async (c) => {
  if (
    !(await sameSecret(
      c.req.header("Authorization") ?? "",
      `Bearer ${c.env.OPS_TOKEN}`,
    ))
  )
    return c.text("Unauthorized", 401);
  return c.json(await syncChannel(c.env));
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
 * to update the channel right away instead of waiting for the next minute.
 */
export class BotSync
  extends WorkerEntrypoint<BotEnv>
  implements BotSyncContract
{
  async patrolsChanged(): Promise<void> {
    await requestSync(this.env);
  }
}

export default {
  fetch: app.fetch,

  async queue(batch, env) {
    await consumeSyncBatch(batch, env);
  },

  // Through the queue, like every other request, so runs don't pile up.
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(requestSync(env));
  },
} satisfies ExportedHandler<BotEnv, SyncMessage>;
