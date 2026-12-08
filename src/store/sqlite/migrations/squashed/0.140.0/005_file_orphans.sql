-- Other files (TES-587, 2026-11-23): the orphans report of each project (src/files/orphans.ts;
-- docs/guides/images-and-media.md#orphaned-files). Twin: src/store/postgres/migrations/005_file_orphans.sql.
--
-- An orphan is a private blob of the project (private/<project>/…) that no file source references any more: no comment
-- attachment, no private asset document (live or in the Trash), no plugin source. The scan runs as a background job
-- (app.jobs `file-orphans`, daily, and on request) and stores its last result here: `status` is running, done or
-- failed; `report` is the JSON list of orphans found (key, size, modified time) with the totals. A cleanup re-checks
-- every file before it deletes it, so a stale report never removes a file that is used again. The row goes with its
-- project.
CREATE TABLE file_orphan_reports (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  requested_at TEXT,
  started_at TEXT,
  finished_at TEXT,
  error TEXT,
  report TEXT
);
