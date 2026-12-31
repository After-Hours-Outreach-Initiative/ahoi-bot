-- The whole channel is now kept in line by one job, instead of one per event.
CREATE TABLE channel_post (
  patrol_id     TEXT PRIMARY KEY,
  channel_id    TEXT NOT NULL,
  -- NULL while the post is being created. If that run dies, the next one finds
  -- the message in the channel, so nothing is posted twice.
  message_id    TEXT,
  -- SHA-256 of the last content sent, so unchanged posts cost no Discord calls.
  render_hash   TEXT NOT NULL,
  posting_since INTEGER,
  CHECK ((message_id IS NULL) = (posting_since IS NOT NULL))
);

INSERT INTO channel_post (patrol_id, channel_id, message_id, render_hash)
SELECT event_id, channel_id, message_id, '' FROM event_messages;

DROP TABLE event_messages;

-- One row: who is syncing now, and how long Discord asked us to wait.
CREATE TABLE sync_state (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  lease       TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  not_before  INTEGER NOT NULL DEFAULT 0
);
INSERT INTO sync_state (id) VALUES (1);
