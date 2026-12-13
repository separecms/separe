// WS-F (TES-269): curated user-agent lists that can be updated without a release.
//
// The lists ship in sdk/firewall-presets.js (UA_LISTS, LISTS_VERSION). An instance admin can replace them with a newer
// lists document: a JSON file (CLI), a document sent over the API or MCP, or the HTTPS URL in SEPARE_FIREWALL_LISTS_URL.
// A document is data, never code: it is validated against the schema below (known list names, the same pattern rules
// as custom rules, no pattern that matches an ordinary browser or search engine) and carries a version. Lists the
// document leaves out keep their built-in entries. When a Separe release ships a newer version than the stored one,
// the built-in lists win again.
import { SepareError } from '../lib/errors.ts'
import { env } from '../config.ts'
import { outboundRequest, allowPrivateNetwork } from '../lib/outbound.ts'
import { UA_LISTS, LISTS_VERSION, checkTextPattern, compileText } from '../../sdk/firewall.js'

const LISTS_FORMAT = 'separe-firewall-lists/1'
export type ListName = keyof typeof UA_LISTS
export const LIST_NAMES = Object.keys(UA_LISTS) as ListName[]
export const MAX_LIST_ENTRIES = 500

/** The update document (docs/self-hosting/firewall.md#curated-list-updates). */
export interface ListsDocument {
  $schema?: string
  format?: string
  version: string
  description?: string
  publishedAt?: string
  lists: Partial<Record<ListName, string[]>>
}
export type ListsSource = 'builtin' | 'file' | 'url' | 'api'
export interface ActiveLists {
  version: string
  source: ListsSource
  url?: string
  updatedAt?: string
  updatedBy?: string
  /** Lists with every name filled in (the document's lists over the built-in ones). */
  lists: Record<ListName, string[]>
  /** Names the active document replaced (empty for the built-in lists). */
  replaced: ListName[]
  /** WS-R: when entries from public sources were applied on top (src/firewall/sources.ts). */
  sourcesAppliedAt?: string
}

const builtinLists = (): ActiveLists => ({ version: LISTS_VERSION, source: 'builtin', lists: { ...UA_LISTS } as Record<ListName, string[]>, replaced: [] })

/**
 * User agents no list entry may match: ordinary browsers, search engines and link previews. A list that matched them
 * would block real visitors (or de-index the site), so such a document is refused.
 */
export const PROTECTED_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
  'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.1938.76 Safari/537.36',
  'DuckDuckBot/1.1; (+http://duckduckgo.com/duckduckbot.html)',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.1.1 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)',
  'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
  'Twitterbot/1.0',
  'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
  'LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)',
  // WS-R: more browsers, search engines and link previews, since public list sources can be broad.
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/116.0.0.0',
  'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (compatible; Googlebot-Image/1.0; +http://www.google.com/bot.html)',
  'AdsBot-Google (+http://www.google.com/adsbot.html)',
  'Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)',
  'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)',
  'Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)',
  'Mozilla/5.0 (compatible; Yeti/1.1; +https://naver.me/spd)',
  'Sogou web spider/4.0(+http://www.sogou.com/docs/help/webmasters.htm#07)',
  'Mozilla/5.0 (compatible; SeznamBot/4.0; +https://o-seznam.cz/napoveda/vyhledavani/en/seznambot-crawler/)',
  'Mozilla/5.0 (compatible; Qwantbot/1.0_4193332; +https://help.qwant.com/bot/)',
  'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)',
  'TelegramBot (like TwitterBot)',
  'WhatsApp/2.23.20.0',
  'Pinterest/0.2 (+https://www.pinterest.com/bot.html)',
  'Mozilla/5.0 (compatible; redditbot/1.0; +http://www.reddit.com/feedback)',
  'Mozilla/5.0 (compatible; Mastodon/4.3.0; +https://mastodon.social/)',
]

const VERSION_RE = /^\d{1,4}(\.\d{1,4}){1,3}$/
/** Compare dotted numeric list versions ("2026.11.1" < "2026.12.0"); not semver (that is src/lib/semver.ts). */
export function compareDotted(a: string, b: string): number {
  const x = a.split('.').map(Number), y = b.split('.').map(Number)
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] ?? 0) - (y[i] ?? 0); if (d) return d < 0 ? -1 : 1 }
  return 0
}

const HINT = `A lists document: { "format": "${LISTS_FORMAT}", "version": "2026.12.1", "lists": { "ai-training": ["GPTBot", "ClaudeBot"], "ai-search": ["OAI-SearchBot"] } }. List names: ${LIST_NAMES.join(', ')}. See docs/self-hosting/firewall.md#curated-list-updates`
const invalid = (errors: { path: string; message: string }[]) =>
  new SepareError(400, 'invalid_firewall_lists', `Invalid lists document: ${errors[0].path} ${errors[0].message}${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''}`, { details: { errors: errors.slice(0, 50) }, hint: HINT })

/** Validate a lists document; throws 400 invalid_firewall_lists. Returns it normalized (trimmed, deduplicated). */
export function validateListsDocument(input: unknown): ListsDocument {
  const errors: { path: string; message: string }[] = []
  const bad = (path: string, message: string) => errors.push({ path, message })
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid([{ path: 'document', message: 'must be a JSON object' }])
  const d = input as Record<string, unknown>
  for (const k of Object.keys(d)) if (!['$schema', 'format', 'version', 'description', 'publishedAt', 'lists'].includes(k)) bad(k, 'is not a lists document field (format, version, description, publishedAt, lists)')
  if (d.format !== undefined && d.format !== LISTS_FORMAT) bad('format', `must be "${LISTS_FORMAT}"`)
  if (typeof d.version !== 'string' || !VERSION_RE.test(d.version)) bad('version', 'must be a dotted version like "2026.12.1"')
  if (d.description !== undefined && (typeof d.description !== 'string' || d.description.length > 500)) bad('description', 'must be a string of at most 500 characters')
  if (d.publishedAt !== undefined && (typeof d.publishedAt !== 'string' || Number.isNaN(Date.parse(d.publishedAt)))) bad('publishedAt', 'must be an ISO date')
  const out: ListsDocument = { version: String(d.version), lists: {} }
  if (typeof d.description === 'string') out.description = d.description
  if (typeof d.publishedAt === 'string') out.publishedAt = d.publishedAt
  const lists = d.lists
  if (!lists || typeof lists !== 'object' || Array.isArray(lists)) bad('lists', `must be an object of lists (${LIST_NAMES.join(', ')})`)
  else {
    const names = Object.keys(lists)
    if (!names.length) bad('lists', 'needs at least one list')
    for (const name of names) {
      const at = `lists.${name}`
      if (!LIST_NAMES.includes(name as ListName)) { bad(at, `is not a list (${LIST_NAMES.join(', ')})`); continue }
      const v = (lists as Record<string, unknown>)[name]
      if (!Array.isArray(v) || !v.length) { bad(at, 'must be a non-empty array of user-agent patterns'); continue }
      if (v.length > MAX_LIST_ENTRIES) { bad(at, `has more than ${MAX_LIST_ENTRIES} entries`); continue }
      const seen = new Set<string>()
      const entries: string[] = []
      v.forEach((p, i) => {
        const e = checkTextPattern(p)
        if (e) return bad(`${at}[${i}]`, e)
        const s = (p as string).trim()
        const re = compileText([s])
        const hit = re && PROTECTED_AGENTS.find((ua) => re.test(ua))
        if (hit) return bad(`${at}[${i}]`, `"${s}" matches an ordinary browser, search engine or link preview (${hit.slice(0, 60)}…); make it more specific`)
        const k = s.toLowerCase()
        if (!seen.has(k)) { seen.add(k); entries.push(s) }
      })
      out.lists[name as ListName] = entries
    }
  }
  if (errors.length) throw invalid(errors)
  return out
}

/** The active lists for a stored document: the document over the built-in lists, unless the built-in ones are newer. */
export function resolveLists(stored: { version: string; source: ListsSource; url?: string | null; document: ListsDocument; updatedAt?: string; updatedBy?: string | null } | null): ActiveLists {
  const builtin = builtinLists()
  if (!stored || compareDotted(stored.version, LISTS_VERSION) < 0) return builtin
  const lists = { ...builtin.lists }
  const replaced: ListName[] = []
  for (const [k, v] of Object.entries(stored.document.lists)) if (v?.length && LIST_NAMES.includes(k as ListName)) { lists[k as ListName] = v; replaced.push(k as ListName) }
  return { version: stored.version, source: stored.source, ...(stored.url ? { url: stored.url } : {}), updatedAt: stored.updatedAt, ...(stored.updatedBy ? { updatedBy: stored.updatedBy } : {}), lists, replaced }
}

/** Per-list change between two list sets: entries added and removed. */
export function listsDiff(from: Record<ListName, string[]>, to: Record<ListName, string[]>) {
  const out: Record<string, { added: string[]; removed: string[] }> = {}
  for (const n of LIST_NAMES) {
    const a = new Set(from[n].map((x) => x.toLowerCase())), b = new Set(to[n].map((x) => x.toLowerCase()))
    const added = to[n].filter((x) => !a.has(x.toLowerCase())), removed = from[n].filter((x) => !b.has(x.toLowerCase()))
    if (added.length || removed.length) out[n] = { added, removed }
  }
  return out
}

/** The configured lists URL (SEPARE_FIREWALL_LISTS_URL), or null. */
export const configuredListsUrl = (): string | null => env.raw('SEPARE_FIREWALL_LISTS_URL') ?? null

export type ListsFetcher = (url: string) => Promise<unknown>

/**
 * Download a lists document over HTTPS with the outbound guard (no private addresses unless
 * SEPARE_ALLOW_PRIVATE_NETWORK=1, or a loopback public URL in development), 15 s, 512 KB.
 */
export function httpsListsFetcher(publicUrl: string): ListsFetcher {
  return async (url) => {
    let u: URL
    try { u = new URL(url) } catch { throw new SepareError(400, 'firewall_lists_fetch_failed', `"${url}" is not a URL`, { hint: 'Set SEPARE_FIREWALL_LISTS_URL to the https:// URL of a lists document' }) }
    const allowPrivate = allowPrivateNetwork(publicUrl)
    if (u.protocol !== 'https:' && !(allowPrivate && u.protocol === 'http:')) throw new SepareError(400, 'firewall_lists_fetch_failed', 'The lists URL must use https://', { hint: 'Host the lists document over HTTPS, or update from a file: separe-server firewall update-lists --file lists.json' })
    let res
    try {
      res = await outboundRequest(u.toString(), { timeoutMs: 15_000, maxBytes: 512 * 1024, allowPrivate, maxRedirects: 3, headers: { accept: 'application/json', 'user-agent': 'Separe-Firewall-Lists/1' } })
    } catch (e) {
      const m = e instanceof SepareError ? e.message : (e as Error).message
      throw new SepareError(502, 'firewall_lists_fetch_failed', `Could not download the lists from ${u.host}: ${m}`, { hint: 'Check SEPARE_FIREWALL_LISTS_URL and that the server can reach it; the current lists stay active' })
    }
    if (res.status !== 200) throw new SepareError(502, 'firewall_lists_fetch_failed', `The lists URL answered ${res.status}`, { details: { status: res.status }, hint: 'Check SEPARE_FIREWALL_LISTS_URL; the current lists stay active' })
    try { return JSON.parse(res.body.toString('utf8')) } catch { throw new SepareError(400, 'invalid_firewall_lists', 'The lists URL did not return JSON', { hint: HINT }) }
  }
}
