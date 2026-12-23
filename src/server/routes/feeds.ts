// 0.99 (TES-557): the feeds module's routes (docs/guides/feeds.md, docs/reference/http-api/sites-and-localization.md#feeds).
//   GET   /v1/projects/:pid/feeds                     the settings with every type's state and each site's feed URLs (members)
//   PATCH /v1/projects/:pid/feeds                     { …settings, dryRun? } (admin; null clears a key, sites replaces the list)
//   GET   /p/:pid/:ver/feeds/:dataset                 the feeds of a site: ?site=&lang=&scope=&path=&host=&offset=&limit=
//   GET   /p/:pid/:ver/feeds/:dataset/feed.xml        RSS 2.0     ?site=&lang=&type= | &term= | &author=
//   GET   /p/:pid/:ver/feeds/:dataset/feed.atom       Atom 1.0
//   GET   /p/:pid/:ver/feeds/:dataset/feed.json       JSON Feed 1.1
//   GET   /p/:pid/:ver/feeds/:dataset/feed            the feed at a website path: ?path=/blog/feed.xml&host= (the format from its extension)
//   GET   /p/:pid/:ver/feeds/:dataset/at/*            the same with the path in the URL (…/at/blog/feed.xml), for rewrites
// Published content of public datasets is public (cached, ETag and Last-Modified); a private dataset needs a token
// with content:read, like the route resolver. Private types and private documents never appear (the route index and
// the public view hold neither). While the module is off, every route answers 404 module_disabled (src/modules.ts).
import type { Context } from 'hono'
import { createHash } from 'node:crypto'
import type { App } from '../context.ts'
import type { Project } from '../../store/types.ts'
import type { Access } from '../../auth/permissions.ts'
import { can } from '../../auth/permissions.ts'
import { SepareError, badRequest, forbidden, unauthorized } from '../../lib/errors.ts'
import { isObj, type Obj } from '../../lib/json.ts'
import { publicCacheControl, PRIVATE_CACHE_CONTROL, etagMatches } from '../../cache/http.ts'
import { projectTag, projectScoped, datasetTag, typeTag } from '../../cache/tags.ts'
import { assertPublicUrl, allowPrivateNetwork } from '../../lib/outbound.ts'
import { deepMergeSettingsPatch } from '../../content/project-settings.ts'
import { resolve } from '../../i18n/resolver.ts'
import { readRefusal } from '../../content/views.ts'
import { FEED_FORMATS, FEED_MIME, DEFAULT_LIMIT, MAX_LIMIT, UNAVAILABLE_REASON, checkFeedChanges, feedSettingsOf, normalizeFeedSettings, type FeedFormat } from '../../feeds/config.ts'
import { feedAtPath, type FeedCatalog, type FeedSpec } from '../../feeds/build.ts'
import { feeds, type FeedRequest } from '../../feeds/service.ts'
import { websub } from '../../feeds/websub.ts'
import { checkCustomFeedChanges } from '../../feeds/custom-config.ts' // 0.100 (TES-656): custom feeds
import { customFeeds, customFeedsView, listedCustom } from '../../feeds/custom.ts'
import { registerCustomFeedRoutes, serveCustomAtPath, type FeedRouteKit } from '../../feeds/custom-routes.ts'
import { type Env, type Http, type Helpers, queryInt } from './shared.ts'

const MIME = (f: FeedFormat) => `${FEED_MIME[f]}; charset=utf-8`

/** One feed in a listing: its scope and its URLs in every format it is served in. */
function listed(catalog: FeedCatalog, f: FeedSpec) {
  return {
    key: f.key, scope: f.scope, site: f.site, lang: f.lang, tag: f.tag, ...(f.type ? { type: f.type } : {}), ...(f.ref ? { ref: f.ref } : {}), title: f.title, homeUrl: f.homeUrl,
    limit: f.limit, fullContent: f.fullContent, itemTypes: f.itemTypes,
    urls: Object.fromEntries(catalog.config.formats.map((fmt) => [fmt, { url: catalog.selfUrl(f, fmt), website: catalog.websiteUrl(f, fmt), separe: catalog.separeUrl(f, fmt), type: FEED_MIME[fmt] }])),
  }
}

/** Settings › Feeds: the stored settings, the state of every type (per site) and each site's feed URLs. */
async function feedsView(app: App, project: Project) {
  const ds = app.dataset(project)
  const svc = feeds(app)
  const siteIds = project.settings.sites?.length ? project.settings.sites.map((s) => s.id) : ['']
  const sites = []
  for (const id of siteIds) {
    const { catalog } = await svc.catalog({ project, ds, site: id })
    const s = (project.settings.sites ?? []).find((x) => x.id === id)
    const c = catalog.config
    sites.push({
      site: c.site, name: s?.name ?? project.name, url: s?.url ?? null, enabled: c.enabled, servedFrom: c.servedFrom, ...(c.title ? { title: c.title } : {}), ...(c.description ? { description: c.description } : {}),
      types: c.types.map((t) => ({ type: t.type, enabled: t.enabled, source: t.source, limit: t.limit, fullContent: t.fullContent, ...(t.title ? { title: t.title } : {}), ...(t.description ? { description: t.description } : {}) })),
      feeds: catalog.feeds.filter((f) => f.scope === 'site' || f.scope === 'type').map((f) => listed(catalog, f)),
      counts: { site: catalog.feeds.filter((f) => f.scope === 'site').length, type: catalog.feeds.filter((f) => f.scope === 'type').length, term: catalog.feeds.filter((f) => f.scope === 'term').length, author: catalog.feeds.filter((f) => f.scope === 'author').length },
    })
  }
  const { catalog } = await svc.catalog({ project, ds, site: siteIds[0] })
  const c = catalog.config
  return {
    dataset: ds.name,
    settings: feedSettingsOf(project.settings),
    formats: [...FEED_FORMATS], limits: { default: DEFAULT_LIMIT, max: MAX_LIMIT },
    effective: { formats: c.formats, limit: c.limit, fullContent: c.fullContent, siteFeed: c.siteFeed, terms: c.terms, authors: c.authors, hub: c.hub, servedFrom: feedSettingsOf(project.settings).servedFrom ?? 'website' },
    types: c.types.map((t) => ({
      type: t.type, title: t.typeTitle, enabled: t.enabled, source: t.source, ...(t.unavailable ? { unavailable: t.unavailable, reason: UNAVAILABLE_REASON[t.unavailable] } : {}),
      limit: t.limit, fullContent: t.fullContent, ...(t.title ? { feedTitle: t.title } : {}), ...(t.description ? { description: t.description } : {}), schema: t.schema, fields: t.fields,
    })),
    sites,
    websub: { hub: c.hub, ...websub(app).stats(project.id) },
    customFeeds: await customFeedsView(app, project), // 0.100 (TES-656)
  }
}

export function registerFeeds(http: Http, app: App, h: Helpers) {
  // ---------------------------------------------------------------- settings (members read, admins change)
  http.get('/v1/projects/:pid/feeds', async (c) => {
    const a = h.access(c, c.req.param('pid'))
    if (a.principal.kind === 'anonymous') throw unauthorized('Feed settings are for members: sign in or send a token')
    h.need(a, 'content:read')
    c.header('Cache-Control', 'private, no-store')
    return c.json(await feedsView(app, app.project(a.projectId)))
  })
  http.patch('/v1/projects/:pid/feeds', { dryRun: true }, async (c) => {
    const a = h.access(c, c.req.param('pid'))
    h.need(a, 'admin')
    c.header('Cache-Control', 'private, no-store')
    const b = await h.body(c)
    if (!isObj(b)) throw badRequest('Send a JSON object of feed settings', undefined, '{ "types": { "post": { "enabled": true, "fullContent": true } }, "terms": true }')
    const { dryRun, ...patch } = b as Obj
    const project = app.project(a.projectId)
    // The change itself: its shape (400 invalid_feed_settings), then what the schema allows (409 feed_locked, …).
    const asked = normalizeFeedSettings(patch) ?? {}
    const ds = app.dataset(project)
    app.routes.ensureSynced(project, ds)
    const index = app.routes.index(project, ds, 'published')
    checkFeedChanges(asked, app.schemas.get(project.id), (project.settings.sites ?? []).map((s) => s.id), new Set(index.types.keys()))
    if (typeof patch.hub === 'string' && patch.hub && patch.hub !== feedSettingsOf(project.settings).hub && !allowPrivateNetwork(app.config.publicUrl)) await assertPublicUrl(asked.hub!)
    const merged = deepMergeSettingsPatch(project.settings, { feeds: patch }) as { feeds?: unknown } | undefined
    const next = normalizeFeedSettings(merged?.feeds ?? null)
    const schema = app.schemas.get(project.id)
    checkCustomFeedChanges(next ?? {}, asked, schema.documentTypes(), (n) => schema.get(n)) // 0.100 (TES-656): 400, 409 feed_locked, feed_private_type
    if (dryRun === true || h.bool(c.req.query('dryRun'))) {
      const as = { ...project, settings: { ...project.settings, feeds: next ?? undefined } as never }
      return c.json({ ...(await feedsView(app, as)), dryRun: true, preview: next ?? {}, customPreview: await customFeeds(app).preview(as, ds, Object.keys(asked.custom ?? {})) })
    }
    app.admin.updateProject(project.id, { settings: { feeds: next } as never })
    app.activity.record({ action: 'feeds.settings_updated', projectId: project.id, actor: a, target: { type: 'project', id: project.id }, details: { fields: Object.keys(patch) } })
    return c.json(await feedsView(app, app.project(project.id)))
  })

  // ---------------------------------------------------------------- the feeds (public for public datasets)
  const p = http.scope({ base: '/p/:pid/:ver' })
  /** Who reads: published content of a public dataset is public; a private dataset needs content:read. */
  const reader = (c: Context<Env>): FeedRequest & { access: Access; cacheable: boolean } => {
    const ctx = h.pctx(c)
    const anonymous = ctx.access.principal.kind === 'anonymous'
    if (ctx.ds.visibility !== 'public') {
      if (anonymous) throw readRefusal.privateDataset(ctx.ds.name)
      if (!can(ctx.access, 'content:read', ctx.ds.name)) throw forbidden('content:read')
    }
    let fallbackOrigin: string | undefined
    const raw = c.req.query('origin')
    if (raw) { try { const u = new URL(raw); if (u.protocol === 'http:' || u.protocol === 'https:') fallbackOrigin = u.origin } catch { /* ignored */ } }
    return { project: ctx.project, ds: ctx.ds, access: ctx.access, site: c.req.query('site') || null, fallbackOrigin, cacheable: anonymous && c.req.method === 'GET' }
  }
  /** Cache headers; a `304` when If-None-Match matches. The ETag names every input of the answer and the request. */
  const cacheHeaders = (c: Context<Env>, r: ReturnType<typeof reader>, stamp: string, extra: unknown, types: string[] = []): Response | null => {
    c.header('Vary', 'Authorization')
    const etag = `W/"${app.admin.contentVersion(r.ds.id)}-${createHash('sha1').update(JSON.stringify([stamp, c.req.path, c.req.query(), extra])).digest('hex').slice(0, 16)}"`
    c.header('ETag', etag)
    if (!r.cacheable) c.header('Cache-Control', PRIVATE_CACHE_CONTROL)
    else {
      c.header('Cache-Control', publicCacheControl(r.project.settings))
      const tags = [projectTag(r.project.id), datasetTag(r.project.id, r.ds.name), projectScoped(r.project.id, 'feeds'), projectScoped(r.project.id, 'routes'), ...types.map((t) => typeTag(r.project.id, t))]
      c.header('Cache-Tag', tags.join(','))
      c.header('Surrogate-Key', tags.join(' '))
    }
    return etagMatches(c.req.header('if-none-match'), etag) ? c.body(null, 304) : null
  }
  const kit: FeedRouteKit = { reader, cacheHeaders }
  const notFound = (catalog: FeedCatalog, what: string) => new SepareError(404, 'feed_not_found', `No feed ${what}`, {
    details: { site: catalog.site, feeds: catalog.feeds.length },
    hint: catalog.feeds.length
      ? `GET …/feeds/<dataset>${catalog.site ? `?site=${catalog.site}` : ''} lists the site's feeds. Feeds exist for the types switched on in Settings › Feeds (${catalog.config.types.filter((t) => t.enabled).map((t) => t.type).join(', ')})${catalog.config.terms ? ', their terms' : ''}${catalog.config.authors ? ' and authors' : ''}`
      : 'This site has no feeds: switch a type on in Settings › Feeds (MCP update_settings { section: "feeds", value: { types: { "<type>": { enabled: true } } } }) or with options.feed in the schema',
  })

  const serve = async (c: Context<Env>, r: ReturnType<typeof reader>, catalog: FeedCatalog, stamp: string, feed: FeedSpec, format: FeedFormat) => {
    if (!catalog.config.formats.includes(format)) throw new SepareError(404, 'feed_not_found', `The ${format} format is off for this project`, { hint: `Formats served: ${catalog.config.formats.join(', ')} (Settings › Feeds › Formats)` })
    const hit = cacheHeaders(c, r, stamp, [feed.key, format], feed.itemTypes)
    if (hit) return hit
    const out = await feeds(app).render(r, feed, format)
    if (out.lastModified) {
      const lm = new Date(out.lastModified)
      c.header('Last-Modified', lm.toUTCString())
      const ims = c.req.header('if-modified-since')
      if (ims && !c.req.header('if-none-match') && Math.floor(lm.getTime() / 1000) <= Math.floor(Date.parse(ims) / 1000)) return c.body(null, 304)
    }
    const links = [`<${catalog.selfUrl(feed, format)}>; rel="self"`, ...(catalog.config.hub ? [`<${catalog.config.hub}>; rel="hub"`] : [])]
    c.header('Link', links.join(', ')) // WebSub discovery (§4) also works from the HTTP headers
    return c.body(out.body, 200, { 'content-type': MIME(format) })
  }

  for (const format of FEED_FORMATS) {
    p.get(`/feeds/:dataset/feed.${format === 'rss' ? 'xml' : format}`, { fromAnywhere: true }, async (c) => {
      const r = reader(c)
      const { catalog, index, stamp } = await feeds(app).catalog(r)
      const q = c.req.query()
      const feed = feeds(app).find(catalog, index, { lang: q.lang, type: q.type, term: q.term, author: q.author })
      if (!feed) throw notFound(catalog, q.term ? `for the term "${q.term}"` : q.author ? `for the author "${q.author}"` : q.type ? `for the type "${q.type}"` : `for this site${q.lang ? ` in "${q.lang}"` : ''}`)
      return serve(c, r, catalog, stamp, feed, format)
    })
  }
  // The feed at a website path: one rewrite on the website covers every feed. `?path=/blog/feed.xml`, or the path after
  // `/at` (`…/feeds/<dataset>/at/blog/feed.xml`), which rewrites reach without a repeated parameter in a query string.
  const atPath = async (c: Context<Env>, path: string | undefined) => {
    const r = reader(c)
    if (!path || !path.startsWith('/') || path.length > 1000) throw badRequest('path is required: the website path of the feed', undefined, 'Pass ?path=/blog/feed.xml or use …/at/blog/feed.xml (and &host= for a language on its own domain)')
    const { catalog, index, stamp } = await feeds(app).catalog(r)
    const hit = feedAtPath(catalog, index, path, c.req.query('host'))
    if (!hit) {
      const custom = await serveCustomAtPath(c, app, kit, r, path) // 0.100 (TES-656): /feeds/<name>.<ext>
      if (custom) return custom
      throw notFound(catalog, `at ${path}`)
    }
    return serve(c, r, catalog, stamp, hit.feed, hit.format)
  }
  registerCustomFeedRoutes(p, app, kit) // 0.100 (TES-656): …/custom/<name>.<xml|json|csv>
  p.get('/feeds/:dataset/feed', { fromAnywhere: true }, (c) => atPath(c, c.req.query('path')))
  p.get('/feeds/:dataset/at/*', { fromAnywhere: true }, (c) => {
    const rest = c.req.path.slice(c.req.path.indexOf('/at/') + 3)
    // Strategy "query": the website's own query (`?lang=sk`) travels along; Separe's parameters are not part of the path.
    const q = new URL(c.req.url).searchParams
    for (const k of ['site', 'host', 'origin', 'tag', 'path']) q.delete(k)
    let path: string | undefined
    try { path = decodeURI(rest) } catch { path = undefined }
    return atPath(c, path ? `${path}${q.size ? `?${q}` : ''}` : undefined)
  })
  // The feeds of a site (agents, autodiscovery). `?path=`: the feeds to advertise on that page.
  p.get('/feeds/:dataset', async (c) => {
    const r = reader(c)
    const { catalog, index, stamp } = await feeds(app).catalog(r)
    const hit = cacheHeaders(c, r, stamp, 'list')
    if (hit) return hit
    const q = c.req.query()
    let list = catalog.feeds
    if (q.lang) list = list.filter((f) => f.lang === q.lang)
    if (q.scope) {
      if (!['site', 'type', 'term', 'author'].includes(q.scope)) throw badRequest('scope must be site, type, term or author')
      list = list.filter((f) => f.scope === q.scope)
    }
    if (q.path) {
      // Autodiscovery: the site's feed in the page's language, the type's feed on its items and archive, a term's or author's own feed on their page.
      const page = resolve(index, { path: q.path, host: q.host, site: catalog.site })
      const lang = page.status === 200 || page.status === 404 ? page.lang : (page as { lang?: string }).lang
      const doc = page.status === 200 ? page : null
      list = list.filter((f) => f.lang === lang && (f.scope === 'site' || (f.scope === 'type' && !!doc && doc.type === f.type && (doc.kind === 'document' || doc.kind === 'archive')) || (!!f.ref && !!doc?.id && doc.id === f.ref)))
    }
    const offset = queryInt(q.offset, { def: 0, min: 0, name: 'offset' })
    const limit = queryInt(q.limit, { def: 500, max: 5000 })
    const page = list.slice(offset, offset + limit)
    return c.json({
      site: catalog.site, servedFrom: catalog.config.servedFrom, formats: catalog.config.formats, hub: catalog.config.hub, total: list.length, offset, limit, next: offset + limit < list.length ? offset + limit : null,
      feeds: page.map((f) => listed(catalog, f)),
      ...(q.path ? {} : { custom: ((cu) => cu.feeds.filter((f) => !q.lang || f.lang === q.lang).map((f) => listedCustom(cu, f)))((await customFeeds(app).catalog(r)).custom) }), // 0.100 (TES-656)
    })
  })
}
