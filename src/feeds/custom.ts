// 0.100 (TES-656): custom feeds at run time (definitions: src/feeds/custom-config.ts, paths: custom-paths.ts, formats:
// custom-render.ts).
//   customCatalog()   the custom feeds of a site: per language each switched-on feed, with its website path
//                     (`/feeds/<name>.<ext>` under the language's prefix or domain) and Separe's route
//   customRows()      the items of one feed: the public published documents of its type on the site and in the
//                     language (a document per language: that language's), newest published first, each field's values
//   CustomFeedService the memo (src/cache/computed.ts, keyed like the other feeds by FeedService.stamp), the preview of a
//                     definition (the feeds route's dry run), the Studio's view and the WebSub topics
import type { App } from '../server/context.ts'
import type { Dataset, Project, ProjectSettings } from '../store/types.ts'
import type { DatasetView, Doc } from '../query/evaluate.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import type { FieldDef, MemberDef } from '../schema/types.ts'
import type { RouteIndex } from '../i18n/permalinks.ts'
import { hasPrefix, queryParamOf, queryValue } from '../i18n/permalinks.ts'
import { matchHost, urlsFor } from '../i18n/resolver.ts'
import { servedUrl } from '../i18n/sitemap.ts'
import { localeValue } from '../taxonomy/hierarchy.ts'
import { imageUrl } from '../query/image-url.ts'
import { ComputedCache } from '../cache/computed.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { feedSettingsOf, resolveFields, type FeedSettings, type SiteFeedConfig } from './config.ts'
import { feeds, type FeedRequest } from './service.ts'
import { feedHtml, plainText, type HtmlContext } from './html.ts'
import { checkPath, parsePath, pathSuggestions, type PathStep } from './custom-paths.ts'
import {
  CUSTOM_DEFAULT_LIMIT, CUSTOM_FORMATS, CUSTOM_MAX_LIMIT, CUSTOM_MIME, CUSTOM_UNAVAILABLE_REASON, customFeedStates,
  type CustomFeedState, type CustomFormat,
} from './custom-config.ts'
import { renderCustomCsv, renderCustomJson, renderCustomXml, type CellValue, type RenderField, type Row } from './custom-render.ts'
import { baseOf } from '../lib/names.ts'
import { authorIds, authorsOf } from '../schema/byline.ts' // TES-569: _authors

export interface CustomFeedSpec {
  /** `custom:<name>:<lang>`. */
  key: string
  name: string
  site: string
  lang: string
  tag: string
  type: string
  title: string
  description?: string
  limit: number
  /** The language's own origin ('' = the site's primary origin), for the path lookup. */
  originKey: string
  origin: string
  /** The website path without the extension: `/feeds/products`, `/de/feeds/products`. */
  path: string
  query: string
  state: CustomFeedState
}

export interface CustomCatalog {
  site: string
  /** Every custom feed of the site, switched on or not. */
  states: CustomFeedState[]
  feeds: CustomFeedSpec[]
  byKey: Map<string, CustomFeedSpec>
  byPath: Map<string, CustomFeedSpec>
  websiteUrl(f: CustomFeedSpec, format: CustomFormat): string | null
  separeUrl(f: CustomFeedSpec, format: CustomFormat): string
  selfUrl(f: CustomFeedSpec, format: CustomFormat): string
}

const pathKey = (originKey: string, path: string, query: string) => `${originKey.toLowerCase()}\u0000${path.toLowerCase()}\u0000${query}`

export function customCatalog(o: { config: SiteFeedConfig; index: RouteIndex; schema: SchemaIndex; settings: Partial<ProjectSettings>; separeBase: string; fallbackOrigin?: string }): CustomCatalog {
  const f = feedSettingsOf(o.settings)
  const own = (f.sites ?? []).find((x) => x.site === o.config.site)
  const states = customFeedStates({ custom: f.custom, site: own?.custom, siteEnabled: o.config.enabled }, o.schema.documentTypes(), (n) => o.schema.get(n))
  const cfg = o.index.configs.get(o.config.site) ?? o.index.config()
  const feedsOut: CustomFeedSpec[] = []
  const primary = cfg?.primaryOrigin || o.fallbackOrigin || ''
  if (cfg) {
    for (const s of states) {
      if (!s.enabled) continue
      for (const lang of cfg.languages) {
        const prefix = hasPrefix(cfg, lang) ? `/${lang.prefix}` : ''
        const q = queryValue(cfg, lang)
        feedsOut.push({
          key: `custom:${s.name}:${lang.id}`, name: s.name, site: o.config.site, lang: lang.id, tag: lang.tag, type: s.type, title: s.title, ...(s.description ? { description: s.description } : {}),
          limit: s.limit, originKey: lang.origin, origin: lang.origin || primary, path: `${prefix}/feeds/${s.name}`, query: q ? `?${queryParamOf(cfg)}=${q}` : '', state: s,
        })
      }
    }
  }
  const byPath = new Map<string, CustomFeedSpec>()
  for (const x of feedsOut) { const k = pathKey(x.originKey, x.path, x.query); if (!byPath.has(k)) byPath.set(k, x) }
  const websiteUrl = (x: CustomFeedSpec, format: CustomFormat) => (x.origin ? `${x.origin}${x.path}.${format}${x.query}` : null)
  const separeUrl = (x: CustomFeedSpec, format: CustomFormat) => {
    const q = new URLSearchParams()
    if (x.site) q.set('site', x.site)
    q.set('lang', x.lang)
    return `${o.separeBase}/custom/${x.name}.${format}?${q}`
  }
  return { site: o.config.site, states, feeds: feedsOut, byKey: new Map(feedsOut.map((x) => [x.key, x])), byPath, websiteUrl, separeUrl,
    selfUrl: (x, format) => servedUrl(o.config.servedFrom, { website: websiteUrl(x, format), separe: separeUrl(x, format) }) }
}

/** The custom feed a website path names (`/feeds/products.csv`, `/de/feeds/products.xml` on `host`), or null. */
export function customAtPath(cat: CustomCatalog, index: RouteIndex, rawPath: string, host?: string | null): { feed: CustomFeedSpec; format: CustomFormat } | null {
  const [p, q] = rawPath.split('?')
  const m = /^(.*)\.([a-z]+)$/.exec(p)
  if (!m || !(CUSTOM_FORMATS as readonly string[]).includes(m[2])) return null
  const cfg = index.configs.get(cat.site) ?? index.config()
  const h = (host ?? '').trim().toLowerCase()
  const originKey = h && cfg ? cfg.languages.find((l) => l.origin && matchHost(l.origin, h))?.origin ?? '' : ''
  let query = ''
  if (q && cfg?.routing.strategy === 'query') {
    const v = new URLSearchParams(q).get(queryParamOf(cfg))
    if (v) query = `?${queryParamOf(cfg)}=${v}`
  }
  const feed = cat.byPath.get(pathKey(originKey, m[1], query))
  return feed ? { feed, format: m[2] as CustomFormat } : null
}

// ------------------------------------------------------------------------------------------------ items

type Def = FieldDef | MemberDef
interface Ctx { schema: SchemaIndex; view: DatasetView; index: RouteIndex; site: string; lang: string; defaultLang: string; origin: string; publicUrl: string }

const timeOf = (v: unknown): number => (typeof v === 'string' && v ? Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00Z` : v) : NaN)
const iso = (t: number) => (Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : '')
const absolute = (url: string, publicUrl: string) => (/^https?:\/\//i.test(url) ? url : `${publicUrl.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`)

function docTitle(d: Doc | undefined, c: Ctx): string {
  if (!d) return ''
  for (const k of ['title', 'name', 'heading', 'label']) {
    const v = localeValue(d[k], c.lang, c.defaultLang)
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return ''
}

function urlOf(id: string, c: Ctx): string {
  const u = urlsFor(c.index, [id], c.lang, c.site)[id]
  if (!u) return ''
  return /^https?:/i.test(u.url) ? u.url : c.origin ? c.origin + u.url : ''
}

function assetUrl(v: Obj, c: Ctx): string {
  const asset = isObj(v.asset) && typeof v.asset._ref === 'string' ? c.view.byId(v.asset._ref) as Obj | undefined : undefined
  return asset && typeof asset.url === 'string' ? absolute(asset.url, c.publicUrl) : ''
}

/** The published and modified times of a document (the type's date fields, else `_createdAt` and `_updatedAt`). */
function datesOf(d: Doc, c: Ctx, cache: Map<string, { published?: string; updated?: string }>): { published: number; modified: number } {
  let f = cache.get(d._type)
  if (!f) { const t = c.schema.get(d._type); f = t ? resolveFields(t, c.schema) : {}; cache.set(d._type, f) }
  const p = f.published ? timeOf(d[f.published]) : NaN
  const published = Number.isFinite(p) ? p : timeOf(d._createdAt) || 0
  const u = f.updated ? timeOf(d[f.updated]) : NaN
  return { published, modified: Math.max(Number.isFinite(u) ? u : 0, timeOf(d._updatedAt) || 0, published) }
}

/** The fields an object value has: its own named object type, else what its definitions say. */
function fieldsOf(v: Obj, defs: Def[], c: Ctx): FieldDef[] {
  const named = typeof v._type === 'string' ? c.schema.get(v._type) : undefined
  if (named?.type === 'object' && named.fields) return named.fields
  const out: FieldDef[] = []
  for (const d of defs) {
    if (d.fields) out.push(...d.fields)
    const t = c.schema.get(d.type)
    if (t?.type === 'object' && t.fields) out.push(...t.fields)
  }
  return out
}

/** The definition of one array member value. */
function memberDefs(f: FieldDef | undefined, m: unknown): Def[] {
  const of = (f?.of ?? []).filter(Boolean)
  if (isObj(m) && typeof m._type === 'string') {
    const hit = of.find((x) => (x.name ?? x.type) === m._type) ?? of.find((x) => x.type === m._type)
    if (hit) return [hit]
    if (typeof m._ref === 'string') return of.filter((x) => x.type === 'reference')
  }
  return of
}

const cleanObject = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(cleanObject)
  if (!isObj(v)) return v
  return Object.fromEntries(Object.entries(v).filter(([k]) => k !== '_key').map(([k, x]) => [k, cleanObject(x)]))
}

interface Compiled { name: string; multi: boolean; steps: PathStep[] | null; value?: string; html: boolean }

/** The values of one field in one document. */
function evalField(doc: Doc, f: Compiled, c: Ctx, times: Map<string, { published: number; modified: number }>, htmlCtx: (doc: Doc) => HtmlContext): CellValue[] {
  if (f.value !== undefined) return f.value ? [f.value] : []
  if (!f.steps) return []
  type Cur = { v: unknown; defs: Def[]; done?: boolean }
  let cur: Cur[] = [{ v: doc, defs: [] }]
  f.steps.forEach((s, i) => {
    const next: Cur[] = []
    for (const x of cur) {
      let owner: Doc | undefined = i === 0 ? doc : undefined
      let container: unknown = x.v
      if (s.deref) {
        const id = isObj(x.v) && typeof x.v._ref === 'string' ? baseOf(x.v._ref) : ''
        owner = id ? c.view.byId(id) : undefined // the public view: a private target is not there
        if (!owner) continue
        container = owner
      }
      if (owner && s.name === '_authors') { // TES-569: every author of the byline (authorsOf), by name
        for (const id of authorIds(authorsOf(owner, c.schema.get(owner._type)))) { const name = docTitle(c.view.byId(id), c); if (name) next.push({ v: name, defs: [], done: true }) }
        continue
      }
      if (owner && s.name.startsWith('_')) {
        const b = builtin(owner, s.name, c, owner === doc ? times.get(doc._id) : undefined)
        if (b !== '') next.push({ v: b, defs: [], done: true })
        continue
      }
      if (!isObj(container)) continue
      const fields = owner ? (c.schema.get(owner._type)?.fields ?? []) : fieldsOf(container, x.defs, c)
      const def = fields.find((y) => y?.name === s.name)
      let v = container[s.name]
      if (def?.localized && isObj(v) && !('_type' in v)) v = v[c.lang]
      if ((v === undefined || v === null || v === '') && s.name === 'alt' && isObj(container.asset)) {
        const a = typeof container.asset._ref === 'string' ? c.view.byId(container.asset._ref) as Obj | undefined : undefined
        v = typeof a?.altText === 'string' ? a.altText : undefined
      }
      if (v === undefined || v === null) continue
      if (s.array) { if (Array.isArray(v)) for (const m of v) { if (m !== null && m !== undefined) next.push({ v: m, defs: memberDefs(def, m) }) } }
      else next.push({ v, defs: def ? [def] : [] })
    }
    cur = next
  })
  const out: CellValue[] = []
  for (const x of cur) {
    const v = x.done ? x.v : leaf(x.v, x.defs, c, f.html, () => htmlCtx(doc))
    if (v === undefined || v === null || v === '') continue
    out.push(v as CellValue)
  }
  return out
}

function builtin(d: Doc, name: string, c: Ctx, t: { published: number; modified: number } | undefined): string {
  switch (name) {
    case '_id': return baseOf(d._id)
    case '_type': return d._type
    case '_url': return urlOf(baseOf(d._id), c)
    case '_lang': return c.lang
    case '_published': return t ? iso(t.published) : ''
    case '_updated': return t ? iso(t.modified) : ''
    case '_createdAt': case '_updatedAt': return typeof d[name] === 'string' ? d[name] as string : ''
    default: return ''
  }
}

/** A value as a cell: references give the target's title, images and files their URL, Portable Text its text. */
function leaf(v: unknown, defs: Def[], c: Ctx, html: boolean, htmlCtx: () => HtmlContext): unknown {
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v
  if (Array.isArray(v)) {
    if (v.some((x) => isObj(x) && x._type === 'block')) return html ? feedHtml(v, htmlCtx()) : plainText(v).trim()
    return cleanObject(v)
  }
  if (!isObj(v)) return undefined
  if (typeof v._ref === 'string') return docTitle(c.view.byId(baseOf(v._ref)), c) || undefined
  if (isObj(v.asset) && typeof v.asset._ref === 'string') return assetUrl(v, c) || undefined
  if (v._type === 'slug' || defs[0]?.type === 'slug') return typeof v.current === 'string' ? v.current : undefined
  return cleanObject(v)
}

/** The documents of a feed on a site and in a language, newest published first (at most `limit`). */
export function customDocs(state: CustomFeedState, c: Ctx, limit: number, times: Map<string, { published: number; modified: number }>): Doc[] {
  const t = c.schema.get(state.type)
  if (!t) return []
  const siteScoped = t.siteScoped === true || t.singleton === 'perSite'
  const perLanguage = t.i18n === 'document'
  const cache = new Map<string, { published?: string; updated?: string }>()
  const list: { d: Doc; p: number }[] = []
  for (const d of c.view.byType(state.type)) {
    if (d._id.startsWith('drafts.')) continue
    if (siteScoped && c.site && !(Array.isArray(d._sites) && (d._sites as string[]).includes(c.site))) continue
    if (perLanguage && ((typeof d._lang === 'string' && d._lang) || c.defaultLang) !== c.lang) continue
    const dates = datesOf(d, c, cache)
    times.set(d._id, dates)
    list.push({ d, p: dates.published })
  }
  list.sort((a, b) => b.p - a.p || (a.d._id < b.d._id ? -1 : a.d._id > b.d._id ? 1 : 0))
  return list.slice(0, limit).map((x) => x.d)
}

export interface CustomRows { fields: RenderField[]; rows: Row[]; lastModified: string | null; total: number }

/** The rows of a feed: each document's values per field. */
export function customRows(state: CustomFeedState, c: Ctx, limit = state.limit): CustomRows {
  const t = c.schema.get(state.type)
  const typeOf = (n: string) => c.schema.get(n)
  const compiled: Compiled[] = state.fields.map((f) => {
    if (typeof f.path !== 'string') return { name: f.name, multi: false, steps: null, value: f.value ?? '', html: false }
    const check = t ? checkPath(f.path, t, typeOf) : null
    const parsed = parsePath(f.path)
    return { name: f.name, multi: !!check?.ok && check.multi, steps: check?.ok && 'steps' in parsed ? parsed.steps : null, html: f.html === true }
  })
  const times = new Map<string, { published: number; modified: number }>()
  const all = customDocs(state, c, CUSTOM_MAX_LIMIT, times)
  const docs = all.slice(0, limit)
  const htmlCtx = (doc: Doc): HtmlContext => {
    const itemUrl = urlOf(baseOf(doc._id), c)
    return {
      link: (id) => { const url = urlOf(id, c); return url ? { url, title: docTitle(c.view.byId(id), c) || url } : null },
      image: (v, w) => {
        if (!isObj(v)) return null
        let url = ''
        try { url = w ? imageUrl(v, { w }, c.view) ?? '' : '' } catch { url = '' }
        url = url ? absolute(url, c.publicUrl) : assetUrl(v, c)
        return url ? { url } : null
      },
      origin: c.origin, itemUrl,
    }
  }
  let newest = 0
  const rows = docs.map((d) => {
    newest = Math.max(newest, times.get(d._id)?.modified ?? 0)
    return compiled.map((f) => evalField(d, f, c, times, htmlCtx))
  })
  return { fields: compiled.map((f) => ({ name: f.name, multi: f.multi })), rows, lastModified: newest ? new Date(newest).toISOString() : null, total: all.length }
}

export function renderCustom(state: CustomFeedState, format: CustomFormat, r: CustomRows): string {
  if (format === 'xml') return renderCustomXml(state, r.fields, r.rows)
  if (format === 'json') return renderCustomJson(r.fields, r.rows)
  return renderCustomCsv(state, r.fields, r.rows)
}

// ------------------------------------------------------------------------------------------------ the service

/** `body` is the UTF-8 bytes: exports run to megabytes, so they are encoded once, not on every request. */
export interface RenderedCustom { body: Uint8Array; bytes: number; lastModified: string | null; items: number }
type Value = { bytes: number } & ({ kind: 'catalog'; custom: CustomCatalog } | ({ kind: 'feed' } & RenderedCustom))

export class CustomFeedService {
  app: App
  // A custom feed holds up to 10,000 items: its own memo, so large exports never push the RSS feeds out. Bounded by
  // bytes; a body larger than maxEntryBytes is served but rendered again on the next miss.
  memo = new ComputedCache<Value>({ maxEntries: 512, maxBytes: 128 * 1024 * 1024, maxEntryBytes: 48 * 1024 * 1024, sizeOf: (v) => v.bytes })

  constructor(app: App) { this.app = app }

  /** The custom feeds of a site (memoized with the feeds' own stamp). */
  async catalog(r: FeedRequest) {
    const base = await feeds(this.app).catalog(r)
    const v = await this.memo.get(`${base.stamp}:custom-catalog`, () => {
      const custom = customCatalog({ config: base.catalog.config, index: base.index, schema: this.app.schemas.get(r.project.id), settings: r.project.settings,
        separeBase: `${this.app.config.publicUrl}/p/${encodeURIComponent(r.project.id)}/v1/feeds/${encodeURIComponent(r.ds.name)}`, fallbackOrigin: r.fallbackOrigin })
      return { kind: 'catalog' as const, custom, bytes: 2048 + custom.feeds.length * 600 + custom.states.length * 2000 }
    }) as Extract<Value, { kind: 'catalog' }>
    return { ...base, custom: v.custom }
  }

  #ctx(r: FeedRequest, index: RouteIndex, view: DatasetView, spec: { site: string; lang: string; origin: string }): Ctx {
    const cfg = index.configs.get(spec.site) ?? index.config()
    return { schema: this.app.schemas.get(r.project.id), view, index, site: spec.site, lang: spec.lang, defaultLang: cfg?.defaultLanguage ?? spec.lang, origin: spec.origin, publicUrl: this.app.config.publicUrl }
  }

  /** One custom feed in one format (memoized: rendered once per change). */
  async render(r: FeedRequest, spec: CustomFeedSpec, format: CustomFormat): Promise<RenderedCustom> {
    const c = await this.catalog(r)
    const v = await this.memo.get(`${c.stamp}:custom:${spec.key}:${format}`, () => {
      const rows = customRows(spec.state, this.#ctx(r, c.index, c.view, spec), spec.limit)
      const body = Buffer.from(renderCustom(spec.state, format, rows), 'utf8')
      return { kind: 'feed' as const, body, bytes: body.byteLength + 256, lastModified: rows.lastModified, items: rows.rows.length }
    }) as Extract<Value, { kind: 'feed' }>
    return { body: v.body, bytes: v.bytes, lastModified: v.lastModified, items: v.items }
  }

  /** The feed `name` in `lang` (else the site's default language). */
  find(cat: CustomCatalog, index: RouteIndex, name: string, lang?: string): CustomFeedSpec | undefined {
    const cfg = index.configs.get(cat.site) ?? index.config()
    return cat.byKey.get(`custom:${name}:${lang || cfg?.defaultLanguage || ''}`)
  }

  /**
   * A preview of custom feeds as `project` (its settings may be a dry run's): the first items of each named feed on
   * the first site in its default language, as JSON objects and as the body of each format.
   */
  async preview(project: Project, ds: Dataset, names: string[], site?: string | null, size = 5) {
    const r: FeedRequest = { project, ds, site: site ?? null }
    const c = await this.catalog(r)
    const cfg = c.index.configs.get(c.custom.site) ?? c.index.config()
    const lang = cfg?.defaultLanguage ?? ''
    const out = []
    for (const name of names) {
      const state = c.custom.states.find((s) => s.name === name)
      if (!state) continue
      const lang0 = cfg?.languages.find((l) => l.id === lang)
      const origin = (lang0?.origin || cfg?.primaryOrigin || '')
      const rows = customRows(state, this.#ctx(r, c.index, c.view, { site: c.custom.site, lang, origin }), Math.min(size, state.limit))
      const bodies: Partial<Record<CustomFormat, string>> = {}
      for (const f of state.formats) { const b = renderCustom(state, f, rows); bodies[f] = b.length > 20_000 ? `${b.slice(0, 20_000)}\n…` : b }
      out.push({ name, site: c.custom.site, lang, enabled: state.enabled, ...(state.unavailable ? { unavailable: state.unavailable, reason: CUSTOM_UNAVAILABLE_REASON[state.unavailable] } : {}),
        total: rows.total, shown: rows.rows.length, items: JSON.parse(renderCustomJson(rows.fields, rows.rows)) as unknown[], bodies, problems: state.problems })
    }
    return out
  }
}

const services = new WeakMap<App, CustomFeedService>()
/** The app's custom feed service (created on first use). */
export function customFeeds(app: App): CustomFeedService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new CustomFeedService(app)))
  return s
}

// ------------------------------------------------------------------------------------------------ views

/** One custom feed in a listing: its language and its URLs in every format it is served in. */
export function listedCustom(cat: CustomCatalog, f: CustomFeedSpec) {
  return {
    key: f.key, name: f.name, site: f.site, lang: f.lang, tag: f.tag, type: f.type, title: f.title, ...(f.description ? { description: f.description } : {}), limit: f.limit,
    urls: Object.fromEntries(f.state.formats.map((fmt) => [fmt, { url: cat.selfUrl(f, fmt), website: cat.websiteUrl(f, fmt), separe: cat.separeUrl(f, fmt), type: CUSTOM_MIME[fmt] }])),
  }
}

/** Settings › Feeds › Custom feeds: every custom feed (definition, state, problems, per-site URLs) and the types with their paths. */
export async function customFeedsView(app: App, project: Project) {
  const ds = app.dataset(project)
  const schema = app.schemas.get(project.id)
  const typeOf = (n: string) => schema.get(n)
  const f: FeedSettings = feedSettingsOf(project.settings)
  const states = customFeedStates({ custom: f.custom }, schema.documentTypes(), typeOf)
  const siteIds = project.settings.sites?.length ? project.settings.sites.map((s) => s.id) : ['']
  const perSite: { id: string; name: string; c: { custom: CustomCatalog } }[] = []
  for (const id of siteIds) {
    const c = await customFeeds(app).catalog({ project, ds, site: id })
    perSite.push({ id, name: (project.settings.sites ?? []).find((s) => s.id === id)?.name ?? project.name, c })
  }
  const types = schema.documentTypes().filter((t) => !t.singleton && !(t as { form?: unknown }).form)
  return {
    formats: [...CUSTOM_FORMATS], limits: { default: CUSTOM_DEFAULT_LIMIT, max: CUSTOM_MAX_LIMIT },
    feeds: states.map((s) => ({
      name: s.name, type: s.type, typeTitle: s.typeTitle, source: s.source, enabled: s.enabled, enabledBy: s.enabledBy,
      ...(s.unavailable ? { unavailable: s.unavailable, reason: CUSTOM_UNAVAILABLE_REASON[s.unavailable] } : {}),
      title: s.title, ...(s.description ? { description: s.description } : {}), limit: s.limit, formats: s.formats, xml: s.xml, csv: s.csv, fields: s.fields, problems: s.problems,
      sites: perSite.map(({ id, name, c }) => {
        const st = c.custom.states.find((x) => x.name === s.name)
        return { site: c.custom.site || id, name, enabled: !!st?.enabled, ...(st && st.title !== s.title ? { title: st.title } : {}), feeds: c.custom.feeds.filter((x) => x.name === s.name).map((x) => listedCustom(c.custom, x)) }
      }),
    })),
    types: types.map((t) => {
      const unavailable = t.visibility === 'private' && t.perDocumentVisibility !== true ? 'private' : (t.options as Obj | undefined)?.feed === false ? 'locked' : undefined
      return { type: t.name, title: t.title ?? t.name, ...(unavailable ? { unavailable, reason: CUSTOM_UNAVAILABLE_REASON[unavailable] } : {}), paths: unavailable ? [] : pathSuggestions(t, typeOf, 100) }
    }),
  }
}

/** The WebSub topics of a change: the self URLs of the custom feeds of the changed documents' types on a site. */
export async function customTopics(app: App, r: FeedRequest, docs: { _type: string }[]): Promise<string[]> {
  const types = new Set(docs.map((d) => d._type))
  const { custom } = await customFeeds(app).catalog(r)
  return custom.feeds.filter((f) => types.has(f.type)).flatMap((f) => f.state.formats.map((fmt) => custom.selfUrl(f, fmt)))
}
