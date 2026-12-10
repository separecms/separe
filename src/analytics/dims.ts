// TES-361 (0.32, M1): the dimensions every recorded request carries besides its route and caller: request tag,
// client, origin, source and the document types it touched. Pure functions; the collector calls them on the request
// path (cheap: header reads and a cached parse per distinct query text) and the filters and reports use the names.
//
//   tag      `?tag=` or `X-Separe-Tag`, Sanity's rule [A-Za-z0-9._-]{1,75}; invalid → 400 invalid_tag
//   client   `X-Separe-Client: <name>/<version>`, else the MCP clientInfo of the credential, else the User-Agent family;
//            normalized to "<name>/<major>"
//   origin   the Origin header, else the Referer's origin (scheme, host and port only)
//   source   studio | website | server | mcp | cli | plugin | scanner | other
//            TES-764: scanner = a probe for a secret file or script (src/firewall/classify.ts isProbePath), or an
//            anonymous request without Origin and without a Separe client for an address Separe never serves
//   types    document types the request read or wrote (at most 5): the `_type` comparisons of a GROQ filter, and the
//            `_type` of documents read by id or written
import { SepareError } from '../lib/errors.ts'
import { parse, type Node } from '../query/parser.ts'

export const SOURCES = ['studio', 'website', 'server', 'mcp', 'cli', 'plugin', 'scanner', 'other'] as const
export type Source = typeof SOURCES[number]

/** Sanity's request tag rule. */
export const TAG_RE = /^[A-Za-z0-9._-]{1,75}$/
export const MAX_TYPES = 5

export function invalidTag(tag: string): SepareError {
  return new SepareError(400, 'invalid_tag', `Invalid request tag "${tag.slice(0, 100)}"`, {
    details: { tag: tag.slice(0, 100), pattern: TAG_RE.source },
    hint: 'A tag is 1 to 75 characters of letters, digits, ".", "_" and "-", e.g. website.blog.post (set it with ?tag= or the X-Separe-Tag header)',
  })
}

/** The request tag of a request, validated; null without one. Throws 400 invalid_tag. */
export function tagOf(query: string | undefined | null, header: string | undefined | null): string | null {
  const t = query ?? header
  if (t === undefined || t === null || t === '') return null
  if (!TAG_RE.test(t)) throw invalidTag(t)
  return t
}

/**
 * "name/1.2.3" → "name/1", and "name/0.32.1" → "name/0.32" (before 1.0 the minor is the breaking level, so a bare "0"
 * says nothing); names are lower-cased and limited to 40 characters. Null for anything unusable.
 */
export function normalizeClient(raw: string | null | undefined): string | null {
  if (!raw) return null
  const m = /^\s*([A-Za-z0-9@._+-]{1,40})(?:[/ ]v?(\d{1,6})(?:\.(\d{1,6}))?)?/.exec(raw)
  if (!m) return null
  if (m[2] === undefined) return m[1].toLowerCase()
  const major = Number(m[2])
  return `${m[1].toLowerCase()}/${major === 0 && m[3] !== undefined ? `0.${Number(m[3])}` : major}`
}

/** The name part of a client ("separe-studio/0" → "separe-studio"). */
export const clientName = (client: string | null): string | null => (client ? client.split('/')[0] : null)

// Families of User-Agent strings, most specific first. Each maps to a client name; the major version is taken from
// the matching token. Browsers report their own name (Edge and Opera before Chrome, Chrome before Safari).
const UA_FAMILIES: [RegExp, string][] = [
  [/\b(GPTBot|ClaudeBot|Claude-User|anthropic-ai|CCBot|PerplexityBot|Bytespider|Amazonbot|Applebot|bingbot|Googlebot|YandexBot|DuckDuckBot|AhrefsBot|SemrushBot|facebookexternalhit)\/?(\d+)?/i, ''],
  [/\bEdg(?:e|A|iOS)?\/(\d+)/, 'edge'],
  [/\bOPR\/(\d+)/, 'opera'],
  [/\bFirefox\/(\d+)/, 'firefox'],
  [/\bChrom(?:e|ium)\/(\d+)/, 'chrome'],
  [/\bVersion\/(\d+)[^ ]* (?:Mobile\/\S+ )?Safari\//, 'safari'],
  [/\bcurl\/(\d+)/, 'curl'],
  [/\bWget\/(\d+)/i, 'wget'],
  [/\bpython-requests\/(\d+)/i, 'python-requests'],
  [/\bpython-httpx\/(\d+)/i, 'python-httpx'],
  [/\bPython-urllib\/(\d+)/i, 'python-urllib'],
  [/\baiohttp\/(\d+)/i, 'aiohttp'],
  [/\bGo-http-client\/(\d+)/i, 'go-http-client'],
  [/\bokhttp\/(\d+)/i, 'okhttp'],
  [/\baxios\/(\d+)/i, 'axios'],
  [/\bundici\b/i, 'node'],
  [/\bnode(?:-fetch|\.js)?\/?v?(\d+)?/i, 'node'],
  [/\bNext\.js\b/i, 'nextjs'],
  [/\bPostmanRuntime\/(\d+)/i, 'postman'],
  [/\binsomnia\/(\d+)/i, 'insomnia'],
  [/\bHTTPie\/(\d+)/i, 'httpie'],
]

/** The client family of a User-Agent ("Mozilla/5.0 … Chrome/131.0 …" → "chrome/131"); null when unknown or missing. */
export function uaClient(ua: string | null | undefined): string | null {
  if (!ua) return null
  for (const [re, name] of UA_FAMILIES) {
    const m = re.exec(ua)
    if (!m) continue
    if (name === '') return normalizeClient(`${m[1]}${m[2] ? '/' + m[2] : ''}`)
    const v = m.slice(1).find((x) => x !== undefined)
    return v !== undefined ? `${name}/${Number(v)}` : name
  }
  // "something/1.2 (…)": a tool that names itself.
  const own = /^([A-Za-z][A-Za-z0-9._-]{1,39})\/v?(\d{1,6})/.exec(ua)
  return own && own[1].toLowerCase() !== 'mozilla' ? `${own[1].toLowerCase()}/${Number(own[2])}` : null
}

/** "https://www.example.com/blog?x" → "https://www.example.com"; null for "null", opaque or unparsable values. */
export function originOf(origin: string | null | undefined, referer: string | null | undefined): string | null {
  for (const v of [origin, referer]) {
    if (!v || v === 'null') continue
    try {
      const u = new URL(v)
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.origin.slice(0, 200)
    } catch { /* not a URL */ }
  }
  return null
}

const BROWSERS = new Set(['chrome', 'safari', 'firefox', 'edge', 'opera'])

/**
 * The source of a request. TES-764: probes for secret files and scripts, and anonymous requests for addresses Separe
 * never serves (outside the API, the media and the Studio) without an Origin and without a Separe client, are
 * `scanner`. `selfOrigin` means the origin is the CMS's own (where the Studio runs); `studioReferer`
 * that there was no Origin and the Referer is a Studio page (`/admin/…` on the CMS's own origin); `internal` marks
 * in-process dispatches by plugins and automations. Requests that cannot send `X-Separe-Client` (an EventSource, a
 * browser's simple request) still count as the Studio when they carry a `studio.*` tag from the CMS's own origin.
 */
export function sourceOf(o: { path: string; client: string | null; origin: string | null; selfOrigin: boolean; internal: boolean; ua: string | null; tag?: string | null; studioReferer?: boolean
  /**
   * TES-764: the path is a probe (isProbePath); the caller is anonymous; `stray`: no route matched a path outside the
   * API, the media and the Studio (a 404 of an address Separe never serves; isStrayPath).
   */
  probe?: boolean; anonymous?: boolean; stray?: boolean }): Source {
  if (o.internal) return 'plugin'
  if (o.path === '/mcp') return 'mcp'
  const name = clientName(o.client)
  if (o.probe || (o.anonymous && o.stray && !o.origin && !name?.startsWith('separe-'))) return 'scanner'
  if (name === 'separe-studio') return 'studio'
  if (name === 'separe-cli') return 'cli'
  if (name === 'separe-plugin') return 'plugin'
  if (o.selfOrigin && (o.studioReferer || o.tag?.startsWith('studio.'))) return 'studio'
  if (name && /bot$|crawler|spider|externalhit|^anthropic-ai$|^claude-user$/.test(name)) return 'other' // crawlers and scanners
  if (o.origin && !o.selfOrigin) return 'website'
  // The Studio's own origin without a client header (older Studios): a browser on the CMS's own address.
  if (o.origin && o.selfOrigin && name && BROWSERS.has(name)) return 'studio'
  if (!o.origin) {
    if (name && BROWSERS.has(name)) return 'other' // a browser without an Origin: a navigation or an asset URL opened directly
    if (o.ua || name) return 'server'
  }
  return 'other'
}

// ------------------------------------------------------------------------------------------------ document types
/** A `_type` reference found in a query: a literal or a parameter name. */
type TypeRef = { lit: string } | { param: string }
const typeRefs = new Map<string, TypeRef[] | null>()

const isType = (n: Node) => n.t === 'attr' && n.name === '_type' && (n.base === null || n.base.t === 'this')

function collect(n: Node | null | undefined, out: TypeRef[], depth = 0): void {
  if (!n || depth > 64 || out.length >= 20) return
  if (n.t === 'bin' && (n.op === '==' || n.op === 'in')) {
    const [a, b] = isType(n.l) ? [n.l, n.r] : n.op === '==' && isType(n.r) ? [n.r, n.l] : [null, null]
    if (a && b) {
      if (b.t === 'lit' && typeof b.v === 'string') out.push({ lit: b.v })
      else if (b.t === 'param') out.push({ param: b.name })
      else if (b.t === 'array') for (const it of b.items) if (!it.spread && it.e.t === 'lit' && typeof it.e.v === 'string') out.push({ lit: it.e.v })
    }
  }
  for (const v of Object.values(n)) {
    if (!v || typeof v !== 'object') continue
    if (Array.isArray(v)) for (const x of v) { if (x && typeof x === 'object') { if ('t' in x) collect(x as Node, out, depth + 1); else for (const y of Object.values(x)) if (y && typeof y === 'object' && 't' in (y as object)) collect(y as Node, out, depth + 1) } }
    else if ('t' in v) collect(v as Node, out, depth + 1)
  }
}

/**
 * Document types a GROQ query filters on: `_type == "post"`, `"post" == _type`, `_type in ["a", "b"]` and the same
 * with a parameter (`_type == $t`, resolved from `params`). Parsed once per distinct query text (bounded cache).
 */
export function queryTypes(query: string, params: Record<string, unknown> | null | undefined): string[] {
  let refs = typeRefs.get(query)
  if (refs === undefined) {
    try { const out: TypeRef[] = []; collect(parse(query), out); refs = out.length ? out : null } catch { refs = null }
    if (typeRefs.size >= 2000) typeRefs.clear()
    typeRefs.set(query, refs)
  }
  if (!refs) return []
  const types: string[] = []
  const add = (v: unknown) => { if (typeof v === 'string' && v && v.length <= 80 && !types.includes(v) && types.length < MAX_TYPES) types.push(v) }
  for (const r of refs) {
    if ('lit' in r) add(r.lit)
    else { const v = params?.[r.param]; if (Array.isArray(v)) v.forEach(add); else add(v) }
  }
  return types
}

/** Types joined for storage (",post,page," style lookups use the joined form "post,page"); '' when none. */
export const joinTypes = (types: string[] | null | undefined): string => (types?.length ? [...types].sort().join(',') : '')
