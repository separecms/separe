-- The record layout (TES-636, 2026-11-27): the view layout that is a form creating one document is called "record",
-- so it does not read like the website forms of the forms module. Saved database views keep their layout under the
-- new key.
-- Twin: src/store/postgres/migrations/021_record_layout.sql.
UPDATE saved_views SET layout = 'record' WHERE kind = 'documents' AND layout = 'form';
