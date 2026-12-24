// TES-994: the worker thread behind the reads of analytics.db (reader.ts). One message is one read on a read-only
// connection, in one transaction: a report sees one state of the file, whatever the server writes meanwhile.
//
// It also moves the write-ahead log into the file (`checkpoint`) while the retention job deletes: that is the slow part of
// a large delete, and here it holds up nobody but the next report.
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { SepareError } from '../../lib/errors.ts'
import { Approx, type Approximation } from '../filters.ts'
import type { ReadName } from '../reads.ts'
import type { ReadOptions } from '../report.ts'
import { AnalyticsStore } from '../store.ts'
import { runRead } from './reads.ts'

export interface WorkerData { file: string; opts: ReadOptions }
export interface Ask { id: number; name: ReadName | 'checkpoint'; input: unknown }
export interface Failure { message: string; stack?: string; status?: number; code?: string; details?: unknown; hint?: string }
export type Answer = { id: number; value: unknown; approximate: Approximation[] } | { id: number; error: Failure }

const { file, opts } = workerData as WorkerData
let store: AnalyticsStore | null = null

function read(name: ReadName, input: unknown): { value: unknown; approximate: Approximation[] } {
  store ??= new AnalyticsStore(file, { readOnly: true })
  const approx = new Approx()
  store.db.exec('BEGIN')
  try { return { value: runRead(store, opts, approx, name, input as never), approximate: approx.list } } finally { store.db.exec('COMMIT') }
}

function checkpoint(): void {
  const db = new DatabaseSync(file)
  try { db.exec('PRAGMA busy_timeout = 2000; PRAGMA wal_checkpoint(PASSIVE)') } finally { db.close() }
}

parentPort!.on('message', ({ id, name, input }: Ask) => {
  let out: Answer
  try {
    if (name === 'checkpoint') { checkpoint(); out = { id, value: null, approximate: [] } } else out = { id, ...read(name, input) }
  } catch (e) {
    const x = e as Error
    out = { id, error: x instanceof SepareError ? { message: x.message, status: x.status, code: x.code, details: x.details, hint: x.hint } : { message: x.message, stack: x.stack } }
  }
  parentPort!.postMessage(out)
})
