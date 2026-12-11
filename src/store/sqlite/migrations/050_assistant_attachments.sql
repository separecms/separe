-- Attachments of the Studio assistant (TES-770): an image, a PDF or a text file a person attaches to their message.
-- The bytes are a private blob (private/<project>/assistant/<id>.<ext>, private/_instance/assistant/… outside
-- projects; no public route resolves them); this row says whose it is and where it belongs. Only its owner reads it,
-- and it goes with its conversation (deleted, or removed by the AI retention). conversation_id and message_id are NULL
-- while it waits to be sent (such rows are deleted after a day).
-- Twin: src/store/postgres/migrations/050_assistant_attachments.sql.
CREATE TABLE ai_attachments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  conversation_id TEXT,
  message_id TEXT,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  kind TEXT NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  est_tokens INTEGER NOT NULL DEFAULT 0,
  blob_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX ai_attachments_conversation ON ai_attachments (conversation_id);
CREATE INDEX ai_attachments_owner ON ai_attachments (user_id, created_at);
