import type { ChannelPatrol, PatrolChannel } from "../contract";
import {
  DiscordError,
  deleteMessage,
  editMessage,
  listMessages,
  postMessage,
  type ChannelMessage,
} from "../discord/rest";
import type { BotEnv, SyncMessage } from "../env";
import { payloadHash, renderPatrol } from "../render/patrol";
import {
  allPosts,
  forgetPost,
  keepLease,
  releaseLease,
  savePost,
  savePosting,
  takeLease,
  type PostRow,
} from "./store";

type Post = PostRow & { message_id: string };

const listLimit = 100;
/** Allowed difference between our clock and Discord's. */
const clockSkewMs = 60_000;

const postedAt = (messageId: string) =>
  Number((BigInt(messageId) >> 22n) + 1_420_070_400_000n);
const isAfter = (a: string, b: string) => BigInt(a) > BigInt(b);

/** An answer that isn't clearly a channel must never delete posts. */
function checked(channel: PatrolChannel): ChannelPatrol[] {
  const patrols = channel?.patrols;
  if (
    !Array.isArray(patrols) ||
    patrols.some((patrol) => typeof patrol?.id !== "string" || !patrol.id) ||
    new Set(patrols.map(({ id }) => id)).size !== patrols.length
  )
    throw new Error("The website returned an invalid channel.");
  return patrols;
}

/**
 * Match what we recorded with what is really in the channel: finish a post
 * whose run died before saving it, and forget posts someone deleted by hand.
 */
async function matchChannel(
  env: BotEnv,
  rows: PostRow[],
  messages: ChannelMessage[],
): Promise<Post[]> {
  const present = new Set(messages.map(({ id }) => id));
  const known = new Set(rows.map((row) => row.message_id));
  // Older messages than the page we read may still exist.
  const oldest =
    messages.length === listLimit ? messages[messages.length - 1]!.id : null;
  const posts: Post[] = [];
  for (const row of rows) {
    const { message_id: id, posting_since: since } = row;
    if (id !== null) {
      if (present.has(id) || (oldest && isAfter(oldest, id)))
        posts.push({ ...row, message_id: id });
      else await forgetPost(env.DB, row.patrol_id);
      continue;
    }
    // Posts are made one at a time, so an unknown one since then is this one.
    const [found, ...extra] = messages.filter(
      (message) =>
        message.author.id === env.DISCORD_APPLICATION_ID &&
        !known.has(message.id) &&
        postedAt(message.id) >= since! - clockSkewMs,
    );
    for (const message of extra)
      await deleteMessage(env, row.channel_id, message.id);
    if (found) {
      await savePost(env.DB, row.patrol_id, found.id, "");
      posts.push({ ...row, message_id: found.id, render_hash: "" });
    } else await forgetPost(env.DB, row.patrol_id);
  }
  return posts;
}

async function updateChannel(env: BotEnv, lease: string) {
  const channel = env.DISCORD_EVENTS_CHANNEL_ID;
  // Both must succeed before anything changes. If the website is down or
  // Discord can't be read, the channel stays exactly as it is.
  const wanted = checked(await env.WEBSITE.getChannel());
  const messages = await listMessages(env, channel, listLimit);
  const rows = await allPosts(env.DB);
  await keepLease(env.DB, lease);

  // Posts in a previously configured channel are left as they are.
  for (const row of rows)
    if (row.channel_id !== channel) await forgetPost(env.DB, row.patrol_id);
  const posts = new Map(
    (
      await matchChannel(
        env,
        rows.filter((row) => row.channel_id === channel),
        messages,
      )
    ).map((post) => [post.patrol_id, post]),
  );

  const result = { posted: 0, edited: 0, deleted: 0 };
  const remove = async (post: Post) => {
    await keepLease(env.DB, lease);
    await deleteMessage(env, channel, post.message_id);
    await forgetPost(env.DB, post.patrol_id);
    result.deleted++;
  };

  // A cancellation is only news if the patrol was posted.
  const patrols = wanted.filter(
    (patrol) => patrol.state !== "cancelled" || posts.has(patrol.id),
  );
  const ids = new Set(patrols.map(({ id }) => id));
  for (const post of posts.values())
    if (!ids.has(post.patrol_id)) await remove(post);

  // Discord orders by posting time. From the first patrol that is missing or
  // out of place, everything later is posted again to keep date order.
  let last = "0";
  for (const patrol of patrols) {
    const post = posts.get(patrol.id);
    const payload = renderPatrol(patrol);
    const hash = await payloadHash(payload);
    if (post && isAfter(post.message_id, last)) {
      last = post.message_id;
      if (post.render_hash === hash) continue;
      await keepLease(env.DB, lease);
      await editMessage(env, channel, post.message_id, payload);
      await savePost(env.DB, patrol.id, post.message_id, hash);
      result.edited++;
      continue;
    }
    if (post) await remove(post);
    await keepLease(env.DB, lease);
    await savePosting(env.DB, patrol.id, channel);
    last = await postMessage(env, channel, payload);
    await savePost(env.DB, patrol.id, last, hash);
    result.posted++;
  }
  return result;
}

export type SyncResult =
  | { result: "idle" }
  | { result: "busy" | "rate_limited"; retryMs: number }
  | { result: "done"; posted: number; edited: number; deleted: number };

/** Make the channel match the website. The only code that writes to it. */
export async function syncChannel(env: BotEnv): Promise<SyncResult> {
  // Without a channel the bot is deployed but not launched: do nothing at all.
  if (!env.DISCORD_EVENTS_CHANNEL_ID) return { result: "idle" };
  const taken = await takeLease(env.DB);
  if (!taken.lease) return { result: "busy", retryMs: taken.retryMs! };
  let notBefore = 0;
  try {
    return { result: "done", ...(await updateChannel(env, taken.lease)) };
  } catch (error) {
    if (!(error instanceof DiscordError && error.status === 429)) throw error;
    const retryMs = Math.max(1000, Math.ceil((error.retryAfter ?? 1) * 1000));
    notBefore = Date.now() + retryMs;
    return { result: "rate_limited", retryMs };
  } finally {
    await releaseLease(env.DB, taken.lease, notBefore);
  }
}

/** Every request is "sync everything", so one run answers the whole batch. */
export async function consumeSyncBatch(
  batch: MessageBatch<SyncMessage>,
  env: BotEnv,
) {
  try {
    const outcome = await syncChannel(env);
    console.log(JSON.stringify({ action: "sync", ...outcome }));
    if ("retryMs" in outcome) {
      batch.retryAll({ delaySeconds: Math.ceil(outcome.retryMs / 1000) });
      return;
    }
  } catch (error) {
    // Not retried here: the next minute's run picks up from the current state.
    console.error(
      JSON.stringify({
        action: "sync_failed",
        status: error instanceof DiscordError ? error.status : undefined,
        error: String(error),
      }),
    );
  }
  batch.ackAll();
}

/** Ask for a sync. Never fails the caller: the minute poll catches up. */
export async function requestSync(env: BotEnv) {
  if (!env.DISCORD_EVENTS_CHANNEL_ID) return;
  try {
    await env.SYNC_QUEUE.send({ sync: true });
  } catch (error) {
    console.error(
      JSON.stringify({ action: "sync_request_failed", error: String(error) }),
    );
  }
}
