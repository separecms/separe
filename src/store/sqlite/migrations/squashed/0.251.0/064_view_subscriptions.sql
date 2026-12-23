-- Subscriptions to a saved view (TES-771, src/inbox/subscriptions.ts): "Notify me" on a list view (saved_views, kind
-- view) tells the person in the Inbox when a document enters it. `seen` (JSON): the ids that matched at the last check,
-- so only new matches notify. Twin: src/store/postgres/migrations/064_view_subscriptions.sql.
CREATE TABLE view_subscriptions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  view_id TEXT NOT NULL,
  type TEXT NOT NULL,
  dataset TEXT NOT NULL,
  seen TEXT NOT NULL DEFAULT '[]',
  checked_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, project_id, view_id)
);
CREATE INDEX view_subscriptions_project ON view_subscriptions (project_id);
