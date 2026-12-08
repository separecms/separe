// WS-R (0.19): public sources for the curated user-agent lists. An instance admin selects which sources feed the lists
// (ai.robots.txt, crawler-user-agents, both, or none); a check downloads them, normalizes them into Separe's five lists
// and shows the change as a dry run; apply merges them with the built-in lists (src/firewall/index.ts).
//
// Everything here is pure (no I/O except sourceFetcher): the normalizers turn a downloaded JSON document into list
// entries with their source and category, and report every skipped entry with a reason. Source data is never code:
// tokens become substrings or a product-token regex we build, and regex patterns are converted only when they fit a
// small, linear subset (see convertRegex). No entry may match an ordinary browser, a search engine or a link preview.
import { createHash } from 'node:crypto'
import { SepareError } from '../lib/errors.ts'
import { outboundRequest, allowPrivateNetwork } from '../lib/outbound.ts'
import { checkTextPattern, compileText, CATEGORY_LIST } from '../../sdk/firewall.js'
import { PROTECTED_AGENTS, type ListName } from './lists.ts'

export const SOURCE_IDS = ['ai-robots-txt', 'crawler-user-agents'] as const
export type SourceId = (typeof SOURCE_IDS)[number]

export interface SourceInfo {
  id: SourceId
  title: string
  description: string
  /** The JSON document that is downloaded. */
  url: string
  homepage: string
  licence: string
  licenceUrl: string
  attribution: string
  /** The Separe lists it feeds. */
  lists: ListName[]
  maxBytes: number
}

export const LIST_SOURCES: Record<SourceId, SourceInfo> = {
  'ai-robots-txt': {
    id: 'ai-robots-txt',
    title: 'ai.robots.txt',
    description: 'A community-maintained list of AI crawlers, assistants and agents with their operator and purpose. Feeds the ai-training, ai-search and ai-assistants lists.',
    url: 'https://raw.githubusercontent.com/ai-robots-txt/ai.robots.txt/main/robots.json',
    homepage: 'https://github.com/ai-robots-txt/ai.robots.txt',
    licence: 'MIT',
    licenceUrl: 'https://github.com/ai-robots-txt/ai.robots.txt/blob/main/LICENSE',
    attribution: 'ai.robots.txt contributors',
    lists: ['ai-training', 'ai-search', 'ai-assistants'],
    maxBytes: 1024 * 1024,
  },
  'crawler-user-agents': {
    id: 'crawler-user-agents',
    title: 'crawler-user-agents',
    description: 'User-agent patterns of crawlers and tools. Only HTTP libraries (tools) and SEO crawlers, security scanners and browser automation (scrapers) are used; search engines, link previews, feed readers and monitors are left out.',
    url: 'https://raw.githubusercontent.com/monperrus/crawler-user-agents/master/crawler-user-agents.json',
    homepage: 'https://github.com/monperrus/crawler-user-agents',
    licence: 'MIT',
    licenceUrl: 'https://github.com/monperrus/crawler-user-agents/blob/master/LICENSE',
    attribution: 'Martin Monperrus and the crawler-user-agents contributors',
    lists: ['scrapers', 'tools'],
    maxBytes: 2 * 1024 * 1024,
  },
}

/** Bumped when the normalization changes (stored with every check, so a changed mapping shows up as a change). */
export const NORMALIZER_VERSION = 2 // 2: TES-331 separate ai-training and ai-search lists

// ---------------------------------------------------------------- categories and the mapping table
/**
 * Normalized source categories and their lists: CATEGORY_LIST in sdk/firewall-presets.js (TES-331), shared with the
 * built-in entries and the AI bot catalogue (sdk/ai-bots.js). Every entry keeps its category; ai-training,
 * ai-data-provider, ai-undocumented and ai-unclassified feed the ai-training list, ai-search the ai-search list.
 */
export { CATEGORY_LIST }
export type Category = keyof typeof CATEGORY_LIST

/** ai.robots.txt `function` values (lower case, without a trailing period) and their category. */
export const AI_FUNCTION_MAP: Record<string, Category> = {
  'ai data scrapers': 'ai-training',
  'ai data scraper': 'ai-training',
  'ai llm scraper': 'ai-training',
  'llm training': 'ai-training',
  'llm/ai training': 'ai-training',
  'ai model training': 'ai-training',
  'training language models': 'ai-training',
  'scrapes data': 'ai-training',
  'ai search crawlers': 'ai-search',
  'search result generation': 'ai-search',
  'collects data for ai search': 'ai-search',
  'collects data for ai natural language search': 'ai-search',
  'ai data providers': 'ai-data-provider',
  'data is sold': 'ai-data-provider',
  'ai assistants': 'ai-assistant',
  'retrieves data to provide responses to user-initiated prompts': 'ai-assistant',
  'takes action based on user prompts': 'ai-assistant',
  'ai agents': 'ai-agent',
  'ai coding agents': 'ai-coding-agent',
  'undocumented ai agents': 'ai-undocumented',
}
/** Free-text `function` values that are not in the table: the first rule that matches decides; otherwise ai-unclassified. */
const AI_FUNCTION_RULES: [RegExp, Category][] = [
  [/user[- ]initiated|user prompts|on behalf of/, 'ai-assistant'],
  [/not used for (?:model )?training/, 'ai-search'],
  [/\btrain|\bllms?\b|language models?|machine learning|dataset/, 'ai-training'],
  [/search|answer|index/, 'ai-search'],
  [/crawl|scrap|spider|collect|\bdata\b/, 'ai-training'],
  [/assistant|\bagents?\b|companion|translation|\bchat\b/, 'ai-assistant'],
]

/** The category of an ai.robots.txt `function` value. */
export function aiCategory(fn: unknown): Category {
  const s = typeof fn === 'string' ? fn.trim().toLowerCase().replace(/\.+$/, '') : ''
  if (AI_FUNCTION_MAP[s]) return AI_FUNCTION_MAP[s]
  for (const [re, c] of AI_FUNCTION_RULES) if (re.test(s)) return c
  return 'ai-unclassified'
}

/** crawler-user-agents tags: the ones that feed a list (first match wins) and the ones that exclude an entry. */
const CUA_TAG_CATEGORY: [string, Category][] = [['http-library', 'http-library'], ['browser-automation', 'browser-automation'], ['scanner', 'scanner'], ['seo', 'seo']]
const CUA_EXCLUDED_TAGS = ['search-engine', 'social-preview', 'feed-reader', 'monitoring', 'advertising', 'archiver', 'academic']
/** The user agents of entries with these tags are added to the safety check while normalizing that source. */
const CUA_PROTECTED_TAGS = ['search-engine', 'social-preview', 'feed-reader', 'monitoring']

// ---------------------------------------------------------------- entries
type SkipReason = 'policy_token' | 'invalid' | 'excluded_category' | 'unsupported_regex' | 'unsafe_regex' | 'too_generic' | 'protected_agent' | 'duplicate'
export const SKIP_REASONS: Record<SkipReason, string> = {
  policy_token: 'a robots.txt policy token, not a user agent',
  invalid: 'malformed entry',
  excluded_category: 'a category Separe does not take from this source (search engines, link previews, feed readers, monitors, advertising, archivers, academic, AI crawlers)',
  unsupported_regex: 'a regular expression outside the supported subset',
  unsafe_regex: 'a regular expression that could be slow (repeated groups, unbounded repetition)',
  too_generic: 'too short to identify one client',
  protected_agent: 'matches an ordinary browser, search engine, link preview, feed reader or monitor',
  duplicate: 'already covered by another entry',
}
interface SourceEntry {
  list: ListName
  /** The list entry: a case-insensitive substring or `/regex/`. */
  pattern: string
  source: SourceId
  category: Category
  /** The token or pattern in the source (when it differs from `pattern`). */
  name?: string
  /** Example user agents from the source (crawler-user-agents), used to detect entries the lists already cover. */
  samples?: string[]
}
export interface SkippedEntry { source: SourceId; name: string; reason: SkipReason; detail?: string }
export interface Normalized { source: SourceId; total: number; entries: SourceEntry[]; skipped: SkippedEntry[] }

/** The protected user agent a list entry matches, or null. */
export function protectedMatch(pattern: string, extra: readonly string[] = []): string | null {
  const re = compileText([pattern])
  if (!re) return null
  for (const ua of PROTECTED_AGENTS) if (re.test(ua)) return ua
  for (const ua of extra) if (re.test(ua.length > 512 ? ua.slice(0, 512) : ua)) return ua
  return null
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
const TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9 ._\-/:+]{0,99}$/
const BOTLIKE = /^.{2,}(?:bot|spider|crawler|agent|fetcher|scraper|user|indexer|extended)$/i

/**
 * An ai.robots.txt token as a list entry. Distinctive tokens (with a digit or punctuation, or "…Bot", "…Spider", …)
 * stay substrings like the built-in entries; plain words ("Spider", "Code", "OpenAI") would match unrelated user
 * agents and URLs, so they only match as a product token: at the start or after a space, "(" or ";", and followed by
 * "/", ";", ")", a space or the end.
 */
export function tokenEntry(token: string): string {
  if (/[^A-Za-z]/.test(token) || BOTLIKE.test(token)) return token
  return `/(?:^|[\\s;(])${escapeRe(token)}(?:[/;)\\s]|$)/`
}

/** Normalize ai.robots.txt robots.json: `{ "<token>": { operator, respect, function, frequency, description } }`. */
export function normalizeAiRobots(doc: unknown): Normalized {
  const source: SourceId = 'ai-robots-txt'
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new SepareError(502, 'firewall_lists_fetch_failed', 'ai.robots.txt: robots.json is not an object of user-agent tokens', { hint: 'The source changed its format; the current lists stay active. Turn the source off or report it' })
  const out: Normalized = { source, total: 0, entries: [], skipped: [] }
  const seen = new Set<string>()
  for (const [token, info] of Object.entries(doc as Record<string, unknown>)) {
    out.total++
    const skip = (reason: SkipReason, detail?: string) => out.skipped.push({ source, name: token.slice(0, 120), reason, ...(detail ? { detail } : {}) })
    if (token.startsWith('__')) { skip('policy_token'); continue }
    if (!TOKEN_RE.test(token)) { skip('invalid', 'not a user-agent token'); continue }
    if (!info || typeof info !== 'object') { skip('invalid', 'no details'); continue }
    if (token.length < 3) { skip('too_generic'); continue }
    const category = aiCategory((info as { function?: unknown }).function)
    const pattern = tokenEntry(token)
    const hit = protectedMatch(pattern)
    if (hit) { skip('protected_agent', hit.slice(0, 80)); continue }
    if (seen.has(pattern.toLowerCase())) { skip('duplicate', 'twice in the source'); continue }
    seen.add(pattern.toLowerCase())
    out.entries.push({ list: CATEGORY_LIST[category], pattern, source, category, ...(pattern !== token ? { name: token } : {}) })
  }
  return out
}

export type Conversion = { kind: 'substring' | 'regex'; entry: string } | { skip: 'unsupported_regex' | 'unsafe_regex' | 'invalid'; detail: string }

/**
 * Convert a crawler-user-agents pattern (a regular expression) to a list entry. A pattern that is only literal text
 * (escaped punctuation, case pairs like [bB]) becomes a substring; otherwise it must fit a linear subset: literals,
 * escapes (\d \w \s \b …), character classes, (?:…) and (…) groups with |, ^ and $, and repetitions of a single
 * character or class (? * + {m,n}). Refused: lookarounds, backreferences, named groups, repeated groups, more than
 * one unbounded repetition, and bounds above 100. The list engine matches case-insensitively.
 */
export function convertRegex(src: unknown): Conversion {
  if (typeof src !== 'string' || !src.trim()) return { skip: 'invalid', detail: 'empty pattern' }
  if (src.length > 180) return { skip: 'unsupported_regex', detail: 'longer than 180 characters' }
  let literal = ''
  let isLiteral = true
  let unbounded = 0
  const groups: boolean[] = [] // per open group: does it contain a repetition?
  let last: 'none' | 'atom' | 'group' | 'quantgroup' = 'none'
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '\\') {
      const n = src[++i]
      if (n === undefined) return { skip: 'invalid', detail: 'ends with a backslash' }
      if ('dDwWsS'.includes(n)) { isLiteral = false; last = 'atom'; continue }
      if (n === 'b' || n === 'B') { isLiteral = false; last = 'none'; continue }
      if (/[0-9]/.test(n)) return { skip: 'unsafe_regex', detail: 'backreference' }
      if (/[A-Za-z]/.test(n)) return { skip: 'unsupported_regex', detail: `escape \\${n}` }
      literal += n; last = 'atom'; continue
    }
    if (c === '[') {
      let j = i + 1
      if (src[j] === '^') j++
      if (src[j] === ']') j++
      while (j < src.length && src[j] !== ']') j += src[j] === '\\' ? 2 : 1
      if (j >= src.length) return { skip: 'invalid', detail: 'unclosed character class' }
      const body = src.slice(i + 1, j)
      i = j
      if (/^[A-Za-z]{2}$/.test(body) && body[0] !== body[1] && body[0].toLowerCase() === body[1].toLowerCase()) { literal += body[0]; last = 'atom'; continue }
      isLiteral = false; last = 'atom'; continue
    }
    if (c === '(') {
      if (src[i + 1] === '?') {
        if (src[i + 2] !== ':') return { skip: 'unsupported_regex', detail: 'lookaround or named group' }
        i += 2
      }
      isLiteral = false; groups.push(false); last = 'none'; continue
    }
    if (c === ')') {
      if (!groups.length) return { skip: 'invalid', detail: 'unbalanced parenthesis' }
      last = groups.pop() ? 'quantgroup' : 'group'; continue
    }
    if (c === '|' || c === '^' || c === '$') { isLiteral = false; last = 'none'; continue }
    if (c === '.') { isLiteral = false; last = 'atom'; continue }
    if (c === '*' || c === '+' || c === '?' || c === '{') {
      let unb = c === '*' || c === '+'
      let bounded = c === '?'
      if (c === '{') {
        const m = /^\{(\d{1,3})(,(\d{0,3}))?\}/.exec(src.slice(i))
        if (!m) { literal += c; last = 'atom'; continue } // a literal "{"
        unb = m[2] !== undefined && m[3] === ''
        if (!unb && Number(m[3] || m[1]) > 100) return { skip: 'unsafe_regex', detail: 'repetition above 100' }
        bounded = !unb
        i += m[0].length - 1
      }
      if (last === 'none') return { skip: 'invalid', detail: 'nothing to repeat' }
      if (last === 'quantgroup' || (last === 'group' && !bounded) || (last === 'group' && c === '{')) return { skip: 'unsafe_regex', detail: 'repeated group' }
      if (src[i + 1] === '?') i++ // lazy
      isLiteral = false
      if (unb) unbounded++
      for (let k = 0; k < groups.length; k++) groups[k] = true
      last = 'none'
      continue
    }
    literal += c; last = 'atom'
  }
  if (groups.length) return { skip: 'invalid', detail: 'unbalanced parenthesis' }
  if (unbounded > 1) return { skip: 'unsafe_regex', detail: 'more than one unbounded repetition' }
  try { new RegExp(src, 'i') } catch (e) { return { skip: 'invalid', detail: (e as Error).message.slice(0, 80) } }
  if (isLiteral) return { kind: 'substring', entry: literal }
  const entry = `/${src}/`
  const err = checkTextPattern(entry)
  if (err) return { skip: 'unsafe_regex', detail: err }
  return { kind: 'regex', entry }
}

interface CuaItem { pattern?: unknown; instances?: unknown; tags?: unknown }

/** Normalize crawler-user-agents.json: `[{ pattern, instances[], url?, addition_date?, description?, tags[] }]`. */
export function normalizeCrawlerUserAgents(doc: unknown): Normalized {
  const source: SourceId = 'crawler-user-agents'
  if (!Array.isArray(doc)) throw new SepareError(502, 'firewall_lists_fetch_failed', 'crawler-user-agents: the document is not an array of patterns', { hint: 'The source changed its format; the current lists stay active. Turn the source off or report it' })
  const out: Normalized = { source, total: 0, entries: [], skipped: [] }
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  // The source's own examples of clients a site relies on join the safety check.
  const corpus: string[] = []
  for (const item of doc as CuaItem[]) if (item && strings(item.tags).some((t) => CUA_PROTECTED_TAGS.includes(t))) corpus.push(...strings(item.instances).slice(0, 5))
  const seen = new Set<string>()
  for (const item of doc as CuaItem[]) {
    out.total++
    const name = typeof item?.pattern === 'string' ? item.pattern.slice(0, 120) : String(out.total)
    const skip = (reason: SkipReason, detail?: string) => out.skipped.push({ source, name, reason, ...(detail ? { detail } : {}) })
    if (!item || typeof item !== 'object' || typeof item.pattern !== 'string') { skip('invalid', 'no pattern'); continue }
    const tags = strings(item.tags)
    const excluded = tags.find((t) => CUA_EXCLUDED_TAGS.includes(t))
    if (excluded) { skip('excluded_category', excluded); continue }
    const category = CUA_TAG_CATEGORY.find(([t]) => tags.includes(t))?.[1]
    if (!category) { skip('excluded_category', tags.join(', ') || 'untagged'); continue }
    const conv = convertRegex(item.pattern)
    if ('skip' in conv) { skip(conv.skip, conv.detail); continue }
    const pattern = conv.kind === 'substring' ? conv.entry.trim() : conv.entry
    if (conv.kind === 'substring' && pattern.replace(/[^A-Za-z0-9]/g, '').length < 3) { skip('too_generic'); continue }
    const samples = strings(item.instances).slice(0, 5)
    const re = compileText([pattern])
    if (!re) { skip('invalid', 'not a list entry'); continue }
    if (samples.length && !samples.some((s) => re.test(s))) { skip('unsupported_regex', 'does not match its own examples after conversion'); continue }
    const hit = protectedMatch(pattern, corpus)
    if (hit) { skip('protected_agent', hit.slice(0, 80)); continue }
    const k = pattern.toLowerCase()
    if (seen.has(k)) { skip('duplicate', 'twice in the source'); continue }
    seen.add(k)
    out.entries.push({ list: CATEGORY_LIST[category], pattern, source, category, ...(pattern !== item.pattern ? { name: item.pattern } : {}), ...(samples.length ? { samples } : {}) })
  }
  return out
}

export const NORMALIZERS: Record<SourceId, (doc: unknown) => Normalized> = { 'ai-robots-txt': normalizeAiRobots, 'crawler-user-agents': normalizeCrawlerUserAgents }

// ---------------------------------------------------------------- fetching
interface FetchedSource { body: string; etag?: string; sha256: string; bytes: number; fetchedAt: string }
export type SourceFetcher = (url: string, opts: { maxBytes: number }) => Promise<FetchedSource>

/**
 * Download a source over HTTPS through the outbound guard (no private addresses unless SEPARE_ALLOW_PRIVATE_NETWORK=1
 * or a loopback public URL in development), 15 s and the source's size limit.
 */
export function httpsSourceFetcher(publicUrl: string): SourceFetcher {
  return async (url, { maxBytes }) => {
    let u: URL
    try { u = new URL(url) } catch { throw new SepareError(400, 'firewall_lists_fetch_failed', `"${url}" is not a URL`) }
    const allowPrivate = allowPrivateNetwork(publicUrl)
    if (u.protocol !== 'https:' && !(allowPrivate && u.protocol === 'http:')) throw new SepareError(400, 'firewall_lists_fetch_failed', 'A list source must use https://')
    let res
    try {
      res = await outboundRequest(u.toString(), { timeoutMs: 15_000, maxBytes, allowPrivate, maxRedirects: 3, headers: { accept: 'application/json', 'user-agent': 'Separe-Firewall-Lists/1' } })
    } catch (e) {
      const m = (e as Error).message
      throw new SepareError(502, 'firewall_lists_fetch_failed', `Could not download ${u.host}${u.pathname}: ${m}${(e as SepareError).code === 'too_large' ? ` (limit ${Math.round(maxBytes / 1024)} KB)` : ''}`, { hint: 'Check that the server can reach the source; the current lists stay active' })
    }
    if (res.status !== 200) throw new SepareError(502, 'firewall_lists_fetch_failed', `${u.host} answered ${res.status}`, { details: { status: res.status }, hint: 'Try again later; the current lists stay active' })
    const etag = res.headers.etag ? res.headers.etag.slice(0, 120) : undefined
    return { body: res.body.toString('utf8'), ...(etag ? { etag } : {}), sha256: createHash('sha256').update(res.body).digest('hex'), bytes: res.body.length, fetchedAt: new Date().toISOString() }
  }
}

// ---------------------------------------------------------------- merging
/** Lists that take entries from sources may grow beyond MAX_LIST_ENTRIES (crawler-user-agents has ~700 scrapers). */
const MAX_MERGED_ENTRIES = 2000
export type StoredEntry = Omit<SourceEntry, 'samples'>

/**
 * Merge normalized sources into the base lists (built-in, or a lists document over them). Entries the base lists
 * already have, or already match (the token, or every example user agent of the entry), are skipped as duplicates;
 * the base lists are never changed. Returns the entries to add per list.
 */
export function mergeSources(base: Record<ListName, string[]>, sources: { source: SourceId; entries: SourceEntry[] }[]): { additions: Record<ListName, StoredEntry[]>; skipped: SkippedEntry[] } {
  const names = Object.keys(base) as ListName[]
  const additions = Object.fromEntries(names.map((n) => [n, [] as StoredEntry[]])) as Record<ListName, StoredEntry[]>
  const skipped: SkippedEntry[] = []
  const seen = new Map<string, string>() // lower-cased entry → where it is
  for (const n of names) for (const p of base[n]) seen.set(p.toLowerCase(), n)
  const perList = names.map((n) => [n, compileText(base[n])] as const)
  const coveredBy = (probes: string[]) => perList.find(([, re]) => re && probes.every((p) => re.test(p)))?.[0]
  for (const s of sources) {
    for (const e of s.entries) {
      const name = e.name ?? e.pattern
      const where = seen.get(e.pattern.toLowerCase()) ?? seen.get(name.toLowerCase())
      if (where) { skipped.push({ source: e.source, name, reason: 'duplicate', detail: `already in ${where}` }); continue }
      const probes = e.samples?.length ? e.samples : e.source === 'ai-robots-txt' ? [`${name}/1.0`] : []
      const covered = probes.length ? coveredBy(probes) : undefined
      if (covered) { skipped.push({ source: e.source, name, reason: 'duplicate', detail: `already matched by ${covered}` }); continue }
      if (base[e.list].length + additions[e.list].length >= MAX_MERGED_ENTRIES) { skipped.push({ source: e.source, name, reason: 'invalid', detail: `${e.list} has ${MAX_MERGED_ENTRIES} entries` }); continue }
      seen.set(e.pattern.toLowerCase(), e.list)
      const { samples: _s, ...stored } = e
      additions[e.list].push(stored)
    }
  }
  return { additions, skipped }
}

/** The base lists with the additions appended (deduplicated case-insensitively). */
export function withAdditions(base: Record<ListName, string[]>, additions: Partial<Record<ListName, StoredEntry[]>> | null | undefined): Record<ListName, string[]> {
  if (!additions) return base
  const out = { ...base }
  for (const n of Object.keys(base) as ListName[]) {
    const add = additions[n]
    if (!add?.length) continue
    const seen = new Set(base[n].map((x) => x.toLowerCase()))
    const list = [...base[n]]
    for (const e of add) { const k = e.pattern.toLowerCase(); if (!seen.has(k) && list.length < MAX_MERGED_ENTRIES && !checkTextPattern(e.pattern)) { seen.add(k); list.push(e.pattern) } }
    out[n] = list
  }
  return out
}

export interface DiffEntry { pattern: string; source: string; category?: string; /** The ai.robots.txt token of a product-token entry. */ token?: string }
/** Per-list change with each entry's origin: `builtin`, `document` (a lists document) or a source id. */
export function sourceDiff(
  from: { lists: Record<ListName, string[]>; origin: (list: ListName, pattern: string) => DiffEntry },
  to: { lists: Record<ListName, string[]>; origin: (list: ListName, pattern: string) => DiffEntry },
): Record<string, { added: DiffEntry[]; removed: DiffEntry[] }> {
  const out: Record<string, { added: DiffEntry[]; removed: DiffEntry[] }> = {}
  for (const n of Object.keys(to.lists) as ListName[]) {
    const a = new Set((from.lists[n] ?? []).map((x) => x.toLowerCase())), b = new Set(to.lists[n].map((x) => x.toLowerCase()))
    const added = to.lists[n].filter((x) => !a.has(x.toLowerCase())).map((x) => to.origin(n, x))
    const removed = (from.lists[n] ?? []).filter((x) => !b.has(x.toLowerCase())).map((x) => from.origin(n, x))
    if (added.length || removed.length) out[n] = { added, removed }
  }
  return out
}
