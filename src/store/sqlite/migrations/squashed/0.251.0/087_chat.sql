-- Chat channels (TES-833, the `chat` module, src/chat/): people talk to Separe from a team chat (Google Chat first).
--
-- chat_connections: a chat app connected to a project (owner columns as notification_channels: a project's rows have
-- project_id; organization-level apps come later). platform names the adapter (google_chat; slack and teams later, so
-- no CHECK: the code checks it). config holds what is not secret (the Cloud project number, the service account's
-- email); secrets the sealed key (src/lib/secrets.ts). dataset: where the assistant works. shared_spaces: answer in
-- spaces with more people (off: direct messages only). The rest is the connection's state for the Studio.
-- chat_links: a person's verified chat account, per platform workspace (instance-wide: one link serves every project the
-- person may access). platform_user_id is the platform's stable id (Google Chat users/…), never a name or an email.
-- chat_link_codes: one-time codes a person sends to the app ("link <code>"), stored as their SHA-256.
-- chat_threads: one assistant conversation per connection, chat thread and person; the newest direct-message thread
-- of a person is where approvals and notices go.
-- chat_events: the durable inbound queue (src/lib/queue.ts): one row per platform message, unique per connection, so a
-- retried delivery is answered once and an answer survives a restart after the webhook returned. payload is cleared
-- when the row is finished.
-- Twin: src/store/postgres/migrations/087_chat.sql.
CREATE TABLE chat_connections (
  id TEXT PRIMARY KEY,
  organization_id TEXT REFERENCES organizations(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  name TEXT NOT NULL,
  dataset TEXT,
  config TEXT NOT NULL DEFAULT '{}',
  secrets TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  shared_spaces INTEGER NOT NULL DEFAULT 0,
  last_event_at TEXT,
  last_sent_at TEXT,
  last_failed_at TEXT,
  last_error TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX chat_connections_project ON chat_connections (project_id);
CREATE TABLE chat_links (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  workspace TEXT NOT NULL DEFAULT '',
  platform_user_id TEXT NOT NULL,
  display_name TEXT,
  connection_id TEXT,
  linked_at TEXT NOT NULL,
  last_used_at TEXT,
  UNIQUE (platform, workspace, platform_user_id)
);
CREATE INDEX chat_links_user ON chat_links (user_id);
CREATE TABLE chat_link_codes (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX chat_link_codes_user ON chat_link_codes (user_id);
CREATE TABLE chat_threads (
  connection_id TEXT NOT NULL REFERENCES chat_connections(id) ON DELETE CASCADE,
  thread_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  direct INTEGER NOT NULL DEFAULT 0,
  conversation_id TEXT,
  last_bot_message TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (connection_id, thread_id, user_id)
);
CREATE INDEX chat_threads_user ON chat_threads (user_id, connection_id, direct);
CREATE TABLE chat_events (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES chat_connections(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','done','failed','skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  lease_until INTEGER,
  last_error TEXT,
  created_at TEXT NOT NULL,
  completed_at TEXT,
  UNIQUE (connection_id, message_id)
);
CREATE INDEX chat_events_due ON chat_events (next_attempt_at) WHERE status = 'pending';
