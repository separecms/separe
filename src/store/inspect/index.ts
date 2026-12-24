// Server admin › Database & storage (2026-11-16): a read-only view of every database of the instance, for instance admins and agents.
//   GET /v1/instance/database   overview: engine, files, settings, totals, sizes by area and by table, migrations, media
// TES-642: there is no table browser and no row preview; operators read rows with sqlite3 or psql on the server.
// Routes: src/server/routes/database.ts. MCP: get_instance_status { part: "database" }. Guide: docs/self-hosting/database.md.
//
// The databases: the main one (SQLite separe.db or Postgres), the analytics (analytics.db or a Postgres schema) and
// firewall-shared.db. Measuring (dbstat over every SQLite page, the data directory walk) runs in a worker thread and is
// cached for CACHE_MS; Postgres answers from its catalog. Nothing here writes. Maintenance actions are
// src/store/maintenance/ (TES-460).
import { existsSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { App } from '../../server/context.ts'
import { SepareError } from '../../lib/errors.ts'
import { workerUrl } from '../../lib/sync-worker.ts'
import { VERSION } from '../../version.ts'
import { S3BlobStorage } from '../../media/s3-blobs.ts'
import { ASSET_TYPES } from '../../schema/builtins.ts'
import { redactUrl, type PgDatabase } from '../postgres/db.ts'
import { isSquashMarker, migrationNames, migrationsDir } from '../migrations.ts'
import { AREAS, areaLabel, areaOf, type AreaId } from './areas.ts'
import type { SqliteFacts, SqliteMeasure } from './sqlite.ts'
import { pgOverview, pgTables, type PgOverview, type PgQuery, type PgTable } from './postgres.ts'
import type { MeasureJob, MeasureResult } from './measure-worker.ts'
import type { WalkResult } from './walk.ts'
import { lastIntegrityCheck } from '../maintenance/index.ts' // TES-460
import { fileSize, pgOf } from './shared.ts'
import { analytics } from '../../analytics/index.ts'
import { describeFailure } from '../../analytics/postgres/db.ts'
import { analyticsStatus } from '../backends.ts'
import { analyticsPg, foldPartitions, withAnalyticsPg } from './analytics.ts'

export type DbId = 'main' | 'analytics' | 'firewall'

/** How long a measurement is reused, and how soon `refresh` may measure again. */
export const CACHE_MS = 60_000
const REFRESH_MIN_MS = 5_000
const MEASURE_TIMEOUT_MS = 120_000
const WALK_MAX_ENTRIES = 200_000

interface DbDef { id: DbId; label: string; engine: 'sqlite' | 'postgres'; path: string | null; role: string }

const homeDir = (app: App) => app.config.dataDir

export function databasesOf(app: App): DbDef[] {
  const home = homeDir(app)
  const main: DbDef = app.database === 'postgres'
    ? { id: 'main', label: 'Main database', engine: 'postgres', path: null, role: 'Content, history, users, settings and every module\'s data' }
    : { id: 'main', label: 'Main database', engine: 'sqlite', path: join(home, 'separe.db'), role: 'Content, history, users, settings and every module\'s data' }
  return [
    main,
    { id: 'analytics', label: 'Analytics', ...(analyticsPg(app) ? { engine: 'postgres' as const, path: null } : { engine: 'sqlite' as const, path: join(home, 'analytics.db') }), role: 'Request log, rollups, query statistics and alerts' },
    { id: 'firewall', label: 'Firewall shared state', engine: 'sqlite', path: join(home, 'firewall-shared.db'), role: 'Rate limits and bans shared by the server\'s processes' },
  ]
}

const blobRoot = (app: App) => (app.blobs as unknown as { root?: string }).root
const pgQuery = (pg: PgDatabase): PgQuery => (sql, params = []) => pg.native(sql, params)

/**
 * TES-460: the measuring queries read tables (sizes, counts) on the server's own connection, which the event loop waits
 * for. A table held exclusively (VACUUM FULL) is left out by the queries themselves (pg_locks, ./postgres.ts); a lock
 * taken just after that look makes a statement wait at most LOCK_WAIT, and one retry then sees the lock.
 */
const LOCK_WAIT = '1s'
function lockSafe<T>(pg: PgDatabase, fn: () => T): T {
  if (pg.isTransaction) return fn()
  const attempt = () => {
    pg.worker.call('exec', ['BEGIN READ ONLY'])
    try {
      pg.worker.call('exec', [`SET LOCAL lock_timeout = '${LOCK_WAIT}'`])
      const r = fn()
      pg.worker.call('exec', ['COMMIT'])
      return r
    } catch (e) { try { pg.worker.call('exec', ['ROLLBACK']) } catch { /* connection lost */ } throw e }
  }
  try { return attempt() } catch (e) {
    if (/55P03/.test(String((e as { code?: string }).code ?? '')) || /lock timeout/i.test((e as Error).message)) return attempt()
    throw e
  }
}

// ------------------------------------------------------------------------------------------------ measuring

interface Measurement { at: number; ms: number; sqlite: MeasureResult['sqlite']; walk: MeasureResult['walk']; pg: PgTable[] | null; pgError?: string; /** The analytics on Postgres. */ analytics: PgTable[] | null; analyticsError?: string; assets: { count: number; bytes: number } | null }
const cache = new WeakMap<App, { m?: Measurement; pending?: Promise<Measurement> }>()

function runWorker(job: MeasureJob): Promise<MeasureResult> {
  return new Promise((ok, fail) => {
    const w = new Worker(workerUrl('./measure-worker.ts', import.meta.url), { workerData: job, name: 'separe-db-measure' })
    const timer = setTimeout(() => { void w.terminate(); fail(new Error(`measuring took longer than ${MEASURE_TIMEOUT_MS / 1000} s`)) }, MEASURE_TIMEOUT_MS)
    w.once('message', (m) => { clearTimeout(timer); ok(m as MeasureResult); void w.terminate() })
    w.once('error', (e) => { clearTimeout(timer); fail(e) })
    w.once('exit', (code) => { clearTimeout(timer); if (code !== 0) fail(new Error(`the measuring worker exited with code ${code}`)) })
  })
}

/** Test hook: measure SQLite without dbstat (the estimate). */
export const inspectOptions = { dbstat: undefined as boolean | undefined }

async function measure(app: App, refresh = false): Promise<Measurement> {
  let slot = cache.get(app)
  if (!slot) cache.set(app, (slot = {}))
  const age = slot.m ? Date.now() - slot.m.at : Infinity
  if (slot.m && (age < (refresh ? REFRESH_MIN_MS : CACHE_MS))) return slot.m
  if (slot.pending) return slot.pending
  const t0 = performance.now()
  const dbs = databasesOf(app)
  const job: MeasureJob = {
    sqlite: dbs.filter((d) => d.engine === 'sqlite' && d.path && existsSync(d.path)).map((d) => ({ id: d.id, path: d.path!, dbstat: inspectOptions.dbstat })),
    walk: [{ id: 'home', path: app.config.dataDir, maxEntries: WALK_MAX_ENTRIES }],
  }
  const run = (async (): Promise<Measurement> => {
    const r = await runWorker(job)
    let pg: PgTable[] | null = null, pgError: string | undefined
    const p = pgOf(app)
    if (p) { try { pg = lockSafe(p, () => pgTables(pgQuery(p))) } catch (e) { pgError = (e as Error).message } }
    let own: PgTable[] | null = null, analyticsError: string | undefined
    const a = analyticsPg(app)
    if (a) {
      const { problem } = analytics(app).engine.health()
      if (problem) analyticsError = problem.message
      else try { own = foldPartitions(await withAnalyticsPg(a, (q) => pgTables(q))) } catch (e) { analyticsError = describeFailure(e, a.target).message }
    }
    return { at: Date.now(), ms: Math.round(performance.now() - t0), sqlite: r.sqlite, walk: r.walk, pg, pgError, analytics: own, analyticsError, assets: assetTotals(app, pg) }
  })()
  slot.pending = run
  try { return (slot.m = await run) } catch (e) {
    throw new SepareError(500, 'database_inspect_failed', `Could not measure the databases: ${(e as Error).message}`, { hint: 'Try again in a minute; `separe doctor` checks the database files' })
  } finally { slot.pending = undefined }
}

/** Published asset documents and their bytes. */
function assetTotals(app: App, pgTablesNow: PgTable[] | null = null): { count: number; bytes: number } | null {
  try {
    if (pgTablesNow?.some((t) => t.name === 'documents' && t.locked)) return null // TES-460: it would wait for VACUUM FULL
    const types = [...ASSET_TYPES].map((t) => `'${t.replace(/'/g, "''")}'`).join(', ')
    const p = pgOf(app)
    const row = p
      ? lockSafe(p, () => pgQuery(p)(`SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN jsonb_typeof(doc::jsonb->'size') = 'number' THEN (doc::jsonb->>'size')::numeric END), 0) AS b FROM documents WHERE is_draft = 0 AND type IN (${types})`)[0])
      : app.admin.db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(json_extract(doc, '$.size')), 0) AS b FROM documents WHERE is_draft = 0 AND type IN (${types})`).get() as Record<string, unknown>
    return { count: Number(row?.n ?? 0), bytes: Number(row?.b ?? 0) }
  } catch { return null }
}

// ------------------------------------------------------------------------------------------------ tables

export interface TableRow {
  database: DbId; name: string; area: AreaId; areaLabel: string
  rows: number; rowsExact: boolean; dataBytes: number; indexBytes: number; totalBytes: number; share: number; indexCount: number
  internal: boolean; withoutRowid?: boolean; deadRows?: number; lastAnalyze?: string | null; lastVacuum?: string | null
}

function tableRows(app: App, m: Measurement): TableRow[] {
  const out: Omit<TableRow, 'share'>[] = []
  for (const d of databasesOf(app)) {
    if (d.engine === 'postgres') {
      for (const t of (d.id === 'main' ? m.pg : m.analytics) ?? []) {
        const area = areaOf(d.id, t.name)
        out.push({ database: d.id, name: t.name, area, areaLabel: areaLabel(area), rows: t.rows, rowsExact: t.rowsExact, dataBytes: t.dataBytes, indexBytes: t.indexBytes,
          totalBytes: t.dataBytes + t.indexBytes, indexCount: t.indexCount, internal: t.name.startsWith('_'), deadRows: t.deadRows, lastAnalyze: t.lastAnalyze, lastVacuum: t.lastVacuum })
      }
      continue
    }
    const r = m.sqlite[d.id]
    if (!r?.ok) continue
    for (const t of r.value.tables) {
      const area = t.internal ? 'system' : areaOf(d.id, t.name)
      out.push({ database: d.id, name: t.name, area, areaLabel: areaLabel(area), rows: t.rows, rowsExact: t.rowsExact, dataBytes: t.dataBytes, indexBytes: t.indexBytes,
        totalBytes: t.dataBytes + t.indexBytes, indexCount: t.indexes.length, internal: t.internal, ...(t.withoutRowid ? { withoutRowid: true } : {}) })
    }
  }
  const total = out.reduce((n, t) => n + t.totalBytes, 0)
  return out.map((t) => ({ ...t, share: total ? Math.round((t.totalBytes / total) * 10_000) / 10_000 : 0 }))
}

function sizeSources(app: App, m: Measurement): Record<string, 'dbstat' | 'estimate' | 'postgres' | 'missing' | 'error'> {
  return Object.fromEntries(databasesOf(app).map((d) => [d.id, d.engine === 'postgres' ? ((d.id === 'main' ? m.pg : m.analytics) ? 'postgres' : 'error')
    : !m.sqlite[d.id] ? 'missing' : m.sqlite[d.id].ok ? (m.sqlite[d.id] as { value: SqliteMeasure }).value.sizeSource : 'error']))
}

// ------------------------------------------------------------------------------------------------ overview

const liveSqlite = (app: App) => {
  const get = (sql: string) => { try { return Object.values((app.admin.db.prepare(sql).get() ?? {}) as Record<string, unknown>)[0] } catch { return undefined } }
  const sync = Number(get('PRAGMA synchronous'))
  return {
    foreignKeys: Number(get('PRAGMA foreign_keys')) === 1,
    synchronous: (['off', 'normal', 'full', 'extra'][sync] ?? String(sync)) as string,
    busyTimeoutMs: Number(get('PRAGMA busy_timeout') ?? 0),
    walAutocheckpoint: Number(get('PRAGMA wal_autocheckpoint') ?? 0),
  }
}

interface MigrationsInfo { applied: number; available: number; pending: string[]; latest: { number: number; name: string; appliedAt: string | null } | null }

function migrationsInfo(app: App): MigrationsInfo {
  let rows: { name: string; applied_at: string }[] = []
  try { rows = (app.admin.db.prepare('SELECT name, applied_at FROM _migrations_applied').all() as typeof rows).filter((r) => !isSquashMarker(r.name)) } catch { /* none */ }
  const applied = new Set(rows.map((r) => r.name))
  const files = migrationNames(migrationsDir(app.database === 'postgres' ? 'postgres' : 'sqlite'))
  const level = (n: string) => Number(n.split('_')[0]) || 0
  const latest = [...rows].sort((a, b) => level(b.name) - level(a.name) || b.name.localeCompare(a.name))[0]
  return { applied: rows.length, available: files.length, pending: files.filter((f) => !applied.has(f)).sort((a, b) => level(a) - level(b)),
    latest: latest ? { number: level(latest.name), name: latest.name, appliedAt: latest.applied_at ?? null } : null }
}

/** The newest server backup, and what it says about integrity: each one checks its database copies with PRAGMA quick_check, verify checks them again. */
function backupFacts(app: App) {
  try {
    const last = app.admin.db.prepare("SELECT id, status, finished_at, started_at, bytes, error FROM backup_runs WHERE kind = 'server' AND status IN ('ok', 'error') ORDER BY started_at DESC LIMIT 1").get() as Record<string, unknown> | undefined
    const verified = app.admin.db.prepare("SELECT id, verified_at, verify_status, verify_error FROM backup_runs WHERE kind = 'server' AND verified_at IS NOT NULL ORDER BY verified_at DESC LIMIT 1").get() as Record<string, unknown> | undefined
    const lastOk = app.admin.db.prepare("SELECT id, finished_at FROM backup_runs WHERE kind = 'server' AND status = 'ok' ORDER BY started_at DESC LIMIT 1").get() as Record<string, unknown> | undefined
    const candidates: { status: 'ok' | 'failed'; checkedAt: string; source: 'backup' | 'verify' | 'maintenance'; backupId: string | null; message: string }[] = []
    // TES-460: an integrity or quick check from Server admin › Database & storage › Maintenance (or `separe-server database check`).
    const check = lastIntegrityCheck(app)
    if (check?.finishedAt) candidates.push({ status: check.status === 'ok' ? 'ok' : 'failed', checkedAt: check.finishedAt, source: 'maintenance', backupId: null,
      message: check.status === 'ok' ? `${check.title} of the main database passed` : `${check.title} of the main database found problems: ${(check.result?.problems ?? []).slice(0, 3).join('; ').slice(0, 280)}` })
    if (lastOk?.finished_at) candidates.push({ status: 'ok', checkedAt: String(lastOk.finished_at), source: 'backup', backupId: String(lastOk.id), message: 'The database copies of this server backup passed PRAGMA quick_check' })
    if (last?.status === 'error' && /quick_check|backup_copy_failed/i.test(String(last.error ?? ''))) candidates.push({ status: 'failed', checkedAt: String(last.finished_at ?? last.started_at), source: 'backup', backupId: String(last.id), message: String(last.error).slice(0, 300) })
    if (verified?.verified_at) candidates.push({ status: verified.verify_status === 'ok' ? 'ok' : 'failed', checkedAt: String(verified.verified_at), source: 'verify', backupId: String(verified.id),
      message: verified.verify_status === 'ok' ? 'Verify read the archive back and its databases passed PRAGMA quick_check' : String(verified.verify_error ?? 'Verify failed').slice(0, 300) })
    const newest = candidates.sort((a, b) => b.checkedAt.localeCompare(a.checkedAt))[0]
    return {
      lastServerBackup: last ? { id: String(last.id), status: String(last.status), finishedAt: last.finished_at ? String(last.finished_at) : null, bytes: last.bytes === null || last.bytes === undefined ? null : Number(last.bytes) } : null,
      integrity: newest ?? { status: 'unknown' as const, checkedAt: null, source: null, backupId: null, message: 'No check has run yet. Every server backup runs PRAGMA quick_check on its copies; Maintenance runs an integrity check now.' },
    }
  } catch { return { lastServerBackup: null, integrity: { status: 'unknown' as const, checkedAt: null, source: null, backupId: null, message: 'No backup history' } } }
}

function pgLocation(app: App, info: PgOverview | null) {
  const url = app.config.databaseUrl!
  let u: URL | null = null
  try { u = new URL(url) } catch { /* not a URL */ }
  return {
    kind: 'postgres' as const, url: redactUrl(url), host: u?.hostname || null, port: u?.port ? Number(u.port) : 5432,
    database: info?.database ?? (u?.pathname.replace(/^\//, '') || null), user: info?.user ?? (u?.username ? decodeURIComponent(u.username) : null),
    schema: info?.schema ?? (app.admin.db as unknown as PgDatabase).schema ?? 'public', ssl: u?.searchParams.get('sslmode') ?? u?.searchParams.get('ssl') ?? null,
    passwordSet: !!u?.password,
  }
}

const pick = (w: WalkResult | undefined, name: string) => w?.children.find((c) => c.name === name)

export async function databaseOverview(app: App, o: { refresh?: boolean } = {}) {
  const m = await measure(app, o.refresh)
  const dbs = databasesOf(app)
  const tables = tableRows(app, m)
  const p = pgOf(app)
  let pg: PgOverview | null = null, pgError: string | undefined = m.pgError
  if (p) { try { pg = pgOverview(pgQuery(p)) } catch (e) { pgError = (e as Error).message } }
  const live = app.database === 'sqlite' ? liveSqlite(app) : null

  const databases = dbs.map((d) => {
    const own = tables.filter((t) => t.database === d.id)
    const sum = { tables: own.length, rows: own.reduce((n, t) => n + t.rows, 0), dataBytes: own.reduce((n, t) => n + t.dataBytes, 0), indexBytes: own.reduce((n, t) => n + t.indexBytes, 0) }
    if (d.engine === 'postgres') {
      const own = d.id === 'analytics' ? analyticsPg(app) : null, error = own ? m.analyticsError : pgError
      return { id: d.id, label: d.label, role: d.role, engine: d.engine, exists: true, ...sum, bytes: sum.dataBytes + sum.indexBytes, files: [], ...(own ? { location: own.label } : {}), ...(error ? { error } : {}) }
    }
    const exists = !!d.path && existsSync(d.path)
    const files = exists ? [
      { name: d.path!.split(/[\\/]/).pop()!, role: 'database' as const, path: d.path!, bytes: fileSize(d.path!) ?? 0 },
      ...(['-wal', '-shm'] as const).map((s) => ({ name: `${d.path!.split(/[\\/]/).pop()}${s}`, role: s === '-wal' ? 'wal' as const : 'shared memory' as const, path: `${d.path}${s}`, bytes: fileSize(`${d.path}${s}`) })).filter((f) => f.bytes !== null) as { name: string; role: 'wal' | 'shared memory'; path: string; bytes: number }[],
    ] : []
    const r = m.sqlite[d.id]
    const facts: SqliteFacts | null = r?.ok ? r.value.facts : null
    return {
      id: d.id, label: d.label, role: d.role, engine: d.engine, exists, path: d.path, ...sum, bytes: files.reduce((n, f) => n + f.bytes, 0), files,
      ...(facts ? {
        sqlite: { ...facts, freeBytes: facts.freelistCount * facts.pageSize, usedBytes: (facts.pageCount - facts.freelistCount) * facts.pageSize, sizeSource: (r as { value: SqliteMeasure }).value.sizeSource,
          ...(d.id === 'main' && live ? live : {}) },
      } : {}),
      ...(r && !r.ok ? { error: r.error } : {}),
    }
  })

  // Sizes by area over every database: the bar of the overview.
  const allBytes = tables.reduce((n, t) => n + t.totalBytes, 0)
  const areas = AREAS.map((a) => {
    const own = tables.filter((t) => t.area === a.id)
    const bytes = own.reduce((n, t) => n + t.totalBytes, 0)
    return { id: a.id, label: a.label, description: a.description, tables: own.length, rows: own.reduce((n, t) => n + t.rows, 0), bytes, share: allBytes ? Math.round((bytes / allBytes) * 10_000) / 10_000 : 0 }
  }).filter((a) => a.tables > 0).sort((a, b) => b.bytes - a.bytes)

  const rows = (db: DbId, name: string) => { const t = tables.find((x) => x.database === db && x.name === name); return t ? { rows: t.rows, exact: t.rowsExact } : null }
  const docs = rows('main', 'documents')
  const totals = {
    documents: docs, revisions: rows('main', 'revisions'), transactions: rows('main', 'transactions'),
    assets: m.assets ? { rows: m.assets.count, exact: true, bytes: m.assets.bytes } : null,
    projects: rows('main', 'projects'), datasets: rows('main', 'datasets'), users: rows('main', 'users'), organizations: rows('main', 'organizations'),
    activityEvents: rows('main', 'audit_log'), analyticsRequests: rows('analytics', 'requests'),
  }

  const home = homeDir(app)
  const homeWalk = m.walk.home
  const s3 = app.blobs instanceof S3BlobStorage ? app.blobs.cfg : null
  const mediaWalk = pick(homeWalk, 'blobs')
  const media = s3
    ? { kind: 's3' as const, bucket: s3.bucket, prefix: s3.prefix ?? '', endpoint: s3.endpoint ?? null, region: s3.region ?? null, localCache: pick(homeWalk, 'cache')?.children?.find((c) => c.name === 'blobs') ?? null, localCacheMb: s3.cacheMb ?? 1024 }
    : { kind: 'local' as const, location: blobRoot(app) ?? join(home, 'blobs'), bytes: mediaWalk?.bytes ?? 0, files: mediaWalk?.files ?? 0, truncated: !!homeWalk?.truncated }
  let disk: { path: string; totalBytes: number; freeBytes: number } | null = null
  try { const st = statfsSync(home); disk = { path: home, totalBytes: Number(st.blocks) * Number(st.bsize), freeBytes: Number(st.bavail) * Number(st.bsize) } } catch { /* not readable */ }

  const main = dbs[0]
  const engineVersion = main.engine === 'postgres' ? (pg ? `PostgreSQL ${pg.version}` : 'PostgreSQL') : `SQLite ${(databases[0] as { sqlite?: { version: string } }).sqlite?.version ?? ''}`.trim()
  const backups = backupFacts(app)
  return {
    generatedAt: new Date().toISOString(), measuredAt: new Date(m.at).toISOString(), measureMs: m.ms, cacheSeconds: CACHE_MS / 1000,
    engine: main.engine, engineVersion,
    location: main.engine === 'postgres' ? pgLocation(app, pg) : { kind: 'sqlite' as const, file: main.path!, directory: home },
    ...(main.engine === 'postgres' ? { postgres: pg ? { ...pg, schemaBytes: databases[0].bytes } : null, ...(pgError ? { postgresError: pgError } : {}) } : {}),
    databases, analytics: analyticsStatus(app), // TES-995: where the analytics are and whether they answer
    bytes: { databases: databases.reduce((n, d) => n + d.bytes, 0), tables: allBytes, ...(pg ? { postgresDatabase: pg.databaseBytes } : {}) },
    areas,
    // TES-642: sizes by table, largest first (rows, data and index bytes, the share of every table's bytes).
    tables: [...tables].sort((a, b) => b.totalBytes - a.totalBytes || a.name.localeCompare(b.name)),
    sizeSource: sizeSources(app, m),
    totals,
    migrations: migrationsInfo(app),
    media,
    dataDirectory: homeWalk ? { path: homeWalk.path, exists: homeWalk.exists, bytes: homeWalk.bytes, files: homeWalk.files, truncated: homeWalk.truncated, entries: homeWalk.children.map(({ children: _c, ...e }) => e) } : null,
    imageCache: { path: join(app.config.dataDir, 'cache', 'images'), bytes: pick(homeWalk, 'cache')?.children?.find((c) => c.name === 'images')?.bytes ?? 0, maxMb: app.config.imageCacheMb },
    disk,
    backups,
    server: { version: VERSION, node: process.version, uptimeSeconds: Math.round(process.uptime()) },
    hint: 'Maintenance (optimize, analyze, integrity check, vacuum, reindex): GET /v1/instance/database/maintenance, Server admin › Database & storage › Maintenance or `separe-server database` (docs/self-hosting/database.md#maintenance). Rows: sqlite3 or psql on the server (docs/self-hosting/database.md#read-the-tables)',
  }
}

/** Test hook: forget the cached measurement. */
export function forgetMeasurement(app: App) { cache.delete(app) }
