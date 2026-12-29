CREATE TABLE IF NOT EXISTS photo_v2_projects (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL REFERENCES wallets(token_hash),
  name TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  version INTEGER NOT NULL DEFAULT 1,
  reference_asset_id TEXT,
  base_asset_id TEXT,
  main_asset_id TEXT,
  confirmed_asset_id TEXT,
  selected_ids_json TEXT NOT NULL DEFAULT '[]',
  caption TEXT NOT NULL DEFAULT '',
  caption_selection_json TEXT NOT NULL DEFAULT '[]',
  job_id TEXT REFERENCES jobs(id),
  generated_count INTEGER NOT NULL DEFAULT 0,
  repair_count INTEGER NOT NULL DEFAULT 0,
  caption_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS photo_v2_projects_owner ON photo_v2_projects(token_hash,updated_at);
CREATE TABLE IF NOT EXISTS photo_v2_assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES photo_v2_projects(id),
  role TEXT NOT NULL CHECK(role IN ('reference','base','daily','main','environment','repair')),
  state TEXT NOT NULL CHECK(state IN ('candidate','accepted','rejected','uncertain')),
  storage_key TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  parent_asset_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS photo_v2_assets_project ON photo_v2_assets(project_id,created_at);
CREATE TABLE IF NOT EXISTS photo_v2_actions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES photo_v2_projects(id),
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('main','environment','repair','caption')),
  state TEXT NOT NULL CHECK(state IN ('running','completed','failed','unknown')),
  asset_id TEXT,
  error_code TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE(project_id,request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS photo_v2_one_running_action ON photo_v2_actions(project_id) WHERE state='running';
CREATE TABLE IF NOT EXISTS photo_v2_review_retries (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES photo_v2_projects(id),
  request_id TEXT NOT NULL,
  original_action_id TEXT NOT NULL REFERENCES photo_v2_actions(id),
  candidate_asset_id TEXT NOT NULL REFERENCES photo_v2_assets(id),
  state TEXT NOT NULL CHECK(state IN ('running','completed','failed','unknown')),
  error_code TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  UNIQUE(project_id),
  UNIQUE(project_id,request_id)
);
