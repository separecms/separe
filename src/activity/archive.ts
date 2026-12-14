// 0.34 (N1, TES-365): retention and the archive (internal/PLAN-0.34.md § Retention, archive and privacy). A daily job
// moves events older than the retention period out of the database into monthly files:
//   <data>/archive/activity/activity-<scope>-<YYYY-MM>.ndjson.gz   (scope: a project id, an organization id or "instance")
// one JSON event per line, the shape of the NDJSON export. Each run appends a gzip member to the month's file (a file of
// concatenated members is a valid gzip file), verifies the whole file (event count and SHA-256 of what was written)
// and only then deletes the archived rows, in batches, by id. A failed verification truncates the file back and keeps
// the rows. Project archives are also copied to the project's backup targets (encrypted where the target encrypts).
// Files older than `archiveMonths` are deleted (0 keeps them forever). On SQLite an incremental vacuum returns the
// freed pages to the disk after a purge (new databases use auto_vacuum = INCREMENTAL); Postgres relies on autovacuum.
// TES-370: with `archiveEnabled: false` the job deletes those events instead (no file; recorded as activity.purged).
// Archived months stay searchable: searchArchive() streams a file through the same filters, read-only; nothing is
// ever imported back.
import { loggingLimits } from './limits.ts'
import { createReadStream, existsSync, mkdirSync, appendFileSync, statSync, truncateSync, unlinkSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { gzipSync, createGunzip } from 'node:zlib'
import { createInterface } from 'node:readline'
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { nowIso } from '../lib/ids.ts'
import { ArchiveIndex, hiddenDoc, type ActivityScope, type ActivityStore, type ArchiveRow } from './store.ts'
import { effectiveActivity, instanceActivitySettings } from './settings.ts'
import { eventMatches, inPeriod, type ActivityDims } from './filters.ts'
import type { ActivityEvent } from './types.ts'

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const SCOPE_RE = /^[A-Za-z0-9_-]{1,64}$/
const BATCH = 5000

export const archiveDir = (app: App) => join(app.config.dataDir, 'archive', 'activity')
export const archiveFileName = (scope: string, month: string) => `activity-${scope}-${month}.ndjson.gz`
export const archiveIndex = (app: App) => new ArchiveIndex(app.admin.db)

interface ArchiveScope { scope: string; projectId: string | null; organizationId: string | null; sql: string; params: unknown[]; retentionDays: number; archiveMonths: number; archiveEnabled: boolean }

/** Every scope the job looks at: projects (their settings), deleted projects' leftovers, organizations, the instance. */
function scopes(app: App): ArchiveScope[] {
  const out: ArchiveScope[] = []
  const lim = loggingLimits(app.admin.db) // TES-485: retention never above the instance limit
  const inst = instanceActivitySettings(app.admin.db, lim)
  const instSettings = { retentionDays: inst.retentionDays, archiveMonths: inst.archiveMonths, archiveEnabled: inst.archiveEnabled }
  for (const p of app.admin.listProjects()) {
    const { retentionDays, archiveMonths, archiveEnabled } = effectiveActivity(p.settings?.activity, lim)
    const s = { retentionDays, archiveMonths, archiveEnabled }
    out.push({ scope: p.id, projectId: p.id, organizationId: p.organizationId ?? null, sql: 'project_id = ?', params: [p.id], ...s })
  }
  for (const pid of app.activity.store.orphanProjects()) {
    if (SCOPE_RE.test(pid)) out.push({ scope: pid, projectId: pid, organizationId: null, sql: 'project_id = ?', params: [pid], ...instSettings })
  }
  for (const o of app.identity.orgs.list()) {
    const { retentionDays, archiveMonths, archiveEnabled } = effectiveActivity((o.settings as { activity?: object }).activity, lim)
    const s = { retentionDays, archiveMonths, archiveEnabled }
    out.push({ scope: o.id, projectId: null, organizationId: o.id, sql: 'project_id IS NULL AND organization_id = ?', params: [o.id], ...s })
  }
  out.push({ scope: 'instance', projectId: null, organizationId: null, sql: 'project_id IS NULL AND organization_id IS NULL', params: [], ...instSettings })
  return out
}

export interface ArchiveReport {
  ranAt: string
  dryRun: boolean
  scopes: { scope: string; cutoff: string; archiveEnabled: boolean; archived: number; deleted: number; months: { month: string; events: number; bytes: number }[]; prunedFiles: string[]; error?: string }[]
  archived: number
  /** TES-370: events deleted without an archive (scopes with archiveEnabled: false). */
  deleted: number
  vacuum: 'incremental' | 'not_enabled' | 'postgres_autovacuum' | 'none'
}

/** One run of the job (daily, and POST …/activity/archive/run for admins and tests). */
export async function runActivityArchive(app: App, opts: { now?: number; dryRun?: boolean; scope?: string } = {}): Promise<ArchiveReport> {
  const now = opts.now ?? Date.now()
  const store = app.activity.store
  const index = archiveIndex(app)
  const report: ArchiveReport = { ranAt: new Date(now).toISOString(), dryRun: !!opts.dryRun, scopes: [], archived: 0, deleted: 0, vacuum: 'none' }
  for (const s of scopes(app)) {
    if (opts.scope && s.scope !== opts.scope) continue
    const cutoff = new Date(now - s.retentionDays * 864e5).toISOString()
    const r: ArchiveReport['scopes'][number] = { scope: s.scope, cutoff, archiveEnabled: s.archiveEnabled, archived: 0, deleted: 0, months: [], prunedFiles: [] }
    report.scopes.push(r)
    try {
      if (!s.archiveEnabled) r.deleted = opts.dryRun ? store.countBefore(s.sql, s.params, cutoff) : purge(store, s, cutoff)
      else for (;;) {
        const rows = store.before(s.sql, s.params, cutoff, BATCH)
        if (!rows.length) break
        if (opts.dryRun) { r.archived = store.countBefore(s.sql, s.params, cutoff); break }
        const byMonth = new Map<string, ActivityEvent[]>()
        for (const e of rows) { const m = e.ts.slice(0, 7); let l = byMonth.get(m); if (!l) byMonth.set(m, (l = [])); l.push(e) }
        for (const [month, events] of byMonth) {
          const row = await appendMonth(app, s, month, events)
          const deleted = store.deleteIds(events.map((e) => e.id))
          r.archived += deleted
          const m = r.months.find((x) => x.month === month)
          if (m) { m.events = row.events; m.bytes = row.bytes } else r.months.push({ month, events: row.events, bytes: row.bytes })
        }
        if (rows.length < BATCH) break
      }
      if (!opts.dryRun) r.prunedFiles = await pruneArchives(app, index, s, now)
    } catch (e) {
      r.error = (e as Error).message
      console.error(`[separe] activity archive failed for ${s.scope}:`, r.error)
    }
    report.archived += r.archived
    report.deleted += r.deleted
    if (r.archived && !opts.dryRun) {
      app.activity.record({ action: 'activity.archived', category: 'data', via: 'system', projectId: s.projectId && app.admin.project(s.projectId) ? s.projectId : null,
        organizationId: s.organizationId, actor: { kind: 'system', id: null, label: 'Activity archive' }, target: { type: 'archive', id: s.scope },
        details: { events: r.archived, months: r.months.map((m) => m.month), cutoff, month: r.months.map((m) => m.month).join(', ') } })
    }
    if (r.deleted && !opts.dryRun) {
      app.activity.record({ action: 'activity.purged', category: 'data', via: 'system', projectId: s.projectId && app.admin.project(s.projectId) ? s.projectId : null,
        organizationId: s.organizationId, actor: { kind: 'system', id: null, label: 'Activity retention' }, target: { type: 'activity', id: s.scope },
        details: { events: r.deleted, cutoff } })
    }
  }
  if ((report.archived || report.deleted) && !opts.dryRun) report.vacuum = vacuum(app)
  return report
}

/** TES-370: delete a scope's events older than the cutoff, in batches, without archiving them. */
function purge(store: ActivityStore, s: ArchiveScope, cutoff: string): number {
  let n = 0
  for (;;) {
    const rows = store.before(s.sql, s.params, cutoff, BATCH)
    if (!rows.length) break
    n += store.deleteIds(rows.map((e) => e.id))
    if (rows.length < BATCH) break
  }
  return n
}

/** Return freed pages to the disk after a purge: SQLite with incremental auto-vacuum; Postgres has autovacuum. */
function vacuum(app: App): ArchiveReport['vacuum'] {
  if (app.database === 'postgres') return 'postgres_autovacuum'
  try {
    const mode = Number((app.admin.db.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum: number } | undefined)?.auto_vacuum ?? 0)
    if (mode !== 2) return 'not_enabled'
    app.admin.db.exec('PRAGMA incremental_vacuum')
    return 'incremental'
  } catch { return 'none' }
}

/** SHA-256 of a file (from byte `start`), streamed. */
async function sha256File(file: string, start = 0): Promise<string> {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(file, { start })) h.update(chunk as Buffer)
  return h.digest('hex')
}

/** Count the events (lines) of an archive file by streaming it. */
async function countLines(file: string): Promise<number> {
  let n = 0
  const rl = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity })
  for await (const line of rl) if (line.trim()) n++
  return n
}

/** Append events to a month's file, verify count and checksum, copy it to the backup targets, update the index. */
async function appendMonth(app: App, s: ArchiveScope, month: string, events: ActivityEvent[]): Promise<ArchiveRow> {
  const dir = archiveDir(app)
  mkdirSync(dir, { recursive: true })
  const name = archiveFileName(s.scope, month)
  const file = join(dir, name)
  const index = archiveIndex(app)
  const prev = index.get(s.scope, month)
  let before = 0, prevEvents = 0
  if (existsSync(file)) {
    before = statSync(file).size
    prevEvents = prev && prev.bytes === before ? prev.events : await countLines(file) // trust the index only when it describes this file
  }
  const member = gzipSync(Buffer.from(events.map((e) => JSON.stringify(e)).join('\n') + '\n'))
  const memberSha = createHash('sha256').update(member).digest('hex')
  appendFileSync(file, member)
  try {
    if (await sha256File(file, before) !== memberSha) throw new Error('checksum mismatch after writing')
    const total = await countLines(file)
    if (total !== prevEvents + events.length) throw new Error(`event count mismatch (${total} in the file, expected ${prevEvents + events.length})`)
  } catch (e) {
    try { truncateSync(file, before) } catch { /* keep what we can */ }
    throw new SepareError(500, 'archive_verification_failed', `The activity archive ${name} could not be verified: ${(e as Error).message}; the events stay in the database`)
  }
  const bytes = statSync(file).size
  const sha256 = await sha256File(file)
  const targets = await copyToTargets(app, s, name, file)
  const row = { scope: s.scope, month, projectId: s.projectId, organizationId: s.organizationId, file: name, events: prevEvents + events.length, bytes, sha256, targets }
  index.upsert(row)
  return { ...row, createdAt: prev?.createdAt ?? nowIso(), updatedAt: nowIso() }
}

/**
 * TES-370: where a scope's archive files are copied: a project's backup targets (not the built-in local one, not git).
 * Organization and instance archives (and those of deleted projects) stay in the data folder only, so this is empty.
 */
export async function archiveTargets(app: App, level: { projectId?: string | null }): Promise<{ id: string; name: string; kind: string }[]> {
  if (!level.projectId || !app.admin.project(level.projectId)) return []
  try {
    const ops = await import('../dataops/service.ts')
    return ops.dataops(app).store.targets(level.projectId).filter((t) => t.kind !== 'git').map((t) => ({ id: t.id, name: t.name, kind: t.kind }))
  } catch { return [] }
}

/** Copy an archive file to the scope's targets (archiveTargets): the archive goes to `activity/<file>` there. */
async function copyToTargets(app: App, s: ArchiveScope, name: string, file: string): Promise<ArchiveRow['targets']> {
  const out: ArchiveRow['targets'] = []
  const targets = await archiveTargets(app, s)
  const pid = s.projectId
  if (!targets.length || !pid) return out
  const ops = await import('../dataops/service.ts')
  const d = ops.dataops(app)
  for (const t of targets) {
    try {
      const { rec, target } = d.snapshots.open(pid, t.id)
      let body: Uint8Array = readFileSync(file)
      if (rec.encrypt) { const { encryptObject } = await import('../dataops/crypto.ts'); body = encryptObject(body) }
      await target.put(`activity/${name}`, body, { contentType: 'application/gzip' })
      out.push({ id: t.id, name: t.name, ok: true })
    } catch (e) { out.push({ id: t.id, name: t.name, ok: false, error: (e as Error).message.slice(0, 300) }) }
  }
  return out
}

/** Delete archive files older than archiveMonths (local file, index row, target copies). */
async function pruneArchives(app: App, index: ArchiveIndex, s: ArchiveScope, now: number): Promise<string[]> {
  if (!(s.archiveMonths > 0)) return []
  const d = new Date(now)
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() - s.archiveMonths)
  const oldest = d.toISOString().slice(0, 7) // months before this one are past the limit
  const out: string[] = []
  for (const a of index.list(s.scope)) {
    if (a.month >= oldest) continue
    const file = join(archiveDir(app), a.file)
    try { if (existsSync(file)) unlinkSync(file) } catch { continue }
    if (s.projectId && app.admin.project(s.projectId)) {
      try {
        const ops = await import('../dataops/service.ts')
        for (const t of a.targets) { try { await ops.dataops(app).snapshots.open(s.projectId, t.id).target.delete(`activity/${a.file}`) } catch { /* gone or unreachable */ } }
      } catch { /* dataops unavailable */ }
    }
    index.delete(a.scope, a.month)
    out.push(a.file)
  }
  return out
}

/** The archive files of a month a reader may search (project: its own; organization: its projects and itself; instance: all). */
export function archivesFor(app: App, level: { projectId?: string; organizationId?: string }, month?: string): ArchiveRow[] {
  const index = archiveIndex(app)
  const rows = level.projectId ? index.list(level.projectId) : level.organizationId ? index.listOrganization(level.organizationId) : index.all()
  return month ? rows.filter((r) => r.month === month) : rows
}

/** The local path of an archive file (404 when it is not there). */
export function archiveFile(app: App, row: ArchiveRow): string {
  const file = join(archiveDir(app), row.file)
  if (!existsSync(file)) throw new SepareError(404, 'archive_missing', `The archive file ${row.file} is missing on this server`, { hint: 'A copy may be on the project\'s backup targets under activity/' })
  return file
}

/** The JS form of an ActivityScope (archive search applies the same visibility as the database queries). */
export function scopeMatches(e: ActivityEvent, s: ActivityScope): boolean {
  if (s.projectId && e.projectId !== s.projectId) return false
  if (s.organizationId && e.organizationId !== s.organizationId) return false
  if (s.excludeProjects?.length && e.projectId && s.excludeProjects.includes(e.projectId)) return false
  if (s.projectIds && (!e.projectId || !s.projectIds.includes(e.projectId))) return false // TES-714: as the SQL (project_id IN …)
  if (s.datasets && (!e.dataset || !s.datasets.includes(e.dataset))) return false
  if (s.hiddenDatasets?.length && e.dataset && s.hiddenDatasets.includes(e.dataset)) return false
  if (s.types && e.docType && !s.types.includes(e.docType)) return false
  if (s.hiddenTypes?.length && e.docType && s.hiddenTypes.includes(e.docType)) return false
  if (hiddenDoc(s, e.dataset, e.target.id)) return false // TES-556
  if (s.document) {
    if (e.dataset !== s.document.dataset) return false
    const docs = (e.details?.documents as { id?: string }[] | undefined) ?? []
    if (e.target.id !== s.document.id && !(e.target.type === 'documents' && docs.some((d) => d?.id === s.document!.id))) return false
  }
  return true
}

/**
 * Search archived months: stream the files through the scope, filters and period (read-only, nothing is imported).
 * Returns the matching events newest first (at most `cap`; `truncated` says when there were more).
 */
export async function searchArchive(app: App, rows: ArchiveRow[], s: ActivityScope, dims: ActivityDims, period: { from: string | null; to: string | null }, cap = 100_000): Promise<{ events: ActivityEvent[]; scanned: number; truncated: boolean }> {
  const events: ActivityEvent[] = []
  let scanned = 0, truncated = false
  for (const row of rows) {
    const file = archiveFile(app, row)
    const rl = createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity })
    for await (const line of rl) {
      if (!line.trim()) continue
      scanned++
      let e: ActivityEvent
      try { e = JSON.parse(line) as ActivityEvent } catch { continue }
      if (!scopeMatches(e, s) || !inPeriod(e, period) || !eventMatches(e, dims)) continue
      if (events.length >= cap) { truncated = true; continue }
      events.push(e)
    }
  }
  events.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : a.id < b.id ? 1 : -1))
  return { events, scanned, truncated }
}

/** Daily job (first run 15 minutes after boot, after the other retention jobs). */
export function startActivityArchiveJob(app: App, intervalMs = 24 * 3600e3, firstMs = 15 * 60e3): () => void {
  return app.jobs.every('activity-archive', {
    intervalMs, firstMs,
    run: async () => {
      const r = await runActivityArchive(app)
      if (r.archived) console.log(`[separe] activity archive: moved ${r.archived} event(s) to ${r.scopes.filter((s) => s.archived).length} archive scope(s)`)
    },
  })
}
