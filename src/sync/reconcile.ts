import type { SyncMessage } from "../contract";
import type { BotEnv } from "../env";
import { payloadHash, renderEvent } from "../render/eventMessage";
import { allRows, pruneRetired } from "./store";

/**
 * Compare the website's current events with what was last posted, and queue
 * only what differs. Runs every minute from cron and on POST /ops/resync.
 */
export async function reconcile(env: BotEnv) {
  const [events, rows] = await Promise.all([
    env.WEBSITE.listEvents(),
    allRows(env.DB),
  ]);
  const byId = new Map(rows.map((row) => [row.event_id, row]));
  const listed = new Set(events.map((event) => event.id));
  const queue: SyncMessage[] = [];

  for (const event of events) {
    const row = byId.get(event.id);
    const hash = await payloadHash(renderEvent(event));
    if (
      !row ||
      row.last_render_hash !== hash ||
      row.retired ||
      row.channel_id !== env.DISCORD_EVENTS_CHANNEL_ID
    )
      queue.push({ eventId: event.id });
  }
  // Events that dropped out of the list get one final sync: removed if the
  // website deleted or hid them, otherwise rendered once more and retired.
  for (const row of rows)
    if (!listed.has(row.event_id) && !row.retired)
      queue.push({ eventId: row.event_id, retire: true });

  for (let i = 0; i < queue.length; i += 100)
    await env.SYNC_QUEUE.sendBatch(
      queue.slice(i, i + 100).map((body) => ({ body })),
    );
  await pruneRetired(env.DB);
  return { listed: events.length, queued: queue.length };
}
