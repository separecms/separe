// 0.99 (TES-557): the feeds of a site and their items, over the route index (pure over its inputs; the routes memoize).
//   feedCatalog()   every feed of a site: per language the site-wide feed, a feed per switched-on type (under the
//                   type's archive path), per taxonomy term and per author (under their page), with website and
//                   Separe URLs, and a lookup by website path (`/sk/blog/feed.xml`)
//   feedSelection() the items of one site and language, newest published first, by type and by referenced term or
//                   author: one pass over the route index's current rows (never fallback rows) per content change
//   feedModel()     one feed's model (the newest N items mapped to title, link, dates, authors, categories, image,
//                   summary and, for full-text feeds, the HTML), rendered by src/feeds/render.ts
import type { DatasetView, Doc } from '../query/evaluate.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import type { TypeDef } from '../schema/types.ts'
import type { RouteIndex, RouteRow, RoutingConfig, ResolvedLanguage } from '../i18n/permalinks.ts'
import { hasPrefix, patternFor, permalinkBase, queryParamOf, queryValue } from '../i18n/permalinks.ts'
import { matchHost, urlsFor } from '../i18n/resolver.ts'
import { servedUrl } from '../i18n/sitemap.ts'
import { termIndex, ancestorIds, localeValue } from '../taxonomy/hierarchy.ts'
import { imageUrl } from '../query/image-url.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { FEED_EXT, FEED_FORMATS, itemAuthorIds, targetTypes, type FeedFormat, type SiteFeedConfig, type TypeFeedState } from './config.ts'
import { feedHtml, plainText, shorten, type HtmlContext, type ImageInfo } from './html.ts'
import type { FeedItemModel, FeedModel } from './render.ts'

export type FeedScope = 'site' | 'type' | 'term' | 'author'

export interface FeedSpec {
  /** `site:<lang>`, `type:<type>:<lang>`, `term:<id>:<lang>` or `author:<id>:<lang>`. */
  key: string
  scope: FeedScope
  site: string
  lang: string
  /** BCP 47 tag of the language. */
  tag: string
  /** A type feed: its type. A term or author feed: the type of the term or author document. */
  type?: string
  /** A term or author feed: the document's id. */
  ref?: string
  /** The types of the items. */
  itemTypes: string[]
  /** The language's own origin ('' = the site's primary origin), for the path lookup. */
  originKey: string
  /** The absolute origin of the website ('' when the site has no URL). */
  origin: string
  /** The website path without the extension: `/blog/feed`, `/sk/feed`. */
  path: string
  /** `?lang=sk` for strategy `query`, else ''. */
  query: string
  homeUrl: string
  title: string
  description?: string
  limit: number
  fullContent: boolean
}

export interface FeedCatalog {
  site: string
  config: SiteFeedConfig
  feeds: FeedSpec[]
  byKey: Map<string, FeedSpec>
  /** `originKey\0path` → feed (the path without extension, the query's language for strategy `query`). */
  byPath: Map<string, FeedSpec>
  /** The website URL of a feed in a format, or null when the site has no URL. */
  websiteUrl(f: FeedSpec, format: FeedFormat): string | null
  /** Separe's route for a feed in a format. */
  separeUrl(f: FeedSpec, format: FeedFormat): string
  /** The self link: the website URL unless Separe serves the site's feeds (or the site has no URL). */
  selfUrl(f: FeedSpec, format: FeedFormat): string
}

export interface CatalogInput {
  config: SiteFeedConfig
  index: RouteIndex
  schema: SchemaIndex
  /** The public published view (names and titles of terms and authors). */
  view: DatasetView
  /** The site's name, else the project's (default feed titles). */
  siteTitle: string
  /** `<public URL>/p/<project>/v1/feeds/<dataset>`: Separe's routes. */
  separeBase: string
  /** The origin to use when the site has no URL (the website passes `?origin=`). */
  fallbackOrigin?: string
}

const FILE = 'feed'

/** Language root + `base` + `/feed` on the language's origin, with `?lang=` for strategy `query`. */
function placeFeed(cfg: RoutingConfig, lang: ResolvedLanguage, base: string): { originKey: string; path: string; query: string } {
  const prefix = hasPrefix(cfg, lang) ? `/${lang.prefix}` : ''
  const path = (`${prefix}${base}/${FILE}`).replace(/\/{2,}/g, '/')
  const q = queryValue(cfg, lang)
  return { originKey: lang.origin, path, query: q ? `?${queryParamOf(cfg)}=${q}` : '' }
}

/** A page's path (`/topics/nextjs`, `/topics/nextjs/`, `/x?lang=sk`) + `/feed`. */
function underPage(rowPath: string): { path: string; query: string } {
  const [p, q] = rowPath.split('?')
  return { path: `${p.replace(/\/+$/, '')}/${FILE}`.replace(/\/{2,}/g, '/'), query: q ? `?${q}` : '' }
}

const docTitle = (d: Doc | undefined, lang: string, def: string): string => {
  if (!d) return ''
  for (const k of ['title', 'name', 'heading']) {
    const v = localeValue(d[k], lang, def)
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

export function feedCatalog(input: CatalogInput): FeedCatalog {
  const { config, index, schema, view } = input
  const cfg = index.configs.get(config.site) ?? index.config()
  const feeds: FeedSpec[] = []
  const on = config.enabled ? config.types.filter((t) => t.enabled) : []
  const primary = cfg?.primaryOrigin || input.fallbackOrigin || ''
  const originOf = (key: string) => key || primary
  if (cfg && on.length) {
    const itemTypes = on.map((t) => t.type)
    const termTypes = config.terms ? new Set(on.flatMap((t) => targetTypes(schema.get(t.type)!, t.fields.categories))) : new Set<string>()
    const authorTypes = config.authors ? new Set(on.flatMap((t) => targetTypes(schema.get(t.type)!, t.fields.authors))) : new Set<string>()
    const archives = new Map<string, RouteRow>()
    for (const r of index.rows) if (r.kind === 'archive' && r.site === cfg.site) archives.set(`${r.type}\u0000${r.lang}`, r)
    for (const lang of cfg.languages) {
      const root = placeFeed(cfg, lang, '')
      const rootHome = `${originOf(lang.origin)}${hasPrefix(cfg, lang) ? `/${lang.prefix}` : '/'}${root.query}`
      const base = { site: config.site, lang: lang.id, tag: lang.tag, limit: config.limit, fullContent: config.fullContent }
      if (config.siteFeed) {
        feeds.push({ ...base, key: `site:${lang.id}`, scope: 'site', itemTypes, ...root, origin: originOf(lang.origin), homeUrl: rootHome, title: config.title ?? input.siteTitle, ...(config.description ? { description: config.description } : {}) })
      }
      for (const t of on) {
        const p = cfg.permalinks[t.type]
        const archiveBase = p ? permalinkBase(patternFor(p, lang.id)) : ''
        const placed = placeFeed(cfg, lang, archiveBase || `/${t.type}`)
        const archive = archives.get(`${t.type}\u0000${lang.id}`)
        feeds.push({ ...base, key: `type:${t.type}:${lang.id}`, scope: 'type', type: t.type, itemTypes: [t.type], ...placed, origin: originOf(lang.origin),
          homeUrl: archive ? `${originOf(archive.origin)}${archive.path}` : rootHome,
          title: t.title ?? `${t.typeTitle} – ${config.title ?? input.siteTitle}`, ...(t.description ? { description: t.description } : {}),
          limit: t.limit, fullContent: t.fullContent })
      }
      if (!termTypes.size && !authorTypes.size) continue
      for (const r of index.rows) {
        if (r.kind !== 'current' || r.lang !== lang.id || r.site !== cfg.site) continue
        const scope: FeedScope | null = termTypes.has(r.type) ? 'term' : authorTypes.has(r.type) ? 'author' : null
        if (!scope) continue
        const placed = underPage(r.path)
        const name = docTitle(view.byId(r.docId), lang.id, cfg.defaultLanguage) || r.docId
        feeds.push({ ...base, key: `${scope}:${r.docId}:${lang.id}`, scope, type: r.type, ref: r.docId, itemTypes, originKey: r.origin, ...placed, origin: originOf(r.origin),
          homeUrl: `${originOf(r.origin)}${r.path}`, title: `${name} – ${config.title ?? input.siteTitle}` })
      }
    }
  }
  const byKey = new Map(feeds.map((f) => [f.key, f]))
  const byPath = new Map<string, FeedSpec>()
  for (const f of feeds) {
    const k = pathKey(f.originKey, f.path, f.query)
    if (!byPath.has(k)) byPath.set(k, f)
  }
  const websiteUrl = (f: FeedSpec, format: FeedFormat) => (f.origin ? `${f.origin}${f.path}.${FEED_EXT[format]}${f.query}` : null)
  const separeUrl = (f: FeedSpec, format: FeedFormat) => {
    const q = new URLSearchParams()
    if (f.site) q.set('site', f.site)
    q.set('lang', f.lang)
    if (f.scope === 'type') q.set('type', f.type!)
    if (f.scope === 'term') q.set('term', f.ref!)
    if (f.scope === 'author') q.set('author', f.ref!)
    return `${input.separeBase}/${FILE}.${FEED_EXT[format]}?${q}`
  }
  return { site: config.site, config, feeds, byKey, byPath, websiteUrl, separeUrl,
    selfUrl: (f, format) => servedUrl(config.servedFrom, { website: websiteUrl(f, format), separe: separeUrl(f, format) }) }
}

const pathKey = (originKey: string, path: string, query: string) => `${originKey.toLowerCase()}\u0000${path.toLowerCase()}\u0000${query}`

/**
 * The feed a website path names (`/sk/blog/feed.xml` on `host`), with its format; null when no feed lives there.
 * `path` may carry the query string of strategy `query` (`/feed.xml?lang=sk`).
 */
export function feedAtPath(catalog: FeedCatalog, index: RouteIndex, rawPath: string, host?: string | null): { feed: FeedSpec; format: FeedFormat } | null {
  const [p, q] = rawPath.split('?')
  const m = /^(.*)\.([a-z]+)$/.exec(p)
  if (!m) return null
  const format = FEED_FORMATS.find((f) => FEED_EXT[f] === m[2])
  if (!format) return null
  const cfg = index.configs.get(catalog.site) ?? index.config()
  const h = (host ?? '').trim().toLowerCase()
  const originKey = h && cfg ? cfg.languages.find((l) => l.origin && matchHost(l.origin, h))?.origin ?? '' : ''
  let query = ''
  if (q && cfg?.routing.strategy === 'query') {
    const v = new URLSearchParams(q).get(queryParamOf(cfg))
    if (v) query = `?${queryParamOf(cfg)}=${v}`
  }
  const feed = catalog.byPath.get(pathKey(originKey, m[1].replace(/\/+$/, '') || '/', query))
  return feed ? { feed, format } : null
}

// ------------------------------------------------------------------------------------------------ items

export interface SelectionEntry { docId: string; type: string; row: RouteRow; published: number }
export interface FeedSelection {
  /** Newest published first, every switched-on type. */
  all: SelectionEntry[]
  byType: Map<string, SelectionEntry[]>
  /** Term or author id → its items (a parent term also holds its child terms' items), newest first. */
  byRef: Map<string, SelectionEntry[]>
}

const at = (doc: Obj, path: string): unknown => path.split('.').reduce<unknown>((v, k) => (isObj(v) ? v[k] : undefined), doc)

/** The value of a top-level field (or dotted path) in `lang`: a localized field's own language only. */
function fieldValue(doc: Doc, def: TypeDef | undefined, path: string | undefined, lang: string): unknown {
  if (!path) return undefined
  const top = path.split('.')[0]
  const f = def?.fields?.find((x) => x?.name === top)
  let v = at(doc, path)
  if (f?.localized && path === top) v = isObj(v) ? v[lang] : undefined
  else if (isObj(v) && !('_type' in v) && typeof v[lang] !== 'undefined' && path !== top) v = v[lang]
  return v
}

const timeOf = (v: unknown, dateOnly = false): number => {
  if (typeof v !== 'string' || !v) return NaN
  return Date.parse(dateOnly || /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v.slice(0, 10)}T00:00:00Z` : v)
}

/** The published time of an item: its type's published date field, else `_createdAt`. */
function publishedOf(doc: Doc, t: TypeFeedState): number {
  const v = t.fields.published ? timeOf(doc[t.fields.published]) : NaN
  return Number.isFinite(v) ? v : timeOf(doc._createdAt) || 0
}

/** Reference ids in a field value (a reference or an array of references). */
function refsIn(v: unknown): string[] {
  if (isObj(v) && typeof v._ref === 'string') return [v._ref.replace(/^drafts\./, '')]
  if (Array.isArray(v)) return v.flatMap((x) => (isObj(x) && typeof x._ref === 'string' ? [x._ref.replace(/^drafts\./, '')] : []))
  return []
}

const newestFirst = (a: SelectionEntry, b: SelectionEntry) => b.published - a.published || (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0)

/**
 * The items of a site and language: the current rows (never fallback rows: an item exists in its own language) of the
 * switched-on types, each once, sorted by published date. `terms`/`authors`: also index the items by the terms and
 * authors they reference (with parent terms of hierarchical taxonomies).
 */
export function feedSelection(o: { config: SiteFeedConfig; index: RouteIndex; view: DatasetView; schema: SchemaIndex; lang: string }): FeedSelection {
  const on = new Map(o.config.types.filter((t) => t.enabled).map((t) => [t.type, t]))
  const all: SelectionEntry[] = []
  const byType = new Map<string, SelectionEntry[]>()
  const byRef = new Map<string, SelectionEntry[]>()
  const seen = new Set<string>()
  const site = (o.index.configs.get(o.config.site) ?? o.index.config())?.site ?? ''
  const taxonomies = new Set(o.schema.taxonomies().map((t) => t.name))
  for (const r of o.index.rows) {
    if (r.kind !== 'current' || r.lang !== o.lang || r.site !== site) continue
    const t = on.get(r.type)
    if (!t || seen.has(r.docId)) continue
    const doc = o.view.byId(r.docId)
    if (!doc) continue // private or not public: the index has public documents only, the view agrees
    seen.add(r.docId)
    const e: SelectionEntry = { docId: r.docId, type: r.type, row: r, published: publishedOf(doc, t) }
    all.push(e)
    let list = byType.get(r.type)
    if (!list) byType.set(r.type, (list = []))
    list.push(e)
    if (!o.config.terms && !o.config.authors) continue
    const refs = new Set<string>()
    if (o.config.authors) for (const id of itemAuthorIds(doc, o.schema.get(r.type), t.fields)) refs.add(id) // TES-569: every author of the byline
    if (o.config.terms) {
      for (const f of t.fields.categories) {
        for (const id of refsIn(doc[f])) {
          refs.add(id)
          const term = o.view.byId(id)
          if (term && taxonomies.has(term._type)) for (const a of ancestorIds(termIndex(o.view, term._type), id)) refs.add(a)
        }
      }
    }
    for (const id of refs) {
      let l = byRef.get(id)
      if (!l) byRef.set(id, (l = []))
      l.push(e)
    }
  }
  all.sort(newestFirst)
  for (const l of byType.values()) l.sort(newestFirst)
  for (const l of byRef.values()) l.sort(newestFirst)
  return { all, byType, byRef }
}

/** The items of one feed (at most its limit). */
export function feedEntries(sel: FeedSelection, f: FeedSpec): SelectionEntry[] {
  const list = f.scope === 'site' ? sel.all : f.scope === 'type' ? sel.byType.get(f.type!) ?? [] : sel.byRef.get(f.ref!) ?? []
  return list.slice(0, f.limit)
}

export interface ModelInput {
  catalog: FeedCatalog
  feed: FeedSpec
  entries: SelectionEntry[]
  index: RouteIndex
  view: DatasetView
  schema: SchemaIndex
  /** Stable ids: `urn:separe:<project>:…`. */
  projectId: string
  /** Separe's public URL (relative asset URLs). */
  publicUrl: string
  version: string
  ttl: number
  icon?: string
}

const absoluteAsset = (url: string, publicUrl: string) => (/^https?:\/\//i.test(url) ? url : `${publicUrl.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`)

/** The fraction cut from each side: the value's own crop, else (no own crop or hotspot) the media library's default. */
function cropOf(v: Obj, asset: Obj): { top: number; bottom: number; left: number; right: number } | null {
  const c = isObj(v.crop) ? v.crop : !isObj(v.hotspot) && isObj(asset.crop) ? asset.crop : null
  if (!c) return null
  const n = (k: string) => (typeof c[k] === 'number' && Number.isFinite(c[k]) ? Math.min(1, Math.max(0, c[k] as number)) : 0)
  const out = { top: n('top'), bottom: n('bottom'), left: n('left'), right: n('right') }
  return out.top + out.bottom + out.left + out.right > 0 && out.top + out.bottom < 1 && out.left + out.right < 1 ? out : null
}

/**
 * The image of a value (`{ asset: { _ref } }`, also a gallery image): the asset's URL (or a width-limited one), type,
 * size and dimensions. TES-685: an image with a crop (its own, else the media library's) gets the cropped URL and size.
 */
export function imageOf(v: unknown, view: DatasetView, publicUrl: string, width?: number): ImageInfo | null {
  if (!isObj(v) || !isObj(v.asset) || typeof v.asset._ref !== 'string') return null
  const asset = view.byId(v.asset._ref) as Obj | undefined
  if (!asset || typeof asset.url !== 'string') return null
  const dims = isObj(asset.metadata) && isObj(asset.metadata.dimensions) ? asset.metadata.dimensions as { width?: number; height?: number } : {}
  const alt = typeof v.alt === 'string' && v.alt ? v.alt : typeof asset.altText === 'string' ? asset.altText : undefined
  const crop = dims.width && dims.height ? cropOf(v, asset) : null
  // The size after the crop (the whole image without one).
  const cw = dims.width ? Math.round(dims.width * (1 - (crop ? crop.left + crop.right : 0))) : undefined
  const ch = dims.height ? Math.round(dims.height * (1 - (crop ? crop.top + crop.bottom : 0))) : undefined
  const scale = !!(width && cw && cw > width)
  if (scale || crop) {
    let u: string | null = null
    try { u = imageUrl(v, scale ? { w: width } : {}, view) } catch { u = null }
    if (u) return scale
      ? { url: absoluteAsset(u, publicUrl), alt, width, height: ch && cw ? Math.round(ch * width! / cw) : undefined }
      : { url: absoluteAsset(u, publicUrl), alt, width: cw, height: ch }
  }
  return { url: absoluteAsset(asset.url, publicUrl), alt, type: typeof asset.mimeType === 'string' ? asset.mimeType : undefined, length: typeof asset.size === 'number' ? asset.size : undefined, width: dims.width, height: dims.height }
}

export function feedModel(m: ModelInput): FeedModel {
  const { feed, catalog, view, index, schema } = m
  const cfg = index.configs.get(catalog.site) ?? index.config()
  const def = cfg?.defaultLanguage ?? feed.lang
  const states = new Map(catalog.config.types.map((t) => [t.type, t]))
  const link = (id: string): { url: string; title: string } | null => {
    const u = urlsFor(index, [id], feed.lang, catalog.site)[id]
    if (!u) return null
    const url = /^https?:/i.test(u.url) ? u.url : feed.origin ? feed.origin + u.url : ''
    if (!url) return null
    return { url, title: docTitle(view.byId(id), feed.lang, def) || url }
  }
  // An author without a page of their own: the first `url` field of their document (a website or a profile), if set.
  const ownUrl = (a: Doc | undefined): string | undefined => {
    const adef = a ? schema.get(String(a._type)) : undefined
    for (const f of adef?.fields ?? []) {
      if (f?.type !== 'url') continue
      const v = fieldValue(a!, adef, f.name, feed.lang)
      if (typeof v === 'string' && /^https?:\/\/[^\s]+$/i.test(v.trim())) return v.trim()
    }
    return undefined
  }
  const items: FeedItemModel[] = []
  for (const e of m.entries) {
    const doc = view.byId(e.docId)
    const t = states.get(e.type)
    const tdef = schema.get(e.type)
    if (!doc || !t) continue
    const rel = index.url(e.row)
    const itemUrl = /^https?:/i.test(rel) ? rel : `${feed.origin}${rel}`
    const title = plainText(fieldValue(doc, tdef, t.fields.title, feed.lang)).trim() || docTitle(doc, feed.lang, def) || e.docId
    const content = t.fields.content ? fieldValue(doc, tdef, t.fields.content, feed.lang) : undefined
    const summaryRaw = plainText(fieldValue(doc, tdef, t.fields.summary, feed.lang)).trim()
    const summary = summaryRaw ? shorten(summaryRaw, 1000) : content ? shorten(plainText(content), 300) : ''
    const ctx: HtmlContext = { link, image: (v, w) => imageOf(v, view, m.publicUrl, w), origin: feed.origin, itemUrl }
    const updatedRaw = t.fields.updated ? timeOf(doc[t.fields.updated]) : NaN
    const modified = Math.max(Number.isFinite(updatedRaw) ? updatedRaw : 0, timeOf(doc._updatedAt) || 0, e.published)
    const authors = itemAuthorIds(doc, tdef, t.fields).map((id) => { // TES-569: every author, lead author first
      const a = view.byId(id)
      const name = docTitle(a, feed.lang, def)
      const url = link(id)?.url ?? ownUrl(a)
      return name ? { name, ...(url ? { url } : {}) } : null
    }).filter((x): x is { name: string; url?: string } => !!x)
    const categories: { label: string; url?: string }[] = []
    for (const f of t.fields.categories) {
      const v = fieldValue(doc, tdef, f, feed.lang)
      if (Array.isArray(v) && v.every((x) => typeof x === 'string')) { for (const s of v as string[]) if (s.trim()) categories.push({ label: s.trim() }); continue }
      for (const id of refsIn(v)) {
        const label = docTitle(view.byId(id), feed.lang, def)
        if (label) categories.push({ label, ...(link(id) ? { url: link(id)!.url } : {}) })
      }
    }
    const image = t.fields.image ? imageOf(fieldValue(doc, tdef, t.fields.image, feed.lang), view, m.publicUrl) : null
    const html = feed.fullContent && content !== undefined ? feedHtml(content, ctx) : ''
    items.push({
      id: `urn:separe:${m.projectId}:${e.docId}${tdef?.i18n === 'document' ? '' : `:${feed.lang}`}`,
      url: itemUrl, title, ...(summary ? { summary } : {}), ...(html ? { contentHtml: html } : {}),
      published: new Date(e.published).toISOString(), modified: new Date(modified).toISOString(),
      authors: dedupe(authors, (a) => a.name), categories: dedupe(categories, (c) => c.label.toLowerCase()), ...(image ? { image } : {}),
    })
  }
  const updated = items.reduce((max, i) => (i.modified > max ? i.modified : max), '')
  return {
    id: `urn:separe:${m.projectId}:feed:${feed.site || '-'}:${feed.lang}:${feed.scope}${feed.type && feed.scope === 'type' ? `:${feed.type}` : ''}${feed.ref ? `:${feed.ref}` : ''}`,
    title: feed.title, ...(feed.description ? { description: feed.description } : {}), homeUrl: feed.homeUrl,
    self: { rss: catalog.selfUrl(feed, 'rss'), atom: catalog.selfUrl(feed, 'atom'), json: catalog.selfUrl(feed, 'json') },
    language: feed.tag, updated: updated || new Date().toISOString(), hub: catalog.config.hub, ...(m.icon ? { icon: m.icon } : {}),
    ttl: m.ttl, generator: { name: 'Separe', version: m.version, uri: 'https://separe.dev' }, items,
  }
}

function dedupe<T>(list: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>()
  return list.filter((x) => { const k = key(x); if (seen.has(k)) return false; seen.add(k); return true })
}
