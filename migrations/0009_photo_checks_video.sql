CREATE TABLE IF NOT EXISTS photo_v2_checks (
 id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES photo_v2_projects(id),
 request_id TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('sources','selection')),
 fingerprint TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('running','completed','failed','unknown')),
 report_json TEXT, created_at TEXT NOT NULL, UNIQUE(project_id,request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS photo_v2_one_check ON photo_v2_checks(project_id) WHERE state='running';
CREATE TABLE IF NOT EXISTS video_tasks (
 id TEXT PRIMARY KEY, token_hash TEXT NOT NULL REFERENCES wallets(token_hash),
 request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, source_asset_id TEXT NOT NULL REFERENCES photo_v2_assets(id),
 template_id TEXT NOT NULL, model TEXT NOT NULL, duration INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('draft','submitting','queued','running','unknown','failed','ready','accepted','rejected')),
 quote_json TEXT NOT NULL, provider_task_id TEXT, media_key TEXT, error TEXT, review_json TEXT,
 check_locked_at TEXT, parent_task_id TEXT REFERENCES video_tasks(id),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(token_hash,request_id)
);
CREATE INDEX IF NOT EXISTS video_tasks_owner ON video_tasks(token_hash,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS video_one_provider_id ON video_tasks(provider_task_id) WHERE provider_task_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS video_one_active_generation ON video_tasks(token_hash,source_asset_id,template_id,model,duration)
 WHERE state IN ('submitting','queued','running','unknown');
CREATE TABLE IF NOT EXISTS video_inspections (
 task_id TEXT PRIMARY KEY REFERENCES video_tasks(id), report_json TEXT NOT NULL, created_at TEXT NOT NULL
);
