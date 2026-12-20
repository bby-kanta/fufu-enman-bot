CREATE TABLE IF NOT EXISTS line_command_events (
  webhook_event_id TEXT PRIMARY KEY,
  line_target_id TEXT NOT NULL,
  command TEXT NOT NULL CHECK (command IN ('agenda')),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (line_target_id) REFERENCES line_targets(id)
);

CREATE INDEX IF NOT EXISTS idx_line_command_events_target ON line_command_events(line_target_id, created_at);
