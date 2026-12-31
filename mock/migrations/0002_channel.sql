-- Patrol end times, a sign-up cutoff, and names on the roster.
ALTER TABLE mock_event ADD COLUMN ends_at INTEGER NOT NULL DEFAULT 0;
-- Sign-ups close this long after the start, like the real site.
ALTER TABLE mock_event ADD COLUMN cutoff_minutes INTEGER NOT NULL DEFAULT 30;
UPDATE mock_event SET ends_at = starts_at + 3 * 3600000;

ALTER TABLE mock_signup ADD COLUMN name TEXT NOT NULL DEFAULT 'Test V.';
ALTER TABLE mock_signup ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;

-- Members can also be inactive.
CREATE TABLE mock_member_new (
  discord_id TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'regular' CHECK (kind IN ('regular', 'medic', 'new')),
  access     TEXT NOT NULL DEFAULT 'ok' CHECK (access IN ('ok', 'not_approved', 'signed_out', 'inactive'))
);
INSERT INTO mock_member_new SELECT * FROM mock_member;
DROP TABLE mock_member;
ALTER TABLE mock_member_new RENAME TO mock_member;
