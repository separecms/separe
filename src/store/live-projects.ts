// TES-925: the SQL side of the trash of projects (src/projects/trash.ts). A project in the trash keeps its rows in every
// table, so a statement that reads the rows of several projects (what is due now, a retention, a count) must leave them
// out. Code that asks for one project needs nothing: AdminStore.project(), listProjects(), datasets() and the grants
// do not know a project in the trash. test/project-trash-sql.test.ts finds statements that forget it.

/**
 * SQL condition: the row does not belong to a project in the trash. `column` holds a project id; rows without one (the
 * instance's or an organization's own) pass. The sub-select reads the partial index projects_deleted.
 */
export const notInTrash = (column = 'project_id'): string => `(${column} IS NULL OR ${column} NOT IN (SELECT id FROM projects WHERE deleted_at IS NOT NULL))`

/**
 * The same for a row that names something of a project instead of the project: `column` holds the id of a row of `table`
 * (datasets, webhooks, …), which has the project_id.
 */
export const parentNotInTrash = (column: string, table: 'datasets' | 'webhooks' | 'chat_connections' | 'notification_channels' | 'digests'): string =>
  `(${column} IS NULL OR ${column} NOT IN (SELECT tpar.id FROM ${table} tpar JOIN projects tp ON tp.id = tpar.project_id WHERE tp.deleted_at IS NOT NULL))`

/** The setting with the time of the last server restore, written into the database the restore puts in place (src/backups/restore.ts); the trash of projects waits a few days after it (src/projects/trash.ts). */
export const SERVER_RESTORED_KEY = 'project_trash.server_restored'
