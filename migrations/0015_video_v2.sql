-- 视频 2.0 升级：支持单图与套图双来源、prompt 快照冻结、统一账户扣次台账、轻量用户反馈与租约锁校验。
-- 本迁移在 PRAGMA foreign_keys = ON 下零损执行，不使用事务/PRAGMA 控制语句。

CREATE TABLE video_inspections_backup (
  task_id TEXT PRIMARY KEY,
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

INSERT INTO video_inspections_backup(task_id, report_json, created_at)
SELECT task_id, report_json, created_at FROM video_inspections;

DROP TABLE video_inspections;

CREATE TABLE video_tasks_v2 (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL REFERENCES wallets(token_hash),
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  source_kind TEXT NOT NULL DEFAULT 'photo_asset' CHECK(source_kind IN ('photo_asset', 'set_slot')),
  source_asset_id TEXT REFERENCES photo_v2_assets(id),
  source_set_job_id TEXT,
  source_set_slot_id TEXT,
  source_digest TEXT,
  template_id TEXT NOT NULL,
  template_version TEXT,
  prompt_snapshot TEXT,
  negative_prompt_snapshot TEXT,
  model TEXT NOT NULL,
  duration INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('draft', 'submitting', 'queued', 'running', 'unknown', 'failed', 'ready', 'accepted', 'rejected')),
  quote_json TEXT NOT NULL,
  cost_credits INTEGER NOT NULL DEFAULT 0,
  billing_state TEXT NOT NULL DEFAULT 'uncharged' CHECK(billing_state IN ('uncharged', 'charged', 'refunded')),
  provider_task_id TEXT,
  media_key TEXT,
  error TEXT,
  review_json TEXT,
  check_locked_at TEXT,
  check_lock_owner TEXT,
  parent_task_id TEXT REFERENCES video_tasks_v2(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(token_hash, request_id)
);

INSERT INTO video_tasks_v2(
  id, token_hash, request_id, fingerprint,
  source_kind, source_asset_id, source_set_job_id, source_set_slot_id, source_digest,
  template_id, template_version, prompt_snapshot, negative_prompt_snapshot,
  model, duration, state, quote_json, cost_credits, billing_state,
  provider_task_id, media_key, error, review_json,
  check_locked_at, check_lock_owner, parent_task_id, created_at, updated_at
)
SELECT
  id, token_hash, request_id, fingerprint,
  'photo_asset', source_asset_id, NULL, NULL, NULL,
  template_id, NULL, NULL, NULL,
  model, duration, state, quote_json, 0, 'uncharged',
  provider_task_id, media_key, error, review_json,
  check_locked_at, NULL, NULL, created_at, updated_at
FROM video_tasks;

UPDATE video_tasks_v2
SET parent_task_id = (SELECT old.parent_task_id FROM video_tasks old WHERE old.id = video_tasks_v2.id)
WHERE EXISTS (SELECT 1 FROM video_tasks old WHERE old.id = video_tasks_v2.id AND old.parent_task_id IS NOT NULL);

DROP TABLE video_tasks;
ALTER TABLE video_tasks_v2 RENAME TO video_tasks;

CREATE INDEX IF NOT EXISTS video_tasks_owner ON video_tasks(token_hash, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS video_one_provider_id ON video_tasks(provider_task_id) WHERE provider_task_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS video_one_active_generation ON video_tasks(
  token_hash,
  source_kind,
  COALESCE(source_asset_id, ''),
  COALESCE(source_set_job_id, ''),
  COALESCE(source_set_slot_id, ''),
  template_id,
  model,
  duration
) WHERE state IN ('submitting', 'queued', 'running', 'unknown');

CREATE TABLE video_inspections (
  task_id TEXT PRIMARY KEY REFERENCES video_tasks(id),
  report_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

INSERT INTO video_inspections(task_id, report_json, created_at)
SELECT task_id, report_json, created_at FROM video_inspections_backup;

DROP TABLE video_inspections_backup;

CREATE TABLE IF NOT EXISTS video_credit_ledger (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES video_tasks(id),
  token_hash TEXT NOT NULL REFERENCES wallets(token_hash),
  kind TEXT NOT NULL CHECK(kind IN ('charge', 'refund')),
  delta INTEGER NOT NULL,
  claim TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(task_id, kind)
);

CREATE INDEX IF NOT EXISTS video_credit_ledger_owner ON video_credit_ledger(token_hash, created_at);

CREATE TABLE IF NOT EXISTS video_feedback (
  task_id TEXT PRIMARY KEY REFERENCES video_tasks(id),
  token_hash TEXT NOT NULL REFERENCES wallets(token_hash),
  rating TEXT NOT NULL CHECK(rating IN ('satisfied', 'unsatisfied')),
  tags_json TEXT NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
