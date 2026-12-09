-- The issues report (TES-739): GET /data/issues lists the documents with errors and those whose only problems are
-- warnings about stray data (ContentStore.issues). The errors come from documents_invalid; this index serves the
-- warnings, so the report reads only the documents that have issues instead of every row of the dataset.
-- Twin: src/store/sqlite/migrations/044_documents_warned.sql.
CREATE INDEX documents_warned ON documents(dataset_id, type) WHERE warning_count > 0;
