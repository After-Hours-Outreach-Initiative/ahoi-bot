import type { SyncMessage } from "../contract";
import {
  DiscordError,
  deleteMessage,
  editMessage,
  postMessage,
} from "../discord/rest";
import type { BotEnv } from "../env";
import { payloadHash, renderEvent } from "../render/eventMessage";
import { deleteRow, getRow, saveRow } from "./store";

/**
 * Bring one event's Discord post in line with the website. This is the only
 * code that writes channel messages; the queue runs it one batch at a time.
 */
export async function syncEvent(env: BotEnv, eventId: string, retire = false) {
  const [event, row] = await Promise.all([
    env.WEBSITE.getEvent(eventId),
    getRow(env.DB, eventId),
  ]);
  if (!event) {
    if (row) {
      await deleteMessage(env, row.channel_id, row.message_id);
      await deleteRow(env.DB, eventId);
    }
    return "deleted";
  }
  const retired = retire ? 1 : 0;
  const payload = renderEvent(event);
  const hash = await payloadHash(payload);
  const channel = env.DISCORD_EVENTS_CHANNEL_ID;

  if (row && row.channel_id === channel) {
    if (row.last_render_hash !== hash) {
      try {
        await editMessage(env, channel, row.message_id, payload);
      } catch (error) {
        // Someone deleted the post by hand: post it again below.
        if (!(error instanceof DiscordError && error.status === 404))
          throw error;
        const messageId = await postMessage(env, channel, payload);
        await saveRow(env.DB, {
          ...row,
          message_id: messageId,
          last_render_hash: hash,
          retired,
        });
        return "reposted";
      }
    }
    if (row.last_render_hash !== hash || row.retired !== retired)
      await saveRow(env.DB, { ...row, last_render_hash: hash, retired });
    return row.last_render_hash === hash ? "unchanged" : "edited";
  }

  // No post yet, or the configured channel changed (e.g. go-live): post fresh.
  const messageId = await postMessage(env, channel, payload);
  await saveRow(env.DB, {
    event_id: eventId,
    channel_id: channel,
    message_id: messageId,
    last_render_hash: hash,
    retired,
  });
  return "posted";
}

export async function consumeSyncBatch(
  batch: MessageBatch<SyncMessage>,
  env: BotEnv,
) {
  // Dedupe: several changes to one event in a batch need only one sync.
  const byEvent = new Map<string, Message<SyncMessage>[]>();
  for (const message of batch.messages) {
    const list = byEvent.get(message.body.eventId) ?? [];
    list.push(message);
    byEvent.set(message.body.eventId, list);
  }
  let rateLimitedFor = 0;
  for (const [eventId, messages] of byEvent) {
    if (rateLimitedFor) {
      for (const m of messages) m.retry({ delaySeconds: rateLimitedFor });
      continue;
    }
    try {
      // Retire only if every request for this event in the batch says so.
      const retire = messages.every((m) => m.body.retire);
      const result = await syncEvent(env, eventId, retire);
      console.log(JSON.stringify({ action: "sync", eventId, result }));
      for (const m of messages) m.ack();
    } catch (error) {
      const status = error instanceof DiscordError ? error.status : undefined;
      console.error(
        JSON.stringify({
          action: "sync_failed",
          eventId,
          status,
          error: String(error),
        }),
      );
      let delaySeconds = 10;
      if (error instanceof DiscordError && error.status === 429) {
        delaySeconds = Math.max(1, Math.ceil(error.retryAfter ?? 1));
        rateLimitedFor = delaySeconds;
      }
      for (const m of messages) m.retry({ delaySeconds });
    }
  }
}
