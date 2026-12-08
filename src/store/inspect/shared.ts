// Small helpers of the database inspection (./index.ts, ./sqlite.ts, ./postgres.ts) and the maintenance actions
// (../maintenance/). The SQLite maintenance worker loads this file too: no imports beyond node: built-ins, types and lib/json.ts.
import { statSync } from 'node:fs'
import type { App } from '../../server/context.ts'
import type { PgDatabase } from '../postgres/db.ts'

export { num } from '../../lib/json.ts' // a numeric column: null, undefined and anything not numeric are 0
/** An ISO timestamp from a database value (a Date or text), null when there is none. */
export const iso = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString())
/** The server's main database connection when it is Postgres. */
export const pgOf = (app: App) => (app.database === 'postgres' ? app.admin.db as unknown as PgDatabase : null)
/** A file's size in bytes, null when it does not exist (or cannot be read). */
export const fileSize = (p: string): number | null => { try { return statSync(p).size } catch { return null } }
