// The daily sync: Search Console → the plugin store (ctx.store, per project). Each run fetches 13 weeks fresh and
// replaces what was stored, so nothing older than the window is kept and a failed run leaves the last good data.
//
// Store layout (keys of the plugin's per-project store):
//   status                      { syncedAt, attemptAt, error, email, window, sites: [{ site, url, properties, pages, error }] }
//   site:<site>                 { site, url, properties, syncedAt, window, gen, chunks, pages, daily, queries }
//   pages:<site>:<gen>:<n>      [{ u: url, w: 13 week cells, q: top queries [[query, clicks, impressions, positionSum]] }]
// Pages are written under a new generation before the site record points at it, so readers never see half a sync.
import { generateKeyPairSync } from 'node:crypto'
import { createClient, parseKey } from './google.js'
import { mockAllowed, mockFetch, MOCK_KEY } from './mock.js'
import { describe, fail, notConnected } from './errors.js'
import { WEEKS } from './insights.js'
import { covers, matchProperties, normalizeUrl, originOf, validProperty } from './urls.js'

export const MAX_PAGES = 5000
const MAX_PAGE_QUERY_ROWS = 50_000
const QUERIES_PER_PAGE = 10
const SITE_QUERIES = 100
const CHUNK_BYTES = 180_000
/** Search Console needs about two days to finish a day; the window ends three days ago. */
const LAG_DAYS = 3
const DAY = 86_400_000
export const STALE_MS = 24 * 3600_000
const RETRY_AFTER_ERROR_MS = 6 * 3600_000
const MIN_GAP_MS = 60_000

const iso = (ms) => new Date(ms).toISOString().slice(0, 10)
export const siteKey = (id) => (id ? String(id) : '_')

/** The date windows of a sync that runs at `nowMs`: 13 weeks, oldest first, ending LAG_DAYS ago. */
export function windows(nowMs) {
  const today = Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate())
  const end = today - LAG_DAYS * DAY
  const weeks = Array.from({ length: WEEKS }, (_, k) => {
    const start = end - (WEEKS - k) * 7 * DAY + DAY
    return { startDate: iso(start), endDate: iso(start + 6 * DAY) }
  })
  return { start: weeks[0].startDate, end: iso(end), currentStart: weeks[WEEKS - 4].startDate, previousStart: weeks[WEEKS - 8].startDate, previousEnd: weeks[WEEKS - 5].endDate, weeks }
}

/** The service account key in effect, or null; `mock` in tests and demos (SEPARE_SEO_INSIGHTS_MOCK=1). */
export function keyOf(options) {
  const raw = typeof options?.serviceAccountKey === 'string' ? options.serviceAccountKey.trim() : ''
  if (!raw) return null
  if (raw === MOCK_KEY) {
    if (!mockAllowed()) throw fail(422, 'seo_insights_invalid_key', 'The mock key only works in tests and demos', { hint: 'Paste a real service account key, or set SEPARE_SEO_INSIGHTS_MOCK=1 for a demo' })
    return { mock: true, clientEmail: 'separe-demo@example.iam.gserviceaccount.com' }
  }
  return parseKey(raw)
}

/** A client for the project's key, through ctx.fetch (or the mock transport). */
export function clientFor(ctx, key = keyOf(ctx.options)) {
  if (!key) throw notConnected()
  if (key.mock) return createClient({ key: mockKey(), fetch: mockFetch(ctx), retryDelayMs: 0 })
  return createClient({ key, fetch: (url, init) => ctx.fetch(url, init) })
}

let demoKey = null
function mockKey() {
  // The mock transport ignores the signature, but the client still signs: use a throwaway key made once.
  if (!demoKey) demoKey = { ...generateDemoKey(), clientEmail: 'separe-demo@example.iam.gserviceaccount.com', keyId: null }
  return demoKey
}
function generateDemoKey() {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
  return { privateKey }
}

/** The project's sites with every origin they publish on (the site URL and language domains). */
export function siteOrigins(ctx) {
  const sites = ctx.routes?.sites() ?? []
  return sites.map((s) => {
    const origins = new Set([originOf(s.url)].filter(Boolean))
    let offset = 0
    for (let i = 0; i < 50; i++) {
      const page = ctx.routes.list({ site: s.id, limit: 10_000, offset })
      for (const r of page.items) { const o = originOf(r.url); if (o) origins.add(o) }
      if (page.next === null) break
      offset = page.next
    }
    return { id: s.id, url: s.url, origins: [...origins] }
  })
}

/**
 * TES-1025: may this project read a property? One key serves the whole server, so with more than one organization an
 * instance admin says which properties belong to which (`propertyOwners`: a line with the organization and the property).
 */
export function mayRead(ctx) {
  const org = ctx.organization
  if (!org || org.only) return () => true
  const own = new Set()
  for (const line of String(ctx.options.propertyOwners ?? '').split(/\r?\n/)) {
    const [who, property] = line.trim().split(/\s+/)
    if (property && (who === org.id || who === org.slug)) own.add(property)
  }
  return (property) => own.has(property)
}

/** The properties to read per site: the `property` setting of the site, else the best matches the key can read. */
export async function resolveProperties(ctx, client, sites) {
  let accessible = null
  const may = mayRead(ctx)
  // The same answer whether the key reads the property or not: it belongs to another organization, or to nobody here.
  const shared = ctx.organization && !ctx.organization.only ? '. This server has several organizations, so an instance admin also assigns the property to yours (Server admin › Modules & plugins › SEO insights › Configure)' : ''
  const out = []
  for (const s of sites) {
    const set = validProperty(ctx.siteOptions ? ctx.siteOptions(s.id)?.property : ctx.options.property)
    if (set && !may(set)) { out.push({ ...s, properties: [], source: 'setting', error: { code: 'seo_insights_no_property', message: `The property ${set} is not available to this project`, hint: `Check its name${shared}` } }); continue }
    if (set) { out.push({ ...s, properties: [set], source: 'setting' }); continue }
    if (!s.origins.length) { out.push({ ...s, properties: [], error: { code: 'seo_insights_no_site_url', message: `Site "${s.id || 'default'}" has no website URL`, hint: 'Set the website URL in Settings › Websites, or set the Search Console property in the plugin settings' } }); continue }
    accessible ??= (await client.listSites()).filter((p) => may(p.siteUrl))
    const properties = matchProperties(s.origins, accessible)
    out.push({ ...s, properties, source: 'auto', ...(properties.length ? {} : { error: { code: 'seo_insights_no_property', message: `No Search Console property that ${client.email} can read covers ${s.origins.join(', ')}`, hint: `In Search Console open the property › Settings › Users and permissions › Add user, and add ${client.email} (Restricted is enough). Or set the property in the plugin settings${shared}` } }) })
  }
  return { sites: out, accessible }
}

const pool = async (items, n, fn) => {
  const out = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i) } }))
  return out
}

/** Fetch one site: page rows per week, the daily totals and the queries. Pure data, nothing stored. */
export async function fetchSite(client, properties, win, { exclude = [] } = {}) {
  // A domain property also covers the other sites of the project (blog.example.com under example.com): leave their pages to them.
  // The daily totals and the site's queries name no page, so Google leaves those pages out itself (a page filter).
  const skip = new Set(exclude)
  const without = (property) => {
    const others = exclude.filter((o) => covers(property, `${o}/`))
    return others.length ? { dimensionFilterGroups: [{ groupType: 'and', filters: others.map((o) => ({ dimension: 'page', operator: 'excludingRegex', expression: `^${o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/` })) }] } : {}
  }
  const pages = new Map()
  const cell = (url) => {
    let p = pages.get(url)
    if (!p) { p = { u: url, w: Array.from({ length: WEEKS }, () => [0, 0, 0]), q: [] }; pages.set(url, p) }
    return p
  }
  const daily = new Map()
  const siteQueries = new Map()
  for (const property of properties) {
    const own = without(property)
    await pool(win.weeks, 3, async (wk, k) => {
      const rows = await client.query(property, { startDate: wk.startDate, endDate: wk.endDate, dimensions: ['page'], ...own }, { maxRows: 100_000 })
      for (const r of rows) {
        const url = normalizeUrl(r.keys?.[0])
        if (!url || skip.has(originOf(url))) continue
        const c = cell(url).w[k]
        c[0] += r.clicks ?? 0; c[1] += r.impressions ?? 0; c[2] += (r.position ?? 0) * (r.impressions ?? 0)
      }
    })
    for (const r of await client.query(property, { startDate: win.start, endDate: win.end, dimensions: ['date'], ...own }, { maxRows: 1000 })) {
      const d = daily.get(r.keys[0]) ?? [0, 0, 0]
      d[0] += r.clicks ?? 0; d[1] += r.impressions ?? 0; d[2] += (r.position ?? 0) * (r.impressions ?? 0)
      daily.set(r.keys[0], d)
    }
    const [cur, prev] = await Promise.all([
      client.query(property, { startDate: win.currentStart, endDate: win.end, dimensions: ['query'], rowLimit: SITE_QUERIES, ...own }, { maxRows: SITE_QUERIES }),
      client.query(property, { startDate: win.previousStart, endDate: win.previousEnd, dimensions: ['query'], rowLimit: 1000, ...own }, { maxRows: 1000 }),
    ])
    const before = new Map(prev.map((r) => [r.keys[0], r]))
    for (const r of cur) {
      const q = r.keys[0]
      const p = before.get(q)
      const s = siteQueries.get(q) ?? { q, c: 0, i: 0, ps: 0, pc: 0, pi: 0, pps: 0 }
      s.c += r.clicks ?? 0; s.i += r.impressions ?? 0; s.ps += (r.position ?? 0) * (r.impressions ?? 0)
      if (p) { s.pc += p.clicks ?? 0; s.pi += p.impressions ?? 0; s.pps += (p.position ?? 0) * (p.impressions ?? 0) }
      siteQueries.set(q, s)
    }
    const pq = await client.query(property, { startDate: win.currentStart, endDate: win.end, dimensions: ['page', 'query'], ...own }, { maxRows: MAX_PAGE_QUERY_ROWS })
    for (const r of pq) {
      const url = normalizeUrl(r.keys?.[0])
      if (url && pages.has(url)) pages.get(url).q.push([r.keys[1], r.clicks ?? 0, r.impressions ?? 0, (r.position ?? 0) * (r.impressions ?? 0)])
    }
  }
  const list = [...pages.values()]
    .map((p) => ({ ...p, total: p.w.reduce((a, c) => a + c[1], 0) }))
    .filter((p) => p.total > 0)
    .sort((a, b) => b.total - a.total)
  const kept = list.slice(0, MAX_PAGES).map(({ total: _t, ...p }) => ({ ...p, q: p.q.sort((a, b) => b[1] - a[1] || b[2] - a[2]).slice(0, QUERIES_PER_PAGE) }))
  return {
    pages: kept,
    pageCount: list.length,
    daily: [...daily.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, v]) => [d, v[0], v[1], v[2]]),
    queries: [...siteQueries.values()].sort((a, b) => b.c - a.c || b.i - a.i).slice(0, SITE_QUERIES),
  }
}

/** Split pages into store values below the 256 KB limit. */
export function chunk(pages) {
  const out = []
  let cur = [], size = 2
  for (const p of pages) {
    const n = JSON.stringify(p).length + 1
    if (cur.length && size + n > CHUNK_BYTES) { out.push(cur); cur = []; size = 2 }
    cur.push(p); size += n
  }
  if (cur.length) out.push(cur)
  return out
}

const yieldNow = () => new Promise((r) => setImmediate(r))

/** Write one site's data under a new generation, point the site record at it, then drop the old generation. */
async function store(ctx, s, data, win, syncedAt) {
  const sid = siteKey(s.id)
  const gen = Date.now().toString(36)
  const chunks = chunk(data.pages)
  for (let n = 0; n < chunks.length; n++) { ctx.store.set(`pages:${sid}:${gen}:${n}`, chunks[n]); if (n % 10 === 9) await yieldNow() }
  ctx.store.set(`site:${sid}`, { site: s.id, url: s.url, properties: s.properties, syncedAt, window: { start: win.start, end: win.end, currentStart: win.currentStart, previousStart: win.previousStart, previousEnd: win.previousEnd }, gen, chunks: chunks.length, pages: data.pages.length, pageCount: data.pageCount, daily: data.daily, queries: data.queries })
  for (const e of ctx.store.list(`pages:${sid}:`)) if (!e.key.startsWith(`pages:${sid}:${gen}:`)) ctx.store.delete(e.key)
}

/** Remove every stored page and site record (disconnect, or a site that has no property any more). */
export function dropData(ctx, sid) {
  if (sid) ctx.store.delete(`site:${sid}`) // by its key: the prefix `site:shop` is also that of the site "shop-de"
  for (const prefix of sid ? [`pages:${sid}:`] : ['pages:', 'site:']) for (const e of ctx.store.list(prefix)) ctx.store.delete(e.key)
}

/** Remove the stored data of sites the project no longer has (deleted, or their id changed). */
function dropDeletedSites(ctx, sites) {
  if (!ctx.routes) return
  const own = new Set(sites.map((s) => siteKey(s.id)))
  for (const e of ctx.store.list('site:')) { const sid = e.key.slice('site:'.length); if (!own.has(sid)) dropData(ctx, sid) }
}

const running = new Map()

/** The sync now running for a project, if any. */
export const runningSync = (projectId) => running.get(projectId) ?? null

/**
 * Run a sync for the project (one at a time per project: a second call joins the first). Resolves with the status
 * record. Errors are recorded in the status and rethrown.
 */
export function sync(ctx, { reason = 'manual', now = Date.now } = {}) {
  const pid = ctx.project.id
  if (running.has(pid)) return running.get(pid)
  const p = Promise.resolve().then(async () => { // async from the start, so running.set() below happens first
    const attemptAt = new Date(now()).toISOString()
    const prev = ctx.store.get('status') ?? {}
    try {
      const key = keyOf(ctx.options)
      if (!key) throw notConnected()
      const client = clientFor(ctx, key)
      const win = windows(now())
      const own = siteOrigins(ctx)
      dropDeletedSites(ctx, own)
      const { sites } = await resolveProperties(ctx, client, own)
      const results = []
      for (const s of sites) {
        if (!s.properties.length) { dropData(ctx, siteKey(s.id)); results.push({ site: s.id, url: s.url, properties: [], source: s.source, pages: 0, error: s.error ?? null }); continue }
        try {
          const data = await fetchSite(client, s.properties, win, { exclude: sites.filter((o) => o.id !== s.id).flatMap((o) => o.origins).filter((o) => !s.origins.includes(o)) })
          await store(ctx, s, data, win, attemptAt)
          results.push({ site: s.id, url: s.url, properties: s.properties, source: s.source, pages: data.pages.length, error: null })
        } catch (e) {
          results.push({ site: s.id, url: s.url, properties: s.properties, source: s.source, pages: 0, error: describe(e) })
        }
      }
      const failed = results.filter((r) => r.error)
      const error = results.length && failed.length === results.length ? failed[0].error : null
      const status = { syncedAt: error ? prev.syncedAt ?? null : attemptAt, attemptAt, reason, email: client.email, error, window: { start: win.start, end: win.end, currentStart: win.currentStart, previousStart: win.previousStart }, sites: results }
      ctx.store.set('status', status)
      return status
    } catch (e) {
      const status = { ...prev, attemptAt, reason, error: describe(e) }
      ctx.store.set('status', status)
      throw e
    } finally {
      running.delete(pid)
    }
  })
  running.set(pid, p)
  return p
}

/** Is the stored data old enough for a background refresh? (A day; six hours after a failed attempt.) */
export function stale(status, nowMs = Date.now()) {
  if (!status?.attemptAt) return true
  const attempt = Date.parse(status.attemptAt)
  if (nowMs - attempt < MIN_GAP_MS) return false
  if (status.error) return nowMs - attempt > RETRY_AFTER_ERROR_MS
  return !status.syncedAt || nowMs - Date.parse(status.syncedAt) > STALE_MS
}

/** When the stored data turns stale: the time from which `stale()` answers true (0: it is stale already). */
export function staleAt(status) {
  if (!status?.attemptAt) return 0
  const attempt = Date.parse(status.attemptAt)
  if (status.error) return attempt + RETRY_AFTER_ERROR_MS
  return status.syncedAt ? Date.parse(status.syncedAt) + STALE_MS : attempt + MIN_GAP_MS
}

/** The daily refresh job (ctx.jobs) and how it retries: three more tries after a failed run, then the next day's run. */
export const SYNC_JOB = 'sync'
export const SYNC_JOB_DEF = { retries: 3, backoffMs: [5 * 60_000, 30 * 60_000, 2 * 3600_000], timeoutMs: 15 * 60_000, permission: 'content:read' }

/**
 * TES-531: keep one daily refresh per project, a durable background job (`ctx.jobs.every`, a day apart). The first run
 * is due now when the data is stale, else when it turns stale. A pending series stays as it is, so calling this on
 * every read is cheap. Never throws; null when there is no key, no job API, or the caller cannot schedule jobs.
 */
export function scheduleDailySync(ctx, nowMs = Date.now()) {
  try {
    if (!ctx.jobs || !ctx.routes || !keyOf(ctx.options)) return null
    const job = ctx.jobs.get(SYNC_JOB)
    if (job?.status === 'pending') return job
    return ctx.jobs.every(SYNC_JOB, STALE_MS, { firstDelayMs: Math.max(0, staleAt(ctx.store.get('status')) - nowMs) })
  } catch { return null }
}

/** One run of the daily job: a sync. A run where every site failed throws, so the job retries with its backoff. */
export async function runSyncJob({ ctx }) {
  try {
    // Disconnected (the key was removed): the series ends; the next read after connecting starts one.
    if (!keyOf(ctx.options)) throw notConnected()
    const s = await sync(ctx, { reason: 'scheduled' })
    if (s?.error) throw fail(502, s.error.code ?? 'seo_insights_sync_failed', s.error.message ?? 'The refresh failed', { hint: s.error.hint })
    return s
  } catch (e) {
    // A missing or unusable key fails the same way on every try: no retries (keyOf, parseKey and sync throw it).
    if (PERMANENT.has(e?.code)) e.retry = false
    throw e
  }
}
const PERMANENT = new Set(['seo_insights_not_connected', 'seo_insights_invalid_key'])

export const MIN_SYNC_GAP_MS = MIN_GAP_MS
