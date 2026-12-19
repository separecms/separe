// WS-R (TES-014): revision retention and history grouping.
//  - Retention: a revision is deleted only when it is older than `days` AND not among the newest `keepLast` revisions
//    of its document (draft and published together). The revisions the documents currently point at (draft and
//    published `_rev`) and revisions pinned by releases or scheduled publishes are never deleted. Snapshots and
//    backups store whole documents, not revision references, so they pin nothing. Idempotent: a second run with the
//    same settings and clock finds nothing to delete.
//  - Grouping: consecutive edits by the same author within a window form one group (Studio history, ?group=1).
import type { App } from '../server/context.ts'
import { activeFreeze } from './freeze.ts' // TES-536
import { assertContentWritable } from './gate.ts' // TES-878: the one write gate
import type { Access } from '../auth/permissions.ts'
import type { Dataset, Project, ProjectSettings, RevisionMeta } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { RetentionRunStore, type RetentionRun } from '../store/sqlite/retention-store.ts'
import { expireTrash } from './trash.ts' // 0.40 (TES-387)
import { dropUnusedPrivateFiles, notesHistoryFiles } from '../notes/files.ts' // TES-586 (security review)
import { comments } from '../comments/service.ts' // TES-521: trashed comments follow the Trash
import { discussions } from '../discussions/service.ts' // TES-585: trashed discussions follow it too
import { baseOf } from '../lib/names.ts'

// ------------------------------------------------------------------------------------------------ settings

/** `settings.history` (all optional; see HISTORY_DEFAULTS). */
interface HistorySettings {
  /** Run the retention job for this project (default true). */
  retention?: boolean
  /** Keep every revision newer than this many days (default 90). */
  days?: number
  /** Keep at least the newest N revisions per document, however old (default 50). */
  keepLast?: number
  /** History grouping: consecutive edits by one author less than this many minutes apart form one group (default 10; 0 = off). */
  groupWindowMinutes?: number
}

const HISTORY_DEFAULTS: Required<HistorySettings> = { retention: true, days: 90, keepLast: 50, groupWindowMinutes: 10 }
const LIMITS = { days: [1, 36500], keepLast: [1, 100000], groupWindowMinutes: [0, 1440] } as const
const KEYS = ['retention', 'days', 'keepLast', 'groupWindowMinutes']

const invalid = (message: string) => new SepareError(400, 'invalid_history_settings', message, {
  hint: 'settings.history: { "retention": true, "days": 90, "keepLast": 50, "groupWindowMinutes": 10 }',
})

/** Validates `settings.history` (PATCH /v1/projects/:pid, archive import, snapshot restore). */
export function normalizeHistorySettings(v: unknown): HistorySettings | null {
  if (v === null || v === undefined) return null
  if (!isObj(v)) throw invalid('settings.history must be an object')
  const unknown = Object.keys(v).filter((k) => !KEYS.includes(k))
  if (unknown.length) throw invalid(`Unknown settings.history field: ${unknown.join(', ')} (allowed: ${KEYS.join(', ')})`)
  const out: HistorySettings = {}
  if (v.retention !== undefined) {
    if (typeof v.retention !== 'boolean') throw invalid('settings.history.retention must be true or false')
    out.retention = v.retention
  }
  for (const k of ['days', 'keepLast', 'groupWindowMinutes'] as const) {
    if (v[k] === undefined) continue
    const n = v[k], [lo, hi] = LIMITS[k]
    if (typeof n !== 'number' || !Number.isInteger(n) || n < lo || n > hi) throw invalid(`settings.history.${k} must be a whole number between ${lo} and ${hi}`)
    out[k] = n
  }
  return out
}

/** The effective history settings of a project (defaults filled in). */
export function historySettings(settings: Pick<ProjectSettings, 'history'> | undefined): Required<HistorySettings> {
  return { ...HISTORY_DEFAULTS, ...(isObj(settings?.history) ? settings!.history : {}) }
}

// ------------------------------------------------------------------------------------------------ pins (releases)

/**
 * Revisions that must survive retention although they are old (TES-010 releases and scheduled publishes). The
 * releases workstream registers a source with `registerRevisionPins`; both methods are optional.
 */
interface RevisionPinSource {
  isRevisionPinned?(ds: Dataset, documentId: string, rev: string): boolean
  pinnedRevisions?(ds: Dataset): Iterable<{ documentId: string; rev: string }>
}
const pinSources = new WeakMap<App, RevisionPinSource[]>()
export function registerRevisionPins(app: App, source: RevisionPinSource): () => void {
  const list = pinSources.get(app) ?? []
  list.push(source)
  pinSources.set(app, list)
  return () => { const l = pinSources.get(app); if (l) l.splice(l.indexOf(source), 1) }
}

// ------------------------------------------------------------------------------------------------ retention run

interface RetentionDatasetReport {
  dataset: string
  /** Revisions deleted (dry run: that would be deleted). */
  deleted: number
  /** Past both limits but kept: the current draft/published revision, or pinned by a release. */
  protected: { current: number; pinned: number }
  /** Per document, newest first by count; at most 100 entries (see `truncated`). */
  documents: { id: string; revisions: number; oldest: string; newest: string }[]
  truncated: boolean
  /** 0.40 (TES-387): Trash items deleted before the cutoff that left the Trash for good (dry run: would). */
  trashExpired: number
  /** TES-521: trashed comments deleted for good (they follow the Trash). */
  commentsExpired?: number
}
export interface RetentionReport {
  projectId: string
  dryRun: boolean
  settings: { retention: boolean; days: number; keepLast: number }
  /** Revisions older than this are eligible (ISO time). */
  cutoff: string
  ranAt: string
  trigger: 'api' | 'mcp' | 'cli' | 'schedule'
  deleted: number
  /** 0.40 (TES-387): Trash items emptied across the datasets. */
  trashExpired: number
  /** TES-521: trashed comments deleted for good (they follow the Trash). */
  commentsExpired?: number
  /** TES-585: trashed discussions and posts deleted for good (a run over every dataset). */
  discussionsExpired?: number
  datasets: RetentionDatasetReport[]
}

const key = (documentId: string, rev: string) => `${baseOf(documentId)}\u0000${rev}`

interface RetentionOptions {
  dryRun?: boolean
  /** Dataset names (default: every dataset of the project). */
  datasets?: string[]
  /** Override the project settings for this run (`days`, `keepLast`), e.g. a stricter one-off clean-up. */
  days?: number
  keepLast?: number
  trigger?: RetentionReport['trigger']
  /** Who started it (audit log); undefined = the scheduled job. */
  access?: Access
  now?: number
}

/**
 * Plan and (unless dryRun) delete the revisions past retention for one project. TES-469: asynchronous, one page of
 * documents at a time with the event loop free in between (requests keep being served during a large clean-up).
 */
export async function runRevisionRetention(app: App, projectId: string, opts: RetentionOptions = {}): Promise<RetentionReport> {
  const project = app.project(projectId)
  const hs = historySettings(project.settings)
  const days = opts.days ?? hs.days
  const keepLast = opts.keepLast ?? hs.keepLast
  for (const [k, v] of [['days', days], ['keepLast', keepLast]] as const) {
    const [lo, hi] = LIMITS[k]
    if (!Number.isInteger(v) || v < lo || v > hi) throw invalid(`${k} must be a whole number between ${lo} and ${hi}`)
  }
  const now = opts.now ?? Date.now()
  const report: RetentionReport = {
    projectId, dryRun: !!opts.dryRun,
    settings: { retention: hs.retention, days, keepLast }, cutoff: new Date(now - days * 864e5).toISOString(), ranAt: nowIso(),
    trigger: opts.trigger ?? 'api', deleted: 0, trashExpired: 0, commentsExpired: 0, datasets: [],
  }
  const all = app.admin.datasets(projectId)
  if (opts.datasets?.length) {
    const unknown = opts.datasets.filter((n) => !all.some((d) => d.name === n))
    if (unknown.length) throw new SepareError(404, 'not_found', `Unknown dataset(s): ${unknown.join(', ')}`, { hint: `Datasets: ${all.map((d) => d.name).join(', ')}` })
    for (const n of opts.datasets) assertContentWritable(app.admin, projectId, n, { datasetOnly: true }) // TES-536: a frozen dataset named is refused (history retention runs in read-only projects)
  }
  // TES-536: a run over every dataset skips the frozen ones (the next run prunes them).
  for (const ds of all.filter((d) => (!opts.datasets?.length || opts.datasets.includes(d.name)) && !activeFreeze(app.admin.dataset(projectId, d.name)))) {
    // TES-586 (security review of notes as pages): the private files the notes' earlier versions use, before old
    // versions go. One that only those versions held is deleted after the run (never a file nothing uses).
    const noteFiles = opts.dryRun ? null : notesHistoryFiles(app, ds)
    const r = await retainDataset(app, ds, { before: report.cutoff, keepLast, dryRun: !!opts.dryRun })
    r.trashExpired = expireTrash(app, projectId, ds, report.cutoff, !!opts.dryRun) // 0.40 (TES-387): kept as long as revisions
    if (noteFiles?.size) { app.content.forgetNoteFiles(ds); dropUnusedPrivateFiles(app, project, ds, noteFiles) }
    r.commentsExpired = comments(app).expireTrashed(ds, report.cutoff, !!opts.dryRun) // TES-521: also while the module is off
    if (!opts.dryRun) comments(app).forgetMissing(ds) // TES-521: comments of documents gone for good
    report.datasets.push(r)
  }
  report.deleted = report.datasets.reduce((n, d) => n + d.deleted, 0)
  report.trashExpired = report.datasets.reduce((n, d) => n + d.trashExpired, 0)
  report.commentsExpired = report.datasets.reduce((n, d) => n + (d.commentsExpired ?? 0), 0)
  // TES-585: discussions are project-wide: their Trash empties with a run over the whole project.
  if (!opts.datasets?.length) report.discussionsExpired = discussions(app).retain(projectId, report.cutoff, !!opts.dryRun)
  if (!opts.dryRun) {
    retentionRuns(app).save(projectId, { ranAt: report.ranAt, trigger: report.trigger, deleted: report.deleted, report })
    if (report.deleted || report.trashExpired || report.commentsExpired || report.discussionsExpired) {
      app.activity.record({ action: 'history.pruned', projectId, target: { type: 'project', id: projectId },
        details: { deleted: report.deleted, trashExpired: report.trashExpired, commentsExpired: report.commentsExpired, ...(report.discussionsExpired ? { discussionsExpired: report.discussionsExpired } : {}), days, keepLast, trigger: report.trigger, datasets: report.datasets.map((d) => ({ dataset: d.dataset, deleted: d.deleted, trashExpired: d.trashExpired })) }, actor: opts.access })
    }
  }
  return report
}

/** Gives the event loop a turn between pages of a long job. */
const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve))

async function retainDataset(app: App, ds: Dataset, o: { before: string; keepLast: number; dryRun: boolean }): Promise<RetentionDatasetReport> {
  const out: RetentionDatasetReport = { dataset: ds.name, deleted: 0, protected: { current: 0, pinned: 0 }, documents: [], truncated: false, trashExpired: 0 }
  const sources = pinSources.get(app) ?? []
  const pinned = new Set<string>()
  for (const s of sources) for (const p of s.pinnedRevisions?.(ds) ?? []) pinned.add(key(p.documentId, p.rev))
  const isPinned = (id: string, rev: string) => pinned.has(key(id, rev)) || sources.some((s) => s.isRevisionPinned?.(ds, id, rev) === true)
  const perDoc = new Map<string, { revisions: number; oldest: string; newest: string }>()
  let after: string | undefined
  for (;;) {
    const page = app.store.retentionCandidates(ds, { before: o.before, keepLast: o.keepLast, after })
    // Current revisions: what the draft and the published document point at now (restoring them must always work).
    // Read per page: a save between two pages moves them.
    const docs = app.store.load(ds)
    const isCurrent = (id: string, rev: string) => { const b = baseOf(id); return String(docs.get(b)?._rev) === rev || String(docs.get(`drafts.${b}`)?._rev) === rev }
    const doomed: { documentId: string; rev: string }[] = []
    for (const c of page.candidates) {
      if (isCurrent(c.documentId, c.rev)) { out.protected.current++; continue }
      if (isPinned(c.documentId, c.rev)) { out.protected.pinned++; continue }
      doomed.push({ documentId: c.documentId, rev: c.rev })
      const b = baseOf(c.documentId)
      const e = perDoc.get(b)
      if (!e) perDoc.set(b, { revisions: 1, oldest: c.createdAt, newest: c.createdAt })
      else { e.revisions++; if (c.createdAt < e.oldest) e.oldest = c.createdAt; if (c.createdAt > e.newest) e.newest = c.createdAt }
    }
    out.deleted += o.dryRun ? doomed.length : app.store.deleteRevisions(ds, doomed)
    if (!page.next) break
    after = page.next
    await yieldToEventLoop()
  }
  const docs = [...perDoc].map(([id, e]) => ({ id, ...e })).sort((a, b) => b.revisions - a.revisions || a.id.localeCompare(b.id))
  out.documents = docs.slice(0, 100)
  out.truncated = docs.length > 100
  return out
}

/** Every project with retention enabled (the scheduled job). Errors in one project never stop the others. */
export async function runScheduledRetention(app: App, now = Date.now()): Promise<{ projectId: string; deleted: number; error?: string }[]> {
  const out: { projectId: string; deleted: number; error?: string }[] = []
  for (const p of app.admin.listProjects()) {
    // TES-521: comments in every project: the comment Trash past the history days, and comments of
    // documents gone for good, also where retention keeps everything.
    const hs = historySettings(p.settings)
    if (!hs.retention || p.archivedAt) {
      try { comments(app).retain(p.id, hs.retention ? new Date(now - hs.days * 864e5).toISOString() : null, false) } catch (e) { console.error('[separe] comment retention failed', e) }
      try { discussions(app).retain(p.id, hs.retention ? new Date(now - hs.days * 864e5).toISOString() : null, false) } catch (e) { console.error('[separe] discussion retention failed', e) } // TES-585
    }
    if (!hs.retention) continue
    if (p.archivedAt) continue // WS-Y (Y-12): archived projects are read-only, their history included
    try { out.push({ projectId: p.id, deleted: (await runRevisionRetention(app, p.id, { trigger: 'schedule', now })).deleted }) } catch (e) {
      out.push({ projectId: p.id, deleted: 0, error: (e as Error).message })
    }
  }
  return out
}

/** Daily job (first run ten minutes after boot, so it never competes with startup). */
/** The daily revision retention job (settings.history), on the job registry (src/lib/jobs.ts); first run 10 minutes after the start. */
export function startRevisionRetentionJob(app: App, intervalMs = 24 * 3600e3, firstMs = 10 * 60e3): () => void {
  return app.jobs.every('revision-retention', {
    intervalMs, firstMs,
    run: async () => {
      const r = await runScheduledRetention(app)
      const deleted = r.reduce((n, x) => n + x.deleted, 0)
      if (deleted) console.log(`[separe] revision retention: deleted ${deleted} revision(s) in ${r.filter((x) => x.deleted).length} project(s)`)
      for (const x of r) if (x.error) console.error(`[separe] revision retention failed for ${x.projectId}: ${x.error}`)
    },
  })
}

const runStores = new WeakMap<App, RetentionRunStore>()
function retentionRuns(app: App): RetentionRunStore {
  let s = runStores.get(app)
  if (!s) runStores.set(app, (s = new RetentionRunStore(app.admin.db)))
  return s
}

/** GET /v1/projects/:pid/retention (history): the effective settings, the defaults and the last run. */
export function retentionStatus(app: App, project: Project): { settings: Required<HistorySettings>; defaults: Required<HistorySettings>; lastRun: RetentionRun | null } {
  return { settings: historySettings(project.settings), defaults: HISTORY_DEFAULTS, lastRun: retentionRuns(app).last(project.id) }
}

// ------------------------------------------------------------------------------------------------ grouping

export interface RevisionGroup {
  /** The newest revision of the group (what the Studio shows and restores by default). */
  rev: string
  kind: string
  author: string
  agent: RevisionMeta['agent'] | null
  count: number
  /** Oldest and newest createdAt in the group. */
  from: string
  to: string
  revisions: RevisionMeta[]
}

/**
 * Group a newest-first revision list: consecutive `edit` revisions by the same author (and the same agent tag)
 * whose neighbours are less than `windowMs` apart form one group. Any other kind is a group of one.
 */
export function groupRevisions(revs: RevisionMeta[], windowMs: number): RevisionGroup[] {
  const out: RevisionGroup[] = []
  const agentKey = (r: RevisionMeta) => JSON.stringify(r.agent ?? null)
  for (const r of revs) {
    const g = out[out.length - 1]
    const prev = g?.revisions[g.revisions.length - 1]
    if (g && windowMs > 0 && r.kind === 'edit' && g.kind === 'edit' && !r.deleted && !prev.deleted && r.author === g.author && agentKey(r) === agentKey(prev)
      && Date.parse(prev.createdAt) - Date.parse(r.createdAt) < windowMs) {
      g.revisions.push(r)
      g.count++
      g.from = r.createdAt
      continue
    }
    out.push({ rev: r.rev, kind: r.kind, author: r.author, agent: r.agent ?? null, count: 1, from: r.createdAt, to: r.createdAt, revisions: [r] })
  }
  return out
}
