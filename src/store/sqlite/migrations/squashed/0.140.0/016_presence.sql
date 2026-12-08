-- Real-time collaboration (TES-434, 2026-11-25): who has a document open, and in which field (src/live/presence.ts;
-- docs/guides/collaboration.md; internal/realtime-design.md#presence). Twin: src/store/postgres/migrations/016_presence.sql.
--
-- One row per document and session: a Studio tab (its random session id) of a principal (`user:<id>`, `token:<id>`, …;
-- the session is scoped to it, so a guessed session id never touches someone else's row), or an agent that just wrote
-- (`kind` agent, a short expiry). `author` is the user or token id the name is read from when the list is shown;
-- `label` the agent's name. Rows past `expires_at` are ignored and swept; a closed live stream removes its session's
-- rows. Presence is ephemeral: nothing here is history, and the rows go with their project and dataset.
CREATE TABLE presence (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  principal TEXT NOT NULL,
  session TEXT NOT NULL,
  document_type TEXT NOT NULL,
  path TEXT,
  state TEXT NOT NULL,
  kind TEXT NOT NULL,
  author TEXT NOT NULL,
  label TEXT,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (project_id, dataset_id, document_id, principal, session)
);
CREATE INDEX presence_dataset ON presence (dataset_id, expires_at);
CREATE INDEX presence_principal ON presence (principal, session);
