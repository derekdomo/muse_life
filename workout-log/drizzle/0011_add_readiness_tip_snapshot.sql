CREATE TABLE IF NOT EXISTS readiness_tip_snapshot (
  id INTEGER PRIMARY KEY,
  payload TEXT NOT NULL,
  source_updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
