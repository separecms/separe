// WS-K: languages & URL settings, and the route resolver API (docs/guides/urls-and-routing.md).
//   GET  /v1/projects/:pid/i18n                       settings.i18n + per-site overrides + public configs + routable types
//   PATCH /v1/projects/:pid/i18n                      { i18n | the i18n keys, dryRun?, force? } → { changes, urlImpact } (409 path_conflict / locale_in_use)
//   POST /v1/projects/:pid/routes/rebuild             re-sync the route index of every dataset
//   GET  /p/:pid/:ver/routes/:dataset/resolve         ?path=&host=&site=&perspective=  (+ &lang= : path is language-relative)
//   GET  /p/:pid/:ver/routes/:dataset/doc/:id         ?site=  reverse lookup (any member of a translation group)
//   POST /p/:pid/:ver/routes/:dataset/urls            { ids, lang?, site? } batch form
//   GET  /p/:pid/:ver/routes/:dataset/list            ?lang=&type=&site=&offset=&limit=
//   GET  /p/:pid/:ver/routes/:dataset/sitemap.xml     ?site=&host=&page=&base=   (hreflang alternates + x-default)
//   GET  /p/:pid/:ver/routes/:dataset/sitemap         one file as JSON (Next MetadataRoute.Sitemap)
//   GET  /p/:pid/:ver/routes/:dataset/sitemap/pages   ?site=&host=&base=  the files of the sitemap (generateSitemaps)
//   GET  /p/:pid/:ver/routes/:dataset/config          ?site=  public routing snapshot (what the Next proxy embeds)
import type { Context } from 'hono'
import { publicCacheControl, PRIVATE_CACHE_CONTROL } from '../../cache/http.ts' // WS-M
import { projectTag, projectScoped, datasetTag } from '../../cache/tags.ts' // R-07
import { createHash } from 'node:crypto'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import type { Project, ProjectSettings } from '../../store/types.ts'
import { SepareError, badRequest, forbidden, unauthorized } from '../../lib/errors.ts'
import { can } from '../../auth/permissions.ts'
import { localeUsage, sitesWithoutLanguages } from '../../content/i18n.ts'
import { checkI18n, mergeSettings, settingsChanges } from '../../i18n/settings.ts'
import { pathConflictError, routeTypes, routingStamp, visibleIndex } from '../../i18n/routeIndex.ts'
import { publicConfig, routingConfigs, type I18nSettings, type RouteIndex, type RoutingConfig, type TypeLike } from '../../i18n/permalinks.ts'
import { resolve, docUrls, urlsFor, listRoutes, sitemapRows, publicEntry, matchHost, type SitemapEntry } from '../../i18n/resolver.ts'
import { SITEMAP_LIMIT, onOrigin, pageUrlOf, parseSitemapBase, servedUrl, sitemapEntryBytes, sitemapFiles, sitemapIndexXml, sitemapPageSize, sitemapUrlsetXml, withArchiveLastmod,
  type ServedFrom, type SitemapBase as SitemapBaseParam, type SitemapFile } from '../../i18n/sitemap.ts'
import { ComputedCache, stampKey } from '../../cache/computed.ts'
import { type Env, type Http, type Helpers, queryInt } from './shared.ts'
import { isObj, type Obj } from '../../lib/json.ts'
import { SITES_OPTION } from '../../plugins/options.ts'

/** Settings view for the Studio and agents. */
function i18nView(app: App, project: Project) {
  const s = project.settings
  const schema = app.schemas.get(project.id)
  return {
    i18n: s.i18n,
    configs: routingConfigs(s).map(publicConfig), // per site; the sites themselves are GET …/sites (TES-677)
    types: (routeTypes(schema) as (TypeLike & { title?: string; taxonomy?: unknown })[]).map((t) => ({
      name: t.name, title: t.title ?? t.name, i18n: t.i18n === 'document' ? 'document' : 'field', singleton: t.singleton === true || t.singleton === 'perSite',
      siteScoped: t.siteScoped === true || t.singleton === 'perSite', private: t.visibility === 'private' && t.perDocumentVisibility !== true, taxonomy: !!t.taxonomy,
      slugFields: (t.fields ?? []).filter((f) => f.type === 'slug').map((f) => ({ name: f.name, localized: !!f.localized })),
      parentFields: (t.fields ?? []).filter((f) => f.type === 'reference' && (f.to ?? []).some((x) => x.type === t.name)).map((f) => f.name),
      dateFields: (t.fields ?? []).filter((f) => f.type === 'date' || f.type === 'datetime').map((f) => f.name), // TES-248: {yyyy} {mm} {dd}
      categoryFields: (t.fields ?? []).filter((f) => f.type === 'array' && !!(f.options as { primary?: { field?: string } } | undefined)?.primary?.field).map((f) => f.name), // 0.44 (TES-424): {category}
    })),
  }
}

/**
 * Validate and apply an i18n settings change (REST and MCP share this). Returns the dry-run report, or saves:
 * the route index is synced before (old URLs) and after (new URLs), so every changed URL answers 308.
 */
export function updateI18n(app: App, project: Project, input: { i18n?: unknown; dryRun?: boolean; force?: boolean; /** Review of 0.79: every check of a save (languages in use, URL conflicts), then return without writing */ check?: boolean }) {
  if (!isObj(input.i18n)) {
    throw new SepareError(400, 'bad_request', 'Send the i18n keys to change: { "i18n": { "fallbacks": { "de": ["en"] } } } or the keys alone', {
      hint: 'Keys: languages (the whole list), defaultLanguage, routing, permalinks, fallbacks, frontPage, pathnames. Keys you leave out stay; an object key (routing, permalinks, fallbacks) replaces the stored one, so send it whole (GET /v1/projects/<project>/i18n shows them); null clears a key. dryRun: true previews the URL impact',
    })
  }
  const prev = project.settings
  const raw: Obj = { ...prev.i18n, ...input.i18n }
  for (const k of Object.keys(raw)) if (raw[k] === null) delete raw[k] // null clears a key (fallbacks, frontPage, pathnames)
  // Languages removed here are also dropped from fallbacks, domains, per-language patterns and the sites' overrides.
  const ids = Array.isArray(raw.languages) ? (raw.languages as Obj[]).map((l) => (isObj(l) ? l.id : undefined)).filter((x): x is string => typeof x === 'string') : []
  const removed = (prev.i18n?.languages ?? []).map((l) => l.id).filter((l) => !ids.includes(l))
  if (removed.length) {
    if (isObj(raw.fallbacks)) raw.fallbacks = Object.fromEntries(Object.entries(raw.fallbacks).filter(([k]) => !removed.includes(k)).map(([k, v]) => [k, Array.isArray(v) ? v.filter((x) => !removed.includes(x)) : v]).filter(([, v]) => !Array.isArray(v) || v.length))
    if (isObj(raw.routing) && isObj(raw.routing.domains)) raw.routing = { ...raw.routing, domains: Object.fromEntries(Object.entries(raw.routing.domains).filter(([k]) => !removed.includes(k))) }
    if (isObj(raw.permalinks)) raw.permalinks = Object.fromEntries(Object.entries(raw.permalinks).map(([t, p]) => [t, isObj(p) && isObj(p.localized) ? { ...p, localized: Object.fromEntries(Object.entries(p.localized).filter(([k]) => !removed.includes(k))) } : p]))
  }
  // The sites' own overrides (languages, routing, front page) are written by PUT …/sites (TES-677); a removed language
  // is dropped from them here.
  const sites = sitesWithoutLanguages(prev.sites, removed)
  const issues = checkI18n(raw, { types: routeTypes(app.schemas.get(project.id)), sites })
  if (issues.length) {
    // 0.121: an object key sent in part (routing without strategy) replaced the stored one: say so first.
    const partial = Object.keys(input.i18n).filter((k) => isObj(input.i18n![k as never]) && isObj(prev.i18n?.[k as keyof typeof prev.i18n]) && issues.some((x) => x.path.startsWith(`i18n.${k}.`)))
    throw new SepareError(422, 'invalid_settings', `Settings have ${issues.length} problem(s): ${issues[0].path}: ${issues[0].message}`, {
      details: issues, hint: (partial.length ? `${partial.join(', ')} replaces the stored value: send it whole (GET /v1/projects/${project.id}/i18n shows it) with your change. ` : '') + 'i18n: { "languages": [{ "id": "en", "tag": "en-US", "title": "English", "nativeName": "English", "enabled": true }], "defaultLanguage": "en", "routing": { "strategy": "prefix-except-default", "trailingSlash": "never" }, "permalinks": { "post": { "pattern": "/blog/{slug}", "localized": { "sk": "/clanky/{slug}" } } } }',
    })
  }
  const next = mergeSettings(prev, { i18n: raw as unknown as I18nSettings, sites }) as ProjectSettings
  if (removed.length) {
    if (!input.force && !input.dryRun) { // a dry run reports the URL impact; the save asks for confirmation
      const usage = localeUsage(app.content, project, removed)
      const used = Object.entries(usage).filter(([, n]) => n > 0)
      if (used.length) {
        throw new SepareError(409, 'locale_in_use', `Language ${used.map(([l, n]) => `"${l}" (${n} documents)`).join(', ')} still has content`, {
          details: { usage }, hint: 'Resend with force: true to remove it anyway; stored values are kept but reported as unknown_locale',
        })
      }
    }
  }
  const urlImpact = app.routes.impact(project, next)
  const changes = settingsChanges(prev.i18n, next.i18n)
  if (urlImpact.conflicts.length && !input.force && !input.dryRun) {
    const e = pathConflictError(urlImpact.conflicts)
    e.details = { conflicts: urlImpact.conflicts, urlImpact }
    throw e
  }
  if (input.dryRun || input.check) return { dryRun: true, i18n: next.i18n!, changes, urlImpact }
  app.routes.syncProject(project) // snapshot under the old settings, so changed URLs become previous paths
  app.admin.updateProject(project.id, { settings: { i18n: next.i18n, sites: next.sites } })
  const saved = app.project(project.id)
  const sync = app.routes.syncProject(saved)
  setImmediate(() => app.content.revalidateProject(project.id))
  return { dryRun: false, i18n: saved.settings.i18n!, changes, urlImpact, sync }
}

/** The public routing snapshot of one site, with its managed redirects (TES-248) for the Next proxy. */
function snapshotConfig(app: App, ctx: Pick<Ctx, 'project' | 'ds'>, cfg: RoutingConfig) {
  return { ...publicConfig(cfg), redirects: app.redirects.forSite(ctx.project.id, ctx.ds.id, cfg.site) }
}

export function registerRoutes(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h

  http.get('/v1/projects/:pid/i18n', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    return c.json(i18nView(app, app.project(a.projectId)))
  })
  // 0.17: PATCH (top-level i18n keys merge; send whole objects for the keys you change).
  http.patch('/v1/projects/:pid/i18n', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    // TES-677: one write of sites. A site's languages, routing and front page are part of the site (PUT …/sites).
    if (isObj(b) && 'sites' in b) throw new SepareError(400, 'bad_request', 'sites cannot be changed here', { details: { section: 'sites' }, hint: 'PUT /v1/projects/<project>/sites { "sites": [{ "id": "blog", "name": "Blog", "url": "https://blog.example.com", "i18n": { "languages": ["en"], "routing": { "strategy": "prefix" }, "frontPage": "home-blog" } }], "dryRun": true } (the whole list; MCP update_settings { section: "sites" })' })
    // 0.121: { i18n: {…} } or the i18n keys alone, as the other settings routes take { settings } or the keys.
    const { dryRun: _d, force: _f, ...bare } = isObj(b) ? b : {}
    const i18n = 'i18n' in bare ? bare.i18n : Object.keys(bare).length ? bare : undefined
    const r = updateI18n(app, app.project(a.projectId), { i18n, dryRun: b.dryRun || bool(c.req.query('dryRun')), force: b.force || bool(c.req.query('force')) })
    if (!r.dryRun) app.activity.record({ action: 'project.i18n_updated', projectId: a.projectId, actor: a, target: { type: 'project', id: a.projectId }, details: { fields: Object.keys(isObj(i18n) ? i18n : {}), force: !!(b.force || bool(c.req.query('force'))) || undefined } })
    return c.json(r.dryRun ? r : { ...r, ...i18nView(app, app.project(a.projectId)) })
  })
  http.post('/v1/projects/:pid/routes/rebuild', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const datasets = app.routes.syncProject(app.project(a.projectId))
    app.activity.record({ action: 'project.routes_rebuilt', projectId: a.projectId, actor: a, target: { type: 'project', id: a.projectId }, details: { datasets: Object.keys(datasets) } })
    return c.json({ datasets })
  })

  // ---------------------------------------------------------------- resolver API (public for public datasets)
  const p = http.scope({ base: '/p/:pid/:ver' })
  const { pctx } = h
  /** Published routes of public datasets are public (cached + ETagged); drafts and private datasets need content:read. */
  const reader = (c: Context<Env>) => {
    const ctx = pctx(c)
    const perspective = c.req.query('perspective') === 'drafts' ? 'drafts' as const : 'published' as const
    const anonymous = ctx.access.principal.kind === 'anonymous'
    const open = perspective === 'published' && ctx.ds.visibility === 'public'
    if (!open) {
      if (anonymous) throw unauthorized(perspective === 'drafts' ? 'perspective=drafts needs a token with content:read' : `Dataset "${ctx.ds.name}" is private; send a token`,
        'Send a bearer token with content:read on this dataset (a website keeps it on the server, e.g. SEPARE_READ_TOKEN), or ask for published routes of a public dataset')
      if (!can(ctx.access, 'content:read', ctx.ds.name)) throw forbidden('content:read')
    }
    if (perspective === 'published') app.routes.ensureSynced(ctx.project, ctx.ds)
    let index: RouteIndex = app.routes.index(ctx.project, ctx.ds, perspective)
    // Types outside a custom role's read scope (WS-B) behave as if they had no URLs, except published routes of a public
    // dataset (TES-532: public anyway). Private types and private documents are never indexed.
    index = visibleIndex(index, ctx.access, { ds: ctx.ds, perspective })
    const cacheable = c.req.method === 'GET' && anonymous && perspective === 'published'
    return { ctx, perspective, index, previous: perspective === 'published' ? app.routes.previous(ctx.project, ctx.ds) : undefined, cacheable,
      redirects: app.redirects.lookup(ctx.project.id, ctx.ds.id) } // TES-248: managed redirects apply to drafts previews too
  }
  /** ETag over content version, routing settings, schema version and the request; `304` when unchanged. */
  const cache = (c: Context<Env>, r: ReturnType<typeof reader>, extra?: unknown): Response | null => {
    c.header('Vary', 'Authorization')
    if (!r.cacheable) { c.header('Cache-Control', PRIVATE_CACHE_CONTROL); return null }
    const { ctx } = r
    const key = createHash('sha1').update(JSON.stringify([c.req.path, c.req.query(), routingStamp(ctx.project.settings), app.schemas.get(ctx.project.id).version, app.redirects.stamp(ctx.project.id, ctx.ds.id), extra ?? null])).digest('hex').slice(0, 16)
    const etag = `W/"${app.admin.contentVersion(ctx.ds.id)}-${key}"`
    c.header('ETag', etag)
    c.header('Cache-Control', publicCacheControl(ctx.project.settings)) // WS-M: settings.cache / env defaults, with s-maxage
    const tags = [projectTag(ctx.project.id), datasetTag(ctx.project.id, ctx.ds.name), projectScoped(ctx.project.id, 'routes'), projectScoped(ctx.project.id, 'redirects')]
    c.header('Cache-Tag', tags.join(','))
    c.header('Surrogate-Key', tags.join(' '))
    return c.req.header('if-none-match') === etag ? c.body(null, 304) : null
  }
  const num = (v: string | undefined) => (v !== undefined && /^\d+$/.test(v) ? Number(v) : undefined)

  p.get('/routes/:dataset/resolve', (c) => {
    const r = reader(c)
    const path = c.req.query('path')
    if (!path) throw badRequest('path is required, e.g. ?path=/sk/clanky/ahoj&host=example.sk')
    return cache(c, r) ?? c.json(resolve(r.index, { path, host: c.req.query('host'), site: c.req.query('site'), lang: c.req.query('lang') }, r.previous, r.redirects))
  })
  p.get('/routes/:dataset/doc/:id', (c) => {
    const r = reader(c)
    return cache(c, r) ?? c.json(docUrls(r.index, c.req.param('id'), c.req.query('site')))
  })
  p.post('/routes/:dataset/urls', { reads: true }, async (c) => {
    const r = reader(c)
    c.header('Cache-Control', 'private, no-store')
    const b = await body(c)
    if (!Array.isArray(b.ids) || b.ids.some((x: unknown) => typeof x !== 'string')) throw badRequest('Body must be { "ids": ["<document id>"], "lang"?: "sk", "site"?: "main" }')
    if (b.ids.length > 500) throw new SepareError(413, 'too_large', 'At most 500 ids per request')
    return c.json({ urls: urlsFor(r.index, b.ids, b.lang, b.site) })
  })
  p.get('/routes/:dataset/list', (c) => {
    const r = reader(c)
    const q = c.req.query()
    return cache(c, r) ?? c.json(listRoutes(r.index, { site: q.site, lang: q.lang, type: q.type, offset: queryInt(q.offset, { def: 0, min: 0, name: 'offset' }), limit: queryInt(q.limit, { def: 1000, max: 10_000 }) }))
  })
  // 0.18: sitemaps run through the plugins' `sitemap` hooks (the built-in SEO plugin applies SEO › Sitemap settings:
  // excluded types and documents, noindex, priority/changefreq, images, page size). Plugin settings are part of the ETag.
  // 0.98: one computation per input (the memo below) serves every file of the index, the JSON form and the page list.
  /**
   * The plugin settings in a sitemap's ETag and memo key, with the plugins enabled (their hooks run). Owner
   * (2026-11-23): per-site values (each plugin's `sites` option) count only for their own site, so changing one site's
   * sitemap settings leaves the other sites' sitemaps cached.
   */
  const pluginStamp = (r: ReturnType<typeof reader>, site: string) => {
    const all = r.ctx.project.settings.plugins
    const enabled = app.plugins.enabledFor(r.ctx.project).map((lp) => `${lp.name}@${lp.version}`)
    if (!isObj(all)) return [enabled, null]
    return [enabled, Object.fromEntries(Object.entries(all).map(([name, v]) => {
      const options = isObj(v) && isObj(v.options) ? v.options : null
      if (!options || !Array.isArray(options[SITES_OPTION])) return [name, v]
      const { [SITES_OPTION]: list, ...rest } = options
      const own = (list as unknown[]).filter((e) => isObj(e) && e.site === site)
      return [name, { ...v, options: own.length ? { ...rest, [SITES_OPTION]: own } : rest }]
    }))]
  }
  /**
   * What a sitemap request is for: the site (`?site=`, else the default site), its origins, the origin of `?host=`
   * (only a host of the site counts; any other is ignored, so the answer is the whole site's) and `?origin=` (used only
   * when the site has no URL).
   */
  const sitemapScope = (c: Context<Env>, r: ReturnType<typeof reader>) => {
    const cfg = r.index.configs.get(c.req.query('site') ?? '') ?? r.index.config()
    const site = cfg?.site ?? ''
    const origins = [...new Set([cfg?.primaryOrigin ?? '', ...(cfg?.languages ?? []).map((l) => l.origin)].filter(Boolean))]
    const host = (c.req.query('host') ?? '').trim().toLowerCase()
    const hostOrigin = host && /^[a-z0-9.-]+(:\d+)?$/.test(host) ? origins.find((o) => matchHost(o, host)) ?? '' : ''
    let fallback = ''
    const raw = c.req.query('origin')
    if (raw && !cfg?.primaryOrigin) { try { const u = new URL(raw); if (u.protocol === 'http:' || u.protocol === 'https:') fallback = u.origin } catch { /* ignored */ } }
    return { site, origins: fallback ? [...origins, fallback] : origins, hostOrigin, fallback, origin: hostOrigin || cfg?.primaryOrigin || fallback }
  }
  type Scope = ReturnType<typeof sitemapScope>
  /** What a principal-specific answer depends on: callers with one scope share entries, anonymous callers share theirs. */
  const accessKey = (r: ReturnType<typeof reader>) => {
    const a = r.ctx.access
    if (a.principal.kind === 'anonymous') return 'anonymous'
    const p = a.principal as { kind: string; user?: { id: string }; token?: { id: string }; credential?: { id: string } }
    return stampKey(p.kind, p.user?.id ?? p.token?.id ?? '', p.credential?.id ?? '', [...a.perms].sort(), a.datasets, a.types, a.userTypes ?? null, a.extraTypes ?? null)
  }
  /** The whole site's entries after the plugin hooks, with the XML size of each (the input of every file). */
  interface SitemapBase { entries: SitemapEntry[]; sizes: Uint32Array; pageSize: number; servedFrom: ServedFrom; bytes: number }
  /** One host's view of it: the entries and their files (page boundaries computed once). */
  interface SitemapView { entries: SitemapEntry[]; files: SitemapFile[]; pageSize: number; servedFrom: ServedFrom; bytes: number; /** memo key (published only) */ key?: string }
  // A constant budget: sites up to ~50,000 URLs (25 MB of XML) stay in memory; a larger one is computed per request.
  // A view's bytes count its references only (the entries are the base's); a rendered file counts its XML.
  const sitemapMemo = new ComputedCache<SitemapBase | SitemapView | { body: Uint8Array; bytes: number }>({ maxEntries: 64, maxBytes: 64 * 1024 * 1024, maxEntryBytes: 48 * 1024 * 1024, sizeOf: (v) => v.bytes })
  const computeBase = async (r: ReturnType<typeof reader>, scope: Scope): Promise<SitemapBase> => {
    const rows = sitemapRows(r.index, { site: scope.site, fallbackOrigin: scope.fallback || undefined })
    const out = await app.plugins.sitemap(r.ctx, scope.site, rows)
    const entries = withArchiveLastmod(out.entries).map(publicEntry)
    const sizes = Uint32Array.from(entries, sitemapEntryBytes)
    let bytes = 1024
    for (const b of sizes) bytes += b
    return { entries, sizes, pageSize: sitemapPageSize(out.pageSize ?? SITEMAP_LIMIT), servedFrom: out.servedFrom ?? 'website', bytes }
  }
  const viewOf = (base: SitemapBase, hostOrigin: string, key?: string): SitemapView => {
    const keep = hostOrigin ? onOrigin(base.entries, hostOrigin) : null
    const entries = keep ? keep.map((i) => base.entries[i]) : base.entries
    const sizes = keep ? Uint32Array.from(keep, (i) => base.sizes[i]) : base.sizes
    return { entries, files: sitemapFiles(entries, { pageSize: base.pageSize, sizes }), pageSize: base.pageSize, servedFrom: base.servedFrom, bytes: 1024 + 8 * entries.length, ...(key ? { key } : {}) }
  }
  /**
   * The sitemap of a request. Published answers are memoized by every input of the ETag (content version, routing
   * settings, schema version, redirects, plugin settings and enabled plugins) plus the site, origin and caller, once
   * for the site and once per host; the drafts perspective is computed each time (draft edits keep the content version).
   */
  const sitemapOf = async (r: ReturnType<typeof reader>, scope: Scope): Promise<SitemapView> => {
    if (r.perspective !== 'published') return viewOf(await computeBase(r, scope), scope.hostOrigin)
    const { ctx } = r
    const key = stampKey('sitemap', ctx.project.id, ctx.ds.id, app.admin.contentVersion(ctx.ds.id), routingStamp(ctx.project.settings), app.schemas.get(ctx.project.id).version,
      app.redirects.stamp(ctx.project.id, ctx.ds.id), pluginStamp(r, scope.site), scope.site, scope.fallback, accessKey(r))
    const base = () => sitemapMemo.get(key, () => computeBase(r, scope)) as Promise<SitemapBase>
    const viewKey = `${key}:${scope.hostOrigin}`
    return sitemapMemo.get(viewKey, async () => viewOf(await base(), scope.hostOrigin, viewKey)) as Promise<SitemapView>
  }
  /** `?base=`: where the website serves the files of an index (`/sitemap` → `/sitemap/<n>.xml`, or a `{page}` pattern). */
  const sitemapBase = (c: Context<Env>, scope: Scope): SitemapBaseParam | undefined => {
    const raw = c.req.query('base')
    if (!raw) return undefined
    const b = parseSitemapBase(raw, scope.hostOrigin ? [scope.hostOrigin] : scope.origins)
    if (typeof b === 'string') {
      throw new SepareError(400, 'invalid_sitemap_base', `Invalid ?base=: ${b}`, { hint: 'Pass the path the website serves the files at: ?base=/sitemap for /sitemap/1.xml (Next generateSitemaps), ?base=/sitemaps/{page}.xml, or an absolute URL on the site' })
    }
    return b
  }
  /** The sitemap URL to submit and the URL of page n: on the website, or on Separe when Separe serves the site's sitemap. */
  const sitemapUrls = (c: Context<Env>, scope: Scope, view: SitemapView, base?: SitemapBaseParam) => {
    const q = new URLSearchParams()
    if (scope.site) q.set('site', scope.site)
    if (scope.hostOrigin) q.set('host', new URL(scope.hostOrigin).host)
    if (scope.fallback) q.set('origin', scope.fallback)
    // TES-417: c.req.path (/p/<projectId>/v1/…), not the URL's path, which is /v1/… on a project host.
    const separe = `${app.config.publicUrl}${c.req.path.replace(/\/sitemap(\.xml|\/pages)?$/, '/sitemap.xml')}${q.size ? `?${q}` : ''}`
    return {
      sitemap: servedUrl(view.servedFrom, { website: scope.origin ? `${scope.origin}/sitemap.xml` : null, separe }),
      page: (n: number) => pageUrlOf(n, { servedFrom: view.servedFrom, origin: scope.origin, base, separe }),
    }
  }
  /** `?page=n` of the sitemap index; TES-532: a page past the last is 404 (an empty sitemap still has page 1). */
  const sitemapPage = (c: Context<Env>, view: SitemapView): number | undefined => {
    const page = num(c.req.query('page'))
    const pages = view.files.length
    if (page && page > pages) {
      throw new SepareError(404, 'not_found', `Sitemap page ${page} does not exist`, { hint: `The sitemap has ${pages} page${pages === 1 ? '' : 's'} (files of at most ${view.pageSize} URLs); …/sitemap/pages lists them` })
    }
    return page || undefined
  }
  const sitemapRequest = (c: Context<Env>) => {
    const r = reader(c)
    const scope = sitemapScope(c, r)
    return { r, scope, base: sitemapBase(c, scope), hit: cache(c, r, pluginStamp(r, scope.site)) }
  }
  const XML = { 'content-type': 'application/xml; charset=utf-8' }
  p.get('/routes/:dataset/sitemap.xml', { fromAnywhere: true }, async (c) => {
    const { r, scope, base, hit } = sitemapRequest(c)
    if (hit) return hit
    const view = await sitemapOf(r, scope)
    const page = sitemapPage(c, view)
    if (!page && view.files.length > 1) {
      const urls = sitemapUrls(c, scope, view, base)
      return c.body(sitemapIndexXml(view.files.map((f) => ({ url: urls.page(f.page), lastModified: f.lastModified }))), 200, XML)
    }
    const f = view.files[(page ?? 1) - 1]
    const render = () => sitemapUrlsetXml(view.entries.slice(f.start, f.end))
    // A file of a published sitemap is rendered once (crawlers fetch every file after each change), and kept as its
    // UTF-8 bytes (TES-739): a file of 50,000 URLs is megabytes, and encoding it on every request was most of the work.
    if (!view.key) return c.body(render(), 200, XML)
    const file = await sitemapMemo.get(`${view.key}:xml:${f.page}`, () => { const body = Buffer.from(render(), 'utf8'); return { body, bytes: body.length } }) as { body: Uint8Array }
    return c.body(file.body as Uint8Array<ArrayBuffer>, 200, XML)
  })
  // The JSON form (Next MetadataRoute.Sitemap) is one file: `?page=n`, else the first. `Separe-Sitemap-Pages` says how
  // many files there are; a website with more than one uses generateSitemaps with …/sitemap/pages.
  p.get('/routes/:dataset/sitemap', async (c) => {
    const { r, scope, hit } = sitemapRequest(c)
    if (hit) return hit
    const view = await sitemapOf(r, scope)
    const f = view.files[(sitemapPage(c, view) ?? 1) - 1]
    c.header('Separe-Sitemap-Pages', String(view.files.length))
    return c.json(view.entries.slice(f.start, f.end))
  })
  // 0.98: the files of a site's sitemap, public like the sitemap itself (generateSitemaps needs no token).
  p.get('/routes/:dataset/sitemap/pages', async (c) => {
    const { r, scope, base, hit } = sitemapRequest(c)
    if (hit) return hit
    const view = await sitemapOf(r, scope)
    const urls = sitemapUrls(c, scope, view, base)
    return c.json({
      site: scope.site, host: scope.hostOrigin ? new URL(scope.hostOrigin).host : null, servedFrom: view.servedFrom, url: urls.sitemap,
      total: view.entries.length, pageSize: view.pageSize, pages: view.files.length, index: view.files.length > 1,
      files: view.files.map((f) => ({ page: f.page, url: urls.page(f.page), urls: f.end - f.start, ...(f.lastModified ? { lastModified: f.lastModified } : {}) })),
    })
  })
  p.get('/routes/:dataset/config', (c) => {
    const r = reader(c)
    const site = c.req.query('site')
    const configs = [...r.index.configs.values()].filter((x) => !site || x.site === site).map((x) => snapshotConfig(app, r.ctx, x))
    if (site && !configs.length) {
      const ids = [...r.index.configs.keys()].filter(Boolean)
      throw new SepareError(404, 'not_found', `Unknown site "${site}"`, { hint: ids.length ? `Sites: ${ids.join(', ')}; leave out ?site= for all of them` : 'The project has no sites: leave out ?site=' })
    }
    return cache(c, r) ?? c.json({ version: 1, defaultSite: configs[0]?.site ?? '', sites: configs })
  })

}
