export interface EventMessageRow {
  event_id: string;
  channel_id: string;
  message_id: string;
  last_render_hash: string;
  retired: number;
  updated_at: number;
}

export function getRow(db: D1Database, eventId: string) {
  return db
    .prepare("SELECT * FROM event_messages WHERE event_id = ?")
    .bind(eventId)
    .first<EventMessageRow>();
}

export async function allRows(db: D1Database) {
  const { results } = await db
    .prepare("SELECT * FROM event_messages")
    .all<EventMessageRow>();
  return results;
}

export function saveRow(
  db: D1Database,
  row: Omit<EventMessageRow, "updated_at">,
) {
  return db
    .prepare(
      `INSERT INTO event_messages (event_id, channel_id, message_id, last_render_hash, retired, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO UPDATE SET channel_id = excluded.channel_id,
        message_id = excluded.message_id, last_render_hash = excluded.last_render_hash,
        retired = excluded.retired, updated_at = excluded.updated_at`,
    )
    .bind(
      row.event_id,
      row.channel_id,
      row.message_id,
      row.last_render_hash,
      row.retired,
      Date.now(),
    )
    .run();
}

export function deleteRow(db: D1Database, eventId: string) {
  return db
    .prepare("DELETE FROM event_messages WHERE event_id = ?")
    .bind(eventId)
    .run();
}

/** Forget retired events after 30 days. Their Discord posts stay as they are. */
export function pruneRetired(db: D1Database) {
  return db
    .prepare("DELETE FROM event_messages WHERE retired = 1 AND updated_at < ?")
    .bind(Date.now() - 30 * 86_400_000)
    .run();
}
