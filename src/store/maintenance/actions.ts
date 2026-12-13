// TES-460 (0.79): the database maintenance actions of Server admin › Database & storage › Maintenance, `separe-server database …` and the
// MCP tools get_instance_status { part: "maintenance" } and call_api POST /v1/instance/database/maintenance. One list per engine: what each action does in plain
// words, what it locks, roughly how long it takes, and whether it is heavy (a person confirms it with the step-up
// confirmation; agents and tokens are refused). Runner: ./index.ts. Guide: docs/self-hosting/database.md#maintenance.

export type MaintenanceAction = 'optimize' | 'analyze' | 'quick-check' | 'integrity-check' | 'incremental-vacuum' | 'vacuum' | 'vacuum-full' | 'reindex'
export const MAINTENANCE_ACTIONS: MaintenanceAction[] = ['optimize', 'analyze', 'quick-check', 'integrity-check', 'incremental-vacuum', 'vacuum', 'vacuum-full', 'reindex']
export type MaintenanceTarget = 'main' | 'analytics'
export const MAINTENANCE_TARGETS: MaintenanceTarget[] = ['main', 'analytics']
export type MaintenanceEngine = 'sqlite' | 'postgres'

export interface ActionDef {
  id: MaintenanceAction
  engine: MaintenanceEngine
  title: string
  /** What it does, in plain words. */
  description: string
  /** What it locks while it runs. */
  locks: string
  /** Roughly how long it takes. */
  duration: string
  /** Heavy: rewrites or blocks a lot. People only, with the step-up confirmation; agents and tokens are refused. */
  heavy: boolean
  /** Reads only (a check): it changes nothing. */
  readOnly: boolean
  /** The statements it runs, for people who want to know. */
  sql: string
  /** A warning the Studio shows in the confirmation. */
  warning?: string
  /** Bytes processed per second, for the estimate before the first run (later runs scale the last one). */
  rate: number
}

const MB = 1024 * 1024

const SQLITE: ActionDef[] = [
  { id: 'optimize', engine: 'sqlite', title: 'Optimize', heavy: false, readOnly: false, rate: 400 * MB,
    description: 'Refreshes the query planner\'s statistics where they are out of date, then folds the write-ahead log into the database file.',
    locks: 'Short locks on the whole file (statistics from a sample of rows); a save waits a moment. Reading goes on.', duration: 'Seconds.', sql: 'PRAGMA analysis_limit=1000; PRAGMA optimize=0x10002; PRAGMA wal_checkpoint(PASSIVE);' },
  { id: 'analyze', engine: 'sqlite', title: 'Analyze', heavy: false, readOnly: false, rate: 200 * MB,
    description: 'Rebuilds the query planner\'s statistics of every table and index. Useful after a large import or delete.',
    locks: 'A short lock on the whole file per table (statistics from a sample of rows), with pauses between tables; a save waits a moment. Reading goes on.', duration: 'Seconds.', sql: 'PRAGMA analysis_limit=1000; ANALYZE main."<table>"; for each table' },
  { id: 'quick-check', engine: 'sqlite', title: 'Quick check', heavy: false, readOnly: true, rate: 300 * MB,
    description: 'Reads every page and checks the structure of the file. Faster than the integrity check: it does not check that indexes match their tables.',
    locks: 'Nothing: it reads on a read-only connection.', duration: 'Seconds; reads the whole file.', sql: 'PRAGMA quick_check(100);' },
  { id: 'integrity-check', engine: 'sqlite', title: 'Integrity check', heavy: false, readOnly: true, rate: 100 * MB,
    description: 'Reads every page, checks that every index matches its table, and lists rows whose foreign keys point nowhere.',
    locks: 'Nothing: it reads on a read-only connection.', duration: 'Seconds to minutes; reads the whole file and every index.', sql: 'PRAGMA integrity_check(100); PRAGMA foreign_key_check;' },
  { id: 'incremental-vacuum', engine: 'sqlite', title: 'Return free pages', heavy: false, readOnly: false, rate: 200 * MB,
    description: 'Gives the free pages inside the file back to the disk. Only for files with incremental auto-vacuum (new Separe databases have it).',
    locks: 'Short locks on the whole file, 4 MB of free pages at a time with pauses between; a save waits a moment. Reading goes on.', duration: 'Seconds.', sql: 'PRAGMA incremental_vacuum(1024); repeated, then PRAGMA wal_checkpoint(PASSIVE);' },
  { id: 'vacuum', engine: 'sqlite', title: 'Vacuum (full)', heavy: true, readOnly: false, rate: 40 * MB,
    description: 'Rewrites the whole file without free pages and with its tables and indexes in order. It needs free disk space of about twice the data.',
    locks: 'The whole file, for the whole run: saving is paused (changes are refused with 503 and can be retried). The website and reading keep working.',
    duration: 'About a minute per 2 GB.', sql: 'VACUUM; PRAGMA wal_checkpoint(TRUNCATE);',
    warning: 'Saving is paused while it runs; with a large database, run it in a quiet hour. Back up first.' },
  { id: 'reindex', engine: 'sqlite', title: 'Rebuild indexes', heavy: true, readOnly: false, rate: 60 * MB,
    description: 'Rebuilds every index from its table, one table at a time. Fixes an index that the integrity check reports as wrong.',
    locks: 'The whole file, for the whole run: saving is paused (changes are refused with 503 and can be retried). The website and reading keep working.', duration: 'Seconds to minutes.', sql: 'REINDEX main."<table>"; for each table',
    warning: 'Saving is paused while it runs; with a large database, run it in a quiet hour.' },
]

const POSTGRES: ActionDef[] = [
  { id: 'analyze', engine: 'postgres', title: 'Analyze', heavy: false, readOnly: false, rate: 1024 * MB,
    description: 'Refreshes the query planner\'s statistics of every table of Separe\'s schema from a sample of rows. Autovacuum does this on its own; run it after a large import.',
    locks: 'A light lock per table: reads and writes go on (schema changes wait).', duration: 'Seconds.', sql: 'ANALYZE <schema>.<table>; for each table' },
  { id: 'vacuum', engine: 'postgres', title: 'Vacuum and analyze', heavy: false, readOnly: false, rate: 200 * MB,
    description: 'Marks the space of deleted and updated rows for reuse and refreshes the statistics. It does not shrink the files. Autovacuum does this on its own; run it after a large delete.',
    locks: 'A light lock per table: reads and writes go on (schema changes wait).', duration: 'Seconds to minutes.', sql: 'VACUUM (ANALYZE) <schema>.<table>; for each table' },
  { id: 'integrity-check', engine: 'postgres', title: 'Integrity check', heavy: false, readOnly: true, rate: 150 * MB,
    description: 'With the amcheck extension: checks every B-tree index and, on PostgreSQL 14 and later, every table\'s pages. Without it: reads every table in full and lists invalid indexes.',
    locks: 'A read lock per table: reads and writes go on.', duration: 'Seconds to minutes; reads every table.', sql: 'bt_index_check() and verify_heapam() (amcheck), or SELECT count(*) on a sequential scan' },
  { id: 'reindex', engine: 'postgres', title: 'Rebuild indexes', heavy: true, readOnly: false, rate: 60 * MB,
    description: 'Rebuilds every index, one table at a time. On PostgreSQL 12 and later it runs CONCURRENTLY: reads and writes go on. It needs free space for a second copy of the table\'s indexes.',
    locks: 'PostgreSQL 12 and later: a light lock (reads and writes go on). Earlier: each table is closed to writes while its indexes are rebuilt.',
    duration: 'Seconds to minutes.', sql: 'REINDEX TABLE CONCURRENTLY <schema>.<table>; for each table',
    warning: 'It waits for transactions older than itself (a long query, a pg_dump). A table whose rebuild fails is reported, and the invalid *_ccnew index it left is dropped; if one remains, drop it, then run it again.' },
  { id: 'vacuum-full', engine: 'postgres', title: 'Vacuum full', heavy: true, readOnly: false, rate: 40 * MB,
    description: 'Rewrites every table and its indexes into new files without dead space, and gives that space back to the disk. Needs free space on the database server for a copy of the largest table.',
    locks: 'Takes each table offline while it is rewritten: reads and writes of that table wait until it is done, and the server with them.',
    duration: 'About a minute per 2 GB.', sql: 'VACUUM (FULL, ANALYZE) <schema>.<table>; for each table',
    warning: 'This takes each table offline while it is rewritten: every request that needs that table waits for it, and with a large table the whole server waits. Run it in a quiet hour, after a backup. Plain vacuum is enough in almost every case.' },
]

export const ACTION_DEFS: Record<MaintenanceEngine, ActionDef[]> = { sqlite: SQLITE, postgres: POSTGRES }

export function actionDef(engine: MaintenanceEngine, id: string): ActionDef | undefined {
  return ACTION_DEFS[engine].find((a) => a.id === id)
}

/** The CLI command of an action. */
export function cliCommand(id: MaintenanceAction, target: MaintenanceTarget): string {
  const db = target === 'main' ? '' : ` --database ${target}`
  // TES-818: `optimize` refreshes the statistics on both engines (on Postgres it runs Analyze).
  const cmd: Record<MaintenanceAction, string> = {
    optimize: 'optimize', analyze: 'optimize', 'quick-check': 'check --quick', 'integrity-check': 'check', 'incremental-vacuum': 'vacuum --incremental',
    vacuum: 'vacuum', 'vacuum-full': 'vacuum --full', reindex: 'reindex',
  }
  return `separe-server database ${cmd[id]}${db}`
}
