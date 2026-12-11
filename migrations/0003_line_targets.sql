CREATE TABLE IF NOT EXISTS line_targets (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('group', 'room', 'user')),
  target_id TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_line_targets_active_type ON line_targets(active, target_type);

CREATE UNIQUE INDEX IF NOT EXISTS idx_line_targets_one_active_per_type
ON line_targets(target_type)
WHERE active = 1;
