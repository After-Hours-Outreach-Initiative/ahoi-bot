export interface PostRow {
  patrol_id: string;
  channel_id: string;
  message_id: string | null;
  render_hash: string;
  posting_since: number | null;
}

/** Longer than any single Discord or website call, so only a dead run loses it. */
const leaseMs = 60_000;

/** Only one run may change the channel at a time. */
export async function takeLease(db: D1Database, now = Date.now()) {
  const lease = crypto.randomUUID();
  const state = await db
    .prepare(
      `UPDATE sync_state SET lease = ?, lease_until = ?
      WHERE id = 1 AND lease_until <= ? AND not_before <= ? RETURNING lease`,
    )
    .bind(lease, now + leaseMs, now, now)
    .first();
  if (state) return { lease };
  const busy = await db
    .prepare("SELECT max(lease_until, not_before) AS until FROM sync_state")
    .first<{ until: number }>();
  return { retryMs: Math.max(1000, (busy?.until ?? now) - now) };
}

/** Extend the lease before each change. Throws if another run has taken over. */
export async function keepLease(db: D1Database, lease: string) {
  const kept = await db
    .prepare(
      "UPDATE sync_state SET lease_until = ? WHERE lease = ? RETURNING lease",
    )
    .bind(Date.now() + leaseMs, lease)
    .first();
  if (!kept) throw new Error("Another sync took over.");
}

export function releaseLease(db: D1Database, lease: string, notBefore = 0) {
  return db
    .prepare(
      `UPDATE sync_state SET lease = NULL, lease_until = 0,
        not_before = max(not_before, ?) WHERE lease = ?`,
    )
    .bind(notBefore, lease)
    .run();
}

export async function allPosts(db: D1Database) {
  const { results } = await db
    .prepare("SELECT * FROM channel_post")
    .all<PostRow>();
  return results;
}

/** Record the intent to post, before posting. */
export function savePosting(
  db: D1Database,
  patrolId: string,
  channelId: string,
  now = Date.now(),
) {
  return db
    .prepare(
      `INSERT INTO channel_post (patrol_id, channel_id, render_hash, posting_since)
      VALUES (?, ?, '', ?)`,
    )
    .bind(patrolId, channelId, now)
    .run();
}

export function savePost(
  db: D1Database,
  patrolId: string,
  messageId: string,
  renderHash: string,
) {
  return db
    .prepare(
      `UPDATE channel_post SET message_id = ?, render_hash = ?, posting_since = NULL
      WHERE patrol_id = ?`,
    )
    .bind(messageId, renderHash, patrolId)
    .run();
}

export function forgetPost(db: D1Database, patrolId: string) {
  return db
    .prepare("DELETE FROM channel_post WHERE patrol_id = ?")
    .bind(patrolId)
    .run();
}
