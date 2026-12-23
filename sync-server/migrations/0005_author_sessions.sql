-- Independent of reader sign-in and permanent automation credentials.
CREATE TABLE IF NOT EXISTS author_sessions (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS author_sessions_expiry ON author_sessions(expires_at);
