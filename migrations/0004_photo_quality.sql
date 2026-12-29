CREATE TABLE IF NOT EXISTS job_quality_events (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  stage TEXT NOT NULL,
  scene_index INTEGER,
  attempt INTEGER NOT NULL DEFAULT 0,
  decision TEXT NOT NULL CHECK(decision IN ('pass','reject','uncertain','error')),
  issues TEXT NOT NULL,
  checks TEXT NOT NULL,
  version TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS quality_events_job ON job_quality_events(job_id,created_at);
CREATE TABLE IF NOT EXISTS generation_calls (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id),
  stage TEXT NOT NULL,
  scene_index INTEGER,
  attempt INTEGER NOT NULL DEFAULT 0,
  model TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('started','succeeded','failed','unknown')),
  request_id TEXT,
  usage_json TEXT NOT NULL DEFAULT '{}',
  error_code TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS generation_calls_job ON generation_calls(job_id,created_at);
