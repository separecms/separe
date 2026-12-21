// TES-736: a snapshot as people and agents read it, next to its index row: who made it (a person, a token, a schedule
// or the server), its schedule, and for a safety snapshot taken before a restore, the snapshot that was restored.
// The list route, the inspect route and the MCP tools answer with these fields.
import type { App } from '../server/context.ts'
import { RunStore } from '../backups/store.ts'
import type { DataOpsStore, SnapshotRow } from './store.ts'
import { SepareError } from '../lib/errors.ts'
import { SNAPSHOT_KINDS, type SnapshotKind } from './snapshots.ts'
import { ORGANIZATION_SCHEDULE, ORGANIZATION_SCHEDULE_NAME, organizationBackups } from '../backups/organization.ts' // TES-925

export interface SnapshotCreator {
  /** user: a person; token: an API token; schedule: a backup schedule; system: the server itself (safety snapshots and other operations). */
  kind: 'user' | 'token' | 'schedule' | 'system'
  /** The user, token or schedule id (null when the server made it, or when only a name is known). */
  id: string | null
  name: string
}

export interface SnapshotView {
  createdBy: SnapshotCreator | null
  schedule: { id: string; name: string | null; exists: boolean } | null
  /** A safety snapshot taken before a restore: the snapshot that was restored (createdAt from its id when it is gone). */
  restoreOf: { id: string; createdAt: string | null; label: string | null; targetId: string | null; exists: boolean } | null
}

/** The label a restore gives its safety snapshot (SnapshotService#restore). */
const RESTORE_LABEL = /^before restore of ([0-9]{8}T[0-9]{6,9}Z-[a-f0-9]{6})$/

/** The moment in a snapshot id (20261202T072124404Z-a6a6f9 → 2026-12-02T07:21:24.404Z), or null. */
export function snapshotIdTime(id: string): string | null {
  const m = /^([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{0,3})Z-/.exec(id)
  if (!m) return null
  const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.${(m[7] || '0').padEnd(3, '0')}Z`)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

/** The id of the snapshot a safety snapshot was taken before restoring, from its label. */
export const restoredSnapshotId = (label: string): string | null => RESTORE_LABEL.exec(label)?.[1] ?? null

/** The views of some index rows (one query for the runs of older rows that do not record who made them). */
export function snapshotViews(app: App, store: DataOpsStore, projectId: string, rows: SnapshotRow[]): SnapshotView[] {
  const older = rows.filter((r) => !r.summary.by && !r.scheduleId && r.kind === 'manual').map((r) => r.id)
  let actors = new Map<string, string>()
  if (older.length) { try { actors = new RunStore(app.admin.db).snapshotActors(projectId, older) } catch { /* the history only */ } }
  const schedules = new Map<string, { name: string }>(store.schedules(projectId).map((s) => [s.id, s]))
  if (rows.some((r) => r.scheduleId === ORGANIZATION_SCHEDULE) && organizationBackups(app).policyFor(projectId)) schedules.set(ORGANIZATION_SCHEDULE, { name: ORGANIZATION_SCHEDULE_NAME })
  const person = (id: string, fallback: string): SnapshotCreator => {
    const u = app.admin.userById(id)
    return { kind: 'user', id, name: u ? u.name || u.email : fallback }
  }
  return rows.map((r) => {
    const by = r.summary.by
    const sched = r.scheduleId ? schedules.get(r.scheduleId) : undefined
    let createdBy: SnapshotCreator | null = null
    if (by?.kind === 'user') createdBy = person(by.id, by.label)
    else if (by?.kind === 'token') createdBy = { kind: 'token', id: by.id, name: by.label }
    else if (r.scheduleId || r.kind === 'scheduled') createdBy = { kind: 'schedule', id: r.scheduleId, name: sched?.name ?? (r.label || 'A schedule') }
    else if (by || r.kind !== 'manual') createdBy = { kind: 'system', id: null, name: 'Server' }
    else {
      const actor = actors.get(r.id)
      if (actor?.startsWith('token:')) createdBy = { kind: 'token', id: null, name: actor.slice(6) }
      else if (actor?.includes('@')) { const u = app.admin.userByEmail(actor.toLowerCase()); createdBy = u ? person(u.id, actor) : { kind: 'user', id: null, name: actor } }
    }
    const ref = r.kind === 'safety' ? restoredSnapshotId(r.label) : null
    const refRow = ref ? store.snapshot(projectId, ref) : undefined
    return {
      createdBy,
      schedule: r.scheduleId ? { id: r.scheduleId, name: sched?.name ?? null, exists: !!sched } : null,
      restoreOf: ref ? { id: ref, createdAt: refRow?.createdAt ?? snapshotIdTime(ref), label: refRow?.label || null, targetId: refRow?.targetId ?? null, exists: !!refRow } : null,
    }
  })
}

/** Rows with their views. */
export function withView<T extends SnapshotRow>(app: App, store: DataOpsStore, projectId: string, rows: T[]): (T & SnapshotView)[] {
  const views = snapshotViews(app, store, projectId, rows)
  return rows.map((r, i) => ({ ...r, ...views[i] }))
}

/** TES-736: `?kind=` of the snapshot list: one kind or a comma list. */
export function snapshotKinds(v: unknown): SnapshotKind[] | null {
  if (v === undefined || v === null || v === '') return null
  const list = String(v).split(',').map((s) => s.trim()).filter(Boolean)
  const bad = list.filter((k) => !(SNAPSHOT_KINDS as readonly string[]).includes(k))
  if (bad.length || !list.length) throw new SepareError(400, 'bad_request', `Unknown snapshot kind: ${bad.join(', ') || String(v)}`, { details: { kind: v }, hint: `kind is one or more of ${SNAPSHOT_KINDS.join(', ')}, separated by commas` })
  return list as SnapshotKind[]
}
