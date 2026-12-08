// HTTP routes under /plugins/geo/:pid/… The website fetches the public ones server-side (Next.js helper in next.js) and
// serves them on its own host as /llms.txt, /llms-full.txt and /<page>.md.
//
//   GET  /:pid/llms.txt         ?site=&lang=&origin=&dataset=   the site's llms.txt                     public*
//   GET  /:pid/llms-full.txt    same                             every listed page as Markdown           public*
//   GET  /:pid/md               ?path= | ?id=, &site=&lang=      one page as Markdown                     public*
//   GET  /:pid/jsonld           ?path= | ?id=, &site=&lang=      FAQPage / HowTo / Article JSON-LD        public*
//                               &publisher=none                  leave the Article publisher out (SEO's /meta adds it)
//   GET  /:pid/robots           ?site=&format=json|txt           AI crawler rules (MetadataRoute.Robots)  public*
//   GET  /:pid/llms-preview     ?site=&lang=                     llms.txt + sections + excluded docs      content:read
//   GET  /:pid/llms/config      ?site=&lang=                     the llms.txt configuration, in effect    content:read
//   PUT  /:pid/llms/config      { options?, header?, custom?, note?, dryRun? }   change it (diff)    admin (dryRun: content:read)
//   POST /:pid/llms/preview     { options?, site?, lang?, full? }  render unsaved options (live preview)  content:read
//   POST /:pid/llms/section-test  { section, site?, lang? }      what a generated section would list     content:read
//   GET  /:pid/llms/history                                      saved configurations, newest first      content:read
//   POST /:pid/llms/history/:id/restore  { dryRun? }             restore one                             admin (dryRun: content:read)
//   POST /:pid/llms/exclude     { id, exclude }                  geo.exclude on the document             content:write
//   GET  /:pid/llms/check       ?site=&lang=&file=llms|full      fetch the website's file and compare    content:read
//   GET  /:pid/audit            ?id= (one document) or ?type=&limit= (the site)   citation readiness    content:read
//   GET  /:pid/hits             ?days=                           AI crawler hits report                   content:read
//   POST /:pid/hits             { hits: [{ userAgent | token, kind, count }] }   website-reported hits  content:read
// * public = anonymous callers may read a public dataset (published content only); private datasets need a token
//   with content:read, like the core delivery API.
import { GeoError, auditDocument, auditSite, pageJsonLdFor, pageMarkdown, robots, seoPublisher } from './engine.js'
import { buildFull, buildLlms, llmsTxt, testSection, withOptions } from './llms.js'
import { getConfig, historyList, nextOptions, restoreConfig, setExcluded, updateConfig } from './manage.js'
import { checkSite } from './sitecheck.js'
import { KINDS, addHits, countHit, hitsReport } from './hits.js'
import { classifyUserAgent } from '../lib/bots.js'

const UA_HEADER = 'x-geo-user-agent'
const MAX_BATCH = 500

export function routes(router, api) {
  /**
   * Context for a website read (`permission: 'public'`): published content of a public dataset is open, like the
   * delivery API; a private dataset needs content:read (401 for anonymous callers, 403 without the permission).
   */
  const reader = (c) => api.context(c, { permission: 'public' })
  const params = (c) => {
    const q = c.req.query()
    return { site: q.site || undefined, lang: q.lang || undefined, origin: q.origin || undefined, id: q.id || undefined, path: q.path || undefined }
  }
  // GeoError is a PluginError: the runtime answers with the core error envelope and its status (plugin API 2).
  const handle = (fn) => fn
  /**
   * Cache headers through api.cache (plugin API 2): anonymous reads of a public dataset get Cache-Control from the
   * project's cache settings, an ETag over the content version and Cache-Tag (a publish purges them); token reads are
   * private. 304 when the ETag matches, before any work.
   */
  const fresh = (c, ctx) => api.cache(c, ctx, { tags: ['separe:geo'] })
  const send = (c, body, type, extra = {}) => c.body(body, 200, { 'content-type': type, ...extra })
  /**
   * Count an AI crawler hit. Anonymous callers are rate-limited per client address (TES-471): a user agent is a claim,
   * and anyone can send `GPTBot`. A caller with a token (the website's read token) is trusted with what it reports.
   */
  const bot = (c, ctx, kind) => {
    const anonymous = (ctx.actor?.kind ?? 'anonymous') === 'anonymous'
    const ip = anonymous ? (typeof api.clientIp === 'function' ? api.clientIp(c) : 'unknown') : null
    return countHit(ctx, c.req.header(UA_HEADER) ?? c.req.header('user-agent'), kind, 1, new Date(), anonymous ? { anonymous, ip } : null)
  }

  router.get('/:pid/llms.txt', handle(async (c) => {
    const ctx = reader(c)
    if (ctx.options.llmsTxt === false) await buildLlms(ctx) // 404 geo_llms_off
    bot(c, ctx, 'llms')
    const hit = fresh(c, ctx)
    if (hit) return hit
    return send(c, (await buildLlms(ctx, params(c))).text, 'text/plain; charset=utf-8')
  }))

  router.get('/:pid/llms-full.txt', handle(async (c) => {
    const ctx = reader(c)
    if (ctx.options.llmsFull !== true) await buildFull(ctx) // 404 geo_llms_full_off
    bot(c, ctx, 'llms')
    const hit = fresh(c, ctx)
    if (hit) return hit
    return send(c, (await buildFull(ctx, params(c))).text, 'text/plain; charset=utf-8')
  }))

  router.get('/:pid/md', handle((c) => {
    const ctx = reader(c)
    bot(c, ctx, 'md')
    // TES-471: 304 before the page is rendered (the ETag covers the content version and the request).
    const hit = fresh(c, ctx)
    if (hit) return hit
    const r = pageMarkdown(ctx, params(c))
    // The page itself is the canonical version; the Markdown twin is for agents.
    return send(c, r.markdown, 'text/markdown; charset=utf-8', { link: `<${r.url}>; rel="canonical"`, 'x-robots-tag': 'noindex' })
  }))

  router.get('/:pid/jsonld', handle(async (c) => {
    const ctx = reader(c)
    const p = params(c)
    const hit = fresh(c, ctx) // TES-471: before the JSON-LD and the SEO plugin call
    if (hit) return hit
    // TES-354: the publisher is the SEO plugin's site identity. SEO's /meta asks for none (it adds the identity itself;
    // calling SEO back from there would be a plugin call loop).
    const publisher = c.req.query('publisher') === 'none' ? null : await seoPublisher(ctx, p)
    return send(c, JSON.stringify(pageJsonLdFor(ctx, { ...p, publisher })), 'application/json; charset=utf-8')
  }))

  router.get('/:pid/robots', handle((c) => {
    const ctx = reader(c)
    const hit = fresh(c, ctx) // TES-471: before the rules are built
    if (hit) return hit
    const r = robots(ctx, params(c))
    if (c.req.query('format') === 'txt') return send(c, r.robotsTxt, 'text/plain; charset=utf-8')
    return send(c, JSON.stringify(r.robots), 'application/json; charset=utf-8')
  }))

  router.get('/:pid/llms-preview', handle(async (c) => {
    const ctx = api.context(c)
    const p = params(c)
    let full = null
    if (ctx.options.llmsFull === true) { const f = await buildFull(ctx, p); full = { bytes: f.bytes, included: f.included, omitted: f.omitted } }
    const r = ctx.options.llmsTxt === false ? { text: '', sections: [], excluded: [], issues: [], disabled: true } : await llmsTxt(ctx, p)
    return c.json({ ...r, full, robots: robots(ctx, p) })
  }))

  // ---------------------------------------------------------------------------------------------- managing llms.txt

  const body = async (c) => {
    if (!/json/i.test(c.req.header('content-type') ?? '')) return {}
    try { const b = await c.req.json(); return b && typeof b === 'object' && !Array.isArray(b) ? b : {} } catch { throw new GeoError(400, 'geo_bad_request', 'Body must be a JSON object') }
  }
  /** Writes need admin; a dry run only reads (content:read). */
  const writer = (c, dryRun) => api.context(c, { permission: dryRun ? 'content:read' : 'admin' })

  router.get('/:pid/llms/config', handle(async (c) => c.json(await getConfig(api.context(c), params(c)))))

  router.put('/:pid/llms/config', handle(async (c) => {
    const b = await body(c)
    const ctx = writer(c, b.dryRun === true)
    return c.json(await updateConfig(ctx, b, { site: b.site, lang: b.lang }))
  }))

  router.post('/:pid/llms/preview', handle(async (c) => {
    const ctx0 = api.context(c)
    const b = await body(c)
    const ref = { site: b.site || undefined, lang: b.lang || undefined }
    const ctx = b.options || b.header || b.custom ? withOptions(ctx0, nextOptions(ctx0, { options: b.options, header: b.header, custom: b.custom })) : ctx0
    const llms = await buildLlms(ctx, ref, { force: true })
    const full = b.full === true ? await buildFull(ctx, ref, { force: true }) : null
    return c.json({ ...llms, enabled: ctx.options.llmsTxt !== false, full: full ? { ...full, enabled: ctx.options.llmsFull === true } : null })
  }))

  router.post('/:pid/llms/section-test', handle(async (c) => {
    const ctx = api.context(c)
    const b = await body(c)
    return c.json(testSection(ctx, { site: b.site || undefined, lang: b.lang || undefined }, b.section))
  }))

  router.get('/:pid/llms/history', handle((c) => c.json({ history: historyList(api.context(c)) })))

  router.post('/:pid/llms/history/:id/restore', handle(async (c) => {
    const b = await body(c)
    const ctx = writer(c, b.dryRun === true)
    return c.json(await restoreConfig(ctx, c.req.param('id'), { dryRun: b.dryRun === true }, { site: b.site, lang: b.lang }))
  }))

  router.post('/:pid/llms/exclude', handle(async (c) => {
    const ctx = api.context(c, { permission: 'content:write' })
    const b = await body(c)
    return c.json(setExcluded(ctx, { id: b.id, exclude: b.exclude !== false }))
  }))

  router.get('/:pid/llms/check', handle(async (c) => {
    const ctx = api.context(c)
    const q = c.req.query()
    return c.json(await checkSite(ctx, { site: q.site || undefined, lang: q.lang || undefined, file: q.file }))
  }))

  router.get('/:pid/audit', handle((c) => {
    const ctx = api.context(c)
    const p = params(c)
    const q = c.req.query()
    return c.json(p.id ? auditDocument(ctx, { ...p, perspective: q.perspective }) : auditSite(ctx, { ...p, type: q.type, limit: q.limit }))
  }))

  router.get('/:pid/hits', handle((c) => c.json(hitsReport(api.context(c), c.req.query('days')))))

  router.post('/:pid/hits', handle(async (c) => {
    const ctx = api.context(c)
    let body
    try { body = await c.req.json() } catch { throw new GeoError(400, 'geo_bad_request', 'Body must be JSON', 'Send { "hits": [{ "userAgent": "…", "kind": "html", "count": 1 }] }') }
    const list = Array.isArray(body?.hits) ? body.hits : null
    if (!list) throw new GeoError(400, 'geo_bad_request', 'Body must be { "hits": [...] }', 'Each hit: { "userAgent" or "token", "kind": "html" | "md" | "llms" | "other", "count"? }')
    if (list.length > MAX_BATCH) throw new GeoError(413, 'geo_too_many_hits', `At most ${MAX_BATCH} hits per request`, 'Send smaller batches')
    if (ctx.options.hitsTracking === false) return c.json({ added: 0, tracking: 'off' })
    const hits = list.map((h) => ({ token: typeof h?.token === 'string' ? h.token : classifyUserAgent(h?.userAgent)?.token, kind: KINDS.includes(h?.kind) ? h.kind : 'other', count: h?.count ?? 1 })).filter((h) => h.token)
    return c.json({ added: addHits(ctx, hits) })
  }))
}
