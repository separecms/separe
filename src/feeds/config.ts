// 0.99 (TES-557): what feeds a project has. Two sources, one resolver:
//   - the schema: `options.feed` on a document type (the code default). `false` locks the type off (the Studio, the API
//     and MCP refuse to switch it on); `true` or `{ limit?, fullContent?, title?, description?, fields? }` switches it
//     on and sets its defaults; `fields` maps the item's parts to fields (title, summary, content, image, author,
//     categories, published, updated) and is the schema's alone.
//   - the settings: `settings.feeds` (Settings › Feeds, PATCH /v1/projects/:pid/feeds, MCP update_settings section
//     "feeds"), with per-site overrides in `settings.feeds.sites: [{ site, … }]`.
// Precedence, per value: a site's override, then the project's settings, then the schema's options.feed, then the
// built-in default. Two things no setting overrides: `options.feed: false` and private types (never a feed).
// Opt-in: no type has a feed until the schema or the settings switch it on. Docs: docs/guides/feeds.md.
import type { FieldDef, TypeDef } from '../schema/types.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import type { Project, ProjectSettings } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { stampKey } from '../cache/computed.ts'
import { servedFromOf, type ServedFrom } from '../i18n/sitemap.ts'
import { featuredImageField } from '../schema/featured.ts'
import { documentTitle, titleField } from '../schema/title.ts'
import { publishDates } from '../schema/dates.ts'
import { isPrivateType } from '../content/visibility.ts'
import { authorIds, authorsOf, authorshipField } from '../schema/byline.ts' // TES-569

export const FEED_FORMATS = ['rss', 'atom', 'json'] as const
export type FeedFormat = (typeof FEED_FORMATS)[number]
/** The file name of each format on the website and on Separe: `feed.xml`, `feed.atom`, `feed.json`. */
export const FEED_EXT: Record<FeedFormat, string> = { rss: 'xml', atom: 'atom', json: 'json' }
export const FEED_MIME: Record<FeedFormat, string> = { rss: 'application/rss+xml', atom: 'application/atom+xml', json: 'application/feed+json' }
export { DEFAULT_LIMIT, MAX_LIMIT } from './option.ts'
import { DEFAULT_LIMIT, MAX_LIMIT } from './option.ts'

/** The values a feed takes (project, site or type level). */
export interface FeedValues { limit?: number; fullContent?: boolean; title?: string; description?: string }
export interface TypeFeedSettings extends FeedValues { enabled?: boolean }
export interface SiteFeedSettings { site: string; enabled?: boolean; servedFrom?: ServedFrom; title?: string; description?: string; types?: Record<string, TypeFeedSettings>; custom?: Record<string, SiteCustomSettings> }
export interface FeedSettings extends FeedValues {
  /** The formats served (default all three). */
  formats?: FeedFormat[]
  /** The site-wide feed of every switched-on type (default on). */
  siteFeed?: boolean
  /** A feed per taxonomy term (the items that reference it). Default off. */
  terms?: boolean
  /** A feed per author document (the items that reference it). Default off. */
  authors?: boolean
  /** WebSub hub URL: feeds carry rel="hub" and each publish pings it. Unset: no WebSub. */
  hub?: string
  /** Where the website's feeds are served: the website (default; it proxies or rewrites to Separe) or Separe itself. */
  servedFrom?: ServedFrom
  types?: Record<string, TypeFeedSettings>
  sites?: SiteFeedSettings[]
  /** 0.100 (TES-656): custom feeds (XML, JSON, CSV) by name: src/feeds/custom-config.ts. */
  custom?: Record<string, CustomFeedSettings>
}

export { feedOption, checkFeedOption, type FeedFields, type FeedOption } from './option.ts'
import { feedOption, valueIssues, type FeedFields, type FeedOption } from './option.ts'
import { normalizeCustomFeeds, normalizeSiteCustom, type CustomFeedSettings, type SiteCustomSettings } from './custom-config.ts'

// ------------------------------------------------------------------------------------------------ settings validation

const invalid = (field: string, message: string, hint?: string) => new SepareError(400, 'invalid_feed_settings', message, { details: { field },
  hint: hint ?? 'feeds: { formats?: ["rss","atom","json"], limit?: 1–100, fullContent?, title?, description?, siteFeed?, terms?, authors?, hub?: "https://…" | null, servedFrom?: "website" | "separe", types?: { <type>: { enabled?, limit?, fullContent?, title?, description? } }, sites?: [{ site, enabled?, servedFrom?, title?, description?, types?, custom? }], custom?: { "<name>": { type, fields: [{ name, path }], formats?: ["xml","json","csv"], … } } }' })

const TYPE_KEYS = ['enabled', 'limit', 'fullContent', 'title', 'description']
const SITE_KEYS = ['site', 'enabled', 'servedFrom', 'title', 'description', 'types', 'custom']
const TOP_KEYS = ['formats', 'limit', 'fullContent', 'title', 'description', 'siteFeed', 'terms', 'authors', 'hub', 'servedFrom', 'types', 'sites', 'custom']

/** A hub URL: http(s), no credentials or fragment, at most 500 characters. (Its address is checked when saved and on every ping.) */
export function checkHubUrl(v: unknown): string {
  if (typeof v !== 'string' || v.length > 500) throw invalid('hub', 'hub must be the URL of a WebSub hub (at most 500 characters)', 'For example "https://pubsubhubbub.appspot.com/"; null turns WebSub off')
  let u: URL
  try { u = new URL(v) } catch { throw invalid('hub', `hub "${v.slice(0, 80)}" is not a URL`, 'For example "https://pubsubhubbub.appspot.com/"') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw invalid('hub', 'hub must be an http(s) URL', 'For example "https://pubsubhubbub.appspot.com/"')
  if (u.username || u.password || u.hash) throw invalid('hub', 'hub takes no credentials or fragment', 'Give the hub\'s publish URL, e.g. "https://pubsubhubbub.appspot.com/"')
  return u.toString()
}

function typesOf(v: unknown, at: string): Record<string, TypeFeedSettings> {
  if (!isObj(v)) throw invalid(at, `${at} must be an object: { "<type>": { enabled?, limit?, fullContent?, title?, description? } }`)
  const out: Record<string, TypeFeedSettings> = {}
  for (const [name, t] of Object.entries(v)) {
    if (t === null) continue
    if (!isObj(t)) throw invalid(`${at}.${name}`, `${at}.${name} must be an object: { enabled?, limit?, fullContent?, title?, description? }`)
    for (const k of Object.keys(t)) if (!TYPE_KEYS.includes(k)) throw invalid(`${at}.${name}.${k}`, `Unknown feed setting "${k}" of type ${name}`, `A type takes ${TYPE_KEYS.join(', ')}`)
    if (t.enabled !== undefined && t.enabled !== null && typeof t.enabled !== 'boolean') throw invalid(`${at}.${name}.enabled`, 'enabled must be true or false')
    const bad = valueIssues(t, `${at}.${name}`)[0]
    if (bad) throw invalid(bad.field, bad.message)
    out[name] = clean(t) as TypeFeedSettings
  }
  return out
}

/** Drop null values (null clears a key in a merge). */
const clean = (o: Obj): Obj => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined))

/**
 * Validate the stored shape of `settings.feeds` (400 invalid_feed_settings). Structure only: which types may have a
 * feed is checked against the schema by `checkFeedChanges` (the feeds route); the resolver never gives a locked or
 * private type a feed whatever is stored.
 */
export function normalizeFeedSettings(v: unknown): FeedSettings | null {
  if (v === null || v === undefined) return null
  if (!isObj(v)) throw invalid('feeds', 'feeds must be an object')
  for (const k of Object.keys(v)) if (!TOP_KEYS.includes(k)) throw invalid(k, `Unknown feed setting "${k}"`)
  const out: Obj = {}
  const bad = valueIssues(v, '')[0]
  if (bad) throw invalid(bad.field, bad.message)
  for (const k of ['limit', 'fullContent', 'title', 'description']) if (v[k] !== undefined && v[k] !== null) out[k] = v[k]
  if (v.formats !== undefined && v.formats !== null) {
    if (!Array.isArray(v.formats) || !v.formats.length || v.formats.some((f) => !(FEED_FORMATS as readonly unknown[]).includes(f))) throw invalid('formats', 'formats must be a non-empty list of rss, atom and json')
    out.formats = FEED_FORMATS.filter((f) => (v.formats as unknown[]).includes(f))
  }
  for (const k of ['siteFeed', 'terms', 'authors']) {
    if (v[k] === undefined || v[k] === null) continue
    if (typeof v[k] !== 'boolean') throw invalid(k, `${k} must be true or false`)
    out[k] = v[k]
  }
  if (v.hub !== undefined && v.hub !== null && v.hub !== '') out.hub = checkHubUrl(v.hub)
  if (v.servedFrom !== undefined && v.servedFrom !== null) {
    if (v.servedFrom !== 'website' && v.servedFrom !== 'separe') throw invalid('servedFrom', 'servedFrom must be "website" (the website serves its feeds) or "separe" (the self links point at Separe\'s route)')
    out.servedFrom = v.servedFrom
  }
  if (v.types !== undefined && v.types !== null) out.types = typesOf(v.types, 'types')
  if (v.sites !== undefined && v.sites !== null) {
    if (!Array.isArray(v.sites)) throw invalid('sites', 'sites must be a list of { site, enabled?, servedFrom?, title?, description?, types? }')
    const seen = new Set<string>()
    out.sites = v.sites.map((s, i) => {
      if (!isObj(s) || typeof s.site !== 'string' || !s.site) throw invalid(`sites[${i}].site`, 'Each entry needs site: the id of a site (Settings › Websites)')
      if (seen.has(s.site)) throw invalid(`sites[${i}].site`, `"${s.site}" has two entries; keep one`)
      seen.add(s.site)
      for (const k of Object.keys(s)) if (!SITE_KEYS.includes(k)) throw invalid(`sites[${i}].${k}`, `Unknown per-site feed setting "${k}"`, `A site entry takes ${SITE_KEYS.join(', ')}`)
      if (s.enabled !== undefined && s.enabled !== null && typeof s.enabled !== 'boolean') throw invalid(`sites[${i}].enabled`, 'enabled must be true or false (false: this site has no feeds)')
      if (s.servedFrom !== undefined && s.servedFrom !== null && s.servedFrom !== 'website' && s.servedFrom !== 'separe') throw invalid(`sites[${i}].servedFrom`, 'servedFrom must be "website" or "separe"')
      const b = valueIssues(s, `sites[${i}]`).find((x) => !/\.(limit|fullContent)$/.test(x.field))
      if (b) throw invalid(b.field, b.message)
      const e = clean({ site: s.site, enabled: s.enabled, servedFrom: s.servedFrom, title: s.title, description: s.description })
      if (s.types !== undefined && s.types !== null) e.types = typesOf(s.types, `sites[${i}].types`)
      if (s.custom !== undefined && s.custom !== null) { const cu = normalizeSiteCustom(s.custom, `sites[${i}].custom`); if (Object.keys(cu).length) e.custom = cu }
      return e as unknown as SiteFeedSettings
    })
  }
  if (v.custom !== undefined && v.custom !== null) { const cu = normalizeCustomFeeds(v.custom, 'custom'); if (Object.keys(cu).length) out.custom = cu }
  return Object.keys(out).length ? (out as FeedSettings) : null
}

/** The project's stored feed settings (or none). */
export const feedSettingsOf = (s: Partial<ProjectSettings> | undefined): FeedSettings => (isObj((s as Obj | undefined)?.feeds) ? (s as Obj).feeds as FeedSettings : {})

/** Everything about the settings a feed depends on (part of every memo key and ETag). */
export const feedsStamp = (project: Pick<Project, 'name' | 'settings'>) => stampKey(project.name, feedSettingsOf(project.settings), (project.settings.sites ?? []).map((s) => [s.id, s.name, s.url]))

// ------------------------------------------------------------------------------------------------ resolution

/** Why a type has no feed and cannot get one, or why it has none now. */
export type FeedUnavailable = 'private' | 'locked' | 'no_urls'

export interface TypeFeedState {
  type: string
  /** The type's title in the schema. */
  typeTitle: string
  /** The feed's title when one is set (else the type's title and the site's). */
  title?: string
  /** The type has a feed on this site. */
  enabled: boolean
  /** Set when the switch cannot turn on: a private type, `options.feed: false` or no URLs (no permalink). */
  unavailable?: FeedUnavailable
  /** The level that decided `enabled`: the default (off), the schema, the project's settings or the site's. */
  source: 'default' | 'schema' | 'settings' | 'site'
  limit: number
  fullContent: boolean
  description?: string
  /** What the schema sets for this type (`options.feed`), for the Studio's "set in code" notes. */
  schema: false | FeedOption | null
  fields: ResolvedFields
}

/** The fields an item is read from (field names; `categories` and `authors` may be several). */
export interface ResolvedFields { title?: string; summary?: string; content?: string; image?: string; authors: string[]; categories: string[]; published?: string; updated?: string }

export interface SiteFeedConfig {
  site: string
  enabled: boolean
  formats: FeedFormat[]
  siteFeed: boolean
  terms: boolean
  authors: boolean
  hub: string | null
  servedFrom: ServedFrom
  title?: string
  description?: string
  limit: number
  fullContent: boolean
  types: TypeFeedState[]
}

export const UNAVAILABLE_REASON: Record<FeedUnavailable, string> = {
  private: 'Private type: its documents are never public, so it has no feed',
  locked: 'The schema turns its feed off (options.feed: false)',
  no_urls: 'No URLs: give the type a permalink in Settings › Languages & URLs',
}

const has = (t: TypeDef, name: string, kinds?: string[]) => (t.fields ?? []).find((f) => f?.name === name && (!kinds || kinds.includes(f.type)))
const isBlocks = (f: FieldDef) => f.type === 'array' && (f.of ?? []).some((m) => m.type === 'block')
const refTargets = (f: FieldDef): string[] => {
  if (f.type === 'reference' || f.type === 'byline') return (f.to ?? []).map((x) => x.type) // TES-569: a byline's people
  if (f.type === 'array') return (f.of ?? []).flatMap((m) => (m.type === 'reference' ? ((m as { to?: { type: string }[] }).to ?? []).map((x) => x.type) : []))
  return []
}
const isStringList = (f: FieldDef) => f.type === 'array' && (f.of ?? []).length > 0 && (f.of ?? []).every((m) => m.type === 'string')

/** The fields of an item: `options.feed.fields`, else what the type's fields suggest. */
export function resolveFields(t: TypeDef, schema: SchemaIndex, opt?: FeedFields): ResolvedFields {
  const fields = (t.fields ?? []).filter(Boolean)
  const first = (names: string[], kinds?: string[]) => names.find((n) => has(t, n, kinds))
  const title = opt?.title ?? titleField(t)
  const summary = opt?.summary ?? first(['excerpt', 'summary', 'description', 'lead', 'intro', 'standfirst', 'subtitle'], ['string', 'text'])
  const blocks = fields.filter(isBlocks)
  const content = opt?.content ?? (blocks.find((f) => ['body', 'content', 'text'].includes(f.name)) ?? blocks[0])?.name
  const image = opt?.image ?? featuredImageField(t) ?? (fields.find((f) => f.type === 'image' && ['mainImage', 'image', 'coverImage', 'heroImage', 'cover'].includes(f.name)) ?? fields.find((f) => f.type === 'image'))?.name
  // TES-569: the type's authorship field (a byline, options.byline, or a reference named author or authors), unless options.feed names one.
  const own = authorshipField(t)
  const authors = opt?.author ? [opt.author] : own ? [own.field.name] : []
  const termTypes = new Set(schema.taxonomies().map((x) => x.name))
  const categories = opt?.categories ?? fields.filter((f) => (f.name === 'categories' || f.name === 'tags' || refTargets(f).some((x) => termTypes.has(x))) && (refTargets(f).length > 0 || isStringList(f))).map((f) => f.name)
  const dates = publishDates(t)
  const published = opt?.published ?? dates.published?.name ?? first(['publishedAt', 'published', 'date'], ['date', 'datetime'])
  const updated = opt?.updated ?? dates.updated?.name
  return { title, summary, content, image, authors, categories, published, updated }
}

/**
 * TES-569: the authors of an item, lead author first: the feed's author field (the type's authorship field, or the one
 * options.feed names) read by authorsOf, role "author" only (photos and editing credits are not an item's authors).
 */
export function itemAuthorIds(doc: Obj | null | undefined, t: Pick<TypeDef, 'fields'> | undefined, fields: Pick<ResolvedFields, 'authors'>): string[] {
  const name = fields.authors[0]
  return name && t ? authorIds(authorsOf(doc, { fields: t.fields, options: { byline: name } })) : []
}

/** TES-1004: how a feed names a term, an author or a linked document: its title in the feed's language, else in the default one; '' when it has none. */
export const feedDocTitle = (schema: SchemaIndex, d: Obj | undefined, lang: string, defaultLang: string): string =>
  documentTitle(d && schema.get(String(d._type)), d, [lang, defaultLang])

/** The types an author or category field points at (term and author feeds are of these types). */
export function targetTypes(t: TypeDef, names: string[]): string[] {
  return [...new Set((t.fields ?? []).filter((f) => f && names.includes(f.name)).flatMap(refTargets))]
}

/** The types a feed can be about: document types that are not singletons or forms (shown in the settings, in order). */
export function feedCandidates(schema: SchemaIndex): TypeDef[] {
  return schema.documentTypes().filter((t) => !t.singleton && !(t as { form?: unknown }).form)
}

/**
 * The feeds of one site: the project's settings with the site's overrides over the schema's options.feed. `routed`
 * are the types with a permalink (only they have item links).
 */
export function siteFeedConfig(settings: Partial<ProjectSettings>, schema: SchemaIndex, site: string, routed: Set<string>): SiteFeedConfig {
  const f = feedSettingsOf(settings)
  const s = (f.sites ?? []).find((x) => x.site === site)
  const limit = clampLimit(f.limit)
  const fullContent = f.fullContent === true
  const types: TypeFeedState[] = feedCandidates(schema).map((t) => {
    const schemaOpt = feedOption(t)
    const project = f.types?.[t.name]
    const own = s?.types?.[t.name]
    const unavailable: FeedUnavailable | undefined = isPrivateType(t) ? 'private' : schemaOpt === false ? 'locked' : !routed.has(t.name) ? 'no_urls' : undefined
    let enabled = false
    let source: TypeFeedState['source'] = 'default'
    if (schemaOpt && schemaOpt.enabled !== false) { enabled = true; source = 'schema' }
    if (typeof project?.enabled === 'boolean') { enabled = project.enabled; source = 'settings' }
    if (typeof own?.enabled === 'boolean') { enabled = own.enabled; source = 'site' }
    if (unavailable) enabled = false
    const opt = schemaOpt || undefined
    return {
      type: t.name, typeTitle: t.title ?? t.name, enabled, ...(unavailable ? { unavailable } : {}), source,
      limit: clampLimit(own?.limit ?? project?.limit ?? opt?.limit ?? limit),
      fullContent: own?.fullContent ?? project?.fullContent ?? opt?.fullContent ?? fullContent,
      ...pick('title', own?.title ?? project?.title ?? opt?.title), ...pick('description', own?.description ?? project?.description ?? opt?.description),
      schema: schemaOpt === undefined ? null : schemaOpt,
      fields: resolveFields(t, schema, opt?.fields),
    }
  })
  return {
    site, enabled: s?.enabled !== false, formats: f.formats?.length ? [...f.formats] : [...FEED_FORMATS], siteFeed: f.siteFeed !== false, terms: f.terms === true, authors: f.authors === true,
    hub: f.hub ?? null, servedFrom: servedFromOf(s?.servedFrom ?? f.servedFrom), ...pick('title', s?.title ?? f.title), ...pick('description', s?.description ?? f.description),
    limit, fullContent, types,
  }
}

const pick = (k: string, v: unknown) => (typeof v === 'string' && v ? { [k]: v } : {})
export const clampLimit = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(MAX_LIMIT, Math.max(1, Math.floor(n))) : DEFAULT_LIMIT)

/**
 * A settings change against the schema (the feeds route and MCP): switching a type on that cannot have a feed is
 * refused (409 feed_locked, 409 feed_private_type, 409 feed_no_urls); an unknown type or site is 400.
 */
export function checkFeedChanges(next: FeedSettings, schema: SchemaIndex, siteIds: string[], routed: Set<string>) {
  const types = new Map(feedCandidates(schema).map((t) => [t.name, t]))
  const check = (map: Record<string, TypeFeedSettings> | undefined, at: string) => {
    for (const [name, v] of Object.entries(map ?? {})) {
      const t = types.get(name)
      if (!t) throw invalid(`${at}.${name}`, `"${name}" is not a document type that can have a feed`, `Types: ${[...types.keys()].join(', ') || 'none'} (singletons and form types have no feed)`)
      if (v.enabled !== true) continue
      if (isPrivateType(t)) throw new SepareError(409, 'feed_private_type', `${t.title ?? name} is a private type: it never has a feed`, { details: { type: name, field: `${at}.${name}.enabled` }, hint: 'Feeds are public. Only public types (and the public documents of types with per-document visibility) can have one' })
      if (feedOption(t) === false) throw new SepareError(409, 'feed_locked', `The schema turns the feed of ${t.title ?? name} off (options.feed: false)`, { details: { type: name, field: `${at}.${name}.enabled` }, hint: `Remove options.feed: false from the type "${name}" in the schema (separe.config.ts, then separe schema deploy) to switch it on here` })
      if (!routed.has(name)) throw new SepareError(409, 'feed_no_urls', `${t.title ?? name} has no URLs, so its items would have no links`, { details: { type: name, field: `${at}.${name}.enabled` }, hint: `Give "${name}" a permalink first: Settings › Languages & URLs (MCP update_settings { section: "i18n" }, permalinks: { "${name}": { "pattern": "/${name}/{slug}" } })` })
    }
  }
  check(next.types, 'types')
  for (const [i, s] of (next.sites ?? []).entries()) {
    if (!siteIds.includes(s.site)) throw invalid(`sites[${i}].site`, `Unknown site "${s.site}"`, `Sites: ${siteIds.filter(Boolean).join(', ') || 'none'} (Settings › Websites)`)
    check(s.types, `sites[${i}].types`)
  }
}
