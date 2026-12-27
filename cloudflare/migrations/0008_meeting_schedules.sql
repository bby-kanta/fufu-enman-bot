CREATE TABLE meeting_schedules (
  id TEXT PRIMARY KEY,
  month_key TEXT NOT NULL UNIQUE,
  meeting_date TEXT NOT NULL,
  note TEXT,
  decided_by_user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
