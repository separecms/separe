// WS-W (TES-260): which project a request belongs to and its route group, from the path alone (no I/O, a handful of
// string checks). Route groups are what firewall rules (and the analytics charts) talk about.
import { PROBE_MATCH, compilePaths, type FirewallRouteGroup } from '../../sdk/firewall.js'

export interface RouteInfo { pid: string | null; group: FirewallRouteGroup }

/** Second path segment, or null (`/p/<pid>/…` → `<pid>`). */
function seg(path: string, from: number): string | null {
  const end = path.indexOf('/', from)
  const s = end < 0 ? path.slice(from) : path.slice(from, end)
  return s || null
}

/**
 * The route groups by path prefix, in match order (the first that matches wins): the one list of where each group
 * lives. `pidAt` is where the project id starts; `private` marks signed, never public URLs. The project API under
 * `/p/<pid>/<version>/` is refined by classifyPath into query, mutate, forms and delivery. TES-765: robots.txt is
 * derived from this list (src/server/search-engines.ts).
 */
export const ROUTE_PREFIXES: readonly { prefix: string; group: FirewallRouteGroup; pidAt?: number; private?: boolean }[] = [
  { prefix: '/p/', group: 'delivery', pidAt: 3 },
  { prefix: '/v1/projects/', group: 'management', pidAt: 13 },
  // TES-518 review: a project's dashboard (its widgets and their data) is the project's, so its firewall applies.
  { prefix: '/v1/dashboards/project/', group: 'management', pidAt: 23 },
  { prefix: '/images/', group: 'assets', pidAt: 8 },
  { prefix: '/thumbs/', group: 'assets', pidAt: 8 },
  { prefix: '/files/private/', group: 'assets', pidAt: 15, private: true },
  { prefix: '/files/', group: 'assets', pidAt: 7 },
  { prefix: '/mcp', group: 'mcp' },
  { prefix: '/v1/auth/', group: 'auth' },
  { prefix: '/oauth/', group: 'auth' },
  { prefix: '/.well-known/', group: 'auth' },
  { prefix: '/admin', group: 'studio' },
  { prefix: '/v1/', group: 'management' },
]

/** A prefix without a trailing slash matches itself and what is below it: "/mcp" matches /mcp and /mcp/x, not /mcpx. */
const under = (path: string, prefix: string) => prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix || path.startsWith(`${prefix}/`)

export function classifyPath(path: string, method: string): RouteInfo {
  const r = ROUTE_PREFIXES.find((x) => under(path, x.prefix))
  if (!r) return { pid: null, group: 'other' }
  const pid = r.pidAt === undefined ? null : seg(path, r.pidAt)
  if (r.prefix !== '/p/') return { pid, group: r.group }
  if (!pid) return { pid: null, group: 'other' }
  const verEnd = path.indexOf('/', 4 + pid.length)
  const rest = verEnd < 0 ? '' : path.slice(verEnd) // "/data/query/production"
  if (rest.startsWith('/data/query/') || rest.startsWith('/data/graphql/')) return { pid, group: 'query' }
  if (rest.startsWith('/data/mutate/')) return { pid, group: 'mutate' }
  // Form intake: POST /p/:pid/:ver/forms/:dataset/:type (the submissions routes below it are management).
  if (rest.startsWith('/forms/') && method === 'POST' && /^\/forms\/[^/]+\/[^/]+\/?$/.test(rest)) return { pid, group: 'forms' }
  return { pid, group: 'delivery' }
}

const PROBE_GROUPS = new Set<string>(PROBE_MATCH.routeGroup)
const PROBE_RE = compilePaths(PROBE_MATCH.path)
/**
 * TES-764: a request for a secret file or a script this server never serves (.env, .git/, *.php, …): the match of the
 * "Secret-file probes" firewall preset (sdk/firewall-presets.js PROBE_MATCH), used by analytics to tag scanner traffic.
 */
export function isProbePath(path: string): boolean {
  return !!PROBE_RE && PROBE_GROUPS.has(classifyPath(path, 'GET').group) && PROBE_RE.test(path)
}

/** TES-764: a path outside the API, the media, sign-in, MCP and the Studio (route group `other`): nothing Separe serves there but its few public pages. */
export function isStrayPath(path: string): boolean {
  return classifyPath(path, 'GET').group === 'other'
}
