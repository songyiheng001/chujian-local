-- 社区只提供身份；初见钱包、订单、创作次数和作品继续引用原账户。
ALTER TABLE customer_accounts ADD COLUMN password_login_enabled INTEGER NOT NULL DEFAULT 1 CHECK (password_login_enabled IN (0, 1));

CREATE TABLE IF NOT EXISTS customer_identity_links (
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customer_accounts(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (issuer, subject),
  UNIQUE (issuer, customer_id)
);

CREATE TABLE IF NOT EXISTS customer_sso_flows (
  state_hash TEXT PRIMARY KEY,
  browser_hash TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('login', 'bind')),
  customer_id TEXT REFERENCES customer_accounts(id),
  credential_version TEXT,
  customer_session_hash TEXT,
  return_to TEXT NOT NULL,
  confirm_switch INTEGER NOT NULL DEFAULT 0 CHECK (confirm_switch IN (0, 1)),
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS customer_sso_flows_expiry ON customer_sso_flows(expires_at);
