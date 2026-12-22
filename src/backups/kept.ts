// TES-925: the snapshots that stay when their project is deleted for good. A project's index of snapshots goes with it, so
// each snapshot that stays gets a row of its own (kept_snapshots) in the step that begins the final deletion.
//
//   - A row has the date it goes: when the retention that applied to the snapshot would have removed it, had the backups
//     gone on (retentionEnds). The time in the trash does not count: nothing was removed then. A snapshot no retention
//     applies to (made by hand, or its schedule was off) has no date; a person deletes it.
//   - The hourly job deletes what is due, and what a person asked for and could not be done at once.
//   - Only what a row names is deleted, on the target and under the prefix the server's own records give the project, and
//     never while a project with this id is stored. Everything happens under the project's lease (holdingProject), so two
//     processes, or a person and the job, do not meet.
//   - A row goes only when its files were deleted, or when a person takes it off the list. A target that is gone or does
//     not answer, and a snapshot that is not found, are shown and keep the row.
//   - The snapshots of projects that were deleted before there were rows are looked for once (adoptEarlier).
import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { App } from '../server/context.ts'
import type { ActivityInput } from '../activity/log.ts'
import type { TrashedProject } from '../store/sqlite/admin-store.ts'
import type { BackupTarget } from '../dataops/targets/types.ts'
import type { TargetRecord } from '../dataops/targets/index.ts'
import { SepareError, badRequest, notFound } from '../lib/errors.ts'
import { PROJECT_ID } from '../lib/names.ts'
import { tx } from '../store/sqlite/db.ts'
import { SERVER_RESTORED_KEY } from '../store/live-projects.ts'
import { retentionEnds, type Retention } from '../dataops/retention.ts'
import { dataops } from '../dataops/service.ts'
import { isSnapshotId } from '../dataops/snapshots.ts'
import { snapshotIdTime } from '../dataops/snapshot-view.ts'
import type { SnapshotRow } from '../dataops/store.ts'
import { holdingProject, snapshotPlaces } from '../projects/trash.ts'
import { ORGANIZATION_SCHEDULE, covers, organizationBackups } from './organization.ts'
import { projectPolicy } from './policy.ts'
import { KeptStore, type KeptRow } from './kept-store.ts'
import { RunStore } from './store.ts'

const DAY = 864e5
const RESTORE_GRACE_DAYS = 7
const NOT_FOUND = 'The snapshot was not found on the target'
const ADOPTED_KEY = 'kept_snapshots.adopted'
const JOB = { kind: 'system', id: 'kept-snapshots', label: 'Kept snapshots' } as ActivityInput['actor']
const LOCAL_NAME = 'Server disk'

export const keptStore = (app: App) => new KeptStore(app.admin.db)

// ----------------------------------------------------------------------------------------------------------- record

/** The retention that removes a project's snapshots of this schedule on this target, or null when nothing does. */
function retentionOf(app: App, p: TrashedProject, targetId: string, scheduleId: string | null): { retention: Retention; cron: string } | null {
  if (!scheduleId || projectPolicy(app, p.id)) return null
  const policy = organizationBackups(app).store.policy(p.organizationId)
  const covered = !!policy && covers(policy, p.id)
  if (scheduleId === ORGANIZATION_SCHEDULE) return covered && policy.targets.includes(targetId) ? policy : null
  const s = covered ? undefined : dataops(app).store.schedule(p.id, scheduleId)
  return s?.enabled && s.targetId === targetId ? s : null
}

/**
 * Writes the rows of a project whose final deletion begins; in the same transaction. `requested`: a person wants the
 * snapshots gone too (those the project reaches, as snapshotPlaces says), and they are deleted after the project.
 */
export function recordKept(app: App, p: TrashedProject, o: { requested?: boolean; organizationAdmin?: boolean; now?: number } = {}) {
  const now = o.now ?? Date.now()
  const store = keptStore(app), { store: index, snapshots } = dataops(app), organizations = organizationBackups(app).store
  const places = new Map(snapshotPlaces(app, p.id, o.organizationAdmin ?? true).map((x) => [x.targetId, x]))
  const trashed = Date.parse(p.deletedAt)
  const groups = new Map<string, SnapshotRow[]>()
  for (const s of index.snapshots(p.id)) { const k = `${s.targetId}/${s.scheduleId ?? ''}`; groups.set(k, [...groups.get(k) ?? [], s]) }
  for (const rows of groups.values()) {
    const { targetId, scheduleId } = rows[0]
    const place = places.get(targetId)!
    let rec: TargetRecord | undefined
    try { rec = snapshots.targetRecord(p.id, targetId) } catch { /* the target was deleted, or the project left its organization */ }
    const former = rec ? undefined : organizations.targetById(targetId)
    const own = !!rec && !rec.builtin && !rec.organization
    const requested = !!o.requested && !place.stays
    // The project's own target goes with it: its files stay where they are unless their delete was asked for.
    const r = own || !rec ? null : retentionOf(app, p, targetId, scheduleId)
    const ends = r ? retentionEnds(rows, r.retention, r.cron, new Date(trashed)) : null
    for (const s of rows) {
      const end = ends?.get(s.id)
      store.add({
        projectId: p.id, targetId, id: s.id, organizationId: former?.projectId ?? p.organizationId, moved: !!former,
        projectName: former ? p.id : p.name, // its new organization's name for it is not the old one's to see
        projectDeletedAt: new Date(now).toISOString(), targetName: targetId === 'local' ? LOCAL_NAME : rec?.name ?? former?.name ?? targetId, targetKind: rec?.kind ?? former?.kind ?? 'unknown',
        ownTarget: own && requested ? rec! : null, kind: s.kind, label: s.label, createdAt: s.createdAt, summary: s.summary,
        expiresAt: end ? new Date(Date.parse(end) + Math.max(0, now - trashed)).toISOString() : null, requestedAt: requested ? new Date(now).toISOString() : null,
      })
    }
  }
}

// ------------------------------------------------------------------------------------------------------------ target

/** The target a row's files are on, by the server's own records; undefined when the server has it no more. */
function recordOf(app: App, k: KeptRow): TargetRecord | undefined {
  if (k.targetId === 'local') return dataops(app).snapshots.targetRecord(k.projectId, 'local')
  if (k.ownTarget) return k.ownTarget
  const t = organizationBackups(app).store.targetById(k.targetId)
  return t && t.projectId === k.organizationId ? t : undefined
}

/** This server will not touch one project's files; any other error is the target's, and holds for every project on it. */
class Refused extends Error {}

/** The project's part of the target. Refused when a project with this id is stored: the files are its own then. */
function open(app: App, k: KeptRow): BackupTarget {
  if (!PROJECT_ID.test(k.projectId)) throw new Refused('The record names no project')
  if (app.admin.storedProjects().some((p) => p.id === k.projectId)) throw new Refused('A project with this id exists again: its snapshots are not touched')
  const rec = recordOf(app, k)
  if (!rec) throw new Refused(`The target "${k.targetName}" is not on this server any more`)
  return partOf(app, rec, k.projectId)
}

/** A folder that is not there lists as empty, which would read as "nothing is stored": an unmounted disk is an error here. */
function partOf(app: App, rec: TargetRecord, projectId: string): BackupTarget {
  if (rec.kind === 'local' && !rec.builtin && !statSync(String(rec.config.path), { throwIfNoEntry: false })?.isDirectory()) throw new Error(`The directory of "${rec.name}" is not there. Is the disk mounted?`)
  return dataops(app).snapshots.part(rec, projectId)
}

const byTarget = (rows: KeptRow[]): KeptRow[][] => {
  const out = new Map<string, KeptRow[]>()
  for (const r of rows) out.set(r.targetId, [...out.get(r.targetId) ?? [], r])
  return [...out.values()]
}

/** Deletes snapshots of one project on one target, then the files only they used. The caller holds the project. */
async function remove(app: App, rows: KeptRow[], mine: () => boolean): Promise<{ deleted: number; error: string | null; targetFailed?: boolean }> {
  const store = keptStore(app), { snapshots } = dataops(app), runs = new RunStore(app.admin.db)
  try {
    const target = open(app, rows[0])
    const done: KeptRow[] = []
    for (const k of rows) {
      if (!mine()) throw new Refused('Another process works on these snapshots')
      if (!isSnapshotId(k.id)) store.checked(k, 'The record names no snapshot')
      else if (await snapshots.removeFiles(target, k.id)) { store.removed(k); done.push(k) }
      else if (k.removedAt) done.push(k) // only the prune is left
      else store.checked(k, NOT_FOUND) // an unmounted disk, or another bucket behind the same target: nothing says that it is gone
    }
    if (done.length) {
      await snapshots.pruneTarget(target)
      tx(app.admin.db, () => { for (const k of done) { store.drop(k); runs.markSnapshotDeleted(k.projectId, k.targetId, k.id) } })
    }
    return { deleted: done.length, error: done.length < rows.length ? NOT_FOUND : null }
  } catch (e) {
    const error = (e as Error).message
    for (const k of rows) store.checked(k, error)
    return { deleted: 0, error, targetFailed: !(e instanceof Refused) }
  }
}

const recordDeleted = (app: App, k: KeptRow, actor: ActivityInput['actor'], d: { snapshots: number; targets: string[]; forgotten?: true }) =>
  app.activity.record({ action: 'organization.backup.kept_deleted', ...(k.organizationId && app.identity.orgs.get(k.organizationId) ? { organizationId: k.organizationId } : {}), actor, target: { type: 'project', id: k.projectId }, details: { name: k.projectName, ...d } })

// --------------------------------------------------------------------------------------------------------------- job

/** When it goes by itself. After a server restore nothing goes for a week, as in the trash of projects. */
function goesAt(app: App, k: KeptRow): string | null {
  if (!k.expiresAt) return null
  const restored = Date.parse(app.admin.settings.get<string>(SERVER_RESTORED_KEY) ?? '')
  return Number.isNaN(restored) ? k.expiresAt : new Date(Math.max(Date.parse(k.expiresAt), restored + RESTORE_GRACE_DAYS * DAY)).toISOString()
}

/**
 * One pass of the hourly job: deletes what is due or was asked for, and looks once a day whether the other snapshots are
 * still where the rows say. A target that fails is not asked again in the same pass.
 */
export async function keepKept(app: App, now = Date.now()): Promise<{ deleted: number; failed: string[] }> {
  await adoptEarlier(app, now)
  const store = keptStore(app)
  const iso = new Date(now).toISOString()
  const due = (k: KeptRow) => !!k.requestedAt || (goesAt(app, k) ?? '9') <= iso
  const stale = (k: KeptRow) => !k.checkedAt || Date.parse(k.checkedAt) < now - DAY
  const down = new Map<string, string>()
  const failed = new Set<string>()
  let deleted = 0
  for (const projectId of new Set(store.list().filter((k) => recordOf(app, k) && (due(k) || stale(k))).map((k) => k.projectId))) {
    try {
      await holdingProject(app, projectId, async (mine) => {
        const targets: string[] = []
        let n = 0, first: KeptRow | undefined
        for (const rows of byTarget(store.ofProject(projectId).filter((k) => recordOf(app, k)))) {
          const { targetId } = rows[0]
          const gone = rows.filter(due), rest = rows.filter((k) => !due(k) && stale(k))
          const before = down.get(targetId)
          if (before !== undefined) { for (const k of [...gone, ...rest]) store.checked(k, before); if (gone.length) failed.add(projectId); continue }
          if (gone.length) {
            const r = await remove(app, gone, mine)
            if (r.deleted) { n += r.deleted; targets.push(rows[0].targetName); first ??= rows[0] }
            if (r.error) { failed.add(projectId); if (r.targetFailed) { down.set(targetId, r.error); for (const k of rest) store.checked(k, r.error); continue } }
          }
          if (rest.length) {
            try {
              const there = new Set((await open(app, rest[0]).list('snapshots/')).map((i) => /^snapshots\/([^/]+)\/manifest\.json$/.exec(i.key)?.[1]))
              for (const k of rest) store.checked(k, there.has(k.id) ? null : NOT_FOUND)
            } catch (e) { if (!(e instanceof Refused)) down.set(targetId, (e as Error).message); for (const k of rest) store.checked(k, (e as Error).message) }
          }
        }
        if (first) recordDeleted(app, first, JOB, { snapshots: n, targets })
        deleted += n
      })
    } catch (e) {
      if ((e as SepareError).code !== 'project_trash_busy') throw e // another process, or a person, has it
    }
  }
  if (failed.size) console.warn(`[separe] kept snapshots of ${failed.size} deleted project${failed.size === 1 ? '' : 's'} could not be deleted, tried again in an hour: ${[...failed].join(', ')}`)
  return { deleted, failed: [...failed] }
}

export function startKeptSnapshots(app: App) {
  return app.jobs.every('kept-snapshots', { intervalMs: 3600_000, firstMs: 150_000, run: () => keepKept(app) })
}

// ------------------------------------------------------------------------------------------------------- by a person

export interface KeptTarget {
  targetId: string; name: string; kind: string
  /** Where the files are on it, as far as the server gives the place. */
  path?: string
  /** gone: the server has the target no more. failing: it did not answer. missing: not every snapshot was found there. */
  state: 'ok' | 'gone' | 'failing' | 'missing'
  error: string | null
  checkedAt: string | null
  snapshots: { id: string; createdAt: string; kind: string; label: string; bytes: number; /** null: when a person deletes it. */ goesAt: string | null; /** Its delete was asked for and is tried every hour. */ requested: boolean; error: string | null }[]
  bytes: number
}
export interface KeptProject {
  projectId: string; name: string; organization: { id: string; name: string } | null; deletedAt: string | null
  snapshots: number; bytes: number; oldestAt: string; newestAt: string
  /** The next and the last date a snapshot goes by itself, and how many have none. */
  nextAt: string | null; lastAt: string | null; withoutDate: number
  targets: KeptTarget[]
}

/** The rows an organization sees, or for the instance (`null`) the ones no organization of the server has. */
const inScope = (app: App, organizationId: string | null) => (k: KeptRow) => (organizationId === null ? !k.organizationId || !app.identity.orgs.get(k.organizationId) : k.organizationId === organizationId)

/**
 * What snapshots of one project take on one target. Each holds what it added; when the snapshot that brought a file is
 * gone, the others still use it, so it is at least the largest of them in full.
 */
const stored = (rows: KeptRow[]) => Math.max(rows.reduce((n, k) => n + (Number(k.summary.bytes) || 0), 0), ...rows.map((k) => Number(k.summary.totalBytes) || 0))

const targetView = (app: App, rows: KeptRow[]): KeptTarget => {
  const [k] = rows, rec = recordOf(app, k)
  const snapshots = rows.map((s) => ({ id: s.id, createdAt: s.createdAt, kind: s.kind, label: s.label, bytes: Number(s.summary.bytes) || 0, goesAt: rec ? goesAt(app, s) : null, requested: !!s.requestedAt, error: s.error }))
  const failing = rows.find((s) => s.error && s.error !== NOT_FOUND)
  const state = !rec ? 'gone' : failing ? 'failing' : rows.some((s) => s.error) ? 'missing' : 'ok'
  return { targetId: k.targetId, name: rec && k.targetId !== 'local' ? rec.name : k.targetName, kind: k.targetKind, ...(k.targetId === 'local' ? { path: `snapshots/${k.projectId}/` } : k.targetId.startsWith('obt_') ? { path: `projects/${k.projectId}/` } : {}),
    state, error: failing?.error ?? rows.find((s) => s.error)?.error ?? null, checkedAt: rows.map((s) => s.checkedAt).filter((x) => !!x).sort().at(-1) ?? null, snapshots, bytes: stored(rows) }
}

/** The projects whose snapshots are kept, the last deleted first: an organization's, or (undefined) every one. */
export function keptProjects(app: App, organizationId?: string): KeptProject[] {
  const groups = new Map<string, KeptRow[]>()
  for (const k of keptStore(app).list(organizationId)) { const key = `${k.projectId}/${k.organizationId ?? ''}`; groups.set(key, [...groups.get(key) ?? [], k]) }
  return [...groups.values()].map((rows) => {
    const targets = byTarget(rows).map((r) => targetView(app, r))
    const all = targets.flatMap((t) => t.snapshots), made = all.map((s) => s.createdAt).sort(), dates = all.map((s) => s.goesAt).filter((x) => x !== null).sort()
    const org = rows[0].organizationId ? app.identity.orgs.get(rows[0].organizationId) : undefined
    return { projectId: rows[0].projectId, name: rows[0].projectName, organization: org ? { id: org.id, name: org.name } : null, deletedAt: rows[0].projectDeletedAt,
      snapshots: all.length, bytes: targets.reduce((n, t) => n + t.bytes, 0), oldestAt: made[0], newestAt: made.at(-1)!, nextAt: dates[0] ?? null, lastAt: dates.at(-1) ?? null, withoutDate: all.length - dates.length, targets }
  }).sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? '') || a.name.localeCompare(b.name))
}

/** The numbers for an overview. `attention`: projects with a target that is gone or fails, or a snapshot that is missing. */
export function keptSummary(projects: KeptProject[]) {
  return { projects: projects.length, snapshots: projects.reduce((n, p) => n + p.snapshots, 0), bytes: projects.reduce((n, p) => n + p.bytes, 0), attention: projects.filter((p) => p.targets.some((t) => t.state !== 'ok')).length }
}

/** The answer of the routes. `looking`: projects deleted before this record existed are still looked for (a target does not answer). */
export function keptView(app: App, organizationId?: string) {
  const projects = keptProjects(app, organizationId)
  return { summary: keptSummary(projects), looking: app.admin.settings.get<{ done?: boolean }>(ADOPTED_KEY)?.done === false, projects }
}

export interface DeletedKept {
  projectId: string; name: string; dryRun: boolean
  /** Snapshots deleted now (on a dry run: that would be), or taken off the list with `forget`. */
  snapshots: number; bytes: number
  /** What stays: a target that is gone, or one that failed (its delete is tried again every hour). */
  left: { targetId: string; name: string; state: KeptTarget['state']; error: string | null; snapshots: number }[]
}

/**
 * A person deletes kept snapshots before their date, or with `forget` takes those the server cannot delete off the list
 * (their files stay). `organizationId` null: the ones no organization has.
 */
export async function deleteKept(app: App, o: { organizationId: string | null; projectId: string; target?: string; confirm?: string; forget?: boolean; dryRun?: boolean; actor: ActivityInput['actor'] }): Promise<DeletedKept> {
  const store = keptStore(app)
  const rows = () => store.ofProject(o.projectId).filter(inScope(app, o.organizationId)).filter((k) => o.target === undefined || k.targetId === o.target)
  const found = rows()
  if (!found.length) throw notFound(`Kept snapshots of project ${o.projectId}`)
  const name = found[0].projectName
  if (!o.dryRun && o.confirm !== name) throw badRequest('Pass ?confirm=<the name of the project> to delete its snapshots', undefined, 'This cannot be undone')
  const plan = (list: KeptRow[]) => {
    const views = byTarget(list).map((r) => ({ rows: r, view: targetView(app, r) }))
    const mine = views.filter(({ view }) => (o.forget ? view.state !== 'ok' : view.state !== 'gone'))
    // Off the list goes only what the server cannot delete.
    const act = mine.map(({ rows: r, view }) => (o.forget && view.state !== 'gone' ? r.filter((k) => k.error) : r))
    return { act, left: views.filter((v) => !mine.includes(v)).map(({ view }) => ({ targetId: view.targetId, name: view.name, state: view.state, error: view.error, snapshots: view.snapshots.length })) }
  }
  const size = (list: KeptRow[]) => ({ snapshots: list.length, bytes: list.reduce((n, k) => n + (Number(k.summary.bytes) || 0), 0) })
  const nothing = () => new SepareError(409, o.forget ? 'kept_snapshots_deletable' : 'backup_target_gone', o.forget ? 'The server can still delete these snapshots' : 'The server cannot reach the target of these snapshots any more',
    { hint: o.forget ? 'Delete them without forget=true' : 'Delete the files where they are stored, then take the snapshots off the list with forget=true' })
  if (o.dryRun) {
    const { act, left } = plan(found)
    if (!act.length) throw nothing()
    return { projectId: o.projectId, name, dryRun: true, ...size(act.flat()), left }
  }
  return holdingProject(app, o.projectId, async (mine) => {
    const { act, left } = plan(rows())
    if (!act.length) throw nothing()
    const done: KeptRow[] = []
    if (o.forget) {
      const runs = new RunStore(app.admin.db)
      tx(app.admin.db, () => { for (const k of act.flat()) { store.drop(k); runs.markSnapshotDeleted(k.projectId, k.targetId, k.id); done.push(k) } })
    } else {
      for (const k of act.flat()) store.request(k)
      for (const r of act) {
        const { error } = await remove(app, r, mine)
        const still = new Set(store.ofProject(o.projectId).filter((k) => k.targetId === r[0].targetId).map((k) => k.id))
        done.push(...r.filter((k) => !still.has(k.id)))
        const stay = r.filter((k) => still.has(k.id))
        if (stay.length) left.push({ targetId: r[0].targetId, name: r[0].targetName, state: error === NOT_FOUND ? 'missing' : 'failing', error, snapshots: stay.length })
      }
    }
    if (done.length) recordDeleted(app, done[0], o.actor, { snapshots: done.length, targets: [...new Set(done.map((k) => k.targetName))], ...(o.forget ? { forgotten: true } : {}) })
    return { projectId: o.projectId, name, dryRun: false, ...size(done), left }
  })
}

/** Right after a project was deleted for good without a trash: deletes what the person asked for. The job goes on with the rest. */
export async function removeRequested(app: App, projectId: string, mine: () => boolean): Promise<number> {
  const store = keptStore(app)
  for (const rows of byTarget(store.ofProject(projectId).filter((k) => k.requestedAt))) await remove(app, rows, mine)
  return store.ofProject(projectId).filter((k) => k.requestedAt).length
}

/** The kept snapshots an organization can make a new project from: by project, those the server can still read. */
export function restorableKept(app: App, organizationId: string, projectId?: string): KeptRow[] {
  return keptStore(app).list(organizationId).filter((k) => !k.moved && !k.removedAt && !k.requestedAt && (projectId === undefined || k.projectId === projectId) && !!recordOf(app, k))
}

// ------------------------------------------------------------------------------- projects deleted before there were rows

/**
 * Finds the snapshots of projects that were deleted for good before this record existed, once. What counts is what this
 * server wrote down itself: the deletion's activity entry, the history of backups, and its own data folder. Files on a
 * target are looked at only under projects/<id>/ of a target such a record names. The rows get no date: which retention
 * applied is not known any more, so a person deletes them. Not found: snapshots on a project's own target when the entry
 * is gone, and those on organization targets that were deleted. A target that does not answer is asked again for a month.
 */
export async function adoptEarlier(app: App, now = Date.now()): Promise<number> {
  const state = app.admin.settings.get<{ done?: boolean; at?: string; since?: string }>(ADOPTED_KEY)
  if (state?.done || (state?.at && Date.parse(state.at) > now - 3000_000)) return 0
  const store = keptStore(app), { snapshots } = dataops(app), organizations = organizationBackups(app).store
  const stored = new Set(app.admin.storedProjects().map((p) => p.id))
  const made = new RunStore(app.admin.db).madeSnapshots()
  const root = dirname(snapshots.localRoot('x'))
  const folders = existsSync(root) ? readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(root, e.name, 'snapshots'))).map((e) => e.name) : []
  const orgs = app.identity.orgs.list()
  const events = orgs.flatMap((o) => app.activity.store.deletedProjects({ organizationId: o.id })).map((e) => e.projectId)
  const down = new Set<string>()
  let added = 0
  for (const projectId of new Set([...made.map((m) => m.projectId), ...folders, ...events])) {
    if (!projectId || stored.has(projectId) || !PROJECT_ID.test(projectId)) continue
    const event = app.activity.store.deletedProjects({ projectId })[0]
    const kept = (Array.isArray(event?.details?.keptSnapshots) ? event.details.keptSnapshots : []) as { targetId?: string; target?: string }[]
    const name = typeof event?.details?.name === 'string' && event.details.name ? event.details.name : projectId
    const mine = made.filter((m) => m.projectId === projectId)
    const add = (id: string, t: { id: string; name: string; kind: string }, organizationId: string | null, moved: boolean, bytes: number) => {
      if (!isSnapshotId(id)) return
      store.add({ projectId, targetId: t.id, id, organizationId, moved, projectName: moved ? projectId : name, projectDeletedAt: event?.ts ?? null, targetName: t.name, targetKind: t.kind, ownTarget: null,
        kind: 'unknown', label: '', createdAt: snapshotIdTime(id)!, summary: { bytes }, expiresAt: null, requestedAt: null })
      added++
    }
    try {
      await holdingProject(app, projectId, async () => {
        const known = new Set(store.ofProject(projectId).map((k) => k.targetId))
        for (const targetId of new Set(['local', ...mine.map((m) => m.targetId), ...kept.map((k) => k.targetId ?? '')])) {
          if (!targetId || known.has(targetId)) continue
          const shared = targetId === 'local' ? undefined : organizations.targetById(targetId)
          if (targetId !== 'local' && !shared) {
            // Its own target went with it. Only what the deletion's entry names is still there as far as the server knows.
            const was = kept.find((k) => k.targetId === targetId)
            if (was) for (const m of mine) if (m.targetId === targetId) add(m.snapshotId, { id: targetId, name: String(was.target ?? targetId), kind: 'unknown' }, event!.organizationId ?? null, false, 0)
            continue
          }
          const rec = shared ?? snapshots.targetRecord(projectId, 'local')
          if (down.has(targetId)) continue
          try {
            const sizes = new Map<string, number>()
            let files = 0
            for (const i of await partOf(app, rec, projectId).list('')) {
              const id = /^snapshots\/([^/]+)\//.exec(i.key)?.[1]
              if (id) sizes.set(id, (sizes.get(id) ?? 0) + (i.size ?? 0))
              else files += i.size ?? 0
            }
            // The first snapshot on a target brings most of the files the others share.
            ;[...sizes].sort(([a], [b]) => a.localeCompare(b)).forEach(([id, n], i) => add(id, { id: targetId, name: shared?.name ?? LOCAL_NAME, kind: rec.kind }, shared?.projectId ?? event?.organizationId ?? null, !!shared && !!event && event.organizationId !== shared.projectId, n + (i ? 0 : files)))
          } catch (e) { down.add(targetId); console.warn(`[separe] looking for snapshots of deleted projects on ${rec.name} failed: ${(e as Error).message}`) }
        }
      })
    } catch (e) { if ((e as SepareError).code !== 'project_trash_busy') throw e; down.add(projectId) }
  }
  const since = state?.since ?? new Date(now).toISOString()
  app.admin.settings.set(ADOPTED_KEY, { done: !down.size || Date.parse(since) < now - 30 * DAY, at: new Date(now).toISOString(), since })
  return added
}
