// TES-925: the trash of projects. Deleting a project moves it here: its website and API stop at once and it answers as
// an unknown project everywhere, but nothing is dropped. For `days` days (Server admin, default 90) an administrator of
// its organization or an instance admin can bring it back exactly as it was; then a job deletes it for good. Zero days
// means there is no trash: a delete is for good.
//
//  - The state is projects.deleted_at / deleted_by (104_project_trash.sql). The admin store leaves such a project out of
//    project(), listProjects(), datasets(), memberships and tokens, so no caller has to know about it; SQL over several
//    projects uses src/store/live-projects.ts (test/project-trash-sql.test.ts finds statements that forget it).
//  - For good (purgeProject) is a list of steps that can each run twice, the project's row last. purge_started_at is the
//    point of no return: from there on a restore is refused and the job finishes what a stopped process left. A lease per
//    project keeps two processes, or a person and the job, from working on the same one.
//  - What came due in between is not run late but listed (./missed.ts).
//  - A project that is being made from a snapshot (./from-snapshot.ts) is hidden the same way until it is whole. When its
//    process dies, the job removes what there is; it is in no list, and nothing about it is recorded.
import type { App } from '../server/context.ts'
import type { ActivityInput } from '../activity/log.ts'
import type { Dataset } from '../store/types.ts'
import type { TrashedProject } from '../store/sqlite/admin-store.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { projectNotFound } from '../auth/project-boundary.ts'
import { tx } from '../store/sqlite/db.ts'
import { SERVER_RESTORED_KEY } from '../store/live-projects.ts'
import { acquireLease, holderId, readLease, releaseLease, renewLease } from '../store/leases.ts'
import { newId } from '../lib/ids.ts'
import { blobDelete } from '../media/media.ts'
import { dropProjectEmbedSettings } from '../media/embed-settings.ts'
import { purger } from '../cache/index.ts'
import { firewall } from '../firewall/index.ts'
import { analytics } from '../analytics/index.ts'
import { checkQuota, storageBytes } from '../organizations/usage.ts'
import { dataops } from '../dataops/service.ts'
import type { TargetRecord } from '../dataops/targets/index.ts'
import { ORGANIZATION_SCHEDULE } from '../backups/organization.ts'
import { recordKept, removeRequested } from '../backups/kept.ts'
import { missedWork, type Missed } from './missed.ts'

export const PROJECT_TRASH_DAYS = 90
export const PROJECT_TRASH_MAX_DAYS = 3650
const SETTINGS_KEY = 'project_trash'
const RESTORE_GRACE_DAYS = 7
const DAY = 864e5
const LEASE_MS = 5 * 60_000

type Actor = ActivityInput['actor']
const JOB: Actor = { kind: 'system', id: 'project-trash', label: 'Trash of projects' } as Actor

// ---------------------------------------------------------------------------------------------------------- setting

/** How many days a deleted project can be brought back; 0 = a delete is for good at once. */
export function projectTrashDays(app: App): number {
  const v = app.admin.settings.get<{ days?: unknown }>(SETTINGS_KEY)?.days
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= PROJECT_TRASH_MAX_DAYS ? v : PROJECT_TRASH_DAYS
}

export interface ProjectTrashSettings { days: number; default: number; projects: number; /** Projects whose time is over with these days: the next pass of the job deletes them for good. */ due: number }
export function projectTrashSettings(app: App, days = projectTrashDays(app), now = Date.now()): ProjectTrashSettings {
  const all = app.admin.trashedProjects()
  return { days, default: PROJECT_TRASH_DAYS, projects: all.length, due: all.filter((p) => isDue(app, p, days, now)).length }
}
export function setProjectTrashDays(app: App, days: unknown, o: { dryRun?: boolean } = {}): ProjectTrashSettings {
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > PROJECT_TRASH_MAX_DAYS) {
    throw badRequest(`days must be a whole number from 0 to ${PROJECT_TRASH_MAX_DAYS}`, { days }, '0 deletes projects for good at once; the default is 90')
  }
  if (!o.dryRun) app.admin.settings.set(SETTINGS_KEY, { days })
  return projectTrashSettings(app, days)
}

/**
 * When a project's time in the trash is over. After a server restore no project ends for RESTORE_GRACE_DAYS: the archive
 * may be older than the period, and somebody may have restored it to get exactly this project back.
 */
function endsAt(app: App, p: TrashedProject, days: number): number {
  const restored = Date.parse(app.admin.settings.get<string>(SERVER_RESTORED_KEY) ?? '')
  const end = Date.parse(p.deletedAt) + days * DAY
  return Number.isNaN(restored) || Date.parse(p.deletedAt) > restored ? end : Math.max(end, restored + RESTORE_GRACE_DAYS * DAY)
}
const isDue = (app: App, p: TrashedProject, days: number, now: number) => !!p.purgeStartedAt || endsAt(app, p, days) <= now

// ------------------------------------------------------------------------------------------------------------- list

/** Where snapshots of a project are kept: the server disk, or a target. */
export interface SnapshotPlace {
  targetId: string; name: string; kind: string; snapshots: number; bytes: number
  /** Where the project's files are on it: the project's part of an organization target, or of the server's data folder. */
  path?: string
  /**
   * They cannot be deleted with the project: `unreachable` (the target was removed, or belongs to an organization the
   * project left), `organization` (backups the organization keeps, for somebody who is not its administrator).
   */
  stays?: 'unreachable' | 'organization'
}

/**
 * The snapshots of a project by the target they are on, from the index. The one place that knows where a project's
 * snapshots can be (the server disk, its own targets, its organization's), for the dialog's list and for "Delete the
 * snapshots too" alike. `organizationAdmin`: the caller may delete what the organization keeps.
 */
export function snapshotPlaces(app: App, projectId: string, organizationAdmin = true): SnapshotPlace[] {
  const { snapshots, store } = dataops(app)
  const out = new Map<string, SnapshotPlace>()
  for (const s of store.snapshots(projectId)) {
    let place = out.get(s.targetId)
    if (!place) {
      let rec: TargetRecord | undefined
      try { rec = snapshots.targetRecord(projectId, s.targetId) } catch { /* the index still names it: its id is all that is left */ }
      out.set(s.targetId, (place = { targetId: s.targetId, name: rec?.name ?? s.targetId, kind: rec?.kind ?? 'unknown', snapshots: 0, bytes: 0,
        ...(rec?.organization ? { path: `projects/${projectId}/` } : rec?.id === 'local' ? { path: `snapshots/${projectId}/` } : {}),
        ...(!rec ? { stays: 'unreachable' } : rec.organization && !organizationAdmin ? { stays: 'organization' } : {}) }))
    }
    if (!organizationAdmin && s.targetId === 'local' && s.scheduleId === ORGANIZATION_SCHEDULE) place.stays = 'organization'
    place.snapshots++
    place.bytes += s.summary.bytes ?? 0
  }
  return [...out.values()]
}

export interface TrashedProjectView {
  id: string
  name: string
  organization: { id: string; name: string } | null
  archived: boolean
  deletedAt: string
  deletedBy: { id: string; name: string } | null
  /** The job deletes it for good after this; `daysLeft` full or started days until then (0: with its next pass). */
  restoreUntil: string
  daysLeft: number
  /** `deleting`: its final deletion began and goes on by itself; it cannot be restored any more. */
  state: 'restorable' | 'deleting'
  datasets: string[]
  /** What it still takes: its files, and its snapshots by the place they are in. */
  fileBytes: number
  snapshots: SnapshotPlace[]
}

export function trashedProjectView(app: App, p: TrashedProject, now = Date.now()): TrashedProjectView {
  const until = endsAt(app, p, projectTrashDays(app))
  const org = app.identity.orgs.get(p.organizationId)
  const by = p.deletedBy ? app.admin.userById(p.deletedBy) : undefined
  return {
    id: p.id, name: p.name, organization: org ? { id: org.id, name: org.name } : null, archived: !!p.archivedAt,
    deletedAt: p.deletedAt, deletedBy: by ? { id: by.id, name: by.name || by.email } : null,
    restoreUntil: new Date(until).toISOString(), daysLeft: Math.max(0, Math.ceil((until - now) / DAY)), state: p.purgeStartedAt ? 'deleting' : 'restorable',
    datasets: app.admin.storedDatasets(p.id).map((d) => d.name), fileBytes: app.identity.orgs.trashedFileBytes(p.id), snapshots: snapshotPlaces(app, p.id),
  }
}

// ------------------------------------------------------------------------------------------- one project at a time

/** Work on one project of the trash: no other process and no job does at the same time. `mine()`: still so (the lease did not run out). */
export async function holdingProject<T>(app: App, id: string, fn: (mine: () => boolean) => T | Promise<T>): Promise<T> {
  const db = app.admin.db
  const name = `project-trash:${id}`
  const holder = holderId(newId('ptr'))
  if (!acquireLease(db, name, holder, LEASE_MS)) throw new SepareError(409, 'project_trash_busy', 'This project is being restored or deleted right now', { hint: 'Look at the list of deleted projects again in a moment' })
  const renew = setInterval(() => { try { renewLease(db, name, holder, LEASE_MS) } catch { /* the database is closed */ } }, LEASE_MS / 4)
  renew.unref?.()
  try { return await fn(() => readLease(db, name)?.holder === holder) } finally {
    clearInterval(renew)
    try { releaseLease(db, name, holder) } catch { /* the database is closed */ }
  }
}

const trashed = (app: App, id: string): TrashedProject => {
  const p = app.admin.trashedProject(id)
  if (!p) throw projectNotFound(id)
  return p
}

/** What this process keeps in memory about a project, after it left or came back. */
function forgetCaches(app: App, id: string, datasets: Dataset[]) {
  for (const d of datasets) app.content.queryCache.invalidate(id, d.id)
  try { const f = firewall(app); f.invalidate(id); f.shared?.queueChange(id) } catch { /* the firewall is off */ }
  try { analytics(app).invalidate(id) } catch { /* analytics is off */ }
}

// ----------------------------------------------------------------------------------------------------------- delete

export interface DeletedProject { id: string; name: string; /** false: there is no trash (0 days), it is gone for good. */ trashed: boolean; deletedAt: string; restoreUntil: string | null; /** Snapshots a person wanted gone too that could not be deleted yet; the hourly job goes on (src/backups/kept.ts). */ snapshotsWaiting?: number }

/** A person deletes a project: into the trash, or for good when the server keeps none. */
export async function deleteProject(app: App, id: string, by: { userId: string | null; actor: Actor; /** only when the server keeps no trash: as purgeProject() */ snapshots?: boolean; organizationAdmin?: boolean }, now = Date.now()): Promise<DeletedProject> {
  const project = app.project(id)
  const datasets = app.admin.datasets(id)
  const days = projectTrashDays(app)
  if (by.snapshots && days > 0) throw badRequest('Snapshots go with a delete for good only', undefined, 'The project goes to the trash with its snapshots; choose what happens to them when you delete it there for good')
  const deletedAt = new Date(now).toISOString()
  const toTrash = () => { if (!app.admin.trashProject(id, by.userId, deletedAt)) throw projectNotFound(id); forgetCaches(app, id, datasets) }
  if (days === 0) return holdingProject(app, id, async (mine) => { // held before it is in the trash: a job of another process would not know about the snapshots
    toTrash()
    // A step that failed (a storage that does not answer) does not bring the project back: the job goes on with it.
    let waiting = 0
    try { waiting = (await purge(app, id, { actor: by.actor, snapshots: by.snapshots, organizationAdmin: by.organizationAdmin ?? false }, mine)).waiting } catch (e) { console.error(`[separe] deleting the project ${id} for good goes on in the background: ${(e as Error).message}`) }
    return { id, name: project.name, trashed: false, deletedAt, restoreUntil: null, ...(waiting ? { snapshotsWaiting: waiting } : {}) }
  })
  toTrash()
  const restoreUntil = new Date(now + days * DAY).toISOString()
  app.activity.record({ action: 'project.trashed', projectId: id, organizationId: project.organizationId, actor: by.actor, target: { type: 'project', id }, details: { name: project.name, restoreUntil } })
  // Copies a CDN keeps of the public API go too; a CDN that does not answer does not hold the delete up.
  const cdn = project.settings.cache?.purge
  if (cdn) for (const d of datasets) if (d.visibility === 'public') void purger(app).purgeNow(id, d.name, cdn).catch((e) => console.warn(`[separe] purging the CDN of the deleted project ${id} failed: ${(e as Error).message}`))
  return { id, name: project.name, trashed: true, deletedAt, restoreUntil }
}

// ---------------------------------------------------------------------------------------------------------- restore

export interface RestoredProject {
  id: string
  name: string
  organizationId: string
  dryRun: boolean
  /** What did not run while the project was in the trash, and will not run late. */
  missed: Missed
  /** The restore worked, and something about it needs a look (over the storage quota, still archived, …). */
  warnings: string[]
}

export async function restoreProject(app: App, id: string, o: { actor: Actor; dryRun?: boolean; now?: number }): Promise<RestoredProject> {
  return holdingProject(app, id, () => {
    const p = trashed(app, id)
    if (p.purgeStartedAt) throw new SepareError(409, 'project_deleting', `The project "${p.name}" is already being deleted for good`, { hint: 'It cannot be restored any more. A snapshot or a server backup may still hold it' })
    checkQuota(app, p.organizationId, 'projects') // its place may be taken meanwhile: 409 quota_exceeded
    let missed: Missed
    if (o.dryRun) missed = missedWork(app, p, { now: o.now })
    else {
      missed = tx(app.admin.db, () => {
        const found = missedWork(app, p, { settle: true, now: o.now })
        if (!app.admin.untrashProject(id)) throw projectNotFound(id)
        return found
      })
      forgetCaches(app, id, app.admin.datasets(id))
      app.activity.record({ action: 'project.restored', projectId: id, organizationId: p.organizationId, actor: o.actor, target: { type: 'project', id },
        details: { name: p.name, deletedAt: p.deletedAt, missed: missed.total } })
      setImmediate(() => { try { void app.content.revalidateProject(id).catch(() => {}) } catch { /* closed meanwhile */ } })
    }
    return { id, name: p.name, organizationId: p.organizationId, dryRun: !!o.dryRun, missed, warnings: warningsOf(app, p, !!o.dryRun) }
  })
}

function warningsOf(app: App, p: TrashedProject, before: boolean): string[] {
  const out: string[] = []
  const quotas = app.identity.orgs.get(p.organizationId)?.quotas ?? {}
  if (typeof quotas.storageBytes === 'number') {
    const total = storageBytes(app, p.organizationId, true) + (before ? app.identity.orgs.trashedFileBytes(p.id) : 0)
    if (total > quotas.storageBytes) out.push('The organization uses more storage than its quota with this project: uploads are refused until there is room')
  }
  if (typeof quotas.members === 'number' && app.identity.orgs.memberCount(p.organizationId) > quotas.members) out.push('The organization has more members than its quota with this project: nobody else can be invited until there is room')
  if (p.archivedAt) out.push('The project was archived when it was deleted: it is archived again (read-only)')
  return out
}

// ---------------------------------------------------------------------------------------------------------- for good

export interface PurgeOptions {
  actor: Actor
  /** Delete the project's snapshots too, wherever the project reaches them; without it they stay where they are. */
  snapshots?: boolean
  /** The caller may delete the backups the organization keeps (default: yes, only its administrators get here). */
  organizationAdmin?: boolean
}

/**
 * Delete a project of the trash for good. Safe to run again after it was interrupted: every step also works when it was
 * done before, and the project's row goes last. The snapshots a person wants gone go first: when their storage does not
 * answer, nothing else was touched and the project can still be restored. What stays is written down in the step that
 * begins the deletion (src/backups/kept.ts).
 */
export async function purgeProject(app: App, id: string, o: PurgeOptions): Promise<{ id: string; name: string; keptSnapshots: SnapshotPlace[] }> {
  return holdingProject(app, id, async (mine) => {
    trashed(app, id)
    if (o.snapshots) await deleteSnapshots(app, id, o.organizationAdmin ?? true)
    const { waiting: _, ...r } = await purge(app, id, { ...o, snapshots: false, snapshotsDeleted: o.snapshots }, mine)
    return r
  })
}

/**
 * The deletion itself; the caller holds the project. `snapshots`: there is no trash to go back to, so the snapshots a
 * person wants gone go after the project, and those that cannot be deleted now are tried again every hour (`waiting`).
 */
async function purge(app: App, id: string, o: PurgeOptions & { snapshotsDeleted?: boolean }, mine: () => boolean): Promise<{ id: string; name: string; keptSnapshots: SnapshotPlace[]; waiting: number }> {
  const p = trashed(app, id)
  const keptSnapshots = snapshotPlaces(app, id, o.organizationAdmin ?? true).filter((s) => !o.snapshots || s.stays)
  tx(app.admin.db, () => {
    if (!app.admin.startPurge(id)) throw projectNotFound(id)
    if (!p.unfinished) recordKept(app, p, { requested: o.snapshots, organizationAdmin: o.organizationAdmin })
  })
  await dropProject(app, p)
  if (p.unfinished) return { id, name: p.name, keptSnapshots, waiting: 0 } // nobody ever saw it
  app.activity.record({ action: 'project.deleted', projectId: id, organizationId: p.organizationId, actor: o.actor, target: { type: 'project', id },
    details: { name: p.name, deletedAt: p.deletedAt, ...(keptSnapshots.length ? { keptSnapshots: keptSnapshots.map((s) => ({ targetId: s.targetId, target: s.name, snapshots: s.snapshots, ...(s.path ? { path: s.path } : {}) })) } : {}), ...(o.snapshots || o.snapshotsDeleted ? { snapshotsDeleted: true } : {}) } })
  return { id, name: p.name, keptSnapshots, waiting: o.snapshots ? await removeRequested(app, id, mine) : 0 }
}

/** Everything the server stores for a hidden project, its row last. The caller holds it (holdingProject). */
export async function dropProject(app: App, p: TrashedProject) {
  const id = p.id
  try {
    for (const ds of app.admin.storedDatasets(id)) app.store.dropDataset(ds)
    app.redirects.dropProject(id)
    app.dictionary.dropProject(id)
    dropProjectEmbedSettings(app, id) // the sealed Meta token
    await deleteFiles(app, id)
    app.plugins.dropCachedFiles({ projectId: id }) // TES-1033: rendered share cards
    app.admin.deleteProject(id) // with its rows and the hooks of other modules (app.admin.deletion.project)
  } catch (e) {
    throw new SepareError(502, 'project_delete_unfinished', `Deleting "${p.name}" for good began and could not finish: ${(e as Error).message}`, { hint: 'The server tries again every hour until everything is gone; nothing else to do' })
  }
  forgetCaches(app, id, [])
}

/** The project's files: public and private ones, and those of its deleted assets. */
async function deleteFiles(app: App, id: string) {
  for (const [blobs, prefix] of [[app.blobs, `${id}/`], [app.blobs, `trash/${id}/`], [app.privateBlobs, `private/${id}/`]] as const) {
    for (const f of await blobs.list?.(prefix) ?? []) await blobDelete(blobs, f.key)
  }
}

async function deleteSnapshots(app: App, id: string, organizationAdmin: boolean) {
  const { snapshots, store } = dataops(app)
  const failed: { target: string; error: string }[] = []
  for (const place of snapshotPlaces(app, id, organizationAdmin)) {
    if (place.stays) continue
    try {
      for (const s of store.snapshots(id, place.targetId)) await snapshots.delete(id, s.id, place.targetId, { organizationAdmin })
      await snapshots.prune(id, place.targetId) // the files only these snapshots held
    } catch (e) { failed.push({ target: place.name, error: (e as Error).message }) }
  }
  if (failed.length) {
    throw new SepareError(502, 'snapshots_not_deleted', `The snapshots on ${failed.map((f) => f.target).join(', ')} could not be deleted; the project was not deleted either`, {
      details: { targets: failed }, hint: 'Try again when the target answers, or delete the project and leave the snapshots where they are' })
  }
}

// -------------------------------------------------------------------------------------------------------------- job

/** Delete for good every project whose time in the trash is over, and finish deletions a stopped process left. */
export async function purgeDueProjects(app: App, now = Date.now()): Promise<{ deleted: string[]; failed: string[] }> {
  const days = projectTrashDays(app)
  const deleted: string[] = [], failed: string[] = []
  for (const p of [...app.admin.unfinishedProjects(), ...app.admin.trashedProjects()]) {
    if (!isDue(app, p, days, now)) continue
    try { await purgeProject(app, p.id, { actor: JOB }); deleted.push(p.id) } catch (e) {
      const code = (e as SepareError).code
      if (code === 'project_trash_busy' || code === 'not_found') continue // another process has it, or finished it
      failed.push(p.id)
      console.error(`[separe] deleting the project ${p.id} for good failed, tried again in an hour: ${(e as Error).message}`)
    }
  }
  return { deleted, failed }
}

export function startProjectTrash(app: App) {
  return app.jobs.every('project-trash', { intervalMs: 3600_000, firstMs: 90_000, run: () => purgeDueProjects(app) })
}
