// TES-460 (review, finding 1): the write pause of heavy SQLite maintenance. A full VACUUM or REINDEX holds the write lock
// of the whole SQLite file for the length of one statement. node:sqlite is synchronous, so a write by the server's
// connection would stop the event loop for busy_timeout (5 s) and then fail. While a heavy action runs:
//
//   - meta `database.maintenance.pause` names the file (main or analytics), the action and the holder. Every process
//     of the server (and the CLI) reads it; it counts only while its holder holds the maintenance lease (./lease.ts), so
//     a crashed run never leaves the server paused.
//   - main: the server's connection gets busy_timeout 0, so any write that still happens fails at once instead of
//     blocking (runDeferred queues its writes and retries them; a request that writes answers 503
//     maintenance_in_progress). Mutating requests are refused up front (src/server/http.ts), and the periodic jobs
//     skip their ticks (src/lib/jobs.ts). Reads go on: WAL readers never wait for the writer.
//   - analytics: the request collector keeps its buffer instead of flushing, and the analytics jobs skip their ticks.
import type { App } from '../../server/context.ts'
import { SepareError } from '../../lib/errors.ts'
import type { MaintenanceTarget } from './actions.ts'
import { hostname } from 'node:os'
import { leaseOf, parseHolder } from './lease.ts'
import { flushDeferred } from '../sqlite/db.ts'

export const PAUSE_KEY = 'database.maintenance.pause'
/** The server's busy_timeout outside a pause (src/store/sqlite/db.ts). */
const NORMAL_BUSY_MS = 5000

export interface WritePause {
  database: MaintenanceTarget
  action: string
  title: string
  holder: string
  since: string
  estimateSeconds: number
}

const state = new WeakMap<App, { mainPaused: boolean; cached?: { at: number; p: WritePause | null } }>()
/** Postgres: how long a lookup is reused (a lookup is a round trip the event loop waits for; only analytics.db pauses there). */
const PG_CACHE_MS = 1000

/**
 * The pause in force for this process, or null. Cheap when there is none (one cached settings read). Adjusts
 * busy_timeout on a change. An analytics pause holds only the analytics.db of its own host (its holder's).
 */
export function writePause(app: App): WritePause | null {
  const pg = app.database === 'postgres'
  let s = state.get(app)
  if (!s) state.set(app, (s = { mainPaused: false }))
  if (pg && s.cached && Date.now() - s.cached.at < PG_CACHE_MS) return s.cached.p
  let p: WritePause | null = null
  try {
    const v = app.admin.settings.get<WritePause>(PAUSE_KEY)
    if (v && typeof v === 'object' && v.holder && leaseOf(app)?.holder === v.holder) p = v
    if (p && p.database === 'analytics' && parseHolder(p.holder)?.host !== hostname()) p = null
    if (p && p.database === 'main' && pg) p = null // Postgres has no file lock to pause for
  } catch { p = null }
  if (pg) s.cached = { at: Date.now(), p }
  applyBusyTimeout(app, p?.database === 'main')
  return p
}

function applyBusyTimeout(app: App, paused: boolean) {
  if (app.database === 'postgres') return
  const s = state.get(app)!
  if (s.mainPaused === paused) return
  s.mainPaused = paused
  try { app.admin.db.exec(`PRAGMA busy_timeout = ${paused ? 0 : NORMAL_BUSY_MS}`) } catch { /* closed */ }
}

/** Seconds a client should wait before it tries again. */
export function retryAfter(p: WritePause, now = Date.now()): number {
  const left = Math.round(p.estimateSeconds - (now - Date.parse(p.since)) / 1000)
  return Math.max(5, Math.min(120, left))
}

/** The plain words of a pause, for the confirmation, the CLI and the docs. */
export function pauseText(database: MaintenanceTarget, duration: string): string {
  return database === 'main'
    ? `Saving is paused for ${duration} while this runs; the website and reading keep working.`
    : `Request statistics are kept in memory for ${duration} while this runs and written afterwards; nothing else waits.`
}

export function setPause(app: App, p: WritePause) {
  app.admin.settings.set(PAUSE_KEY, p)
  forget(app)
  writePause(app)
}
const forget = (app: App) => { const s = state.get(app); if (s) s.cached = undefined }

export function clearPause(app: App, holder: string) {
  try {
    const v = app.admin.settings.get<WritePause>(PAUSE_KEY)
    if (v && v.holder === holder) app.admin.settings.delete(PAUSE_KEY)
  } catch { /* busy: the lease ends with the run, and the pause with it */ }
  forget(app)
  writePause(app)
}

/** 503 for a change while saving is paused. Anonymous callers get the code, the message and Retry-After only. */
export function maintenanceInProgress(p: WritePause, o: { anonymous?: boolean } = {}): SepareError {
  const wait = retryAfter(p)
  const headers = { 'Retry-After': String(wait), 'Cache-Control': 'no-store' }
  if (o.anonymous) return new SepareError(503, 'maintenance_in_progress', 'Saving is paused for database maintenance; reading keeps working', { headers, hint: `Try again in about ${wait} seconds; nothing was changed` })
  return new SepareError(503, 'maintenance_in_progress', `Saving is paused while ${p.title.toLowerCase()} of the database runs; reading keeps working`, {
    details: { action: p.action, database: p.database, since: p.since, retryAfter: wait }, headers,
    hint: `Try again in about ${wait} seconds; nothing was changed. GET /v1/instance/database/maintenance shows the progress` })
}

/**
 * Shutdown: write what the deferred queue holds (session touches, audit entries) with a short wait for the lock. A
 * process that stops while another one still holds the file (a CLI vacuum) loses what is left, and says how much.
 */
export function flushOnStop(app: App, waitMs = 2000): number {
  if (app.database === 'postgres') return 0
  try {
    app.admin.db.exec(`PRAGMA busy_timeout = ${waitMs}`)
    const left = flushDeferred(app.admin.db)
    if (left) console.error(`[separe] ${left} deferred write(s) could not be written before the server stopped (the database was locked)`)
    return left
  } catch { return 0 }
}
