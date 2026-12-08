// TES-357: request ids. Every response carries `X-Request-Id`: the caller's own id when it sends a valid one (a proxy's
// or a client's correlation id), otherwise one generated here. The request log stores it, so a user who reports a
// failing request can quote the id and an admin finds the request by it.
import { randomBytes } from 'node:crypto'
import type { Context } from 'hono'

/** Ids a caller may choose: 1 to 128 characters of letters, digits and . _ : - (anything else is replaced). */
const VALID = /^[A-Za-z0-9._:-]{1,128}$/
/** A random per-process prefix plus a counter: unique, short, sortable within a process, no randomness per request. */
const PREFIX = randomBytes(6).toString('base64url').replace(/[-_]/g, 'x')
let counter = 0

export function newRequestId(): string {
  counter = (counter + 1) % Number.MAX_SAFE_INTEGER
  return `${PREFIX}-${counter.toString(36)}`
}

/** The request id of a request (the caller's, when valid) or null when the header is absent or invalid. */
export function callerRequestId(header: string | undefined): string | null {
  return header && VALID.test(header) ? header : null
}

/** Middleware: sets c.var.requestId and the X-Request-Id response header (errors included). Mount it first. */
export function requestIdMiddleware() {
  return async (c: Context<any>, next: () => Promise<void>) => {
    const id = callerRequestId(c.req.header('x-request-id')) ?? newRequestId()
    c.set('requestId', id)
    await next()
    // Written into the finished response's headers directly (TES-256: c.header() after the handler rebuilds the Response).
    try { c.res.headers.set('X-Request-Id', id) } catch { c.header('X-Request-Id', id) }
  }
}
