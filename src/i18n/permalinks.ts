// WS-K (TES-131): the permalink engine. Pure TypeScript with no imports and no store access, so the server
// (src/i18n/routeIndex.ts) and the Studio's live URL preview
// (bundled via the `@separecms/permalinks` Vite alias) compute identical URLs. See internal/ARCHITECTURE.md §18.11.
//
//   settings.i18n ──normalizeI18n──▶ I18nSettings ──routingConfig(site)──▶ RoutingConfig
//   schema types  ──typeRouteInfo──▶ TypeRouteInfo
//   published docs + both ─────────buildRouteIndex──▶ RouteIndex { rows, conflicts, problems }

// ---------------------------------------------------------------- settings model

/** TES-248: `query` keeps every language on the same path and adds `?lang=<prefix>` for the non-default languages. */
export type Strategy = 'prefix' | 'prefix-except-default' | 'none' | 'query'
export type Untranslated = 'hide' | 'fallback'

export interface Language {
  /** Data key in localized fields and `_lang` (`en`, `sk`, `pt_BR`, WS-C style `pt-BR` is accepted too). Immutable once used. */
  id: string
  /** BCP-47 tag for hreflang and `<html lang>`, e.g. `sk-SK`. */
  tag: string
  /** English name, shown in the Studio. */
  title: string
  /** Name in the language itself, shown in language switchers. */
  nativeName: string
  /** URL segment. Default: the id lowercased with `_` → `-`. */
  prefix?: string
  /** Default: from `Intl.Locale(tag)` text info, else `ltr`. */
  dir?: 'ltr' | 'rtl'
  /** ISO 3166-1 alpha-2 code for a flag icon. */
  flag?: string
  /** `false` hides the language from routing, sitemaps and switchers; it stays editable in the Studio. */
  enabled: boolean
}

export interface Routing {
  strategy: Strategy
  /** Language id → origin (`https://example.sk`). A language on its own domain gets no prefix there. */
  domains?: Record<string, string>
  trailingSlash: 'never' | 'always'
  /** Only affects `/` in the Next proxy (cookie, then Accept-Language). */
  detectLanguage?: boolean
  untranslated?: Untranslated
  xDefault?: 'default-language' | 'none'
  /** TES-248: the query parameter of strategy `query` (default `lang`). */
  queryParam?: string
}

export interface Permalink {
  /** `/blog/{slug}`, `/{path}`, `/news/{yyyy}/{mm}/{slug}`, `/{category}/{slug}`. Tokens: `{slug}`, `{path}`, `{_id}`, `{yyyy}`, `{mm}`, `{dd}`, `{category}`. Never includes the language prefix. */
  pattern: string
  /** Per-language pattern override, e.g. `{ sk: "/clanky/{slug}" }`. */
  localized?: Record<string, string>
  /** Default `slug`. */
  slugField?: string
  /** A reference to the same type: enables `{path}` (parent slugs joined with `/`, max depth 8). */
  parentField?: string
  untranslated?: Untranslated
  sitemap?: { include?: boolean; priority?: number; changefreq?: string }
  /** The literal base of the pattern (`/blog`, `/clanky`) resolves as this type's archive page. */
  archive?: boolean
  /** TES-248: the date or datetime field behind `{yyyy}`, `{mm}`, `{dd}`. Default `publishedAt` when the type has it; else `_createdAt`. */
  dateField?: string
  /**
   * 0.44 (TES-424): the array with a primary item (`options.primary`) behind `{category}`: the primary document's slug,
   * with its parents' slugs first when it has a `parent` (hierarchical taxonomies). Default: the type's first such array.
   */
  categoryField?: string
}

/**
 * TES-248: app-defined routes (pages your app implements itself, like `/contact`), keyed by their internal path. The
 * value is the public path in every language (a string), or a map of language → path (missing languages keep the key).
 * Patterns may use `{param}` segments: `"/shop/{category}": { "sk": "/obchod/{category}" }`.
 */
export type Pathnames = Record<string, string | Record<string, string>>

export interface I18nSettings {
  /** Array order = display order. */
  languages: Language[]
  defaultLanguage: string
  /** Content fallback chains (WS-C), e.g. `{ sk: ["cs", "en"] }`. The default language is always the last resort. */
  fallbacks?: Record<string, string[]>
  routing: Routing
  /** Type name → permalink. A type with a permalink is "routed". */
  permalinks: Record<string, Permalink>
  /** Base id of the document served at each language root. */
  frontPage?: string
  /** TES-248: localized paths of app-defined routes (like next-intl `pathnames`). */
  pathnames?: Pathnames
}

/** Per-site override (`settings.sites[i].i18n`), shallow-merged over the project settings. */
export interface SiteI18n { languages?: string[]; defaultLanguage?: string; routing?: Partial<Routing>; frontPage?: string }

/** The subset of project settings the engine reads. */
export interface SettingsLike {
  i18n?: Partial<I18nSettings> | null
  sites?: { id: string; url?: string; i18n?: SiteI18n | null }[]
  preview?: { url?: string } | null
}

const MAX_PATH_DEPTH = 8
export const LANGUAGE_ID_RE = /^[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/
export const PREFIX_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const QUERY_PARAM_RE = /^[a-z][a-z0-9_-]{0,31}$/
const ROUTING_DEFAULTS: Routing = { strategy: 'prefix-except-default', trailingSlash: 'never', detectLanguage: false, untranslated: 'hide', xDefault: 'default-language' }

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

export const defaultPrefix = (id: string) => id.toLowerCase().replace(/_/g, '-')
export const prefixOf = (l: Pick<Language, 'id' | 'prefix'>) => l.prefix || defaultPrefix(l.id)

/** `pt_BR` → `pt-BR`, canonicalized when the runtime knows the tag. */
export function defaultTag(id: string): string {
  const t = id.replace(/_/g, '-')
  try { return Intl.getCanonicalLocales(t)[0] ?? t } catch { return t }
}

export function isValidTag(tag: string): boolean {
  try { return Intl.getCanonicalLocales(tag).length === 1 } catch { return false }
}

/** Text direction of a BCP-47 tag (`Intl.Locale#getTextInfo` / `textInfo` where available). */
export function dirOfTag(tag: string): 'ltr' | 'rtl' {
  let d = DIRS.get(tag)
  if (!d) { d = computeDir(tag); if (DIRS.size < 1000) DIRS.set(tag, d) }
  return d
}
const DIRS = new Map<string, 'ltr' | 'rtl'>()
function computeDir(tag: string): 'ltr' | 'rtl' {
  try {
    const loc = new Intl.Locale(tag) as Intl.Locale & { getTextInfo?: () => { direction?: string }; textInfo?: { direction?: string } }
    const info = typeof loc.getTextInfo === 'function' ? loc.getTextInfo() : loc.textInfo
    if (info?.direction === 'rtl') return 'rtl'
    if (info?.direction === 'ltr') return 'ltr'
  } catch { /* unknown tag */ }
  return /^(ar|he|fa|ur|yi|ps|sd|ug|dv|ku-arab)(-|$)/i.test(tag) ? 'rtl' : 'ltr'
}
const dirOf = (l: Pick<Language, 'tag' | 'dir'>) => l.dir ?? dirOfTag(l.tag)

/** Native and English names of a tag, computed with `Intl.DisplayNames` (no data file). */
export function languageNames(tag: string): { nativeName: string; title: string } {
  // TES-191: Intl.DisplayNames is slow to construct and every project read normalizes its languages; names are a
  // pure function of the tag, so they are memoized (bounded: tags come from project settings).
  const hit = NAMES.get(tag)
  if (hit) return { ...hit }
  const r = computeLanguageNames(tag)
  if (NAMES.size < 1000) NAMES.set(tag, r)
  return { ...r }
}
const NAMES = new Map<string, { nativeName: string; title: string }>()
function computeLanguageNames(tag: string): { nativeName: string; title: string } {
  const of = (locale: string) => { try { return new Intl.DisplayNames([locale], { type: 'language' }).of(tag) } catch { return undefined } }
  const title = of('en') ?? tag
  const native = of(tag) ?? title
  return { title, nativeName: native.charAt(0).toLocaleUpperCase(tag) + native.slice(1) }
}

/** A language with every optional property filled in (defaults made explicit). */
export function completeLanguage(input: Partial<Language> & { id: string }): Language {
  const tag = str(input.tag) ?? defaultTag(input.id)
  const names = languageNames(tag)
  return {
    id: input.id, tag,
    title: str(input.title) ?? names.title,
    nativeName: str(input.nativeName) ?? str(input.title) ?? names.nativeName,
    ...(str(input.prefix) ? { prefix: input.prefix } : {}),
    ...(input.dir === 'rtl' || input.dir === 'ltr' ? { dir: input.dir } : {}),
    ...(str(input.flag) ? { flag: input.flag!.toLowerCase() } : {}),
    enabled: input.enabled !== false,
  }
}

/** `settings.i18n` with defaults filled in. When it is missing: English, `prefix-except-default` and no permalinks. */
export function normalizeI18n(s: SettingsLike): I18nSettings {
  const src = isObj(s.i18n) ? s.i18n : null
  const languages = (Array.isArray(src?.languages) && src!.languages.length
    ? src!.languages.filter((l): l is Language => isObj(l) && typeof l.id === 'string').map((l) => completeLanguage(l))
    : [completeLanguage({ id: 'en' })])
  const ids = languages.map((l) => l.id)
  const wantDefault = str(src?.defaultLanguage)
  const defaultLanguage = wantDefault && ids.includes(wantDefault) ? wantDefault : languages.find((l) => l.enabled)?.id ?? ids[0] ?? 'en'
  const fallbacks = isObj(src?.fallbacks) ? src!.fallbacks as Record<string, string[]> : undefined
  const r = isObj(src?.routing) ? src!.routing as Partial<Routing> : {}
  const routing: Routing = {
    strategy: r.strategy === 'prefix' || r.strategy === 'none' || r.strategy === 'prefix-except-default' || r.strategy === 'query' ? r.strategy : ROUTING_DEFAULTS.strategy,
    trailingSlash: r.trailingSlash === 'always' ? 'always' : 'never',
    detectLanguage: r.detectLanguage === true,
    untranslated: r.untranslated === 'fallback' ? 'fallback' : 'hide',
    xDefault: r.xDefault === 'none' ? 'none' : 'default-language',
    ...(isObj(r.domains) && Object.keys(r.domains).length ? { domains: r.domains as Record<string, string> } : {}),
    ...(r.strategy === 'query' && typeof r.queryParam === 'string' && QUERY_PARAM_RE.test(r.queryParam) && r.queryParam !== 'lang' ? { queryParam: r.queryParam } : {}),
  }
  const permalinks = isObj(src?.permalinks) ? src!.permalinks as Record<string, Permalink> : {}
  return {
    languages, defaultLanguage,
    ...(fallbacks && Object.keys(fallbacks).length ? { fallbacks } : {}),
    routing, permalinks,
    ...(str(src?.frontPage) ? { frontPage: src!.frontPage } : {}),
    ...(isObj(src?.pathnames) && Object.keys(src!.pathnames).length ? { pathnames: src!.pathnames as Pathnames } : {}),
  }
}

/** Origin of a URL (`https://example.com`), or '' when it is not an absolute http(s) URL. */
export function originOf(url: string | undefined | null): string {
  if (!url) return ''
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : ''
  } catch { return '' }
}

// ---------------------------------------------------------------- effective (per-site) configuration

export interface ResolvedLanguage extends Language { prefix: string; dir: 'ltr' | 'rtl'; isDefault: boolean; origin: string }

/** Everything needed to place a URL for one site. `origin` '' on a language means "the primary origin". */
export interface RoutingConfig {
  site: string
  /** Enabled languages served by this site, in display order. */
  languages: ResolvedLanguage[]
  /** Disabled languages of this site (editable, never routed). */
  disabled: ResolvedLanguage[]
  defaultLanguage: string
  fallbacks: Record<string, string[]>
  routing: Routing
  permalinks: Record<string, Permalink>
  frontPage?: string
  /** The site's URL origin (`sites[i].url`), else the preview URL origin, else ''. */
  primaryOrigin: string
  /** TES-248: app-defined routes, internal path → language → public (language-relative) pattern. */
  pathnames: Record<string, Record<string, string>>
}

const siteIdsOf = (s: SettingsLike): string[] => (s.sites ?? []).map((x) => x.id)

export function routingConfig(s: SettingsLike, siteId?: string): RoutingConfig {
  const i18n = normalizeI18n(s)
  const sites = s.sites ?? []
  const site = siteId ? sites.find((x) => x.id === siteId) : sites[0]
  const o = isObj(site?.i18n) ? site!.i18n! : {}
  const subset = Array.isArray(o.languages) && o.languages.length ? o.languages : null
  const all = subset ? i18n.languages.filter((l) => subset.includes(l.id)) : i18n.languages
  const routing: Routing = { ...i18n.routing, ...(isObj(o.routing) ? o.routing : {}) }
  const enabled = all.filter((l) => l.enabled)
  const wanted = str(o.defaultLanguage) ?? i18n.defaultLanguage
  const defaultLanguage = enabled.some((l) => l.id === wanted) ? wanted : enabled[0]?.id ?? i18n.defaultLanguage
  const primaryOrigin = originOf(site?.url) || originOf(sites[0]?.url) || originOf(s.preview?.url)
  const resolve = (l: Language): ResolvedLanguage => ({ ...l, prefix: prefixOf(l), dir: dirOf(l), isDefault: l.id === defaultLanguage, origin: originOf(routing.domains?.[l.id]) })
  return {
    site: site?.id ?? '', languages: enabled.map(resolve), disabled: all.filter((l) => !l.enabled).map(resolve), defaultLanguage,
    fallbacks: i18n.fallbacks ?? {}, routing, permalinks: i18n.permalinks, frontPage: str(o.frontPage) ?? i18n.frontPage, primaryOrigin,
    pathnames: resolvePathnames(i18n.pathnames, all.map((l) => l.id)),
  }
}

/** `pathnames` with every language filled in (a missing language keeps the internal path). Invalid entries are skipped. */
function resolvePathnames(p: Pathnames | undefined, langs: string[]): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {}
  for (const [key, v] of Object.entries(isObj(p) ? p : {})) {
    if (!key.startsWith('/')) continue
    if (typeof v === 'string') out[key] = Object.fromEntries(langs.map((l) => [l, v]))
    else if (isObj(v)) out[key] = Object.fromEntries(langs.map((l) => [l, typeof v[l] === 'string' && (v[l] as string).startsWith('/') ? v[l] as string : key]))
  }
  return out
}

/** `{param}` names of a pathname pattern, in order. */
export const pathnameParams = (pattern: string): string[] => [...pattern.matchAll(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g)].map((m) => m[1])

/** Match a language-relative path against a pathname pattern: the params, or null. Segments compare case-insensitively. */
export function matchPathname(pattern: string, path: string): Record<string, string> | null {
  const a = pattern.split('/').filter(Boolean)
  const b = path.split('/').filter(Boolean)
  if (a.length !== b.length) return null
  const params: Record<string, string> = {}
  for (let i = 0; i < a.length; i++) {
    const m = /^\{([a-zA-Z_][a-zA-Z0-9_]*)\}$/.exec(a[i])
    if (m) { let v = b[i]; try { v = decodeURIComponent(v) } catch { /* keep */ } params[m[1]] = v }
    else if (a[i].toLowerCase() !== b[i].toLowerCase()) return null
  }
  return params
}

/** Fill a pathname pattern's `{param}` segments (values are URL-encoded). */
export const fillPathname = (pattern: string, params: Record<string, string | number> = {}): string =>
  pattern.replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, (_, k: string) => encodeURIComponent(String(params[k] ?? '')))

/** `lang`, its fallback chain, then the default language (deduped, enabled languages only when `only` is given). */
export function languageChain(cfg: Pick<RoutingConfig, 'fallbacks' | 'defaultLanguage'>, lang: string, only?: string[]): string[] {
  const out: string[] = []
  for (const l of [lang, ...(cfg.fallbacks[lang] ?? []), cfg.defaultLanguage]) if (!out.includes(l) && (!only || only.includes(l))) out.push(l)
  return out
}

/** Whether a language's URLs carry its prefix on the primary origin. */
export function hasPrefix(cfg: RoutingConfig, lang: ResolvedLanguage): boolean {
  if (lang.origin) return false
  if (cfg.routing.strategy === 'prefix') return true
  if (cfg.routing.strategy === 'prefix-except-default') return lang.id !== cfg.defaultLanguage
  return false
}

/** TES-248: strategy `query`: the `?lang=` value of a language on the primary origin, or '' (default language, language domains). */
export function queryValue(cfg: Pick<RoutingConfig, 'routing' | 'defaultLanguage'>, lang: Pick<ResolvedLanguage, 'id' | 'origin' | 'prefix'>): string {
  return cfg.routing.strategy === 'query' && !lang.origin && lang.id !== cfg.defaultLanguage ? lang.prefix : ''
}
export const queryParamOf = (cfg: Pick<RoutingConfig, 'routing'>) => cfg.routing.queryParam || 'lang'

/** Trailing slash and slash collapsing; `''` becomes `/`. */
export function finishPath(path: string, trailingSlash: Routing['trailingSlash']): string {
  let p = ('/' + path).replace(/\/{2,}/g, '/')
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1)
  if (trailingSlash === 'always' && p !== '/') p += '/'
  return p
}

/** Place a language-relative path (`/blog/hello`, `''` for the root) on its origin with the language prefix. */
export function placePath(cfg: RoutingConfig, lang: ResolvedLanguage, inner: string): { origin: string; path: string } {
  const prefix = hasPrefix(cfg, lang) ? '/' + lang.prefix : ''
  const q = queryValue(cfg, lang)
  return { origin: lang.origin, path: finishPath(prefix + inner, cfg.routing.trailingSlash) + (q ? `?${queryParamOf(cfg)}=${q}` : '') }
}

export const absoluteUrl = (cfg: Pick<RoutingConfig, 'primaryOrigin'>, origin: string, path: string) => (origin || cfg.primaryOrigin) + path

export const patternFor = (p: Permalink, lang: string) => (p.localized?.[lang] || p.pattern)

/** The literal part of a pattern before its first token: `/blog/{slug}` → `/blog`, `/{path}` → ''. */
export const permalinkBase = (pattern: string): string => patternBase(pattern)
function patternBase(pattern: string): string {
  const segs = pattern.split('/').filter(Boolean)
  const out: string[] = []
  for (const s of segs) { if (s.includes('{')) break; out.push(s) }
  return out.length ? '/' + out.join('/') : ''
}

// ---------------------------------------------------------------- schema → routing facts

/** Minimal schema shape the engine reads (server SchemaIndex types and Studio TypeDefs both fit). */
export interface TypeLike {
  name: string
  type?: string
  i18n?: string
  singleton?: unknown
  siteScoped?: boolean
  visibility?: string
  /** TES-455: documents choose their visibility; the type is routed, its private documents are not (routeIndex.ts). */
  perDocumentVisibility?: boolean
  /** WS-H taxonomy term types: terms merged into another term (`mergedInto`) are not routed. */
  taxonomy?: unknown
  preview?: { select?: { title?: string } }
  fields?: { name: string; type: string; localized?: boolean; to?: { type: string }[]; options?: Record<string, unknown> }[]
}

export interface TypeRouteInfo {
  name: string
  documentI18n: boolean
  siteScoped: boolean
  singleton: boolean
  private: boolean
  slugField: string
  slugLocalized: boolean
  titleField?: string
  titleLocalized: boolean
  parentField?: string
  /** TES-248: the field behind `{yyyy}` / `{mm}` / `{dd}` (falls back to `_createdAt`). */
  dateField?: string
  /** 0.44 (TES-424): `{category}`: the array with a primary item and its primary field (`categories` / `primaryCategory`). */
  categoryArray?: string
  categoryField?: string
}

/** 0.44 (TES-424): arrays with a primary item, as the expanded schema carries them (`options.primary: { field }`). */
function primaryArrays(fields: NonNullable<TypeLike['fields']>): { array: string; field: string }[] {
  const out: { array: string; field: string }[] = []
  for (const f of fields) {
    const o = f.type === 'array' && isObj(f.options) ? f.options.primary : undefined
    if (isObj(o) && typeof o.field === 'string' && o.field) out.push({ array: f.name, field: o.field })
  }
  return out
}

const TITLE_FIELDS = ['title', 'name', 'label', 'heading', 'headline', 'siteName']

export function typeRouteInfo(t: TypeLike, p?: Permalink): TypeRouteInfo {
  const fields = t.fields ?? []
  const slugField = p?.slugField || 'slug'
  const sel = t.preview?.select?.title?.trim()
  const fromSel = sel && /^[a-zA-Z_]\w*$/.test(sel) ? sel : sel?.match(/^separe::locale\(\s*([a-zA-Z_]\w*)/)?.[1]
  const titleField = (fromSel && fields.some((f) => f.name === fromSel) ? fromSel : undefined) ?? TITLE_FIELDS.find((n) => fields.some((f) => f.name === n))
  const primaries = primaryArrays(fields)
  const cat = (p?.categoryField ? primaries.find((x) => x.array === p.categoryField) : undefined) ?? primaries[0]
  return {
    name: t.name,
    documentI18n: t.i18n === 'document',
    siteScoped: t.siteScoped === true || t.singleton === 'perSite',
    singleton: t.singleton === true || t.singleton === 'perSite',
    private: t.visibility === 'private' && t.perDocumentVisibility !== true,
    slugField,
    slugLocalized: !!fields.find((f) => f.name === slugField)?.localized,
    titleField,
    titleLocalized: !!fields.find((f) => f.name === titleField)?.localized,
    ...(p?.parentField ? { parentField: p.parentField } : {}),
    ...(p?.dateField ? { dateField: p.dateField } : fields.some((f) => f.name === 'publishedAt' && (f.type === 'date' || f.type === 'datetime')) ? { dateField: 'publishedAt' } : {}),
    ...(cat ? { categoryArray: cat.array, categoryField: cat.field } : {}),
  }
}

/** `{ yyyy, mm, dd }` of a document's permalink date (UTC), from its date field, else `_createdAt`. */
function dateParts(d: RouteDoc, info: Pick<TypeRouteInfo, 'dateField'>): { yyyy: string; mm: string; dd: string } | undefined {
  const raw = (info.dateField ? d[info.dateField] : undefined) ?? d._createdAt
  if (typeof raw !== 'string' || !raw) return undefined
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : (() => { const t = Date.parse(raw); return Number.isNaN(t) ? '' : new Date(t).toISOString().slice(0, 10) })()
  if (!iso) return undefined
  return { yyyy: iso.slice(0, 4), mm: iso.slice(5, 7), dd: iso.slice(8, 10) }
}

// ---------------------------------------------------------------- documents → paths

export interface RouteDoc { _id: string; _type: string; _createdAt?: string; _updatedAt?: string; [k: string]: unknown }

/** `app`: TES-248 app-defined routes (`pathnames`); like archives they are computed, never stored. */
type RouteKind = 'current' | 'fallback' | 'archive' | 'app'
export interface RouteRow {
  site: string
  /** '' = the site's primary origin, else a language domain origin. */
  origin: string
  path: string
  lang: string
  /** The published document whose content is served ('' for archives). */
  docId: string
  /** Translation group (`_translationOf` or own id); `archive:<type>` for archives. */
  groupId: string
  type: string
  kind: RouteKind
  /** For `fallback` rows: the language whose content is served. */
  sourceLang?: string
  updatedAt?: string
}

export interface RouteConflict {
  site: string
  origin: string
  path: string
  url: string
  lang: string
  id: string
  type: string
  /** The document that keeps the path (older `_createdAt` wins). */
  conflictsWith: { id: string; type: string; lang: string }
}

export interface RouteProblem { site: string; id: string; type: string; lang?: string; code: 'path_cycle' | 'path_depth' | 'parent_missing' | 'slug_missing' | 'date_missing' | 'category_missing'; message: string; field?: string }

const baseId = (id: string) => id.replace(/^drafts\./, '')
export const groupOf = (d: RouteDoc) => (typeof d._translationOf === 'string' && d._translationOf ? d._translationOf : baseId(d._id))
export const langOfDoc = (d: RouteDoc, def: string) => (typeof d._lang === 'string' && d._lang ? d._lang : def)
const nonEmpty = (v: unknown) => !(v == null || v === '' || (Array.isArray(v) && v.length === 0) || (isObj(v) && Object.keys(v).length === 0))

function slugValue(v: unknown): string | undefined {
  if (typeof v === 'string') return v || undefined
  if (isObj(v) && typeof v.current === 'string') return v.current || undefined
  return undefined
}

export interface PathContext {
  cfg: RoutingConfig
  info: TypeRouteInfo
  permalink: Permalink
  /** Published document by base id. */
  doc(id: string): RouteDoc | undefined
  /** Document-level types: the member of `groupId` in `lang`. */
  translation(groupId: string, lang: string): RouteDoc | undefined
  /** 0.44 (TES-424): a published document of any type by base id (`{category}`); defaults to `doc`. */
  any?(id: string): RouteDoc | undefined
}

/** The document's own slug in `lang` (localized slugs read `slug[lang]`), without fallbacks. */
function ownSlug(d: RouteDoc, info: TypeRouteInfo, lang: string): string | undefined {
  const v = d[info.slugField]
  if (info.slugLocalized || (isObj(v) && typeof v.current !== 'string' && !('_type' in v && v._type === 'slug'))) {
    return isObj(v) ? slugValue(v[lang]) : undefined
  }
  return slugValue(v)
}

/** Whether a document has content in `lang`: its `_lang` (document-level) or a localized slug / title value. */
export function existsIn(d: RouteDoc, info: TypeRouteInfo, lang: string, defaultLanguage: string): boolean {
  if (info.documentI18n) return langOfDoc(d, defaultLanguage) === lang
  if (info.slugLocalized) return !!ownSlug(d, info, lang)
  if (info.titleField && info.titleLocalized) {
    const t = d[info.titleField]
    return isObj(t) ? nonEmpty(t[lang]) : lang === defaultLanguage && nonEmpty(t)
  }
  return true
}

type Segs = { ok: true; segs: string[] } | { ok: false; code: RouteProblem['code']; message: string }

/** Slug segments of the parent chain (root first) plus the document's own slug, in `lang`. */
function chainSegments(ctx: PathContext, d: RouteDoc, lang: string, slugLang: string): Segs {
  const segs: string[] = []
  const seen = new Set<string>()
  let cur: RouteDoc | undefined = d
  let first = true
  const chain = languageChain(ctx.cfg, slugLang)
  while (cur) {
    const id = baseId(cur._id)
    if (seen.has(id)) return { ok: false, code: 'path_cycle', message: `The ${ctx.info.parentField} chain of "${baseId(d._id)}" loops back to "${id}"` }
    seen.add(id)
    if (!first && ctx.cfg.frontPage && (id === ctx.cfg.frontPage || groupOf(cur) === ctx.cfg.frontPage)) break // the front page is the language root
    let slug = ownSlug(cur, ctx.info, first ? slugLang : lang)
    if (!slug && !first) for (const l of chain) if ((slug = ownSlug(cur, ctx.info, l))) break
    if (!slug) return first ? { ok: false, code: 'slug_missing', message: `"${id}" has no ${ctx.info.slugField} in ${slugLang}` }
      : { ok: false, code: 'slug_missing', message: `Parent "${id}" has no ${ctx.info.slugField}` }
    segs.unshift(slug)
    first = false
    if (!ctx.info.parentField) break
    const ref = cur[ctx.info.parentField]
    const pid = isObj(ref) && typeof ref._ref === 'string' ? baseId(ref._ref) : undefined
    if (!pid) break
    if (seen.size >= MAX_PATH_DEPTH) return { ok: false, code: 'path_depth', message: `"${baseId(d._id)}" is nested deeper than ${MAX_PATH_DEPTH} levels` }
    let parent = ctx.doc(pid)
    if (parent && ctx.info.documentI18n) parent = ctx.translation(groupOf(parent), lang) ?? parent
    if (!parent) return { ok: false, code: 'parent_missing', message: `Parent "${pid}" of "${baseId(d._id)}" is not published` }
    cur = parent
  }
  return { ok: true, segs }
}

/** A slug value in `lang` or the first language of `chain` that has one (plain, `{current}` or a locale map). */
function slugIn(v: unknown, chain: string[]): string | undefined {
  const own = slugValue(v)
  if (own) return own
  if (isObj(v)) for (const l of chain) { const x = slugValue(v[l]); if (x) return x }
  return undefined
}

const refId = (v: unknown) => (isObj(v) && typeof v._ref === 'string' && v._ref ? baseId(v._ref) : undefined)

/**
 * 0.44 (TES-424): `{category}`: the slug of the document's primary item (the first item when no primary is stored),
 * after the slugs of its `parent` chain (hierarchical taxonomies: `europe/slovakia`).
 */
function categorySegments(ctx: PathContext, d: RouteDoc, lang: string): Segs {
  const id = baseId(d._id)
  const { categoryArray, categoryField } = ctx.info
  if (!categoryField || !categoryArray) return { ok: false, code: 'category_missing', message: `{category} needs an array of references with options.primary on ${ctx.info.name}` }
  const items = Array.isArray(d[categoryArray]) ? (d[categoryArray] as unknown[]) : []
  const ref = refId(d[categoryField]) ?? items.map(refId).find(Boolean)
  if (!ref) return { ok: false, code: 'category_missing', message: `"${id}" has no ${categoryArray} for the {category} in its URL` }
  const lookup = ctx.any ?? ctx.doc
  const chain = languageChain(ctx.cfg, lang)
  const segs: string[] = []
  const seen = new Set<string>()
  let cur = lookup(ref)
  if (!cur) return { ok: false, code: 'category_missing', message: `The primary ${categoryArray} item "${ref}" of "${id}" is not published` }
  while (cur) {
    const cid = baseId(cur._id)
    if (seen.has(cid) || seen.size >= MAX_PATH_DEPTH) break
    seen.add(cid)
    const slug = slugIn(cur.slug, chain)
    if (!slug) return { ok: false, code: 'category_missing', message: `The primary ${categoryArray} item "${cid}" of "${id}" has no slug` }
    segs.unshift(slug)
    const pid = refId(cur.parent)
    cur = pid ? lookup(pid) : undefined
  }
  return { ok: true, segs }
}

/**
 * The language-relative path (`/clanky/ahoj`, `''` for the front page) of `d` in `lang`.
 * `slugLang` is the language whose slug is used (differs from `lang` for fallback rows).
 */
export function innerPath(ctx: PathContext, d: RouteDoc, lang: string, slugLang = lang): { ok: true; path: string } | { ok: false; code: RouteProblem['code']; message: string } {
  const id = baseId(d._id)
  if (ctx.cfg.frontPage && (id === ctx.cfg.frontPage || groupOf(d) === ctx.cfg.frontPage)) return { ok: true, path: '' }
  const pattern = patternFor(ctx.permalink, lang)
  const needsSlug = pattern.includes('{slug}') || pattern.includes('{path}')
  let slug = '', path = ''
  if (needsSlug) {
    if (pattern.includes('{path}')) {
      const r = chainSegments(ctx, d, lang, slugLang)
      if (!r.ok) return r
      path = r.segs.join('/')
      slug = r.segs[r.segs.length - 1]
    } else {
      const s = ownSlug(d, ctx.info, slugLang)
      if (!s) return { ok: false, code: 'slug_missing', message: `"${id}" has no ${ctx.info.slugField} in ${slugLang}` }
      slug = s
    }
  }
  let out = pattern.replace(/\{slug\}/g, slug).replace(/\{path\}/g, path).replace(/\{_id\}/g, id)
  if (out.includes('{category}')) {
    const r = categorySegments(ctx, d, slugLang)
    if (!r.ok) return r
    out = out.replace(/\{category\}/g, r.segs.join('/'))
  }
  if (/\{(yyyy|mm|dd)\}/.test(out)) {
    const dp = dateParts(d, ctx.info)
    if (!dp) return { ok: false, code: 'date_missing', message: `"${id}" has no ${ctx.info.dateField ?? 'publishedAt'} for the date in its URL` }
    out = out.replace(/\{yyyy\}/g, dp.yyyy).replace(/\{mm\}/g, dp.mm).replace(/\{dd\}/g, dp.dd)
  }
  // TES-744: a slug in another script is part of the URL percent-encoded (the resolver encodes request paths the same way).
  return { ok: true, path: out === '/' ? '' : /[^\x21-\x7e]/.test(out) ? encodeURI(out.normalize('NFC')) : out }
}

// ---------------------------------------------------------------- the route index

interface IndexInput {
  /** One config per site ('' when the project has no sites). */
  configs: RoutingConfig[]
  /** Document types of the schema (private and object types are skipped). */
  types: TypeLike[]
  /** Published documents (any type; drafts are ignored). */
  docs: Iterable<RouteDoc>
}

export const routeKey = (site: string, origin: string, path: string) => `${site}\u0000${origin}\u0000${path}`

export class RouteIndex {
  rows: RouteRow[] = []
  conflicts: RouteConflict[] = []
  problems: RouteProblem[] = []
  configs = new Map<string, RoutingConfig>()
  /** Routed types: name → facts. */
  types = new Map<string, TypeRouteInfo>()
  byKey = new Map<string, RouteRow>()
  /** Lowercased key → row, for case-insensitive (308) lookups. */
  byLowerKey = new Map<string, RouteRow>()
  byGroup = new Map<string, RouteRow[]>()
  /** Base id → translation group, for every routed published document. */
  groupOfDoc = new Map<string, string>()
  /** Taxonomy terms merged into another term (WS-H `mergedInto`): their old URLs redirect to the surviving term. */
  aliases = new Map<string, string>()

  config(site?: string): RoutingConfig | undefined { return this.configs.get(site ?? '') ?? this.configs.values().next().value }
  get(site: string, origin: string, path: string) { return this.byKey.get(routeKey(site, origin, path)) }
  getLoose(site: string, origin: string, path: string) { return this.byLowerKey.get(routeKey(site, origin, path).toLowerCase()) }
  group(site: string, groupId: string): RouteRow[] { return this.byGroup.get(`${site}\u0000${groupId}`) ?? [] }
  /** Rows of the document's translation group on a site (any member id works). */
  groupRowsOf(site: string, id: string): RouteRow[] {
    const g = this.groupOfDoc.get(baseId(id))
    return g ? this.group(site, g) : []
  }
  url(row: Pick<RouteRow, 'site' | 'origin' | 'path'>): string { return absoluteUrl(this.config(row.site) ?? { primaryOrigin: '' }, row.origin, row.path) }

  /** A copy with only the rows `keep` accepts (e.g. types a principal may read). */
  filter(keep: (r: RouteRow) => boolean): RouteIndex {
    const out = new RouteIndex()
    out.configs = this.configs
    out.types = this.types
    out.conflicts = this.conflicts.filter((c) => keep({ type: c.type } as RouteRow))
    out.problems = this.problems.filter((p) => keep({ type: p.type } as RouteRow))
    for (const r of this.rows) if (keep(r)) out.add(r)
    for (const [k, v] of this.groupOfDoc) out.groupOfDoc.set(k, v)
    out.aliases = this.aliases
    return out
  }

  add(row: RouteRow) {
    const key = routeKey(row.site, row.origin, row.path)
    this.rows.push(row)
    this.byKey.set(key, row)
    if (!this.byLowerKey.has(key.toLowerCase())) this.byLowerKey.set(key.toLowerCase(), row)
    const gk = `${row.site}\u0000${row.groupId}`
    let g = this.byGroup.get(gk)
    if (!g) this.byGroup.set(gk, (g = []))
    g.push(row)
  }
}

export const byAge = (a: RouteDoc, b: RouteDoc) => String(a._createdAt ?? '').localeCompare(String(b._createdAt ?? '')) || a._id.localeCompare(b._id)

/** Build every current, fallback and archive URL. Conflicts keep the older document and report the newer one. */
export function buildRouteIndex(input: IndexInput): RouteIndex {
  const idx = new RouteIndex()
  const docsByType = new Map<string, RouteDoc[]>()
  const byId = new Map<string, RouteDoc>()
  for (const d of input.docs) {
    if (!d || typeof d._id !== 'string' || d._id.startsWith('drafts.')) continue
    if (d.mergedInto && input.types.some((t) => t.name === d._type && t.taxonomy)) {
      const to = d.mergedInto as { _ref?: unknown }
      if (typeof to?._ref === 'string') idx.aliases.set(baseId(d._id), baseId(to._ref))
      continue
    }
    byId.set(d._id, d)
    let l = docsByType.get(d._type)
    if (!l) docsByType.set(d._type, (l = []))
    l.push(d)
  }
  const anyCfg = input.configs[0]
  const typeDefs = new Map(input.types.map((t) => [t.name, t]))
  for (const [name, p] of Object.entries(anyCfg?.permalinks ?? {})) {
    const t = typeDefs.get(name)
    if (!t || (t.type && t.type !== 'document') || (t.visibility === 'private' && t.perDocumentVisibility !== true) || !isObj(p) || typeof p.pattern !== 'string') continue
    idx.types.set(name, typeRouteInfo(t, p))
  }
  for (const cfg of input.configs) {
    idx.configs.set(cfg.site, cfg)
    if (!cfg.languages.length) continue
    const langIds = cfg.languages.map((l) => l.id)
    const pending: { row: RouteRow; doc: RouteDoc }[] = []
    const fallbacks: RouteRow[] = []
    for (const [type, info] of idx.types) {
      const permalink = cfg.permalinks[type]
      if (!permalink) continue
      const onSite = (d: RouteDoc) => !info.siteScoped || !cfg.site || (Array.isArray(d._sites) && (d._sites as string[]).includes(cfg.site))
      const docs = (docsByType.get(type) ?? []).filter(onSite).sort(byAge)
      // Document-level groups: lang → member (first by age wins when a language is duplicated).
      const groups = new Map<string, Map<string, RouteDoc>>()
      if (info.documentI18n) for (const d of docs) {
        const g = groupOf(d)
        let m = groups.get(g)
        if (!m) groups.set(g, (m = new Map()))
        const l = langOfDoc(d, cfg.defaultLanguage)
        if (!m.has(l)) m.set(l, d)
      }
      const ctx: PathContext = {
        cfg, info, permalink,
        doc: (id) => { const d = byId.get(id); return d && onSite(d) && d._type === type ? d : undefined },
        translation: (g, l) => groups.get(g)?.get(l),
        any: (id) => byId.get(id),
      }
      const policy = permalink.untranslated ?? cfg.routing.untranslated ?? 'hide'
      const units = info.documentI18n ? [...groups.entries()].map(([g, m]) => ({ group: g, members: m })) : docs.map((d) => ({ group: baseId(d._id), members: null as Map<string, RouteDoc> | null, doc: d }))
      for (const u of units) {
        const present = new Map<string, RouteDoc>()
        for (const lang of cfg.languages) {
          const d = u.members ? u.members.get(lang.id) : (u as { doc: RouteDoc }).doc
          if (!d || !existsIn(d, info, lang.id, cfg.defaultLanguage)) continue
          const r = innerPath(ctx, d, lang.id)
          if (!r.ok) { idx.problems.push({ site: cfg.site, id: baseId(d._id), type, lang: lang.id, code: r.code, message: r.message, field: r.code === 'slug_missing' ? info.slugField : r.code === 'category_missing' ? info.categoryArray : info.parentField }); continue }
          present.set(lang.id, d)
          const placed = placePath(cfg, lang, r.path)
          pending.push({ doc: d, row: { site: cfg.site, ...placed, lang: lang.id, docId: baseId(d._id), groupId: u.group, type, kind: 'current', updatedAt: str(d._updatedAt) } })
        }
        for (const d of present.values()) idx.groupOfDoc.set(baseId(d._id), u.group)
        if (u.members) for (const d of u.members.values()) idx.groupOfDoc.set(baseId(d._id), u.group)
        if (policy !== 'fallback' || !present.size) continue
        for (const lang of cfg.languages) {
          if (present.has(lang.id)) continue
          const src = languageChain(cfg, lang.id, langIds).find((l) => present.has(l))
          if (!src) continue
          const d = present.get(src)!
          const r = innerPath(ctx, d, lang.id, src)
          if (!r.ok) continue
          fallbacks.push({ site: cfg.site, ...placePath(cfg, lang, r.path), lang: lang.id, docId: baseId(d._id), groupId: u.group, type, kind: 'fallback', sourceLang: src, updatedAt: str(d._updatedAt) })
        }
      }
    }
    // Current rows: unique by (site, origin, path). Docs were sorted by age per type; across types the older wins too.
    pending.sort((a, b) => byAge(a.doc, b.doc))
    for (const { row } of pending) {
      const owner = idx.get(row.site, row.origin, row.path)
      if (!owner) { idx.add(row); continue }
      if (owner.docId === row.docId) continue // the same document in two languages (strategy "none"): the first language keeps it
      idx.conflicts.push({ site: row.site, origin: row.origin, path: row.path, url: absoluteUrl(cfg, row.origin, row.path), lang: row.lang, id: row.docId, type: row.type,
        conflictsWith: { id: owner.docId, type: owner.type, lang: owner.lang } })
    }
    for (const row of fallbacks) if (!idx.get(row.site, row.origin, row.path)) idx.add(row)
    for (const [type] of idx.types) {
      const p = cfg.permalinks[type]
      if (!p?.archive) continue
      for (const lang of cfg.languages) {
        const base = patternBase(patternFor(p, lang.id))
        if (!base) continue
        const placed = placePath(cfg, lang, base)
        if (!idx.get(cfg.site, placed.origin, placed.path)) idx.add({ site: cfg.site, ...placed, lang: lang.id, docId: '', groupId: `archive:${type}`, type, kind: 'archive' })
      }
    }
    // TES-248: app-defined routes without params are real pages too (resolver, sitemap); documents keep a path they share.
    for (const [key, byLang] of Object.entries(cfg.pathnames)) {
      if (pathnameParams(key).length) continue
      for (const lang of cfg.languages) {
        const placed = placePath(cfg, lang, byLang[lang.id] === '/' ? '' : byLang[lang.id] ?? key)
        if (!idx.get(cfg.site, placed.origin, placed.path)) idx.add({ site: cfg.site, ...placed, lang: lang.id, docId: '', groupId: `app:${key}`, type: '', kind: 'app' })
      }
    }
  }
  return idx
}

/** Every routing config of a project: one per site, or a single '' site. */
export function routingConfigs(s: SettingsLike): RoutingConfig[] {
  const sites = siteIdsOf(s)
  return sites.length ? sites.map((id) => routingConfig(s, id)) : [routingConfig(s)]
}

/** Language paths of one document computed directly (no index): used for drafts and the Studio preview. */
export function documentPaths(cfg: RoutingConfig, type: TypeLike, doc: RouteDoc, lookup: { doc(id: string): RouteDoc | undefined; translation?(groupId: string, lang: string): RouteDoc | undefined; any?(id: string): RouteDoc | undefined }):
  { lang: string; path?: string; url?: string; kind?: 'current' | 'fallback'; sourceLang?: string; problem?: string; problemCode?: RouteProblem['code'] }[] {
  const permalink = cfg.permalinks[type.name]
  if (!permalink) return []
  const info = typeRouteInfo(type, permalink)
  const ctx: PathContext = { cfg, info, permalink, doc: lookup.doc, translation: lookup.translation ?? (() => undefined), ...(lookup.any ? { any: lookup.any } : {}) }
  const policy = permalink.untranslated ?? cfg.routing.untranslated ?? 'hide'
  const langIds = cfg.languages.map((l) => l.id)
  const memberIn = (l: string) => (info.documentI18n ? (langOfDoc(doc, cfg.defaultLanguage) === l ? doc : ctx.translation(groupOf(doc), l)) : doc)
  const present = new Map<string, RouteDoc>()
  const out: ReturnType<typeof documentPaths> = []
  for (const lang of cfg.languages) {
    const d = memberIn(lang.id)
    if (!d || !existsIn(d, info, lang.id, cfg.defaultLanguage)) { out.push({ lang: lang.id }); continue }
    const r = innerPath(ctx, d, lang.id)
    if (!r.ok) { out.push({ lang: lang.id, problem: r.message, problemCode: r.code }); continue }
    present.set(lang.id, d)
    const placed = placePath(cfg, lang, r.path)
    out.push({ lang: lang.id, path: placed.path, url: absoluteUrl(cfg, placed.origin, placed.path), kind: 'current' })
  }
  if (policy === 'fallback') for (const e of out) {
    if (e.path || e.problem) continue
    const src = languageChain(cfg, e.lang, langIds).find((l) => present.has(l))
    if (!src) continue
    const r = innerPath(ctx, present.get(src)!, e.lang, src)
    if (!r.ok) continue
    const placed = placePath(cfg, cfg.languages.find((l) => l.id === e.lang)!, r.path)
    Object.assign(e, { path: placed.path, url: absoluteUrl(cfg, placed.origin, placed.path), kind: 'fallback', sourceLang: src })
  }
  return out
}

/** Public routing snapshot (no secrets): what the Next proxy embeds (`separe routes pull`). */
export interface PublicRoutingConfig {
  site: string
  strategy: Strategy
  trailingSlash: Routing['trailingSlash']
  detectLanguage: boolean
  defaultLanguage: string
  primaryOrigin: string
  xDefault: NonNullable<Routing['xDefault']>
  languages: { id: string; tag: string; nativeName: string; title: string; prefix: string; dir: 'ltr' | 'rtl'; flag?: string; origin: string; isDefault: boolean; root: string }[]
  /** Type → per-language archive base (`{ post: { en: "/blog", sk: "/clanky" } }`), for types with `archive: true`. */
  archives: Record<string, Record<string, string>>
  patterns: Record<string, Record<string, string>>
  /** TES-248: strategy `query` only: the language parameter. */
  queryParam?: string
  /** TES-248: app-defined routes, internal path → language → language-relative public pattern. */
  pathnames?: Record<string, Record<string, string>>
}

export function publicConfig(cfg: RoutingConfig): PublicRoutingConfig {
  const archives: PublicRoutingConfig['archives'] = {}
  const patterns: PublicRoutingConfig['patterns'] = {}
  for (const [type, p] of Object.entries(cfg.permalinks)) {
    if (!isObj(p) || typeof p.pattern !== 'string') continue
    patterns[type] = Object.fromEntries(cfg.languages.map((l) => [l.id, patternFor(p, l.id)]))
    if (p.archive) archives[type] = Object.fromEntries(cfg.languages.map((l) => [l.id, placePath(cfg, l, patternBase(patternFor(p, l.id))).path]))
  }
  return {
    site: cfg.site, strategy: cfg.routing.strategy, trailingSlash: cfg.routing.trailingSlash, detectLanguage: !!cfg.routing.detectLanguage,
    defaultLanguage: cfg.defaultLanguage, primaryOrigin: cfg.primaryOrigin, xDefault: cfg.routing.xDefault ?? 'default-language',
    languages: cfg.languages.map((l) => ({ id: l.id, tag: l.tag, nativeName: l.nativeName, title: l.title, prefix: l.prefix, dir: l.dir, ...(l.flag ? { flag: l.flag } : {}),
      origin: l.origin, isDefault: l.isDefault, root: placePath(cfg, l, '').path })),
    archives, patterns,
    ...(cfg.routing.strategy === 'query' ? { queryParam: queryParamOf(cfg) } : {}),
    ...(Object.keys(cfg.pathnames).length ? { pathnames: cfg.pathnames } : {}),
  }
}
