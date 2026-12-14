-- Restricted documents (TES-556, src/sharing/): a document shared with chosen people only. A row in
-- restricted_documents restricts the document (by base id, every version, its history and the Trash; pages below it
-- inherit the restriction); document_access lists the people who may open it and their level. Project admins always
-- read restricted documents. The restriction outlives its people: removing the last person keeps the document
-- restricted (to admins). Both tables are in the read cache (src/store/read-cache.ts TRACKED_TABLES). Twin: src/store/sqlite/migrations/080_document_access.sql.
CREATE TABLE restricted_documents (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  doc_id TEXT NOT NULL,
  restricted_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, doc_id)
);
CREATE INDEX restricted_documents_project ON restricted_documents (project_id);
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON restricted_documents FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();
CREATE TABLE document_access (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
  doc_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  level TEXT NOT NULL CHECK (level IN ('view','comment','edit','full')),
  added_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (dataset_id, doc_id, user_id)
);
CREATE INDEX document_access_project ON document_access (project_id);
CREATE INDEX document_access_user ON document_access (user_id);
CREATE TRIGGER tessera_changes AFTER INSERT OR DELETE OR UPDATE OR TRUNCATE ON document_access FOR EACH STATEMENT EXECUTE FUNCTION tessera_notify_change();
