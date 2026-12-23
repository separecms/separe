-- The trash of projects (TES-925, src/projects/trash.ts): a deleted project keeps its row and everything under it for a
-- number of days, and answers like an unknown one until it is restored or deleted for good.
--   deleted_at        when it went to the trash (NULL: a live project);
--   deleted_by        the id of the person who deleted it;
--   purge_started_at  its final deletion began: it cannot be restored any more, and an interrupted deletion goes on.
-- Twin: src/store/postgres/migrations/104_project_trash.sql.
ALTER TABLE projects ADD COLUMN deleted_at TEXT;
ALTER TABLE projects ADD COLUMN deleted_by TEXT;
ALTER TABLE projects ADD COLUMN purge_started_at TEXT;
CREATE INDEX projects_deleted ON projects(deleted_at) WHERE deleted_at IS NOT NULL;
