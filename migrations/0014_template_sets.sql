CREATE TABLE IF NOT EXISTS set_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  published INTEGER NOT NULL DEFAULT 1 CHECK (published IN (0, 1)),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  shots_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS set_jobs (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL REFERENCES wallets(token_hash),
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  template_id TEXT NOT NULL,
  template_version INTEGER NOT NULL CHECK (template_version >= 1),
  template_snapshot_json TEXT NOT NULL,
  reference_key TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'completed', 'partial', 'failed', 'unknown')),
  quoted_cost INTEGER NOT NULL CHECK (quoted_cost > 0),
  refunded_count INTEGER NOT NULL DEFAULT 0 CHECK (refunded_count >= 0 AND refunded_count <= quoted_cost),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  selection_token TEXT,
  error_code TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE(token_hash, request_id)
);

CREATE INDEX IF NOT EXISTS set_jobs_owner_created ON set_jobs(token_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS set_jobs_state_created ON set_jobs(state, created_at ASC);
CREATE UNIQUE INDEX IF NOT EXISTS set_jobs_one_active_per_owner ON set_jobs(token_hash) WHERE state IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS set_job_slots (
  job_id TEXT NOT NULL REFERENCES set_jobs(id),
  slot_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  asset_id TEXT NOT NULL,
  label TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('edit', 'keep')),
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'ready', 'failed', 'unknown')),
  selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
  result_key TEXT,
  result_mime TEXT,
  width INTEGER,
  height INTEGER,
  error_code TEXT,
  error TEXT,
  upstream_request_id TEXT,
  settlement_claim TEXT,
  resolved_by TEXT,
  resolved_action TEXT CHECK (resolved_action IS NULL OR resolved_action IN ('refund', 'mark_ready', 'keep_charged')),
  resolved_reason TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT,
  PRIMARY KEY (job_id, slot_id)
);

CREATE INDEX IF NOT EXISTS set_job_slots_state ON set_job_slots(state, updated_at);

CREATE TABLE IF NOT EXISTS set_credit_ledger (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL REFERENCES wallets(token_hash),
  job_id TEXT NOT NULL REFERENCES set_jobs(id),
  slot_id TEXT,
  delta INTEGER NOT NULL CHECK (delta != 0),
  kind TEXT NOT NULL CHECK (kind IN ('charge', 'slot_refund', 'admin_slot_refund')),
  actor TEXT NOT NULL,
  reason TEXT NOT NULL,
  claim TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS set_credit_ledger_job ON set_credit_ledger(job_id, created_at);

CREATE TABLE IF NOT EXISTS set_queue_tasks (
  job_id TEXT PRIMARY KEY REFERENCES set_jobs(id),
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'unknown')),
  worker_id TEXT,
  lease_expires_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS set_queue_tasks_poll ON set_queue_tasks(state, created_at ASC);
