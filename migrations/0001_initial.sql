CREATE TABLE IF NOT EXISTS wallets (
  token_hash TEXT PRIMARY KEY,
  credits INTEGER NOT NULL DEFAULT 0 CHECK (credits >= 0)
);

CREATE TABLE IF NOT EXISTS codes (
  code_hash TEXT PRIMARY KEY,
  credits INTEGER NOT NULL CHECK (credits > 0),
  redeemed_by TEXT
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL REFERENCES wallets(token_hash),
  request_id TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed')),
  r2_key TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS jobs_owner_created ON jobs(token_hash, created_at);

CREATE TABLE IF NOT EXISTS code_controls (
  code_hash TEXT PRIMARY KEY REFERENCES codes(code_hash),
  disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0,1)),
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS wallet_sessions (session_hash TEXT PRIMARY KEY, token_hash TEXT NOT NULL REFERENCES wallets(token_hash));
CREATE TABLE IF NOT EXISTS wallet_recovery (recovery_hash TEXT PRIMARY KEY, token_hash TEXT NOT NULL REFERENCES wallets(token_hash), created_at TEXT NOT NULL);
