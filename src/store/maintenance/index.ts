// TES-460 (0.79): database maintenance from Server admin › Database & storage › Maintenance, `separe-server database …` and MCP.
//
//   maintenanceView(app)                  the targets (main, analytics) with their actions, estimates and last runs
//   planMaintenance(app, req)             the dry run: what would run, the estimate, and what stands in the way
//   startMaintenance(app, req, who)       take the lock and start the action in the background; returns the run
//   waitForRun(app, id, ms)               the run once it finished, or as it stands after `ms`
//   recoverMaintenance(app)               server start: what a process of this host left behind when it died
//   abortMaintenance(app)                 the CLI on SIGINT/SIGTERM: the run is interrupted, the lock released
//
// The targets. `main` is the database the server runs on: SQLite separe.db or Postgres (the tables of Separe's schema).
// `analytics` is analytics.db, or the schema of the analytics on Postgres. firewall-shared.db (rate-limit counters, rebuilt as it goes) is not a target.
//
// One action at a time per server: the lease of ./lease.ts. The run being made is in meta
// `database.maintenance.running`, the last runs in `database.maintenance.runs` (Server admin › Database & storage "Last run"), and each
// finished run is an activity event `database.maintenance`. Heavy SQLite actions pause saving to their file while they
// run (./pause.ts).
//
// SQLite actions run in a worker thread (./sqlite-worker.ts) on a connection of their own, Postgres actions on an
// asynchronous connection of their own (./postgres.ts): the server's thread never runs them. The Postgres facts are
// read from the catalog (pg_class.relpages), which takes no lock on the tables: a VACUUM FULL holds an exclusive one.
import { accessSync, constants as fsc, existsSync, statSync, statfsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Worker } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import type { App } from '../../server/context.ts'
import { env } from '../../config.ts'
import { SepareError } from '../../lib/errors.ts'
import { newId, nowIso } from '../../lib/ids.ts'
import { workerUrl } from '../../lib/sync-worker.ts'
import { flushDeferred } from '../sqlite/db.ts'
import { actorOf, type ActivityInput } from '../../activity/log.ts'
import type { ActivityActor, Via } from '../../activity/types.ts'
import { RunStore, runIsLive } from '../../backups/store.ts'
import { readPending } from '../../backups/studio-restore.ts'
import { databasesOf } from '../inspect/index.ts'
import { analytics } from '../../analytics/index.ts'
import { analyticsPg, withAnalyticsPg } from '../inspect/analytics.ts'
import { fileSize, iso, num, pgOf } from '../inspect/shared.ts'
import { ACTION_DEFS, MAINTENANCE_TARGETS, actionDef, cliCommand, type ActionDef, type MaintenanceAction, type MaintenanceEngine, type MaintenanceTarget } from './actions.ts'
import type { SqliteJob, SqliteOutcome, WorkerMessage } from './sqlite-worker.ts'
import { runPostgresAction, type PgOutcome } from './postgres.ts'
import { LEASE, acquireLease, clearStaleLease, holderAlive, holderId, leaseOf, leaseRow, parseHolder, releaseLease, renewLease } from './lease.ts'
import { PAUSE_KEY, clearPause, pauseText, setPause, type WritePause } from './pause.ts'
import { sleep } from '../../lib/sleep.ts'

export * from './actions.ts'
export { LEASE, acquireLease, releaseLease, leaseOf } from './lease.ts'

/** How long the lease lasts without a renewal, and how often the holder renews it. */
export const LEASE_TTL_MS = 2 * 60_000
const RENEW_MS = 20_000
const RUNS_KEY = 'database.maintenance.runs'
const RUNNING_KEY = 'database.maintenance.running'
/** Finished runs kept in meta (the activity log keeps them all), and the problems and warnings kept per run. */
export const KEEP_RUNS = 30
export const KEEP_MESSAGES = 20
/** Free disk a full SQLite VACUUM keeps besides what it needs. */
const VACUUM_MARGIN = { share: 0.05, minBytes: 16 * 1024 * 1024 }

export type RunStatus = 'running' | 'ok' | 'problems' | 'failed' | 'interrupted'
type Outcome = (SqliteOutcome | PgOutcome) & { problemsTotal?: number; warningsTotal?: number }

export interface RunRecord {
  id: string
  database: MaintenanceTarget
  engine: MaintenanceEngine
  action: MaintenanceAction
  title: string
  status: RunStatus
  startedAt: string
  finishedAt: string | null
  ms: number | null
  estimateSeconds: number
  by: ActivityActor
  via: Via
  /** The process that runs it (host:pid:run). */
  holder: string
  bytesBefore: number | null
  bytesAfter: number | null
  progress?: { done: number; total: number; step: string | null } | null
  result?: Outcome | null
  error?: { code: string; message: string } | null
}

/** The last run of an action, as the list shows it (the full record is in `recent`). */
export interface LastRun { id: string; status: RunStatus; startedAt: string; finishedAt: string | null; ms: number | null; summary: string }

export interface Problem { code: string; status: number; message: string; hint: string; details?: Record<string, unknown> }

export interface TargetFacts {
  id: MaintenanceTarget
  label: string
  engine: MaintenanceEngine
  exists: boolean
  path: string | null
  /** The file (and its write-ahead log), or the schema's tables and indexes on Postgres (from the catalog's page counts). */
  bytes: number
  /** SQLite: the pages in use; the size a VACUUM writes. */
  usedBytes: number | null
  freeBytes: number | null
  autoVacuum: 'none' | 'full' | 'incremental' | null
  indexBytes: number | null
  /** Postgres: the largest table with its indexes (what VACUUM FULL needs free on the database server). */
  largestTableBytes: number | null
  tables: number | null
  postgres: { versionNum: number; schema: string; amcheck: string | null; deadRows: number; lastVacuum: string | null; lastAnalyze: string | null } | null
  disk: { path: string; freeBytes: number; totalBytes: number } | null
  /** The folder SQLite writes temporary files to (a VACUUM's copy), resolved as SQLite does; sameDisk: next to the database. */
  tempDisk: { path: string; freeBytes: number; sameDisk: boolean } | null
  error?: string
}

export interface ActionView extends Omit<ActionDef, 'rate'> {
  database: MaintenanceTarget
  available: boolean
  /** Why it cannot run now (problems of the dry run, without the lock). */
  unavailable: Problem | null
  estimateSeconds: number
  estimateBasis: 'last run' | 'size'
  /** What waits while it runs, in plain words (heavy SQLite actions pause saving). */
  pauses: string | null
  needs: { stepUp: boolean; agents: boolean; freeBytes: number | null }
  lastRun: LastRun | null
  cli: string
}

export interface Who {
  actor: ActivityInput['actor']
  via: Via
  ip?: string | null
}

export interface RunRequest { action?: unknown; database?: unknown }


export function targetEngine(app: App, target: MaintenanceTarget): MaintenanceEngine {
  return databasesOf(app).find((x) => x.id === target)!.engine
}

function targetDef(app: App, target: MaintenanceTarget) {
  const d = databasesOf(app).find((x) => x.id === target)!
  return { label: d.label, path: d.path }
}

export function parseTarget(v: unknown): MaintenanceTarget {
  const t = v === undefined || v === null || v === '' ? 'main' : String(v)
  if (!MAINTENANCE_TARGETS.includes(t as MaintenanceTarget)) {
    throw new SepareError(404, 'database_not_found', `Maintenance has no database "${t}"`, { details: { database: t, databases: MAINTENANCE_TARGETS }, hint: 'Use main (the server\'s database) or analytics (the request log and its statistics)' })
  }
  return t as MaintenanceTarget
}

function disk(path: string): { path: string; freeBytes: number; totalBytes: number } | null {
  try { const s = statfsSync(path); return { path, freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) } } catch { return null }
}

/** Test hook: the free disk space the vacuum check sees (null = the real disks). */
export const diskOverride = { free: null as null | ((path: string) => number) }

/**
 * TES-460 (review): the folder SQLite (on Unix) writes its temporary files to, the way it picks it (os_unix.c
 * unixTempFileDir): SQLITE_TMPDIR, TMPDIR, /var/tmp, /usr/tmp, /tmp, then the working directory; the first that is a
 * folder this process may write to. Node's SQLite stores temporary tables in files (SQLITE_TEMP_STORE=1). Windows:
 * the system's temporary folder.
 */
export function sqliteTempDir(): string {
  if (process.platform === 'win32') return tmpdir()
  for (const d of [env.raw('SQLITE_TMPDIR'), env.raw('TMPDIR'), '/var/tmp', '/usr/tmp', '/tmp']) {
    if (!d) continue
    try { if (statSync(d).isDirectory()) { accessSync(d, fsc.W_OK | fsc.X_OK); return d } } catch { /* the next one */ }
  }
  return resolve('.')
}

/** Postgres: sizes from the catalog's page counts (pg_class.relpages, as of the last VACUUM or ANALYZE). No table lock. */
const PG_FACTS = `WITH t AS (SELECT c.oid, c.reltoastrelid, c.relpages FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = current_schema() AND c.relkind = 'r'),
    s AS (SELECT t.oid, t.relpages + COALESCE((SELECT x.relpages FROM pg_class x WHERE x.oid = t.reltoastrelid), 0) AS heap,
      COALESCE((SELECT SUM(ic.relpages) FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid WHERE i.indrelid = t.oid), 0) AS idx FROM t)
  SELECT current_schema() AS schema, current_setting('server_version_num')::int AS version_num, current_setting('block_size')::int AS block,
    (SELECT COUNT(*) FROM t) AS tables, COALESCE(SUM(s.heap + s.idx), 0) AS pages, COALESCE(SUM(s.idx), 0) AS index_pages, COALESCE(MAX(s.heap + s.idx), 0) AS largest_pages,
    (SELECT COALESCE(SUM(st.n_dead_tup), 0) FROM pg_stat_user_tables st WHERE st.relid IN (SELECT oid FROM t)) AS dead,
    (SELECT MAX(GREATEST(st.last_vacuum, st.last_autovacuum)) FROM pg_stat_user_tables st WHERE st.relid IN (SELECT oid FROM t)) AS last_vacuum,
    (SELECT MAX(GREATEST(st.last_analyze, st.last_autoanalyze)) FROM pg_stat_user_tables st WHERE st.relid IN (SELECT oid FROM t)) AS last_analyze,
    (SELECT extversion FROM pg_extension WHERE extname = 'amcheck') AS amcheck
  FROM s`

export async function targetFacts(app: App, target: MaintenanceTarget): Promise<TargetFacts> {
  const { label, path } = targetDef(app, target)
  const engine = targetEngine(app, target)
  const base: TargetFacts = { id: target, label, engine, exists: false, path: engine === 'sqlite' ? path : null, bytes: 0, usedBytes: null, freeBytes: null, autoVacuum: null, indexBytes: null,
    largestTableBytes: null, tables: null, postgres: null, disk: null, tempDisk: null }
  if (engine === 'postgres') {
    try {
      const own = target === 'analytics' ? analyticsPg(app) : null
      const { problem } = analytics(app).engine.health()
      if (own && problem) return { ...base, exists: true, error: problem.message }
      const r = (own ? await withAnalyticsPg(own, (q) => q(PG_FACTS)) : pgOf(app)!.native(PG_FACTS))[0] ?? {}
      const block = num(r.block) || 8192
      if (own && !r.schema) return base // nothing recorded yet: the schema comes with the first contact
      return { ...base, exists: true, bytes: num(r.pages) * block, indexBytes: num(r.index_pages) * block, largestTableBytes: num(r.largest_pages) * block, tables: num(r.tables),
        postgres: { versionNum: num(r.version_num), schema: String(r.schema ?? 'public'), amcheck: r.amcheck ? String(r.amcheck) : null, deadRows: num(r.dead), lastVacuum: iso(r.last_vacuum), lastAnalyze: iso(r.last_analyze) } }
    } catch (e) { return { ...base, exists: true, error: (e as Error).message } }
  }
  if (!path || !existsSync(path)) return base
  const out: TargetFacts = { ...base, exists: true, bytes: (fileSize(path) ?? 0) + (fileSize(`${path}-wal`) ?? 0) }
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(path, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    const one = (sql: string) => num(Object.values((db!.prepare(sql).get() ?? {}) as Record<string, unknown>)[0])
    const pageSize = one('PRAGMA page_size'), pages = one('PRAGMA page_count'), free = one('PRAGMA freelist_count'), av = one('PRAGMA auto_vacuum')
    out.usedBytes = (pages - free) * pageSize
    out.freeBytes = free * pageSize
    out.autoVacuum = av === 2 ? 'incremental' : av === 1 ? 'full' : 'none'
    out.tables = one("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
  } catch (e) { out.error = (e as Error).message } finally { try { db?.close() } catch { /* closed */ } }
  const dir = dirname(path)
  out.disk = disk(dir)
  if (diskOverride.free && out.disk) out.disk = { ...out.disk, freeBytes: diskOverride.free(dir) }
  try {
    const tmp = sqliteTempDir()
    const t = disk(tmp)
    if (t) out.tempDisk = { path: tmp, freeBytes: diskOverride.free ? diskOverride.free(tmp) : t.freeBytes, sameDisk: statSync(tmp).dev === statSync(dir).dev }
  } catch { /* unreadable: the check below uses the database's disk */ }
  return out
}

/** The bytes an action works through (for the estimate). */
function workBytes(def: ActionDef, f: TargetFacts): number {
  if (def.engine === 'postgres') return def.id === 'reindex' ? f.indexBytes ?? f.bytes : f.bytes
  if (def.id === 'incremental-vacuum') return f.freeBytes ?? 0
  return f.usedBytes ?? f.bytes
}

/** Roughly how long it takes: the last good run scaled to today's size, else the size at the action's rate. */
export function estimate(def: ActionDef, f: TargetFacts, last: RunRecord | null): { seconds: number; basis: 'last run' | 'size' } {
  const bytes = workBytes(def, f)
  if (last && last.status === 'ok' && last.ms && last.bytesBefore && last.bytesBefore > 0) {
    return { seconds: Math.max(1, Math.round((last.ms / 1000) * Math.max(0.5, bytes / last.bytesBefore))), basis: 'last run' }
  }
  return { seconds: Math.max(1, Math.round(bytes / def.rate) + (def.engine === 'postgres' ? Math.ceil((f.tables ?? 0) / 20) : 0)), basis: 'size' }
}

/** What a full SQLite VACUUM needs free: a temporary copy of the data, and the write-ahead log that copies it back. */
export function vacuumNeeds(f: TargetFacts): { onDisk: number; onTemp: number } {
  const used = f.usedBytes ?? f.bytes
  const margin = Math.max(VACUUM_MARGIN.minBytes, Math.round(used * VACUUM_MARGIN.share))
  return f.tempDisk && !f.tempDisk.sameDisk ? { onDisk: used + margin, onTemp: used + margin } : { onDisk: 2 * used + margin, onTemp: 0 }
}

/** Heavy SQLite actions hold the write lock of the whole file: saving to it is paused while they run. */
const pausesWrites = (def: ActionDef) => def.engine === 'sqlite' && def.heavy

export function seconds(s: number): string {
  if (s < 1.5) return 'about a second' // TES-820: never "about 1 seconds"
  if (s < 90) return `about ${Math.round(s)} seconds`
  if (s < 5400) return `about ${Math.round(s / 60)} minutes`
  return `about ${(s / 3600).toFixed(1)} hours`
}

// ------------------------------------------------------------------------------------------------ state in meta

function storedRuns(app: App): RunRecord[] {
  const v = app.admin.settings.get<RunRecord[]>(RUNS_KEY)
  return Array.isArray(v) ? [...v] : [] // the cached value is frozen
}
function storedRunning(app: App): RunRecord | null {
  const v = app.admin.settings.get<RunRecord>(RUNNING_KEY)
  return v && typeof v === 'object' && v.id ? v : null
}

// ------------------------------------------------------------------------------------------------ runs in this process

interface LiveRun { record: RunRecord; done: Promise<RunRecord> }
const live = new WeakMap<App, LiveRun>()
/** Runs abortMaintenance ended while their action still ran. */
const aborted = new Set<string>()
/** When a lease without a running record was first seen (a stable startedAt for the placeholder). */
const firstSeen = new Map<string, string>()

/** The run being made now: in this process (with progress), else in another one (the lease and the meta row). */
function currentRun(app: App): (RunRecord & { elsewhere?: boolean }) | null {
  const mine = live.get(app)
  if (mine && mine.record.status === 'running') return { ...mine.record }
  const lease = leaseOf(app)
  if (!lease) return null
  const r = storedRunning(app)
  if (r && r.holder === lease.holder) return { ...r, elsewhere: true }
  if (!firstSeen.has(lease.holder)) { if (firstSeen.size > 50) firstSeen.clear(); firstSeen.set(lease.holder, nowIso()) }
  return { id: 'unknown', database: 'main', engine: targetEngine(app, 'main'), action: 'optimize', title: 'Maintenance', status: 'running', startedAt: firstSeen.get(lease.holder)!,
    finishedAt: null, ms: null, estimateSeconds: 0, by: { kind: 'system', id: null, label: null }, via: 'system', holder: lease.holder, bytesBefore: null, bytesAfter: null, elsewhere: true }
}

/** A stored running record whose holder no longer holds the lease (its process died): it shows as interrupted. */
function staleRunning(app: App): RunRecord | null {
  const r = storedRunning(app)
  if (!r) return null
  const mine = live.get(app)
  if (mine && mine.record.id === r.id) return null
  if (leaseOf(app)?.holder === r.holder) return null
  return r
}

/** The last runs, newest first; a run whose process went away without finishing shows as interrupted. */
export function recentRuns(app: App): RunRecord[] {
  const runs = storedRuns(app)
  const r = staleRunning(app)
  if (r && !runs.some((x) => x.id === r.id)) runs.unshift({ ...r, status: 'interrupted', progress: null })
  return runs
}

function lastRunOf(runs: RunRecord[], target: MaintenanceTarget, action: MaintenanceAction): RunRecord | null {
  return runs.find((r) => r.database === target && r.action === action && r.status !== 'running') ?? null
}
const compactRun = (r: RunRecord | null): LastRun | null => r && ({ id: r.id, status: r.status, startedAt: r.startedAt, finishedAt: r.finishedAt, ms: r.ms, summary: r.error?.message ?? r.result?.summary ?? r.status })

// ------------------------------------------------------------------------------------------------ checks

function busy(app: App): Problem | null {
  if (app.maintenance) return { code: 'maintenance_busy', status: 409, message: 'The server is in maintenance mode (a restore is running)', hint: 'Wait until the restore has finished', details: { reason: 'restore' } }
  // TES-460 (review, finding 7): a restore that waits for the next start replaces every database: nothing runs before it.
  if (pendingRestore(app)) return { code: 'maintenance_busy', status: 409, message: 'A restore from a server backup waits for the next start of the server', hint: 'Restart the server to apply it, or cancel it in Server admin › Backups', details: { reason: 'restore_pending' } }
  const r = currentRun(app)
  if (!r) return null
  return { code: 'maintenance_busy', status: 409, message: r.id === 'unknown' ? 'Another database maintenance action is running' : `${r.title} of the ${r.database} database is running (since ${r.startedAt})`,
    hint: 'One maintenance action runs at a time per server. Wait for it: GET /v1/instance/database/maintenance shows its progress', details: { reason: 'running', running: r } }
}

function pendingRestore(app: App): boolean {
  try { return !!readPending(app.config) } catch { return false }
}

function backupRunning(app: App): boolean {
  try { return new RunStore(app.admin.db).running().some((r) => runIsLive(r)) } catch { return false }
}

/** What stands in the way of an action on a target, without the lock (the dry run adds it). */
function problemsOf(app: App, def: ActionDef, f: TargetFacts): Problem[] {
  const out: Problem[] = []
  if (!f.exists) {
    out.push({ code: 'database_not_found', status: 404, message: `The ${f.label.toLowerCase()} does not exist yet`, hint: 'The server creates it when it first needs it; there is nothing to maintain', details: { database: f.id } })
    return out
  }
  if (f.error) out.push({ code: 'database_unavailable', status: 503, message: `The ${f.label.toLowerCase()} cannot be read: ${f.error}`, hint: 'separe doctor checks the database', details: { database: f.id } })
  if (def.id === 'incremental-vacuum' && f.autoVacuum !== 'incremental') {
    out.push({ code: 'maintenance_unavailable', status: 409, message: `This file has auto_vacuum = ${f.autoVacuum ?? 'none'}: there is no incremental vacuum to run`,
      hint: 'Vacuum (full) returns the free pages instead (people only, with the step-up confirmation)', details: { reason: 'auto_vacuum', autoVacuum: f.autoVacuum } })
  }
  if (def.id === 'vacuum' && def.engine === 'sqlite') {
    const need = vacuumNeeds(f)
    if (f.disk && f.disk.freeBytes < need.onDisk) {
      out.push({ code: 'insufficient_disk_space', status: 507, message: `A full vacuum needs ${mb(need.onDisk)} free next to the database; ${mb(f.disk.freeBytes)} is free`,
        hint: 'Free disk space (old server backups, the image cache) or move the data to a larger disk first. Return free pages and the quick check need no space', details: { requiredBytes: need.onDisk, freeBytes: f.disk.freeBytes, path: f.disk.path } })
    }
    if (f.tempDisk && !f.tempDisk.sameDisk && f.tempDisk.freeBytes < need.onTemp) {
      out.push({ code: 'insufficient_disk_space', status: 507, message: `A full vacuum writes a temporary copy of ${mb(need.onTemp)} to ${f.tempDisk.path}; ${mb(f.tempDisk.freeBytes)} is free there`,
        hint: 'Free space there, or set SQLITE_TMPDIR to a folder on a disk with room (SQLite tries SQLITE_TMPDIR, TMPDIR, /var/tmp, /usr/tmp and /tmp, in that order)', details: { requiredBytes: need.onTemp, freeBytes: f.tempDisk.freeBytes, path: f.tempDisk.path } })
    }
  }
  if (def.heavy && backupRunning(app)) {
    out.push({ code: 'maintenance_busy', status: 409, message: 'A server backup is running', hint: 'Heavy maintenance waits for the backup to finish: Server admin › Backups shows its progress', details: { reason: 'backup' } })
  }
  return out
}

const mb = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1024 ** 2))} MB`)

function resolveAction(app: App, target: MaintenanceTarget, action: unknown): ActionDef {
  const engine = targetEngine(app, target)
  const id = typeof action === 'string' ? action : ''
  const def = actionDef(engine, id)
  if (def) return def
  const ids = ACTION_DEFS[engine].map((a) => a.id)
  const other = actionDef(engine === 'sqlite' ? 'postgres' : 'sqlite', id)
  if (other) {
    throw new SepareError(409, 'maintenance_unavailable', `${other.title} (${id}) is a ${other.engine === 'postgres' ? 'Postgres' : 'SQLite'} action; the ${target} database is ${engine === 'postgres' ? 'Postgres' : 'SQLite'}`,
      { details: { action: id, database: target, engine, actions: ids }, hint: `On this database: ${ids.join(', ')}` })
  }
  throw new SepareError(400, 'bad_request', id ? `Unknown maintenance action "${id}"` : 'action is required', { details: { action: id || null, actions: ids }, hint: `Send { "action": "<one of ${ids.join(', ')}>" }` })
}

// ------------------------------------------------------------------------------------------------ the view

/** Paths and process ids are for instance admins; an `ops` instance token reads the rest (full: false). */
function redactRun<T extends RunRecord | null>(r: T, full: boolean): T {
  if (!r || full) return r
  const { holder: _h, ...rest } = r
  return { ...rest, holder: '' } as T
}

export async function maintenanceView(app: App, o: { full?: boolean } = {}) {
  const full = o.full !== false
  const runs = recentRuns(app)
  const running = currentRun(app)
  const targets = await Promise.all(MAINTENANCE_TARGETS.map(async (t) => {
    const f = await targetFacts(app, t)
    const actions: ActionView[] = ACTION_DEFS[f.engine].map((def) => {
      const last = lastRunOf(runs, t, def.id)
      const est = estimate(def, f, last)
      const problems = problemsOf(app, def, f)
      const { rate: _r, ...rest } = def
      const unavailable = problems[0] ?? null
      return { ...rest, database: t, available: !problems.length, unavailable: unavailable && !full ? { ...unavailable, details: undefined } : unavailable, estimateSeconds: est.seconds, estimateBasis: est.basis,
        pauses: pausesWrites(def) ? pauseText(t, seconds(est.seconds)) : null,
        needs: { stepUp: def.heavy, agents: !def.heavy, freeBytes: def.id === 'vacuum' && def.engine === 'sqlite' ? vacuumNeeds(f).onDisk : null }, lastRun: compactRun(last), cli: cliCommand(def.id, t) }
    })
    const facts = full ? f : { ...f, path: null, disk: f.disk ? { ...f.disk, path: '' } : null, tempDisk: f.tempDisk ? { ...f.tempDisk, path: '' } : null }
    return { ...facts, actions }
  }))
  return {
    engine: targets[0].engine,
    running: redactRun(running, full),
    targets,
    recent: runs.slice(0, 10).map((r) => redactRun(r, full)),
    notes: [
      ...targets.flatMap((t) => (t.postgres ? [`${t.label} on Postgres: the actions cover the tables of the schema "${t.postgres.schema}" only. Autovacuum already vacuums and analyzes on its own.`] : [])),
      ...(targets.some((t) => t.engine === 'sqlite') ? [`SQLite: ${targets.filter((t) => t.engine === 'sqlite').map((t) => (t.id === 'main' ? 'the main database is separe.db in the data directory' : 'analytics.db is the request log and its statistics')).join('; ')}.`] : []),
      'One maintenance action runs at a time on this server, across all its processes and the CLI. Heavy actions need a person and the step-up confirmation; agents run the light ones.',
    ],
  }
}

/** The dry run: the action, its estimate and everything that stands in the way now (the lock included). Changes nothing. */
export async function planMaintenance(app: App, req: RunRequest) {
  const target = parseTarget(req.database)
  const def = resolveAction(app, target, req.action)
  const f = await targetFacts(app, target)
  const runs = recentRuns(app)
  const last = lastRunOf(runs, target, def.id)
  const est = estimate(def, f, last)
  const problems = problemsOf(app, def, f)
  const b = busy(app)
  if (b) problems.push(b)
  const { rate: _r, ...action } = def
  return {
    dryRun: true as const, ok: !problems.length, database: target, engine: f.engine, action, estimateSeconds: est.seconds, estimateBasis: est.basis,
    pauses: pausesWrites(def) ? pauseText(target, seconds(est.seconds)) : null,
    facts: f, needs: { stepUp: def.heavy, agents: !def.heavy, confirm: true, freeBytes: def.id === 'vacuum' && def.engine === 'sqlite' ? vacuumNeeds(f) : null },
    lastRun: compactRun(last), problems: problems.map(({ status: _s, ...p }) => p), cli: cliCommand(def.id, target),
  }
}

/** Validate a request without the lock: throws the first problem (the route checks this before the step-up). */
export function checkMaintenance(app: App, req: RunRequest): { target: MaintenanceTarget; def: ActionDef } {
  const target = parseTarget(req.database)
  const def = resolveAction(app, target, req.action)
  return { target, def }
}

const toError = (p: Problem) => new SepareError(p.status, p.code, p.message, { details: p.details, hint: p.hint })

/** Take the lock and start the action; resolves with the run (status running). */
export async function startMaintenance(app: App, req: RunRequest, who: Who): Promise<RunRecord> {
  const { target, def } = checkMaintenance(app, req)
  const f = await targetFacts(app, target)
  const problems = problemsOf(app, def, f)
  if (problems.length) throw toError(problems[0])
  const b = busy(app)
  if (b) throw toError(b)
  const runs = recentRuns(app)
  const est = estimate(def, f, lastRunOf(runs, target, def.id))
  const id = newId('dbm')
  const holder = holderId(id)
  // The SQLite worker holds the main file's write lock: the main thread must not wait for it to renew the lease. The
  // worker renews it between steps; during one long statement (VACUUM) the lease outlives its expiry anyway while this
  // process lives (./lease.ts), and the expiry only matters to other hosts, which cannot share an SQLite file.
  const workerRenews = f.engine === 'sqlite' && target === 'main' && !def.readOnly
  const ttlMs = workerRenews ? Math.min(6 * 3600e3, LEASE_TTL_MS + est.seconds * 4000) : LEASE_TTL_MS
  if (!acquireLease(app, holder, ttlMs)) { const again = busy(app); throw toError(again ?? { code: 'maintenance_busy', status: 409, message: 'Another database maintenance action is running', hint: 'Wait for it and try again' }) }
  const record: RunRecord = {
    id, database: target, engine: f.engine, action: def.id, title: def.title, status: 'running', startedAt: nowIso(), finishedAt: null, ms: null, estimateSeconds: est.seconds,
    by: actorOf(who.actor), via: who.via, holder, bytesBefore: workBytes(def, f), bytesAfter: null, progress: null, result: null, error: null,
  }
  try {
    // A run that a crashed process left behind goes into the history as interrupted.
    const stale = storedRunning(app)
    if (stale && !storedRuns(app).some((x) => x.id === stale.id)) saveRuns(app, [{ ...stale, status: 'interrupted', progress: null }, ...storedRuns(app)])
    app.admin.settings.set(RUNNING_KEY, record)
    if (pausesWrites(def)) setPause(app, { database: target, action: def.id, title: def.title, holder, since: record.startedAt, estimateSeconds: est.seconds })
  } catch (e) { clearPause(app, holder); releaseLease(app, holder); throw e }
  const done = execute(app, record, def, f, who, { workerRenews, ttlMs })
  live.set(app, { record, done })
  return { ...record }
}

/** The stored copy of a run: at most KEEP_MESSAGES problems and warnings, with their totals. */
function trimmed(r: RunRecord): RunRecord {
  const res = r.result
  if (!res) return r
  const p = res.problems ?? [], w = res.warnings ?? []
  if (p.length <= KEEP_MESSAGES && w.length <= KEEP_MESSAGES) return r
  return { ...r, result: { ...res, problems: p.slice(0, KEEP_MESSAGES), warnings: w.slice(0, KEEP_MESSAGES), problemsTotal: res.problemsTotal ?? p.length, warningsTotal: res.warningsTotal ?? w.length } }
}
function saveRuns(app: App, runs: RunRecord[]) { app.admin.settings.set(RUNS_KEY, runs.slice(0, KEEP_RUNS).map(trimmed)) }

/** How long a heavy SQLite action waits after setting the write pause, so writes already under way land first. */
export const PAUSE_SETTLE_MS = 1000

async function execute(app: App, record: RunRecord, def: ActionDef, f: TargetFacts, who: Who, o: { workerRenews: boolean; ttlMs: number }): Promise<RunRecord> {
  const t0 = performance.now()
  const timer = o.workerRenews ? null : setInterval(() => renewLease(app, record.holder, LEASE_TTL_MS), RENEW_MS)
  timer?.unref?.()
  const onProgress = (done: number, total: number, step: string | null) => { record.progress = { done, total, step } }
  let outcome: Outcome | null = null, error: RunRecord['error'] = null
  try {
    if (testHooks.delayMs) await sleep(testHooks.delayMs)
    // A request that passed the pause check just before the pause was set may still be on its way to its write. Give
    // such writes a moment to land before the heavy statement takes the file's write lock: otherwise the write waits
    // up to the server's busy timeout (5 s, with the event loop blocked) and the change may fail.
    if (pausesWrites(def) && f.engine === 'sqlite' && record.database === 'main') await sleep(PAUSE_SETTLE_MS)
    outcome = f.engine === 'postgres'
      ? await runPostgresAction({ url: record.database === 'analytics' ? analyticsPg(app)!.target.url : app.config.databaseUrl!, schema: f.postgres!.schema, action: def.id, versionNum: f.postgres!.versionNum }, onProgress)
      : await runSqliteWorker({ path: f.path!, action: def.id, ...(o.workerRenews ? { lease: { name: LEASE, holder: record.holder, ttlMs: o.ttlMs } } : {}) }, onProgress)
  } catch (e) {
    error = { code: (e as { code?: string }).code && /^[a-z_]+$/.test(String((e as { code?: string }).code)) ? String((e as { code?: string }).code) : 'maintenance_failed', message: (e as Error).message }
  } finally {
    if (timer) clearInterval(timer)
  }
  if (aborted.has(record.id)) { aborted.delete(record.id); return { ...record } } // abortMaintenance saved it
  record.result = outcome
  record.error = error
  record.status = error || !outcome ? 'failed' : outcome.ok ? 'ok' : def.readOnly ? 'problems' : 'failed'
  record.ms = Math.round(performance.now() - t0)
  record.finishedAt = nowIso()
  if (pausesWrites(def)) clearPause(app, record.holder)
  if (f.engine === 'sqlite' && record.database === 'main') flushDeferred(app.admin.db) // writes the pause held back
  try { record.bytesAfter = workBytes(def, await targetFacts(app, record.database)) } catch { /* the facts cannot be read: leave it */ }
  finish(app, record)
  const r = record.result
  const summary = record.error ? `${def.title} of the ${record.database} database failed: ${record.error.message}` : `${def.title} of the ${record.database} database: ${r?.summary ?? record.status}`
  app.activity.record({
    action: 'database.maintenance', category: 'system', actor: who.actor, via: who.via, ip: who.ip ?? null, outcome: record.status === 'failed' ? 'failed' : 'success',
    target: { type: 'database', id: record.database, label: f.label }, summary: summary.slice(0, 300),
    details: { run: record.id, action: def.id, engine: record.engine, status: record.status, ms: record.ms, problems: r?.problems?.length ?? 0, bytesBefore: record.bytesBefore, bytesAfter: record.bytesAfter, ...(record.error ? { error: record.error.code } : {}) },
  })
  return { ...record, progress: null }
}

/** Save a run that ended (finished, failed or interrupted) and release the lock. */
function finish(app: App, record: RunRecord) {
  const finished: RunRecord = { ...record, progress: null }
  try {
    saveRuns(app, [finished, ...storedRuns(app).filter((r) => r.id !== record.id)])
    if (storedRunning(app)?.id === record.id) app.admin.settings.delete(RUNNING_KEY)
  } catch (e) { console.error('[separe] database maintenance: saving the result failed', (e as Error).message) }
  releaseLease(app, record.holder)
}

/**
 * The CLI was interrupted (SIGINT, SIGTERM): the run is recorded as interrupted and the lock and the pause are
 * released, as far as the database lets this process write now (a VACUUM still holds the write lock until the process
 * exits; then the next reader sees a dead holder and takes over). Returns the run, if one was going.
 */
export function abortMaintenance(app: App): RunRecord | null {
  const mine = live.get(app)
  if (!mine || mine.record.status !== 'running') return null
  const r = mine.record
  aborted.add(r.id)
  r.status = 'interrupted'
  r.finishedAt = nowIso()
  r.error = { code: 'maintenance_interrupted', message: 'The process running it was stopped' }
  clearPause(app, r.holder)
  finish(app, r)
  return { ...r }
}

/**
 * Server start: what a process of this host left behind when it died (a crash, a kill): its lease, its pause and its
 * running record, which goes into the history as interrupted.
 */
export function recoverMaintenance(app: App): { lease: string | null; interrupted: string | null } {
  const lease = clearStaleLease(app)
  let interrupted: string | null = null
  try {
    const r = storedRunning(app)
    if (r && holderAlive(r.holder) === false) {
      saveRuns(app, [{ ...r, status: 'interrupted', progress: null, finishedAt: r.finishedAt ?? nowIso() }, ...storedRuns(app).filter((x) => x.id !== r.id)])
      app.admin.settings.delete(RUNNING_KEY)
      interrupted = r.id
    }
    const p = app.admin.settings.get<WritePause>(PAUSE_KEY)
    if (p && holderAlive(p.holder) === false) app.admin.settings.delete(PAUSE_KEY)
  } catch (e) { console.error('[separe] database maintenance: recovering after a crash failed', (e as Error).message) }
  return { lease, interrupted }
}

/**
 * `separe-server database unlock`: clear a maintenance lock and pause that are stuck (a holder that hangs, a crash on
 * another host). Refused while the holder still counts (its process lives on this host, or another host's lease has
 * not expired) unless `force`, which says the action may still be running. The run goes into the history as
 * interrupted, and the unlock is an activity event.
 */
export function unlockMaintenance(app: App, o: { force?: boolean; actor?: ActivityInput['actor']; via?: Via } = {}) {
  const row = leaseRow(app)
  const pause = app.admin.settings.get<WritePause>(PAUSE_KEY) ?? null
  const running = storedRunning(app)
  if (!row && !pause && !running) return { cleared: false as const, message: 'Nothing to unlock: no maintenance lock, pause or run is stored' }
  const held = leaseOf(app)
  if (held && !o.force) {
    const h = parseHolder(held.holder)
    const alive = holderAlive(held.holder)
    throw new SepareError(409, 'maintenance_busy', alive ? `The maintenance action of process ${h?.pid} on this host is still running` : `Another host (${h?.host ?? 'unknown'}) holds the maintenance lock until ${new Date(held.expiresAt).toISOString()}`, {
      details: { reason: 'running', holder: held.holder, expiresAt: new Date(held.expiresAt).toISOString() },
      hint: alive ? `Wait for it, or stop that process (kill ${h?.pid}); then the lock is free by itself. --force clears it anyway, while the action may still run` : 'Wait for its expiry, or pass --force if that host is gone',
    })
  }
  if (row) app.admin.db.prepare('DELETE FROM scheduler_leases WHERE name = ?').run(LEASE)
  if (pause) app.admin.settings.delete(PAUSE_KEY)
  if (running) {
    saveRuns(app, [{ ...running, status: 'interrupted', progress: null, finishedAt: running.finishedAt ?? nowIso(), error: { code: 'maintenance_unlocked', message: 'The lock was cleared with separe-server database unlock' } },
      ...storedRuns(app).filter((x) => x.id !== running.id)])
    app.admin.settings.delete(RUNNING_KEY)
  }
  const forced = !!held
  app.activity.record({ action: 'database.maintenance_unlocked', category: 'system', actor: o.actor ?? { kind: 'system', id: 'cli', label: 'separe-server database unlock' }, via: o.via ?? 'cli', outcome: 'success',
    target: { type: 'database', id: running?.database ?? pause?.database ?? 'main', label: 'Maintenance lock' }, summary: `Cleared the database maintenance lock${forced ? ' (forced, while it was held)' : ''}`,
    details: { holder: row?.holder ?? null, pause: !!pause, run: running?.id ?? null, forced } })
  return { cleared: true as const, forced, holder: row?.holder ?? null, pause: !!pause, run: running?.id ?? null,
    message: forced ? 'Cleared the lock while it was held: the action may still be running. Check the database (separe-server database check) when it has stopped' : 'Cleared the stale maintenance lock' }
}

/** Test hook: wait this long before the action runs (tests observe the lock while a run is under way). */
export const testHooks = { delayMs: 0 }

/** Run one SQLite action in a worker thread. Exported for tests (the worker's error path). */
export function runSqliteWorker(job: SqliteJob, onProgress: (done: number, total: number, step: string | null) => void = () => {}): Promise<SqliteOutcome> {
  return new Promise((ok, fail) => {
    const w = new Worker(workerUrl('./sqlite-worker.ts', import.meta.url), { workerData: { maintenance: job }, name: 'separe-db-maintenance' })
    let settled = false
    w.on('message', (m: WorkerMessage) => {
      if (m.type === 'progress') onProgress(m.done, m.total, m.step)
      else if (m.type === 'done') { settled = true; ok(m.outcome); void w.terminate() }
      else if (m.type === 'error') { settled = true; fail(Object.assign(new Error(m.message), { code: m.code })); void w.terminate() }
    })
    w.once('error', (e) => { if (!settled) { settled = true; fail(e) } })
    w.once('exit', (code) => { if (!settled) { settled = true; fail(new Error(`the maintenance worker exited with code ${code}`)) } })
  })
}

/** The run with this id once it has finished, or as it stands after `ms` (0: now). */
export async function waitForRun(app: App, id: string, ms: number): Promise<RunRecord | null> {
  const mine = live.get(app)
  if (mine && mine.record.id === id) {
    if (mine.record.status !== 'running' || ms <= 0) return { ...mine.record }
    let t: NodeJS.Timeout | undefined
    const timeout = new Promise<null>((r) => { t = setTimeout(() => r(null), ms) })
    try { return (await Promise.race([mine.done, timeout])) ?? { ...mine.record } } finally { clearTimeout(t) }
  }
  return recentRuns(app).find((r) => r.id === id) ?? (storedRunning(app)?.id === id ? storedRunning(app) : null)
}

/** The newest integrity check of the main database (quick or full), for the overview's Integrity fact. */
export function lastIntegrityCheck(app: App): RunRecord | null {
  try { return storedRuns(app).find((r) => r.database === 'main' && (r.action === 'integrity-check' || r.action === 'quick-check') && (r.status === 'ok' || r.status === 'problems')) ?? null } catch { return null }
}
