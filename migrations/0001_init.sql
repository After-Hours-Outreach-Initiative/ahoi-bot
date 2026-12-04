-- Maps each website event to the Discord message that shows it.
CREATE TABLE event_messages (
  event_id         TEXT PRIMARY KEY,
  channel_id       TEXT NOT NULL,
  message_id       TEXT NOT NULL,
  -- SHA-256 of the last payload sent, so unchanged events cost no Discord calls.
  last_render_hash TEXT NOT NULL,
  -- 1 once the event dropped out of the website's list and got its final render.
  retired          INTEGER NOT NULL DEFAULT 0,
  updated_at       INTEGER NOT NULL
);
