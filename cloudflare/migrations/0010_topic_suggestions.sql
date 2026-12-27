CREATE TABLE topic_suggestions (
  id TEXT PRIMARY KEY,
  topic_id TEXT NOT NULL REFERENCES share_topics(id),
  author_user_id TEXT NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_topic_suggestions_topic ON topic_suggestions(topic_id, created_at);
