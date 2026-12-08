// TES-247 / TES-248: zero-dependency i18n helpers shared by the server, the SDK and `separe/next`.
//   Dictionary:  formatMessage(), createTranslator(), placeholdersOf()      (site UI strings, plural forms)
//   Missing keys: createMissingKeyReporter()                               (WS-I 0.15: auto-register strings in development)
//   Redirects:   compileRedirects(), matchRedirect(), redirectLoops()        (the redirect manager, applied at the edge)
//   Pathnames:   matchPathname(), fillPathname()                             (app-defined routes, like next-intl)
// Everything here is pure: no I/O, no globals besides Intl, so it runs in Node, the edge runtime and browsers.

// ---------------------------------------------------------------- dictionary

export const PLURAL_CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other']
export const DICTIONARY_KEY_RE = /^[A-Za-z0-9_]+(?:[.\-][A-Za-z0-9_]+)*$/

const PLACEHOLDER_RE = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g

/** `{name}` placeholders of a message (a string or a plural object), sorted and unique. */
export function placeholdersOf(message) {
  const out = new Set()
  const scan = (s) => { if (typeof s === 'string') for (const m of s.matchAll(PLACEHOLDER_RE)) out.add(m[1]) }
  if (message && typeof message === 'object') for (const v of Object.values(message)) scan(v)
  else scan(message)
  return [...out].sort()
}

const pluralRules = new Map()
function pluralOf(locale, n) {
  const key = locale || 'en'
  let r = pluralRules.get(key)
  if (!r) {
    try { r = new Intl.PluralRules(key.replace(/_/g, '-')) } catch { r = new Intl.PluralRules('en') }
    if (pluralRules.size < 200) pluralRules.set(key, r)
  }
  return r.select(n)
}

/**
 * Format one message: `{name}` placeholders are replaced from `params`; a plural message (`{ one, few, other }`)
 * picks its form from `params.count` with `Intl.PluralRules(locale)`, `zero` wins for 0 when present.
 * Numbers are formatted with `Intl.NumberFormat(locale)`. Unknown placeholders stay as written.
 */
export function formatMessage(message, params = {}, locale = 'en') {
  let s = message
  if (message && typeof message === 'object') {
    const n = Number(params.count ?? 0)
    const cat = n === 0 && typeof message.zero === 'string' ? 'zero' : pluralOf(locale, n)
    s = typeof message[cat] === 'string' ? message[cat] : message.other ?? Object.values(message).find((x) => typeof x === 'string') ?? ''
  }
  if (typeof s !== 'string') return ''
  let nf
  return s.replace(PLACEHOLDER_RE, (all, name) => {
    if (!(name in params) || params[name] === undefined || params[name] === null) return all
    const v = params[name]
    if (typeof v === 'number') {
      try { nf ??= new Intl.NumberFormat(String(locale).replace(/_/g, '-')) } catch { nf = new Intl.NumberFormat('en') }
      return nf.format(v)
    }
    return String(v)
  })
}

/**
 * `t(key, params?, fallback?)` over a resolved message map (`GET …/i18n/dictionary?locale=sk` → `messages`).
 * A missing key returns the fallback (formatted with `params`) or the key, and calls `onMissing(key, { fallback, params })`.
 * WS-I 0.15: `report` (a `createMissingKeyReporter()` result) registers missing keys in the project's dictionary,
 * with the fallback as the default-language text and the param *names* (never their values).
 */
export function createTranslator(messages, { locale = 'en', onMissing, report } = {}) {
  const map = messages || {}
  const t = (key, params, fallback) => {
    const m = map[key]
    if (m === undefined || m === null || m === '') {
      onMissing?.(key, { fallback, params })
      if (report) {
        const names = params && typeof params === 'object' ? Object.keys(params) : []
        const info = { ...(typeof fallback === 'string' ? { defaultValue: fallback } : {}), ...(names.length ? { params: names } : {}) }
        if (typeof report === 'function') report(key, info)
        else report.report?.(key, info)
      }
      return typeof fallback === 'string' ? formatMessage(fallback, params || {}, locale) : key
    }
    return formatMessage(m, params || {}, locale)
  }
  t.has = (key) => map[key] !== undefined && map[key] !== null && map[key] !== ''
  t.locale = locale
  t.messages = map
  return t
}

// ---------------------------------------------------------------- missing-key reporter (WS-I 0.15)

const PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/

/**
 * Collect keys `t()` could not find and register them in the project's dictionary (like i18next `saveMissing`):
 * batched (debounced by `delay` ms, at most 100 keys per request), each key sent once per session, invalid keys skipped.
 * Off unless `enabled` is true: meant for development and preview, never production unless you decide so.
 * Send through `client` with a `dictionary:register` token, or to `endpoint` (a same-origin route that adds the token
 * on the server, e.g. `createMissingKeysHandler` from `separe/next`), so no token reaches the browser.
 */
export function createMissingKeyReporter({ client, token, endpoint, enabled = false, lang, delay = 1000, maxKeys = 500, fetch: doFetch, headers, onRegistered, onError } = {}) {
  const seen = new Set()
  const queue = new Map()
  let timer = null
  let inflight = Promise.resolve()
  let stopped = !enabled
  if (enabled && !client && !endpoint) throw new Error('createMissingKeyReporter: pass `client` (with a dictionary:register token) or `endpoint`')

  const send = async (keys) => {
    const body = { keys, source: 'auto', ...(lang ? { lang } : {}) }
    if (endpoint) {
      const f = doFetch ?? globalThis.fetch
      const res = await f(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', ...(headers ?? {}) }, body: JSON.stringify(body) })
      const json = await res.json().catch(() => null)
      if (!res.ok) throw Object.assign(new Error(json?.error?.message ?? `Missing-key registration failed with status ${res.status}`), { status: res.status, code: json?.error?.code, details: json?.error?.details })
      return json
    }
    return client.registerDictionaryKeys(keys, { token, source: 'auto', ...(lang ? { lang } : {}) })
  }

  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null }
    if (stopped || !queue.size) return inflight
    const batch = [...queue.values()].slice(0, 100)
    for (const k of batch) queue.delete(k.key)
    inflight = inflight.then(async () => {
      try {
        const r = await send(batch)
        onRegistered?.(r)
      } catch (err) {
        const status = err?.status
        if (status === 429) {
          // Rate limited: put the keys back and try again after Retry-After.
          for (const k of batch) queue.set(k.key, k)
          schedule(Math.max(1, Number(err?.details?.retryAfter) || 5) * 1000)
        } else if (status === 401 || status === 403 || status === 404) stopped = true // wrong token or endpoint: stop trying
        onError?.(err)
      }
      if (queue.size && !timer) schedule(delay)
    })
    return inflight
  }

  function schedule(ms) {
    if (timer || stopped) return
    timer = setTimeout(() => { timer = null; flush() }, ms)
    timer?.unref?.() // never keep a Node process alive for this
  }

  const report = (key, info = {}) => {
    if (stopped || typeof key !== 'string' || seen.has(key) || seen.size >= maxKeys) return
    seen.add(key)
    if (!DICTIONARY_KEY_RE.test(key) || key.length > 200) return
    const item = { key }
    if (typeof info.defaultValue === 'string' && info.defaultValue && info.defaultValue.length <= 2000) item.defaultValue = info.defaultValue
    const params = Array.isArray(info.params) ? info.params.filter((p) => PARAM_NAME_RE.test(p)).slice(0, 20) : []
    if (params.length) item.params = params
    if (typeof info.description === 'string' && info.description) item.description = info.description.slice(0, 500)
    queue.set(key, item)
    if (queue.size >= 100) flush()
    else schedule(delay)
  }

  return { report, flush, get enabled() { return !stopped }, pending: () => queue.size }
}

// ---------------------------------------------------------------- redirects

export const REDIRECT_STATUSES = [301, 302, 307, 308]

/** The comparison key of a path: decoded, no query, collapsed slashes, no trailing slash, lowercase. */
export function redirectKey(path) {
  let p = String(path ?? '').replace(/[?#].*$/, '')
  try { p = decodeURI(p) } catch { /* keep as sent */ }
  p = ('/' + p).replace(/\/{2,}/g, '/')
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1)
  return p.toLowerCase()
}

const isAbsolute = (to) => /^https?:\/\//i.test(to)

/**
 * TES-744: the query parameters of an exact redirect source (`/?p=101` → [["p", "101"]]), sorted; [] when it has none.
 * An exact source with a query matches only requests that carry each of these parameters with that value.
 */
export function redirectSourceQuery(from) {
  const s = String(from ?? '').replace(/#.*$/, '')
  const i = s.indexOf('?')
  if (i < 0) return []
  const out = []
  try { for (const [k, v] of new URLSearchParams(s.slice(i + 1))) if (k) out.push([k, v]) } catch { /* no parameters */ }
  return out.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1))
}

/** TES-744: the comparison key of an exact source: the path's key plus its sorted query (`/?p=101` and `/` differ). */
export function redirectSourceKey(from) {
  const q = redirectSourceQuery(from)
  return redirectKey(from) + (q.length ? '?' + q.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&') : '')
}

/** Does a request carrying `params` (URLSearchParams) match the query of a source (every pair present)? */
const queryMatches = (query, params) => query.every(([k, v]) => !!params && params.getAll(k).includes(v))

/** Problems of one redirect definition (`[]` when valid): `{ field, message }`. */
export function checkRedirect(r) {
  const out = []
  if (!r || typeof r !== 'object') return [{ field: '', message: 'A redirect is { from, to, status?, match?, site?, lang? }' }]
  const match = r.match ?? 'exact'
  if (match !== 'exact' && match !== 'regex') out.push({ field: 'match', message: 'match is "exact" or "regex"' })
  if (typeof r.from !== 'string' || !r.from) out.push({ field: 'from', message: 'from is required' })
  else if (r.from.length > 2000) out.push({ field: 'from', message: 'from is at most 2000 characters' })
  else if (match === 'regex') {
    try { new RegExp(r.from) } catch (e) { out.push({ field: 'from', message: `Invalid regular expression: ${e.message}` }) }
    if (!r.from.startsWith('^')) out.push({ field: 'from', message: 'Anchor a regex at the start of the path, e.g. "^/blog/(\\\\d+)/(.*)$"' })
  } else if (!r.from.startsWith('/') || r.from.startsWith('//')) out.push({ field: 'from', message: 'from is a path starting with "/", e.g. /old-page' })
  // TES-744: browsers never send the fragment, so a source with "#" would quietly be a redirect of its path.
  else if (r.from.includes('#')) out.push({ field: 'from', message: 'from cannot contain "#": browsers never send the part after it. Use the path (and query) only, e.g. /old-page or /?p=123' })
  else if (r.from.includes('?') && !redirectSourceQuery(r.from).length) out.push({ field: 'from', message: 'from has a "?" but no query parameters; use /old-page or /?p=123' })
  if (typeof r.to !== 'string' || !r.to) out.push({ field: 'to', message: 'to is required' })
  else if (r.to.length > 2000) out.push({ field: 'to', message: 'to is at most 2000 characters' })
  else if (!(r.to.startsWith('/') && !r.to.startsWith('//') && !r.to.includes('\\')) && !isAbsolute(r.to)) out.push({ field: 'to', message: 'to is a path starting with "/" or an absolute http(s) URL' })
  else if (/[\u0000-\u001f\u007f]/.test(r.to)) out.push({ field: 'to', message: 'to contains control characters' })
  if (r.status !== undefined && !REDIRECT_STATUSES.includes(r.status)) out.push({ field: 'status', message: 'status is 301, 302, 307 or 308' })
  if (match === 'exact' && typeof r.from === 'string' && typeof r.to === 'string' && !isAbsolute(r.to) && redirectKey(r.from) === redirectKey(r.to)) {
    // TES-744: `/?p=101` → `/` is not a loop; it is one when the target carries every parameter of the source again.
    let target = null
    try { target = new URLSearchParams(r.to.includes('?') ? r.to.slice(r.to.indexOf('?') + 1).replace(/#.*$/, '') : '') } catch { /* none */ }
    if (queryMatches(redirectSourceQuery(r.from), target)) out.push({ field: 'to', message: 'A redirect cannot point at itself' })
  }
  return out
}

/**
 * Compile a redirect list (enabled entries only) for repeated matching. Exact rules are looked up by key; regex rules
 * are tried in list order after them. TES-744: an exact rule whose source has a query (`/?p=101`) is tried before the
 * rules of the same path without one, and only matches requests that carry its parameters.
 */
export function compileRedirects(list) {
  const exact = new Map()
  const regex = []
  for (const r of Array.isArray(list) ? list : []) {
    if (!r || r.enabled === false || typeof r.from !== 'string' || typeof r.to !== 'string') continue
    const rule = { id: String(r.id ?? ''), from: r.from, to: r.to, status: REDIRECT_STATUSES.includes(r.status) ? r.status : 308, site: r.site || '', lang: r.lang || '', match: r.match === 'regex' ? 'regex' : 'exact' }
    if (rule.match === 'regex') {
      try { rule.re = new RegExp(rule.from) } catch { continue }
      regex.push(rule)
    } else {
      rule.query = redirectSourceQuery(rule.from)
      const k = redirectKey(rule.from)
      const l = exact.get(k)
      if (l) l.push(rule)
      else exact.set(k, [rule])
    }
  }
  for (const l of exact.values()) if (l.length > 1) l.sort((a, b) => b.query.length - a.query.length) // stable: list order otherwise
  return { exact, regex }
}

const inScope = (rule, site, lang) => (!rule.site || rule.site === (site || '')) && (!rule.lang || rule.lang === (lang || ''))

/**
 * The redirect for a request path (`/old?x=1`), or null. The request's query string is kept unless the target has
 * its own. Regex targets may use `$1` … `$9` and `$<name>`. TES-744: a source with a query (`/?p=101`) matches only a
 * request with those parameters; they are not carried to the target, the request's other parameters are.
 */
export function matchRedirect(compiled, { path, site = '', lang = '' }) {
  if (!compiled) return null
  const raw = String(path ?? '/')
  const pathname = raw.replace(/[?#].*$/, '') || '/'
  const query = raw.includes('?') ? raw.slice(raw.indexOf('?')).replace(/#.*$/, '') : ''
  const keep = (to) => (query && !to.includes('?') ? to + query : to)
  let params = null
  const paramsOf = () => {
    if (params === null) { try { params = new URLSearchParams(query.slice(1)) } catch { params = new URLSearchParams() } }
    return params
  }
  for (const rule of compiled.exact.get(redirectKey(pathname)) ?? []) {
    if (!inScope(rule, site, lang)) continue
    if (rule.query?.length) {
      if (!query || !queryMatches(rule.query, paramsOf())) continue
      const rest = [...paramsOf()].filter(([k, v]) => !rule.query.some(([qk, qv]) => qk === k && qv === v))
      const qs = rest.length ? `?${new URLSearchParams(rest)}` : ''
      return { to: qs && !rule.to.includes('?') ? rule.to + qs : rule.to, status: rule.status, id: rule.id }
    }
    return { to: keep(rule.to), status: rule.status, id: rule.id }
  }
  let decoded = pathname
  try { decoded = decodeURI(pathname) } catch { /* keep */ }
  for (const rule of compiled.regex) {
    if (!inScope(rule, site, lang)) continue
    const m = rule.re.exec(decoded) ?? (decoded !== pathname ? rule.re.exec(pathname) : null)
    if (!m) continue
    const to = rule.to.replace(/\$(\d|<([A-Za-z_][A-Za-z0-9_]*)>)/g, (_, d, name) => {
      const v = name ? m.groups?.[name] : m[Number(d)]
      return v === undefined ? '' : encodeURI(v)
    })
    return { to: keep(to), status: rule.status, id: rule.id }
  }
  return null
}

/**
 * Loops and chains in a redirect list: following every exact `from` and every literal `to` through the rules
 * (per site and language) either ends, or comes back to a path it saw (`loops`), or takes more than one hop (`chains`).
 */
export function redirectLoops(list) {
  const compiled = compileRedirects(list)
  const rules = [...compiled.exact.values()].flat().concat(compiled.regex)
  const loops = []
  const chains = []
  const seenLoop = new Set()
  for (const start of rules) {
    const begin = start.match === 'exact' ? start.from : null
    if (!begin) continue
    const scope = { site: start.site, lang: start.lang }
    const visited = [redirectSourceKey(begin)] // TES-744: /?p=1 is not / (a query source is its own start)
    const ids = []
    let p = begin
    for (let hop = 0; hop < 20; hop++) {
      const hit = matchRedirect(compiled, { path: p, ...scope })
      if (!hit) break
      ids.push(hit.id)
      if (isAbsolute(hit.to)) break
      const k = redirectSourceKey(hit.to)
      if (visited.includes(k)) {
        const key = [...new Set(ids)].sort().join(',')
        if (!seenLoop.has(key)) { seenLoop.add(key); loops.push({ ids: [...new Set(ids)], paths: [...visited, k] }) }
        break
      }
      visited.push(k)
      p = hit.to
    }
    if (ids.length > 1 && !loops.some((l) => l.ids.includes(start.id))) chains.push({ id: start.id, hops: ids.length, paths: visited })
  }
  return { loops, chains }
}

// ---------------------------------------------------------------- pathnames (app-defined routes)

const PARAM_SEG = /^\{([a-zA-Z_][a-zA-Z0-9_]*)\}$/

/** Match a language-relative path against a pathname pattern (`/shop/{category}`): the params, or null. */
export function matchPathname(pattern, path) {
  const a = String(pattern).split('/').filter(Boolean)
  const b = String(path).replace(/[?#].*$/, '').split('/').filter(Boolean)
  if (a.length !== b.length) return null
  const params = {}
  for (let i = 0; i < a.length; i++) {
    const m = PARAM_SEG.exec(a[i])
    if (m) { let v = b[i]; try { v = decodeURIComponent(v) } catch { /* keep */ } params[m[1]] = v }
    else if (a[i].toLowerCase() !== b[i].toLowerCase()) return null
  }
  return params
}

/** Fill a pathname pattern's `{param}` segments (URL-encoded). */
export function fillPathname(pattern, params = {}) {
  return String(pattern).replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, (_, k) => encodeURIComponent(String(params[k] ?? '')))
}
