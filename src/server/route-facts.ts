// TES-894: what the server has to know about a route besides its handler, declared where the route is registered:
//
//   export function registerNotes(http: Http, app: App, h: Helpers) {
//     const r = http.scope({ base: '/p/:pid/:ver' })
//     r.get('/notes/:dataset', (c) => …)
//     r.delete('/notes/:dataset/:id', { dryRun: true }, (c) => …)
//   }
//
// `http` is a `Routes`: every route takes the facts of its scope, and its own facts win. The composition root opens the
// scope of an area (`module: 'core'`, or the optional module from src/modules/index.ts), so a route file says only what
// differs. Nothing else lists routes by path: the module gate, the write pause, the read-only guard of archived projects
// (src/server/http.ts), "See as" (src/identity/see-as.ts), the guard of tokens with an agent policy, and call_api's dry runs
// and reads (src/mcp/dispatch.ts) ask the matched route for its facts.
//
// It fails closed. Registering a route outside a scope that names a module throws, and so do a route registered on the
// Hono app itself and a write route without an agent tier (`assertRouteFacts`): the server does not start. The agent
// tiers stay in one table (src/auth/agent-boundaries.ts), which a reviewer reads at a glance.
//
// test/route-facts.test.ts keeps the facts of every route in test/fixtures/route-facts.txt.
import type { Context, Handler, Hono, MiddlewareHandler } from 'hono'
import { matchedRoutes } from 'hono/route'
import type { RouterRoute } from 'hono/types'
import type { ModuleName } from '../modules.ts'
import type { Env } from './routes/shared.ts'

export interface RouteFacts {
  /** The optional module the route belongs to (404 module_disabled while it is off), or 'core': always served. */
  module: ModuleName | 'core'
  /** Modules that open the route too: comment routes serve a note's discussion while only the notes part is on. */
  openedBy?: readonly ModuleName[]
  /**
   * Who asks whether the module is on. 'gate' (the default): the HTTP layer, before the permission, for the project in
   * the path (`:pid`), else for the instance. 'route': the route itself, after its permission check (h.levelCaller at an
   * organization's level, which the gate cannot judge); test/route-facts.test.ts checks that it does.
   */
  moduleCheck?: 'gate' | 'route'
  /** Takes a dry run (`dryRun: true` in the body or `?dryRun=true`): call_api offers it, and it needs no approval. */
  dryRun?: boolean
  /**
   * TES-1002: a write method whose handler only reads: the question is in the body because it is too long for an address
   * (GROQ, a list of ids, an unsaved definition). It is served like a GET wherever writes are refused: in "See as"
   * without changes, for a token with an agent policy, in an archived project, during a write pause (it implies
   * `whileReadOnly` and `whilePaused`) and as a read of call_api. The CSRF check does not read it.
   *
   * Declare it only after reading the handler. A count, a log entry or a cache is fine. Not a read: storing or minting
   * anything (a token, a run), spending AI money, and reaching an address or a service outside Separe, also to look.
   */
  reads?: boolean
  /**
   * TES-460: a write method that answers while saving is paused by heavy SQLite maintenance: a read (`reads` sets it),
   * or a route that handles the pause itself (MCP, the maintenance route, "Stay signed in"). Every other write answers 503 maintenance_in_progress (src/store/maintenance/pause.ts).
   */
  whilePaused?: boolean
  /**
   * TES-209, TES-894: a write method that is served while the project (archived, or its organization suspended) or the
   * organization itself (suspended) is read-only: a read (`reads` sets it), the project's lifecycle, or taking access or
   * work away. It may never create, switch on, extend, widen or move anything, or leave somebody with more than before.
   * Every other write is refused there: by the guard of src/server/http.ts for a project, by orgCaller
   * (src/organizations/access.ts, `write: 'removes'`) for an organization.
   */
  whileReadOnly?: boolean
  /** TES-833: the bearer token is another service's own (a chat platform's signed event), which the route verifies. */
  ownCredential?: boolean
  /**
   * TES-993: answers from every address while Allowed addresses is on (src/auth/allowed-addresses.ts): public files,
   * share and preview links, form and webhook intake, health. From an address that is not on the list a session cookie
   * is ignored there, so the route must do nothing for a session that an anonymous visitor may not have. Without the
   * fact, a request with a session cookie is refused: a new route is covered by default.
   */
  fromAnywhere?: boolean
  /** TES-434: the Studio's housekeeping (presence), not counted toward the organization's apiRequestsPerMonth. */
  uncounted?: boolean
}
/** What one route or a scope adds to the facts around it. */
export type RouteOptions = Partial<RouteFacts>

/** The facts of each registered route, keyed by the router's own entry (one handler can serve two routes). */
const FACTS = new WeakMap<RouterRoute, RouteFacts>()
export const factsOf = (r: RouterRoute): RouteFacts | undefined => FACTS.get(r)

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete' | 'options' | 'all'
interface Register {
  <P extends string>(path: P, handler: Handler<Env, P>): void
  <P extends string>(path: P, facts: RouteOptions, handler: Handler<Env, P>): void
}

/** The registration helper every route goes through: Hono's methods with the route's facts as an optional second argument. */
export class Routes {
  readonly #http: Hono<Env>
  readonly #root: Hono<Env>
  readonly #facts: RouteOptions
  readonly get: Register
  readonly post: Register
  readonly put: Register
  readonly patch: Register
  readonly delete: Register
  readonly options: Register
  readonly all: Register

  constructor(http: Hono<Env>, facts: RouteOptions = {}, root: Hono<Env> = http) {
    this.#http = http
    this.#root = root
    this.#facts = facts
    this.get = this.#register('get')
    this.post = this.#register('post')
    this.put = this.#register('put')
    this.patch = this.#register('patch')
    this.delete = this.#register('delete')
    this.options = this.#register('options')
    this.all = this.#register('all')
  }

  /** Routes that share facts, below `base` when it is given. */
  scope({ base, ...facts }: RouteOptions & { base?: string }): Routes {
    return new Routes(base ? this.#http.basePath(base) as Hono<Env> : this.#http, { ...this.#facts, ...facts }, this.#root)
  }

  /** A route of several methods (`['GET', 'HEAD']`). */
  on<P extends string>(methods: string[], path: P, handler: Handler<Env, P>): void
  on<P extends string>(methods: string[], path: P, facts: RouteOptions, handler: Handler<Env, P>): void
  on(methods: string[], path: string, a: RouteOptions | Handler<Env>, b?: Handler<Env>): void {
    this.#record((handler) => this.#http.on(methods, path, handler), `${methods.join(',')} ${path}`, a, b)
  }

  /** Middleware: it has no facts and serves no route. */
  use(path: string, middleware: MiddlewareHandler<Env>): void { this.#http.use(path, middleware) }

  #register(method: Method): Register {
    return (path: string, a: RouteOptions | Handler<Env, any>, b?: Handler<Env, any>) => this.#record((handler) => this.#http[method](path, handler), `${method.toUpperCase()} ${path}`, a, b)
  }

  #record(add: (handler: Handler<Env>) => unknown, name: string, a: RouteOptions | Handler<Env>, b?: Handler<Env>): void {
    const own = typeof a === 'function' ? this.#facts : { ...this.#facts, ...a }
    const facts = own.reads ? { ...own, whilePaused: true, whileReadOnly: true } : own
    if (!facts.module) throw new Error(`${name} has no module: register it in a scope that names one ('core', or an optional module of src/modules.ts)`)
    const from = this.#root.routes.length
    add(typeof a === 'function' ? a : b!)
    for (const r of this.#root.routes.slice(from)) FACTS.set(r, facts as RouteFacts)
  }
}

/** The route that answers a request: the first one that matches, as Hono runs them. */
export interface MatchedRoute { route: RouterRoute; facts: RouteFacts }
function firstWithFacts(routes: RouterRoute[]): MatchedRoute | null {
  for (const route of routes) {
    const facts = FACTS.get(route)
    if (facts) return { route, facts }
  }
  return null
}

/** The route of this request, or null when none matches (404). The router matched it already; this only looks it up. */
export function routeOf(c: Context<Env>): MatchedRoute | null {
  let m = c.get('route')
  if (m === undefined) c.set('route', m = firstWithFacts(matchedRoutes(c)))
  return m
}

/** The route a method and path would reach (call_api and the agent boundaries ask before the call runs). */
export function routeAt(http: Pick<Hono<any>, 'router'>, method: string, path: string): MatchedRoute | null {
  const [handlers] = http.router.match(method === 'HEAD' ? 'GET' : method, path) as [[[unknown, RouterRoute], unknown][], unknown]
  return firstWithFacts(handlers.map(([[, route]]) => route))
}

/** A concrete path of a route pattern (parameters are "x"), for the tables that judge paths. */
export const samplePath = (pattern: string) => pattern.replace(/:[a-zA-Z]+(\{[^}]*\})?\??/g, 'x').replace(/\*$/, 'x')

/**
 * Fail closed at startup: every route has facts, and every write route a tier for agents (`hasTier`: ROUTE_RULES of
 * src/auth/agent-boundaries.ts). Middleware is registered for every method and has no facts.
 */
export function assertRouteFacts(http: Pick<Hono<any>, 'routes'>, hasTier: (method: string, path: string) => boolean): void {
  const bare = http.routes.filter((r) => r.method !== 'ALL' && !FACTS.has(r)).map((r) => `${r.method} ${r.path}`)
  if (bare.length) throw new Error(`Routes registered without facts (use the Routes of src/server/route-facts.ts): ${bare.join(', ')}`)
  const untiered = http.routes.filter((r) => !['ALL', 'GET', 'HEAD', 'OPTIONS'].includes(r.method) && !hasTier(r.method, samplePath(r.path))).map((r) => `${r.method} ${r.path}`)
  if (untiered.length) throw new Error(`Write routes without an agent tier (add them to ROUTE_RULES in src/auth/agent-boundaries.ts): ${untiered.join(', ')}`)
}
