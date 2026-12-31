import type { BotApi } from "./contract";

/** Body of each message on the sync queue. */
export interface SyncMessage {
  sync: true;
}

/**
 * Bindings from wrangler.jsonc. `wrangler types` generates the global `Env`
 * (worker-configuration.d.ts, run `pnpm types`); this narrows the bindings it
 * cannot type on its own.
 */
export type BotEnv = Omit<Env, "WEBSITE" | "SYNC_QUEUE"> & {
  WEBSITE: Fetcher & BotApi;
  SYNC_QUEUE: Queue<SyncMessage>;
};
