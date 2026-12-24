// TES-587: the orphans report and the file hygiene job. An orphan is a private blob of a project (private/<project>/…:
// form uploads and files of private documents at the top, comment attachments under comments/) that no file source
// references any more. They come from writes that stored the file and then failed (a form submission refused after
// its upload, a crash between the blob and its row), or from older bugs. Library blobs are never scanned.
//
// The scan is a background job (app.jobs `file-hygiene`): a daily pass over every project, and a scan an admin asks
// for (POST …/files/orphans/scan queues it; the job picks it up within seconds). It never runs inside a request. Its
// result is stored per project (file_orphan_reports, 005_file_orphans.sql).
//
// Conservative rules: when unsure, the file is kept.
//  - Only content-addressed file names (<sha1>[-<w>x<h>].<ext>) directly under private/<project>/ or under comments/
//    are candidates; anything else is reported as unknown and never deleted.
//  - A blob any source references is kept: comment attachments in every state (sent, pending, in the Trash), every
//    private asset document of every dataset of the project (live or not), and the document's own `path` too.
//  - A blob whose content hash is named anywhere else is kept (src/files/holders.ts): any stored document, a release
//    version, the history, the Trash, an AI run's undo, a waiting approval or proposal, the settings, a profile.
//  - A blob written less than ORPHAN_MIN_AGE_MS ago is kept (an upload, a restore or a file move may be writing it), and
//    so is one whose time the storage does not report.
//  - A cleanup re-checks every file just before deleting it, one at a time (its references read again from the
//    database, its age read again from the storage: an upload of the same bytes marks it as written now), holds the project's
//    snapshot lock (no restore, import or promotion runs meanwhile) and refuses while a server backup runs, a dataset
//    of the project is frozen (an operation is writing it) or a file move of the project waits.
// The pending-upload expiry of every source (`expire`) runs in the same job.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { Project } from '../store/types.ts'
import { can } from '../auth/permissions.ts'
import { SepareError, forbidden } from '../lib/errors.ts'
import { stmt } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'
import { builtinFileSources } from './registry.ts'
import './sources/index.ts'
import { blobDelete } from '../media/media.ts'
import { activeFreeze } from '../content/freeze.ts'
import { dataops } from '../dataops/service.ts'
import { serverBackups } from '../backups/service.ts'
import { fileFollow } from '../media/follow.ts'
import { assertNotAiDestroy } from '../ai/runtime/scope.ts'
import { heldAnywhere, holdersOfHashes, nextTurn } from './holders.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

/** Blobs younger than this are never orphans (uploads, restores and file moves write the blob before its row). */
export const ORPHAN_MIN_AGE_MS = 24 * 3600_000
/** Orphans listed in one report (the totals count all of them). */
export const ORPHAN_REPORT_MAX = 2000
const CANDIDATE = /^(comments\/)?([a-f0-9]{40})(?:-\d{1,6}x\d{1,6})?\.[a-z0-9]{1,8}$/

export interface Orphan { key: string; group: 'comments' | 'private'; size: number; modifiedAt: string | null }
export interface OrphanReport {
  projectId: string
  scannedAt: string
  /** Private blobs of the project looked at, and their bytes. */
  blobs: number
  bytes: number
  orphans: Orphan[]
  /** All orphans (the list may be cut at ORPHAN_REPORT_MAX). */
  orphanCount: number
  orphanBytes: number
  /** Unreferenced blobs that are kept anyway: too recent, without a time, or not a file name Separe writes. */
  kept: { recent: number; unknownAge: number; unknownName: number; inTrash: number; elsewhere: number }
  minAgeHours: number
}
export interface OrphanState { status: 'never' | 'queued' | 'running' | 'done' | 'failed' | 'unsupported'; requestedAt: string | null; startedAt: string | null; finishedAt: string | null; error: string | null; report: OrphanReport | null }

const prefixOf = (projectId: string) => `private/${projectId}/`

/** Every blob key the project's file sources still use. */
async function references(app: App, projectId: string): Promise<{ keys: Set<string> }> {
  const keys = new Set<string>()
  for (const s of builtinFileSources()) {
    if (!s.references) continue
    for (const k of await s.references(app, projectId)) keys.add(k)
  }
  return { keys }
}

/** One blob's size and time, read again from the storage. */
async function blobInfo(app: App, key: string): Promise<{ key: string; size: number; modifiedAt?: string } | null> {
  return ((await app.privateBlobs.list?.(key)) ?? []).find((b) => b.key === key) ?? null
}

/** Scan one project now (the job calls it; tests too). Returns the report, or null when the storage cannot list. */
export async function scanOrphans(app: App, projectId: string, now = Date.now()): Promise<OrphanReport | null> {
  const storage = app.privateBlobs
  if (!storage.list) return null
  const prefix = prefixOf(projectId)
  // References first, then the listing: a file written in between is younger than the minimum age anyway.
  const refs = await references(app, projectId)
  const blobs = await storage.list(prefix)
  const report: OrphanReport = { projectId, scannedAt: new Date(now).toISOString(), blobs: blobs.length, bytes: 0, orphans: [], orphanCount: 0, orphanBytes: 0, kept: { recent: 0, unknownAge: 0, unknownName: 0, inTrash: 0, elsewhere: 0 }, minAgeHours: ORPHAN_MIN_AGE_MS / 3600_000 }
  const candidates: { blob: typeof blobs[number]; hash: string; group: Orphan['group'] }[] = []
  for (const b of blobs) {
    report.bytes += b.size
    if (refs.keys.has(b.key)) continue
    const rel = b.key.slice(prefix.length)
    const m = CANDIDATE.exec(rel)
    if (!m) { report.kept.unknownName++; continue }
    if (!b.modifiedAt) { report.kept.unknownAge++; continue }
    if (now - Date.parse(b.modifiedAt) < ORPHAN_MIN_AGE_MS) { report.kept.recent++; continue }
    candidates.push({ blob: b, hash: m[2], group: m[1] ? 'comments' : 'private' })
  }
  // One pass through the stored content for all of them. The cleanup asks again for each file before it deletes it.
  const held = await holdersOfHashes(app, projectId, candidates.map((c) => c.hash))
  for (const { blob: b, hash, group } of candidates) {
    const where = held.get(hash)
    if (where) { if (where === 'the Trash') report.kept.inTrash++; else report.kept.elsewhere++; continue }
    report.orphanCount++
    report.orphanBytes += b.size
    if (report.orphans.length < ORPHAN_REPORT_MAX) report.orphans.push({ key: b.key, group, size: b.size, modifiedAt: b.modifiedAt ?? null })
  }
  report.orphans.sort((a, b) => b.size - a.size || a.key.localeCompare(b.key))
  return report
}

// ---------------------------------------------------------------- stored state
interface Row { project_id: string; status: string; requested_at: string | null; started_at: string | null; finished_at: string | null; error: string | null; report: string | null }

function readState(app: App, projectId: string): OrphanState {
  const r = stmt(app.admin.db, 'SELECT * FROM file_orphan_reports WHERE project_id = ?').get(projectId) as Row | undefined
  if (!r) return { status: app.privateBlobs.list ? 'never' : 'unsupported', requestedAt: null, startedAt: null, finishedAt: null, error: null, report: null }
  let report: OrphanReport | null = null
  try { report = r.report ? JSON.parse(r.report) as OrphanReport : null } catch { report = null }
  return { status: r.status as OrphanState['status'], requestedAt: r.requested_at, startedAt: r.started_at, finishedAt: r.finished_at, error: r.error, report }
}

function upsert(app: App, projectId: string, set: Partial<Row>) {
  const cur = stmt(app.admin.db, 'SELECT * FROM file_orphan_reports WHERE project_id = ?').get(projectId) as Row | undefined
  const next: Row = { project_id: projectId, status: 'never', requested_at: null, started_at: null, finished_at: null, error: null, report: null, ...(cur ?? {}), ...set }
  if (cur) stmt(app.admin.db, 'UPDATE file_orphan_reports SET status = ?, requested_at = ?, started_at = ?, finished_at = ?, error = ?, report = ? WHERE project_id = ?').run(next.status, next.requested_at, next.started_at, next.finished_at, next.error, next.report, projectId)
  else stmt(app.admin.db, 'INSERT INTO file_orphan_reports (project_id, status, requested_at, started_at, finished_at, error, report) VALUES (?,?,?,?,?,?,?)').run(projectId, next.status, next.requested_at, next.started_at, next.finished_at, next.error, next.report)
}

/** Run the scan of one project and store the result (claims a queued row first, so two processes do not both run it). */
export async function runScan(app: App, projectId: string, now = Date.now()): Promise<OrphanState> {
  if (!app.admin.project(projectId)) return readState(app, projectId)
  if (!app.privateBlobs.list) { upsert(app, projectId, { status: 'unsupported', error: 'This media storage cannot list its files' }); return readState(app, projectId) }
  const started = nowIso()
  upsert(app, projectId, { status: 'running', started_at: started, error: null })
  try {
    const report = await scanOrphans(app, projectId, now)
    upsert(app, projectId, { status: 'done', finished_at: nowIso(), report: JSON.stringify(report), error: null })
  } catch (e) {
    upsert(app, projectId, { status: 'failed', finished_at: nowIso(), error: (e as Error).message.slice(0, 500) })
  }
  return readState(app, projectId)
}

// ---------------------------------------------------------------- API (files:manage, project admins)
function needManage(app: App, project: Project, access: Access) {
  if (!app.admin.datasets(project.id).some((d) => can(access, 'files:manage', d.name))) throw forbidden('files:manage')
  // The report covers every dataset of the project: a credential limited to some datasets does not get it.
  if (access.datasets && app.admin.datasets(project.id).some((d) => !access.datasets!.includes(d.name))) {
    throw new SepareError(403, 'forbidden', 'The orphans report covers every dataset of the project; this credential is limited to some of them', { details: { required: 'files:manage' }, hint: 'Ask a project admin, or use a credential with files:manage in every dataset' })
  }
}

export function orphanState(app: App, project: Project, access: Access): OrphanState {
  needManage(app, project, access)
  return readState(app, project.id)
}

/** Queue a scan (the hygiene job runs it within seconds). Answers the state; never scans in the request. */
export function requestScan(app: App, project: Project, access: Access): OrphanState {
  needManage(app, project, access)
  const cur = readState(app, project.id)
  if (cur.status === 'unsupported') throw new SepareError(409, 'orphans_unsupported', 'This media storage cannot list its files, so orphans cannot be found', { hint: 'Local disk and S3-compatible storage can; see docs/self-hosting/storage.md' })
  if (cur.status !== 'queued' && cur.status !== 'running') upsert(app, project.id, { status: 'queued', requested_at: nowIso() })
  kick(app)
  return readState(app, project.id)
}

/** Why a cleanup must wait now (null when it may run). */
function blocker(app: App, projectId: string): SepareError | null {
  const backups = serverBackups(app)
  let running = !!backups.progress
  try { running ||= !!backups.runs.liveRun() } catch { /* no table */ }
  if (running) return new SepareError(409, 'backup_running', 'A server backup is running; orphans are cleaned up after it', { hint: 'Try again when the backup has finished (Server admin › Backups)' })
  for (const ds of app.admin.datasets(projectId)) {
    if (activeFreeze(ds)) return new SepareError(409, 'dataset_frozen', `Dataset "${ds.name}" is frozen (an operation is writing it); orphans are cleaned up after it`, { hint: 'Try again when the restore, copy or promotion has finished' })
  }
  try { if (fileFollow(app).pending().some((r) => r.project_id === projectId)) return new SepareError(409, 'file_moves_waiting', 'Files of this project are moving between public and private storage; orphans are cleaned up after them', { hint: 'Try again in a few minutes (Server admin › Health lists waiting file moves)' }) } catch { /* no table */ }
  return null
}

/**
 * Delete the orphans of the last report (all, or `keys`), each re-checked just before (see the rules above). `dryRun`
 * answers what would be deleted. Recorded in the activity log. Admin only (files:manage in every dataset).
 */
export async function cleanupOrphans(app: App, project: Project, access: Access, o: { dryRun?: boolean; keys?: unknown } = {}) {
  needManage(app, project, access)
  const state = readState(app, project.id)
  if (state.status !== 'done' || !state.report) throw new SepareError(409, 'orphans_not_scanned', 'There is no finished orphans report for this project', { hint: 'Run a scan first (POST /v1/projects/<pid>/files/orphans/scan, MCP clean_up_orphaned_files { scan: true }) and wait until its status is done' })
  if (o.keys !== undefined && (!Array.isArray(o.keys) || o.keys.some((k) => typeof k !== 'string'))) throw new SepareError(400, 'bad_request', 'keys must be an array of orphan keys from the report')
  const wanted = o.keys ? new Set(o.keys as string[]) : null
  const list = state.report.orphans.filter((x) => !wanted || wanted.has(x.key))
  const dryRun = o.dryRun === true
  if (!dryRun) assertNotAiDestroy('delete orphaned files', { project: project.id })
  const block = blocker(app, project.id)
  if (block && !dryRun) throw block
  const run = async () => {
    const deleted: Orphan[] = []
    const kept: { key: string; reason: string }[] = []
    const refs = await references(app, project.id)
    const hashOf = (x: Orphan) => CANDIDATE.exec(x.key.slice(prefixOf(project.id).length))?.[2]
    // A dry run deletes nothing, so one pass for all files answers it.
    const held = dryRun ? await holdersOfHashes(app, project.id, list.flatMap((x) => hashOf(x) ?? [])) : null
    for (const x of list) {
      await nextTurn() // each check below reads the whole history
      // Review D2: read again for this one file, right before it goes: every holder of its hash in the database (a
      // document or an attachment row written a moment ago included) and its time in the storage (an upload of the same
      // bytes marks it as written now).
      const hash = hashOf(x)
      const b = await blobInfo(app, x.key)
      const where = !hash ? null : held ? held.get(hash) : heldAnywhere(app, project.id, hash)
      const reason = !b ? 'gone' : !hash ? 'unknown name' : refs.keys.has(x.key) ? 'used again' : where ? `named in ${where}`
        : !b.modifiedAt ? 'time unknown' : Date.now() - Date.parse(b.modifiedAt) < ORPHAN_MIN_AGE_MS ? 'written recently' : null
      if (reason) { kept.push({ key: x.key, reason }); continue }
      if (!dryRun) {
        try { await blobDelete(app.privateBlobs, x.key) } catch (e) { kept.push({ key: x.key, reason: `delete failed: ${(e as Error).message.slice(0, 120)}` }); continue }
      }
      deleted.push({ ...x, size: b!.size })
    }
    return { deleted, kept }
  }
  const r = dryRun ? await run() : await dataops(app).snapshots.lock(project.id, run)
  const bytes = r.deleted.reduce((n, x) => n + x.size, 0)
  if (!dryRun) {
    const gone = new Set(r.deleted.map((x) => x.key))
    const rest = state.report.orphans.filter((x) => !gone.has(x.key))
    upsert(app, project.id, { report: JSON.stringify({ ...state.report, orphans: rest, orphanCount: Math.max(0, state.report.orphanCount - gone.size), orphanBytes: Math.max(0, state.report.orphanBytes - bytes) }) })
    if (r.deleted.length) {
      app.activity.record({
        action: 'files.orphans_cleaned', category: 'media', projectId: project.id, actor: access, target: { type: 'project', id: project.id, label: project.name },
        summary: `Deleted ${r.deleted.length} orphaned ${r.deleted.length === 1 ? 'file' : 'files'} (${(bytes / 1048576).toFixed(1)} MB)`,
        details: { count: r.deleted.length, bytes, kept: r.kept.length, keys: r.deleted.slice(0, 100).map((x) => x.key) },
      })
    }
  }
  return { dryRun, deleted: r.deleted, bytes, kept: r.kept }
}

// ---------------------------------------------------------------- the job
let kicked: WeakSet<App> = new WeakSet()
/** Run queued scans soon (the job's next tick, or now when the job is not started: tests, the CLI). */
function kick(app: App) {
  if (kicked.has(app)) return
  kicked.add(app)
  const t = setTimeout(() => { kicked.delete(app); void app.jobs.runNow('file-hygiene-queue').catch(() => {}) }, 50)
  t.unref?.()
}

/** Run the scans that wait (oldest request first). */
export async function runQueuedScans(app: App): Promise<number> {
  const rows = stmt(app.admin.db, `SELECT project_id FROM file_orphan_reports WHERE status = 'queued' AND ${notInTrash()} ORDER BY requested_at`).all() as { project_id: string }[]
  let k = 0
  for (const r of rows) {
    // Claim: only the process that moves it from queued to running scans it.
    const claimed = Number(stmt(app.admin.db, "UPDATE file_orphan_reports SET status = 'running', started_at = ? WHERE project_id = ? AND status = 'queued'").run(nowIso(), r.project_id).changes)
    if (!claimed) continue
    await runScan(app, r.project_id)
    k++
  }
  return k
}

/** The daily pass: expire pending uploads of every source, then scan every project. */
export async function runHygiene(app: App, now = Date.now()): Promise<{ expired: number; scanned: number }> {
  let expired = 0
  for (const s of builtinFileSources()) {
    if (!s.expire) continue
    try { expired += await s.expire(app, now) } catch (e) { console.error(`[separe] file source ${s.id}: expiring pending uploads failed:`, (e as Error).message) }
  }
  let scanned = 0
  for (const p of app.admin.listProjects()) {
    const st = readState(app, p.id)
    if (st.status === 'running' && st.startedAt && now - Date.parse(st.startedAt) < 3600_000) continue
    await runScan(app, p.id, now)
    scanned++
  }
  return { expired, scanned }
}

/** Start the jobs: queued scans every 15 seconds, the daily pass (first run ten minutes after the start). */
export function startFileHygiene(app: App): () => void {
  const stopQueue = app.jobs.every('file-hygiene-queue', { intervalMs: 15_000, firstMs: 20_000, run: () => runQueuedScans(app) })
  const stopDaily = app.jobs.every('file-hygiene', { intervalMs: 24 * 3600_000, firstMs: 10 * 60_000, run: () => runHygiene(app) })
  return () => { stopQueue(); stopDaily() }
}

