// TES-925: the organization backup policy. An organization administrator sets the backups of all the organization's
// projects once: the targets, the schedule, the retention and the projects left out.
//
//   - A project is *covered* while its organization's policy is on and does not leave it out. Then the organization alone
//     decides: the project's own schedules wait, and its settings, targets and the snapshots of the policy cannot be
//     changed from the project (organization_backup_policy). It may back up now, read and restore. Covered is decided
//     here, from the live rows, every time: nothing is copied into the project, so turning the policy off, leaving a
//     project out or moving it to another organization needs no clean-up.
//   - Every project writes under its own prefix (projects/<id>/) of an organization target. SnapshotService opens such a
//     target only for a project of that organization and only behind that prefix (PrefixedTarget).
//   - The instance admin's switch for a project (./policy.ts) stays above the policy: its slots pass without a snapshot.
//   - The one scheduler of project snapshots (DataOps#tick, under its lease) runs the due projects.
//
// Safety snapshots, imports, promotions, migrations and copies to another server do not belong to the policy and run as ever.
import { createHash } from 'node:crypto'
import type { App } from '../server/context.ts'
import type { Project } from '../store/types.ts'
import { SepareError, notFound } from '../lib/errors.ts'
import { allowPrivateNetwork } from '../lib/outbound.ts'
import { isObj } from '../lib/json.ts'
import { checkRetention, parseSchedule, type Retention } from '../dataops/retention.ts'
import { DataOpsStore, type SnapshotRow } from '../dataops/store.ts'
import type { SnapshotService } from '../dataops/snapshots.ts'
import { kindsFor, publicTarget, OPERATOR, type SaveContext, type TargetActor, type TargetRecord } from '../dataops/targets/index.ts'
import { changedTarget, newTarget, type TargetInput } from '../dataops/targets/manage.ts'
import type { TestResult } from '../dataops/targets/types.ts'
import { projectPolicy } from './policy.ts'
import { OrganizationBackupStore, type LeftOut, type PolicyRow, type StateRow } from './organization-store.ts'

/** The `scheduleId` of the snapshots a policy takes: its retention applies to these, per project and target. */
export const ORGANIZATION_SCHEDULE = 'organization'
export const ORGANIZATION_SCHEDULE_NAME = 'Organization backup'
export const DEFAULT_POLICY = { enabled: false, cron: '0 3 * * *', targets: [] as string[], retention: { keepLast: 7, keepDaily: 7, keepWeekly: 4, keepMonthly: 6 } as Retention, leftOut: [] as LeftOut[] }

const HOUR = 3600e3
/** The starts of an organization's projects are spread over this long at most (a quarter of the interval when that is less). */
const SPREAD_MS = HOUR

const instances = new WeakMap<App, OrganizationBackups>()
export function organizationBackups(app: App): OrganizationBackups {
  let o = instances.get(app)
  if (!o) instances.set(app, (o = new OrganizationBackups(app)))
  return o
}

/** The project's own backups cannot be changed while the organization's policy covers it. */
export function coveredByPolicy(organization: { id: string; name: string }, projectId: string, what: string) {
  return new SepareError(403, 'organization_backup_policy', `${what}: the organization "${organization.name}" sets the backups of this project`, {
    details: { projectId, organizationId: organization.id, organization: organization.name },
    hint: 'You can still back up now and restore. An administrator of the organization changes the policy, or leaves this project out of it, in Organization › Settings › Backups',
  })
}

/** Smallest time between two runs of a schedule, over its next runs. */
function intervalMs(cron: string, from: Date): number {
  const s = parseSchedule(cron)
  let gap = Infinity, at = s.next(from)
  for (let i = 0; i < 12; i++) { const next = s.next(at); gap = Math.min(gap, next.getTime() - at.getTime()); at = next }
  return gap
}

/**
 * The project's next slot: the schedule's time plus the project's own offset, which depends only on its id. So the
 * projects of an organization start spread out, and a project keeps its minute from one day to the next.
 */
export function nextSlot(cron: string, projectId: string, from: Date): Date {
  const interval = intervalMs(cron, from)
  const window = Math.min(SPREAD_MS, interval / 4)
  const offset = Math.floor((createHash('sha256').update(projectId).digest().readUInt32BE(0) / 2 ** 32) * window / 1000) * 1000
  const base = new Date(from.getTime() - offset)
  // "@every 6h" counts from when it is asked; on fixed marks, every project keeps its offset.
  const next = /^@every\s/i.test(cron.trim()) ? (Math.floor(base.getTime() / interval) + 1) * interval : parseSchedule(cron).next(base).getTime()
  return new Date(next + offset)
}

export type ProjectBackupStatus = 'failing' | 'late' | 'none' | 'off' | 'waiting' | 'ok'
/** Problems first; within one status the oldest success first. */
const STATUS_ORDER: ProjectBackupStatus[] = ['failing', 'late', 'none', 'off', 'waiting', 'ok']

export interface PolicyInput { enabled?: unknown; cron?: unknown; targets?: unknown; retention?: unknown; leftOut?: unknown }
export interface Actor { instanceAdmin: boolean; /** The user id, or "token:<label>". */ by: string | null }

export class OrganizationBackups {
  app: App
  store: OrganizationBackupStore
  constructor(app: App) {
    this.app = app
    this.store = new OrganizationBackupStore(app.admin.db)
  }

  // ------------------------------------------------------------------ who is covered

  #projects(organizationId: string): Project[] { return this.app.admin.listProjects().filter((p) => p.organizationId === organizationId) }

  /** The policy that decides the project's backups, or null: the project decides itself. */
  policyFor(projectId: string): PolicyRow | null {
    const organizationId = this.app.admin.project(projectId)?.organizationId
    const p = organizationId ? this.store.policy(organizationId) : undefined
    return p && covers(p, projectId) ? p : null
  }

  /** Refuses a change of the project's own backup settings while a policy covers it. */
  assertOwn(projectId: string, what: string) {
    const p = this.policyFor(projectId)
    if (p) throw coveredByPolicy(this.#org(p.organizationId), projectId, what)
  }

  /** Where "Back up now" goes when it names no target: the policy's first target, or the server disk. */
  defaultTarget(projectId: string): string { return this.policyFor(projectId)?.targets[0] ?? 'local' }

  /** A snapshot made by hand goes to a target of the policy while one covers the project. */
  assertSnapshotTarget(projectId: string, rec: TargetRecord) {
    const p = this.policyFor(projectId)
    if (p ? !p.targets.includes(rec.id) : rec.organization) {
      if (!p) throw this.#ofOrganization(projectId, rec, `Snapshots cannot be stored on "${rec.name}"`)
      const e = coveredByPolicy(this.#org(p.organizationId), projectId, `Snapshots cannot be stored on "${rec.name}"`)
      e.hint = `Leave the target out, or use one of the policy: ${p.targets.join(', ')}`
      throw e
    }
  }

  /**
   * Refuses removing what the organization keeps: every snapshot on its targets, and the snapshots of the policy on the
   * server disk while it covers the project. An organization administrator may (`organizationAdmin`).
   */
  assertRemovable(projectId: string, rec: TargetRecord, snapshot: Pick<SnapshotRow, 'scheduleId'> | undefined, organizationAdmin: boolean) {
    if (organizationAdmin) return
    if (rec.organization) throw this.#ofOrganization(projectId, rec, `Snapshots on "${rec.name}" cannot be deleted`)
    if (rec.id === 'local' && snapshot?.scheduleId === ORGANIZATION_SCHEDULE) this.assertOwn(projectId, 'This snapshot cannot be deleted')
  }
  #ofOrganization(projectId: string, rec: TargetRecord, what: string) {
    const e = coveredByPolicy(this.#org(rec.projectId), projectId, what)
    e.message = `${what}: it is a target of the organization "${this.#org(rec.projectId).name}"`
    return e
  }

  #org(id: string): { id: string; name: string } { const o = this.app.identity.orgs.get(id); return { id, name: o?.name ?? id } }

  // ------------------------------------------------------------------ targets

  kinds() { return kindsFor('organization') }

  /** An organization target as a project of that organization reaches it; undefined for every other project. In the trash too: a person may delete its snapshots with it (src/projects/trash.ts). */
  targetOf(projectId: string, idOrName: string): TargetRecord | undefined {
    const organizationId = this.app.admin.storedProject(projectId)?.organizationId
    return organizationId ? this.store.target(organizationId, idOrName) : undefined
  }

  /** The organization targets a project sees: those of the policy, and those that hold snapshots of it. */
  targetsSeenBy(projectId: string, holding: Set<string>): TargetRecord[] {
    const organizationId = this.app.admin.storedProject(projectId)?.organizationId
    if (!organizationId) return []
    const listed = new Set(this.policyFor(projectId)?.targets ?? [])
    return this.store.targets(organizationId).filter((t) => listed.has(t.id) || holding.has(t.id))
  }

  #ctx(organizationId: string, actor: TargetActor): SaveContext {
    return { scope: 'organization', projectId: organizationId, actor, forbiddenRoots: [this.app.config.dataDir], allowPrivate: allowPrivateNetwork(this.app.config.publicUrl) }
  }
  #target(organizationId: string, id: string): TargetRecord {
    const t = this.store.target(organizationId, id)
    if (!t) throw notFound(`Backup target ${id}`)
    return t
  }
  listTargets(organizationId: string) { return this.store.targets(organizationId).map(publicTarget) }
  createTarget(organizationId: string, input: TargetInput, actor: TargetActor = OPERATOR) {
    const t = newTarget(input, this.#ctx(organizationId, actor), { forbiddenRoots: [this.app.config.dataDir] }, (name) => !!this.store.target(organizationId, name))
    return publicTarget(this.store.createTarget({ organizationId, ...t }))
  }
  updateTarget(organizationId: string, id: string, input: TargetInput, actor: TargetActor = OPERATOR) {
    const prev = this.#target(organizationId, id)
    this.store.updateTarget(organizationId, prev.id, changedTarget(prev, input, this.#ctx(organizationId, actor), { forbiddenRoots: [this.app.config.dataDir] }, (name) => !!this.store.target(organizationId, name)))
    return publicTarget(this.#target(organizationId, prev.id))
  }
  /** Refused while the policy is on and stores backups there; a policy that is off forgets the target. */
  deleteTarget(organizationId: string, id: string): TargetRecord {
    const t = this.#target(organizationId, id)
    const p = this.store.policy(organizationId)
    if (p?.targets.includes(t.id)) {
      if (p.enabled) {
        throw new SepareError(409, 'backup_target_in_use', `The backup policy stores the organization's backups on "${t.name}"`, { details: { targetId: t.id, organizationId },
          hint: 'Take the target out of the policy first (Organization › Settings › Backups). Its snapshots then stay listed until you delete the target' })
      }
      this.store.savePolicy({ ...p, targets: p.targets.filter((x) => x !== t.id) }, { reschedule: false })
    }
    this.store.deleteTarget(organizationId, t.id)
    return t
  }
  async testTarget(organizationId: string, id: string, test: (rec: TargetRecord) => Promise<TestResult>): Promise<TestResult> {
    const t = this.#target(organizationId, id)
    const r = await test(t)
    this.store.setTargetTest(organizationId, t.id, { ok: r.ok, message: r.message })
    return r
  }

  // ------------------------------------------------------------------ the policy

  /** The policy without anything about its targets but their names: for administrators, agents and the overview. */
  view(organizationId: string) {
    const stored = this.store.policy(organizationId)
    const p = stored ?? { ...DEFAULT_POLICY, organizationId, lastAlertAt: null, updatedAt: null, updatedBy: null }
    const names = new Map(this.#projects(organizationId).map((x) => [x.id, x.name]))
    return {
      configured: !!stored, enabled: p.enabled, cron: p.cron, schedule: parseSchedule(p.cron).describe, targets: this.#names(organizationId, p.targets), retention: p.retention,
      leftOut: p.leftOut.filter((x) => names.has(x.projectId)).map((x) => ({ ...x, name: names.get(x.projectId)! })),
      updatedAt: p.updatedAt, updatedBy: p.updatedBy ? this.app.admin.userById(p.updatedBy)?.email ?? p.updatedBy : null,
      warnings: p.enabled ? this.#warnings(organizationId, p.targets) : [],
    }
  }
  #names(organizationId: string, ids: string[]) {
    const all = new Map(this.store.targets(organizationId).map((t) => [t.id, t]))
    return ids.map((id) => {
      const t = all.get(id)
      return id === 'local' ? { id, name: 'Server disk', kind: 'local', encrypt: false, test: null }
        : { id, name: t?.name ?? id, kind: t?.kind ?? 'unknown', encrypt: !!t?.encrypt, test: t?.lastTest ? { ok: t.lastTest.ok, at: t.lastTest.at } : null }
    })
  }
  #warnings(organizationId: string, targets: string[]): string[] {
    const out: string[] = []
    if (targets.includes('local')) {
      out.push(targets.length === 1 ? 'The backups are only on the server disk: a lost server or disk loses the websites and their backups together. Add a target off this server.'
        : 'One of the targets is the server disk: a lost server or disk loses those backups together with the websites.')
    }
    for (const t of this.#names(organizationId, targets)) {
      if (t.id === 'local') continue
      if (!t.test) out.push(`"${t.name}" has not been tested yet. Test the connection before you rely on it.`)
      else if (!t.test.ok) out.push(`The last connection test of "${t.name}" failed.`)
    }
    return out
  }

  #input(organizationId: string, b: PolicyInput): Omit<PolicyRow, 'lastAlertAt' | 'updatedAt' | 'updatedBy'> {
    const prev = this.store.policy(organizationId) ?? { ...DEFAULT_POLICY, organizationId }
    const bad = (message: string, hint?: string) => new SepareError(400, 'bad_request', message, hint ? { hint } : {})
    for (const k of Object.keys(b)) if (!['enabled', 'cron', 'targets', 'retention', 'leftOut', 'dryRun'].includes(k)) throw bad(`Unknown field "${k}"`, 'Fields: enabled, cron, targets, retention, leftOut, dryRun')
    if (b.enabled !== undefined && typeof b.enabled !== 'boolean') throw bad('enabled must be true or false')
    const enabled = b.enabled === undefined ? prev.enabled : b.enabled as boolean
    const cron = b.cron === undefined ? prev.cron : String(b.cron).trim()
    if (intervalMs(cron, new Date()) < HOUR) throw new SepareError(400, 'bad_schedule', 'An organization backs up its projects at most once an hour', { hint: 'Use "0 2 * * *" (02:00 UTC every day) or "@every 6h"' })
    let targets = prev.targets
    if (b.targets !== undefined) {
      if (!Array.isArray(b.targets)) throw bad('targets must be a list of target ids', 'Use "local" (the server disk) or ids of GET /v1/organizations/<id>/backups/targets')
      targets = [...new Set(b.targets.map((x) => (x === 'local' ? 'local' : this.#target(organizationId, String(x)).id)))]
    }
    if (enabled && !targets.length) throw bad('The policy needs a target', 'Add an organization target (Organization › Settings › Backups), or use "local" for the server disk')
    const retention = b.retention === undefined ? prev.retention : checkRetention(b.retention)
    const rules = Object.values(retention)
    if (rules.length && !rules.some((n) => n > 0)) throw bad('This retention keeps no snapshot at all', 'Set at least one rule above 0, or none to keep every snapshot')
    let leftOut = prev.leftOut
    if (b.leftOut !== undefined) {
      if (!Array.isArray(b.leftOut)) throw bad('leftOut must be a list of { projectId, reason }')
      const here = new Set(this.#projects(organizationId).map((p) => p.id)), before = new Set(prev.leftOut.map((x) => x.projectId))
      const seen = new Set<string>()
      // One in the trash is not in anybody's list; it stays left out when it comes back.
      const trashed = new Set(this.app.admin.trashedProjects(organizationId).map((p) => p.id))
      leftOut = prev.leftOut.filter((x) => trashed.has(x.projectId))
      for (const x of b.leftOut as unknown[]) {
        const projectId = isObj(x) ? String(x.projectId ?? '') : '', reason = isObj(x) ? String(x.reason ?? '').trim().slice(0, 300) : ''
        if (!here.has(projectId)) { if (before.has(projectId)) continue; throw notFound(`Project ${projectId} in this organization`) } // one that left since is dropped
        if (!reason) throw bad(`Say why project ${projectId} is left out`, 'Send { "projectId": "…", "reason": "Backed up by the agency" }')
        if (!seen.has(projectId)) { seen.add(projectId); leftOut.push({ projectId, reason }) }
      }
    }
    return { organizationId, enabled, cron, targets, retention, leftOut }
  }

  /**
   * Saves the policy, or with `dryRun` says what saving it would do: the projects it covers, which of their own
   * schedules and targets wait while it is on, and which of them work again (or have no backups at all) without it.
   */
  save(organizationId: string, b: PolicyInput, by: string | null, dryRun = false) {
    const before = this.store.policy(organizationId)
    const next = this.#input(organizationId, b)
    const ds = new DataOpsStore(this.app.admin.db)
    const covered: PlanProject[] = [], released: PlanProject[] = []
    for (const p of this.#projects(organizationId)) {
      const now = covers(next, p.id), was = !!before && covers(before, p.id)
      if (!now && !was) continue
      const own = { schedules: ds.schedules(p.id).map((s) => ({ id: s.id, name: s.name, cron: s.cron, enabled: s.enabled })), targets: ds.targets(p.id).filter((t) => t.kind !== 'separe').map((t) => ({ id: t.id, name: t.name, kind: t.kind })) }
      ;(now ? covered : released).push({ id: p.id, name: p.name, isNew: now && !was, off: !!projectPolicy(this.app, p.id), ...own, unprotected: !now && !own.schedules.some((s) => s.enabled) })
    }
    const names = new Map(this.#projects(organizationId).map((p) => [p.id, p.name]))
    const plan = {
      enabled: next.enabled, covered, released, leftOut: next.enabled ? next.leftOut.filter((x) => names.has(x.projectId)).map((x) => ({ ...x, name: names.get(x.projectId)! })) : [],
      warnings: next.enabled ? this.#warnings(organizationId, next.targets) : [],
    }
    if (dryRun) return { dryRun: true, plan, policy: this.view(organizationId) }
    this.store.savePolicy({ ...next, updatedBy: by }, { reschedule: next.enabled && (!before?.enabled || before.cron !== next.cron) })
    this.sync()
    return { dryRun: false, plan, policy: this.view(organizationId) }
  }

  // ------------------------------------------------------------------ the scheduler's part (DataOps#tick, under its lease)

  /** Gives every covered project its next slot (a new one at once), and forgets projects no policy covers. */
  sync(now = new Date()) {
    const states = new Map(this.store.states().map((s) => [s.projectId, s]))
    const policies = new Map(this.store.policies().filter((p) => p.enabled).map((p) => [p.organizationId, p]))
    if (!policies.size && !states.size) return
    for (const project of this.app.admin.listProjects()) {
      const p = policies.get(project.organizationId ?? '')
      if (!p || !covers(p, project.id)) continue
      const s = states.get(project.id)
      states.delete(project.id)
      if (s && s.organizationId === p.organizationId && s.nextRunAt) continue
      const mine = s?.organizationId === p.organizationId ? s : undefined
      let next = nextSlot(p.cron, project.id, now)
      // From its first day: a weekly schedule does not leave a new project without a backup for a week.
      if (!mine?.lastSuccessAt && next.getTime() - now.getTime() > 24 * HOUR) next = nextSlot('@every 4h', project.id, now)
      if (mine) this.store.setNextRun(project.id, next.toISOString())
      else this.store.cover(project.id, p.organizationId, next.toISOString())
    }
    for (const s of states.values()) this.store.uncover(s.projectId)
  }

  /** The slot of a project in the trash that passed meanwhile, and its next one: a restore moves it there, nothing runs late. */
  missedSlot(project: { id: string; organizationId: string }, now: Date): { dueAt: string; nextAt: string; settle: () => void } | null {
    const p = this.store.policy(project.organizationId), s = this.store.state(project.id)
    if (!p || !covers(p, project.id) || !s?.nextRunAt || s.nextRunAt > now.toISOString()) return null
    const nextAt = nextSlot(p.cron, project.id, now).toISOString()
    return { dueAt: s.nextRunAt, nextAt, settle: () => this.store.setNextRun(project.id, nextAt) }
  }

  /** The projects whose slot has come, the longest waiting first. */
  due(now = new Date()): string[] {
    this.sync(now)
    return this.store.states().filter((s) => s.nextRunAt && s.nextRunAt <= now.toISOString()).sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!)).map((s) => s.projectId)
  }

  /**
   * One backup of a covered project: a snapshot on each target of the policy, then the retention there. A target that
   * fails does not stop the others; the run then counts as failed and names it. Returns null when nothing covers the
   * project any more, or an instance admin turned its backups off (the slot passes).
   */
  async run(projectId: string, snapshots: SnapshotService): Promise<StateRow | null> {
    const p = this.policyFor(projectId)
    if (!p) return null
    const nextRunAt = nextSlot(p.cron, projectId, new Date()).toISOString()
    if (projectPolicy(this.app, projectId)) { this.store.setNextRun(projectId, nextRunAt); return null }
    const failures: string[] = []
    let snapshotId: string | null = null
    for (const t of this.#names(p.organizationId, p.targets)) {
      try {
        const snap = await snapshots.create(projectId, { target: t.id, kind: 'scheduled', label: ORGANIZATION_SCHEDULE_NAME, scheduleId: ORGANIZATION_SCHEDULE })
        snapshotId = snap.id
        this.app.activity.record({ action: 'snapshot.create', projectId, target: { type: 'snapshot', id: snap.id }, details: { schedule: ORGANIZATION_SCHEDULE, target: t.id } })
      } catch (e) { failures.push(`${t.name}: ${(e as Error).message}`); continue }
      try { await snapshots.enforceRetention(projectId, t.id, p.retention, ORGANIZATION_SCHEDULE) } catch (e) { failures.push(`${t.name}: the snapshot is stored, but old ones could not be removed: ${(e as Error).message}`) }
    }
    if (failures.length) console.warn(`[separe] organization backup of project ${projectId} failed: ${failures.join('; ')}`)
    this.store.recordRun(projectId, { status: failures.length ? 'error' : 'ok', error: failures.length ? failures.join('; ').slice(0, 1000) : null, snapshotId, nextRunAt })
    return this.store.state(projectId) ?? null
  }

  // ------------------------------------------------------------------ the overview

  /**
   * Every project of the organization with its last success, sizes, next run and failure, problems first. Projects the
   * policy does not cover are listed with their own schedules. `projectIds`: only these (a limited agent).
   */
  overview(organizationId: string, opts: { projectIds?: string[] | null; now?: Date } = {}) {
    const now = opts.now ?? new Date()
    const p = this.store.policy(organizationId)
    const projects = this.#projects(organizationId).filter((x) => !opts.projectIds || opts.projectIds.includes(x.id))
    const states = new Map(this.store.states(organizationId).map((s) => [s.projectId, s]))
    const ds = new DataOpsStore(this.app.admin.db)
    const grace = p?.enabled ? lateAfter(p.cron, now) : 0
    const rows = projects.map((project) => {
      const off = !!projectPolicy(this.app, project.id)
      const covered = !!p && covers(p, project.id)
      const s = covered ? states.get(project.id) : undefined
      const kept = ds.snapshots(project.id).filter((x) => x.kind === 'manual' || x.kind === 'scheduled') // newest first
      const own = covered ? [] : ds.schedules(project.id).filter((x) => x.enabled)
      const ownFailed = own.find((x) => x.lastStatus === 'error')
      const status: ProjectBackupStatus = off ? 'off'
        : covered ? statusOf(s, grace, now)
          : !own.length ? 'none' : ownFailed ? 'failing' : own.some((x) => x.lastRunAt) ? 'ok' : 'waiting'
      const lastSuccessAt = [s?.lastSuccessAt, kept[0]?.createdAt].filter((x) => !!x).sort().at(-1) ?? null
      return {
        id: project.id, name: project.name, archived: !!project.archivedAt, defaultDataset: String(project.settings.defaultDataset ?? 'production'),
        status, covered, leftOut: covered ? null : p?.leftOut.find((x) => x.projectId === project.id)?.reason ?? null,
        lastSuccessAt, ageHours: lastSuccessAt ? Math.round((now.getTime() - Date.parse(lastSuccessAt)) / HOUR * 10) / 10 : null,
        lastRunAt: covered ? s?.lastRunAt ?? null : own.map((x) => x.lastRunAt).filter((x) => !!x).sort().at(-1) ?? null,
        nextRunAt: off ? null : covered ? s?.nextRunAt ?? null : own.map((x) => x.nextRunAt).filter((x) => !!x).sort()[0] ?? null,
        error: status !== 'failing' ? null : covered ? s?.lastError ?? null : ownFailed?.lastError ?? null,
        snapshots: kept.length, bytes: kept[0] ? kept[0].summary.totalBytes ?? kept[0].summary.bytes : null, storedBytes: kept.reduce((n, x) => n + (x.summary.rescanned ? 0 : x.summary.bytes), 0),
      }
    }).sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || (a.lastSuccessAt ?? '').localeCompare(b.lastSuccessAt ?? '') || a.name.localeCompare(b.name))
    const count = (s: ProjectBackupStatus) => rows.filter((r) => r.status === s).length
    return {
      summary: { projects: rows.length, covered: rows.filter((r) => r.covered).length, failing: count('failing'), late: count('late'), none: count('none'), off: count('off'), storedBytes: rows.reduce((n, r) => n + r.storedBytes, 0) },
      projects: rows,
    }
  }

  /** What a project's administrator sees of the policy: no configuration and no error text of its targets, only their names. */
  planOf(projectId: string, now = new Date()) {
    const p = this.policyFor(projectId)
    if (!p) return null
    const s = this.store.state(projectId)
    const mine = s?.organizationId === p.organizationId ? s : undefined
    const status: ProjectBackupStatus = projectPolicy(this.app, projectId) ? 'off' : statusOf(mine, lateAfter(p.cron, now), now)
    return {
      status, organization: this.#org(p.organizationId), cron: p.cron, schedule: parseSchedule(p.cron).describe, retention: p.retention,
      targets: this.#names(p.organizationId, p.targets).map(({ id, name, kind, encrypt }) => ({ id, name, kind, encrypt })),
      lastRunAt: mine?.lastRunAt ?? null, lastStatus: mine?.lastStatus ?? null, lastSuccessAt: mine?.lastSuccessAt ?? null, nextRunAt: projectPolicy(this.app, projectId) ? null : mine?.nextRunAt ?? null,
    }
  }

  /** What a move to another organization does to the project's backups (the transfer's dry run names it). */
  transferEffects(projectId: string, toOrganizationId: string): string[] {
    const from = this.app.admin.project(projectId)?.organizationId
    if (!from) return []
    const out: string[] = []
    const targets = new Set(this.store.targets(from).map((t) => t.id))
    const left = new DataOpsStore(this.app.admin.db).snapshots(projectId).filter((s) => targets.has(s.targetId)).length
    if (left) out.push(`${left} snapshot${left === 1 ? '' : 's'} on the backup targets of "${this.#org(from).name}" ${left === 1 ? 'stays' : 'stay'} there: the project cannot list or restore ${left === 1 ? 'it' : 'them'} after the move. Copy what you need to the server disk first.`)
    const was = !!this.policyFor(projectId), to = this.store.policy(toOrganizationId)
    if (to?.enabled) out.push(`The backup policy of "${this.#org(toOrganizationId).name}" backs the project up from now on${was ? '' : '; its own backup schedules and targets wait meanwhile'}.`)
    else if (was) out.push(`The backup policy of "${this.#org(from).name}" ends for the project. Only its own schedules run then.`)
    return out
  }

  /** Covered projects that fail or are late and whose administrators have not been told. */
  problems(organizationId: string, now = new Date()) {
    const states = new Map(this.store.states(organizationId).map((s) => [s.projectId, s]))
    return this.overview(organizationId, { now }).projects.filter((p) => p.covered && (p.status === 'failing' || p.status === 'late')).map((p) => ({ ...p, told: !!states.get(p.id)?.alertedAt }))
  }

  markAlerted(projectIds: string[], at: string) { for (const id of projectIds) this.store.setAlerted(id, at) }
}

interface PlanProject {
  id: string; name: string
  /** The policy covers it from now on (it did not before). */
  isNew: boolean
  /** An instance admin turned its backups off: the policy covers it, but its slots pass. */
  off: boolean
  schedules: { id: string; name: string; cron: string; enabled: boolean }[]
  targets: { id: string; name: string; kind: string }[]
  /** Released with no schedule of its own that is on: nothing backs it up. */
  unprotected: boolean
}

/** Does this policy, as it is stored, cover the project? */
export const covers = (p: Pick<PolicyRow, 'enabled' | 'leftOut'>, projectId: string) => p.enabled && !p.leftOut.some((x) => x.projectId === projectId)

/** A slot this long past is late: an interval, at least 1 hour and at most 6 (a long pass is not an alarm). */
const lateAfter = (cron: string, now: Date) => Math.min(6 * HOUR, Math.max(HOUR, intervalMs(cron, now)))
const statusOf = (s: StateRow | undefined, grace: number, now: Date): ProjectBackupStatus => (s?.lastStatus === 'error' ? 'failing' : isLate(s, grace, now) ? 'late' : s?.lastSuccessAt ? 'ok' : 'waiting')
const isLate = (s: StateRow | undefined, grace: number, now: Date) => !!s?.nextRunAt && now.getTime() - Date.parse(s.nextRunAt) > grace
