// WS-W (TES-260): the firewall rule engine, shared by the CMS (src/firewall/) and the website helper
// (separe/next withSepareFirewall). Zero dependencies, no I/O. Rules are compiled once into a flat program of
// predicates (sorted IP ranges, one case-insensitive regex per user-agent or path list, sets for methods and kinds);
// evaluating a request walks that program and allocates nothing unless a rule matches.
//
// Semantics (docs/self-hosting/firewall.md):
// - Conditions inside one rule must all hold (AND); entries inside one condition are alternatives (OR).
// - `allow` rules are checked first and end the evaluation for their scope (they also bypass bans).
// - Then bans (when the caller provides them), then the other rules in order. `block` ends the evaluation,
//   `rate_limit` ends it only when the bucket is empty, `log` records and continues.
// - Custom rules come before preset rules.
// - TES-764: a `block` rule with `ban: { hits, windowSeconds, banSeconds }` also bans the client (CMS layer, which keeps
//   bans) once it matched `hits` times within `windowSeconds`; the decision carries `ban` and the caller counts.

import { UA_LISTS, PRESETS, LISTS_VERSION, CATEGORY_LIST, PROBE_PATHS, PROBE_MATCH, entryCategory, catalogueCategory } from './firewall-presets.js'
export { UA_LISTS, PRESETS, LISTS_VERSION, CATEGORY_LIST, PROBE_PATHS, PROBE_MATCH, entryCategory, catalogueCategory }

export const FIREWALL_MODES = ['off', 'monitor', 'enforce']
export const FIREWALL_ACTIONS = ['allow', 'block', 'rate_limit', 'log']
export const FIREWALL_LAYERS = ['cms', 'site', 'both']
export const PRINCIPAL_KINDS = ['anonymous', 'user', 'token', 'agent']
/** CMS route groups (src/firewall/classify.ts decides them; the website layer has none). */
export const ROUTE_GROUPS = ['delivery', 'query', 'mutate', 'assets', 'forms', 'auth', 'mcp', 'studio', 'management', 'other']
export const RATE_LIMIT_BY = ['ip', 'principal', 'global']
const MATCH_KEYS = ['ip', 'country', 'userAgent', 'userAgentList', 'emptyUserAgent', 'path', 'routeGroup', 'method', 'principal', 'tokenId', 'missingHeaders', 'not']
const UA_MAX = 512

// ---------------------------------------------------------------- IP addresses

function parseV4(s) {
  let n = 0, part = 0, digits = 0, dots = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c === 46) {
      if (!digits || part > 255) return -1
      n = n * 256 + part; part = 0; digits = 0; dots++
    } else if (c >= 48 && c <= 57) {
      if (digits && part === 0) return -1 // leading zero (octal ambiguity)
      part = part * 10 + (c - 48)
      if (++digits > 3) return -1
    } else return -1
  }
  if (dots !== 3 || !digits || part > 255) return -1
  return n * 256 + part
}

function parseV6(s) {
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1)
  const pct = s.indexOf('%')
  if (pct >= 0) s = s.slice(0, pct)
  const last = s.lastIndexOf(':')
  if (last < 0) return null
  if (s.indexOf('.', last) > last) { // embedded IPv4 tail (::ffff:1.2.3.4)
    const v4 = parseV4(s.slice(last + 1))
    if (v4 < 0) return null
    s = s.slice(0, last + 1) + Math.floor(v4 / 65536).toString(16) + ':' + (v4 % 65536).toString(16)
  }
  const dbl = s.indexOf('::')
  if (dbl >= 0 && s.indexOf('::', dbl + 1) >= 0) return null
  const left = dbl >= 0 ? s.slice(0, dbl) : s
  const right = dbl >= 0 ? s.slice(dbl + 2) : ''
  const a = left ? left.split(':') : []
  const b = right ? right.split(':') : []
  if (dbl < 0 ? a.length !== 8 : a.length + b.length > 7) return null
  let n = 0n
  const push = (g) => {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return false
    n = (n << 16n) | BigInt(parseInt(g, 16))
    return true
  }
  for (const g of a) if (!push(g)) return null
  for (let i = a.length + b.length; i < 8; i++) n <<= 16n
  for (const g of b) if (!push(g)) return null
  return n
}

/** `{ v: 4, n: number }` or `{ v: 6, n: bigint }` (IPv4-mapped IPv6 becomes IPv4), or null. */
export function parseIp(input) {
  if (typeof input !== 'string' || !input || input.length > 64) return null
  const v4 = parseV4(input)
  if (v4 >= 0) return { v: 4, n: v4 }
  const n = parseV6(input)
  if (n === null) return null
  if (n >> 32n === 0xffffn) return { v: 4, n: Number(n & 0xffffffffn) }
  return { v: 6, n }
}

const v4String = (n) => `${Math.floor(n / 16777216)}.${Math.floor(n / 65536) % 256}.${Math.floor(n / 256) % 256}.${n % 256}`

/** Canonical text of an address: dotted IPv4, or compressed lowercase IPv6. */
export function formatIp(p) {
  if (p.v === 4) return v4String(p.n)
  const g = []
  for (let i = 7; i >= 0; i--) g.push(Number((p.n >> BigInt(i * 16)) & 0xffffn))
  let best = -1, len = 0
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) { i++; continue }
    let j = i
    while (j < 8 && g[j] === 0) j++
    if (j - i > len && j - i > 1) { best = i; len = j - i }
    i = j
  }
  const hex = g.map((x) => x.toString(16))
  if (best < 0) return hex.join(':')
  return `${hex.slice(0, best).join(':')}::${hex.slice(best + len).join(':')}`
}

/**
 * Key that groups one client: the IPv4 address, or the IPv6 /64 (one subscriber's network; rotating addresses inside
 * it must not dodge limits or bans). Used for rate-limit buckets and bans.
 */
export function ipKey(p) {
  if (!p) return ''
  if (p.v === 4) return v4String(p.n)
  return `${formatIp({ v: 6, n: (p.n >> 64n) << 64n })}/64`
}

/** `[start, end]` of an address or CIDR (`10.0.0.0/8`, `2001:db8::/32`), or a string error. */
export function parseCidr(input) {
  if (typeof input !== 'string') return 'must be a string'
  const s = input.trim()
  const slash = s.indexOf('/')
  const addr = slash >= 0 ? s.slice(0, slash) : s
  const ip = parseIp(addr)
  if (!ip) return `"${input}" is not an IPv4 or IPv6 address`
  const mapped = ip.v === 4 && addr.includes(':') // ::ffff:10.0.0.0/104 is the IPv4 CIDR 10.0.0.0/8
  const max = ip.v === 4 && !mapped ? 32 : 128
  let bits = ip.v === 4 ? 32 : 128
  if (slash >= 0) {
    const t = s.slice(slash + 1)
    if (!/^\d{1,3}$/.test(t) || Number(t) > max) return `"${input}": the prefix length must be 0-${max}`
    bits = Number(t)
    if (mapped) { if (bits < 96) return `"${input}": IPv4-mapped prefixes must be /96 or longer`; bits -= 96 }
  }
  if (ip.v === 4) {
    const size = 2 ** (32 - bits)
    const start = Math.floor(ip.n / size) * size
    return { v: 4, start, end: start + size - 1 }
  }
  const size = 1n << BigInt(128 - bits)
  const start = (ip.n / size) * size
  return { v: 6, start, end: start + size - 1n }
}

function mergeRanges(list) {
  list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const out = []
  for (const r of list) {
    const last = out[out.length - 1]
    if (last && r[0] <= last[1] + (typeof r[0] === 'bigint' ? 1n : 1)) { if (r[1] > last[1]) last[1] = r[1] }
    else out.push([r[0], r[1]])
  }
  return out
}

function inRanges(ranges, n) {
  let lo = 0, hi = ranges.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const r = ranges[mid]
    if (n < r[0]) hi = mid - 1
    else if (n > r[1]) lo = mid + 1
    else return true
  }
  return false
}

/** A set of addresses and CIDRs with O(log n) lookups (sorted, merged ranges per family). Invalid entries are skipped. */
export function compileIpSet(list) {
  const v4 = [], v6 = []
  for (const e of list || []) {
    const r = parseCidr(e)
    if (typeof r === 'string') continue
    ;(r.v === 4 ? v4 : v6).push([r.start, r.end])
  }
  const r4 = mergeRanges(v4), r6 = mergeRanges(v6)
  return { size: r4.length + r6.length, has: (p) => !!p && (p.v === 4 ? inRanges(r4, p.n) : inRanges(r6, p.n)) }
}

// ---------------------------------------------------------------- patterns

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Nested quantifiers and backreferences are the usual catastrophic-backtracking shapes. */
const UNSAFE_RE = /\((?:[^()\\]|\\.)*[*+}](?:[^()\\]|\\.)*\)\s*[*+{]|\\[1-9]/

/** Error text for a user-agent pattern (`substring` or `/regex/`), or null. */
export function checkTextPattern(p) {
  if (typeof p !== 'string' || !p.trim()) return 'must be a non-empty string'
  if (p.length > 200) return 'is longer than 200 characters'
  const m = /^\/(.+)\/[imsu]*$/.exec(p)
  if (!m) return null
  if (UNSAFE_RE.test(m[1])) return 'has nested quantifiers or backreferences (slow to evaluate); simplify the pattern'
  try { new RegExp(m[1], 'i') } catch (e) { return `is not a valid regular expression (${e.message})` }
  return null
}

/** One case-insensitive regex for a list of substrings and `/regex/` entries; null when the list is empty. */
export function compileText(list) {
  const parts = []
  for (const p of list || []) {
    if (checkTextPattern(p)) continue
    const m = /^\/(.+)\/[imsu]*$/.exec(p)
    parts.push(m ? `(?:${m[1]})` : escapeRe(p.trim()))
  }
  return parts.length ? new RegExp(parts.join('|'), 'i') : null
}

/** Error text for a path pattern, or null. Paths match by prefix; `*` matches any characters; a trailing `$` anchors. */
export function checkPathPattern(p) {
  if (typeof p !== 'string' || !p.startsWith('/')) return 'must start with /'
  if (p.length > 300) return 'is longer than 300 characters'
  if ((p.match(/\*/g) || []).length > 4) return 'has more than 4 wildcards'
  if (/[\s?#]/.test(p)) return 'must not contain spaces, ? or #'
  return null
}

export function compilePaths(list) {
  const parts = []
  for (const p of list || []) {
    if (checkPathPattern(p)) continue
    const exact = p.endsWith('$')
    const body = (exact ? p.slice(0, -1) : p).split('*').map(escapeRe).join('.*')
    parts.push(body + (exact ? '$' : ''))
  }
  return parts.length ? new RegExp(`^(?:${parts.join('|')})`) : null
}

// ---------------------------------------------------------------- rules

/** User-agent patterns of a match: its own `userAgent` plus every entry of its `userAgentList` lists. */
export function uaPatterns(match, lists = UA_LISTS) {
  const out = [...(match.userAgent || [])]
  for (const l of match.userAgentList || []) out.push(...(lists[l] || []))
  return out
}

const lazyCountry = (req) => (typeof req.country === 'function' ? (req.country = req.country() || '') : req.country || '')
const ipOf = (req) => (req._ip === undefined ? (req._ip = parseIp(req.ip)) : req._ip)

function compileMatch(m, lists) {
  const preds = []
  if (m.ip?.length) { const set = compileIpSet(m.ip); preds.push({ k: 'ip', test: (r) => set.has(ipOf(r)) }) }
  if (m.country?.length) { const s = new Set(m.country.map((c) => String(c).toUpperCase())); preds.push({ k: 'country', test: (r) => s.has(lazyCountry(r)) }) }
  const ua = uaPatterns(m, lists)
  if (ua.length) {
    const re = compileText(ua)
    preds.push({ k: 'userAgent', test: (r) => !!re && !!r.ua && re.test(r.ua.length > UA_MAX ? r.ua.slice(0, UA_MAX) : r.ua) })
  }
  if (m.emptyUserAgent === true) preds.push({ k: 'emptyUserAgent', test: (r) => !r.ua || !r.ua.trim() })
  if (m.emptyUserAgent === false) preds.push({ k: 'emptyUserAgent', test: (r) => !!r.ua && !!r.ua.trim() })
  if (m.path?.length) { const re = compilePaths(m.path); preds.push({ k: 'path', test: (r) => !!re && re.test(r.path) }) }
  if (m.routeGroup?.length) { const s = new Set(m.routeGroup); preds.push({ k: 'routeGroup', test: (r) => s.has(r.group) }) }
  if (m.method?.length) { const s = new Set(m.method.map((x) => String(x).toUpperCase())); preds.push({ k: 'method', test: (r) => s.has(r.method) }) }
  if (m.principal?.length) { const s = new Set(m.principal); preds.push({ k: 'principal', test: (r) => s.has(r.principal) }) }
  if (m.tokenId?.length) { const s = new Set(m.tokenId); preds.push({ k: 'tokenId', test: (r) => !!r.tokenId && s.has(r.tokenId) }) }
  if (m.missingHeaders?.length) {
    const names = m.missingHeaders.map((h) => String(h).toLowerCase())
    preds.push({ k: 'missingHeaders', test: (r) => { for (const h of names) if (!(r.headers ? r.headers.get(h) : r.header?.(h))) return true; return false } })
  }
  if (m.not) {
    const inner = compileMatch(m.not, lists)
    preds.push({ k: 'not', test: (r) => { for (const p of inner) if (!p.test(r)) return true; return false } })
  }
  return preds
}

/** Rules of a config for one layer, presets expanded (custom rules first), disabled rules dropped. */
export function effectiveRules(config, layer, scope) {
  const out = []
  for (const r of config.rules || []) if (r.enabled !== false && onLayer(r, layer)) out.push({ ...r, source: 'rule' })
  for (const id of config.presets || []) {
    const p = PRESETS[id]
    if (!p || (scope && !p.scopes.includes(scope))) continue
    for (const r of p.rules) if (onLayer(r, layer)) out.push({ ...r, id: `${id}/${r.id}`, source: 'preset', presetId: id })
  }
  return out
}
const onLayer = (r, layer) => !layer || (r.layer || 'cms') === layer || r.layer === 'both'

/**
 * Compile a firewall config (`{ mode, presets, rules }`) for one layer into a program. `withBans` inserts the ban
 * check after the allow rules (the CMS keeps bans; the website helper does not).
 */
export function compileFirewall(config, { layer = 'cms', scope, lists = UA_LISTS, withBans = false } = {}) {
  const rules = effectiveRules(config || {}, layer, scope)
  const steps = []
  let usesCountry = false
  const add = (r) => {
    const m = r.match || {}
    if (m.country?.length || m.not?.country?.length) usesCountry = true
    const rl = r.action === 'rate_limit' && r.rateLimit ? { capacity: Math.max(1, r.rateLimit.requests | 0), windowMs: Math.max(1, Number(r.rateLimit.windowSeconds) || 60) * 1000, by: r.rateLimit.by || 'ip' } : null
    steps.push({ kind: 'rule', id: r.id, action: r.action, source: r.source, presetId: r.presetId, description: r.description || '', preds: compileMatch(m, lists), rate: rl, ...(r.ban ? { ban: r.ban } : {}) })
  }
  for (const r of rules) if (r.action === 'allow') add(r)
  if (withBans) steps.push({ kind: 'ban', id: 'auto-ban' })
  for (const r of rules) if (r.action !== 'allow' && FIREWALL_ACTIONS.includes(r.action)) add(r)
  return { mode: FIREWALL_MODES.includes(config?.mode) ? config.mode : 'off', steps, rules: rules.length, usesCountry }
}

function matches(step, req) {
  for (const p of step.preds) if (!p.test(req)) return false
  return true
}

function bucketKey(step, req) {
  if (step.rate.by === 'global') return 'g'
  if (step.rate.by === 'principal' && req.principalId) return `p:${req.principalId}`
  // Plain IPv4 text is its own key (no parsing on the hot path); everything else is normalized (IPv6 per /64).
  return req.ip && req.ip.indexOf(':') < 0 ? `i:${req.ip}` : `i:${ipKey(ipOf(req)) || req.ip}`
}

/**
 * Evaluate a request against a program. `req`: `{ ip, ua, path, method, group?, principal?, principalId?, tokenId?,
 * country? (string or thunk), headers? (a Headers-like `get`) or header?(name) }`. `state`: `{ buckets?: TokenBuckets, prefix?: string, now?: number,
 * banned?(req): { until: number, reason: string } | null }`. Returns null when nothing matched, or
 * `{ action, ruleId, reason, retryAfter?, limit?, remaining?, logs? }`.
 */
export function evaluateFirewall(program, req, state = {}) {
  let logs = null
  for (let i = 0; i < program.steps.length; i++) {
    const s = program.steps[i]
    if (s.kind === 'ban') {
      const b = state.banned?.(req)
      if (b) {
        const retryAfter = Math.max(1, Math.ceil((b.until - (state.now ?? Date.now())) / 1000))
        return { action: 'block', ruleId: 'auto-ban', reason: b.reason || 'Temporarily banned', retryAfter, banned: true, logs }
      }
      continue
    }
    if (!matches(s, req)) continue
    if (s.action === 'allow') return { action: 'allow', ruleId: s.id, reason: s.description, logs }
    if (s.action === 'block') return { action: 'block', ruleId: s.id, reason: s.description, logs, ...(s.ban ? { ban: s.ban } : {}) }
    if (s.action === 'log') { (logs ??= []).push(s.id); continue }
    if (s.action === 'rate_limit' && s.rate && state.buckets) {
      const t = state.buckets.take(`${state.prefix ?? ''}|${s.id}|${bucketKey(s, req)}`, s.rate.capacity, s.rate.windowMs, state.now)
      if (!t.ok) return { action: 'rate_limit', ruleId: s.id, reason: s.description, retryAfter: t.retryAfter, limit: s.rate.capacity, windowSeconds: s.rate.windowMs / 1000, logs }
    }
  }
  if (logs) return { action: 'log', ruleId: logs[0], reason: 'Matched a log rule', logs }
  return null
}

/**
 * Explain how a request is evaluated, without touching rate-limit buckets: the decision (rate limits are reported as
 * `would count` matches) and a trace with each rule's outcome and the first condition that did not match.
 */
export function explainFirewall(program, req, state = {}) {
  const trace = []
  let decision = null
  const logs = [], limits = []
  for (const s of program.steps) {
    if (decision) { trace.push({ ruleId: s.id, source: s.source ?? 'ban', result: 'not_reached' }); continue }
    if (s.kind === 'ban') {
      const b = state.banned?.(req)
      trace.push({ ruleId: 'auto-ban', source: 'ban', result: b ? 'match' : 'no_match', detail: b ? b.reason : 'Not banned' })
      if (b) decision = { action: 'block', ruleId: 'auto-ban', reason: b.reason, banned: true }
      continue
    }
    let failed = null
    for (const p of s.preds) if (!p.test(req)) { failed = p.k; break }
    const base = { ruleId: s.id, source: s.source, presetId: s.presetId, action: s.action, description: s.description }
    if (failed) { trace.push({ ...base, result: 'no_match', detail: `${failed} did not match` }); continue }
    trace.push({ ...base, result: 'match', detail: `matched on ${s.preds.map((p) => p.k).join(', ')}` })
    if (s.action === 'log') { logs.push(s.id); continue }
    if (s.action === 'rate_limit') {
      // Not final: only an empty bucket answers 429, otherwise evaluation goes on.
      limits.push({ action: 'rate_limit', ruleId: s.id, reason: s.description, limit: s.rate?.capacity, windowSeconds: s.rate ? s.rate.windowMs / 1000 : undefined, by: s.rate?.by,
        note: `Counts towards ${s.rate?.capacity} requests per ${s.rate ? s.rate.windowMs / 1000 : '?'} s per ${s.rate?.by}; answered 429 with Retry-After once used up` })
      continue
    }
    decision = { action: s.action, ruleId: s.id, reason: s.description, ...(s.ban ? { ban: s.ban, note: `Counts towards a ban: ${s.ban.hits} matches within ${s.ban.windowSeconds} s ban the client for ${s.ban.banSeconds} s` } : {}) }
  }
  if (!decision && limits.length) decision = limits[0]
  if (!decision && logs.length) decision = { action: 'log', ruleId: logs[0], reason: 'Matched a log rule' }
  return { decision, logs, rateLimits: limits, trace }
}

// ---------------------------------------------------------------- rate limiting

/**
 * Token buckets keyed by string: `capacity` requests, refilled evenly over `windowMs`. O(1) memory per key; idle
 * full buckets are swept, and the map is capped (oldest keys go first).
 */
export class TokenBuckets {
  constructor(maxKeys = 100_000) {
    this.map = new Map()
    this.maxKeys = maxKeys
    this.lastSweep = 0
  }

  take(key, capacity, windowMs, now = Date.now()) {
    const rate = capacity / windowMs
    let b = this.map.get(key)
    if (!b) {
      if (this.map.size >= this.maxKeys) this.sweep(now, true)
      b = { t: capacity, at: now, cap: capacity, rate }
      this.map.set(key, b)
    } else {
      b.t = Math.min(capacity, b.t + (now - b.at) * rate)
      b.at = now; b.cap = capacity; b.rate = rate
    }
    if (now - this.lastSweep > 60_000 && this.map.size > 1000) this.sweep(now, false)
    if (b.t >= 1) { b.t -= 1; return { ok: true, limit: capacity, remaining: Math.floor(b.t), retryAfter: 0 } }
    return { ok: false, limit: capacity, remaining: 0, retryAfter: Math.max(1, Math.ceil((1 - b.t) / rate / 1000)) }
  }

  sweep(now = Date.now(), force = false) {
    this.lastSweep = now
    for (const [k, b] of this.map) if (b.t + (now - b.at) * b.rate >= b.cap) this.map.delete(k)
    if (force && this.map.size >= this.maxKeys) {
      let drop = Math.ceil(this.maxKeys / 10)
      for (const k of this.map.keys()) { this.map.delete(k); if (--drop <= 0) break }
    }
  }

  clear() { this.map.clear() }
  get size() { return this.map.size }
}

// ---------------------------------------------------------------- validation

/**
 * Validate one rule. Returns `[{ path, message }]` (empty when valid). `country` says whether country matching is
 * available (GeoIP on the CMS; platform headers on the website).
 */
export function validateRule(r, at = 'rule', { country = true } = {}) {
  const errs = []
  const bad = (path, message) => errs.push({ path: `${at}${path}`, message })
  if (!r || typeof r !== 'object' || Array.isArray(r)) { bad('', 'must be an object'); return errs }
  for (const k of Object.keys(r)) if (!['id', 'description', 'enabled', 'action', 'layer', 'match', 'rateLimit', 'ban'].includes(k)) bad(`.${k}`, 'is not a rule field (id, description, enabled, action, layer, match, rateLimit, ban)')
  if (typeof r.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(r.id)) bad('.id', 'must be 1-64 characters: lowercase letters, digits, - and _')
  if (r.description !== undefined && (typeof r.description !== 'string' || r.description.length > 200)) bad('.description', 'must be a string of at most 200 characters')
  if (r.enabled !== undefined && typeof r.enabled !== 'boolean') bad('.enabled', 'must be true or false')
  if (!FIREWALL_ACTIONS.includes(r.action)) bad('.action', `must be one of ${FIREWALL_ACTIONS.join(', ')}`)
  if (r.layer !== undefined && !FIREWALL_LAYERS.includes(r.layer)) bad('.layer', `must be one of ${FIREWALL_LAYERS.join(', ')}`)
  if (r.action === 'rate_limit') {
    const rl = r.rateLimit
    if (!rl || typeof rl !== 'object') bad('.rateLimit', 'is required for rate_limit rules: { requests, windowSeconds, by }')
    else {
      if (!Number.isInteger(rl.requests) || rl.requests < 1 || rl.requests > 100_000) bad('.rateLimit.requests', 'must be a whole number between 1 and 100000')
      if (!Number.isInteger(rl.windowSeconds) || rl.windowSeconds < 1 || rl.windowSeconds > 86_400) bad('.rateLimit.windowSeconds', 'must be whole seconds between 1 and 86400')
      if (rl.by !== undefined && !RATE_LIMIT_BY.includes(rl.by)) bad('.rateLimit.by', `must be one of ${RATE_LIMIT_BY.join(', ')}`)
      for (const k of Object.keys(rl)) if (!['requests', 'windowSeconds', 'by'].includes(k)) bad(`.rateLimit.${k}`, 'is not a rate limit field (requests, windowSeconds, by)')
    }
  } else if (r.rateLimit !== undefined) bad('.rateLimit', 'is only allowed on rate_limit rules')
  // TES-764: a block rule that also bans repeat offenders (bans exist on the CMS layer only).
  if (r.ban !== undefined) {
    const b = r.ban
    if (r.action !== 'block') bad('.ban', 'is only allowed on block rules')
    if ((r.layer || 'cms') !== 'cms') bad('.ban', 'only exists on the CMS layer (the website helper keeps no bans)')
    if (!b || typeof b !== 'object' || Array.isArray(b)) bad('.ban', 'must be an object: { hits, windowSeconds, banSeconds }')
    else {
      for (const k of Object.keys(b)) if (!['hits', 'windowSeconds', 'banSeconds'].includes(k)) bad(`.ban.${k}`, 'is not a ban field (hits, windowSeconds, banSeconds)')
      if (!Number.isInteger(b.hits) || b.hits < 1 || b.hits > 10_000) bad('.ban.hits', 'must be a whole number between 1 and 10000')
      if (!Number.isInteger(b.windowSeconds) || b.windowSeconds < 5 || b.windowSeconds > 86_400) bad('.ban.windowSeconds', 'must be whole seconds between 5 and 86400')
      if (!Number.isInteger(b.banSeconds) || b.banSeconds < 30 || b.banSeconds > 30 * 86_400) bad('.ban.banSeconds', 'must be whole seconds between 30 and 2592000 (30 days)')
    }
  }
  const m = r.match
  if (!m || typeof m !== 'object' || Array.isArray(m)) { bad('.match', 'must be an object with at least one condition'); return errs }
  const layer = r.layer || 'cms'
  validateMatch(m, `${at}.match`, errs, { country: country || layer === 'site', top: true })
  if (layer !== 'cms') {
    if (m.routeGroup) bad('.match.routeGroup', 'only exists on the CMS layer; use path for the website (or layer: "cms")')
    if (m.tokenId) bad('.match.tokenId', 'only exists on the CMS layer (website visitors have no Separe token)')
    if (r.rateLimit?.by === 'principal') bad('.rateLimit.by', '"principal" only exists on the CMS layer; use "ip" for the website')
  }
  return errs
}

function validateMatch(m, at, errs, { country, top }) {
  const bad = (path, message) => errs.push({ path: `${at}${path}`, message })
  const keys = Object.keys(m)
  for (const k of keys) if (!MATCH_KEYS.includes(k) || (k === 'not' && !top)) bad(`.${k}`, k === 'not' ? 'cannot be nested' : `is not a condition (${MATCH_KEYS.join(', ')})`)
  if (!keys.length) bad('', 'needs at least one condition (to match every request use path: ["/"])')
  const list = (k, max, check) => {
    if (m[k] === undefined) return
    if (!Array.isArray(m[k]) || !m[k].length) return bad(`.${k}`, 'must be a non-empty array')
    if (m[k].length > max) return bad(`.${k}`, `has more than ${max} entries; put long lists at your CDN or WAF`)
    m[k].forEach((v, i) => { const e = check(v); if (e) bad(`.${k}[${i}]`, e) })
  }
  list('ip', 1000, (v) => { const r = parseCidr(v); return typeof r === 'string' ? r : null })
  list('country', 250, (v) => (typeof v === 'string' && /^[A-Za-z]{2}$/.test(v) ? null : 'must be a two-letter ISO country code'))
  if (m.country && !country) bad('.country', 'needs GeoIP: set SEPARE_GEOIP_DB to a local MaxMind .mmdb file (on the website layer the helper reads the platform country header)')
  list('userAgent', 200, checkTextPattern)
  list('userAgentList', 10, (v) => (UA_LISTS[v] ? null : `is not a list (${Object.keys(UA_LISTS).join(', ')})`))
  if (m.emptyUserAgent !== undefined && typeof m.emptyUserAgent !== 'boolean') bad('.emptyUserAgent', 'must be true or false')
  list('path', 100, checkPathPattern)
  list('routeGroup', ROUTE_GROUPS.length, (v) => (ROUTE_GROUPS.includes(v) ? null : `is not a route group (${ROUTE_GROUPS.join(', ')})`))
  list('method', 10, (v) => (typeof v === 'string' && /^[A-Za-z]{3,7}$/.test(v) ? null : 'must be an HTTP method'))
  list('principal', 4, (v) => (PRINCIPAL_KINDS.includes(v) ? null : `must be one of ${PRINCIPAL_KINDS.join(', ')}`))
  list('tokenId', 100, (v) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? null : 'must be a token id'))
  list('missingHeaders', 20, (v) => (typeof v === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(v) ? null : 'must be a header name'))
  if (m.not !== undefined && top) {
    if (!m.not || typeof m.not !== 'object' || Array.isArray(m.not)) bad('.not', 'must be an object of conditions')
    else validateMatch(m.not, `${at}.not`, errs, { country, top: false })
  }
}
