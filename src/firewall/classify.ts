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

export function classifyPath(path: string, method: string): RouteInfo {
  if (path.startsWith('/p/')) {
    const pid = seg(path, 3)
    if (!pid) return { pid: null, group: 'other' }
    const verEnd = path.indexOf('/', 4 + pid.length)
    const rest = verEnd < 0 ? '' : path.slice(verEnd) // "/data/query/production"
    if (rest.startsWith('/data/query/')) return { pid, group: 'query' }
    if (rest.startsWith('/data/mutate/')) return { pid, group: 'mutate' }
    // Form intake: POST /p/:pid/:ver/forms/:dataset/:type (the submissions routes below it are management).
    if (rest.startsWith('/forms/') && method === 'POST' && /^\/forms\/[^/]+\/[^/]+\/?$/.test(rest)) return { pid, group: 'forms' }
    return { pid, group: 'delivery' }
  }
  if (path.startsWith('/v1/projects/')) return { pid: seg(path, 13), group: 'management' }
  // TES-518 review: a project's dashboard (its widgets and their data) is the project's, so its firewall applies.
  if (path.startsWith('/v1/dashboards/project/')) return { pid: seg(path, 23), group: 'management' }
  if (path.startsWith('/images/') || path.startsWith('/thumbs/')) return { pid: seg(path, 8), group: 'assets' }
  if (path.startsWith('/files/')) return { pid: path.startsWith('/files/private/') ? seg(path, 15) : seg(path, 7), group: 'assets' }
  if (path === '/mcp' || path.startsWith('/mcp/')) return { pid: null, group: 'mcp' }
  if (path.startsWith('/v1/auth/') || path.startsWith('/oauth/') || path.startsWith('/.well-known/')) return { pid: null, group: 'auth' }
  if (path === '/admin' || path.startsWith('/admin/')) return { pid: null, group: 'studio' }
  if (path.startsWith('/v1/')) return { pid: null, group: 'management' }
  return { pid: null, group: 'other' }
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
