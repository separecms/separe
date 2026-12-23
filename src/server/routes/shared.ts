// Shared types and helpers for route modules.
import type { Context } from 'hono'
import type { MatchedRoute, Routes } from '../route-facts.ts' // TES-894
import { resolve } from 'node:path'
import type { Access, Principal } from '../../auth/permissions.ts'
import type { Permission, Perspective, User } from '../../store/types.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import type { FirewallContextDecision } from '../../firewall/index.ts' // WS-W
import type { RouteInfo } from '../../firewall/classify.ts' // WS-W
import type { SessionEndReason, SessionRow } from '../../store/sqlite/admin-store.ts' // TES-429
import type { Ctx } from '../../content/service.ts'
import { isObj } from '../../lib/json.ts'
import type { Level, LevelCaller, LevelOptions } from './levels.ts'

/** `internal` is set for in-process dispatches from MCP management tools (src/mcp/dispatch.ts). */
export type Env = { Variables: { principal: Principal; internal?: boolean
  /** TES-357: the request id (X-Request-Id), set by src/server/request-id.ts. */
  requestId?: string
  /** WS-W: the firewall decision for this request (contract with analytics). */
  firewall?: FirewallContextDecision
  /** WS-W: route info of a request whose firewall evaluation waits for authentication. */
  firewallRoute?: RouteInfo
  /** TES-417: the project id of a project host (`<projectId>.<base>`), set for requests to the project API there. */
  projectHost?: string
  /** TES-429: the session row of a cookie sign-in. */
  session?: SessionRow
  /** TES-429: the request carried a session cookie that no longer signs in, and why (401s say so). */
  sessionEnded?: SessionEndReason
  /** TES-993: refused by Allowed addresses; 'person' when the request carried a session that signs in. */
  addressRefused?: 'person' | 'unknown'
  /** TES-902: the status of a refusal (401, 403) that the project boundary answered as an unknown project (404). */
  refusedAs?: number
  /** TES-894: the route the request matched, with its facts (src/server/route-facts.ts routeOf); null for none. */
  route?: MatchedRoute | null } }
/** What a register function gets: Hono's methods, with the facts of each route (src/server/route-facts.ts). */
export type Http = Routes
export const ROOT = resolve(import.meta.dirname, '../../..')
export const PERSPECTIVES: Perspective[] = ['published', 'drafts', 'raw']
/** 0.17 (TES-316): the API version of a data-plane route (`/p/:pid/:ver/…`): v1 or a date like Sanity's v2025-02-19. */
export function checkApiVersion(ver: string | undefined): void {
  if (!ver || !/^v(1|\d{4}-\d{2}-\d{2})$/.test(ver)) throw new SepareError(404, 'not_found', 'API version must be v1 or vYYYY-MM-DD', { hint: 'Use /p/<project>/v1/… or a dated version such as /p/<project>/v2025-02-19/…' })
}

/**
 * TES-316 (H10): the one rule for integer query parameters of list routes (`limit`, `offset`). Absent or empty: `def`.
 * Not an integer, or below `min` (default 1): 400 bad_request with a hint. Above `max`: capped at `max`, like a page size.
 */
export function queryInt(raw: string | undefined, o: { def: number; max?: number; min?: number; name?: string }): number {
  if (raw === undefined || raw === '') return o.def
  const name = o.name ?? 'limit', min = o.min ?? 1
  const n = Number(raw)
  if (!/^\s*-?\d+\s*$/.test(raw) || n < min) {
    throw badRequest(`${name} must be an integer of at least ${min}`, { [name]: raw, min, ...(o.max !== undefined ? { max: o.max } : {}) },
      `Pass ${name}=<integer>${o.max !== undefined ? ` from ${min} to ${o.max} (larger values are capped)` : ` of at least ${min}`}, or leave it out for ${o.def}`)
  }
  return o.max !== undefined ? Math.min(n, o.max) : n
}

/** The JSON body as an object; `{}` when there is none or it is not an object. */
export async function objectBody(h: Pick<Helpers, 'body'>, c: Context<Env>): Promise<Record<string, unknown>> {
  const b = await h.body(c).catch(() => ({}))
  return isObj(b) ? b : {}
}

/** `dryRun` from the body or the query (`?dryRun=true`), and the body without it. Not a boolean in the body: 400. */
export function dryRunOf(c: Context<Env>, b: Record<string, unknown>): { dry: boolean; rest: Record<string, unknown> } {
  if (b.dryRun !== undefined && typeof b.dryRun !== 'boolean') throw new SepareError(400, 'bad_request', 'dryRun must be true or false')
  const { dryRun, ...rest } = b
  return { dry: dryRun === true || c.req.query('dryRun') === 'true', rest }
}

/** A response that carries private data: no shared or browser cache keeps it. */
export const noStore = (c: Context<Env>) => c.header('Cache-Control', 'private, no-store')

export interface Helpers {
  userOf(c: Context<Env>): User
  access(c: Context<Env>, pid: string): Access
  /**
   * `access` for a route that names the project outside its path (/v1/dashboards/project/:id, ?scope=project:<id>), where
   * the HTTP error handler cannot apply the project boundary: 401 for anonymous callers, and for people and tokens
   * outside the project the answer of an unknown one (src/auth/project-boundary.ts).
   */
  accessInside(c: Context<Env>, pid: string): Access
  need(a: Access, perm: Permission, dataset?: string): void
  /**
   * The context of a data-plane route (/p/:pid/:ver/…): the API version is checked, then the project, the dataset
   * (`dsName`, else the route's `dataset` parameter, else the project's default) and the caller's access there. It
   * checks no permission: public reads are anonymous, so each route decides with `need` or `can`.
   */
  pctx(c: Context<Env>, dsName?: string): Ctx
  /** The JSON body: an object or an array ({} when empty). `null`, numbers and strings are 400 bad_request; `nullable` lets a route take JSON `null` (a reset). */
  body<T = any>(c: Context<Env>, opts?: { nullable?: boolean }): Promise<T>
  bool(v: string | undefined): boolean
  instanceAdmin(c: Context<Env>): User
  /**
   * TES-475: read-only instance operations (health, metrics, analytics summaries, database statistics, backup status,
   * updates): the instance admin or an instance token with the `ops` scope. Returns the principal (dispatch it on).
   */
  instanceOps(c: Context<Env>): Principal
  /** TES-429: a remembered session gets a persistent cookie until its deadline, any other a browser-session cookie. */
  setSessionCookie(c: Context<Env>, value: string, session: SessionRow): void
  /** WS-S (TES-214): is `origin` this instance (request host, any scheme, or SEPARE_PUBLIC_URL)? */
  isSelfOrigin(c: Context<Env>, origin: string | undefined): boolean
  /**
   * TES-878: the caller of a route served at the instance, an organization and a project (src/server/routes/levels.ts):
   * the level's check, the module switch at the caller's level, and whether the caller may change what the level stores.
   */
  levelCaller(c: Context<Env>, level: Level, opts?: LevelOptions): LevelCaller
}
