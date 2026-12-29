-- 新客首张免费试看套图预览表（账号级限 1 次，独立于付费套图任务与余额账本）
CREATE TABLE IF NOT EXISTS set_trials (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL UNIQUE REFERENCES customer_accounts(id),
  token_hash TEXT NOT NULL REFERENCES wallets(token_hash),
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  template_id TEXT NOT NULL,
  template_version INTEGER NOT NULL,
  template_snapshot_json TEXT NOT NULL,
  first_slot_id TEXT NOT NULL,
  quoted_cost INTEGER NOT NULL CHECK (quoted_cost > 0),
  reference_key TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  original_key TEXT,
  preview_key TEXT,
  result_mime TEXT,
  width INTEGER,
  height INTEGER,
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'ready', 'failed', 'unknown', 'unlocked')),
  error_code TEXT,
  error_message TEXT,
  worker_id TEXT,
  lease_expires_at TEXT,
  upstream_request_id TEXT,
  unlock_order_id TEXT,
  converted_job_id TEXT UNIQUE REFERENCES set_jobs(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE(token_hash, request_id)
);

CREATE INDEX IF NOT EXISTS idx_set_trials_state_created ON set_trials(state, created_at);
CREATE INDEX IF NOT EXISTS idx_set_trials_owner_created ON set_trials(token_hash, created_at DESC);
