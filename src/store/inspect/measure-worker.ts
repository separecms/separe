// Server admin › Database & storage (2026-11-16): the measuring pass off the main thread. dbstat reads every page of a database file
// (about a quarter of a second per GB when it is in the page cache, more from disk) and the data directory walk stats
// every file, so the event loop must not wait for either. Read-only connections; the result is posted back once.
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { measureSqlite, type SqliteMeasure } from './sqlite.ts'
import { walkSizes, type WalkResult } from './walk.ts'

export interface MeasureJob {
  sqlite: { id: string; path: string; dbstat?: boolean }[]
  walk: { id: string; path: string; maxEntries: number }[]
}
export interface MeasureResult {
  sqlite: Record<string, { ok: true; value: SqliteMeasure } | { ok: false; error: string }>
  walk: Record<string, WalkResult>
}

const job = workerData as MeasureJob
const out: MeasureResult = { sqlite: {}, walk: {} }
for (const f of job.sqlite) {
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(f.path, { readOnly: true })
    db.exec('PRAGMA busy_timeout = 2000')
    out.sqlite[f.id] = { ok: true, value: measureSqlite(db, { dbstat: f.dbstat }) }
  } catch (e) { out.sqlite[f.id] = { ok: false, error: (e as Error).message } } finally { try { db?.close() } catch { /* closed */ } }
}
for (const w of job.walk) out.walk[w.id] = walkSizes(w.path, w.maxEntries)
parentPort!.postMessage(out)
