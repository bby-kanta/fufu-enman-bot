CREATE TABLE users (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL UNIQUE CHECK (role IN ('wife', 'husband')),
  display_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE connector_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  revoked_at INTEGER,
  last_used_at INTEGER
);

CREATE INDEX idx_connector_tokens_user_id ON connector_tokens(user_id);

CREATE TABLE share_topics (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK (role IN ('wife', 'husband')),
  month_key TEXT NOT NULL,
  title TEXT NOT NULL,
  situation TEXT NOT NULL,
  feelings_or_impact TEXT NOT NULL,
  request TEXT NOT NULL,
  desired_outcome TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  approval_token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'cancelled', 'withdrawn')),
  idempotency_key TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  approved_at INTEGER,
  cancelled_at INTEGER,
  withdrawn_at INTEGER
);

CREATE UNIQUE INDEX idx_share_topics_user_idempotency
  ON share_topics(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_share_topics_user_status ON share_topics(user_id, status, created_at);
CREATE INDEX idx_share_topics_central ON share_topics(status, month_key, created_at);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'central', 'approval_page', 'system')),
  actor_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_audit_logs_target ON audit_logs(target_type, target_id, created_at);
CREATE INDEX idx_audit_logs_created_at ON audit_logs(created_at);
