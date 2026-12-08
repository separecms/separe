// TES-460 (0.79): one SQLite maintenance action off the main thread. node:sqlite is synchronous, so a VACUUM or an
// integrity check on the server's thread would stop every request; here it runs on a connection of its own. Checks
// open the file read-only. Actions that go table by table post their progress after each table, and, when the file is
// the main database (which holds the maintenance lease), renew the lease on this connection between tables: the main
// thread must not wait for the write lock this worker holds. Messages: { type: 'progress' | 'done' | 'error' }.
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import type { MaintenanceAction } from './actions.ts'
import { num } from '../inspect/shared.ts'
import { quoteIdent } from '../sql.ts'

export interface SqliteJob {
  path: string
  action: MaintenanceAction
  /** Renew this lease between steps (the file is the main database). */
  lease?: { name: string; holder: string; ttlMs: number }
}
export interface SqliteOutcome {
  /** No problems found (checks), or the action did what it should. */
  ok: boolean
  summary: string
  problems?: string[]
  warnings?: string[]
  steps?: number
  freePagesBefore?: number
  freePagesAfter?: number
  checkpoint?: { busy: number; log: number; checkpointed: number } | null
}
export type WorkerMessage = { type: 'progress'; done: number; total: number; step: string | null } | { type: 'done'; outcome: SqliteOutcome } | { type: 'error'; message: string; code?: string }

/** Problems a check lists at most (PRAGMA integrity_check(N) stops there too). */
export const MAX_PROBLEMS = 100

function tables(db: DatabaseSync): string[] {
  return (db.prepare('PRAGMA table_list').all() as { name: string; type: string; schema: string }[])
    .filter((t) => t.schema === 'main' && t.type === 'table' && !t.name.startsWith('sqlite_'))
    .map((t) => t.name).sort()
}

/**
 * TES-460 (review): light actions never hold the write lock for long. Their work goes in small steps (a chunk of free
 * pages, one table with a bounded sample), and the worker pauses between steps so a waiting writer of the server gets in.
 */
const STEP_PAUSE_MS = 25
const INCREMENTAL_CHUNK_PAGES = 1024
/** Rows ANALYZE samples per index (PRAGMA analysis_limit): approximate statistics, in milliseconds per table. */
export const ANALYSIS_LIMIT = 1000
const nap = new Int32Array(new SharedArrayBuffer(4))
const pause = () => Atomics.wait(nap, 0, 0, STEP_PAUSE_MS)

/** PASSIVE never waits for (or blocks) the server's writers; TRUNCATE (after a full vacuum, saving is paused) also shrinks the log. */
function checkpoint(db: DatabaseSync, mode: 'PASSIVE' | 'TRUNCATE' = 'PASSIVE'): SqliteOutcome['checkpoint'] {
  try {
    const r = db.prepare(`PRAGMA wal_checkpoint(${mode})`).get() as Record<string, unknown> | undefined
    return r ? { busy: num(r.busy), log: num(r.log), checkpointed: num(r.checkpointed) } : null
  } catch { return null } // not in WAL mode, or busy: the server checkpoints on its own
}

export function runSqliteAction(job: SqliteJob, progress: (done: number, total: number, step: string | null) => void): SqliteOutcome {
  const readOnly = job.action === 'quick-check' || job.action === 'integrity-check'
  const db = new DatabaseSync(job.path, readOnly ? { readOnly: true } : {})
  const renew = () => {
    if (!job.lease) return
    try { db.prepare('UPDATE scheduler_leases SET expires_at = ? WHERE name = ? AND holder = ?').run(Date.now() + job.lease.ttlMs, job.lease.name, job.lease.holder) } catch { /* busy: the next step tries again */ }
  }
  try {
    // A writer of the server holds the write lock only for one transaction: wait for it rather than fail.
    db.exec('PRAGMA busy_timeout = 10000')
    const freePages = () => num((db.prepare('PRAGMA freelist_count').get() as Record<string, unknown> | undefined)?.freelist_count)
    switch (job.action) {
      case 'optimize': {
        db.exec(`PRAGMA analysis_limit = ${ANALYSIS_LIMIT}`)
        db.exec('PRAGMA optimize=0x10002')
        const cp = checkpoint(db)
        return { ok: true, summary: cp && cp.busy === 0 && cp.log === cp.checkpointed ? 'Planner statistics are up to date; the write-ahead log is folded into the file' : 'Planner statistics are up to date; the server folds the rest of the write-ahead log in as it runs', checkpoint: cp }
      }
      case 'analyze':
      case 'reindex': {
        const list = tables(db)
        const verb = job.action === 'analyze' ? 'ANALYZE' : 'REINDEX'
        const problems: string[] = []
        if (job.action === 'analyze') db.exec(`PRAGMA analysis_limit = ${ANALYSIS_LIMIT}`)
        list.forEach((t, i) => {
          progress(i, list.length, t)
          // main.: never a collation of that name (REINDEX <name> rebuilds a collation's indexes first)
          try { db.exec(`${verb} main.${quoteIdent(t)}`) } catch (e) { problems.push(`${t}: ${(e as Error).message}`) }
          renew()
          if (job.action === 'analyze') pause()
        })
        progress(list.length, list.length, null)
        const what = job.action === 'analyze' ? 'Statistics refreshed' : 'Indexes rebuilt'
        return problems.length
          ? { ok: false, summary: `${what} for ${list.length - problems.length} of ${list.length} tables; ${problems.length} failed`, problems: problems.slice(0, MAX_PROBLEMS), steps: list.length }
          : { ok: true, summary: `${what} for ${list.length} table${list.length === 1 ? '' : 's'}`, steps: list.length }
      }
      case 'quick-check':
      case 'integrity-check': {
        const pragma = job.action === 'quick-check' ? 'quick_check' : 'integrity_check'
        const rows = db.prepare(`PRAGMA ${pragma}(${MAX_PROBLEMS})`).all() as Record<string, unknown>[]
        const problems = rows.map((r) => String(Object.values(r)[0] ?? '')).filter((m) => m && m !== 'ok')
        if (job.action === 'integrity-check') {
          const fk = db.prepare('PRAGMA foreign_key_check').all() as { table: string; rowid: number | null; parent: string; fkid: number }[]
          for (const f of fk.slice(0, Math.max(0, MAX_PROBLEMS - problems.length))) problems.push(`Foreign key: a row of ${f.table}${f.rowid !== null && f.rowid !== undefined ? ` (rowid ${f.rowid})` : ''} points to a missing row of ${f.parent}`)
          if (fk.length > MAX_PROBLEMS) problems.push(`… ${fk.length} rows with foreign key problems in all`)
        }
        const name = job.action === 'quick-check' ? 'Quick check' : 'Integrity check'
        return problems.length
          ? { ok: false, summary: `${name} found ${problems.length >= MAX_PROBLEMS ? `at least ${problems.length}` : problems.length} problem${problems.length === 1 ? '' : 's'}`, problems }
          : { ok: true, summary: `${name} passed: ok` }
      }
      case 'incremental-vacuum': {
        const mode = num((db.prepare('PRAGMA auto_vacuum').get() as Record<string, unknown> | undefined)?.auto_vacuum)
        if (mode !== 2) return { ok: false, summary: 'This file has no incremental auto-vacuum: nothing was changed', warnings: ['Use the full vacuum to return free pages'] }
        const before = freePages()
        // Chunks of INCREMENTAL_CHUNK_PAGES, each its own short transaction (exec runs a chunk to its end).
        for (let left = before, last = -1; left > 0 && left !== last; last = left, left = freePages()) {
          progress(before - left, before, null)
          db.exec(`PRAGMA incremental_vacuum(${INCREMENTAL_CHUNK_PAGES})`)
          renew()
          pause()
        }
        const cp = checkpoint(db)
        const after = freePages()
        progress(before, before, null)
        return { ok: true, summary: `Returned ${before - after} free page${before - after === 1 ? '' : 's'} to the disk`, freePagesBefore: before, freePagesAfter: after, checkpoint: cp }
      }
      case 'vacuum': {
        const before = freePages()
        db.exec('VACUUM')
        const cp = checkpoint(db, 'TRUNCATE')
        return { ok: true, summary: cp && cp.busy === 0 ? 'The file was rewritten without free pages' : 'The file was rewritten; it shrinks when the write-ahead log is folded in (a reader was busy)', freePagesBefore: before, freePagesAfter: freePages(), checkpoint: cp }
      }
      default:
        throw Object.assign(new Error(`${job.action} is not an SQLite action`), { code: 'maintenance_unavailable' })
    }
  } finally { try { db.close() } catch { /* closed */ } }
}

if (parentPort && workerData && (workerData as { maintenance?: SqliteJob }).maintenance) {
  const job = (workerData as { maintenance: SqliteJob }).maintenance
  const post = (m: WorkerMessage) => parentPort!.postMessage(m)
  try { post({ type: 'done', outcome: runSqliteAction(job, (done, total, step) => post({ type: 'progress', done, total, step })) }) } catch (e) {
    post({ type: 'error', message: (e as Error).message, code: (e as { code?: string }).code })
  }
}
