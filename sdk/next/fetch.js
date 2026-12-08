// Internal (not a package entry point): the data helpers behind `defineLive()` (`separe/next/live`) and the
// draft-mode plumbing `separe/next` shares with it. `next` is a peer dependency of the host app; `next/headers` is
// imported lazily inside functions so this module also loads in plain Node (tests, scripts).

import { PREVIEW_PERSPECTIVE_COOKIE, normalizePreviewPerspective } from '../internal/draft-mode.js'
import { createRouteHelpers } from './routing.js' // WS-K
import { createTranslator } from '../i18n.js' // WS-K 0.5 (TES-247)
import { prefixFor } from '../internal/tags.js' // R-07: tags start with separe:<projectId>
import { NEXT_CLIENT_NAME } from '../internal/version.js'

/** Load `draftMode` from next/headers; null outside Next. The literal specifier keeps bundlers happy. */
export async function loadDraftMode() {
  try {
    return (await import('next/headers')).draftMode
  } catch {
    return null
  }
}

// TES-607: the same rule as the server's cache tags (`typeHints` in src/query/index.ts; documented in index.d.ts).
export const inferTypes = (query, params) => typeHints(query, params).types
export const isTypedQuery = (query, params) => typeHints(query, params).typed

function typeHints(query, params) {
  const types = new Set()
  // String literals and comments blanked (same length), so brackets, stars, arrows and operators inside them are ignored.
  const code = blankLiterals(query)
  let subqueries = 0
  let typed = !code.includes('->')
  for (let i = 0; i < code.length; i++) {
    if (code[i] !== '*') continue
    let j = i + 1
    while (j < code.length && /\s/.test(code[j])) j++
    if (code[j] !== '[') {
      // `*` without a filter reads every document, unless it is a multiplication (an operand before it).
      let k = i - 1
      while (k >= 0 && /\s/.test(code[k])) k--
      if (k < 0 || '(,:[=|{!&'.includes(code[k])) typed = false
      continue
    }
    let depth = 0, end = j
    for (; end < code.length; end++) { if (code[end] === '[') depth++; else if (code[end] === ']' && --depth === 0) break }
    subqueries++
    const restricted = typesOfFilter(code, query, j + 1, end, params)
    if (restricted) for (const t of restricted) types.add(t)
    else typed = false
  }
  return hinted(types, typed && subqueries > 0)
}

// More than 32 types (MAX_TYPE_TAGS on the server): untyped, so Next.js never drops a type tag.
const hinted = (types, typed) => (types.size > 32 ? { types: [], typed: false } : { types: [...types], typed })

function blankLiterals(query) {
  let out = ''
  for (let i = 0; i < query.length;) {
    const c = query[i]
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < query.length && query[j] !== c) j += query[j] === '\\' ? 2 : 1
      if (j >= query.length) { out += c + ' '.repeat(query.length - i - 1); break }
      out += c + ' '.repeat(j - i - 1) + c
      i = j + 1
    } else if (c === '/' && query[i + 1] === '/') {
      let j = i
      while (j < query.length && query[j] !== '\n') j++
      out += ' '.repeat(j - i)
      i = j
    } else { out += c; i++ }
  }
  return out
}

function splitTop(code, s, e, op) {
  const parts = []
  let depth = 0, from = s
  for (let i = s; i < e; i++) {
    const c = code[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (depth === 0 && code.startsWith(op, i)) { parts.push([from, i]); from = i + op.length; i += op.length - 1 }
  }
  parts.push([from, e])
  return parts
}

function wraps(code, s, e) {
  let depth = 0
  for (let i = s; i < e; i++) {
    const c = code[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if ((c === ')' || c === ']' || c === '}') && --depth === 0) return i === e - 1
  }
  return false
}

function trim(code, s, e) {
  while (s < e && /\s/.test(code[s])) s++
  while (e > s && /\s/.test(code[e - 1])) e--
  return [s, e]
}

function typesOfFilter(code, query, s0, e0, params) {
  const [s, e] = trim(code, s0, e0)
  if (s >= e) return null
  const anyOf = splitTop(code, s, e, '||')
  if (anyOf.length > 1) {
    const out = []
    for (const [a, b] of anyOf) {
      const t = typesOfFilter(code, query, a, b, params)
      if (!t) return null
      out.push(...t)
    }
    return out
  }
  const allOf = splitTop(code, s, e, '&&')
  if (allOf.length > 1) {
    let out = null
    for (const [a, b] of allOf) {
      const t = typesOfFilter(code, query, a, b, params)
      if (t) (out ??= []).push(...t)
    }
    return out
  }
  if (code[s] === '(' && wraps(code, s, e)) return typesOfFilter(code, query, s + 1, e - 1, params)
  const text = code.slice(s, e)
  const left = /^(?:@\s*\.\s*)?_type(?:\s*==|\s+in\b)/.exec(text)
  if (left) return typesOfOperand(code, query, s + left[0].length, e, params, !left[0].endsWith('=='))
  const right = /==\s*(?:@\s*\.\s*)?_type$/.exec(text)
  if (right) return typesOfOperand(code, query, s, s + right.index, params, false)
  return null
}

function typesOfOperand(code, query, s0, e0, params, list) {
  const [s, e] = trim(code, s0, e0)
  const raw = query.slice(s, e)
  const str = /^"([^"\\]*)"$|^'([^'\\]*)'$/.exec(raw)
  if (str) return list ? null : [str[1] ?? str[2]]
  const param = /^\$(\w+)$/.exec(raw)
  if (param) {
    const v = params && Object.hasOwn(params, param[1]) ? params[param[1]] : undefined
    if (!list) return typeof v === 'string' ? [v] : null
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null
  }
  if (!list || code[s] !== '[' || !wraps(code, s, e)) return null
  const out = []
  for (const [a, b] of splitTop(code, s + 1, e - 1, ',')) {
    if (!code.slice(a, b).trim()) continue
    const t = typesOfOperand(code, query, a, b, params, false)
    if (!t) return null
    out.push(...t)
  }
  return out
}

/**
 * The data half of `defineLive()` (`separe/next/live`): `{ separeFetch, getDictionary, isDraftMode, resolveRoute,
 * separeStaticParams, separeSitemap }`. Outside draft mode queries are cached in Next's data cache under
 * `separe:<projectId>`, `separe:<projectId>:type:<type>` and any custom tags (the client's project; `tagPrefix`
 * replaces `separe:<projectId>`), so the webhook handler and live events can revalidate them. In draft mode they use
 * the Studio's perspective, the server-only `serverToken` and no cache. TES-601: outside draft mode a configured
 * `serverToken` reads the public view of the published perspective (`visibility: 'public'`), so the site's queries do not spend the anonymous budget.
 */
export function createFetchHelpers({ client: userClient, serverToken, revalidate, tagPrefix: customPrefix, draftMode, perspective: getPerspective = previewPerspective, missingKeys } = {}) {
  if (!userClient) throw new Error('defineLive: `client` is required')
  const client = asNextClient(userClient)
  const tagPrefix = prefixFor(client, customPrefix)

  async function isDraftMode() {
    const fn = draftMode || (await loadDraftMode())
    if (!fn) return false
    try {
      return (await fn()).isEnabled
    } catch (err) {
      // Next's control-flow errors (dynamic usage, prerender bailouts) carry a `digest` and must propagate.
      // Anything else means "no request scope" (e.g. generateStaticParams): treat as published.
      if (err && typeof err === 'object' && 'digest' in err) throw err
      return false
    }
  }

  // TES-361: `requestTag` (next-sanity's name) is the request tag (`?tag=`, after the client's `requestTagPrefix`), e.g.
  // `blog.post`; `tags` are Next cache tags.
  async function separeFetch({ query, params = {}, tags = [], perspective, revalidate: rv = revalidate, requestTag }) {
    if (await isDraftMode()) {
      if (!serverToken) throw new Error('separeFetch: draft mode needs `serverToken` in defineLive()')
      // TES-009: the perspective the Studio's Presentation tool picked (drafts, published or a release); stega follows the client's config.
      // In draft mode the published perspective keeps stega too, so the overlay works on every perspective.
      return client.fetch(query, params, { perspective: await getPerspective(), token: serverToken, cache: 'no-store', stega: { published: true }, tag: requestTag })
    }
    // TES-008: a query whose result may depend on documents of any type (no type filter on a subquery, or a `->`
    // dereference) is also tagged `<prefix>:untyped`, which every change carries (live events and the webhook handler).
    // TES-607: `_type == $type` takes its types from params; an unresolved parameter makes the query untyped.
    const hints = typeHints(query, params)
    const next = { tags: [tagPrefix, ...hints.types.map((t) => `${tagPrefix}:type:${t}`), ...(hints.typed ? [] : [`${tagPrefix}:untyped`]), ...tags] }
    const options = { perspective, next, tag: requestTag }
    // TES-601: the server token goes with published queries too, so the site's SSR, ISR and `next build` are not charged
    // to the anonymous query budget of the web server's one address. With `visibility: 'public'`: the server evaluates
    // the public view (what an anonymous caller reads), so a token that may read drafts or private types never puts them on a public page.
    if (serverToken && (perspective === undefined || perspective === 'published')) Object.assign(options, { perspective: 'published', token: serverToken, visibility: 'public' })
    // A numeric revalidate is time-based; otherwise cache until a tag is revalidated. Next warns when
    // `cache` and `revalidate` are both set, so only one of them is sent.
    if (typeof rv === 'number' && rv > 0) next.revalidate = rv
    else if (rv === 0) options.cache = 'no-store'
    else options.cache = 'force-cache'
    return client.fetch(query, params, options)
  }

  /**
   * TES-247: the UI dictionary in one language (fallbacks applied on the server), cached under `separe:<projectId>:dictionary`
   * until the revalidate webhook (or `revalidate` seconds). `const { t } = await getDictionary(lang); t('cart.items', { count })`.
   */
  async function getDictionary(locale, { prefix, revalidate: rv = revalidate, requestTag } = {}) {
    const options = { prefix, tag: requestTag } // TES-361
    if (await isDraftMode()) Object.assign(options, { cache: 'no-store', ...(serverToken ? { token: serverToken } : {}) })
    else if (typeof rv === 'number' && rv > 0) options.next = { tags: [tagPrefix, `${tagPrefix}:dictionary`], revalidate: rv }
    else if (rv === 0) options.cache = 'no-store'
    else { options.next = { tags: [tagPrefix, `${tagPrefix}:dictionary`] }; options.cache = 'force-cache' }
    const body = await client.dictionary(locale, options)
    const messages = body?.messages ?? {}
    // WS-I 0.15: `missingKeys` (a createMissingKeyReporter() result) registers keys t() cannot find.
    return { locale, tag: body?.tag ?? locale, dir: body?.dir ?? 'ltr', messages, missing: body?.missing ?? [], t: createTranslator(messages, { locale: body?.tag ?? locale, report: missingKeys }) }
  }

  /**
   * TES-483: public profiles (the `profiles` module), cached under `<prefix>:profiles` and `<prefix>:untyped` (live
   * events of a profile change carry the latter). A profile change sends no webhook, so without `revalidate` the
   * cache is also time-based: 60 seconds.
   */
  const PROFILE_REVALIDATE = 60
  async function profileOptions({ revalidate: rv = revalidate, requestTag } = {}) {
    const options = { tag: requestTag }
    if (await isDraftMode()) return Object.assign(options, { cache: 'no-store', ...(serverToken ? { token: serverToken } : {}) })
    if (rv === 0) return Object.assign(options, { cache: 'no-store' })
    options.next = { tags: [tagPrefix, `${tagPrefix}:profiles`, `${tagPrefix}:untyped`], revalidate: typeof rv === 'number' && rv > 0 ? rv : PROFILE_REVALIDATE }
    return options
  }
  /** One public profile by user id or slug, or null. */
  async function getProfile(idOrSlug, options) { return client.profiles.get(idOrSlug, await profileOptions(options)) }
  /** Every public profile of the project. */
  async function getProfiles(options) { return client.profiles.list(await profileOptions(options)) }
  /** The author archive of a public profile ({ profile, linked, documents, total }), or null. */
  async function getProfileContent(idOrSlug, { type, page, pageSize, ...options } = {}) {
    return client.profiles.content(idOrSlug, { ...(await profileOptions(options)), type, page, pageSize })
  }

  // WS-K: resolveRoute / separeStaticParams / separeSitemap share this client, draft mode and tag prefix.
  return { separeFetch, getDictionary, getProfile, getProfiles, getProfileContent, isDraftMode, ...createRouteHelpers({ client, separeFetch, isDraftMode, serverToken, tagPrefix }) }
}

/**
 * The props `defineLive()` hands to the client `<SepareLive/>`: the project's coordinates, the draft-mode flag and,
 * only in draft mode, the browser token that may read draft events. Only these fields reach the browser; the
 * client's own (server) token never does. One field per line, so none can end up behind a comment.
 */
export function liveProps(cfg, { draft = false, browserToken, tagPrefix } = {}) {
  return {
    apiHost: cfg.apiHost,
    useProjectHostname: cfg.useProjectHostname, // TES-417
    projectId: cfg.projectId,
    dataset: cfg.dataset,
    apiVersion: cfg.apiVersion,
    tagPrefix,
    requestTagPrefix: cfg.requestTagPrefix, // TES-361
    includeDrafts: draft && !!browserToken,
    token: draft ? browserToken : undefined,
  }
}

/**
 * TES-361: the client the Next helpers use: the same configuration, named `separe-next/<version>` in `X-Separe-Client`
 * (a custom `clientName` is kept). Clients without `withConfig` (test doubles) are used as they are.
 */
export function asNextClient(client) {
  if (typeof client?.withConfig !== 'function' || typeof client?.config !== 'function') return client
  const name = client.config().clientName
  if (name && !String(name).startsWith('separe-js/')) return client
  return client.withConfig({ clientName: NEXT_CLIENT_NAME })
}

/** TES-009: the preview perspective chosen in the Studio (draft mode only); `drafts` when none was set. */
export async function previewPerspective() {
  try {
    const { cookies } = await import('next/headers')
    const v = (await cookies()).get(PREVIEW_PERSPECTIVE_COOKIE)?.value
    return normalizePreviewPerspective(v ? decodeURIComponent(v) : '')
  } catch (err) {
    if (err && typeof err === 'object' && 'digest' in err) throw err
    return 'drafts'
  }
}
