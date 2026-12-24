// TES-517 (B6): the one Server-Sent Events response behind the live streams (content changes, analytics, activity).
//
// The response is a plain ReadableStream: @hono/node-server writes every chunk to the socket as it is enqueued (no
// compression middleware exists, and X-Accel-Buffering: no keeps nginx from buffering). Every stream gets the same
// rules:
//   - `retry: 3000` first, so a browser reconnects three seconds after a drop;
//   - a connection slot (taken by the caller, released here whatever ends the stream);
//   - a maximum age, after which the client is asked to `reconnect`;
//   - a reader that stops reading is dropped with `reconnect` / `slow_consumer` once its backlog passes the limit
//     (it comes back with Last-Event-ID) instead of being buffered without bound;
//   - a heartbeat (driven by the hub, src/lib/stream-hub.ts) that re-checks the reader and sends `ping`; a reader
//     whose credentials are gone gets `goaway`.
import type { Context } from 'hono'
import { getCookie } from 'hono/cookie'
import type { App } from './context.ts'
import type { Principal } from '../auth/permissions.ts'
import { recheckSeeAs } from '../identity/see-as.ts' // TES-493
import { recheckSession } from '../auth/sso/reach.ts' // TES-582
import { recheckInstancePrincipal } from '../identity/instance-tokens.ts' // TES-475
import type { Env } from './routes/shared.ts'
import { cookieName } from '../auth/cookie-name.ts' // TES-746: the port in the cookie name on loopback hosts

const enc = new TextEncoder()
const HIGH_WATER = 16 * 1024
/** Bytes a stream may queue for a reader that does not read, unless the caller says otherwise. */
export const SSE_MAX_BACKLOG_BYTES = 1024 * 1024

/** One SSE frame. `event: null` is the default `message` type (EventSource.onmessage). */
export const sseFrame = (event: string | null, data: unknown, id?: string | number | null): Uint8Array =>
  enc.encode(`${id ? `id: ${id}\n` : ''}${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`)

export interface SseSink {
  /** Write one frame (dropped once the stream ended). */
  send(event: string | null, data: unknown, id?: string | number | null): void
  /** End the stream, with a last `{ type: event, at, …data }` frame when an event is named. */
  end(event?: string, data?: Record<string, unknown>): void
  /** For the hub: one heartbeat (re-check the reader, then `ping`). */
  beat(): void
  /** For the hub: the server is closing. */
  close(reason: string): void
}

export interface SseOptions {
  /** The reader's connection slot (hub.admit); released when the stream ends. */
  slot: { release(): void }
  maxAgeMs: number
  /** Default SSE_MAX_BACKLOG_BYTES. */
  maxBacklogBytes?: number
  /**
   * Is the reader still allowed to read this stream? Runs on every heartbeat. false ends it with `goaway` /
   * `unauthorized`; a string is the reason (`forbidden`).
   */
  check: () => boolean | string
  /** What a closing hub sends: `goaway` (default), or `reconnect` for streams a client resumes on the next server. */
  closeEvent?: 'goaway' | 'reconnect'
  /**
   * Subscribe and write the first frames (`welcome`, a backlog). Runs synchronously when the stream starts, so no
   * event slips between a replay and the subscription. Returns the unsubscribe function.
   */
  open: (sink: SseSink) => () => void
}

export function sseStream(c: Context<Env>, o: SseOptions): Response {
  const maxBacklog = o.maxBacklogBytes ?? SSE_MAX_BACKLOG_BYTES
  let cleanup = () => { o.slot.release() }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false
      const end = (event?: string, data?: Record<string, unknown>) => {
        if (closed) return
        if (event) { try { controller.enqueue(sseFrame(event, { type: event, at: new Date().toISOString(), ...data })) } catch { /* closed */ } }
        closed = true
        cleanup()
        try { controller.close() } catch { /* already closed */ }
      }
      const send = (event: string | null, data: unknown, id?: string | number | null) => {
        if (closed) return
        // The backlog is measured in bytes: the stream's queue counts chunk sizes (see the strategy below).
        if (HIGH_WATER - (controller.desiredSize ?? 0) > maxBacklog) { end('reconnect', { reason: 'slow_consumer' }); return }
        try { controller.enqueue(sseFrame(event, data, id)) } catch { end() }
      }
      const sink: SseSink = {
        send, end,
        beat: () => {
          let ok: boolean | string = false
          try { ok = o.check() } catch { ok = false }
          if (ok !== true) { end('goaway', { reason: ok || 'unauthorized' }); return }
          send('ping', { type: 'ping', at: new Date().toISOString() })
        },
        close: (reason) => end(o.closeEvent ?? 'goaway', { reason }),
      }
      const maxAge = setTimeout(() => end('reconnect', { reason: 'max_age' }), o.maxAgeMs)
      maxAge.unref?.()
      const onAbort = () => end()
      c.req.raw.signal?.addEventListener('abort', onAbort)
      let unsubscribe = () => {}
      let released = false
      cleanup = () => {
        if (released) return
        released = true
        clearTimeout(maxAge); unsubscribe(); o.slot.release(); c.req.raw.signal?.removeEventListener('abort', onAbort)
      }
      controller.enqueue(enc.encode('retry: 3000\n\n'))
      try { unsubscribe = o.open(sink) } catch (e) { end(); throw e }
      if (closed) unsubscribe() // ended while opening (a slow consumer on the backlog)
    },
    cancel() { cleanup() },
  }, { highWaterMark: HIGH_WATER, size: (chunk) => chunk.byteLength })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-store, no-transform', 'x-accel-buffering': 'no', vary: 'Authorization, Cookie' },
  })
}

/**
 * The reader's credentials as they are now: a stream re-checks them on every heartbeat, so a revoked token, an ended
 * session or a see-as switch closes it. Returns a function that answers the current principal, or null when the
 * credentials are gone. `other` decides for principals without a credential to look up (anonymous readers).
 */
export function principalRecheck(app: App, c: Context<Env>, other: (p: Principal) => Principal | null): () => Principal | null {
  const principal = c.get('principal')
  const secret = c.req.header('authorization')?.startsWith('Bearer ') ? c.req.header('authorization')!.slice(7).trim() : null
  const cookie = getCookie(c, cookieName(c, 'separe_session'))
  return () => {
    const inst = recheckInstancePrincipal(app, principal, secret) // TES-475
    if (inst !== undefined) return inst
    if (principal.kind === 'token' && principal.token.credential === 'organization') {
      // WS-O3: an organization token (its per-project view): still valid, and the project still in its organization.
      const ot = secret ? app.identity.orgs.tokenBySecret(secret) : undefined
      if (!ot || ot.id !== principal.token.id) return null
      return !principal.token.organizationId || app.identity.orgs.ofProject(principal.token.projectId) === ot.organizationId ? principal : null
    }
    if (principal.kind === 'token') { const t = secret ? app.admin.tokenBySecret(secret) : undefined; return t && t.id === principal.token.id ? { kind: 'token', token: t } : null }
    if (principal.kind === 'organization') return secret && app.identity.orgs.tokenBySecret(secret) ? principal : null
    if (principal.kind === 'user' && cookie) {
      const s = app.admin.session(cookie, { touch: false })
      if (!s) return null
      // TES-493: a stream opened in "See as another user" goes on while that mode is on; one opened before it ends.
      const seen = recheckSeeAs(app, principal, s.session.idHash)
      if (seen === null) return null
      return recheckSession(app, principal, s) // TES-582: the session's limit as it is now; null when it ended with its sign-in
    }
    return other(principal)
  }
}
