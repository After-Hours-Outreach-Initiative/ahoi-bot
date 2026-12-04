-- Fake website data for local testing. Never deployed.
CREATE TABLE mock_event (
  id                TEXT PRIMARY KEY,
  title             TEXT,
  starts_at         INTEGER NOT NULL,
  meeting_point     TEXT NOT NULL,
  meeting_point_url TEXT,
  spots             INTEGER NOT NULL CHECK (spots > 0),
  min_medic         INTEGER NOT NULL DEFAULT 2,
  min_new           INTEGER NOT NULL DEFAULT 2,
  max_new           INTEGER NOT NULL DEFAULT 4,
  open              INTEGER NOT NULL DEFAULT 1,
  hidden            INTEGER NOT NULL DEFAULT 0,
  cancelled         INTEGER NOT NULL DEFAULT 0
);

-- Discord users who have "linked" their account on the mock website.
CREATE TABLE mock_member (
  discord_id TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'regular' CHECK (kind IN ('regular', 'medic', 'new')),
  access     TEXT NOT NULL DEFAULT 'ok' CHECK (access IN ('ok', 'not_approved', 'signed_out'))
);

-- person is a Discord user ID, or "fake:<uuid>" for signups added on the page.
CREATE TABLE mock_signup (
  event_id TEXT NOT NULL REFERENCES mock_event (id) ON DELETE CASCADE,
  person   TEXT NOT NULL,
  kind     TEXT NOT NULL CHECK (kind IN ('regular', 'medic', 'new')),
  PRIMARY KEY (event_id, person)
);
