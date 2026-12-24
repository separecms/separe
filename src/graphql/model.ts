// The GraphQL API (module `graphql`): what a project's schema becomes in GraphQL, without the library. From the types a
// caller may read (src/graphql/access.ts) come GraphQL objects, unions, interfaces and the fields of the root, each
// field with the GROQ-lite expression that reads it. src/graphql/build.ts makes the library's schema of it, and
// src/graphql/compile.ts turns an operation into one GROQ query with the same expressions.
//
// Names are stable: a type is its name in PascalCase (`blogPost` → `BlogPost`), an inline object or a union is named
// after its place (`Post_Seo`), the API's own types start with `Separe` (schema type names may not). Two things that
// map to one name are left out and reported, never renamed.
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import { memberTypeName, type SchemaIndex } from '../schema/builtins.ts'
import { getFieldType } from '../schema/fields/index.ts'
import { geometryOf } from '../schema/fields/shared/geometry.ts'
import { setting } from '../schema/fields/registry.ts'
import { isPageBuilderArray } from '../schema/pagebuilder.ts'
import { fullyPrivateTypes } from '../content/visibility.ts'

/** The most items one list returns, and the most ids or values an `in` filter takes. */
export const MAX_LIST = 100
/** Items of a root list, or of an inverse relation, without `limit`. */
export const DEFAULT_LIST = 20

export type ScalarName = 'String' | 'Float' | 'Int' | 'Boolean' | 'ID' | 'JSON' | 'Date' | 'DateTime'
export type Out = { k: 'scalar'; name: ScalarName } | { k: 'object' | 'union'; name: string } | { k: 'list'; of: Out }

/** Where a field is read: the language and site of the root field, and whether the document is in one language. */
export interface Read {
  /** The GROQ expression of the language: a parameter, or `null` (the default language). */
  locale: string
  site: string
  /** Inside a document of a type with `i18n: "document"`: localized fields hold one value. */
  oneLanguage: boolean
  /** Adds a parameter and returns how the query names it. */
  param(v: unknown): string
}

export type ArgSet = 'page' | 'window' | 'image' | 'poster' | 'url'
export interface GField {
  name: string
  description?: string
  type: Out
  required?: boolean
  args?: ArgSet
  /** The value, as an expression on the object it belongs to (`@`). */
  read(r: Read, args: Record<string, unknown>): string
}
export interface GObject {
  name: string
  description?: string
  /** A document type's name; undefined for objects inside documents. */
  document?: string
  oneLanguage?: boolean
  implements?: string
  fields: Map<string, GField>
}
/** `types`: the stored `_type` values an object of the union has. */
export interface GUnion { name: string; description?: string; members: { types: string[]; object: string }[] }
export interface GInterface { name: string; description: string; fields: Map<string, GField> }

export type FilterKind = 'string' | 'number' | 'boolean' | 'id' | 'date' | 'list' | 'idList'
export interface GFilter { kind: FilterKind; expr(r: Read): string }
export interface RootField { name: string; kind: 'one' | 'bySlug' | 'list' | 'count' | 'single'; object: string; description: string }
export interface DocumentModel {
  type: string
  object: string
  i18n: boolean
  sites: boolean
  slug?: (r: Read) => string
  filters: Map<string, GFilter>
  /** Fields a list can be ordered by. */
  orders: Map<string, (r: Read) => string>
}
export interface Warning { type: string; field?: string; code: 'name_collision' | 'unsupported_field'; message: string }
export interface Model {
  objects: Map<string, GObject>
  unions: Map<string, GUnion>
  interfaces: Map<string, GInterface>
  documents: Map<string, DocumentModel>
  roots: Map<string, RootField>
  warnings: Warning[]
}

// ---------------------------------------------------------------- names

export const pascal = (s: string): string => s.replace(/(^|[^a-zA-Z0-9])([a-zA-Z0-9])/g, (_, __, c: string) => c.toUpperCase()).replace(/[^a-zA-Z0-9]/g, '')
const camel = (s: string): string => s.charAt(0).toLowerCase() + s.slice(1)
/** The names of the scalars and the operation type; a schema type of that name is left out. */
const RESERVED = new Set(['Query', 'Mutation', 'Subscription', 'String', 'Int', 'Float', 'Boolean', 'ID', 'JSON', 'Date', 'DateTime'])

interface TypeNames { object: string; one?: string; bySlug?: string; list?: string; count?: string }
export interface Names { types: Map<string, TypeNames>; warnings: Warning[] }
const namesOf = new WeakMap<SchemaIndex, Names>()

/** The slug field of a document type: `slug`, else its first slug field. */
const slugField = (t: TypeDef): FieldDef | undefined => {
  const slugs = (t.fields ?? []).filter((f) => f.type === 'slug')
  return slugs.find((f) => f.name === 'slug') ?? slugs[0]
}

/**
 * The GraphQL names of every type of the full schema, whatever a caller may read, so a type has the same name for
 * everyone. Private types are named last: one can lose its name to a public type, never take one.
 */
export function graphqlNames(schema: SchemaIndex): Names {
  const hit = namesOf.get(schema)
  if (hit) return hit
  const priv = fullyPrivateTypes(schema)
  const out: Names = { types: new Map(), warnings: [] }
  const taken = new Set(RESERVED)
  const roots = new Set<string>()
  for (const group of [schema.expanded.types.filter((t) => !priv.has(t.name)), schema.expanded.types.filter((t) => priv.has(t.name))]) {
    const count = new Map<string, number>()
    for (const t of group) count.set(pascal(t.name), (count.get(pascal(t.name)) ?? 0) + 1)
    const named: TypeDef[] = []
    for (const t of group) {
      const n = pascal(t.name)
      if (!/^[A-Za-z]/.test(n) || taken.has(n) || count.get(n)! > 1) {
        out.warnings.push({ type: t.name, code: 'name_collision', message: `The type "${t.name}" is left out: its GraphQL name ${n || '(none)'} is taken by another type or by GraphQL itself. Rename the type to read it with GraphQL` })
        continue
      }
      out.types.set(t.name, { object: n })
      named.push(t)
    }
    for (const n of count.keys()) taken.add(n)
    // Getters first: `postCount` is the getter of a type of that name before it is the count of `post`.
    const docs = named.filter((t) => t.type === 'document')
    for (const t of docs) { const n = out.types.get(t.name)!; const one = camel(n.object); if (!roots.has(one)) { roots.add(one); n.one = one } }
    for (const t of docs) {
      if (t.singleton) continue
      const n = out.types.get(t.name)!
      for (const [k, name] of [['list', `all${n.object}`], ['count', `${camel(n.object)}Count`], ['bySlug', `${camel(n.object)}BySlug`]] as const) {
        if (k === 'bySlug' && !slugField(t)) continue
        if (roots.has(name)) { out.warnings.push({ type: t.name, code: 'name_collision', message: `The query field ${name} of the type "${t.name}" is left out: another type has that name` }); continue }
        roots.add(name)
        n[k] = name
      }
    }
  }
  namesOf.set(schema, out)
  return out
}

// ---------------------------------------------------------------- expressions

const S = (name: ScalarName): Out => ({ k: 'scalar', name })
const list = (of: Out): Out => ({ k: 'list', of })
const str = (s: string): string => JSON.stringify(s)
/** A filter for documents or items of these types. */
export const typeIn = (names: readonly string[]): string => (names.length === 1 ? `_type == ${str(names[0])}` : `_type in [${names.map(str).join(', ')}]`)

/** A stored field: its value for the language of the query when it is localized. */
const stored = (f: { name: string; localized?: boolean }, base = '@') => (r: Read): string => (f.localized && !r.oneLanguage ? `separe::locale(${base}.${f.name}, ${r.locale})` : `${base}.${f.name}`)

/** Rich text as JSON, with what a website needs to render it: the URL of links to documents, mentions and images. */
const richText = (v: string, r: Read): string => `${v}[]{..., _type == "block" => {` +
  `"markDefs": markDefs[]{..., _type == "link" && kind == "internal" => {"href": separe::url(reference._ref, ${r.locale})}}, ` +
  `"children": children[]{..., _type == "mention" && defined(_ref) => {"title": @->title, "href": separe::url(_ref, ${r.locale})}}}, ` +
  `defined(asset._ref) && string::startsWith(asset._ref, "image-") => {"url": separe::imageUrl(@), "alt": separe::imageAlt(@, ${r.locale})}}`

/** The arguments of an image URL as the options of separe::imageUrl(). */
const imageOptions = (r: Read, a: Record<string, unknown>): string => {
  const o: Record<string, unknown> = {}
  for (const [arg, key] of [['width', 'w'], ['height', 'h'], ['fit', 'fit'], ['quality', 'q'], ['format', 'fm'], ['preset', 'preset']] as const) if (a[arg] != null) o[key] = a[arg]
  if (!('fm' in o) && !('preset' in o) && Object.keys(o).length) o.auto = 'format'
  return Object.keys(o).length ? r.param(o) : ''
}

const f = (name: string, type: Out, read: string | GField['read'], description?: string, args?: ArgSet): GField =>
  ({ name, type, read: typeof read === 'string' ? () => read : read, ...(description ? { description } : {}), ...(args ? { args } : {}) })
const fieldMap = (fields: GField[]): Map<string, GField> => new Map(fields.map((x) => [x.name, x]))

const KEY = f('_key', S('String'), '@._key', 'The key of the item in its array')
const TYPE = f('_type', S('String'), '@._type')

const DOCUMENT_FIELDS: GField[] = [
  { ...f('_id', S('ID'), '@._id'), required: true },
  { ...f('_type', S('String'), '@._type'), required: true },
  f('_createdAt', S('DateTime'), '@._createdAt'),
  f('_updatedAt', S('DateTime'), '@._updatedAt'),
  f('_rev', S('String'), '@._rev'),
  f('_url', S('String'), (r, a) => {
    const site = a.site != null ? r.param(a.site) : r.site
    const lang = r.oneLanguage && r.locale === 'null' ? '@._lang' : r.locale
    return `separe::url(@, ${lang}${site === 'null' ? '' : `, ${site}`})`
  }, 'The path of the document on the website (a full URL on another domain); null without a page', 'url'),
]

const IMAGE = [
  f('url', S('String'), (r, a) => { const o = imageOptions(r, a); return `separe::imageUrl(@${o ? `, ${o}` : ''})` }, 'The address of the image, with the crop and the focal point of the field', 'image'),
  f('alt', S('String'), (r) => `separe::imageAlt(@, ${r.locale})`, 'The alternative text of the field, else the one of the media library'),
  f('width', S('Int'), '@.asset->metadata.dimensions.width', 'The width of the original, in pixels'),
  f('height', S('Int'), '@.asset->metadata.dimensions.height', 'The height of the original, in pixels'),
  f('placeholder', S('String'), '@.asset->metadata.lqip', 'A tiny version as a data: URL, to show while the image loads'),
  f('credit', S('String'), '@.asset->creditLine'),
  f('mimeType', S('String'), '@.asset->mimeType'),
  f('hotspot', S('JSON'), '@.hotspot', 'The focal point of the field: x, y, width and height from 0 to 1'),
  f('crop', S('JSON'), '@.crop', 'The crop of the field: top, bottom, left and right from 0 to 1'),
  f('assetId', S('ID'), '@.asset._ref'),
]
const FILE = [
  f('url', S('String'), '@.asset->url'),
  f('filename', S('String'), '@.asset->originalFilename'),
  f('title', S('String'), '@.asset->title'),
  f('size', S('Float'), '@.asset->size', 'In bytes'),
  f('mimeType', S('String'), '@.asset->mimeType'),
  f('assetId', S('ID'), '@.asset._ref'),
]
const obj = (name: string): Out => ({ k: 'object', name })
/** Built-in field types with an interface `Separe<Kind>`; a field with fields of its own gets an object that has both. */
const MEDIA: Record<string, { name: string; description: string; fields: GField[] }> = {
  image: { name: 'SepareImage', description: 'An image field', fields: IMAGE },
  file: { name: 'SepareFile', description: 'A file field', fields: FILE },
  video: { name: 'SepareVideo', description: 'A video field', fields: [
    f('url', S('String'), 'separe::videoSrc(@)', 'The address to play; for YouTube and Vimeo the address of the player for an iframe'),
    f('poster', S('String'), (r, a) => { const o = imageOptions(r, a); return `separe::videoPoster(@${o ? `, ${o}` : ''})` }, undefined, 'poster'),
    f('provider', S('String'), '@.provider'), f('duration', S('Float'), '@.duration', 'In seconds'),
    f('width', S('Int'), '@.width'), f('height', S('Int'), '@.height'),
    f('tracks', S('JSON'), (r) => `separe::videoTracks(@, ${r.locale})`, 'Subtitles, captions and chapters for <track>'),
  ] },
  audio: { name: 'SepareAudio', description: 'An audio field', fields: [
    f('url', S('String'), '@.asset->url'), f('title', S('String'), (r) => `separe::locale(@.title, ${r.locale})`), f('description', S('String'), (r) => `separe::locale(@.description, ${r.locale})`),
    f('duration', S('Float'), '@.duration', 'In seconds'), f('mimeType', S('String'), '@.mimeType'), f('cover', obj('SeparePlainImage'), '@.cover'),
    f('chapters', S('JSON'), '@.chapters'), f('transcript', S('JSON'), '@.transcript'),
  ] },
}
/** Built-in field types with one object. */
const PLAIN: Record<string, { name: string; description: string; fields: GField[] }> = {
  link: { name: 'SepareLink', description: 'A link field', fields: [
    f('href', S('String'), (r) => `separe::href(@, ${r.locale})`, 'The address of the link, also of a link to a document or a file'),
    f('text', S('String'), (r) => `separe::locale(@.text, ${r.locale})`), f('kind', S('String'), '@.kind'), f('newTab', S('Boolean'), '@.newTab'), f('documentId', S('ID'), '@.reference._ref'),
  ] },
  embed: { name: 'SepareEmbed', description: 'An embedded page (oEmbed)', fields: ['url', 'provider', 'title', 'thumbnailUrl', 'html', 'authorName'].map((n) => f(n, S('String'), `@.${n}`)).concat(['width', 'height'].map((n) => f(n, S('Float'), `@.${n}`))) },
  geopoint: { name: 'SepareGeopoint', description: 'A place on the map', fields: ['lat', 'lng', 'alt'].map((n) => f(n, S('Float'), `@.${n}`)) },
  user: { name: 'SepareUser', description: 'A person of the project. Without a public profile only the id is set', fields: [
    f('id', S('ID'), '@.id'), f('name', S('String'), '@->name'), f('slug', S('String'), '@->slug'), f('title', S('String'), '@->title'), f('avatarUrl', S('String'), '@->avatar.url'),
  ] },
  code: { name: 'SepareCode', description: 'A code block', fields: [f('code', S('String'), '@.code'), f('language', S('String'), '@.language'), f('filename', S('String'), '@.filename'), f('highlightedLines', list(S('Int')), '@.highlightedLines')] },
  table: { name: 'SepareTable', description: 'A table', fields: [f('caption', S('String'), '@.caption'), f('headerRow', S('Boolean'), '@.headerRow'), f('rows', list(obj('SepareTableRow')), '@.rows')] },
}
const TABLE_ROW: GObject = { name: 'SepareTableRow', fields: fieldMap([KEY, TYPE, f('cells', list(S('String')), '@.cells')]) }
/** Blocks of an array that have no fields of their own to show (a callout, a divider …): their stored value as JSON. */
const BLOCK: GObject = { name: 'SepareBlock', description: 'A built-in block; `data` is its stored value', fields: fieldMap([KEY, TYPE, f('data', S('JSON'), '@')]) }

const SCALARS: Record<string, ScalarName> = { string: 'String', text: 'String', url: 'String', email: 'String', color: 'String', country: 'String', time: 'String', date: 'Date', datetime: 'DateTime', number: 'Float', range: 'Float', boolean: 'Boolean' }
const FILTERS: Partial<Record<ScalarName, FilterKind>> = { String: 'string', Float: 'number', Boolean: 'boolean', Date: 'date', DateTime: 'date' }

// ---------------------------------------------------------------- the model

/**
 * The GraphQL model of `schema`: the schema of one kind of caller (src/graphql/access.ts leaves out what it may not
 * read). `names` come from the project's full schema.
 */
export function graphqlModel(schema: SchemaIndex, names: Names): Model {
  const m: Model = { objects: new Map(), unions: new Map(), interfaces: new Map(), documents: new Map(), roots: new Map(), warnings: [] }
  const types = new Map(schema.expanded.types.map((t) => [t.name, t]))
  const lookup = schema.expanded.types
  m.warnings.push(...names.warnings.filter((w) => types.has(w.type)))
  m.interfaces.set('SepareDocument', { name: 'SepareDocument', description: 'What every document has', fields: fieldMap(DOCUMENT_FIELDS) })

  const warn = (type: string, field: string, code: Warning['code'], message: string) => { m.warnings.push({ type, field, code, message }) }
  const taken = (name: string) => m.objects.has(name) || m.unions.has(name)

  const plain = (kind: string): Out => {
    const p = PLAIN[kind]
    if (kind === 'table' && !m.objects.has('SepareTableRow')) m.objects.set('SepareTableRow', TABLE_ROW)
    if (!m.objects.has(p.name)) m.objects.set(p.name, { name: p.name, description: p.description, fields: fieldMap([KEY, TYPE, ...p.fields]) })
    return obj(p.name)
  }
  /** An image, file, video or audio field; `own` are the fields the schema adds to it. */
  const media = (kind: string, own: FieldDef[] | undefined, at: Place): Out | null => {
    const k = MEDIA[kind]
    const base = [KEY, TYPE, ...k.fields]
    if (!m.interfaces.has(k.name)) m.interfaces.set(k.name, { name: k.name, description: k.description, fields: fieldMap(base) })
    if (kind === 'audio') media('image', undefined, at)
    // The interface has the image's alt text; an "alt" field of the schema is what it reads first.
    own = kind === 'image' ? own?.filter((x) => x.name !== 'alt') : own
    if (!own?.length) {
      const name = k.name.replace('Separe', 'SeparePlain')
      if (!m.objects.has(name)) m.objects.set(name, { name, description: `${k.description} without fields of its own`, implements: k.name, fields: fieldMap(base) })
      return obj(name)
    }
    if (taken(at.name)) return null
    const o: GObject = { name: at.name, description: k.description, implements: k.name, fields: fieldMap(base) }
    m.objects.set(at.name, o)
    addFields(o, own, at)
    return obj(at.name)
  }
  const named = (type: string): Out | null => {
    const t = types.get(type)
    const n = names.types.get(type)?.object
    if (!t || t.type !== 'object' || !n) return null
    if (!m.objects.has(n)) {
      const o: GObject = { name: n, ...(t.title || t.description ? { description: t.description ?? t.title } : {}), fields: fieldMap([KEY, TYPE]) }
      m.objects.set(n, o)
      addFields(o, t.fields, { type, name: n })
    }
    return obj(n)
  }
  const inline = (fields: FieldDef[] | undefined, at: Place): Out | null => {
    if (taken(at.name)) return null
    const o: GObject = { name: at.name, fields: fieldMap([KEY, TYPE]) }
    m.objects.set(at.name, o)
    addFields(o, fields ?? [], at)
    return obj(at.name)
  }
  /** The document types a reference can lead to for this caller. */
  const targets = (to: { type: string }[] | undefined): string[] => [...new Set((to ?? []).map((t) => t?.type))].filter((t) => types.get(t)?.type === 'document' && !!names.types.get(t))
  /** The object or union of a reference; null when no target is left. */
  const reference = (to: string[], at: Place): Out | null => {
    if (!to.length) return null
    if (to.length === 1) return obj(names.types.get(to[0])!.object)
    if (!m.unions.has(at.name)) {
      if (m.objects.has(at.name)) return null
      m.unions.set(at.name, { name: at.name, members: to.map((t) => ({ types: [t], object: names.types.get(t)!.object })) })
    }
    return { k: 'union', name: at.name }
  }
  /** `->` in the language of the query: a document in one language is read in its translation, when there is one. */
  const deref = (to: string[], value: string, r: Read): string => (r.locale !== 'null' && to.some((t) => types.get(t)?.i18n === 'document') ? `coalesce(separe::translation(${value}._ref, ${r.locale}), ${value}->)` : `${value}->`)

  /** The type and the reading of one value (a field, or an array's member with `item`). */
  const value = (d: FieldDef | MemberDef, at: Place): { type: Out; wrap?: (v: string, r: Read) => string } | null => {
    if (types.get(d.type)?.type === 'object') { const o = named(d.type); return o && { type: o } }
    if (SCALARS[d.type]) return { type: S(SCALARS[d.type]) }
    switch (d.type) {
      case 'slug': return { type: S('String'), wrap: (v) => `${v}.current` }
      case 'json': return { type: S('JSON') }
      case 'object': { const o = inline(d.fields, at); return o && { type: o } }
      case 'image': case 'file': case 'video': case 'audio': { const o = media(d.type, d.fields, at); return o && { type: o } }
      case 'geopoint': return geometryOf(d as FieldDef) === 'point' ? { type: plain('geopoint') } : { type: S('JSON') }
      case 'user': return { type: setting(d, 'multiple') ? list(plain('user')) : plain('user') }
      case 'link': case 'embed': case 'code': case 'table': return { type: plain(d.type) }
      case 'gallery': {
        if (taken(at.name)) return null
        const images = media('image', d.fields, { ...at, name: `${at.name}_Images` })
        if (!images) return null
        m.objects.set(at.name, { name: at.name, description: 'A gallery', fields: fieldMap([KEY, TYPE, f('images', list(images), '@.images'), f('display', S('String'), '@.display')]) })
        return { type: obj(at.name) }
      }
      case 'reference': { const to = targets(d.to); const o = reference(to, at); return o && { type: o, wrap: (v, r) => deref(to, v, r) } }
      default: return null
    }
  }

  /** An array: scalars, references (with a window), one kind of object, a union, or JSON (rich text and mixed arrays). */
  const array = (d: FieldDef, at: Place): Omit<GField, 'name'> | null | 'hidden' => {
    const of = d.of ?? []
    const read = stored(d)
    if (of.some((x) => x.type === 'block')) return { type: S('JSON'), description: 'Rich text (Portable Text)', read: (r) => richText(read(r), r) }
    const prims = of.filter((x) => types.get(x.type)?.type !== 'object' && SCALARS[x.type])
    if (of.length && prims.length === of.length) {
      const kinds = [...new Set(prims.map((x) => SCALARS[x.type]))]
      return { type: kinds.length === 1 ? list(S(kinds[0])) : S('JSON'), read }
    }
    if (!of.length || prims.length) return { type: S('JSON'), read }
    if (of.every((x) => x.type === 'reference')) {
      const to = targets(of.flatMap((x) => x.to ?? []))
      const one = reference(to, at)
      if (!one) return 'hidden'
      const translated = to.some((t) => types.get(t)?.i18n === 'document')
      return { type: list(one), args: 'window', read: (r, a) => {
        const docs = translated && r.locale !== 'null' ? `${read(r)}[]{"d": ${deref(to, '@', r)}}.d` : `${read(r)}[]->`
        return `(${docs})[${typeIn(to)}][${window(a, MAX_LIST)}]`
      } }
    }
    const union: GUnion = { name: at.name, members: [] }
    const add = (type: string, object: string) => {
      const same = union.members.find((x) => x.object === object)
      if (same) { if (!same.types.includes(type)) same.types.push(type) } else union.members.push({ types: [type], object })
    }
    for (const x of of) {
      const type = memberTypeName(x)
      const place = { ...at, name: `${at.name}_${pascal(type)}` }
      if (x.type === 'reference') {
        const to = targets(x.to)
        const target = reference(to, { ...at, name: `${place.name}_Document` })
        if (!target || taken(place.name)) continue
        m.objects.set(place.name, { name: place.name, description: 'A reference in an array of other things', fields: fieldMap([KEY, TYPE, f('document', target, (r) => deref(to, '@', r))]) })
        add('reference', place.name)
        continue
      }
      const v = value(x, place)
      if (v?.type.k === 'object') add(x.type === 'user' ? 'userRef' : type, v.type.name)
      else if (getFieldType(x.type)) { if (!m.objects.has('SepareBlock')) m.objects.set('SepareBlock', BLOCK); add(type, 'SepareBlock') }
      else warn(at.type, d.name, 'unsupported_field', `The items "${type}" of the field "${d.name}" are left out: GraphQL has no name for their type`)
    }
    if (!union.members.length) return 'hidden'
    const all = union.members.flatMap((x) => x.types)
    const items = (r: Read) => { const v = isPageBuilderArray(d, lookup) ? `separe::visible(${read(r)})` : read(r); return of.length > 1 ? `${v}[${typeIn(all)}]` : v }
    if (union.members.length === 1) return { type: list(obj(union.members[0].object)), read: items }
    if (taken(at.name)) return null
    m.unions.set(at.name, union)
    return { type: list({ k: 'union', name: at.name }), read: items }
  }

  const RETURNS: Record<string, Out> = { string: S('String'), number: S('Float'), boolean: S('Boolean'), date: S('String'), list: S('JSON') }
  const field = (d: FieldDef, at: Place): Omit<GField, 'name'> | null | 'hidden' => {
    if (types.get(d.type)?.type !== 'object') {
      if (d.type === 'array') return array(d, at)
      if (d.type === 'rollup' || d.type === 'formula') return typeof d.groq === 'string' ? { type: RETURNS[String(d.returns)] ?? S('JSON'), description: 'Computed', read: () => `(${d.groq})` } : null
      if (d.type === 'inverse') {
        const from = d.from && targets([{ type: d.from.type }])
        if (!from?.length || typeof d.groq !== 'string') return 'hidden'
        return { type: list(obj(names.types.get(from[0])!.object)), args: 'page', description: `Computed: the documents that refer to this one with ${d.from!.path}`, read: (_r, a) => `(${d.groq} | order(_createdAt desc, _id asc))[${window(a, DEFAULT_LIST)}]` }
      }
      if (d.type === 'byline') {
        const to = targets(d.to)
        const person = reference(to, { ...at, name: `${at.name}_Person` })
        if (!person) return 'hidden'
        if (taken(at.name)) return null
        m.objects.set(at.name, { name: at.name, description: 'A credit: a person and the role', fields: fieldMap([KEY, TYPE, f('role', S('String'), '@.role'), f('person', person, (r) => deref(to, '@.person', r))]) })
        return { type: list(obj(at.name)), read: stored(d) }
      }
      if (getFieldType(d.type)?.noValue) return 'hidden'
      if (d.type === 'reference' && !targets(d.to).length) return 'hidden'
    }
    const v = value(d, at)
    if (!v) return null
    const read = stored(d)
    return { type: v.type, read: v.wrap ? (r) => v.wrap!(read(r), r) : read }
  }
  function addFields(o: GObject, fields: readonly FieldDef[], at: Place) {
    for (const d of fields) {
      const place = { ...at, name: `${o.name}_${pascal(d.name)}` }
      const g = field(d, place)
      // A caption or title the schema adds to a file is read instead of the one of the library, when it is the same kind of value.
      const base = o.fields.get(d.name)
      if (base && (!g || g === 'hidden' || g.args || base.args || JSON.stringify(g.type) !== JSON.stringify(base.type))) {
        if (g !== 'hidden') warn(at.type, d.name, 'name_collision', `The field "${d.name}" is left out: ${o.name} has a built-in field of that name`)
        continue
      }
      if (g === 'hidden') continue // nothing the caller could read, or nothing stored: not a warning
      if (!g) { warn(at.type, d.name, 'unsupported_field', `The field "${d.name}" is left out: GraphQL has no free name for its type ${place.name}`); continue }
      const description = [d.title && !sameWords(d.title, d.name) ? d.title : '', d.description ?? '', g.description ?? ''].filter(Boolean).map((x) => x.replace(/\.$/, '')).join('. ')
      o.fields.set(d.name, { name: d.name, ...g, ...(description ? { description } : {}) })
    }
  }

  // Object names first, so a union or an inline object never takes the name of a document.
  const docs = schema.expanded.types.filter((t) => t.type === 'document' && names.types.get(t.name))
  for (const t of docs) {
    const n = names.types.get(t.name)!.object
    const o: GObject = { name: n, document: t.name, implements: 'SepareDocument', oneLanguage: t.i18n === 'document', fields: fieldMap(DOCUMENT_FIELDS) }
    if (t.description || t.title) o.description = t.description ?? t.title
    if (t.i18n === 'document') {
      o.fields.set('_lang', f('_lang', S('String'), '@._lang', 'The language of the document'))
      o.fields.set('_translations', f('_translations', list(obj(n)), () => `separe::translations(@)[${typeIn([t.name])}]`, 'The document in every language, itself included'))
    }
    if (t.siteScoped || t.singleton === 'perSite') o.fields.set('_sites', f('_sites', list(S('String')), '@._sites', 'The sites the document is on'))
    m.objects.set(n, o)
  }
  for (const t of docs) {
    const n = names.types.get(t.name)!
    const o = m.objects.get(n.object)!
    addFields(o, t.fields, { type: t.name, name: n.object })
    const slug = slugField(t)
    const doc: DocumentModel = { type: t.name, object: n.object, i18n: t.i18n === 'document', sites: !!t.siteScoped || t.singleton === 'perSite', filters: new Map(), orders: new Map() }
    if (slug && o.fields.has(slug.name)) { const s = stored(slug, ''); doc.slug = (r) => `${bare(s(r))}.current` }
    for (const [name, kind] of [['_id', 'id'], ['_createdAt', 'date'], ['_updatedAt', 'date']] as const) { doc.filters.set(name, { kind, expr: () => name }); if (kind === 'date') doc.orders.set(name, () => name) }
    for (const d of t.fields) {
      if (!o.fields.has(d.name) || types.get(d.type)?.type === 'object') continue
      const read = stored(d, '')
      const expr = (r: Read) => bare(read(r))
      const scalar = SCALARS[d.type]
      if (scalar) { doc.filters.set(d.name, { kind: FILTERS[scalar]!, expr }); doc.orders.set(d.name, expr) }
      else if (d.type === 'slug') doc.filters.set(d.name, { kind: 'string', expr: (r) => `${expr(r)}.current` })
      else if (d.type === 'reference') doc.filters.set(d.name, { kind: 'id', expr: (r) => `${expr(r)}._ref` })
      else if (d.type === 'array' && d.of?.length && d.of.every((x) => x.type === 'reference')) doc.filters.set(d.name, { kind: 'idList', expr: (r) => `${expr(r)}[]._ref` })
      else if (d.type === 'byline') doc.filters.set(d.name, { kind: 'idList', expr: (r) => `${expr(r)}[].person._ref` })
      else if (d.type === 'array' && d.of?.length && d.of.every((x) => SCALARS[x.type] && FILTERS[SCALARS[x.type]] === 'string')) doc.filters.set(d.name, { kind: 'list', expr })
      else if (d.type === 'rollup' || d.type === 'formula') {
        const kind = d.returns === 'number' ? 'number' : d.returns === 'boolean' ? 'boolean' : d.returns === 'string' ? 'string' : d.returns === 'date' ? 'date' : null
        if (kind && typeof d.groq === 'string') { doc.filters.set(d.name, { kind, expr: () => `(${d.groq})` }); doc.orders.set(d.name, () => `(${d.groq})`) }
      }
    }
    m.documents.set(n.object, doc)
    const title = t.title ?? t.name
    const root = (name: string | undefined, kind: RootField['kind'], description: string) => { if (name) m.roots.set(name, { name, kind, object: n.object, description }) }
    if (t.singleton) root(n.one, 'single', `The document "${title}"`)
    else {
      root(n.one, 'one', `One document of the type "${title}", by id`)
      if (doc.slug) root(n.bySlug, 'bySlug', `One document of the type "${title}", by slug`)
      root(n.list, 'list', `The documents of the type "${title}", newest first`)
      root(n.count, 'count', `How many documents of the type "${title}" match`)
    }
  }
  return m
}

/** "Main image" says no more than `mainImage`. */
const sameWords = (a: string, b: string): boolean => a.replace(/[^a-z0-9]/gi, '').toLowerCase() === b.replace(/[^a-z0-9]/gi, '').toLowerCase()

/** Where a value is in the schema (for warnings), and the GraphQL name of that place. */
interface Place { type: string; name: string }

/** `.title` → `title`: attributes in a filter are written bare, which the query engine's indexes read. */
const KEYWORDS = new Set(['true', 'false', 'null', 'in', 'match', 'asc', 'desc'])
const bare = (e: string): string => e.replace(/(^|\()\.([A-Za-z_][A-Za-z0-9_]*)/, (_, open: string, name: string) => `${open}${KEYWORDS.has(name) ? `@.${name}` : name}`)

/** `[offset...offset+limit]` of the arguments of a list. */
export function window(a: Record<string, unknown>, fallback: number): string {
  const from = typeof a.offset === 'number' ? a.offset : 0
  return `${from}...${from + (typeof a.limit === 'number' ? a.limit : fallback)}`
}
