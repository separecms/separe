// SEO insights: what happens to pages after publishing. Search performance from Google Search Console per document
// and per site (28 days against the 28 before, a 13-week trend, top queries), opportunities with the next step, and
// content insights that need no Google account (prominent words, internal link suggestions both ways, orphaned pages).
// The built-in `seo` plugin owns the page itself (fields, analysis, previews); this plugin never repeats it.
//
// First-party and optional: an instance admin installs it in Server admin › Modules & plugins (or lists it in separe.config.*), a
// instance admin pastes a Google service account key in Server admin › Modules & plugins › SEO insights › Configure (an instance-only option) and each
// project turns it on and names its Search Console property (or lets the plugin match it). Guide: docs/guides/seo-insights.md.
import { readFileSync } from 'node:fs'
import { fail } from './lib/errors.js'
import { clientFor, dropData, keyOf, resolveProperties, runningSync, siteOrigins, sync, scheduleDailySync, runSyncJob, SYNC_JOB, SYNC_JOB_DEF, MIN_SYNC_GAP_MS } from './lib/sync.js'
import { documentLinks, documentPerformance, languagesOf, opportunityList, orphanList, pageList, seoTitleIn, siteOverview, status, textIn } from './lib/data.js'
import { OPPORTUNITY_KINDS } from './lib/insights.js'
import { validProperty } from './lib/urls.js'

export const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'))

const readBody = async (c) => {
  try { const b = await c.req.json(); if (b && typeof b === 'object' && !Array.isArray(b)) return b } catch { /* empty or not JSON */ }
  return {}
}

/** Test the key and the properties: what the service account can read and what each site uses. */
async function testConnection(ctx) {
  const key = keyOf(ctx.options)
  const client = clientFor(ctx, key)
  await client.token()
  const { sites, accessible } = await resolveProperties(ctx, client, siteOrigins(ctx))
  const list = accessible ?? await client.listSites()
  for (const s of sites) {
    for (const p of s.properties) {
      if (s.source === 'setting' && !list.some((x) => x.siteUrl === p)) s.error ??= { code: 'seo_insights_no_access', message: `The service account cannot read the property ${p}`, hint: `Add ${client.email} as a user of ${p} in Search Console › Settings › Users and permissions, or check the spelling (a domain property is sc-domain:example.com)` }
    }
  }
  ctx.audit('test', { ok: sites.every((s) => !s.error) })
  return {
    ok: sites.length > 0 && sites.every((s) => !s.error),
    email: client.email,
    properties: list.map((p) => ({ property: p.siteUrl, permission: p.permissionLevel })),
    sites: sites.map((s) => ({ site: s.id, url: s.url, properties: s.properties, source: s.source, error: s.error ?? null })),
  }
}

/** Refresh now: waits up to `waitMs` for the result, else answers that it is running. */
async function refresh(ctx, { waitMs = 25_000, reason = 'manual' } = {}) {
  if (!keyOf(ctx.options)) throw fail(409, 'seo_insights_not_connected', 'Google Search Console is not connected for this project', { hint: 'An instance admin pastes a service account key in Server admin › Plugin settings › SEO insights (PUT /v1/instance/plugins/seo-insights/settings/connection, MCP update_plugin_settings { scope: "instance" }; docs/guides/seo-insights.md#connect-google-search-console)' })
  const last = ctx.store.get('status')
  if (!runningSync(ctx.project.id) && last?.attemptAt && !last.error && Date.now() - Date.parse(last.attemptAt) < MIN_SYNC_GAP_MS) {
    throw fail(429, 'rate_limited', 'The search data was refreshed less than a minute ago', { hint: 'Wait a minute and refresh again', details: { attemptAt: last.attemptAt } })
  }
  const p = sync(ctx, { reason })
  ctx.audit('sync', { reason })
  const done = await Promise.race([p.then((s) => ({ s }), (e) => ({ e })), new Promise((r) => setTimeout(() => r(null), waitMs))])
  if (!done) return { running: true, ...status(ctx) }
  if (done.e) throw done.e
  return { running: false, ...status(ctx) }
}

/** Three SEO titles for a page's top query with the server's LLM (it only suggests; nothing is written). */
async function titleSuggestions(ctx, id, body) {
  if (!ctx.llm?.available) throw fail(409, 'llm_not_configured', 'AI is not available to you in this project', { hint: 'An instance admin sets up AI in Server admin › AI, and the project allows it for your role' })
  const perf = documentPerformance(ctx, id)
  const page = perf.pages.find((p) => p.data && (!body.url || p.url === body.url)) ?? null
  const doc = ctx.content.getDocument(`drafts.${perf.id}`) ?? ctx.content.getDocument(perf.id)
  const lang = page?.lang ?? doc._lang ?? ctx.project.defaultLocale
  // TES-426: the page language's texts only (the SEO plugin's rule), never another language's.
  const description = textIn(doc.seo?.metaDescription, doc._lang ?? lang, { ...languagesOf(ctx), oneLanguage: typeof doc._lang === 'string' }) ?? ''
  const queries = (page?.queries ?? []).slice(0, 5).map((q) => `${q.query} (${q.impressions} impressions, position ${q.position})`)
  const r = await ctx.llm.complete({
    system: 'You write SEO titles for search results. Each title is at most 60 characters, accurate to the page, starts with what the searcher looks for, and does not use clickbait or all caps. Write in the language of the page.',
    input: `Language: ${lang}\nCurrent SEO title: ${seoTitleIn(ctx, doc, lang)}\nMeta description: ${description}\nTop search queries for this page:\n${queries.join('\n') || '(none yet)'}\n\nWrite three better titles.`,
    jsonSchema: { type: 'object', properties: { titles: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 } }, required: ['titles'], additionalProperties: false },
    maxTokens: 400,
  })
  const titles = (r.output?.titles ?? []).map((t) => String(t).trim()).filter(Boolean).slice(0, 3)
  return { id: perf.id, lang, queries: (page?.queries ?? []).slice(0, 5).map((q) => q.query), titles: titles.map((t) => ({ title: t, length: [...t].length })), model: r.model ?? null }
}

const str = (v) => (typeof v === 'string' && v ? v : undefined)

export function routes(router, api) {
  const read = (c) => api.context(c)
  const write = (c) => api.context(c, { permission: 'content:write' })
  const admin = (c) => api.context(c, { permission: 'admin' })
  const withRefresh = (ctx) => { scheduleDailySync(ctx); return ctx }

  router.get('/:pid/status', (c) => c.json(status(withRefresh(read(c)))))
  router.get('/:pid/connection', async (c) => c.json(await testConnection(admin(c))))
  router.post('/:pid/sync', async (c) => c.json(await refresh(write(c))))
  router.delete('/:pid/data', (c) => {
    const ctx = admin(c)
    dropData(ctx)
    ctx.store.delete('status')
    ctx.audit('delete-data')
    return c.json({ deleted: true })
  })
  router.get('/:pid/documents/:id', (c) => c.json(documentPerformance(withRefresh(read(c)), c.req.param('id'))))
  router.get('/:pid/documents/:id/links', (c) => c.json(documentLinks(read(c), c.req.param('id'), { limit: c.req.query('limit') })))
  router.post('/:pid/documents/:id/title-suggestions', async (c) => c.json(await titleSuggestions(write(c), c.req.param('id'), await readBody(c))))
  router.get('/:pid/site', (c) => c.json(siteOverview(withRefresh(read(c)), { site: c.req.query('site') })))
  router.get('/:pid/pages', (c) => c.json(pageList(read(c), {
    site: c.req.query('site'), sort: c.req.query('sort') || 'clicks', order: c.req.query('order') || 'desc', q: c.req.query('q'),
    page: c.req.query('page'), pageSize: c.req.query('pageSize'), unmapped: c.req.query('unmapped') === undefined ? undefined : c.req.query('unmapped') === 'true',
  })))
  router.get('/:pid/opportunities', (c) => c.json(opportunityList(read(c), { site: c.req.query('site'), kind: str(c.req.query('kind')), page: c.req.query('page'), pageSize: c.req.query('pageSize') })))
  router.get('/:pid/orphans', (c) => c.json(orphanList(read(c), { site: c.req.query('site'), page: c.req.query('page'), pageSize: c.req.query('pageSize') })))
}

const id = { type: 'string', description: 'Document id (drafts. prefix optional)' }
const site = { type: 'string', description: 'Site id in a multisite project (default: the first site)' }
const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
/** 0.121 (CON-3): lists answer one page, 20 rows by default. */
const PAGING = { page: { type: 'integer', minimum: 1, description: 'Default 1' }, pageSize: { type: 'integer', minimum: 1, maximum: 100, description: 'Default 20' } }

export const mcpTools = () => [
  {
    name: 'seo_insights_document', egress: false, untrustedOutput: true, title: 'Search performance of a page', permission: 'content:read', annotations: read,
    description: 'Search performance of one document from Google Search Console, per URL (site and language): clicks, impressions, CTR and average position for the last 28 days and the 28 before, the change, a 13-week trend, the top queries, and opportunities (low-ctr, almost-page-one, decaying, query-not-in-title) each with a next step. Use it before improving a page\'s title, description or content.',
    inputSchema: { type: 'object', properties: { id }, required: ['id'], additionalProperties: false },
    run: ({ id: docId }, ctx) => documentPerformance(withStale(ctx), docId),
  },
  {
    name: 'seo_insights_site', egress: false, untrustedOutput: true, title: 'Search performance of the site', permission: 'content:read', annotations: read,
    description: 'Start here. `status`: whether Google Search Console is connected, when the data was last refreshed (daily), the date window, the property each site uses and any problem with its next step (synced: false until the first refresh). Then the search performance of a whole site: totals for 28 days against the 28 before, the daily series, the top 10 queries and pages with their documents, and how many pages have each kind of opportunity. With sort, also one page of the page list (sort: clicks, impressions, ctr, position, change; order asc or desc; page, pageSize).',
    inputSchema: { type: 'object', properties: { site, sort: { type: 'string', enum: ['clicks', 'impressions', 'ctr', 'position', 'change'] }, order: { type: 'string', enum: ['asc', 'desc'] }, ...PAGING }, additionalProperties: false },
    run: ({ site: s, sort, order, page, pageSize = 20 }, ctx) => {
      // 0.121 (DUP-11): the connection status is part of this answer.
      const overview = { status: status(withStale(ctx)), ...siteOverview(ctx, { site: s, limit: 10 }) }
      return sort ? { ...overview, pageList: pageList(ctx, { site: s, sort, order, page, pageSize }) } : overview
    },
  },
  {
    name: 'seo_insights_opportunities', egress: false, untrustedOutput: true, title: 'Search opportunities', permission: 'content:read', annotations: read,
    description: `Pages worth improving, most potential clicks first: low-ctr (few clicks for the position: rewrite the title and description), almost-page-one (position 8 to 20: improve the content and add internal links), decaying (clicks down: refresh the page). Each item has the URL, the document, the numbers, the top query and the next step. One page (page, pageSize; total). Kinds: ${OPPORTUNITY_KINDS.join(', ')}.`,
    inputSchema: { type: 'object', properties: { site, kind: { type: 'string', enum: OPPORTUNITY_KINDS }, ...PAGING }, additionalProperties: false },
    run: ({ site: s, kind, page, pageSize = 20 }, ctx) => opportunityList(ctx, { site: s, kind, page, pageSize }),
  },
  {
    name: 'seo_insights_links', egress: false, title: 'Internal link suggestions', permission: 'content:read', annotations: read,
    description: 'Content insights for a document (works without Google): its most prominent words, related published pages it does not link to yet (linkTo), related pages that do not link to it yet (linkFrom), how many pages link to it (inbound) and the shared words. Use it to add internal links; apply them with the core edit tools as a draft.',
    inputSchema: { type: 'object', properties: { id, limit: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['id'], additionalProperties: false },
    run: ({ id: docId, limit }, ctx) => documentLinks(ctx, docId, { limit }),
  },
  {
    name: 'seo_insights_sync', title: 'Refresh search data', permission: 'content:write',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: 'Fetch the latest data from Google Search Console now (the plugin also refreshes once a day by itself). Waits up to 25 seconds; then answers running: true and the refresh finishes in the background (seo_insights_site says when: status.syncedAt). At most once a minute.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (_a, ctx) => refresh(ctx, { reason: 'agent' }),
  },
  {
    name: 'seo_insights_test_connection', title: 'Test the Search Console connection', permission: 'admin',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: 'Admins: sign in with the service account key and list the Search Console properties it can read and the property each site uses, with a named error and the fix when something is missing. The key is the server\'s: an instance admin sets it with update_plugin_settings { "scope": "instance", "plugin": "seo-insights", "section": "connection", "values": { "serviceAccountKey": "<the JSON key>" } } (PUT /v1/instance/plugins/seo-insights/settings/connection).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: (_a, ctx) => testConnection(ctx),
  },
]

const withStale = (ctx) => { scheduleDailySync(ctx); return ctx }

/** TES-531: the daily refresh, a durable background job per project (ctx.jobs.every; scheduleDailySync starts it). */
export const jobs = { [SYNC_JOB]: { ...SYNC_JOB_DEF, run: runSyncJob } }

/**
 * TES-518: the Search insights widget of the project dashboard: the search data's status, then for one site the
 * clicks and impressions of the last 28 days against the 28 before, the top queries and pages, and how many pages have
 * each kind of opportunity. It reads what is stored (the daily refresh fetches it) and never starts a refresh.
 */
export const dashboardWidgets = [{
  name: 'search',
  scope: 'project',
  title: 'Search insights',
  description: 'Search performance from Google Search Console: clicks and impressions of the last 28 days against the 28 before, the top queries and pages, and pages with opportunities. Says when Search Console is not connected or not refreshed yet.',
  category: 'marketing',
  width: 6,
  settings: {
    type: 'object', additionalProperties: false,
    properties: {
      site: { type: 'string', title: 'Site', description: 'In a multisite project: the site to show (default: the first one)', 'x-options': 'sites' },
      limit: { type: 'integer', minimum: 3, maximum: 10, default: 3, title: 'Rows', description: 'How many queries and pages to list' },
    },
  },
  visible: (access) => access.can('content:read'),
  data(ctx, settings) {
    const st = status(ctx)
    const base = { connected: st.connected, syncedAt: st.syncedAt, stale: st.stale, error: st.error ? { code: st.error.code ?? null, message: st.error.message ?? null } : null }
    if (!st.connected) return { ...base, synced: false }
    const limit = settings.limit ?? 3
    const o = siteOverview(ctx, { site: settings.site || undefined, limit })
    if (!o.synced) return { ...base, synced: false, site: o.site }
    return {
      ...base, synced: true, site: o.site, url: o.url, window: o.window,
      current: o.current, previous: o.previous, change: o.change,
      queries: o.queries.slice(0, limit).map((q) => ({ query: q.query, clicks: q.clicks, impressions: q.impressions, position: q.position })),
      topPages: o.topPages.slice(0, limit).map((p) => ({ url: p.url, clicks: p.current?.clicks ?? 0, impressions: p.current?.impressions ?? 0, document: p.document ?? null })),
      opportunities: o.opportunities,
    }
  },
  // A digest section (Settings › Notifications › Digests): clicks and impressions of the digest's period against the period before,
  // and the top queries. Search Console reports with a delay of two or three days; a period it has no days of yet
  // shows the last 28 days instead. Empty while Search Console is not connected or not refreshed yet.
  digest(ctx, settings, period) {
    const st = status(ctx)
    if (!st.connected) return { empty: true, blocks: [] }
    const limit = settings.limit ?? 3
    const o = siteOverview(ctx, { site: settings.site || undefined, limit })
    if (!o.synced) return { empty: true, blocks: [] }
    const day = (t) => new Date(t).toISOString().slice(0, 10)
    const sum = (from, to) => o.daily.filter((d) => d.date >= from && d.date < to).reduce((n, d) => ({ clicks: n.clicks + d.clicks, impressions: n.impressions + d.impressions, days: n.days + 1 }), { clicks: 0, impressions: 0, days: 0 })
    const from = day(period.from), to = day(Date.parse(period.to) + 864e5)
    const now = sum(from, to)
    const before = sum(day(Date.parse(period.from) - period.ms), from)
    const rate = (a, b) => (b > 0 ? (a - b) / b : null)
    const pct = (v) => (typeof v === 'number' ? v / 100 : null) // the overview's change is in percent; a digest count's is a fraction
    const own = now.days > 0
    const cur = own ? now : o.current
    if (!cur.impressions) return { empty: true, blocks: [] }
    const blocks = [{ kind: 'counts', counts: [
      { label: own ? 'Clicks' : 'Clicks (28 days)', value: cur.clicks, change: own ? rate(now.clicks, before.clicks) : pct(o.change.clicks) },
      { label: own ? 'Impressions' : 'Impressions (28 days)', value: cur.impressions, change: own ? rate(now.impressions, before.impressions) : pct(o.change.impressions) },
    ] }]
    if (o.queries.length) blocks.push({ kind: 'rows', rows: o.queries.slice(0, limit).map((q) => ({ label: q.query, value: `${q.clicks} clicks, ${q.impressions} impressions${q.position ? `, position ${q.position}` : ''}` })) })
    return { empty: false, blocks }
  },
}]

/** `plugin:seo-insights/sync`: refresh on a fixed schedule (an automation with a schedule trigger). */
export const automationSteps = [{
  name: 'sync',
  title: 'Refresh search data',
  summary: 'Fetch the latest clicks, impressions and queries from Google Search Console now.',
  description: 'Fetches the latest Google Search Console data for SEO insights. Use it in an automation with a schedule trigger to refresh at a fixed time (the plugin also refreshes once a day by itself, as a background job). Returns { syncedAt, sites, error }.',
  group: 'outbound',
  sideEffect: 'external',
  dryRun: 'skip',
  mockOutput: () => ({ syncedAt: null, sites: [], error: null }),
  needs: ['content:read'],
  withSchema: { type: 'object', properties: {}, additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      syncedAt: { type: ['string', 'null'], format: 'date-time', title: 'Refreshed at', description: 'When the data was fetched (null when nothing was fetched).' },
      sites: {
        type: 'array', title: 'Sites', description: 'Each site with its Search Console property and the pages fetched.',
        items: { type: 'object', properties: { site: { type: 'string', title: 'Site' }, properties: { type: 'array', title: 'Search Console properties' }, pages: { title: 'Pages' }, error: { type: ['object', 'null'], title: 'Problem' } } },
      },
      error: { type: ['object', 'null'], title: 'Problem', description: 'Why the refresh failed, when it did.' },
    },
  },
  async run(sctx) {
    if (typeof sctx.context !== 'function') throw fail(501, 'seo_insights_core_unavailable', 'This server does not give plugin steps a content context', { hint: 'Run Separe 0.20 or later' })
    const s = await sync(sctx.context(), { reason: 'automation' })
    return { syncedAt: s.syncedAt ?? null, sites: (s.sites ?? []).map((x) => ({ site: x.site, properties: x.properties, pages: x.pages, error: x.error ?? null })), error: s.error ?? null }
  },
}]

export default {
  name: manifest.name,
  version: manifest.version,
  manifest: new URL('./manifest.json', import.meta.url),
  title: manifest.title,
  description: manifest.description,
  icon: new URL('./icon.svg', import.meta.url),
  options: manifest.options,
  skills: new URL('./skills/', import.meta.url),
  routes,
  mcpTools,
  automationSteps,
  jobs,
  dashboardWidgets,
  studio: { entry: new URL('./studio/index.js', import.meta.url) },
}

