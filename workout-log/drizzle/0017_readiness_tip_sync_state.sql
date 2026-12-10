CREATE TABLE IF NOT EXISTS readiness_tip_sync_state (
  source TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'running', 'success', 'error')),
  task_id TEXT,
  attempt_id TEXT,
  last_attempt_at INTEGER,
  last_success_at INTEGER,
  result_message TEXT,
  error_message TEXT
);
