// TES-925: persistence of the snapshots kept after their project was deleted for good (131_kept_snapshots.sql). Portable
// SQL only (SQLite and the Postgres adapter). The rules are in ./kept.ts.
import type { DatabaseSync } from 'node:sqlite'
import { nowIso } from '../lib/ids.ts'
import type { SnapshotSummary } from '../dataops/store.ts'
import type { TargetRecord } from '../dataops/targets/index.ts'

type Row = Record<string, any>

export interface KeptRow {
  projectId: string
  targetId: string
  id: string
  /** Who sees it and may delete it; null: nothing says it, only instance admins. */
  organizationId: string | null
  /** The project had left this organization, which still owns the target. */
  moved: boolean
  projectName: string
  projectDeletedAt: string | null
  targetName: string
  targetKind: string
  ownTarget: TargetRecord | null
  kind: string
  label: string
  createdAt: string
  summary: Partial<SnapshotSummary>
  expiresAt: string | null
  requestedAt: string | null
  removedAt: string | null
  checkedAt: string | null
  error: string | null
}
export type NewKept = Omit<KeptRow, 'removedAt' | 'checkedAt' | 'error'>
export type KeptKey = Pick<KeptRow, 'projectId' | 'targetId' | 'id'>

const toKept = (r: Row): KeptRow => ({
  projectId: r.project_id, targetId: r.target_id, id: r.id, organizationId: r.organization_id ?? null, moved: !!Number(r.moved), projectName: r.project_name, projectDeletedAt: r.project_deleted_at ?? null,
  targetName: r.target_name, targetKind: r.target_kind, ownTarget: r.own_target ? JSON.parse(r.own_target) : null, kind: r.kind, label: r.label, createdAt: r.created_at, summary: JSON.parse(r.summary),
  expiresAt: r.expires_at ?? null, requestedAt: r.requested_at ?? null, removedAt: r.removed_at ?? null, checkedAt: r.checked_at ?? null, error: r.error ?? null,
})
const ONE = 'project_id = ? AND target_id = ? AND id = ?'
const ORDER = 'ORDER BY project_id, target_id, created_at DESC, id DESC'

export class KeptStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }
  #all(sql: string, ...p: any[]) { return (this.db.prepare(sql).all(...p) as Row[]).map(toKept) }
  #run(sql: string, ...p: any[]) { return this.db.prepare(sql).run(...p) }

  /** Every row, or those of an organization. */
  list(organizationId?: string): KeptRow[] {
    return organizationId === undefined ? this.#all(`SELECT * FROM kept_snapshots ${ORDER}`) : this.#all(`SELECT * FROM kept_snapshots WHERE organization_id = ? ${ORDER}`, organizationId)
  }
  ofProject(projectId: string): KeptRow[] { return this.#all(`SELECT * FROM kept_snapshots WHERE project_id = ? ${ORDER}`, projectId) }

  /** Records a snapshot. One that is recorded stays as it is, so an interrupted deletion can run again. */
  add(k: NewKept) {
    this.#run(`INSERT INTO kept_snapshots (project_id, target_id, id, organization_id, moved, project_name, project_deleted_at, target_name, target_kind, own_target, kind, label, created_at, summary, expires_at, requested_at, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, target_id, id) DO NOTHING`,
      k.projectId, k.targetId, k.id, k.organizationId, k.moved ? 1 : 0, k.projectName, k.projectDeletedAt, k.targetName, k.targetKind, k.ownTarget ? JSON.stringify(k.ownTarget) : null,
      k.kind, k.label, k.createdAt, JSON.stringify(k.summary), k.expiresAt, k.requestedAt, nowIso())
  }
  request(k: KeptKey) { this.#run(`UPDATE kept_snapshots SET requested_at = COALESCE(requested_at, ?) WHERE ${ONE}`, nowIso(), k.projectId, k.targetId, k.id) }
  removed(k: KeptKey) { this.#run(`UPDATE kept_snapshots SET removed_at = COALESCE(removed_at, ?) WHERE ${ONE}`, nowIso(), k.projectId, k.targetId, k.id) }
  /** What the server saw when it looked or tried; `error` null: all was well. */
  checked(k: KeptKey, error: string | null) { this.#run(`UPDATE kept_snapshots SET checked_at = ?, error = ? WHERE ${ONE}`, nowIso(), error ? error.slice(0, 500) : null, k.projectId, k.targetId, k.id) }
  drop(k: KeptKey) { this.#run(`DELETE FROM kept_snapshots WHERE ${ONE}`, k.projectId, k.targetId, k.id) }
}
