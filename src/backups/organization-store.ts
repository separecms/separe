// TES-925: persistence of the organization backup policy (103_organization_backups.sql): the policy, its targets and the
// state of each project. Portable SQL only (SQLite and the Postgres adapter). The rules are in ./organization.ts.
import type { DatabaseSync } from 'node:sqlite'
import { newId, nowIso } from '../lib/ids.ts'
import { notInTrash } from '../store/live-projects.ts'
import { tx } from '../store/sqlite/db.ts'
import type { Retention } from '../dataops/retention.ts'
import type { TargetRecord } from '../dataops/targets/index.ts'

type Row = Record<string, any>

export interface LeftOut { projectId: string; reason: string }

export interface PolicyRow {
  organizationId: string
  enabled: boolean
  cron: string
  /** "local" (each project's own store on the server disk) or ids of organization targets. */
  targets: string[]
  retention: Retention
  leftOut: LeftOut[]
  lastAlertAt: string | null
  updatedAt: string
  updatedBy: string | null
}

export interface StateRow {
  projectId: string
  organizationId: string
  /** When the policy began to cover the project. */
  since: string
  nextRunAt: string | null
  lastRunAt: string | null
  lastStatus: 'ok' | 'error' | null
  lastError: string | null
  lastSnapshotId: string | null
  lastSuccessAt: string | null
  /** The administrators were told about the current failure (cleared by the next success). */
  alertedAt: string | null
}

const toPolicy = (r: Row): PolicyRow => ({
  organizationId: r.organization_id, enabled: !!Number(r.enabled), cron: r.cron, targets: JSON.parse(r.targets), retention: JSON.parse(r.retention), leftOut: JSON.parse(r.left_out),
  lastAlertAt: r.last_alert_at ?? null, updatedAt: r.updated_at, updatedBy: r.updated_by ?? null,
})
/** The record of an organization target. `projectId` holds the organization's id: a tenant's directory on this server is <root>/<that id>. */
const toTarget = (r: Row): TargetRecord => ({
  id: r.id, projectId: r.organization_id, name: r.name, kind: r.kind, config: JSON.parse(r.config), secrets: JSON.parse(r.secrets), encrypt: !!Number(r.encrypt), organization: true,
  createdAt: r.created_at, updatedAt: r.updated_at, lastTest: r.last_test ? JSON.parse(r.last_test) : null,
})
const toState = (r: Row): StateRow => ({
  projectId: r.project_id, organizationId: r.organization_id, since: r.since, nextRunAt: r.next_run_at ?? null, lastRunAt: r.last_run_at ?? null, lastStatus: r.last_status ?? null,
  lastError: r.last_error ?? null, lastSnapshotId: r.last_snapshot_id ?? null, lastSuccessAt: r.last_success_at ?? null, alertedAt: r.alerted_at ?? null,
})

export class OrganizationBackupStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }
  #get(sql: string, ...p: any[]) { return this.db.prepare(sql).get(...p) as Row | undefined }
  #all(sql: string, ...p: any[]) { return this.db.prepare(sql).all(...p) as Row[] }
  #run(sql: string, ...p: any[]) { return this.db.prepare(sql).run(...p) }

  // policy
  policy(organizationId: string): PolicyRow | undefined { const r = this.#get('SELECT * FROM organization_backup_policies WHERE organization_id = ?', organizationId); return r && toPolicy(r) }
  policies(): PolicyRow[] { return this.#all('SELECT * FROM organization_backup_policies ORDER BY organization_id').map(toPolicy) }
  /** Saves the policy. `reschedule`: the slots of its projects are computed again (the schedule changed, or it was turned on). */
  savePolicy(p: Omit<PolicyRow, 'lastAlertAt' | 'updatedAt'>, opts: { reschedule: boolean }) {
    const now = nowIso()
    tx(this.db, () => {
      this.#run(`INSERT INTO organization_backup_policies (organization_id, enabled, cron, targets, retention, left_out, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (organization_id) DO UPDATE SET enabled = excluded.enabled, cron = excluded.cron, targets = excluded.targets, retention = excluded.retention, left_out = excluded.left_out,
          updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        p.organizationId, p.enabled ? 1 : 0, p.cron, JSON.stringify(p.targets), JSON.stringify(p.retention), JSON.stringify(p.leftOut), now, now, p.updatedBy)
      if (!p.enabled) this.#run('DELETE FROM organization_backup_state WHERE organization_id = ?', p.organizationId)
      else if (opts.reschedule) this.#run('UPDATE organization_backup_state SET next_run_at = NULL WHERE organization_id = ?', p.organizationId)
    })
  }
  /** One process sends an alert: true for the one that moved `last_alert_at` from what it read. */
  claimAlert(organizationId: string, seen: string | null, at: string): boolean {
    const r = seen === null ? this.#run('UPDATE organization_backup_policies SET last_alert_at = ? WHERE organization_id = ? AND last_alert_at IS NULL', at, organizationId)
      : this.#run('UPDATE organization_backup_policies SET last_alert_at = ? WHERE organization_id = ? AND last_alert_at = ?', at, organizationId, seen)
    return Number(r.changes) === 1
  }

  // targets
  targets(organizationId: string): TargetRecord[] { return this.#all('SELECT * FROM organization_backup_targets WHERE organization_id = ? ORDER BY created_at, id', organizationId).map(toTarget) }
  target(organizationId: string, idOrName: string): TargetRecord | undefined {
    const r = this.#get('SELECT * FROM organization_backup_targets WHERE organization_id = ? AND (id = ? OR name = ?)', organizationId, idOrName, idOrName)
    return r && toTarget(r)
  }
  /** The target with this id, whichever organization owns it (its `projectId` is the owner). */
  targetById(id: string): TargetRecord | undefined { const r = this.#get('SELECT * FROM organization_backup_targets WHERE id = ?', id); return r && toTarget(r) }
  kinds(): string[] { return this.#all('SELECT DISTINCT kind FROM organization_backup_targets').map((r) => String(r.kind)) }
  createTarget(t: { organizationId: string; name: string; kind: string; config: object; secrets: object; encrypt: boolean }): TargetRecord {
    const id = newId('obt'); const now = nowIso()
    this.#run('INSERT INTO organization_backup_targets (id, organization_id, name, kind, config, secrets, encrypt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, t.organizationId, t.name, t.kind, JSON.stringify(t.config), JSON.stringify(t.secrets), t.encrypt ? 1 : 0, now, now)
    return this.target(t.organizationId, id)!
  }
  updateTarget(organizationId: string, id: string, t: { name: string; config: object; secrets: object; encrypt: boolean }) {
    this.#run('UPDATE organization_backup_targets SET name = ?, config = ?, secrets = ?, encrypt = ?, updated_at = ? WHERE organization_id = ? AND id = ?',
      t.name, JSON.stringify(t.config), JSON.stringify(t.secrets), t.encrypt ? 1 : 0, nowIso(), organizationId, id)
  }
  setTargetTest(organizationId: string, id: string, result: { ok: boolean; message: string }) {
    this.#run('UPDATE organization_backup_targets SET last_test = ? WHERE organization_id = ? AND id = ?', JSON.stringify({ ...result, at: nowIso() }), organizationId, id)
  }
  /** The target and the index of the snapshots on it, whichever project they belong to. The files stay where they are. */
  deleteTarget(organizationId: string, id: string) {
    tx(this.db, () => {
      this.#run('DELETE FROM organization_backup_targets WHERE organization_id = ? AND id = ?', organizationId, id)
      this.#run('DELETE FROM snapshots WHERE target_id = ?', id)
    })
  }

  // state per project
  /** Without the projects in the trash: they keep their row for a restore, and nothing is due for them. */
  states(organizationId?: string): StateRow[] {
    return (organizationId ? this.#all(`SELECT * FROM organization_backup_state WHERE organization_id = ? AND ${notInTrash()}`, organizationId) : this.#all(`SELECT * FROM organization_backup_state WHERE ${notInTrash()}`)).map(toState)
  }
  state(projectId: string): StateRow | undefined { const r = this.#get('SELECT * FROM organization_backup_state WHERE project_id = ?', projectId); return r && toState(r) }
  /** The project is covered from now on by this organization's policy (a row of the organization it left is replaced). */
  cover(projectId: string, organizationId: string, nextRunAt: string) {
    this.#run(`INSERT INTO organization_backup_state (project_id, organization_id, since, next_run_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (project_id) DO UPDATE SET organization_id = excluded.organization_id, since = excluded.since, next_run_at = excluded.next_run_at,
        last_run_at = NULL, last_status = NULL, last_error = NULL, last_snapshot_id = NULL, last_success_at = NULL, alerted_at = NULL`, projectId, organizationId, nowIso(), nextRunAt)
  }
  uncover(projectId: string) { this.#run('DELETE FROM organization_backup_state WHERE project_id = ?', projectId) }
  setNextRun(projectId: string, nextRunAt: string | null) { this.#run('UPDATE organization_backup_state SET next_run_at = ? WHERE project_id = ?', nextRunAt, projectId) }
  setAlerted(projectId: string, at: string) { this.#run('UPDATE organization_backup_state SET alerted_at = ? WHERE project_id = ?', at, projectId) }
  /** `snapshotId`: the newest snapshot it stored, also when another target failed. */
  recordRun(projectId: string, r: { status: 'ok' | 'error'; error?: string | null; snapshotId?: string | null; nextRunAt: string | null }) {
    const now = nowIso()
    this.#run(`UPDATE organization_backup_state SET last_run_at = ?, last_status = ?, last_error = ?, last_snapshot_id = COALESCE(?, last_snapshot_id), last_success_at = COALESCE(?, last_success_at),
      next_run_at = ?, alerted_at = CASE WHEN ? = 'ok' THEN NULL ELSE alerted_at END WHERE project_id = ?`,
      now, r.status, r.error ?? null, r.snapshotId ?? null, r.snapshotId ? now : null, r.nextRunAt, r.status, projectId)
  }
}
