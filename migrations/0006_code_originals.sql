CREATE TABLE IF NOT EXISTS code_originals (
  code_hash TEXT PRIMARY KEY REFERENCES codes(code_hash),
  code TEXT NOT NULL UNIQUE,
  saved_at TEXT NOT NULL
);
