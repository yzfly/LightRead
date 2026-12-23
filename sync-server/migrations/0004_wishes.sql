-- A single revision covers the text, file references, visibility and one-use grant.
CREATE TABLE IF NOT EXISTS wishes (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  source TEXT NOT NULL,
  state TEXT NOT NULL,
  payload TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  expires INTEGER,
  parent TEXT,
  grant_hash TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS wishes_owner ON wishes(owner, updated DESC, id);
CREATE INDEX IF NOT EXISTS wishes_time ON wishes(updated DESC, id);
CREATE INDEX IF NOT EXISTS wishes_expiry ON wishes(expires) WHERE expires IS NOT NULL;
