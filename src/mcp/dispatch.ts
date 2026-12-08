// WS-O (TES-200): management MCP tools are thin adapters over the HTTP API. They run the real route in-process with
// the agent's principal, so every permission check, validation rule, side effect and audit entry is exactly the one a
// human or script gets over HTTP. The principal travels in the Hono env under a private symbol: requests from the
// network can never set it (the node server passes its own bindings there).
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { DRY_RUN_ROUTES } from './dry-runs.ts'

const INTERNAL = Symbol('separe.internalPrincipal')
/** TES-517 (B14): set only by PATCH …/retention, the one route that changes a project's log retention. */
const RETENTION = Symbol('separe.retentionWrite')
interface Requester { request(input: string, init?: RequestInit, env?: unknown): Response | Promise<Response>; routes?: { method: string; path: string; handler: unknown }[] }
const apps = new WeakMap<App, Requester>()

/** Called once by createHttpApp(). */
export function registerInternalHttp(app: App, http: Requester) { apps.set(app, http) }

/** 0.17: the HTTP route table (call_api, describe_api); `dryRun` is declared in ./dry-runs.ts (DEAD-2), never guessed. */
export function routeTable(app: App): { method: string; path: string; handler: unknown; dryRun: boolean }[] {
  const http = apps.get(app)
  return (http?.routes ?? []).map((r) => ({ ...r, dryRun: DRY_RUN_ROUTES.has(`${r.method} ${r.path.replace(/\/$/, '')}`) }))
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
