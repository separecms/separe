// DataOps facade: one instance per App (created lazily), used by REST routes, MCP tools, the CLI and the scheduler.
import { randomUUID } from 'node:crypto'
import type { App } from '../server/context.ts'
import type { Doc } from '../query/index.ts'
import { SepareError, notFound } from '../lib/errors.ts'
import { DataOpsStore, type ScheduleRow } from './store.ts'
import { SnapshotService, type RestoreOptions, type SnapshotBy } from './snapshots.ts'
import { kindsFor, publicTarget, OPERATOR, type TargetRecord, type TargetActor, type SaveContext } from './targets/index.ts'
import { changedTarget, newTarget, testOf, type TargetInput } from './targets/manage.ts'
import { allowPrivateNetwork } from '../lib/outbound.ts'
import { SepareTarget } from './targets/separe.ts'
import { parseSchedule, checkRetention, type Retention } from './retention.ts'
import { readArchive, exportSourceFromApp, streamExport, type ExportOptions } from './archive.ts'
import { importArchive, type ImportArchiveOptions } from './import.ts' // TES-622
import type { Ctx } from '../content/service.ts'
import { datasetFolders, mergeDatasetFolders, replaceDatasetFolders, keepTargetFolder } from '../media/folders.ts' // TES-546
import { projectPolicy } from '../backups/policy.ts' // TES-430
import { organizationBackups } from '../backups/organization.ts' // TES-925
import { captureProject, contentKey, diffDocs, promotionReview, type PromotionReview, replaceDataset, ensureDataset, revalidate, isDraft, isAssetDoc, systemCtx } from './core.ts'
import { imageWarm } from '../media/warm.ts' // TES-818: image sizes after imports, restores and promotions
import { assertDatasetWritable, freezeBy, withFreeze } from '../content/freeze.ts' // TES-536
import { assertTypesUnlocked } from '../content/type-lock.ts' // TES-684
import { assertNotEmbargoed } from '../content/embargo.ts' // TES-559
import type { DatasetFreeze } from '../store/types.ts'
import { acquireLease, holderId, releaseLease, renewLease } from '../store/leases.ts' // TES-665
import { announceChange } from '../i18n/notify.ts' // TES-744: redirects travel with a promotion
import type { PromoteRedirectsReport } from '../i18n/redirects.ts'

/** TES-665: the lease (scheduler_leases) one process holds while it runs the due snapshot schedules. */
export const SCHEDULE_LEASE = 'snapshot-schedules'
/** A crashed holder on another host is replaced after this long; a live one renews it every quarter of it. */
const SCHEDULE_LEASE_MS = 10 * 60_000

const instances = new WeakMap<App, DataOps>()

/** The data-ops service of an App instance. */
export function dataops(app: App): DataOps {
  let d = instances.get(app)
  if (!d) instances.set(app, (d = new DataOps(app)))
  return d
}

export class DataOps {
  app: App
  store: DataOpsStore
  snapshots: SnapshotService
  /** TES-665: the lease holder id (src/store/leases.ts): host, pid and process start, so a holder that died is noticed. */
  holder = holderId(`snap-${randomUUID().slice(0, 8)}`)
  #ticking = false

  constructor(app: App) {
    this.app = app
    this.store = new DataOpsStore(app.admin.db)
    this.snapshots = new SnapshotService(app, this.store)
  }

  // ------------------------------------------------------------------ targets
  /** The kinds project targets can use. TES-213: `operatorOnly` kinds (server directories, its rclone remotes) need an instance admin. */
  kinds() { return kindsFor('project') }

  /**
   * The server disk, the project's own targets, and the targets of its organization that it uses or has snapshots on.
   * TES-925: of those a project sees the name and the kind, never the configuration or what a test said.
   */
  listTargets(projectId: string) {
    return [this.snapshots.targetRecord(projectId, 'local'), ...this.snapshots.targets(projectId)]
      .map((t) => (t.organization ? { ...publicTarget({ ...t, config: {}, secrets: {}, lastTest: null }), organization: true } : publicTarget(t)))
  }

  #ctx(projectId: string, actor: TargetActor): SaveContext {
    return { scope: 'project', projectId, actor, forbiddenRoots: this.snapshots.forbiddenRoots(), allowPrivate: allowPrivateNetwork(this.app.config.publicUrl) }
  }
  #build(projectId: string) { return { localRoot: this.snapshots.localRoot(projectId), forbiddenRoots: this.snapshots.forbiddenRoots() } }

  /** TES-925: while the organization's policy covers the project, its own targets wait. Another server ("separe") is no backup target of the policy: copies to it go on. */
  #assertOwn(projectId: string, kind: string, what: string) { if (kind !== 'separe') organizationBackups(this.app).assertOwn(projectId, what) }

  createTarget(projectId: string, input: TargetInput, actor: TargetActor = OPERATOR) {
    this.#assertOwn(projectId, String(input.kind ?? ''), 'Targets cannot be added')
    const t = newTarget(input, this.#ctx(projectId, actor), this.#build(projectId), (name) => !!this.store.target(projectId, name))
    return publicTarget(this.store.createTarget({ projectId, ...t }))
  }

  updateTarget(projectId: string, id: string, input: TargetInput, actor: TargetActor = OPERATOR) {
    const prev = this.#target(projectId, id)
    this.#assertOwn(projectId, prev.kind, `Target "${prev.name}" cannot be changed`)
    this.store.updateTarget(projectId, prev.id, changedTarget(prev, input, this.#ctx(projectId, actor), this.#build(projectId), (name) => !!this.store.target(projectId, name)))
    return publicTarget(this.store.target(projectId, prev.id)!)
  }

  deleteTarget(projectId: string, id: string) {
    const t = this.#target(projectId, id)
    this.#assertOwn(projectId, t.kind, `Target "${t.name}" cannot be removed`)
    this.store.deleteTarget(projectId, t.id)
  }

  async testTarget(projectId: string, id: string) {
    if (id !== 'local') this.#target(projectId, id) // its own targets only: the organization tests the ones it shares
    const res = await testOf(() => this.snapshots.open(projectId, id).target)
    if (id !== 'local') { const t = this.store.target(projectId, id); if (t) this.store.setTargetTest(projectId, t.id, { ok: res.ok, message: res.message }) }
    return res
  }

  /** TES-925: a connection test of an organization's target, at its root. */
  testOrganizationTarget(organizationId: string, id: string) {
    return organizationBackups(this.app).testTarget(organizationId, id, (rec) => testOf(() => this.snapshots.build(rec)))
  }

  /**
   * Removes the files no snapshot uses, and with `retention` the scheduled snapshots beyond it. TES-925: what the
   * organization keeps is for its administrators (`organizationAdmin`).
   */
  async prune(projectId: string, target: string, opts: { retention?: Retention; organizationAdmin?: boolean } = {}) {
    const rec = this.snapshots.targetRecord(projectId, target)
    if (rec.organization) organizationBackups(this.app).assertRemovable(projectId, rec, undefined, !!opts.organizationAdmin)
    else if (opts.retention && rec.id === 'local' && !opts.organizationAdmin && organizationBackups(this.app).policyFor(projectId)?.targets.includes('local')) organizationBackups(this.app).assertOwn(projectId, 'Snapshots cannot be pruned with a retention')
    const retention = opts.retention ? await this.snapshots.enforceRetention(projectId, rec.id, checkRetention(opts.retention)) : undefined
    return { retention, ...(await this.snapshots.prune(projectId, rec.id)) }
  }

  #target(projectId: string, id: string): TargetRecord {
    if (id === 'local') throw new SepareError(400, 'bad_request', 'The built-in local target cannot be changed')
    const t = this.store.target(projectId, id)
    if (!t) {
      const shared = organizationBackups(this.app).targetOf(projectId, id)
      if (shared) throw new SepareError(403, 'organization_backup_policy', `"${shared.name}" is a target of the organization`, { details: { projectId, organizationId: shared.projectId }, hint: 'An administrator of the organization tests and changes it in Organization › Settings › Backups' })
      throw notFound(`Backup target ${id}`)
    }
    return t
  }

  // ------------------------------------------------------------------ export / import
  export(projectId: string, opts: ExportOptions = {}) { return streamExport(exportSourceFromApp(this.app, projectId, opts), { assets: opts.assets }) }

  /**
   * TES-622: the one archive import (src/dataops/import.ts) into ctx.ds, under the project's snapshot lock. Before it
   * overwrites documents, a safety snapshot of the dataset is taken.
   */
  async import(ctx: Ctx, body: AsyncIterable<Uint8Array>, opts: Omit<ImportArchiveOptions, 'beforeOverwrite'> = {}) {
    const archive = await readArchive(body)
    const projectId = ctx.project.id
    try {
      const r = await this.snapshots.lock(projectId, () => importArchive(this.app, ctx, archive, {
        ...opts,
        beforeOverwrite: async () => (await this.snapshots.create(projectId, { datasets: [ctx.ds.name], kind: 'safety', label: 'before import (overwrite)', by: freezeBy(ctx.access) })).id,
      }))
      if (!opts.dryRun) imageWarm(this.app).afterBulk(ctx) // TES-818: the image sizes of what came in
      return r
    } finally { archive.cleanup() }
  }

  // ------------------------------------------------------------------ promote (dataset → dataset)
  /**
   * Copies content from one dataset into another. mode "published" (default) copies published documents and assets
   * and leaves the target's drafts alone; "all" mirrors the source exactly. deleteMissing removes published target
   * documents that do not exist in the source.
   */
  async promote(projectId: string, from: string, to: string, opts: { mode?: 'published' | 'all'; deleteMissing?: boolean; ids?: string[]; dryRun?: boolean; author: string; notify?: boolean; createTarget?: boolean; /** TES-536: who the freeze names */ by?: DatasetFreeze['by']; /** TES-584 */ review?: PromotionReview; /** TES-744: carry the managed redirects (default: yes, unless `ids` picks documents) */ redirects?: boolean }) {
    if (from === to) throw new SepareError(400, 'bad_request', 'Source and target dataset are the same', { hint: 'Promote into another dataset of the project (list them with GET /v1/projects/<project>/datasets)' })
    const project = this.app.project(projectId)
    const src = this.app.dataset(project, from)
    let dst = this.app.admin.dataset(projectId, to)
    if (!dst && !opts.createTarget && !opts.dryRun) throw new SepareError(404, 'not_found', `Dataset "${to}" not found`, { hint: 'Pass createTarget: true to create it' })
    const mode = opts.mode ?? 'published'
    const idSet = opts.ids?.length ? new Set(opts.ids.flatMap((x) => { const b = x.replace(/^drafts\./, ''); return [b, `drafts.${b}`] })) : null
    const pick = (d: Doc) => (!idSet || idSet.has(d._id) || isAssetDoc(d)) && (mode === 'all' || !isDraft(d._id))
    const mirror = mode === 'all' && !idSet
    // TES-744: the managed redirects go along (a migration imports them into the staging dataset); a promotion of
    // chosen documents leaves them, and says how many stay behind.
    const carryRedirects = opts.redirects ?? !idSet
    const redirectsOf = (dryRun: boolean): PromoteRedirectsReport => {
      if (!carryRedirects) {
        const left = this.app.redirects.list(projectId, src.id).filter((r) => !r.auto).length
        return { carried: false, reason: idSet ? 'ids' : 'off', left, hint: left ? `${left} redirect(s) of ${from} stay there: promote again with redirects: true, or import them into ${to} (POST /v1/projects/${projectId}/redirects/${to}/import)` : `${from} has no managed redirects` }
      }
      if (!dst) { // a dry run into a dataset that does not exist yet: every redirect would be new
        const n = this.app.redirects.list(projectId, src.id).filter((r) => !r.auto).length
        return { carried: true, created: n, updated: 0, unchanged: 0, kept: 0, conflicts: [], warnings: [] }
      }
      return this.app.redirects.promote(project, src, dst, { dryRun })
    }
    // TES-744: drafts a "published" promotion leaves in the source (they are not an error, but the caller should know).
    const draftsLeft = () => mode === 'all' ? 0 : [...this.app.store.load(src).values()].filter((d) => isDraft(d._id) && !isAssetDoc(d) && (!idSet || idSet.has(d._id))).length
    // The target's next content, from both datasets as they are now (computed again once the target is frozen).
    const plan = () => {
      const source = [...this.app.store.load(src).values()]
      const current = dst ? [...this.app.store.load(dst).values()] : []
      const incoming = new Map(source.filter(pick).map((d) => [d._id, structuredClone(d)]))
      let next: Doc[]
      if (mirror) next = [...incoming.values()]
      else {
        // TES-546: a file the target sorted into one of its folders stays there.
        const known = new Set([...(dst ? datasetFolders(this.app, dst.id) : []), ...datasetFolders(this.app, src.id)].map((f) => f.id))
        const before = new Map(current.map((d) => [d._id, d]))
        for (const [id, d] of incoming) if (isAssetDoc(d)) incoming.set(id, keepTargetFolder(d, before.get(id), known))
        const keep = current.filter((d) => {
          if (incoming.has(d._id)) return false
          if (isDraft(d._id) || isAssetDoc(d)) return true
          if (idSet) return true
          return !opts.deleteMissing
        })
        next = [...keep, ...incoming.values()]
      }
      return { next, diff: diffDocs(current, next) }
    }
    // TES-556 (security review B2): the documents that move keep their restriction in the target.
    const movingIds = () => [...this.app.store.load(src).values()].filter(pick).map((d) => d._id)
    // TES-536: a frozen target refuses the promotion (dry runs say so too).
    if (dst) assertDatasetWritable(this.app.admin, projectId, to)
    if (opts.dryRun) {
      const { diff, next } = plan()
      // TES-684: a dry run reports a locked type the promotion would change (the replace refuses it for real).
      const current = dst ? this.app.store.load(dst) : new Map<string, Doc>()
      const after = new Map(next.map((d) => [d._id, d]))
      assertTypesUnlocked(this.app, projectId, [...[...after.values()].filter((d) => { const c = current.get(d._id); return !c || contentKey(c) !== contentKey(d) }).map((d) => d._type),
        ...[...current.values()].filter((d) => !after.has(d._id)).map((d) => d._type)])
      // TES-559: and a published version it would bring in while it is embargoed.
      const schema = this.app.schemas.get(projectId)
      assertNotEmbargoed((t) => schema.get(t), [...after.values()].filter((d) => { const c = current.get(d._id); return !c || contentKey(c) !== contentKey(d) }), (id) => current.get(id))
      promotionReview(this.app, project, dst ?? { ...src, name: to }, [...after.values()].filter((d) => { const c = current.get(d._id); return !c || contentKey(c) !== contentKey(d) }), current, opts.review ?? {}, opts.author, true,
        [...current.keys()].filter((id) => !after.has(id)).map((id) => ({ id, draftStays: after.has(`drafts.${id}`) }))) // TES-584, TES-973
      return { from, to, mode, dryRun: true, diff, draftsLeft: draftsLeft(), redirects: redirectsOf(true), restricted: this.app.sharing.carry(src, null, movingIds(), { dryRun: true }) }
    }
    return this.snapshots.lock(projectId, () => withFreeze(this.app.admin, projectId, [to], { reason: 'promote', label: `promote ${from} → ${to}`, by: opts.by }, async () => {
      // TES-536: the target is frozen from the safety snapshot to the replace, so no write in between is lost.
      const safety = dst ? (await this.snapshots.create(projectId, { datasets: [to], kind: 'safety', label: `before promote ${from} → ${to}`, by: opts.by })).id : undefined
      const { next, diff } = plan()
      // TES-744: a redirect loop the merge would make fails the promotion before any document is written.
      if (dst && carryRedirects) this.app.redirects.promote(project, src, dst, { dryRun: true })
      dst ??= ensureDataset(this.app, projectId, to, src.visibility)
      // TES-546: the folders travel with the files: a mirror copies the tree, a merge adds the folders the target lacks.
      const folders = datasetFolders(this.app, src.id)
      if (mirror) replaceDatasetFolders(this.app, dst.id, folders, opts.author)
      else mergeDatasetFolders(this.app, dst.id, folders, opts.author)
      const restricted = this.app.sharing.carry(src, dst, movingIds()) // before the documents: never a moment they are open
      const r = replaceDataset(this.app, project, dst, next, { author: opts.author, kind: 'promote', notify: opts.notify ?? true, review: opts.review, label: `promote ${from} → ${to}` })
      const redirects = redirectsOf(false)
      if (redirects.carried && (redirects.created || redirects.updated)) announceChange(this.app, project, 'redirects', [dst])
      revalidate(this.app, projectId)
      imageWarm(this.app).afterBulk(systemCtx(this.app, project, dst)) // TES-818: the image sizes of what came in
      return { from, to, mode, dryRun: false, safetySnapshot: safety, diff, result: r, draftsLeft: draftsLeft(), redirects, restricted }
    }))
  }

  // ------------------------------------------------------------------ copy to another server (C4, TES-517: it was "deploy")
  /**
   * Snapshot (or an existing snapshot) → upload to a "separe" target (incremental assets) → remote restore.
   * dryRun uploads the snapshot and returns the remote diff without restoring.
   */
  async copyToServer(projectId: string, targetName: string, opts: { datasets?: string[]; snapshotId?: string; from?: string; schema?: boolean; settings?: boolean; dryRun?: boolean; label?: string; mapDatasets?: Record<string, string>; by?: SnapshotBy }) {
    const { rec, target } = this.snapshots.open(projectId, targetName)
    const remote = (target as { inner?: unknown }).inner ?? target
    if (!(remote instanceof SepareTarget)) throw new SepareError(400, 'bad_request', `Target "${rec.name}" is a ${rec.kind} target; copying to another server needs a "separe" target`)
    if (rec.encrypt) throw new SepareError(400, 'bad_request', 'Deploy targets must not use snapshot encryption: the remote server has to read the snapshot (the connection is protected by TLS)')
    let snapshotId = opts.snapshotId
    if (snapshotId) {
      if (!this.store.snapshot(projectId, snapshotId, rec.id)) await this.snapshots.copy(projectId, snapshotId, opts.from ?? 'local', rec.id)
    } else {
      const s = await this.snapshots.create(projectId, { target: rec.id, datasets: opts.datasets, kind: 'deploy', label: opts.label ?? `deploy to ${rec.name}`, by: opts.by })
      snapshotId = s.id
    }
    // Settings (locales, sites, fallbacks) default to on: content validity depends on them. Remote secrets are kept.
    const body = { target: 'local', datasets: opts.snapshotId ? opts.datasets : undefined, schema: opts.schema ?? true, settings: opts.settings ?? true, mapDatasets: opts.mapDatasets, copy: true /* TES-536: names the freeze there */ }
    await remote.json('POST', '/snapshots/rescan', { target: 'local' })
    if (opts.dryRun) {
      const remoteResult = await remote.json('POST', `/snapshots/${snapshotId}/restore`, { ...body, dryRun: true })
      return { snapshotId, target: rec.name, dryRun: true, remote: remoteResult }
    }
    const remoteResult = await remote.json('POST', `/snapshots/${snapshotId}/restore`, { ...body, notify: true })
    return { snapshotId, target: rec.name, dryRun: false, remote: remoteResult }
  }

  // ------------------------------------------------------------------ schedules
  listSchedules(projectId: string) { return this.store.schedules(projectId) }

  #scheduleInput(projectId: string, b: Record<string, any>, prev?: ScheduleRow) {
    const cron = String(b.cron ?? prev?.cron ?? '')
    const sched = parseSchedule(cron)
    const rec = this.snapshots.targetRecord(projectId, String(b.target ?? b.targetId ?? prev?.targetId ?? 'local'))
    if (rec.organization) throw new SepareError(403, 'organization_backup_policy', `"${rec.name}" is a target of the organization: a project's own schedule cannot use it`, { details: { projectId, organizationId: rec.projectId }, hint: 'Use a target of the project. The organization backs up its projects with its policy (Organization › Settings › Backups)' }) // TES-925
    const targetId = rec.id
    const datasets = b.datasets === undefined ? prev?.datasets ?? null : Array.isArray(b.datasets) && b.datasets.length ? b.datasets.map(String) : null
    for (const n of datasets ?? []) if (!this.app.admin.dataset(projectId, n)) throw new SepareError(404, 'not_found', `Dataset "${n}" not found`)
    const enabled = b.enabled === undefined ? prev?.enabled ?? true : !!b.enabled
    return {
      name: String(b.name ?? prev?.name ?? 'Scheduled backup').slice(0, 100), targetId, cron, datasets,
      retention: b.retention === undefined ? prev?.retention ?? { keepLast: 7, keepDaily: 7, keepWeekly: 4, keepMonthly: 6 } : checkRetention(b.retention), enabled,
      nextRunAt: enabled ? sched.next(new Date()).toISOString() : null,
    }
  }
  createSchedule(projectId: string, b: Record<string, any>) {
    organizationBackups(this.app).assertOwn(projectId, 'Schedules cannot be added') // TES-925
    return this.store.createSchedule({ projectId, ...this.#scheduleInput(projectId, b) })
  }
  updateSchedule(projectId: string, id: string, b: Record<string, any>) {
    const prev = this.store.schedule(projectId, id)
    if (!prev) throw notFound(`Schedule ${id}`)
    organizationBackups(this.app).assertOwn(projectId, `Schedule "${prev.name}" cannot be changed`)
    this.store.updateSchedule(projectId, id, this.#scheduleInput(projectId, b, prev))
    return this.store.schedule(projectId, id)!
  }
  deleteSchedule(projectId: string, id: string) {
    const prev = this.store.schedule(projectId, id)
    if (!prev) throw notFound(`Schedule ${id}`)
    organizationBackups(this.app).assertOwn(projectId, `Schedule "${prev.name}" cannot be removed`)
    this.store.deleteSchedule(projectId, id)
  }
  /** A person runs a schedule now. */
  async runScheduleNow(s: ScheduleRow) {
    organizationBackups(this.app).assertOwn(s.projectId, `Schedule "${s.name}" waits`)
    return this.runSchedule(s)
  }

  async runSchedule(s: ScheduleRow) {
    let nextRunAt: string | null = null
    try { nextRunAt = parseSchedule(s.cron).next(new Date()).toISOString() } catch { /* invalid now: disable by leaving null */ }
    // TES-430: an instance admin turned this project's backups off: the slot passes without a snapshot or an error.
    // TES-925: so does the slot of a project whose organization's policy covers it; the policy's own runs are in tick().
    if (projectPolicy(this.app, s.projectId) || organizationBackups(this.app).policyFor(s.projectId)) { this.store.skipRun(s.id, nextRunAt); return }
    try {
      if (!this.app.admin.project(s.projectId)) return
      const datasets = s.datasets?.filter((n) => this.app.admin.dataset(s.projectId, n))
      const snap = await this.snapshots.create(s.projectId, { target: s.targetId, datasets: datasets?.length ? datasets : undefined, kind: 'scheduled', label: s.name, scheduleId: s.id })
      await this.snapshots.enforceRetention(s.projectId, s.targetId, s.retention, s.id)
      this.store.recordRun(s.id, { status: 'ok', snapshotId: snap.id, nextRunAt })
      this.app.activity.record({ action: 'snapshot.create', projectId: s.projectId, target: { type: 'snapshot', id: snap.id }, details: { schedule: s.id, target: s.targetId } })
      return snap
    } catch (e) {
      console.warn(`[separe] scheduled snapshot "${s.name}" failed: ${(e as Error).message}`)
      this.store.recordRun(s.id, { status: 'error', error: (e as Error).message.slice(0, 500), nextRunAt })
      throw e
    }
  }

  /**
   * One scheduler pass: take the lease, then run every due schedule. TES-665: several server processes share one
   * database, and app.jobs only keeps one process from overlapping itself; without the lease each of them took the
   * same scheduled snapshot. The due list is read under the lease, after the holder before us moved `next_run_at`.
   * A snapshot can take long, so the lease is renewed while the pass runs and given up after it.
   * Returns the ids of the schedules it ran (and of the projects it backed up for an organization's policy), or null when another process holds the lease (or a pass still runs here).
   */
  async tick(now = new Date(), leaseMs = SCHEDULE_LEASE_MS): Promise<string[] | null> {
    if (this.#ticking) return null
    const db = this.app.admin.db
    if (!acquireLease(db, SCHEDULE_LEASE, this.holder, leaseMs)) return null
    this.#ticking = true
    const renew = setInterval(() => { try { renewLease(db, SCHEDULE_LEASE, this.holder, leaseMs) } catch { /* database closed */ } }, Math.max(1000, leaseMs / 4))
    renew.unref?.()
    const ran: string[] = []
    try {
      for (const s of this.store.dueSchedules(now.toISOString())) { ran.push(s.id); await this.runSchedule(s).catch(() => {}) }
      // TES-925: the projects an organization's policy covers.
      const policies = organizationBackups(this.app)
      for (const projectId of policies.due(now)) { ran.push(projectId); await policies.run(projectId, this.snapshots).catch((e) => console.error(`[separe] organization backup of ${projectId}: ${(e as Error).message}`)) }
      return ran
    } finally {
      clearInterval(renew)
      this.#ticking = false
      try { releaseLease(db, SCHEDULE_LEASE, this.holder) } catch { /* database closed */ }
    }
  }

  /** In-process scheduler: checks due schedules every 30 s (and once shortly after start). */
  startScheduler(intervalMs = 30_000): () => void {
    return this.app.jobs.every('snapshot-schedules', { intervalMs, firstMs: 5_000, run: async () => { await this.tick() } })
  }

  // ------------------------------------------------------------------ restore helpers
  async restore(projectId: string, id: string, opts: RestoreOptions) {
    const r = await this.snapshots.restore(projectId, id, opts)
    // TES-818: the image sizes of what came back.
    if (!opts.dryRun) this.warmImages(projectId, (r.datasets ?? []).map((d) => d.dataset))
    return r
  }
  warmImages(projectId: string, datasets: string[]) {
    const project = this.app.project(projectId)
    for (const name of datasets) { const ds = this.app.admin.dataset(projectId, name); if (ds) imageWarm(this.app).afterBulk(systemCtx(this.app, project, ds)) }
  }

  /** Live-vs-live diff between two datasets (promote preview without writing). */
  datasetDiff(projectId: string, from: string, to: string) {
    const cap = captureProject(this.app, projectId, [from, to])
    return diffDocs(cap.datasets[1].docs, cap.datasets[0].docs)
  }
}
