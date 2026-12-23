-- TES-925: the snapshots of projects that were deleted for good and whose files are still stored (src/backups/kept.ts).
-- One row per snapshot and target. The rows are written in the step that begins the final deletion, so they do not
-- depend on the activity log, and nothing references another table: a row outlives its project, its target and its
-- organization, and goes only when the files are gone or a person takes it off the list.
--   organization_id     who sees it and may delete it: the project's organization, or the owner of the target when the
--                       project had moved away from it (moved = 1). NULL: no record says it (instance admins only).
--   own_target          the project's own target as it was stored (its secrets sealed), only while a person's delete of
--                       these files waits to be done: the target's row went with the project.
--   summary             as snapshots.summary.
--   expires_at          when its retention ends. NULL: no retention applies to it, a person deletes it.
--   requested_at        a person asked for its delete; the hourly job goes on until it is done.
--   removed_at          all its files were deleted, and the clean-up of the files several snapshots share is left. Without
--                       it, finding no files is an error (an unmounted disk, another bucket) and the row stays.
--   checked_at, error   when the server last looked or tried, and what was wrong then.
-- Twin: src/store/postgres/migrations/131_kept_snapshots.sql.
CREATE TABLE kept_snapshots (
  project_id TEXT NOT NULL,
  target_id TEXT NOT NULL,
  id TEXT NOT NULL,
  organization_id TEXT,
  moved INTEGER NOT NULL DEFAULT 0,
  project_name TEXT NOT NULL,
  project_deleted_at TEXT,
  target_name TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  own_target TEXT,
  kind TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '{}',
  expires_at TEXT,
  requested_at TEXT,
  removed_at TEXT,
  checked_at TEXT,
  error TEXT,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (project_id, target_id, id)
);
CREATE INDEX idx_kept_snapshots_org ON kept_snapshots(organization_id);
CREATE INDEX idx_kept_snapshots_expires ON kept_snapshots(expires_at);
