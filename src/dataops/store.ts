// Persistence for data ops: backup targets, the snapshot index and schedules (000_baseline.sql).
// Uses the admin database.
import type { DatabaseSync } from 'node:sqlite'
import { newId, nowIso } from '../lib/ids.ts'
import { tx } from '../store/sqlite/db.ts'
import type { TargetRecord } from './targets/index.ts'
import type { Retention } from './retention.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

type Row = Record<string, any>

export interface SnapshotSummary {
  datasets: { name: string; documents: number; drafts: number; assets: number }[]
  schemaVersion: number
  assets: number
  /**
   * What this snapshot added to its target: its packed data and the asset files it uploaded. Files are content-addressed
   * and shared by every snapshot on a target, so a later snapshot adds only its data and its new files.
   */
  bytes: number
  /** TES-736: the full size of what it restores: its packed data and every file it references. Absent in older rows. */
  totalBytes?: number
  /** TES-736: the asset files it uploaded, and those the target already had (absent in older rows). */
  uploadedAssets?: number
  reusedAssets?: number
  /** TES-736: found by a rescan of its target: what it added is not known (`bytes` is then its full size). */
  rescanned?: boolean
  /** TES-736: who made it (DatasetFreeze['by']: a person, a token or the system). Absent for schedules and in older rows. */
  by?: { kind: string; id: string; label: string }
  encrypted: boolean
  missingAssets?: number
}

export interface SnapshotRow { id: string; projectId: string; targetId: string; kind: string; label: string; scheduleId: string | null; createdAt: string; summary: SnapshotSummary }

export interface ScheduleRow {
  id: string; projectId: string; name: string; targetId: string; cron: string; datasets: string[] | null; retention: Retention; enabled: boolean
  lastRunAt: string | null; lastStatus: string | null; lastError: string | null; lastSnapshotId: string | null; nextRunAt: string | null; createdAt: string; updatedAt: string
}

const toTarget = (r: Row): TargetRecord => ({
  id: r.id, projectId: r.project_id, name: r.name, kind: r.kind, config: JSON.parse(r.config), secrets: JSON.parse(r.secrets), encrypt: !!r.encrypt,
  createdAt: r.created_at, updatedAt: r.updated_at, lastTest: r.last_test ? JSON.parse(r.last_test) : null,
})
const toSnap = (r: Row): SnapshotRow => ({ id: r.id, projectId: r.project_id, targetId: r.target_id, kind: r.kind, label: r.label, scheduleId: r.schedule_id, createdAt: r.created_at, summary: JSON.parse(r.summary) })
const toSched = (r: Row): ScheduleRow => ({
  id: r.id, projectId: r.project_id, name: r.name, targetId: r.target_id, cron: r.cron, datasets: r.datasets ? JSON.parse(r.datasets) : null, retention: JSON.parse(r.retention),
  enabled: !!r.enabled, lastRunAt: r.last_run_at, lastStatus: r.last_status, lastError: r.last_error, lastSnapshotId: r.last_snapshot_id, nextRunAt: r.next_run_at,
  createdAt: r.created_at, updatedAt: r.updated_at,
})

export class DataOpsStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }
  #get(sql: string, ...p: any[]) { return this.db.prepare(sql).get(...p) as Row | undefined }
  #all(sql: string, ...p: any[]) { return this.db.prepare(sql).all(...p) as Row[] }
  #run(sql: string, ...p: any[]) { return this.db.prepare(sql).run(...p) }

  // targets
  targets(projectId: string): TargetRecord[] { return this.#all('SELECT * FROM backup_targets WHERE project_id = ? ORDER BY created_at', projectId).map(toTarget) }
  target(projectId: string, idOrName: string): TargetRecord | undefined {
    const r = this.#get('SELECT * FROM backup_targets WHERE project_id = ? AND (id = ? OR name = ?)', projectId, idOrName, idOrName)
    return r && toTarget(r)
  }
  createTarget(t: { projectId: string; name: string; kind: string; config: object; secrets: object; encrypt: boolean }): TargetRecord {
    const id = newId('bkt'); const now = nowIso()
    this.#run('INSERT INTO backup_targets (id,project_id,name,kind,config,secrets,encrypt,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      id, t.projectId, t.name, t.kind, JSON.stringify(t.config), JSON.stringify(t.secrets), t.encrypt ? 1 : 0, now, now)
    return this.target(t.projectId, id)!
  }
  updateTarget(projectId: string, id: string, t: { name: string; config: object; secrets: object; encrypt: boolean }) {
    this.#run('UPDATE backup_targets SET name = ?, config = ?, secrets = ?, encrypt = ?, updated_at = ? WHERE project_id = ? AND id = ?',
      t.name, JSON.stringify(t.config), JSON.stringify(t.secrets), t.encrypt ? 1 : 0, nowIso(), projectId, id)
  }
  setTargetTest(projectId: string, id: string, result: { ok: boolean; message: string }) {
    this.#run('UPDATE backup_targets SET last_test = ? WHERE project_id = ? AND id = ?', JSON.stringify({ ...result, at: nowIso() }), projectId, id)
  }
  /** TES-469: one transaction (a failure part-way left snapshots or schedules of a target that no longer exists). */
  deleteTarget(projectId: string, id: string) {
    tx(this.db, () => {
      this.#run('DELETE FROM backup_targets WHERE project_id = ? AND id = ?', projectId, id)
      this.#run('DELETE FROM snapshots WHERE project_id = ? AND target_id = ?', projectId, id)
      this.#run('DELETE FROM backup_schedules WHERE project_id = ? AND target_id = ?', projectId, id)
    })
  }

  // snapshot index
  snapshots(projectId: string, targetId?: string): SnapshotRow[] {
    return (targetId ? this.#all('SELECT * FROM snapshots WHERE project_id = ? AND target_id = ? ORDER BY created_at DESC, rowid DESC', projectId, targetId)
      : this.#all('SELECT * FROM snapshots WHERE project_id = ? ORDER BY created_at DESC, rowid DESC', projectId)).map(toSnap)
  }
  /** The targets that hold snapshots of the project. */
  snapshotTargets(projectId: string): Set<string> { return new Set(this.#all('SELECT DISTINCT target_id FROM snapshots WHERE project_id = ?', projectId).map((r) => String(r.target_id))) }
  snapshot(projectId: string, id: string, targetId?: string): SnapshotRow | undefined {
    const r = targetId ? this.#get('SELECT * FROM snapshots WHERE project_id = ? AND id = ? AND target_id = ?', projectId, id, targetId)
      : this.#get("SELECT * FROM snapshots WHERE project_id = ? AND id = ? ORDER BY CASE target_id WHEN 'local' THEN 0 ELSE 1 END LIMIT 1", projectId, id)
    return r && toSnap(r)
  }
  upsertSnapshot(s: SnapshotRow) {
    this.#run(`INSERT INTO snapshots (project_id,target_id,id,kind,label,schedule_id,created_at,summary) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT (project_id,target_id,id) DO UPDATE SET kind=excluded.kind, label=excluded.label, summary=excluded.summary`,
      s.projectId, s.targetId, s.id, s.kind, s.label, s.scheduleId, s.createdAt, JSON.stringify(s.summary))
  }
  deleteSnapshot(projectId: string, targetId: string, id: string) { this.#run('DELETE FROM snapshots WHERE project_id = ? AND target_id = ? AND id = ?', projectId, targetId, id) }

  // schedules
  schedules(projectId?: string): ScheduleRow[] {
    return (projectId ? this.#all('SELECT * FROM backup_schedules WHERE project_id = ? ORDER BY created_at', projectId) : this.#all(`SELECT * FROM backup_schedules WHERE ${notInTrash()} ORDER BY created_at`)).map(toSched)
  }
  schedule(projectId: string, id: string): ScheduleRow | undefined { const r = this.#get('SELECT * FROM backup_schedules WHERE project_id = ? AND id = ?', projectId, id); return r && toSched(r) }
  createSchedule(s: { projectId: string; name: string; targetId: string; cron: string; datasets: string[] | null; retention: Retention; enabled: boolean; nextRunAt: string | null }): ScheduleRow {
    const id = newId('bks'); const now = nowIso()
    this.#run('INSERT INTO backup_schedules (id,project_id,name,target_id,cron,datasets,retention,enabled,next_run_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      id, s.projectId, s.name, s.targetId, s.cron, s.datasets ? JSON.stringify(s.datasets) : null, JSON.stringify(s.retention), s.enabled ? 1 : 0, s.nextRunAt, now, now)
    return this.schedule(s.projectId, id)!
  }
  updateSchedule(projectId: string, id: string, s: { name: string; targetId: string; cron: string; datasets: string[] | null; retention: Retention; enabled: boolean; nextRunAt: string | null }) {
    this.#run('UPDATE backup_schedules SET name=?, target_id=?, cron=?, datasets=?, retention=?, enabled=?, next_run_at=?, updated_at=? WHERE project_id=? AND id=?',
      s.name, s.targetId, s.cron, s.datasets ? JSON.stringify(s.datasets) : null, JSON.stringify(s.retention), s.enabled ? 1 : 0, s.nextRunAt, nowIso(), projectId, id)
  }
  recordRun(id: string, r: { status: 'ok' | 'error'; error?: string; snapshotId?: string; nextRunAt: string | null }) {
    this.#run('UPDATE backup_schedules SET last_run_at=?, last_status=?, last_error=?, last_snapshot_id=COALESCE(?, last_snapshot_id), next_run_at=? WHERE id=?',
      nowIso(), r.status, r.error ?? null, r.snapshotId ?? null, r.nextRunAt, id)
  }
  /** TES-430: a due slot of a project whose backups are turned off: only the next run moves. */
  skipRun(id: string, nextRunAt: string | null) { this.#run('UPDATE backup_schedules SET next_run_at = ? WHERE id = ?', nextRunAt, id) }
  deleteSchedule(projectId: string, id: string) { this.#run('DELETE FROM backup_schedules WHERE project_id = ? AND id = ?', projectId, id) }
  dueSchedules(now: string): ScheduleRow[] { return this.#all(`SELECT * FROM backup_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? AND ${notInTrash()}`, now).map(toSched) }
}
