// Uniform error envelope: { error: { code, message, details?, hint? } }. The class is shared with the client CLI
// (sdk/cli/errors.ts); the factories below are the server's.
import { SepareError } from '../../sdk/cli/errors.ts'
export { SepareError }

/** 400 bad_request; pass a `hint` whenever the caller has a next step (TES-316 H11). */
export const badRequest = (message: string, details?: unknown, hint?: string) => new SepareError(400, 'bad_request', message, { details, ...(hint ? { hint } : {}) })
export const unauthorized = (message = 'Authentication required', hint?: string) => new SepareError(401, 'unauthorized', message, hint ? { hint } : {})
export const forbidden = (required: string) =>
  new SepareError(403, 'forbidden', `Missing permission: ${required}`, { details: { required }, hint: forbiddenHint(required) })
/** TES-453: the next step after a missing permission, so agents and people know what to do instead of retrying. */
export function forbiddenHint(required: string): string {
  if (required === 'content:publish') return 'This credential writes drafts but cannot publish: leave the draft for a person to review and publish (Studio), or ask a project admin for a credential that may publish.'
  if (required === 'content:write' || required === 'content:create') return 'This credential can only read here: ask a project admin for a credential that may write drafts.'
  if (required.startsWith('dataset:')) return 'This credential is limited to other datasets: pass one of the datasets it may use (MCP: get_project_context lists them).'
  if (required === 'admin') return 'Only project admins can do this: ask one, or use a credential with the admin role.'
  // 0.121: the instance is not a project: "ask a project admin" sent ops tokens and project credentials the wrong way.
  if (required === 'instance:admin') return 'Only instance admins can do this: an instance admin\'s personal agent token or account connection (with admin), or a person in Server admin. Project and organization credentials and instance tokens cannot (whoami shows what this one is).'
  return `Your role or token lacks ${required}: ask a project admin to grant it (MCP: get_project_context lists your permissions).`
}
/** A missing resource; `hint` names where its ids are listed (0.121: the next step an agent needs). */
export const notFound = (what: string, hint?: string) => new SepareError(404, 'not_found', `${what} not found`, { hint: hint ?? 'Check the id against its list (the list route or tool shows the ids); it may have been deleted' })
/**
 * TES-453: a document that does not exist for the caller. The hint names both causes without telling which: documents
 * of private types, of types outside the caller's read scope and of datasets it may not read do not exist for it.
 */
export const documentNotFound = (id: string) => new SepareError(404, 'not_found', `Document ${id} not found`, {
  hint: 'Check the id (find it with a query, search or the page tree). Private documents (of private types, or made private) whose type the credential was not granted, of types outside its read scope and of other datasets do not exist for it (MCP: get_project_context shows its scope).',
})
export const conflict = (code: string, message: string, details?: unknown) => new SepareError(409, code, message, { details })

/**
 * WS-Y (Y-08): the error envelope a client or agent may see for any thrown value. SepareErrors are passed on; any
 * other error (SQL and Postgres messages, file paths, driver failures) is logged with an id and replaced by a generic
 * message, as the HTTP error handler does for 500s (TES-218).
 */
export function clientError(e: unknown, where = 'request'): { code: string; message: string; details?: unknown; hint?: string } {
  if (e instanceof SepareError) return e.toJSON().error as { code: string; message: string; details?: unknown; hint?: string }
  if (isSqliteBusy(e)) { logBusy(e, where); return databaseBusy().toJSON().error as { code: string; message: string; hint?: string } } // TES-460
  // GROQ-lite errors (src/query/lexer.ts) describe the caller's own query.
  if (e instanceof Error && e.constructor?.name === 'QueryError') return { code: (e as Error & { code?: string }).code ?? 'query_error', message: e.message }
  const errorId = Math.random().toString(36).slice(2, 10)
  console.error(`[separe] internal error ${errorId} in ${where}`, e)
  return { code: 'internal_error', message: 'Internal server error', details: { errorId }, hint: 'The server log has the details for this errorId' }
}

/**
 * TES-460: SQLite's "database is locked" (SQLITE_BUSY and its extended codes): another connection holds the write lock.
 * Not SQLITE_BUSY_SNAPSHOT (517): a read transaction that then tried to write after another commit, a bug of the code
 * that did it, which stays a 500 with its stack in the log.
 */
export const SQLITE_BUSY_SNAPSHOT = 517
export function isSqliteBusy(e: unknown): boolean {
  const x = e as { errcode?: number; code?: string; message?: string } | null
  if (!x || typeof x !== 'object') return false
  if (typeof x.errcode === 'number') return (x.errcode & 0xff) === 5 && x.errcode !== SQLITE_BUSY_SNAPSHOT
  return /SQLITE_BUSY|database is locked/i.test(String(x.message ?? '')) && !/BUSY_SNAPSHOT/i.test(String(x.message ?? ''))
}

/**
 * TES-460: a write that found the file locked while no maintenance paused saving: answered as 503 database_busy, and
 * logged with its stack (at most once a minute) so a long transaction somewhere does not hide behind it.
 */
const BUSY_LOG_MS = 60_000
let lastBusyLog = 0
export const busyLog = { log: (line: string, e: unknown) => console.error(line, e) }
export function logBusy(e: unknown, where: string, now = Date.now()) {
  if (now - lastBusyLog < BUSY_LOG_MS) return
  lastBusyLog = now
  busyLog.log(`[separe] the database was locked longer than the wait allows (${where}); the request answered 503 database_busy:`, e)
}
/** Test hook: log the next busy error again. */
export const resetBusyLog = () => { lastBusyLog = 0 }

/** TES-460: a write that found the SQLite file locked (a long statement of another connection, or heavy maintenance). */
export const databaseBusy = () => new SepareError(503, 'database_busy', 'The database is busy: another process holds its write lock', {
  headers: { 'Retry-After': '5' }, hint: 'Try again in a few seconds. A heavy maintenance action (Server admin › Database & storage › Maintenance) pauses saving while it runs' })
