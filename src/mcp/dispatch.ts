// WS-O (TES-200): management MCP tools are thin adapters over the HTTP API. They run the real route in-process with
// the agent's principal, so every permission check, validation rule, side effect and audit entry is exactly the one a
// human or script gets over HTTP. The principal travels in the Hono env under a private symbol: requests from the
// network can never set it (the node server passes its own bindings there).
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import type { Hono } from 'hono'
import { factsOf, routeAt } from '../server/route-facts.ts' // TES-894

const INTERNAL = Symbol('separe.internalPrincipal')
/** TES-517 (B14): set only by PATCH …/retention, the one route that changes a project's log retention. */
const RETENTION = Symbol('separe.retentionWrite')
const apps = new WeakMap<App, Hono<any>>()

/** The routes of the app made last, for readsAt(): what a route declares is the same in every app of the process. */
let latest: Hono<any> | undefined

/** Called once by createHttpApp(). */
export function registerInternalHttp(app: App, http: Hono<any>) { apps.set(app, http); latest = http }

/**
 * TES-1002: does the route of this method and path only read (`reads` of src/server/route-facts.ts)? For what judges a
 * call without an app at hand (parseCall). False for an unknown route and before the server has routes: then it is a write.
 */
export const readsAt = (method: string, path: string): boolean => !!latest && !!routeAt(latest, method, path)?.facts.reads

/** 0.17: the HTTP route table (call_api, describe_api); `dryRun` is declared with the route (src/server/route-facts.ts). */
export function routeTable(app: App): { method: string; path: string; handler: unknown; dryRun: boolean }[] {
  return (apps.get(app)?.routes ?? []).map((r) => ({ method: r.method, path: r.path, handler: r.handler, dryRun: !!factsOf(r)?.dryRun }))
}

/** TES-712: the registered route (`METHOD pattern`) that answers a concrete path and whether it takes a dry run; null for none (plugin routes). */
export function routeFor(app: App, method: string, path: string): { key: string; dryRun: boolean } | null {
  const http = apps.get(app)
  const m = http && routeAt(http, method, path)
  return m && m.route.method === method ? { key: `${method} ${m.route.path.replace(/\/$/, '')}`, dryRun: !!m.facts.dryRun } : null
}

/** True on the retention route's own writes through an area's settings route (never from the network or a tool). */
export function retentionWrite(env: unknown): boolean {
  return !!env && typeof env === 'object' && (env as Record<symbol, unknown>)[RETENTION] === true
}

/** The principal of an internal dispatch, or undefined for requests from the network. */
export function internalPrincipal(env: unknown): Principal | undefined {
  return env && typeof env === 'object' ? (env as Record<symbol, Principal | undefined>)[INTERNAL] : undefined
}

export interface ApiCall {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  query?: Record<string, string | number | boolean | undefined | null>
  body?: unknown
  /** Raw body (NDJSON for imports, file bytes for uploads); sent as-is with `contentType`. */
  raw?: string | Uint8Array
  contentType?: string
}

/** Run an HTTP API route in-process as `principal`. Error envelopes become SepareErrors (status, code, details, hint kept). */
export async function callApi<T = any>(app: App, principal: Principal, call: ApiCall, o: { retention?: boolean } = {}): Promise<T> {
  const http = apps.get(app)
  if (!http) throw new Error('Internal HTTP dispatch is not available (createHttpApp was not called)')
  const qs = new URLSearchParams()
  for (const [k, v] of Object.entries(call.query ?? {})) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v))
  const headers: Record<string, string> = {}
  let body: BodyInit | undefined
  if (call.raw !== undefined) { body = call.raw as BodyInit; headers['content-type'] = call.contentType ?? 'application/octet-stream' }
  else if (call.body !== undefined) { body = JSON.stringify(call.body); headers['content-type'] = 'application/json' }
  const url = `${new URL(app.config.publicUrl).origin}${call.path}${qs.size ? `?${qs}` : ''}`
  const res = await http.request(url, { method: call.method, headers, body }, { [INTERNAL]: principal, ...(o.retention ? { [RETENTION]: true } : {}) })
  const text = await res.text()
  let json: any
  try { json = text ? JSON.parse(text) : null } catch { json = undefined }
  if (!res.ok) {
    const e = json?.error
    throw new SepareError(res.status, typeof e?.code === 'string' ? e.code : 'request_failed', typeof e?.message === 'string' ? e.message : text.slice(0, 300) || `HTTP ${res.status}`,
      { details: e?.details, hint: e?.hint })
  }
  return (json === undefined ? text : json) as T
}
