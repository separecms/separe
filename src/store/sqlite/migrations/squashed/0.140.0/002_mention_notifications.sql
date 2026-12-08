-- Mentions of people in page text (feat/person-mentions, TES-482 N3, 2026-11-23): a person's in-app notifications of a
-- mention { _type: "mention", user } that a saved document added (src/comments/mentions.ts; docs/guides/notion-style-pages.md#mentions-of-people).
-- Twin: src/store/postgres/migrations/002_mention_notifications.sql.
--
-- One row per person, document and mention (`mention_key`, the mention's _key): a retried or racing save never
-- notifies twice. No text is stored: the excerpt is read from the document when the notifications are listed, and only
-- while the person may still read it. `document_created_at` tells this document from an earlier one with the same id.
-- `block`: the _key of the block the mention is in (the Studio opens the page there). `emailed_at`: when an email went
-- out for it (at most one per person and document in 15 minutes).
CREATE TABLE mention_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  document_type TEXT NOT NULL,
  document_created_at TEXT NOT NULL,
  mention_key TEXT NOT NULL,
  field TEXT NOT NULL,
  block TEXT,
  author_kind TEXT NOT NULL,
  author_id TEXT NOT NULL,
  agent TEXT,
  created_at TEXT NOT NULL,
  read_at TEXT,
  emailed_at TEXT
);
CREATE UNIQUE INDEX mention_notifications_one ON mention_notifications (user_id, dataset_id, document_id, mention_key);
CREATE INDEX mention_notifications_user ON mention_notifications (user_id, project_id, created_at);
CREATE INDEX mention_notifications_document ON mention_notifications (dataset_id, document_id);
