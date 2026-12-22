-- TES-584: reviews of documents before they go live (src/inbox/document-reviews.ts). A row is one request (or one
-- recorded approval or exception) for exactly one content of a document: content_key is the hash of the draft, or of the
-- version in a release (release_id), and published_key the hash of what went live from it. Any later change of the draft
-- closes the row (state changed) and asks again. authors: the people who changed that content (they do not approve it);
-- approved_by: [{ id, at, comment }]; exception_by and exception_reason: an administrator published without the approval.
-- release_documents.editors: the people who changed a release version, as JSON (NULL: only created_by is known).
-- Twin: src/store/sqlite/migrations/123_document_reviews.sql.
CREATE TABLE document_reviews (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL,
  release_id TEXT,
  doc_type TEXT NOT NULL,
  title TEXT,
  content_key TEXT NOT NULL,
  published_key TEXT,
  rev TEXT,
  state TEXT NOT NULL CHECK (state IN ('open','approved','rejected','changed','published','cancelled')),
  requested_by TEXT NOT NULL,
  requested_kind TEXT NOT NULL,
  requested_label TEXT NOT NULL,
  note TEXT,
  authors TEXT NOT NULL,
  approved_by TEXT,
  exception_by TEXT,
  exception_reason TEXT,
  decided_by TEXT,
  comment TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX document_reviews_document ON document_reviews (dataset_id, document_id, created_at);
CREATE INDEX document_reviews_state ON document_reviews (project_id, state, created_at);
CREATE INDEX document_reviews_live ON document_reviews (dataset_id, state);
ALTER TABLE release_documents ADD COLUMN editors TEXT;
-- Whether a dataset has a live review is cached (src/store/read-cache.ts): a change of it reaches every process.
CREATE TRIGGER separe_changes AFTER INSERT OR DELETE OR UPDATE OF dataset_id, state OR TRUNCATE ON document_reviews FOR EACH STATEMENT EXECUTE FUNCTION separe_notify_change();
