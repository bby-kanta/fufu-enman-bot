CREATE TABLE IF NOT EXISTS dify_jobs (
  id TEXT PRIMARY KEY,
  task TEXT NOT NULL CHECK (task IN ('agenda', 'facilitate', 'summarize_agreements')),
  month_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'completed', 'failed')),
  topics_json TEXT NOT NULL,
  query TEXT NOT NULL,
  conversation_id TEXT,
  line_target_id TEXT,
  topic_count INTEGER NOT NULL DEFAULT 0,
  result_text TEXT,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  claimed_at INTEGER,
  completed_at INTEGER,
  FOREIGN KEY (line_target_id) REFERENCES line_targets(id)
);

CREATE INDEX IF NOT EXISTS idx_dify_jobs_status_created ON dify_jobs(status, created_at);
