CREATE TABLE action_items (
  id TEXT PRIMARY KEY,
  month_key TEXT NOT NULL,
  topic TEXT NOT NULL,
  decision TEXT NOT NULL,
  assignee_role TEXT NOT NULL CHECK (assignee_role IN ('wife', 'husband', 'both')),
  due_date TEXT,
  check_next_month INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL CHECK (status IN ('open', 'done')),
  dedupe_key TEXT NOT NULL UNIQUE,
  dify_conversation_id TEXT,
  dify_message_id TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  completed_at INTEGER,
  completed_by_user_id TEXT
);

CREATE INDEX idx_action_items_assignee_status ON action_items(assignee_role, status, due_date);
CREATE INDEX idx_action_items_month_status ON action_items(month_key, status, created_at);
