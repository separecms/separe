// TES-430: backup_runs (000_baseline.sql), the history of every backup on the server, and the module's settings in meta.
// Portable SQL only (SQLite and the Postgres adapter).
import type { DatabaseSync } from 'node:sqlite'
import { newId, nowIso } from '../lib/ids.ts'
import { instanceSettings } from '../store/settings.ts'
import { readPaging, refuseOffsetPaging, type Paging } from '../lib/paging.ts'

type Row = Record<string, any>

export type RunKind = 'server' | 'project'
export type RunStatus = 'running' | 'ok' | 'error' | 'skipped'

export interface RunRow {
  id: string
  kind: RunKind
  projectId: string | null
  targetId: string | null
  snapshotId: string | null
  /** What started it: schedule, manual, cli, safety, deploy, migration, scheduled (project schedules). */
  source: string
  actor: string | null
  status: RunStatus
  startedAt: string
  finishedAt: string | null
  durationMs: number | null
  /** Stored (compressed, encrypted) size. */
  bytes: number | null
  /** Size before compression. */
  originalBytes: number | null
  media: boolean | null
  error: string | null
  hint: string | null
  details: Record<string, any>
  verifiedAt: string | null
  verifyStatus: 'ok' | 'failed' | null
  verifyError: string | null
  deletedAt: string | null
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))
const toRun = (r: Row): RunRow => ({
  id: r.id, kind: r.kind, projectId: r.project_id ?? null, targetId: r.target_id ?? null, snapshotId: r.snapshot_id ?? null, source: r.source, actor: r.actor ?? null,
  status: r.status, startedAt: r.started_at, finishedAt: r.finished_at ?? null, durationMs: num(r.duration_ms), bytes: num(r.bytes), originalBytes: num(r.original_bytes),
  media: r.media === null || r.media === undefined ? null : !!Number(r.media), error: r.error ?? null, hint: r.hint ?? null,
  details: (() => { try { return JSON.parse(r.details ?? '{}') } catch { return {} } })(),
  verifiedAt: r.verified_at ?? null, verifyStatus: r.verify_status ?? null, verifyError: r.verify_error ?? null, deletedAt: r.deleted_at ?? null,
})

/** TES-435: how long a running backup may go without a heartbeat before another process calls it interrupted. */
export const STALE_RUN_MS = 2 * 60_000
/** A running run whose process wrote a heartbeat (or started it) within `staleMs`. */
export function runIsLive(r: RunRow, staleMs = STALE_RUN_MS, now = Date.now()): boolean {
  const beat = Date.parse(String(r.details.heartbeatAt ?? r.startedAt))
  return r.status === 'running' && Number.isFinite(beat) && now - beat < staleMs
}

/** TES-539: the sort keys of the backup history (the paging contract; default newest first). */
export const HISTORY_SORTS = ['started', 'status', 'size', 'duration'] as const
export type HistorySort = typeof HISTORY_SORTS[number]
// Empty sizes and durations (running, refused) sort last in both orders, as in every list.
const HISTORY_SORT_SQL: Record<HistorySort, { col: string; nullable?: boolean }> = { started: { col: 'started_at' }, status: { col: 'status' }, size: { col: 'bytes', nullable: true }, duration: { col: 'duration_ms', nullable: true } }
export interface HistoryQuery { kind?: RunKind; projectId?: string; /** TES-925: only these projects (an organization's). */ projectIds?: string[]; status?: RunStatus; source?: string; from?: string; to?: string; paging?: Paging & { sort: HistorySort } }
/** The paging of a history request (page 1 of 50, newest first, when it names none); 400 bad_request for bad values. */
export const historyPaging = (input: Record<string, unknown> = {}) => { refuseOffsetPaging(input); return readPaging(input, { sorts: HISTORY_SORTS, maxPageSize: 200 }) }

export class RunStore {
  db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }
  #all(sql: string, ...p: any[]) { return this.db.prepare(sql).all(...p) as Row[] }
  #get(sql: string, ...p: any[]) { return this.db.prepare(sql).get(...p) as Row | undefined }
  #run(sql: string, ...p: any[]) { return this.db.prepare(sql).run(...p) }

  start(r: { kind: RunKind; source: string; actor?: string | null; projectId?: string | null; targetId?: string | null; details?: object; startedAt?: string }): RunRow {
    const id = newId('bkr')
    this.#run('INSERT INTO backup_runs (id, kind, project_id, target_id, source, actor, status, started_at, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, r.kind, r.projectId ?? null, r.targetId ?? null, r.source, r.actor ?? null, 'running', r.startedAt ?? nowIso(), JSON.stringify(r.details ?? {}))
    return this.get(id)!
  }

  finish(id: string, r: { status: RunStatus; bytes?: number | null; originalBytes?: number | null; media?: boolean | null; error?: string | null; hint?: string | null; details?: object; snapshotId?: string | null; targetId?: string | null }) {
    const prev = this.get(id)
    if (!prev) return
    const finished = nowIso()
    this.#run('UPDATE backup_runs SET status = ?, finished_at = ?, duration_ms = ?, bytes = ?, original_bytes = ?, media = ?, error = ?, hint = ?, details = ?, snapshot_id = COALESCE(?, snapshot_id), target_id = COALESCE(?, target_id) WHERE id = ?',
      r.status, finished, Math.max(0, Date.parse(finished) - Date.parse(prev.startedAt)), r.bytes ?? null, r.originalBytes ?? null, r.media === undefined || r.media === null ? null : r.media ? 1 : 0,
      r.error ? r.error.slice(0, 1000) : null, r.hint ? r.hint.slice(0, 500) : null, JSON.stringify({ ...prev.details, ...(r.details ?? {}) }), r.snapshotId ?? null, r.targetId ?? null, id)
  }

  /** A finished run in one statement (project snapshots record themselves this way). */
  record(r: { kind: RunKind; source: string; actor?: string | null; projectId?: string | null; targetId?: string | null; snapshotId?: string | null; status: RunStatus; startedAt: string; bytes?: number | null; originalBytes?: number | null; media?: boolean | null; error?: string | null; hint?: string | null; details?: object }) {
    const id = newId('bkr')
    const finished = nowIso()
    this.#run(`INSERT INTO backup_runs (id, kind, project_id, target_id, snapshot_id, source, actor, status, started_at, finished_at, duration_ms, bytes, original_bytes, media, error, hint, details)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, r.kind, r.projectId ?? null, r.targetId ?? null, r.snapshotId ?? null, r.source, r.actor ?? null, r.status, r.startedAt, finished, Math.max(0, Date.parse(finished) - Date.parse(r.startedAt)),
      r.bytes ?? null, r.originalBytes ?? null, r.media === undefined || r.media === null ? null : r.media ? 1 : 0, r.error ? r.error.slice(0, 1000) : null, r.hint ? r.hint.slice(0, 500) : null, JSON.stringify(r.details ?? {}))
    return id
  }

  /**
   * TES-441: write a finished server run with a known id (after a restore, the restored database does not know the
   * archives made since, nor the safety backup; its copy of the restored archive's own run still says "running").
   */
  adopt(r: { id: string; source: string; actor?: string | null; startedAt: string; finishedAt?: string | null; bytes?: number | null; originalBytes?: number | null; media?: boolean | null; details: object; verifiedAt?: string | null; verifyStatus?: string | null; verifyError?: string | null }) {
    const finished = r.finishedAt ?? r.startedAt
    const media = r.media === undefined || r.media === null ? null : r.media ? 1 : 0
    const duration = Math.max(0, Date.parse(finished) - Date.parse(r.startedAt)) || 0
    const prev = this.get(r.id)
    if (prev) {
      this.#run('UPDATE backup_runs SET status = ?, finished_at = ?, duration_ms = ?, bytes = ?, original_bytes = ?, media = ?, error = NULL, hint = NULL, details = ?, deleted_at = NULL WHERE id = ?',
        'ok', finished, duration, r.bytes ?? null, r.originalBytes ?? null, media, JSON.stringify({ ...prev.details, ...r.details, progress: null }), r.id)
      return
    }
    this.#run(`INSERT INTO backup_runs (id, kind, source, actor, status, started_at, finished_at, duration_ms, bytes, original_bytes, media, details, verified_at, verify_status, verify_error)
      VALUES (?, 'server', ?, ?, 'ok', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      r.id, r.source, r.actor ?? null, r.startedAt, finished, duration, r.bytes ?? null, r.originalBytes ?? null, media, JSON.stringify(r.details), r.verifiedAt ?? null, r.verifyStatus ?? null, r.verifyError ?? null)
  }

  /** Replace the details (setDetails merges; this can drop a key, such as TES-441's protect flag). */
  replaceDetails(id: string, details: object) { this.#run('UPDATE backup_runs SET details = ? WHERE id = ?', JSON.stringify(details), id) }

  setDetails(id: string, details: object) {
    const prev = this.get(id)
    if (prev) this.#run('UPDATE backup_runs SET details = ? WHERE id = ?', JSON.stringify({ ...prev.details, ...details }), id)
  }
  setVerify(id: string, status: 'ok' | 'failed', error: string | null) {
    this.#run('UPDATE backup_runs SET verified_at = ?, verify_status = ?, verify_error = ? WHERE id = ?', nowIso(), status, error ? error.slice(0, 1000) : null, id)
  }
  markDeleted(id: string) { this.#run('UPDATE backup_runs SET deleted_at = ? WHERE id = ?', nowIso(), id) }
  /** A project snapshot was deleted (retention, by hand, its target removed). */
  markSnapshotDeleted(projectId: string, targetId: string, snapshotId: string) {
    this.#run('UPDATE backup_runs SET deleted_at = ? WHERE kind = ? AND project_id = ? AND target_id = ? AND snapshot_id = ? AND deleted_at IS NULL', nowIso(), 'project', projectId, targetId, snapshotId)
  }

  get(id: string): RunRow | undefined { const r = this.#get('SELECT * FROM backup_runs WHERE id = ?', id); return r && toRun(r) }

  /**
   * TES-925: the snapshots this server wrote to these targets and did not delete, per project and target. It outlives the
   * project, so it says whose files are on an organization's target when the project is gone (src/projects/from-snapshot.ts).
   */
  writtenTo(targetIds: string[], projectId?: string): { projectId: string; targetId: string; snapshots: number }[] {
    if (!targetIds.length) return []
    return this.#all(`SELECT project_id, target_id, COUNT(DISTINCT snapshot_id) AS n FROM backup_runs WHERE kind = 'project' AND status = 'ok' AND deleted_at IS NULL AND snapshot_id IS NOT NULL
      AND target_id IN (${targetIds.map(() => '?').join(', ')})${projectId === undefined ? '' : ' AND project_id = ?'} GROUP BY project_id, target_id`, ...targetIds, ...(projectId === undefined ? [] : [projectId]))
      .map((r) => ({ projectId: String(r.project_id), targetId: String(r.target_id), snapshots: Number(r.n) }))
  }

  /** TES-736: who made these project snapshots, as their runs recorded it (an email, "token:<label>"), for index rows without `by`. */
  snapshotActors(projectId: string, snapshotIds: string[]): Map<string, string> {
    const out = new Map<string, string>()
    if (!snapshotIds.length) return out
    const rows = this.#all(`SELECT snapshot_id, actor FROM backup_runs WHERE kind = 'project' AND project_id = ? AND status = 'ok' AND actor IS NOT NULL AND snapshot_id IN (${snapshotIds.map(() => '?').join(', ')})`, projectId, ...snapshotIds)
    for (const r of rows) out.set(String(r.snapshot_id), String(r.actor))
    return out
  }

  /** Server archives that exist (finished, not deleted), newest first. */
  archives(limit = 500): RunRow[] {
    return this.#all("SELECT * FROM backup_runs WHERE kind = 'server' AND status = 'ok' AND deleted_at IS NULL ORDER BY started_at DESC LIMIT ?", limit).map(toRun)
  }
  running(): RunRow[] { return this.#all("SELECT * FROM backup_runs WHERE kind = 'server' AND status = 'running' ORDER BY started_at DESC").map(toRun) }
  /** The newest finished server run (of a status); TES-745: never an archive restored from elsewhere (notOnThisServer). */
  lastServer(status?: RunStatus): RunRow | undefined {
    const rows = status ? this.#all("SELECT * FROM backup_runs WHERE kind = 'server' AND status = ? ORDER BY started_at DESC LIMIT 20", status)
      : this.#all("SELECT * FROM backup_runs WHERE kind = 'server' AND status <> 'running' ORDER BY started_at DESC LIMIT 20")
    return rows.map(toRun).find((r) => !r.details.notOnThisServer)
  }
  /** Consecutive failed server runs, newest first, up to the last success. */
  failingStreak(): number {
    const rows = this.#all("SELECT status FROM backup_runs WHERE kind = 'server' AND status IN ('ok', 'error') ORDER BY started_at DESC LIMIT 50")
    let n = 0
    for (const r of rows) { if (r.status !== 'error') break; n++ }
    return n
  }

  history(q: HistoryQuery): { items: RunRow[]; total: number } {
    const where: string[] = []
    const p: unknown[] = []
    if (q.kind) { where.push('kind = ?'); p.push(q.kind) }
    if (q.projectIds) { where.push(q.projectIds.length ? `project_id IN (${q.projectIds.map(() => '?').join(', ')})` : '1 = 0'); p.push(...q.projectIds) }
    if (q.projectId) { where.push('project_id = ?'); p.push(q.projectId) }
    if (q.status) { where.push('status = ?'); p.push(q.status) }
    if (q.source) { where.push('source = ?'); p.push(q.source) }
    if (q.from) { where.push('started_at >= ?'); p.push(q.from) }
    if (q.to) { where.push('started_at <= ?'); p.push(q.to) }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
    const total = Number((this.#get(`SELECT COUNT(*) AS n FROM backup_runs ${w}`, ...p) as { n: number }).n)
    const pg = q.paging ?? historyPaging(), dir = pg.order === 'asc' ? 'ASC' : 'DESC', by = HISTORY_SORT_SQL[pg.sort]
    const items = this.#all(`SELECT * FROM backup_runs ${w} ORDER BY ${by.nullable ? `(${by.col} IS NULL), ` : ''}${by.col} ${dir}, started_at ${dir}, id ${dir} LIMIT ? OFFSET ?`, ...p, pg.pageSize, pg.offset).map(toRun)
    return { items, total }
  }

  /** Bytes written per day and kind since `from` (size trend). */
  daily(from: string): { day: string; kind: RunKind; bytes: number; runs: number; failed: number }[] {
    return this.#all(`SELECT SUBSTR(started_at, 1, 10) AS day, kind, SUM(CASE WHEN status = 'ok' THEN COALESCE(bytes, 0) ELSE 0 END) AS bytes, COUNT(*) AS runs,
      SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS failed FROM backup_runs WHERE started_at >= ? GROUP BY SUBSTR(started_at, 1, 10), kind ORDER BY day`, from)
      .map((r) => ({ day: String(r.day), kind: r.kind, bytes: Number(r.bytes ?? 0), runs: Number(r.runs), failed: Number(r.failed ?? 0) }))
  }

  /**
   * TES-435: runs still marked running whose process stopped: mark them failed. Several processes may share the database
   * (Postgres, or the CLI next to the server), so a run counts as interrupted only when its heartbeat (written every
   * 2 seconds while it runs, details.heartbeatAt) is older than `staleMs`; `except` is this process's own run.
   */
  failInterrupted(opts: { staleMs?: number; now?: number; except?: string | null } = {}): number {
    const rows = this.running().filter((r) => r.id !== opts.except && !runIsLive(r, opts.staleMs, opts.now))
    for (const r of rows) this.finish(r.id, { status: 'error', error: 'Interrupted: the server stopped while the backup was running', hint: 'Run it again (Back up now)' })
    return rows.length
  }
  /** A run another process is still working on (fresh heartbeat), if any. */
  liveRun(opts: { staleMs?: number; now?: number; except?: string | null } = {}): RunRow | undefined {
    return this.running().find((r) => r.id !== opts.except && runIsLive(r, opts.staleMs, opts.now))
  }

  // ------------------------------------------------------------------ meta (settings and schedule state)
  // The stored text, read from the database each time: the scheduler compares it with what another process wrote.
  meta(key: string): string | null { return instanceSettings(this.db).raw(key, { fresh: true }) ?? null }
  setMeta(key: string, value: string) { instanceSettings(this.db).setRaw(key, value) }
  /** Compare-and-set on a meta value (one process wins a scheduled run). */
  casMeta(key: string, expected: string | null, value: string): boolean { return instanceSettings(this.db).compareAndSet(key, expected, value) }
}
