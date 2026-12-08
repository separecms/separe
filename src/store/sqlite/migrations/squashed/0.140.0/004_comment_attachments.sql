-- Comment attachments and reactions (feat/comment-attachments, TES-521, 2026-11-23): files attached to a comment and
-- emoji reactions on it (src/comments/attachments.ts, src/comments/reactions.ts; docs/guides/comments.md#attachments).
-- Twin: src/store/postgres/migrations/004_comment_attachments.sql.
--
-- comment_attachments: one row per file of a comment, in order (`position`). The bytes are a private blob
-- (private/<project>/comments/<file>, content-addressed: `file` is <sha1>[-<w>x<h>].<ext>), never a media library asset:
-- no dataset document, GROQ, export, sitemap or public URL ever sees them. `comment_id` is null while the file is
-- uploaded and not yet sent with a comment (a pending upload, kept a day); the row goes with its comment.
-- `uploaded_by`: the person, or the project token without a person. `mime` comes from the bytes, never the name.
CREATE TABLE comment_attachments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  file TEXT NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  pages INTEGER,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX comment_attachments_comment ON comment_attachments (comment_id, position);
CREATE INDEX comment_attachments_pending ON comment_attachments (project_id, uploaded_by, created_at);
CREATE INDEX comment_attachments_file ON comment_attachments (project_id, file);

-- comment_uploads: one row per upload, for the upload rate limit (src/comments/attachments.ts ATTACHMENT_LIMITS.perWindow).
-- Kept apart from comment_attachments, so removing an upload does not give its place back. Rows older than the window
-- are pruned on the next upload.
CREATE TABLE comment_uploads (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX comment_uploads_who ON comment_uploads (project_id, uploaded_by, created_at);

-- comment_reactions: one row per comment, person and emoji (a person reacts with each emoji once). Reactions belong
-- to people (deleting the account deletes them) and go with their comment.
CREATE TABLE comment_reactions (
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (comment_id, user_id, emoji)
);
CREATE INDEX comment_reactions_user ON comment_reactions (user_id, project_id, created_at);
