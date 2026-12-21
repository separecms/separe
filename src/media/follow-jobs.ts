// TES-509: what is waiting in `visibility_file_jobs` (the file moves of src/media/follow.ts), for people and agents.
// A job normally lives for a moment. One that stays means files did not follow their document: a library file of a
// private document can still be public. This module reads the table through any SQL reader, so `separe doctor` (no
// server, a read-only database), Server admin › Health, GET /v1/instance/file-moves and the MCP tools report the same thing.
// It imports nothing from the server but the SQL condition of src/store/live-projects.ts, which has no imports itself.
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

/** The delay before automatic retry n (after the n-th failure). After the last one the job waits for a person or a restart. */
export const RETRY_BACKOFF_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 3_600_000, 2 * 3_600_000, 4 * 3_600_000, 8 * 3_600_000, 8 * 3_600_000]
/** Tries before a job stops retrying on its own (about a day with the delays above). */
export const MAX_ATTEMPTS = RETRY_BACKOFF_MS.length + 1
/** A job that has not failed but is older than this is reported (a move takes seconds). */
export const STALE_MS = 10 * 60_000

export interface FileJobRow {
  id: string; dataset_id: string; project_id: string; author: string; changes: string; copied: string | null; moved: string | null
  attempts: number; error: string | null; created_at: string
  next_attempt_at?: string | null; last_attempt_at?: string | null; failed_at?: string | null
}

export interface FileMoveJob {
  id: string
  projectId: string
  /** The project's name (null when the project is gone). */
  project: string | null
  datasetId: string
  dataset: string | null
  /** waiting: not tried yet or running. retrying: failed, the next try is scheduled. failed: the automatic retries are used up. */
  state: 'waiting' | 'retrying' | 'failed'
  /** queued: nothing moved yet. copied: copies are being made. swapped: the documents use the new files; old files are still to delete. */
  step: 'queued' | 'copied' | 'swapped'
  /** Documents whose visibility changed. */
  documents: number
  /** A file of a document that became private is, or may be, still public (the job has not finished its move to private storage). */
  stillPublic: boolean
  attempts: number
  error: string | null
  createdAt: string
  lastAttemptAt: string | null
  nextAttemptAt: string | null
  failedAt: string | null
}

export interface FileMoveReport {
  summary: { total: number; waiting: number; retrying: number; failed: number; stillPublic: number; oldest: string | null }
  jobs: FileMoveJob[]
}

type Reader = (sql: string, params?: unknown[]) => Record<string, unknown>[]

const parse = <T>(json: string | null | undefined, fallback: T): T => { try { return json ? JSON.parse(json) as T : fallback } catch { return fallback } }

/** A private document's file is (or may be) still public while this row exists. */
export function leavesFilesPublic(row: FileJobRow): boolean {
  const moves = parse<{ to?: string }[] | null>(row.moved ?? row.copied, null)
  if (moves) return moves.some((m) => m.to === 'private')
  // Not decided yet (or the try failed before it could): a change to private may have library files to move.
  return parse<{ to?: string }[]>(row.changes, []).some((c) => c.to === 'private')
}

export function describeJob(row: FileJobRow, names: { project: string | null; dataset: string | null }): FileMoveJob {
  return {
    id: row.id, projectId: row.project_id, project: names.project, datasetId: row.dataset_id, dataset: names.dataset,
    state: row.failed_at ? 'failed' : Number(row.attempts) > 0 ? 'retrying' : 'waiting',
    step: row.moved ? 'swapped' : row.copied ? 'copied' : 'queued',
    documents: parse<unknown[]>(row.changes, []).length,
    stillPublic: leavesFilesPublic(row),
    attempts: Number(row.attempts), error: row.error ?? null, createdAt: row.created_at,
    lastAttemptAt: row.last_attempt_at ?? null, nextAttemptAt: row.next_attempt_at ?? null, failedAt: row.failed_at ?? null,
  }
}

/** Every waiting job, oldest first, with the names of its project and dataset. Throws when the table does not exist. */
export function fileMoveReport(all: Reader): FileMoveReport {
  const rows = all(`SELECT * FROM visibility_file_jobs WHERE ${notInTrash()} ORDER BY created_at, id`) as unknown as FileJobRow[]
  const name = (table: 'projects' | 'datasets') => {
    const cache = new Map<string, string | null>()
    return (id: string) => {
      if (!cache.has(id)) { let n: string | null = null; try { n = (all(`SELECT name FROM ${table} WHERE id = ?`, [id])[0]?.name as string | undefined) ?? null } catch { /* no such table */ } cache.set(id, n) }
      return cache.get(id)!
    }
  }
  const project = name('projects'), dataset = name('datasets')
  const jobs = rows.map((r) => describeJob(r, { project: project(r.project_id), dataset: dataset(r.dataset_id) }))
  const count = (s: FileMoveJob['state']) => jobs.filter((j) => j.state === s).length
  return { summary: { total: jobs.length, waiting: count('waiting'), retrying: count('retrying'), failed: count('failed'), stillPublic: jobs.filter((j) => j.stillPublic).length, oldest: jobs[0]?.createdAt ?? null }, jobs }
}

export const FILE_MOVES_HINT = 'Check the media storage (`separe doctor --only media`: credentials, bucket permissions to put, get and delete, free disk space), then retry: Server admin › Health › Retry now, POST /v1/instance/file-moves/retry (MCP call_api), or a server restart'

const age = (ms: number) => (ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : ms < 90 * 60_000 ? `${Math.round(ms / 60_000)} min` : ms < 36 * 3_600_000 ? `${Math.round(ms / 3_600_000)} h` : `${Math.round(ms / 86_400_000)} days`)

/** The health check over a report: ok, warn (a job fails or is old) or fail (a private document's file is still public because of it). */
export function fileMoveCheck(report: FileMoveReport, now: number): { status: 'ok' | 'warn' | 'fail'; message: string; hint?: string; details: Record<string, unknown> } {
  const { jobs, summary } = report
  const details = { ...summary, jobs: jobs.slice(0, 20) }
  if (!jobs.length) return { status: 'ok', message: 'No files are waiting to follow their document\'s visibility', details }
  const old = (j: FileMoveJob) => now - Date.parse(j.createdAt) > STALE_MS
  const troubled = jobs.filter((j) => j.attempts > 0 || old(j))
  if (!troubled.length) return { status: 'ok', message: `${jobs.length} file move${jobs.length === 1 ? '' : 's'} in progress`, details }
  const exposed = troubled.filter((j) => j.stillPublic)
  const where = [...new Set(troubled.map((j) => `${j.project ?? j.projectId}/${j.dataset ?? j.datasetId}`))]
  const lastError = [...troubled].filter((j) => j.error).sort((a, b) => String(b.lastAttemptAt ?? '').localeCompare(String(a.lastAttemptAt ?? '')))[0]?.error
  const gaveUp = troubled.filter((j) => j.state === 'failed').length
  const message = `${troubled.length} file move${troubled.length === 1 ? ' is' : 's are'} waiting to follow their document's visibility in ${where.slice(0, 5).join(', ')}${where.length > 5 ? ', …' : ''}` +
    ` (oldest ${age(now - Date.parse(troubled[0].createdAt))} ago${gaveUp ? `; ${gaveUp} stopped retrying` : ''})` +
    (exposed.length ? `; files of ${exposed.length === 1 ? 'a document' : 'documents'} that became private can still be public (${exposed.length} move${exposed.length === 1 ? '' : 's'})` : '') +
    (lastError ? `. Last error: ${lastError}` : '')
  return { status: exposed.length ? 'fail' : 'warn', message, hint: FILE_MOVES_HINT, details }
}
