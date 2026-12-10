-- MS System v2 - Phase 1 (users, sessions, audit)
-- New tables only, prefixed v2_. Nothing existing is altered or dropped.
CREATE TABLE IF NOT EXISTS v2_users (
  co TEXT NOT NULL,
  u TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  perms TEXT,                 -- JSON array of extra permissions (optional)
  br TEXT,                    -- branch (optional)
  active INTEGER NOT NULL DEFAULT 1,
  salt TEXT NOT NULL,
  h TEXT NOT NULL,            -- PBKDF2-SHA256 hash (hex)
  iter INTEGER NOT NULL,
  bad INTEGER NOT NULL DEFAULT 0,
  lock_until INTEGER NOT NULL DEFAULT 0,
  must_change INTEGER NOT NULL DEFAULT 0,
  last INTEGER,
  "by" TEXT,
  at INTEGER,
  PRIMARY KEY (co, u)
);
CREATE TABLE IF NOT EXISTS v2_sessions (
  h TEXT PRIMARY KEY,         -- SHA-256 of the session token
  co TEXT NOT NULL,
  u TEXT NOT NULL,
  ip TEXT,
  ua TEXT,
  at INTEGER NOT NULL,
  exp INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS v2_sessions_u ON v2_sessions (co, u);
CREATE TABLE IF NOT EXISTS v2_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  co TEXT NOT NULL,
  at INTEGER NOT NULL,
  u TEXT,
  act TEXT NOT NULL,
  ref TEXT,
  info TEXT,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS v2_audit_co_at ON v2_audit (co, at);
