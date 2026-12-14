-- Automations, versions (TES-774): a short note on a saved version that says where it came from, for the version
-- list: "Restored from version 3" (a rollback saves the old definition as a new version) or the template it was
-- created from. NULL: an ordinary save (and versions saved before this column).
-- Twin: src/store/postgres/migrations/069_automation_version_note.sql.
ALTER TABLE automation_versions ADD COLUMN note TEXT;
