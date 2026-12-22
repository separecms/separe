// 0.100 (TES-656): custom feeds. One document type exported in a format the project defines (XML, JSON or CSV), with
// elements or columns mapped to field paths (src/feeds/custom-paths.ts). No presets: the project names every element.
// Two sources, like the other feeds (src/feeds/config.ts):
//   - the schema: `options.customFeeds: [{ name, title?, description?, formats?, limit?, xml?, csv?, fields, enabled? }]`
//     on a document type. On by default; its fields, `xml` and `csv` are the schema's alone.
//   - the settings: `settings.feeds.custom: { "<name>": { … } }`. For a feed of the schema: enabled, title,
//     description, limit, formats. Any other name is a feed of the settings: `type` and `fields` are required.
//     Per site: `settings.feeds.sites[].custom: { "<name>": { enabled?, title?, description?, limit? } }`.
// `options.feed: false` locks every feed of the type, the custom ones too; private types never have one.
// Docs: docs/guides/feeds.md#custom-feeds.
import type { TypeDef } from '../schema/types.ts'
import type { MetaIssue } from '../schema/fields/index.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { feedOption } from './option.ts'
import { checkPath, pathSuggestions } from './custom-paths.ts'

export const CUSTOM_FORMATS = ['xml', 'json', 'csv'] as const
export type CustomFormat = (typeof CUSTOM_FORMATS)[number]
export const CUSTOM_MIME: Record<CustomFormat, string> = { xml: 'application/xml', json: 'application/json', csv: 'text/csv' }
export const CUSTOM_DEFAULT_LIMIT = 1000
export const CUSTOM_MAX_LIMIT = 10_000
/** At most this many custom feeds per project (schema and settings together) and fields per feed. */
export const MAX_CUSTOM_FEEDS = 50
export const MAX_CUSTOM_FIELDS = 100
/** A feed's name: its file name in the URL (`/feeds/<name>.csv`). */
export const CUSTOM_NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
const DELIMITERS = [',', ';', '\t']
const MAX_TITLE = 200
const MAX_DESCRIPTION = 1000
const MAX_VALUE = 1000

/** One element, key or column: `name` and where its value comes from (`path`, or a fixed `value`). */
export interface CustomField { name: string; path?: string; value?: string; html?: boolean }
export interface CustomXml { root?: string; item?: string; namespaces?: Record<string, string>; attributes?: Record<string, string> }
export interface CustomCsv { delimiter?: string; listSeparator?: string; bom?: boolean }
interface CustomValues { title?: string; description?: string; limit?: number; formats?: CustomFormat[] }
/** `options.customFeeds[]` in the schema. */
export interface CustomFeedDef extends CustomValues { name: string; enabled?: boolean; xml?: CustomXml; csv?: CustomCsv; fields: CustomField[] }
/** `settings.feeds.custom.<name>`. */
export interface CustomFeedSettings extends CustomValues { enabled?: boolean; type?: string; xml?: CustomXml; csv?: CustomCsv; fields?: CustomField[] }
/** `settings.feeds.sites[].custom.<name>`. */
export interface SiteCustomSettings { enabled?: boolean; title?: string; description?: string; limit?: number }

const DEF_KEYS = ['name', 'enabled', 'title', 'description', 'limit', 'formats', 'xml', 'csv', 'fields']
const SETTINGS_KEYS = ['type', 'enabled', 'title', 'description', 'limit', 'formats', 'xml', 'csv', 'fields']
/** What settings may change on a feed of the schema. */
const OVERRIDE_KEYS = ['enabled', 'title', 'description', 'limit', 'formats']
const SITE_KEYS = ['enabled', 'title', 'description', 'limit']
const FIELD_KEYS = ['name', 'path', 'value', 'html']
const XML_KEYS = ['root', 'item', 'namespaces', 'attributes']
const CSV_KEYS = ['delimiter', 'listSeparator', 'bom']

const EXAMPLE = '{ "products": { "type": "product", "formats": ["xml", "csv"], "xml": { "root": "products", "item": "product" }, "fields": [{ "name": "id", "path": "_id" }, { "name": "title", "path": "title" }, { "name": "price", "path": "price.amount" }, { "name": "link", "path": "_url" }] } }'

export const invalidCustom = (field: string, message: string, hint?: string) => new SepareError(400, 'invalid_feed_settings', message, {
  details: { field }, hint: hint ?? `custom: ${EXAMPLE} (docs/guides/feeds.md#custom-feeds)`,
})

// ------------------------------------------------------------------------------------------------ shape

type Issue = { field: string; message: string }

function valueIssues(v: Obj, at: string, keys: string[]): Issue[] {
  const out: Issue[] = []
  const f = (k: string) => `${at}.${k}`
  const set = (k: string) => keys.includes(k) && v[k] !== undefined && v[k] !== null
  if (set('enabled') && typeof v.enabled !== 'boolean') out.push({ field: f('enabled'), message: 'enabled must be true or false' })
  if (set('limit') && (typeof v.limit !== 'number' || !Number.isInteger(v.limit) || v.limit < 1 || v.limit > CUSTOM_MAX_LIMIT)) out.push({ field: f('limit'), message: `limit must be a whole number from 1 to ${CUSTOM_MAX_LIMIT.toLocaleString('en')} (items per feed; default ${CUSTOM_DEFAULT_LIMIT.toLocaleString('en')})` })
  if (set('title') && (typeof v.title !== 'string' || v.title.length > MAX_TITLE)) out.push({ field: f('title'), message: `title must be text of at most ${MAX_TITLE} characters` })
  if (set('description') && (typeof v.description !== 'string' || v.description.length > MAX_DESCRIPTION)) out.push({ field: f('description'), message: `description must be text of at most ${MAX_DESCRIPTION} characters` })
  if (set('formats') && (!Array.isArray(v.formats) || !v.formats.length || v.formats.some((x) => !(CUSTOM_FORMATS as readonly unknown[]).includes(x)))) out.push({ field: f('formats'), message: 'formats must be a non-empty list of xml, json and csv' })
  if (set('type') && (typeof v.type !== 'string' || !v.type)) out.push({ field: f('type'), message: 'type must name a document type' })
  if (set('fields')) {
    if (!Array.isArray(v.fields) || !v.fields.length || v.fields.length > MAX_CUSTOM_FIELDS) out.push({ field: f('fields'), message: `fields must be a list of 1 to ${MAX_CUSTOM_FIELDS} entries: { name, path } or { name, value }` })
    else v.fields.forEach((x, i) => {
      const at2 = `${f('fields')}[${i}]`
      if (!isObj(x)) return out.push({ field: at2, message: 'Each field is { name, path } (or { name, value } for a fixed value; html: true for Portable Text as HTML)' })
      for (const k of Object.keys(x)) if (!FIELD_KEYS.includes(k)) out.push({ field: `${at2}.${k}`, message: `Unknown key "${k}" of a field. A field takes ${FIELD_KEYS.join(', ')}` })
      if (typeof x.name !== 'string' || !x.name.trim() || x.name.length > 100) out.push({ field: `${at2}.name`, message: 'name must be the element, key or column name (1 to 100 characters)' })
      const hasPath = x.path !== undefined && x.path !== null
      const hasValue = x.value !== undefined && x.value !== null
      if (hasPath === hasValue) out.push({ field: at2, message: 'A field takes either path (a field path such as "price.amount") or value (fixed text)' })
      if (hasPath && typeof x.path !== 'string') out.push({ field: `${at2}.path`, message: 'path must be a field path such as "title", "price.amount", "gallery[]" or "author->name"' })
      if (hasValue && (typeof x.value !== 'string' || x.value.length > MAX_VALUE)) out.push({ field: `${at2}.value`, message: `value must be text of at most ${MAX_VALUE} characters` })
      if (x.html !== undefined && x.html !== null && typeof x.html !== 'boolean') out.push({ field: `${at2}.html`, message: 'html must be true or false' })
    })
  }
  if (set('xml')) {
    if (!isObj(v.xml)) out.push({ field: f('xml'), message: 'xml must be { root?, item?, namespaces?, attributes? }' })
    else {
      for (const k of Object.keys(v.xml)) if (!XML_KEYS.includes(k)) out.push({ field: `${f('xml')}.${k}`, message: `Unknown key "${k}" of xml. xml takes ${XML_KEYS.join(', ')}` })
      for (const k of ['root', 'item']) if (v.xml[k] !== undefined && v.xml[k] !== null && typeof v.xml[k] !== 'string') out.push({ field: `${f('xml')}.${k}`, message: `xml.${k} must be an element name` })
      for (const k of ['namespaces', 'attributes']) {
        const m = v.xml[k]
        if (m === undefined || m === null) continue
        if (!isObj(m) || Object.keys(m).length > 20 || Object.values(m).some((x) => typeof x !== 'string' || x.length > 500)) out.push({ field: `${f('xml')}.${k}`, message: `xml.${k} must be an object of at most 20 { "<name>": "<text>" } entries` })
      }
    }
  }
  if (set('csv')) {
    if (!isObj(v.csv)) out.push({ field: f('csv'), message: 'csv must be { delimiter?, listSeparator?, bom? }' })
    else {
      for (const k of Object.keys(v.csv)) if (!CSV_KEYS.includes(k)) out.push({ field: `${f('csv')}.${k}`, message: `Unknown key "${k}" of csv. csv takes ${CSV_KEYS.join(', ')}` })
      if (v.csv.delimiter !== undefined && v.csv.delimiter !== null && !DELIMITERS.includes(v.csv.delimiter as string)) out.push({ field: `${f('csv')}.delimiter`, message: 'csv.delimiter must be ",", ";" or "\\t" (default ",")' })
      if (v.csv.listSeparator !== undefined && v.csv.listSeparator !== null && (typeof v.csv.listSeparator !== 'string' || !v.csv.listSeparator || v.csv.listSeparator.length > 5)) out.push({ field: `${f('csv')}.listSeparator`, message: 'csv.listSeparator must be 1 to 5 characters (default "|")' })
      if (v.csv.bom !== undefined && v.csv.bom !== null && typeof v.csv.bom !== 'boolean') out.push({ field: `${f('csv')}.bom`, message: 'csv.bom must be true or false' })
    }
  }
  return out
}

/** Drop null values (null clears a key in a merge), one level into xml and csv. */
function clean(o: Obj): Obj {
  const out: Obj = {}
  for (const [k, v] of Object.entries(o)) {
    if (v === null || v === undefined) continue
    if (k === 'fields' && Array.isArray(v)) out[k] = v.map((x) => clean(x as Obj))
    else if ((k === 'xml' || k === 'csv') && isObj(v)) { const c = clean(v); if (Object.keys(c).length) out[k] = c }
    else if (k === 'formats' && Array.isArray(v)) out[k] = CUSTOM_FORMATS.filter((x) => (v as unknown[]).includes(x))
    else out[k] = v
  }
  return out
}

/** `settings.feeds.custom` (structure only: the schema check is `checkCustomFeedChanges`). 400 invalid_feed_settings. */
export function normalizeCustomFeeds(v: unknown, at = 'custom'): Record<string, CustomFeedSettings> {
  if (!isObj(v)) throw invalidCustom(at, `${at} must be an object: { "<name>": { type, fields, … } }`)
  const out: Record<string, CustomFeedSettings> = {}
  for (const [name, e] of Object.entries(v)) {
    if (e === null) continue
    if (!CUSTOM_NAME.test(name)) throw invalidCustom(`${at}.${name}`, `"${name}" is not a feed name: lowercase letters, digits and hyphens, up to 64 characters (it is the file name: /feeds/${name.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}.csv)`)
    if (!isObj(e)) throw invalidCustom(`${at}.${name}`, `${at}.${name} must be an object`)
    for (const k of Object.keys(e)) if (!SETTINGS_KEYS.includes(k)) throw invalidCustom(`${at}.${name}.${k}`, `Unknown custom feed setting "${k}"`, `A custom feed takes ${SETTINGS_KEYS.join(', ')}`)
    const bad = valueIssues(e, `${at}.${name}`, SETTINGS_KEYS)[0]
    if (bad) throw invalidCustom(bad.field, bad.message)
    out[name] = clean(e) as CustomFeedSettings
  }
  if (Object.keys(out).length > MAX_CUSTOM_FEEDS) throw invalidCustom(at, `At most ${MAX_CUSTOM_FEEDS} custom feeds per project`)
  return out
}

/** `settings.feeds.sites[i].custom`. */
export function normalizeSiteCustom(v: unknown, at: string): Record<string, SiteCustomSettings> {
  if (!isObj(v)) throw invalidCustom(at, `${at} must be an object: { "<name>": { enabled?, title?, description?, limit? } }`)
  const out: Record<string, SiteCustomSettings> = {}
  for (const [name, e] of Object.entries(v)) {
    if (e === null) continue
    if (!isObj(e)) throw invalidCustom(`${at}.${name}`, `${at}.${name} must be an object: { enabled?, title?, description?, limit? }`)
    for (const k of Object.keys(e)) if (!SITE_KEYS.includes(k)) throw invalidCustom(`${at}.${name}.${k}`, `Unknown per-site custom feed setting "${k}"`, `A site entry of a custom feed takes ${SITE_KEYS.join(', ')}`)
    const bad = valueIssues(e, `${at}.${name}`, SITE_KEYS)[0]
    if (bad) throw invalidCustom(bad.field, bad.message)
    out[name] = clean(e) as SiteCustomSettings
  }
  return out
}

// ------------------------------------------------------------------------------------------------ definitions

/** A definition with every default filled in. */
export interface ResolvedDefinition { formats: CustomFormat[]; xml: Required<Omit<CustomXml, 'namespaces' | 'attributes'>> & { namespaces: Record<string, string>; attributes: Record<string, string> }; csv: Required<CustomCsv>; fields: CustomField[] }

export function resolveDefinition(d: { formats?: CustomFormat[]; xml?: CustomXml; csv?: CustomCsv; fields?: CustomField[] }): ResolvedDefinition {
  return {
    formats: d.formats?.length ? CUSTOM_FORMATS.filter((f) => d.formats!.includes(f)) : [...CUSTOM_FORMATS],
    xml: { root: d.xml?.root || 'items', item: d.xml?.item || 'item', namespaces: { ...(d.xml?.namespaces ?? {}) }, attributes: { ...(d.xml?.attributes ?? {}) } },
    csv: { delimiter: d.csv?.delimiter ?? ',', listSeparator: d.csv?.listSeparator ?? '|', bom: d.csv?.bom === true },
    fields: (d.fields ?? []).map((f) => ({ ...f })),
  }
}

// XML 1.0 names (the letters and digits of any script), with an optional prefix.
const NCNAME = /^[\p{L}_][\p{L}\p{N}._-]*$/u
const qname = (s: string) => { const p = s.split(':'); return p.length <= 2 && p.every((x) => NCNAME.test(x)) ? p : null }
const prefixOf = (s: string) => (s.includes(':') ? s.split(':')[0] : '')

/** The parts of a field name: elements (`a/b`) and an attribute (`@x`, `a/@x`). */
export function nameParts(name: string): { elements: string[]; attribute?: string } {
  const segs = name.split('/')
  const last = segs[segs.length - 1]
  return last.startsWith('@') ? { elements: segs.slice(0, -1), attribute: last.slice(1) } : { elements: segs }
}
/** The JSON key path of a field name (`price/@currency` → price.currency). */
export const jsonKeys = (name: string) => name.split('/').map((s) => s.replace(/^@/, ''))
/** The CSV header of a field name. */
export const csvHeader = (name: string) => name.replace(/@/g, '')

/**
 * Problems with a definition against the schema (`root` is its document type): the paths, the names in each format,
 * the XML names and namespaces. Fields are named `<at>.fields[i].path` and so on.
 */
export function definitionIssues(d: ResolvedDefinition, root: TypeDef, typeOf: (name: string) => TypeDef | undefined, at: string): Issue[] {
  const out: Issue[] = []
  if (!d.fields.length) out.push({ field: `${at}.fields`, message: 'A custom feed needs at least one field: { name, path }' })
  const seen = new Set<string>()
  d.fields.forEach((f, i) => {
    const p = `${at}.fields[${i}]`
    if (seen.has(f.name)) out.push({ field: `${p}.name`, message: `"${f.name}" is used twice; each element, key or column once (a list path such as gallery[] repeats it)` })
    seen.add(f.name)
    if (typeof f.path === 'string') {
      const c = checkPath(f.path, root, typeOf)
      if (!c.ok) out.push({ field: `${p}.path`, message: c.message })
      else if (f.html && c.kind !== 'blocks') out.push({ field: `${p}.html`, message: `html: true applies to Portable Text fields; "${f.path}" is not one` })
    }
  })
  if (d.formats.includes('xml')) {
    const declared = new Set(Object.keys(d.xml.namespaces))
    const nameOk = (n: string, what: string, field: string) => {
      const q = qname(n)
      if (!q || /^xml/i.test(q[0]) && q.length === 2) { out.push({ field, message: `${what} "${n}" is not an XML name: start with a letter or _, then letters, digits, ".", "-" or "_" (an optional prefix: "g:id")` }); return }
      const pre = prefixOf(n)
      if (pre && !declared.has(pre)) out.push({ field, message: `${what} "${n}" uses the prefix "${pre}", which xml.namespaces does not declare` })
    }
    nameOk(d.xml.root, 'The root element', `${at}.xml.root`)
    nameOk(d.xml.item, 'The item element', `${at}.xml.item`)
    for (const [pre, uri] of Object.entries(d.xml.namespaces)) {
      if (pre !== '' && (!NCNAME.test(pre) || /^xml/i.test(pre))) out.push({ field: `${at}.xml.namespaces.${pre}`, message: `"${pre}" is not a namespace prefix ("" is the default namespace; xml and xmlns are reserved)` })
      if (!uri.trim()) out.push({ field: `${at}.xml.namespaces.${pre}`, message: 'A namespace needs its URI' })
    }
    for (const k of Object.keys(d.xml.attributes)) {
      if (k === 'xmlns' || k.startsWith('xmlns:')) out.push({ field: `${at}.xml.attributes.${k}`, message: 'Declare namespaces in xml.namespaces, not as attributes' })
      else nameOk(k, 'The root attribute', `${at}.xml.attributes.${k}`)
    }
    const attrs = new Set<string>()
    d.fields.forEach((f, i) => {
      const field = `${at}.fields[${i}].name`
      const parts = nameParts(f.name)
      if (f.name.split('/').some((s, j, a) => s.startsWith('@') && j < a.length - 1)) return out.push({ field, message: `In "${f.name}", only the last part can be an attribute (@name)` })
      for (const e of parts.elements) nameOk(e, 'The element', field)
      if (parts.attribute !== undefined) {
        nameOk(parts.attribute, 'The attribute', field)
        const k = `${parts.elements.join('/')}@${parts.attribute}`
        if (attrs.has(k)) out.push({ field, message: `The attribute "${f.name}" is set twice` })
        attrs.add(k)
      }
    })
    // An element either holds a value or child elements (attributes go with both).
    const leaves = new Set(d.fields.map((f) => nameParts(f.name)).filter((x) => x.attribute === undefined).map((x) => x.elements.join('/')))
    d.fields.forEach((f, i) => {
      const { elements } = nameParts(f.name)
      for (let j = 1; j < elements.length; j++) {
        const parent = elements.slice(0, j).join('/')
        if (leaves.has(parent)) out.push({ field: `${at}.fields[${i}].name`, message: `"${parent}" holds a value, so it cannot also hold the element "${f.name}" in XML; rename one (e.g. ${parent}/value)` })
      }
    })
  }
  if (d.formats.includes('json')) {
    const keys = d.fields.map((f) => jsonKeys(f.name).join('/'))
    keys.forEach((k, i) => {
      if (keys.indexOf(k) !== i && !out.some((x) => x.field === `${at}.fields[${i}].name`)) out.push({ field: `${at}.fields[${i}].name`, message: `"${d.fields[i].name}" gives the same JSON key as "${d.fields[keys.indexOf(k)].name}"` })
      const parent = keys.find((o) => o !== k && k.startsWith(`${o}/`))
      if (parent) out.push({ field: `${at}.fields[${i}].name`, message: `In JSON, "${parent.replace(/\//g, '.')}" would be both a value and an object (from "${d.fields[i].name}"); rename one, or leave JSON out of formats` })
    })
  }
  return out
}

// ------------------------------------------------------------------------------------------------ the schema

/** `options.customFeeds` of a type (raw). */
export const customFeedsOption = (t: TypeDef | undefined): unknown => (isObj(t?.options) ? (t!.options as Obj).customFeeds : undefined)

/** The schema's custom feeds: `[type, definition]` of every document type that defines some (well-formed entries only). */
export function schemaCustomFeeds(types: TypeDef[]): { type: TypeDef; def: CustomFeedDef }[] {
  const out: { type: TypeDef; def: CustomFeedDef }[] = []
  for (const t of types) {
    if (t?.type !== 'document') continue
    const o = customFeedsOption(t)
    if (!Array.isArray(o)) continue
    for (const d of o) if (isObj(d) && typeof d.name === 'string' && Array.isArray(d.fields)) out.push({ type: t, def: d as unknown as CustomFeedDef })
  }
  return out
}

/**
 * Meta-validation of `options.customFeeds` across the schema (`types` expanded): the shape, names unique in the
 * schema, and every path, name and XML part checked against the types. Paths: `types[i].options.customFeeds[j]…`.
 */
export function checkCustomFeedsSchema(raw: TypeDef[], expanded: TypeDef[]): MetaIssue[] {
  const out: MetaIssue[] = []
  const byName = new Map(expanded.filter(isObj).map((t) => [t.name, t]))
  const typeOf = (n: string) => byName.get(n)
  const names = new Map<string, string>()
  raw.forEach((t, i) => {
    const o = customFeedsOption(t)
    if (o === undefined) return
    const p = `types[${i}].options.customFeeds`
    if (t.type !== 'document') return out.push({ path: p, message: 'options.customFeeds applies to document types only' })
    if (t.visibility === 'private' && t.perDocumentVisibility !== true) return out.push({ path: p, message: `${t.name} is a private type: its documents are never public, so it cannot have a custom feed. Remove options.customFeeds or make the type public` })
    if (!Array.isArray(o) || o.length > 20) return out.push({ path: p, message: `customFeeds must be a list of at most 20 feeds: [{ name, fields: [{ name, path }], formats?, title?, limit?, xml?, csv? }] (docs/guides/feeds.md#custom-feeds)` })
    const root = typeOf(t.name) ?? t
    o.forEach((d, j) => {
      const at = `${p}[${j}]`
      if (!isObj(d)) return out.push({ path: at, message: 'Each custom feed is { name, fields, … }' })
      for (const k of Object.keys(d)) if (!DEF_KEYS.includes(k)) out.push({ path: `${at}.${k}`, message: `Unknown custom feed option "${k}". A custom feed takes ${DEF_KEYS.join(', ')}` })
      if (typeof d.name !== 'string' || !CUSTOM_NAME.test(d.name)) out.push({ path: `${at}.name`, message: 'name must be lowercase letters, digits and hyphens, up to 64 characters (the file name: /feeds/<name>.xml)' })
      else if (names.has(d.name)) out.push({ path: `${at}.name`, message: `The custom feed "${d.name}" is defined twice (also on ${names.get(d.name)}); names are unique in the project` })
      else names.set(d.name, t.name)
      if (d.fields === undefined) out.push({ path: `${at}.fields`, message: 'fields is required: [{ name, path }]' })
      const shape = valueIssues(d, at, DEF_KEYS)
      for (const s of shape) out.push({ path: s.field, message: s.message })
      if (shape.length || !Array.isArray(d.fields)) return
      for (const s of definitionIssues(resolveDefinition(d as unknown as CustomFeedDef), root, typeOf, at)) out.push({ path: s.field, message: s.message })
    })
  })
  return out
}

// ------------------------------------------------------------------------------------------------ resolution

export type CustomUnavailable = 'private' | 'locked' | 'no_type'
export const CUSTOM_UNAVAILABLE_REASON: Record<CustomUnavailable, string> = {
  private: 'Private type: its documents are never public, so it has no feed',
  locked: 'The schema turns the type\'s feeds off (options.feed: false)',
  no_type: 'The type is not in the schema (or cannot have a feed: singletons and form types)',
}

export interface CustomFeedState extends ResolvedDefinition {
  name: string
  type: string
  typeTitle: string
  /** Where the definition lives: in the schema (`options.customFeeds`, its fields read-only) or in the settings. */
  source: 'schema' | 'settings'
  /** The level that decided `enabled`. */
  enabledBy: 'schema' | 'settings' | 'site' | 'default'
  enabled: boolean
  unavailable?: CustomUnavailable
  title: string
  description?: string
  limit: number
  /** Paths the schema no longer has (the feed of the settings outlived a schema change): their values are empty. */
  problems: Issue[]
}

const isPrivate = (t: TypeDef | undefined) => t?.visibility === 'private' && t.perDocumentVisibility !== true
const candidate = (t: TypeDef | undefined) => !!t && t.type === 'document' && !t.singleton && !(t as { form?: unknown }).form
const clamp = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(CUSTOM_MAX_LIMIT, Math.max(1, Math.floor(n))) : CUSTOM_DEFAULT_LIMIT)
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

export interface CustomInput {
  custom?: Record<string, CustomFeedSettings>
  /** The site's own entries (`sites[].custom`). */
  site?: Record<string, SiteCustomSettings>
  /** false: the site has no feeds (`sites[].enabled: false`). */
  siteEnabled?: boolean
}

/** Every custom feed of a site: the schema's and the settings', with the settings' and the site's overrides. */
export function customFeedStates(input: CustomInput, documentTypes: TypeDef[], typeOf: (name: string) => TypeDef | undefined): CustomFeedState[] {
  const out: CustomFeedState[] = []
  const settings = input.custom ?? {}
  const site = input.site ?? {}
  const fromSchema = schemaCustomFeeds(documentTypes)
  const schemaNames = new Set(fromSchema.map((x) => x.def.name))
  const state = (name: string, t: TypeDef | undefined, typeName: string, source: 'schema' | 'settings', base: { enabled?: boolean; title?: string; description?: string; limit?: number; formats?: CustomFormat[] }, def: ResolvedDefinition): CustomFeedState => {
    const own = settings[name]
    const s = site[name]
    let enabled = base.enabled !== false
    let enabledBy: CustomFeedState['enabledBy'] = source === 'schema' ? 'schema' : 'settings'
    if (source === 'schema' && typeof own?.enabled === 'boolean') { enabled = own.enabled; enabledBy = 'settings' }
    if (typeof s?.enabled === 'boolean') { enabled = s.enabled; enabledBy = 'site' }
    const unavailable: CustomUnavailable | undefined = !candidate(t) ? 'no_type' : isPrivate(t) ? 'private' : feedOption(t) === false ? 'locked' : undefined
    if (unavailable || input.siteEnabled === false) enabled = false
    const formats = source === 'schema' && own?.formats?.length ? CUSTOM_FORMATS.filter((f) => own.formats!.includes(f)) : def.formats
    const resolved = { ...def, formats }
    return {
      name, type: typeName, typeTitle: t?.title ?? typeName, source, enabledBy, enabled, ...(unavailable ? { unavailable } : {}),
      title: str(s?.title) ?? str(source === 'schema' ? own?.title : undefined) ?? str(base.title) ?? name,
      ...((str(s?.description) ?? str(source === 'schema' ? own?.description : undefined) ?? str(base.description)) ? { description: str(s?.description) ?? str(source === 'schema' ? own?.description : undefined) ?? str(base.description) } : {}),
      limit: clamp(s?.limit ?? (source === 'schema' ? own?.limit : undefined) ?? base.limit),
      ...resolved,
      problems: t && candidate(t) ? definitionIssues(resolved, t, typeOf, `custom.${name}`).filter((x) => /\.path$/.test(x.field)) : [],
    }
  }
  for (const { type, def } of fromSchema) out.push(state(def.name, typeOf(type.name) ?? type, type.name, 'schema', def, resolveDefinition(def)))
  for (const [name, e] of Object.entries(settings)) {
    if (schemaNames.has(name) || !e.type) continue
    out.push(state(name, typeOf(e.type), e.type, 'settings', e, resolveDefinition(e)))
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/**
 * A settings change against the schema (the feeds route and MCP). `next` is the merged result, `asked` the change:
 * only the feeds the change names are checked, so a stored feed that a later schema change broke never blocks other
 * changes. 400 invalid_feed_settings (shape, unknown type, a path the type does not have), 409 feed_locked and
 * 409 feed_private_type (switching on a feed of a locked or private type).
 */
export function checkCustomFeedChanges(next: { custom?: Record<string, CustomFeedSettings>; sites?: { site: string; custom?: Record<string, SiteCustomSettings> }[] },
  asked: { custom?: Record<string, unknown>; sites?: { site: string; custom?: Record<string, unknown> }[] }, documentTypes: TypeDef[], typeOf: (name: string) => TypeDef | undefined) {
  const fromSchema = new Map(schemaCustomFeeds(documentTypes).map((x) => [x.def.name, x]))
  const custom = next.custom ?? {}
  const types = documentTypes.filter(candidate)
  const typeList = types.map((t) => t.name).join(', ') || 'none'
  const refuse = (t: TypeDef, name: string, field: string) => {
    if (isPrivate(t)) throw new SepareError(409, 'feed_private_type', `${t.title ?? t.name} is a private type: it never has a feed`, { details: { type: t.name, feed: name, field }, hint: 'Feeds are public. Pick a public type for the custom feed' })
    if (feedOption(t) === false) throw new SepareError(409, 'feed_locked', `The schema turns the feeds of ${t.title ?? t.name} off (options.feed: false)`, { details: { type: t.name, feed: name, field }, hint: `Remove options.feed: false from the type "${t.name}" in the schema (separe.config.ts, then separe schema deploy) to give it a custom feed` })
  }
  if (Object.keys(custom).filter((n) => !fromSchema.has(n)).length + fromSchema.size > MAX_CUSTOM_FEEDS) throw invalidCustom('custom', `At most ${MAX_CUSTOM_FEEDS} custom feeds per project (the schema's and the settings' together)`)
  for (const name of Object.keys(asked.custom ?? {})) {
    const e = custom[name]
    if (!e) continue // removed
    const at = `custom.${name}`
    const s = fromSchema.get(name)
    if (s) {
      const change = (asked.custom ?? {})[name]
      const own = Object.keys(isObj(change) ? change : {}).find((k) => !OVERRIDE_KEYS.includes(k))
      if (own) throw invalidCustom(`${at}.${own}`, `The custom feed "${name}" is defined in the schema (type ${s.type.name}): its ${own} is set in code`, `Settings change its ${OVERRIDE_KEYS.join(', ')}. Change the rest in options.customFeeds of "${s.type.name}" (separe.config.ts, then separe schema deploy)`)
      const t = typeOf(s.type.name) ?? s.type
      if (e.enabled === true) refuse(t, name, `${at}.enabled`)
      if (e.formats?.length) {
        const issues = definitionIssues({ ...resolveDefinition(s.def), formats: resolveDefinition(e).formats }, t, typeOf, at).filter((x) => !/\.path$/.test(x.field))
        if (issues[0]) throw invalidCustom(`${at}.formats`, `${issues[0].message} (the names are set in code: leave that format out, or change options.customFeeds of "${s.type.name}")`)
      }
      continue
    }
    if (!e.type) throw invalidCustom(`${at}.type`, `The custom feed "${name}" needs type: the document type it exports`, `Types: ${typeList}. ${EXAMPLE}`)
    const t = typeOf(e.type)
    if (!candidate(t)) throw invalidCustom(`${at}.type`, `"${e.type}" is not a document type that can have a feed`, `Types: ${typeList} (singletons and form types have no feed)`)
    if (!e.fields?.length) throw invalidCustom(`${at}.fields`, `The custom feed "${name}" needs fields: [{ name, path }]`, `Paths of ${e.type}: ${pathSuggestions(t!, typeOf, 30).map((x) => x.path).join(', ')}`)
    if (e.enabled !== false) refuse(t!, name, `${at}.enabled`)
    const issue = definitionIssues(resolveDefinition(e), t!, typeOf, at)[0]
    if (issue) throw invalidCustom(issue.field, issue.message, /\.path$/.test(issue.field) ? `Paths of ${e.type}: ${pathSuggestions(t!, typeOf, 40).map((x) => x.path).join(', ')} (docs/guides/feeds.md#field-paths)` : 'docs/guides/feeds.md#custom-feeds')
  }
  for (const [i, s] of (asked.sites ?? []).entries()) {
    for (const name of Object.keys(s.custom ?? {})) {
      if (!(next.sites ?? []).find((x) => x.site === s.site)?.custom?.[name]) continue
      const def = fromSchema.get(name)
      const t = def ? (typeOf(def.type.name) ?? def.type) : custom[name]?.type ? typeOf(custom[name].type!) : undefined
      if (!def && !custom[name]) throw invalidCustom(`sites[${i}].custom.${name}`, `There is no custom feed "${name}"`, `Custom feeds: ${[...fromSchema.keys(), ...Object.keys(custom)].join(', ') || 'none'}`)
      if (t && (next.sites ?? []).find((x) => x.site === s.site)?.custom?.[name]?.enabled === true) refuse(t, name, `sites[${i}].custom.${name}.enabled`)
    }
  }
}
