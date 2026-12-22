// TES-894: the module of the route a path reaches (any method), 'core', or null when no route has the path.
import type { Hono } from 'hono'
import { routeAt } from '../src/server/route-facts.ts'

export function moduleAt(http: Pick<Hono<any>, 'router'>, path: string): string | null {
  for (const method of ['GET', 'POST', 'PATCH', 'PUT', 'DELETE']) {
    const m = routeAt(http, method, path)
    if (m) return m.facts.module
  }
  return null
}
