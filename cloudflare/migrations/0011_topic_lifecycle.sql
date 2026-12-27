ALTER TABLE share_topics ADD COLUMN lifecycle TEXT NOT NULL DEFAULT 'undiscussed' CHECK (lifecycle IN ('undiscussed', 'monitoring', 'done', 'dropped'));

CREATE TABLE topic_progress (
  id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL REFERENCES share_topics(id),
  progress_date TEXT NOT NULL,
  conclusion TEXT NOT NULL,
  author_user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_topic_progress_topic_date ON topic_progress(topic_id, progress_date);

ALTER TABLE action_items ADD COLUMN topic_id TEXT REFERENCES share_topics(id);
CREATE INDEX idx_action_items_topic ON action_items(topic_id, status);
