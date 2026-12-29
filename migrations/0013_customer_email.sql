-- 邮箱只在验证成功后成为登录身份；不从历史用户名推断，也不改写原钱包和订单。
ALTER TABLE customer_accounts ADD COLUMN email TEXT;
ALTER TABLE customer_accounts ADD COLUMN email_key TEXT;
ALTER TABLE customer_accounts ADD COLUMN email_verified_at TEXT;
CREATE UNIQUE INDEX customer_accounts_verified_email ON customer_accounts(email_key)
  WHERE email_verified_at IS NOT NULL;

-- 六位验证码仅保存绑定请求号、邮箱和用途的 HMAC；时间单位为毫秒。
CREATE TABLE customer_email_challenges (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('register','reset','bind')),
  customer_id TEXT REFERENCES customer_accounts(id),
  credential_version TEXT,
  customer_session_hash TEXT,
  guest_wallet_hash TEXT REFERENCES wallets(token_hash),
  code_digest TEXT NOT NULL,
  eligible INTEGER NOT NULL CHECK (eligible IN (0,1)),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_token TEXT
);
CREATE INDEX customer_email_challenges_email_created ON customer_email_challenges(email,created_at);
CREATE INDEX customer_email_challenges_customer_unused ON customer_email_challenges(customer_id) WHERE used_at IS NULL;

-- CHECK 在批处理事务内阻止超额；任何一项超额均回滚整组发送配额。
CREATE TABLE customer_email_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK (count > 0),
  window_started_at INTEGER NOT NULL,
  max_count INTEGER NOT NULL CHECK (max_count > 0),
  CONSTRAINT customer_email_rate_limit CHECK (count <= max_count)
);
