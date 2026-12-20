// Separe client SDK: a small, dependency-free HTTP client with Sanity-like ergonomics.
// Runs anywhere `fetch` exists: Node 24, browsers, Next.js server components, edge runtimes.

export * from './i18n.js' // WS-K 0.5: dictionary translator, redirect matcher, pathnames
export * from './stega.js' // TES-009: stegaClean, stega encoding, data-separe attributes
import { stegaEncodeResult } from './stega.js'
import { SepareClientError, qs, headers, request as httpRequest, sendJson, normalizeTagPrefix, normalizeClientName, requestTag, withTag, withClientHeader, sleep } from './internal/http.js'
import { withRetries } from './retry.js'
import { screenSize } from './forms.js' // TES-700
import { Patch, Transaction, selectionOf, publishedIdOf, versionIdOf, mutationResultShape, randomReleaseId } from './internal/mutations.js'
export { SepareClientError } from './internal/http.js'
export { Patch, Transaction } from './internal/mutations.js'

const DEFAULT_API_VERSION = '2026-11-01'
/** GET URLs at or above this length fall back to POST (proxies and CDNs commonly cap at 8 KB). */
const MAX_GET_URL = 8192
/** The server reads at most this many documents per GET or POST /data/doc request. */
const DOC_IDS_PER_REQUEST = 100

function normalizeConfig(config) {
  if (!config || !config.projectId) throw new Error('createClient: `projectId` is required')
  if (!config.dataset) throw new Error('createClient: `dataset` is required')
  if (!config.apiHost) throw new Error('createClient: `apiHost` is required')
  // TES-417: the project id becomes a host name label.
  if (config.useProjectHostname && !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(config.projectId)) throw new Error(`createClient: projectId "${config.projectId}" is not a valid host name label, so \`useProjectHostname\` cannot be used; use the site address without it`)
  if (config.useProjectHostname) { try { new URL(config.apiHost) } catch { throw new Error('createClient: with `useProjectHostname`, `apiHost` must be a URL such as https://api.example.com') } }
  return {
    ...config,
    apiHost: String(config.apiHost).replace(/\/+$/, ''),
    apiVersion: String(config.apiVersion || DEFAULT_API_VERSION).replace(/^v/, ''),
    perspective: config.perspective || 'published',
    useCdn: config.useCdn ?? false,
    stega: normalizeStega(config.stega),
    // TES-361: Sanity's `requestTagPrefix` (every request's `?tag=` starts with it) and the `X-Separe-Client` name.
    requestTagPrefix: normalizeTagPrefix(config.requestTagPrefix),
    clientName: normalizeClientName(config.clientName),
  }
}

/** TES-009: `stega: true | { enabled, studioUrl?, filter? }` → `{ enabled, studioUrl?, filter? }`. Off by default. */
function normalizeStega(v) {
  if (!v) return { enabled: false }
  if (v === true) return { enabled: true }
  return { ...v, enabled: v.enabled !== false }
}
/**
 * The caching of a read: the caller's `cache` and `next` options as given; without either, `no-store` unless the read
 * is `cacheable` (`useCdn`, no token and, for queries, the published perspective).
 */
function cacheInit(init, options, cacheable) {
  if (options.cache !== undefined) init.cache = options.cache
  if (options.next !== undefined) init.next = options.next
  if (!cacheable && options.cache === undefined && options.next === undefined) init.cache = 'no-store'
}
/** TES-010: a perspective stack (`['rABC', 'drafts']`) travels as `rABC,drafts`. */
const perspectiveParam = (p) => (Array.isArray(p) ? p.join(',') : p)

/**
 * TES-019: marks a GROQ-lite query for `separe typegen`, which writes its result type into the `SepareQueries`
 * map; `client.fetch(query)` is then typed. At runtime it returns the query unchanged.
 */
export function defineQuery(query) {
  return query
}

/**
 * TES-008: parse a Server-Sent Events byte stream into `{ event, id, data, retry }` frames (comments are skipped).
 * `onBytes` is called for every chunk (the live client's stall watchdog).
 */
export async function* parseServerSentEvents(body, onBytes) {
  const reader = body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let frame = { event: 'message', id: undefined, data: [], retry: undefined }
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      onBytes?.()
      buf += dec.decode(value, { stream: true })
      let i
      while ((i = buf.search(/\r\n|\r|\n/)) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + (buf[i] === '\r' && buf[i + 1] === '\n' ? 2 : 1))
        if (line === '') {
          if (frame.data.length || frame.retry !== undefined) yield { event: frame.event, id: frame.id, data: frame.data.join('\n'), retry: frame.retry }
          frame = { event: 'message', id: undefined, data: [], retry: undefined }
          continue
        }
        if (line.startsWith(':')) continue
        const c = line.indexOf(':')
        const field = c < 0 ? line : line.slice(0, c)
        const val = c < 0 ? '' : line.slice(c + 1).replace(/^ /, '')
        if (field === 'event') frame.event = val
        else if (field === 'data') frame.data.push(val)
        else if (field === 'id') frame.id = val
        else if (field === 'retry' && /^\d+$/.test(val)) frame.retry = Number(val)
      }
    }
  } finally {
    reader.cancel().catch(() => {})
  }
}

/**
 * TES-417: the base URL of the project API. On the site address: `<apiHost>/p/<projectId>/v<version>`. With
 * `useProjectHostname` (like @sanity/client): the project host `https://<projectId>.<apiHost's host>/v<version>`,
 * which the server serves when it has a base domain (Server admin › Site address).
 */
export function projectApiBase(cfg) {
  const version = `v${String(cfg.apiVersion || DEFAULT_API_VERSION).replace(/^v/, '')}`
  const apiHost = String(cfg.apiHost).replace(/\/+$/, '')
  if (!cfg.useProjectHostname) return `${apiHost}/p/${encodeURIComponent(cfg.projectId)}/${version}`
  const u = new URL(apiHost)
  return `${u.protocol}//${cfg.projectId}.${u.host}${u.pathname.replace(/\/+$/, '')}/${version}`
}

export function createClient(userConfig) {
  const cfg = normalizeConfig(userConfig)
  // Resolve globalThis.fetch lazily so Next's patched fetch (and late polyfills) are picked up.
  const rawFetch = cfg.fetch || ((url, init) => globalThis.fetch(url, init))
  // TES-704: reads (GET, HEAD) that fail on the way are tried again (`maxRetries`, default 3; 0 turns it off).
  const doFetch = withRetries(rawFetch, { maxRetries: cfg.maxRetries, retryDelay: cfg.retryDelay })
  const base = projectApiBase(cfg)
  const ds = encodeURIComponent(cfg.dataset)

  // TES-361: every request names the client (`X-Separe-Client`) and carries `?tag=` (the prefix plus `options.tag`).
  const ctx = (options) => ({ clientName: cfg.clientName, prefix: cfg.requestTagPrefix, tag: options?.tag })
  const request = (url, init, options) => httpRequest(doFetch, url, init, ctx(options))

  async function query(groq, params = {}, options = {}) {
    const perspective = perspectiveParam(options.perspective || cfg.perspective)
    const token = tokenOf(options)
    // Sanity semantics: a token or a non-published perspective disables CDN-style caching.
    const cacheable = cfg.useCdn && !token && perspective === 'published'
    const init = { headers: headers(token), signal: options.signal }
    cacheInit(init, options, cacheable)

    // TES-009: stega only outside the published perspective (draft mode), and only when enabled.
    // Per call: `stega: false` turns it off, `true` on, an object overrides parts of the client's config.
    const stega = options.stega === undefined ? cfg.stega : options.stega === false ? { enabled: false } : options.stega === true ? { ...cfg.stega, enabled: true } : { ...cfg.stega, ...options.stega }
    const encode = stega.enabled && (perspective !== 'published' || stega.published === true)
    const sourceMap = encode || options.resultSourceMap === true
    const entries = [['query', groq]]
    for (const [name, value] of Object.entries(params || {})) entries.push([`$${encodeURIComponent(name)}`, JSON.stringify(value)])
    entries.push(['perspective', perspective])
    if (sourceMap) entries.push(['resultSourceMap', 'true'])
    if (options.visibility === 'public') entries.push(['visibility', 'public']) // TES-601: the public view, whatever the token reads
    let url = `${base}/data/query/${ds}${qs(entries)}`
    if (url.length < MAX_GET_URL) {
      init.method = 'GET'
    } else {
      url = `${base}/data/query/${ds}`
      init.method = 'POST'
      init.headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify({ query: groq, params: params || {}, perspective, ...(sourceMap ? { resultSourceMap: true } : {}), ...(options.visibility === 'public' ? { visibility: 'public' } : {}) })
    }
    const body = await request(url, init, options)
    if (encode && body && body.resultSourceMap) {
      body.result = stegaEncodeResult(body.result, body.resultSourceMap, { projectId: cfg.projectId, dataset: cfg.dataset, studioUrl: stega.studioUrl, filter: stega.filter })
    }
    return options.filterResponse === false ? body : body?.result
  }

  /**
   * TES-473: any number of ids. The server answers at most 100 per request, so longer lists go in groups of 100; a
   * group whose URL would be too long for proxies (MAX_GET_URL) is sent as POST /data/doc/:dataset { ids }, like query().
   */
  async function getDocuments(ids, options = {}) {
    const token = tokenOf(options)
    const groups = []
    for (let i = 0; i < ids.length; i += DOC_IDS_PER_REQUEST) groups.push(ids.slice(i, i + DOC_IDS_PER_REQUEST))
    const read = (group) => {
      const url = `${base}/data/doc/${ds}/${group.map(encodeURIComponent).join(',')}`
      if (url.length < MAX_GET_URL) return request(url, { method: 'GET', headers: headers(token), signal: options.signal, cache: 'no-store' }, options)
      return request(`${base}/data/doc/${ds}`, { method: 'POST', headers: headers(token, { 'Content-Type': 'application/json' }), body: JSON.stringify({ ids: group }), signal: options.signal, cache: 'no-store' }, options)
    }
    const bodies = await Promise.all(groups.map(read))
    const docs = bodies.flatMap((b) => (Array.isArray(b?.documents) ? b.documents : []))
    const byId = new Map(docs.filter(Boolean).map((d) => [d._id, d]))
    return ids.map((id) => byId.get(id) ?? null)
  }

  /** The token of one call: `options.token` (null sends none), else the client's. */
  const tokenOf = (options) => (options.token !== undefined ? options.token : cfg.token)

  /** A GET that a CDN may cache when it carries no token (routes, feeds, profiles, the dictionary). */
  function publicGet(path, entries, options = {}) {
    const token = tokenOf(options)
    const init = { method: 'GET', headers: headers(token), signal: options.signal }
    cacheInit(init, options, cfg.useCdn && !token)
    return request(`${base}${path}${qs(entries)}`, init, options)
  }

  /** GET a route resolver endpoint (published unless `options.perspective` says otherwise). */
  function routeGet(sub, entries, options = {}) {
    const perspective = perspectiveParam(options.perspective) || 'published'
    return publicGet(`/routes/${ds}/${sub}`, perspective !== 'published' ? [...entries, ['perspective', perspective]] : entries, options)
  }

  /**
   * TES-483: GET a profile endpoint. `orNull`: a 404 (no public profile) is null, not an error. A missing project or
   * dataset stays an error (TES-743: a private dataset read without a token answers like a missing one).
   */
  async function profileGet(sub, entries, options = {}, orNull = false) {
    try {
      return await publicGet(`/profiles/${ds}${sub}`, entries, options)
    } catch (err) {
      if (orNull && err instanceof SepareClientError && err.status === 404 && err.code === 'not_found' && !err.details?.dataset && !err.details?.project) return null
      throw err
    }
  }

  /** JSON request to the project API with the client token (releases, schedules; never cached). */
  const send = (method, path, payload, options = {}) => sendJson(doFetch, `${base}${path}`, method, payload, cfg.token, options, ctx())

  /** POST /data/actions/:dataset. Options: dryRun, strict, returnDocuments, transactionId, token, signal. */
  function runActions(actions, options = {}) {
    const body = { actions: Array.isArray(actions) ? actions : [actions] }
    for (const k of ['dryRun', 'strict', 'returnDocuments']) if (options[k] !== undefined) body[k] = !!options[k]
    if (options.transactionId) body.transactionId = options.transactionId
    return sendJson(doFetch, `${base}/data/actions/${ds}`, 'POST', body, cfg.token, options, ctx())
  }

  /** Mutations with @sanity/client's return options (`returnDocuments`, `returnFirst`) on top of `mutate`. */
  async function commit(mutations, options = {}, defaults = {}) {
    const o = { ...defaults, ...options }
    const raw = await client.mutate(mutations, { ...o, returnDocuments: o.returnDocuments || undefined })
    return mutationResultShape(raw, o)
  }

  const releaseAction = (actionType) => ({ releaseId }, options) => runActions({ actionType, releaseId }, options)

  /**
   * TES-008: the live content stream (`GET /data/live/:dataset`). An async iterable of messages:
   * `welcome`, `change` ({ id, tags, documentIds, perspective, at, ... }), `restart` (refetch everything) and `goaway`
   * (credentials no longer valid; iteration ends). Reconnects on its own with Last-Event-ID, so no change is missed
   * while the connection drops (a `restart` says when that could not be guaranteed). Uses fetch streaming, so it works
   * in browsers (with a token header, unlike EventSource), Node and edge runtimes.
   */
  function liveEvents(options = {}) {
    const token = tokenOf(options)
    const perspective = perspectiveParam(options.perspective) || (options.includeDrafts ? 'drafts' : 'published')
    const filter = Array.isArray(options.tags) && options.tags.length ? new Set(options.tags) : null
    const outer = new AbortController()
    if (options.signal) {
      if (options.signal.aborted) outer.abort()
      else options.signal.addEventListener('abort', () => outer.abort(), { once: true })
    }
    const state = { lastEventId: options.lastEventId ?? null }
    const tag = requestTag(cfg.requestTagPrefix, options.tag) // TES-361: checked before the stream starts
    let retry = 3000

    async function* run() {
      let attempt = 0
      let stallMs = 60_000
      while (!outer.signal.aborted) {
        const conn = new AbortController()
        const stop = () => conn.abort()
        outer.signal.addEventListener('abort', stop, { once: true })
        let watchdog = null
        const arm = () => { clearTimeout(watchdog); watchdog = setTimeout(() => conn.abort(), stallMs) }
        try {
          const url = withTag(`${base}/data/live/${ds}${qs([['perspective', perspective]])}`, tag)
          const h = headers(token, { Accept: 'text/event-stream' })
          if (state.lastEventId) h['Last-Event-ID'] = state.lastEventId
          let res
          try {
            res = await rawFetch(url, withClientHeader({ method: 'GET', headers: h, signal: conn.signal, cache: 'no-store' }, cfg.clientName))
          } catch (err) {
            if (outer.signal.aborted) return
            await sleep(Math.min(30_000, retry * 2 ** attempt++), outer.signal)
            continue
          }
          if (!res.ok) {
            const text = await res.text().catch(() => '')
            let body = null
            try { body = JSON.parse(text) } catch { body = text }
            const err = new SepareClientError(res.status, body, res.statusText || undefined)
            // Credentials, permissions or a bad request do not get better by retrying.
            if (res.status < 500 && res.status !== 429 && res.status !== 408) throw err
            await sleep(Math.min(30_000, retry * 2 ** attempt++), outer.signal)
            continue
          }
          arm()
          for await (const frame of parseServerSentEvents(res.body, arm)) {
            if (frame.retry !== undefined) retry = frame.retry
            if (!frame.data) continue
            let data
            try { data = JSON.parse(frame.data) } catch { continue }
            if (frame.event === 'welcome') {
              attempt = 0
              if (data.pingSeconds) stallMs = data.pingSeconds * 2500
              yield data
            } else if (frame.event === 'message') {
              if (frame.id) state.lastEventId = frame.id
              if (filter && !(data.tags || []).some((t) => filter.has(t))) continue
              yield data
            } else if (frame.event === 'restart') {
              if (data.lastEventId) state.lastEventId = data.lastEventId
              yield data
            } else if (frame.event === 'goaway') {
              yield data
              return
            } else if (frame.event === 'reconnect') {
              break
            }
          }
        } finally {
          clearTimeout(watchdog)
          outer.signal.removeEventListener('abort', stop)
          conn.abort()
        }
        if (!outer.signal.aborted) await sleep(Math.min(retry, 1000), outer.signal)
      }
    }

    const it = run()
    return {
      [Symbol.asyncIterator]() { return it },
      next: () => it.next(),
      return: (v) => { outer.abort(); return it.return(v) },
      /** Stop listening and end the iteration. */
      close() { outer.abort(); it.return(undefined).catch(() => {}) },
      /** Id of the last change seen (pass as `lastEventId` to continue later). */
      get lastEventId() { return state.lastEventId },
    }
  }

  const client = {
    fetch: query,

    async getDocument(id, options) {
      const [doc] = await getDocuments([id], options)
      return doc ?? undefined
    },
    getDocuments,

    /**
     * TES-482: the documents that point at `id`, and how (GET /data/backlinks/:dataset/:id): a reference field, a
     * mention or a link in rich text, a relation page property. Read with the caller's access, like a query: without a
     * token, the published, public documents of a public dataset.
     */
    getBacklinks(id, options = {}) {
      const token = tokenOf(options)
      const entries = []
      if (options.perspective) entries.push(['perspective', options.perspective])
      if (Array.isArray(options.types) && options.types.length) entries.push(['types', options.types.join(',')])
      if (options.limit) entries.push(['limit', String(options.limit)])
      if (options.cursor) entries.push(['cursor', options.cursor])
      if (options.includeTree) entries.push(['includeTree', 'true'])
      return request(`${base}/data/backlinks/${ds}/${encodeURIComponent(id)}${qs(entries)}`, { method: 'GET', headers: headers(token), signal: options.signal, cache: 'no-store' }, options)
    },

    /**
     * TES-432: full-text search (GET or POST /search/:dataset): ranked hits with highlights, the paging fields and, on
     * request, facets. Without a token: the published, public documents of a public dataset (cacheable like a query).
     * `separe/search` has the helpers for rendering snippets and reading a search page's URL.
     */
    search(q, options = {}) {
      const token = tokenOf(options)
      const perspective = options.perspective || undefined
      const list = (v) => (Array.isArray(v) ? (v.length ? v : undefined) : v || undefined)
      const body = { q, types: list(options.types), languages: list(options.languages ?? options.language), site: options.site || undefined, terms: list(options.terms),
        perspective, visibility: options.visibility || undefined, facets: list(options.facets), filter: options.filter || undefined, projection: options.projection || undefined,
        params: options.params && Object.keys(options.params).length ? options.params : undefined, typos: options.typos === false ? false : undefined,
        page: options.page, pageSize: options.pageSize, sort: options.sort, order: options.order }
      const entries = Object.entries(body).filter(([, v]) => v !== undefined).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : typeof v === 'object' ? JSON.stringify(v) : v])
      const init = { headers: headers(token), signal: options.signal }
      cacheInit(init, options, cfg.useCdn && !token && (!perspective || perspective === 'published'))
      let url = `${base}/search/${ds}${qs(entries)}`
      // Lists travel comma-separated in a URL: values with commas (and long requests) go as a POST body.
      const commas = [body.types, body.languages, body.terms, body.facets].some((v) => Array.isArray(v) && v.some((x) => String(x).includes(',')))
      if (url.length < MAX_GET_URL && !commas) init.method = 'GET'
      else {
        url = `${base}/search/${ds}`
        init.method = 'POST'
        init.headers['Content-Type'] = 'application/json'
        init.body = JSON.stringify(body)
      }
      return request(url, init, options)
    },

    /**
     * Raw mutations (POST /data/mutate). Accepts mutation objects, a `Patch` or a `Transaction`. Resolves to the full
     * result `{ transactionId, dryRun, results, validation, documents? }`.
     */
    async mutate(mutations, options = {}) {
      const list = mutations instanceof Patch ? [{ patch: mutations.serialize() }]
        : mutations instanceof Transaction ? mutations.serialize()
        : Array.isArray(mutations) ? mutations : [mutations]
      // TES-148: ids are always returned in `results`; `returnIds` is not sent.
      const url = `${base}/data/mutate/${ds}${qs([
        ['dryRun', options.dryRun], ['strict', options.strict], ['returnDocuments', options.returnDocuments],
      ])}`
      return request(url, {
        method: 'POST',
        headers: headers(tokenOf(options), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ mutations: list, transactionId: options.transactionId ?? (mutations instanceof Transaction ? mutations.transactionId() : undefined) }),
        signal: options.signal, cache: 'no-store',
      }, options)
    },

    // 0.17: @sanity/client write helpers on top of `mutate`, with its return shapes: the document by default for the
    // create calls and single-id patches, `{ transactionId, results, documentId(s) }` with `returnDocuments: false`.
    create(doc, options) {
      if (!doc || typeof doc._type !== 'string') throw new Error('create: the document needs a `_type`')
      return commit([{ create: doc }], options, { returnFirst: true, returnDocuments: true })
    },
    createOrReplace(doc, options) {
      if (!doc || typeof doc._id !== 'string') throw new Error('createOrReplace: the document needs an `_id`')
      return commit([{ createOrReplace: doc }], options, { returnFirst: true, returnDocuments: true })
    },
    createIfNotExists(doc, options) {
      if (!doc || typeof doc._id !== 'string') throw new Error('createIfNotExists: the document needs an `_id`')
      return commit([{ createIfNotExists: doc }], options, { returnFirst: true, returnDocuments: true })
    },
    /** `delete(id)` or `delete({ query, params })`; resolves to `{ transactionId, results, documentIds }` by default. */
    delete(selection, options) {
      return commit([{ delete: selectionOf(selection) }], options, {})
    },
    /** `patch(id | ids | { query, params }, operations?)` → a Patch: `.set().unset().inc()…commit()`. */
    patch(selection, operations) {
      return new Patch(selection, operations, (mutations, options, defaults) => commit(mutations, options, defaults))
    },
    /** `transaction(mutations?)` → a Transaction: `.create().patch(id, (p) => p.set(…)).delete(id).commit()`. */
    transaction(mutations) {
      return new Transaction(mutations, (list, options, defaults) => commit(list, options, defaults))
    },

    /**
     * Document, version and release actions with Sanity's names (POST /data/actions): `sanity.action.document.publish`,
     * `sanity.action.release.create`, … and Separe's `separe.action.*` (duplicate, restore, translate, release revert).
     */
    action(actions, options = {}) {
      return runActions(actions, options)
    },

    // @sanity/client version helpers: drafts (no releaseId) and release versions (`versions.<releaseId>.<id>`).
    createVersion(args, options) {
      const publishedId = args.publishedId ?? publishedIdOf(args.document?._id)
      if (!publishedId) throw new Error('createVersion: `publishedId` (or a document `_id`) is required')
      const versionId = versionIdOf(publishedId, args.releaseId)
      const action = { actionType: 'sanity.action.document.version.create', publishedId, versionId }
      if (args.baseId) Object.assign(action, { baseId: args.baseId }, args.ifBaseRevisionId ? { ifBaseRevisionId: args.ifBaseRevisionId } : {})
      if (args.document) action.document = { ...args.document, _id: versionId }
      return runActions(action, options)
    },
    discardVersion({ releaseId, publishedId }, purge = false, options) {
      const action = { actionType: 'sanity.action.document.version.discard', versionId: versionIdOf(publishedId, releaseId) }
      if (purge) action.purge = true
      return runActions(action, options)
    },
    replaceVersion(args, options) {
      const publishedId = args.publishedId ?? publishedIdOf(args.document?._id)
      if (!publishedId || !args.document) throw new Error('replaceVersion: `document` and `publishedId` (or a document `_id`) are required')
      return runActions({ actionType: 'sanity.action.document.version.replace', document: { ...args.document, _id: versionIdOf(publishedId, args.releaseId) } }, options)
    },
    unpublishVersion({ releaseId, publishedId }, options) {
      return runActions({ actionType: 'sanity.action.document.version.unpublish', publishedId, versionId: versionIdOf(publishedId, releaseId) }, options)
    },

    assets: {
      async upload(kind, data, options = {}) {
        if (kind !== 'image' && kind !== 'file') throw new Error("assets.upload: kind must be 'image' or 'file'")
        const filename = options.filename ?? (typeof data?.name === 'string' ? data.name : undefined)
        const contentType = options.contentType || (typeof data?.type === 'string' && data.type) || 'application/octet-stream'
        const url = `${base}/assets/${kind === 'image' ? 'images' : 'files'}/${ds}${qs([
          ['filename', filename], ['title', options.title], ['altText', options.altText],
        ])}`
        const body = await request(url, {
          method: 'POST', headers: headers(cfg.token, { 'Content-Type': contentType }), body: data, signal: options.signal, cache: 'no-store',
        }, options)
        return body?.document
      },
    },

    // WS-K: route resolver (`/routes/<dataset>/…`). Options: { site, host, lang, perspective, token, next, cache, signal }.
    routes: {
      resolve(path, options = {}) {
        return routeGet('resolve', [['path', path], ['host', options.host], ['site', options.site], ['lang', options.lang]], options)
      },
      urls(id, options = {}) {
        return routeGet(`doc/${encodeURIComponent(id)}`, [['site', options.site]], options)
      },
      async urlsFor(ids, options = {}) {
        const token = tokenOf(options)
        const body = await request(`${base}/routes/${ds}/urls${qs([['perspective', options.perspective]])}`, {
          method: 'POST', headers: headers(token, { 'Content-Type': 'application/json' }),
          body: JSON.stringify({ ids, lang: options.lang, site: options.site }), signal: options.signal, cache: 'no-store',
        }, options)
        return body?.urls ?? {}
      },
      /** Every renderable route (all pages fetched). */
      async list(options = {}) {
        const items = []
        let offset = 0
        for (let i = 0; i < 1000; i++) {
          const page = await routeGet('list', [['lang', options.lang], ['type', options.type], ['site', options.site], ['offset', offset], ['limit', 5000]], options)
          items.push(...(page?.items ?? []))
          if (page?.next == null) break
          offset = page.next
        }
        return items
      },
      /** One file of the sitemap as JSON: `page` (1, 2, …), else the first. `host`: only the URLs on that host. */
      sitemap(options = {}) {
        return routeGet('sitemap', [['site', options.site], ['host', options.host], ['origin', options.origin], ['page', options.page]], options)
      },
      /** 0.98: the files of the sitemap (`{ pages, files: [{ page, url, urls, lastModified }], url, … }`); public, no token. */
      sitemapPages(options = {}) {
        return routeGet('sitemap/pages', [['site', options.site], ['host', options.host], ['origin', options.origin], ['base', options.base]], options)
      },
      /** 0.98: the sitemap XML: a `<urlset>`, or the `<sitemapindex>` of its files (on `base`, e.g. `/sitemap` → `/sitemap/1.xml`). */
      sitemapXml(options = {}) {
        return routeGet('sitemap.xml', [['site', options.site], ['host', options.host], ['origin', options.origin], ['base', options.base], ['page', options.page]], options)
      },
      config(options = {}) {
        return routeGet('config', [['site', options.site]], options)
      },
      /** TES-248: the managed redirects of a site (default: the first), read from its routing snapshot (`config()`). */
      async redirects(options = {}) {
        const body = await routeGet('config', [['site', options.site]], options)
        const site = options.site ?? body?.defaultSite
        return (body?.sites ?? []).find((s) => s.site === site)?.redirects ?? []
      },
    },

    // 0.99 (TES-557): RSS, Atom and JSON feeds (the `feeds` module). Public for public datasets, like the routes.
    feeds: {
      /** The feeds of a site (`{ feeds: [{ key, scope, lang, title, urls: { rss: { url, website, separe, type }, … } }], … }`); `path`: the feeds to advertise on that page. */
      list(options = {}) {
        return publicGet(`/feeds/${ds}`, [['site', options.site], ['lang', options.lang], ['scope', options.scope], ['path', options.path], ['host', options.host], ['origin', options.origin], ['offset', options.offset], ['limit', options.limit]], options)
      },
      /**
       * One feed as the server sends it: `{ status, body, contentType, etag, lastModified }`. `path` is the feed's website
       * path (`/blog/feed.xml`, the format from its extension), else `format` (rss, atom, json) with `type`, `term` or
       * `author` (else the site-wide feed) and `lang`. `ifNoneMatch` / `ifModifiedSince` may answer `status: 304`.
       */
      async fetch(options = {}) {
        const ext = options.format === 'atom' ? 'atom' : options.format === 'json' ? 'json' : 'xml'
        // 0.100 (TES-656): a custom feed by name (xml, json or csv; json by default).
        const customExt = ['xml', 'json', 'csv'].includes(options.format) ? options.format : 'json'
        const sub = options.path ? 'feed' : options.custom ? `custom/${encodeURIComponent(options.custom)}.${customExt}` : `feed.${ext}`
        const entries = [['path', options.path], ['host', options.host], ['site', options.site], ['lang', options.lang], ...(options.custom ? [] : [['type', options.type], ['term', options.term], ['author', options.author]]), ['origin', options.origin]]
        const token = tokenOf(options)
        const extra = { Accept: '*/*', ...(options.ifNoneMatch ? { 'If-None-Match': options.ifNoneMatch } : {}), ...(options.ifModifiedSince ? { 'If-Modified-Since': options.ifModifiedSince } : {}) }
        const init = withClientHeader({ method: 'GET', headers: headers(token, extra), signal: options.signal }, cfg.clientName)
        cacheInit(init, options, cfg.useCdn && !token)
        const res = await doFetch(withTag(`${base}/feeds/${ds}/${sub}${qs(entries)}`, requestTag(cfg.requestTagPrefix, options.tag)), init)
        const body = res.status === 304 ? '' : await res.text()
        if (!res.ok && res.status !== 304) {
          let parsed = body
          try { parsed = JSON.parse(body) } catch { /* text */ }
          throw new SepareClientError(res.status, parsed, res.statusText || undefined)
        }
        const h = (n) => res.headers?.get?.(n) ?? null
        return { status: res.status, body, contentType: h('content-type'), etag: h('etag'), lastModified: h('last-modified') }
      },
      /** One feed's body (XML, the JSON Feed or a custom feed's JSON as text, CSV). */
      async get(options = {}) {
        return (await this.fetch(options)).body
      },
      /** 0.100 (TES-656): the items of a custom feed as JSON (the array of objects its fields describe). */
      async custom(name, options = {}) {
        return JSON.parse((await this.fetch({ ...options, custom: name, format: 'json' })).body)
      },
    },

    /**
     * TES-483: public profiles of the project's members (the `profiles` module). A website sees the fields a person
     * made public, never an email. `get` and `content` take a user id or a profile slug and return null when there is
     * no public profile. Cacheable like queries (no token). Options: { token, next, cache, signal, tag }.
     */
    profiles: {
      async list(options = {}) {
        const body = await profileGet('', [['page', options.page], ['pageSize', options.pageSize]], options)
        return body?.profiles ?? []
      },
      async get(idOrSlug, options = {}) {
        const body = await profileGet(`/${encodeURIComponent(idOrSlug)}`, [], options, true)
        return body?.profile ?? null
      },
      /** The author archive: { profile, linked, documents, total, page, pageSize, pages }. `type` limits `documents` to some document types. */
      content(idOrSlug, options = {}) {
        const type = Array.isArray(options.type) ? options.type.join(',') : options.type
        return profileGet(`/${encodeURIComponent(idOrSlug)}/content`, [['type', type], ['page', options.page], ['pageSize', options.pageSize]], options, true)
      },
    },

    /**
     * TES-247: the UI dictionary. With a locale: `{ locale, tag, dir, messages, fallbacks, missing }` resolved with the
     * project's fallback chain; without: every entry in every language. Cacheable like queries (no token).
     */
    dictionary(locale, options = {}) {
      return publicGet('/i18n/dictionary', [['locale', locale || undefined], ['prefix', options.prefix]], options)
    },

    /**
     * WS-I 0.15: register dictionary keys the site uses but the dictionary lacks (POST …/i18n/dictionary/missing).
     * Creates new keys only (marked "new" in the Studio), never changes existing ones. Needs a `dictionary:register`
     * token (`options.token`, else the client's). Usually called by `createMissingKeyReporter`, not directly.
     */
    registerDictionaryKeys(keys, options = {}) {
      const token = tokenOf(options)
      const body = { keys: (keys || []).map((k) => (typeof k === 'string' ? { key: k } : k)), source: options.source || 'auto', ...(options.lang ? { lang: options.lang } : {}), ...(options.dryRun ? { dryRun: true } : {}) }
      return request(`${base}/i18n/dictionary/missing`, { method: 'POST', headers: headers(token, { 'Content-Type': 'application/json' }), body: JSON.stringify(body), cache: 'no-store', signal: options.signal }, options)
    },

    /**
     * 0.15 (WS-G): forms defined in code. `submit(name, values)` posts to the form's endpoint (POST /forms/:dataset/:name);
     * with `separe typegen` output in the project, `values` is typed per form (`SepareForms`). `values` is a plain
     * object or a FormData (pass a Next.js server action's FormData as is); files go in `options.files` or inside the
     * FormData. A 422 throws SepareClientError whose `details` have the shape of `validateForm()` errors:
     * [{ path, code, message, field }]. Sends the client token only if one is configured: use a write-only
     * (`content:create`) token on the server.
     */
    forms: {
      async submit(name, data = {}, options = {}) {
        const url = `${base}/forms/${ds}/${encodeURIComponent(name)}`
        // TES-700: `screen` sends the visitor's screen size as `_screen` (kept while the server records client details of forms).
        const meta = { _page: options.page, _formTitle: options.formTitle, _captcha: options.captchaToken, _screen: screenSize(options.screen) }
        const token = tokenOf(options)
        const extra = {}
        if (options.idempotencyKey) extra['Idempotency-Key'] = options.idempotencyKey
        if (options.clientIp) extra['X-Separe-Client-IP'] = options.clientIp
        if (options.clientUserAgent) extra['X-Separe-Client-User-Agent'] = String(options.clientUserAgent).slice(0, 512) // TES-700
        const files = options.files ? Object.entries(options.files) : []
        const isFormData = typeof FormData !== 'undefined' && data instanceof FormData
        let body
        if (isFormData || files.length) {
          const fd = new FormData()
          const append = (k, v) => {
            if (v === undefined || v === null) return
            if (Array.isArray(v)) { for (const x of v) append(k, x); return }
            if (typeof Blob !== 'undefined' && v instanceof Blob) fd.append(k, v, typeof v.name === 'string' ? v.name : 'upload')
            else fd.append(k, typeof v === 'object' ? JSON.stringify(v) : String(v))
          }
          if (isFormData) {
            // Next adds $ACTION_* keys to server-action FormData; they are not form fields.
            for (const [k, v] of data.entries()) if (!k.startsWith('$ACTION')) append(k, v)
          } else for (const [k, v] of Object.entries(data)) append(k, v)
          for (const [k, v] of Object.entries(meta)) if (v !== undefined && !fd.has(k)) append(k, v)
          for (const [k, v] of files) append(k, v)
          body = fd
        } else {
          const json = { ...data }
          for (const [k, v] of Object.entries(meta)) if (v !== undefined && json[k] === undefined) json[k] = v
          body = JSON.stringify(json)
          extra['Content-Type'] = 'application/json'
        }
        return request(url, { method: 'POST', headers: headers(token, extra), body, signal: options.signal, cache: 'no-store' }, options)
      },
    },

    // TES-010: content releases, like @sanity/client's `client.releases`. Reads use the release routes; writes are
    // Sanity release actions (POST /data/actions). Token with content:read / content:write / content:publish.
    releases: {
      getAll(options = {}) {
        const state = Array.isArray(options.state) ? options.state.join(',') : options.state
        return send('GET', `/releases/${ds}${qs([['state', state]])}`, undefined, options).then((b) => b?.releases ?? [])
      },
      /** The release with its documents, or `undefined` when there is none with this id. */
      async get({ releaseId }, options = {}) {
        try {
          return await send('GET', `/releases/${ds}/${encodeURIComponent(releaseId)}`, undefined, options)
        } catch (err) {
          if (err instanceof SepareClientError && err.status === 404) return undefined
          throw err
        }
      },
      /** The documents in the release (one entry per version: id, type, action, status, …). */
      getDocuments({ releaseId }, options = {}) {
        return send('GET', `/releases/${ds}/${encodeURIComponent(releaseId)}`, undefined, options).then((b) => b?.documents ?? [])
      },
      /** Resolves to the action result plus `releaseId` (generated when not given) and `metadata`. */
      async create({ releaseId, metadata } = {}, options) {
        const id = releaseId ?? randomReleaseId()
        const meta = { releaseType: 'undecided', ...metadata }
        const result = await runActions({ actionType: 'sanity.action.release.create', releaseId: id, metadata: meta }, options)
        return { ...result, releaseId: id, metadata: meta }
      },
      /** `patch` is a patch of the release document: `{ set: { metadata: { title } } }`. */
      edit({ releaseId, patch }, options) { return runActions({ actionType: 'sanity.action.release.edit', releaseId, patch }, options) },
      /** Publishes every version atomically; `{ dryRun: true }` only validates. */
      publish: releaseAction('sanity.action.release.publish'),
      archive: releaseAction('sanity.action.release.archive'),
      unarchive: releaseAction('sanity.action.release.unarchive'),
      unschedule: releaseAction('sanity.action.release.unschedule'),
      delete: releaseAction('sanity.action.release.delete'),
      schedule({ releaseId, publishAt }, options) {
        return runActions({ actionType: 'sanity.action.release.schedule', releaseId, publishAt: publishAt instanceof Date ? publishAt.toISOString() : publishAt }, options)
      },
      /** Separe: a new release that restores the revisions from before this release was published. */
      revert: releaseAction('separe.action.release.revert'),
    },

    // Document schedules: publish or unpublish one document at a time, without a release (/schedules/:dataset).
    schedules: {
      list(options = {}) {
        const state = Array.isArray(options.state) ? options.state.join(',') : options.state
        return send('GET', `/schedules/${ds}${qs([['documentId', options.documentId], ['state', state]])}`, undefined, options).then((b) => b?.schedules ?? [])
      },
      create({ documentId, at, action = 'publish', timezone }, options = {}) {
        return send('POST', `/schedules/${ds}`, { documentId, at: at instanceof Date ? at.toISOString() : at, action, timezone }, options)
      },
      cancel({ scheduleId }, options = {}) { return send('DELETE', `/schedules/${ds}/${encodeURIComponent(scheduleId)}`, undefined, options) },
    },
    // TES-008: live content API.
    live: { events: liveEvents },

    withConfig(partial) {
      return createClient({ ...cfg, ...partial })
    },

    config() {
      return { ...cfg }
    },
  }
  return client
}
