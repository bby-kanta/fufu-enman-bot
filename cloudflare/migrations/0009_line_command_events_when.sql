-- SQLite cannot alter CHECK constraints; rebuild the table to allow the 'when' command.
CREATE TABLE line_command_events_new (
  webhook_event_id TEXT PRIMARY KEY,
  line_target_id TEXT NOT NULL,
  command TEXT NOT NULL CHECK (command IN ('agenda', 'when')),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (line_target_id) REFERENCES line_targets(id)
);
INSERT INTO line_command_events_new SELECT * FROM line_command_events;
DROP TABLE line_command_events;
ALTER TABLE line_command_events_new RENAME TO line_command_events;
CREATE INDEX IF NOT EXISTS idx_line_command_events_target ON line_command_events(line_target_id, created_at);
