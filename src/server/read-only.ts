// TES-460 (review of the write pause): POSTs that still answer while saving is paused by heavy SQLite maintenance
// (src/store/maintenance/pause.ts). A route declares it where it is registered:
//
//   p.post('/data/doc/:dataset', async (c) => …)
//   allowWhilePaused(p, 'POST', '/data/doc/:dataset')
//
// Reads that take a body (GROQ, validation, previews of a computation) and routes that handle the pause themselves
// (MCP, the maintenance route, "Stay signed in", whose touch waits in the deferred queue). Every other POST, PUT, PATCH
// and DELETE answers 503 maintenance_in_progress while the pause lasts; a write that slips through still fails fast
// (busy_timeout 0) and answers the same. The check matches the request against the app's registered routes, so a route
// mounted under a base path (app.route) is matched by its full path.
import type { Hono } from 'hono'

const ALLOWED = new WeakSet<object>()
/** Hono marks a handler it wrapped while mounting a sub-app with the original (hono/utils/constants COMPOSED_HANDLER). */
const COMPOSED = '__COMPOSED_HANDLER'

/**
 * Declare a route registered on `app` (just before) that answers while saving is paused: a read, or a route that handles
 * the pause itself. Throws when no such route is registered (a typo would silently refuse the route).
 */
export function allowWhilePaused(app: Hono<any>, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string): void {
  const found = app.routes.filter((r) => r.method === method && r.path === path)
  if (!found.length) throw new Error(`allowWhilePaused: no ${method} ${path} registered`)
  for (const r of found) ALLOWED.add(r.handler)
}

export interface PausedRoute { method: string; path: string; re: RegExp }

const compiled = new WeakMap<object, PausedRoute[]>()
const toRegExp = (path: string) => new RegExp(`^${path.split('/').map((s) => (s.startsWith(':') ? '[^/]+' : s === '*' ? '.*' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')}/?$`)

/** The routes of an app that answer while saving is paused. */
export function routesAllowedWhilePaused(http: Hono<any>): PausedRoute[] {
  let list = compiled.get(http)
  if (list) return list
  list = http.routes
    .filter((r) => r.method !== 'ALL' && (ALLOWED.has(r.handler) || ALLOWED.has((r.handler as unknown as Record<string, object>)[COMPOSED] ?? {})))
    .map((r) => ({ method: r.method, path: r.path, re: toRegExp(r.path) }))
  compiled.set(http, list)
  return list
}

/** Does this request reach a route that answers while saving is paused? */
export function allowedWhilePaused(http: Hono<any>, method: string, path: string): boolean {
  return routesAllowedWhilePaused(http).some((r) => r.method === method && r.re.test(path))
}
