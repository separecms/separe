// TES-019: TypeScript types for GROQ-lite query results (like Sanity TypeGen for defineQuery).
// The inference walks the parsed query with the content model: `_type` filters narrow document unions, projections
// build object types, `->` follows reference targets, `[]` flattens, select()/coalesce()/conditional projections are
// decided per type where the condition is about `_type`. Anything the schema cannot answer becomes `unknown`.
import type { Node } from './parser.ts'
import { parse } from './parser.ts'
import type { FieldDef, MemberDef, Rule, SchemaDefinition } from '../schema/types.ts'
import { expandSchema, getFieldType, type TypegenCtx } from '../schema/fields/index.ts'
import { itemTypeExtras } from '../schema/pagebuilder.ts'
import { GEOJSON_TYPES, coordinatesTs, geometryOf } from '../schema/fields/shared/geometry.ts' // TES-385
import { isCondition } from '../schema/fields/shared/conditions.ts'
import { imagePointsOptions } from '../schema/fields/shared/points.ts' // TES-573
import { bylineRoles } from '../schema/byline.ts' // TES-569
import { toggleBodyMembers } from '../schema/fields/types/notion-blocks.ts' // TES-722
import { columnBodyMembers } from '../schema/fields/types/notion-layout.ts' // TES-723
import { generateTypes, hasProfiles, schemaTypeNames } from '../schema/typegen.ts'

// ---------------------------------------------------------------- type model
type F = { t: T; optional: boolean }
export type T =
  | { k: 'unknown' } | { k: 'null' } | { k: 'never' }
  | { k: 'string'; lit?: string } | { k: 'number' } | { k: 'boolean' }
  | { k: 'array'; of: T }
  /** `name` renders the object by its generated interface name (plus `extra` as an intersection). */
  | { k: 'object'; fields: () => Map<string, F>; name?: string; extra?: Map<string, F>; open?: boolean }
  | { k: 'union'; of: T[] }
  /** A TypeScript type from the field registry the inference cannot look into (attribute access → unknown). */
  | { k: 'ts'; text: string }
  | { k: 'ref'; to: string[]; keyed?: boolean }
  | { k: 'localized'; of: T }

const UNKNOWN: T = { k: 'unknown' }
const NULL: T = { k: 'null' }
const NEVER: T = { k: 'never' }
const STRING: T = { k: 'string' }
const NUMBER: T = { k: 'number' }
const BOOLEAN: T = { k: 'boolean' }
const lit = (v: string): T => ({ k: 'string', lit: v })
const arr = (of: T): T => ({ k: 'array', of })
const obj = (entries: [string, F][], open = false): T => { const m = new Map(entries); return { k: 'object', fields: () => m, open } }
const req = (t: T): F => ({ t, optional: false })
const opt = (t: T): F => ({ t, optional: true })
const orNull = (t: T): T => union([t, NULL])
/** TES-457: the transcript of an audio or uploaded video value (SepareAudioTranscript). */
const transcriptT = (): T => {
  const segment: T = { k: 'object', fields: () => new Map([['_key', opt(STRING)], ['start', req(NUMBER)], ['end', req(NUMBER)], ['text', req(STRING)]]) }
  return { k: 'object', name: 'SepareAudioTranscript', fields: () => new Map([['_type', opt(lit('audioTranscript'))], ['text', opt(STRING)], ['lang', opt(STRING)], ['segments', opt(arr(segment))]]) }
}

function union(ts: T[]): T {
  let flat: T[] = []
  for (const t of ts) {
    if (t.k === 'union') flat.push(...t.of)
    else if (t.k !== 'never') flat.push(t)
  }
  if (flat.some((t) => t.k === 'unknown')) return UNKNOWN
  if (flat.some((t) => t.k === 'string' && t.lit === undefined)) flat = flat.filter((t) => t.k !== 'string' || t.lit === undefined) // string absorbs "a"
  const seen = new Map<string, T>()
  for (const t of flat) { const key = render(t, ''); if (!seen.has(key)) seen.set(key, t) }
  const out = [...seen.values()]
  return out.length === 0 ? NEVER : out.length === 1 ? out[0] : { k: 'union', of: out }
}
const members = (t: T): T[] => (t.k === 'union' ? t.of : [t])
const mapT = (t: T, fn: (m: T) => T): T => (t.k === 'union' ? union(t.of.map(fn)) : fn(t))
const nonNull = (t: T): T => union(members(t).filter((m) => m.k !== 'null'))
const canBeNull = (t: T): boolean => members(t).some((m) => m.k === 'null' || m.k === 'unknown')
const fieldsOf = (t: T & { k: 'object' }): Map<string, F> => (t.extra ? new Map([...t.fields(), ...t.extra]) : t.fields())

// ---------------------------------------------------------------- rendering
const IDENT = /^[A-Za-z_$][\w$]*$/
function render(t: T, indent: string): string {
  switch (t.k) {
    case 'unknown': case 'null': case 'never': case 'number': case 'boolean': return t.k
    case 'string': return t.lit !== undefined ? JSON.stringify(t.lit) : 'string'
    case 'array': return `Array<${render(t.of, indent)}>`
    case 'union': return t.of.map((m) => render(m, indent)).join(' | ')
    case 'ts': return /[|&]/.test(t.text) ? `(${t.text})` : t.text
    case 'localized': return `Localized<${render(t.of, indent)}>`
    case 'ref': return `Reference${t.to.length ? `<${t.to.map((x) => JSON.stringify(x)).join(' | ')}>` : ''}${t.keyed ? ' & { _key: string }' : ''}`
    case 'object': {
      if (t.name) return t.extra?.size ? `${t.name} & ${literal(t.extra, false, indent)}` : t.name
      return literal(t.fields(), !!t.open, indent)
    }
  }
}
function literal(fields: Map<string, F>, open: boolean, indent: string): string {
  if (!fields.size && !open) return '{}'
  const inner = indent + '  '
  const lines = [...fields].map(([k, f]) => `${inner}${IDENT.test(k) ? k : JSON.stringify(k)}${f.optional ? '?' : ''}: ${render(f.t, inner)}`)
  if (open) lines.push(`${inner}[key: string]: unknown`)
  return `{\n${lines.join('\n')}\n${indent}}`
}

// ---------------------------------------------------------------- schema → types
const pascal = (s: string) => s.replace(/(^|[^a-zA-Z0-9])([a-zA-Z0-9])/g, (_, __, c: string) => c.toUpperCase())
const isRequired = (f: FieldDef | MemberDef) => {
  const v = f.validation
  return (v == null ? [] : Array.isArray(v) ? v : [v]).some((r) => !('expr' in r) && (r as Rule).required === true && ((r as Rule).level ?? 'error') === 'error')
}

interface Model {
  docs: Map<string, T>
  objects: Map<string, T>
  locales: string[]
  allDocs: () => T
  field(f: FieldDef | MemberDef): T
  /** TES-483: the public profile `->` on a user field returns (set when the schema has a profile type or a user field). */
  profile?: T
}

function buildModel(def: SchemaDefinition, locales: string[]): Model {
  const schema = expandSchema(def, { multiLocale: locales.length > 1 })
  const objectNames = new Set(schema.types.filter((t) => t.type === 'object').map((t) => t.name))
  const docs = new Map<string, T>()
  const objects = new Map<string, T>()
  const oneLanguage = new Map<string, T>() // object types with localized fields inside, as typed in a document-level type
  const objectTypes = new Map(schema.types.filter((t) => t.type === 'object').map((t) => [t.name, t]))
  const localizedInside = (fs: (FieldDef | MemberDef)[] | undefined, seen = new Set<string>()): boolean => (fs ?? []).some((f) => {
    if (f.localized) return true
    if ((f.fields && localizedInside(f.fields, seen)) || (f.of && localizedInside(f.of, seen))) return true
    const named = objectTypes.get(f.type)
    if (!named || seen.has(named.name)) return false
    seen.add(named.name)
    return localizedInside(named.fields, seen)
  })
  const lazy = (build: () => Map<string, F>) => { let m: Map<string, F> | undefined; return () => (m ??= build()) }
  const ctx: TypegenCtx = { ts: (f) => render(field(f), ''), objectLiteral: (fs) => literal(fieldMap(fs), false, ''), objectNames }
  const valued = (fs: FieldDef[]) => fs.filter((f) => objectNames.has(f.type) || !getFieldType(f.type)?.noValue)
  // 0.44 (TES-421): `one` is true inside a document-level i18n type, which is in one language: `localized` has no effect
  // there, and an object type with localized fields inside (the SEO plugin's `seo`) is typed inline with one value each.
  const fieldMap = (fs: FieldDef[] | undefined, one = false): Map<string, F> =>
    new Map(valued(fs ?? []).map((f) => [f.name, { t: field(f, one), optional: !(isRequired(f) && !isCondition(f.hidden)) }]))

  function base(f: FieldDef | MemberDef, one = false): T {
    if (objectNames.has(f.type)) return (one && oneLanguage.has(f.type) ? oneLanguage : objects).get(f.type)!
    const extra = f.fields?.length ? fieldMap(f.fields, one) : undefined
    switch (f.type) {
      case 'object': return { k: 'object', fields: lazy(() => fieldMap(f.fields, one)) }
      case 'reference': return { k: 'ref', to: (f.to ?? []).map((x) => x.type) }
      // TES-483: a user reference as an object, so `->` on it (and on an array of them) is typed.
      case 'user': {
        const ref = (extra?: Map<string, F>): T => ({ k: 'object', name: 'SepareUserRef', extra, fields: () => new Map([['_type', req(lit('userRef'))], ['id', req(STRING)]]) })
        return f.multiple ?? f.options?.multiple ? arr(ref(new Map([['_key', req(STRING)]]))) : ref()
      }
      case 'slug': return { k: 'object', name: 'Slug', fields: () => new Map([['_type', req(lit('slug'))], ['current', req(STRING)]]) }
      case 'image': {
        // TES-573: `options.points` adds the points (positions on the original image, each a reference or a URL).
        const points = imagePointsOptions(f)
        const withPoints = points ? new Map([...(extra ?? []), ['points', opt(arr({ k: 'object', name: 'SepareImagePoint', fields: () => new Map([
          ['_type', opt(lit('imagePoint'))], ['_key', req(STRING)], ['x', req(NUMBER)], ['y', req(NUMBER)],
          ['ref', opt({ k: 'ref', to: points.to.map((x) => x.type) })], ['href', opt(STRING)], ['label', opt(union([STRING, { k: 'localized', of: STRING }]))]]) }))] as [string, F]]) : extra
        return { k: 'object', name: 'SepareImage', extra: withPoints, fields: () => new Map([['_type', opt(lit('image'))], ['asset', req({ k: 'ref', to: ['separe.imageAsset'] })],
          ['crop', opt({ k: 'ts', text: 'ImageCrop' })], ['hotspot', opt({ k: 'ts', text: 'ImageHotspot' })], ['alt', opt(STRING)]]) }
      }
      case 'file': return { k: 'object', name: 'SepareFile', extra, fields: () => new Map([['_type', opt(lit('file'))], ['asset', req({ k: 'ref', to: ['separe.fileAsset'] })]]) }
      // TES-351: the article blocks and embed as objects, so projections into them are typed.
      case 'embed': return { k: 'object', name: 'SepareEmbed', fields: () => new Map([['_type', opt(lit('embed'))], ['url', req(STRING)],
        ...['provider', 'title', 'thumbnailUrl', 'html', 'fetchedAt', 'authorName', 'authorHandle', 'authorUrl', 'text', 'publishedAt', 'postId'].map((k) => [k, opt(STRING)] as [string, F]), ['thumbnailWidth', opt(NUMBER)], ['thumbnailHeight', opt(NUMBER)], ['width', opt(NUMBER)], ['height', opt(NUMBER)]]) }
      // TES-386: video, its poster (an image) and its WebVTT tracks.
      case 'video': {
        const ref = (to: string): T => ({ k: 'ref', to: [to] })
        const embed = base({ name: 'embed', type: 'embed' })
        const poster = base({ name: 'poster', type: 'image' })
        const track: T = { k: 'object', name: 'SepareVideoTrack', fields: () => new Map([['_type', opt(lit('videoTrack'))], ['_key', req(STRING)],
          ['kind', req(union(['subtitles', 'captions', 'descriptions', 'chapters'].map(lit)))], ['lang', req(STRING)], ['label', opt(STRING)], ['asset', req(ref('separe.fileAsset'))], ['default', opt(BOOLEAN)]]) }
        return { k: 'object', name: 'SepareVideo', extra, fields: () => new Map([['_type', opt(lit('video'))], ['asset', opt(ref('separe.fileAsset'))], ['url', opt(STRING)],
          ['provider', opt(union(['youtube', 'vimeo', 'mux', 'hls', 'url'].map(lit)))], ['embed', opt(embed)], ['poster', opt(poster)],
          ...['posterTime', 'duration', 'width', 'height'].map((k) => [k, opt(NUMBER)] as [string, F]), ...['codec', 'mimeType', 'alt', 'description'].map((k) => [k, opt(STRING)] as [string, F]),
          ['tracks', opt(arr(track))], ['transcript', opt(transcriptT())], ...['autoplay', 'loop', 'muted', 'controls', 'playsInline'].map((k) => [k, opt(BOOLEAN)] as [string, F])]) }
      }
      // audio-field: audio, its cover (an image), chapters and the transcript (TES-457).
      case 'audio': {
        const cover = base({ name: 'cover', type: 'image' })
        const chapter: T = { k: 'object', name: 'SepareAudioChapter', fields: () => new Map([['_type', opt(lit('audioChapter'))], ['_key', req(STRING)], ['start', req(NUMBER)], ['title', req(STRING)]]) }
        const transcript = transcriptT()
        return { k: 'object', name: 'SepareAudio', extra, fields: () => new Map([['_type', opt(lit('audio'))], ['asset', opt({ k: 'ref', to: ['separe.fileAsset'] })],
          ...['title', 'description'].map((k) => [k, opt(STRING)] as [string, F]), ['cover', opt(cover)], ['duration', opt(NUMBER)],
          ...['mimeType', 'codec'].map((k) => [k, opt(STRING)] as [string, F]), ['chapters', opt(arr(chapter))], ['transcript', opt(transcript)]]) }
      }
      case 'gallery': {
        const image: T = { k: 'object', name: 'SepareImage', extra: new Map([['_key', req(STRING)], ['caption', opt(STRING)], ...(extra ?? [])]),
          fields: () => new Map([['_type', opt(lit('image'))], ['asset', req({ k: 'ref', to: ['separe.imageAsset'] })], ['crop', opt({ k: 'ts', text: 'ImageCrop' })], ['hotspot', opt({ k: 'ts', text: 'ImageHotspot' })], ['alt', opt(STRING)], ['_key', req(STRING)], ['caption', opt(STRING)]]) }
        return { k: 'object', name: getFieldType('gallery')!.tsType(f as FieldDef, ctx), fields: () => new Map([['_type', opt(lit('gallery'))], ['images', opt(arr(image))], ['display', opt(union([lit('grid'), lit('carousel')]))]]) }
      }
      // TES-569: a byline, so `author[].person->name` and `author[role == "author"]` are typed.
      case 'byline': {
        const roles = bylineRoles(f).map((r) => lit(r.value))
        const credit: T = { k: 'object', name: 'SepareBylineCredit', fields: () => new Map([['_type', opt(lit('bylineCredit'))], ['_key', req(STRING)],
          ['person', req({ k: 'ref', to: (f.to ?? []).map((x) => x.type) })], ['role', req(union(roles))]]) }
        return arr(credit)
      }
      case 'code': return { k: 'object', name: 'SepareCode', fields: () => new Map([['_type', opt(lit('code'))], ['code', opt(STRING)], ['language', opt(STRING)], ['filename', opt(STRING)], ['highlightedLines', opt(arr(NUMBER))]]) }
      case 'table': {
        const row: T = { k: 'object', name: 'SepareTableRow', fields: () => new Map([['_type', req(lit('tableRow'))], ['_key', req(STRING)], ['cells', req(arr(STRING))]]) }
        return { k: 'object', name: 'SepareTable', fields: () => new Map([['_type', opt(lit('table'))], ['rows', opt(arr(row))], ['caption', opt(STRING)], ['headerRow', opt(BOOLEAN)]]) }
      }
      // TES-722: Notion's basic blocks (a toggle's body is rich text of the members it holds)
      case 'divider': return { k: 'object', name: 'SepareDivider', fields: () => new Map([['_type', opt(lit('divider'))], ['style', opt(union([lit('line'), lit('dots'), lit('space')]))]]) }
      case 'callout': return { k: 'object', name: 'SepareCallout', fields: () => new Map([['_type', opt(lit('callout'))], ['tone', opt(union([lit('info'), lit('note'), lit('success'), lit('warning')]))], ['text', opt(STRING)]]) }
      case 'tableOfContents': return { k: 'object', name: 'SepareTableOfContents', fields: () => new Map([['_type', opt(lit('tableOfContents'))]]) }
      case 'toggle': {
        const body = base({ name: 'body', type: 'array', of: toggleBodyMembers(f) } as FieldDef)
        return { k: 'object', fields: () => new Map([['_type', opt(lit('toggle'))], ['title', opt(STRING)], ['body', opt(body)]]) }
      }
      // TES-723: columns (each column's body is rich text of the members it holds), equations, buttons and breadcrumbs
      case 'columns': {
        const body = base({ name: 'body', type: 'array', of: columnBodyMembers(f) } as FieldDef)
        const column: T = { k: 'object', fields: () => new Map([['_type', opt(lit('column'))], ['_key', req(STRING)], ['body', opt(body)]]) }
        return { k: 'object', fields: () => new Map([['_type', opt(lit('columns'))], ['columns', opt(arr(column))]]) }
      }
      case 'equation': return { k: 'object', name: 'SepareEquation', fields: () => new Map([['_type', opt(lit('equation'))], ['latex', opt(STRING)]]) }
      case 'button': return { k: 'object', name: 'SepareButton', fields: () => new Map([['_type', opt(lit('button'))], ['label', opt(STRING)], ['link', opt(base({ name: 'link', type: 'link' } as FieldDef))], ['style', opt(union([lit('primary'), lit('secondary'), lit('outline')]))]]) }
      case 'breadcrumb': return { k: 'object', name: 'SepareBreadcrumb', fields: () => new Map([['_type', opt(lit('breadcrumb'))]]) }
      case 'geopoint': {
        // TES-385: options.geometry other than "point" stores GeoJSON.
        const mode = geometryOf(f)
        if (mode === 'point') return obj([['_type', opt(lit('geopoint'))], ['lat', req(NUMBER)], ['lng', req(NUMBER)], ['alt', opt(NUMBER)], ['address', opt(STRING)], ['zoom', opt(NUMBER)]])
        return union(GEOJSON_TYPES[mode].map((t) => obj([['type', req(lit(t))], ['coordinates', req({ k: 'ts', text: coordinatesTs(t) })]])))
      }
      case 'array': {
        // Sanity: an array of strings with options.list holds those values.
        const list = Array.isArray(f.options?.list) && (f.of ?? []).every((m) => m.type === 'string') ? (f.options!.list as unknown[]).map((o) => (o && typeof o === 'object' ? (o as { value: unknown }).value : o)) : null
        if (list?.length && list.every((v) => typeof v === 'string')) return arr(union((list as string[]).map(lit)))
        const of = (f.of ?? []).map((m) => member(m, f, one))
        return arr(of.length ? union(of) : UNKNOWN)
      }
    }
    const def = getFieldType(f.type)
    if (!def) return UNKNOWN
    const text = def.tsType(f as FieldDef, ctx)
    if (f.type === 'country' && text !== 'CountryCode') return tsToT(text) // TES-445: an allow-list is a union of literals
    return text === 'string' ? STRING : text === 'number' ? NUMBER : text === 'boolean' ? BOOLEAN : text === 'unknown' ? UNKNOWN : { k: 'ts', text }
  }
  function field(f: FieldDef | MemberDef, one = false): T {
    const t = base(f, one)
    return f.localized && !one ? { k: 'localized', of: t } : t
  }
  function member(m: MemberDef, owner: FieldDef | MemberDef, one = false): T {
    const t = field(m, one)
    if (getFieldType(m.type)?.primitive && !objectNames.has(m.type) || m.type === 'block') return t
    if (t.k === 'ref') return { ...t, keyed: true }
    // Object members carry _type and _key (and page builder keys: _hidden, _visibleFrom, _visibleUntil).
    const extra = new Map<string, F>([['_type', req(lit(m.name ?? m.type))], ['_key', req(STRING)]])
    for (const part of itemTypeExtras(owner as FieldDef, schema.types).split('; ').filter(Boolean)) {
      const mm = /^(\w+)(\?)?: (.+)$/.exec(part)
      if (mm) extra.set(mm[1], { t: tsToT(mm[3]), optional: !!mm[2] })
    }
    if (t.k === 'object') return t.name ? { ...t, extra: new Map([...(t.extra ?? []), ...extra]) } : { k: 'object', fields: () => new Map([...t.fields(), ...extra]) }
    return t
  }

  const names = schemaTypeNames(schema.types) // TES-618: as the declarations are named
  for (const t of schema.types) {
    const name = names.get(t.name)!
    if (t.type === 'object') {
      objects.set(t.name, { k: 'object', name, fields: lazy(() => new Map([['_type', opt(lit(t.name))], ...fieldMap(t.fields)])) })
      if (localizedInside(t.fields)) oneLanguage.set(t.name, { k: 'object', fields: lazy(() => new Map([['_type', opt(lit(t.name))], ...fieldMap(t.fields, true)])) })
    } else if (t.type === 'document') {
      docs.set(t.name, { k: 'object', name, fields: lazy(() => new Map<string, F>([
        ['_id', req(STRING)], ['_type', req(lit(t.name))], ['_rev', req(STRING)], ['_createdAt', req(STRING)], ['_updatedAt', req(STRING)],
        ['_ai', opt({ k: 'ts', text: 'SepareAiStamp' })], // TES-560: AI provenance (server-managed)
        ...(t.siteScoped || t.singleton === 'perSite' ? [['_sites', req(arr({ k: 'ts', text: 'SiteId' }))] as [string, F]] : []),
        ...(t.i18n === 'document' ? [['_lang', req({ k: 'ts', text: 'Locale' })], ['_translationOf', opt(STRING)]] as [string, F][] : []),
        ...fieldMap(t.fields, t.i18n === 'document'),
      ])) })
    }
  }
  // Asset documents are ordinary documents in every dataset (src/media/media.ts).
  const assetFields = (type: string): [string, F][] => [['_id', req(STRING)], ['_type', req(lit(type))], ['_rev', req(STRING)], ['_createdAt', req(STRING)], ['_updatedAt', req(STRING)],
    ['url', req(STRING)], ['mimeType', req(STRING)], ['size', req(NUMBER)], ['extension', req(STRING)], ['originalFilename', req(orNull(STRING))],
    ['title', opt(STRING)], ['description', opt(STRING)], ['tags', opt(arr(STRING))], ['assetId', req(STRING)], ['sha1hash', req(STRING)]]
  docs.set('separe.imageAsset', obj([...assetFields('separe.imageAsset'), ['altText', opt(STRING)], ['metadata', req(obj([
    ['dimensions', req(obj([['width', req(NUMBER)], ['height', req(NUMBER)], ['aspectRatio', req(NUMBER)]]))],
    ['lqip', opt(STRING)], ['hasAlpha', opt(BOOLEAN)], ['isOpaque', opt(BOOLEAN)],
    ['palette', opt(obj([['dominant', req(obj([['background', req(STRING)], ['foreground', req(STRING)]]))]]))],
  ], true))]]))
  docs.set('separe.fileAsset', obj([...assetFields('separe.fileAsset'), ['metadata', opt(obj([], true))]]))
  const all = union([...docs.values()])
  // TES-483: the public profile (generated as SepareProfile by src/schema/typegen.ts, on the same condition); `fields`
  // are the public custom fields, none without a profile type (every account has the basic profile).
  const profileType = schema.types.find((t) => t.type === 'object' && t.profile === true)
  const profile: T | undefined = !hasProfiles(schema) ? undefined : { k: 'object', name: 'SepareProfile', fields: lazy(() => new Map<string, F>([
    ['_type', req(lit('separe.profile'))], ['_id', req(STRING)], ['name', req(orNull(STRING))], ['avatar', opt(orNull(obj([['url', req(STRING)]])))],
    ['title', opt(STRING)], ['bio', opt(STRING)], ['pronouns', opt(STRING)], ['links', opt(arr(obj([['label', req(STRING)], ['url', req(STRING)]])))],
    ['slug', req(orNull(STRING))], ['updatedAt', req(orNull(STRING))],
    ['fields', req({ k: 'object', fields: lazy(() => new Map(valued(profileType?.fields ?? []).filter((f) => f.audience === 'public').map((f) => [f.name, { t: field(f), optional: true }]))) })],
  ])) }
  return { docs, objects, locales, allDocs: () => all, field, profile }
}

/** The few registry type strings we can look into (page builder extras). */
function tsToT(text: string): T {
  if (text === 'string') return STRING
  if (text === 'number') return NUMBER
  if (text === 'boolean') return BOOLEAN
  const lits = text.split(' | ').map((p) => /^"(?:[^"\\]|\\.)*"$/.test(p) ? lit(JSON.parse(p)) : null)
  return lits.every(Boolean) ? union(lits as T[]) : { k: 'ts', text }
}

// ---------------------------------------------------------------- inference
interface Scope { t: T; parent: Scope | null }

function attr(t: T, name: string, m: Model): T {
  return mapT(t, (x) => {
    switch (x.k) {
      case 'object': {
        const f = fieldsOf(x).get(name)
        if (!f) return x.open ? UNKNOWN : NULL
        return f.optional ? orNull(f.t) : f.t
      }
      case 'array': return arr(attr(x.of, name, m))
      case 'localized': return m.locales.includes(name) ? orNull(x.of) : NULL
      case 'ref': return name === '_ref' ? STRING : name === '_type' ? lit('reference') : name === '_weak' ? orNull(BOOLEAN) : name === '_key' && x.keyed ? STRING : NULL
      case 'unknown': case 'ts': return UNKNOWN
      default: return NULL
    }
  })
}

function deref(t: T, m: Model): T {
  return mapT(t, (x) => {
    if (x.k === 'ref') return orNull(x.to.length ? union(x.to.map((n) => m.docs.get(n) ?? UNKNOWN)) : m.allDocs())
    if (x.k === 'array') return arr(deref(x.of, m))
    // TES-483: a `user` field dereferences to the person's public profile (null while the profiles module is off).
    if (x.k === 'object' && x.name === 'SepareUserRef') return m.profile ? orNull(m.profile) : NULL
    if (x.k === 'unknown' || x.k === 'ts') return UNKNOWN
    return NULL
  })
}

/** The `_type` literal of a type, when it has exactly one. */
function typeLiteral(t: T, m: Model): string | undefined {
  const tt = nonNull(attr(t, '_type', m))
  return tt.k === 'string' ? tt.lit : undefined
}

/** A condition decided for one member type (true / false), or undefined when it depends on the data. */
function staticBool(n: Node, t: T, sc: Scope, m: Model): boolean | undefined {
  if (n.t === 'lit' && typeof n.v === 'boolean') return n.v
  if (n.t === 'bin' && (n.op === '&&' || n.op === '||')) {
    const a = staticBool(n.l, t, sc, m), b = staticBool(n.r, t, sc, m)
    if (n.op === '&&') return a === false || b === false ? false : a === true && b === true ? true : undefined
    return a === true || b === true ? true : a === false && b === false ? false : undefined
  }
  if (n.t === 'not') { const v = staticBool(n.e, t, sc, m); return v === undefined ? undefined : !v }
  const isType = (x: Node) => x.t === 'attr' && x.base === null && x.name === '_type'
  if (n.t === 'bin' && (n.op === '==' || n.op === '!=')) {
    const [a, b] = isType(n.l) ? [n.l, n.r] : [n.r, n.l]
    if (isType(a) && b.t === 'lit' && typeof b.v === 'string') {
      const tl = typeLiteral(t, m)
      if (tl === undefined) return undefined
      return (tl === b.v) === (n.op === '==')
    }
  }
  if (n.t === 'bin' && n.op === 'in' && isType(n.l) && n.r.t === 'array' && n.r.items.every((i) => !i.spread && i.e.t === 'lit' && typeof i.e.v === 'string')) {
    const tl = typeLiteral(t, m)
    return tl === undefined ? undefined : n.r.items.some((i) => (i.e as { v: unknown }).v === tl)
  }
  if (n.t === 'call' && n.name === 'defined' && n.args.length === 1) {
    const v = infer(n.args[0], { t, parent: sc.parent }, m)
    if (v.k === 'null') return false
    if (!canBeNull(v)) return true
  }
  return undefined
}

function narrow(t: T, cond: Node, sc: Scope, m: Model): T {
  return union(members(t).filter((x) => staticBool(cond, x, { t: x, parent: sc }, m) !== false))
}

function projectEntries(o: Node & { t: 'object' }, sc: Scope, m: Model): T {
  const out = new Map<string, F>()
  let open = false
  const spread = (v: T, optional: boolean) => {
    for (const x of members(v)) {
      if (x.k === 'object') { for (const [k, f] of fieldsOf(x)) out.set(k, { t: f.t, optional: optional || f.optional || members(v).length > 1 }); if (x.open) open = true }
      else if (x.k === 'unknown' || x.k === 'ts') open = true
    }
  }
  for (const e of o.entries) {
    if ('spread' in e) { const v = infer(e.spread, sc, m); spread(v, canBeNull(v)) }
    else if ('cond' in e) {
      const c = staticBool(e.cond, sc.t, sc, m)
      if (c === false) continue
      spread(infer(e.then, sc, m), c !== true)
    } else out.set(e.key, req(infer(e.e, sc, m)))
  }
  return { k: 'object', fields: () => out, open }
}

function project(t: T, o: Node & { t: 'object' }, sc: Scope, m: Model): T {
  return mapT(t, (x) => {
    if (x.k === 'array') return arr(union(members(x.of).map((el) => projectOne(el, o, sc, m))))
    return projectOne(x, o, sc, m)
  })
}
function projectOne(x: T, o: Node & { t: 'object' }, sc: Scope, m: Model): T {
  if (x.k === 'object') return projectEntries(o, { t: x, parent: sc }, m)
  if (x.k === 'unknown' || x.k === 'ts') return UNKNOWN
  return NULL
}

function withScore(t: T): T {
  return mapT(t, (x) => x.k === 'object' ? { k: 'object', fields: () => new Map([...fieldsOf(x), ['_score', req(NUMBER)]]), open: x.open } : x)
}

const numberish = (t: T) => members(t).every((x) => x.k === 'number')
const stringish = (t: T) => members(t).every((x) => x.k === 'string')

function infer(n: Node, sc: Scope, m: Model): T {
  switch (n.t) {
    case 'lit': return n.v === null ? NULL : typeof n.v === 'string' ? lit(n.v) : typeof n.v === 'number' ? NUMBER : typeof n.v === 'boolean' ? BOOLEAN : UNKNOWN
    case 'everything': return arr(m.allDocs())
    case 'this': return sc.t
    case 'parent': { let s: Scope | null = sc; for (let i = 0; i < n.n && s; i++) s = s.parent; return s ? s.t : NULL }
    case 'param': return n.name === 'identity' ? orNull(STRING) : UNKNOWN
    case 'attr': return attr(n.base === null ? sc.t : infer(n.base, sc, m), n.name, m)
    case 'array': return arr(union(n.items.map((i) => { const v = infer(i.e, sc, m); return i.spread ? mapT(v, (x) => (x.k === 'array' ? x.of : NEVER)) : v })))
    case 'object': return projectEntries(n, sc, m)
    case 'project': return project(infer(n.base, sc, m), n.obj, sc, m)
    case 'filter': return mapT(infer(n.base, sc, m), (x) => x.k === 'array' ? arr(narrow(x.of, n.cond, sc, m)) : x.k === 'unknown' ? UNKNOWN : NULL)
    case 'element': return mapT(infer(n.base, sc, m), (x) => x.k === 'array' ? orNull(x.of) : x.k === 'unknown' ? UNKNOWN : NULL)
    case 'slice': case 'order': return mapT(infer(n.base, sc, m), (x) => x.k === 'array' || x.k === 'unknown' ? x : NULL)
    case 'score': return mapT(infer(n.base, sc, m), (x) => x.k === 'array' ? arr(withScore(x.of)) : x.k === 'unknown' ? UNKNOWN : NULL)
    case 'flat': return mapT(infer(n.base, sc, m), (x) => x.k === 'array' ? arr(mapT(x.of, (el) => (el.k === 'array' ? el.of : el))) : x.k === 'unknown' ? UNKNOWN : NULL)
    case 'deref': return deref(infer(n.base, sc, m), m)
    case 'not': { const v = infer(n.e, sc, m); return members(v).every((x) => x.k === 'boolean') ? BOOLEAN : orNull(BOOLEAN) }
    case 'neg': { const v = infer(n.e, sc, m); return numberish(v) ? NUMBER : orNull(NUMBER) }
    case 'bin': {
      if (n.op === '==' || n.op === '!=') return BOOLEAN
      if (['<', '<=', '>', '>=', 'in', 'match', '&&', '||'].includes(n.op)) return orNull(BOOLEAN)
      const l = infer(n.l, sc, m), r = infer(n.r, sc, m)
      if (n.op === '+') {
        if (numberish(l) && numberish(r)) return NUMBER
        if (stringish(l) && stringish(r)) return STRING
        if (l.k === 'array' && r.k === 'array') return arr(union([l.of, r.of]))
        return UNKNOWN
      }
      if (n.op === '/' || n.op === '%') return orNull(NUMBER)
      return numberish(l) && numberish(r) ? NUMBER : orNull(NUMBER)
    }
    case 'call': return call(n, sc, m)
    case 'pair': case 'tuple': return UNKNOWN
  }
}

function call(n: Node & { t: 'call' }, sc: Scope, m: Model): T {
  const a = () => infer(n.args[0], sc, m)
  switch (n.name) {
    case 'select': {
      const out: T[] = []
      for (const x of n.args) {
        if (x.t !== 'pair') { out.push(infer(x, sc, m)); return union(out) }
        const c = staticBool(x.l, sc.t, sc, m)
        if (c === false) continue
        out.push(infer(x.r, sc, m))
        if (c === true) return union(out)
      }
      return union([...out, NULL])
    }
    case 'coalesce': {
      const out: T[] = []
      for (const x of n.args) {
        const t = infer(x, sc, m)
        out.push(nonNull(t))
        if (!canBeNull(t)) return union(out)
        if (t.k === 'unknown') return UNKNOWN
      }
      return union([...out, NULL])
    }
    case 'count': return members(a()).every((x) => x.k === 'array') ? NUMBER : orNull(NUMBER)
    case 'defined': case 'references': return BOOLEAN
    case 'length': return orNull(NUMBER)
    case 'lower': case 'upper': case 'string': case 'dateTime': case 'pt::text': case 'separe::url': case 'separe::href': case 'separe::imageUrl': case 'separe::imageAlt': case 'separe::path': case 'array::join': return orNull(STRING)
    case 'separe::videoSrc': case 'separe::videoPoster': return orNull(STRING) // TES-386
    case 'separe::videoTracks': return orNull(arr({ k: 'object', fields: () => new Map([['kind', req(union(['subtitles', 'captions', 'descriptions', 'chapters'].map(lit)))], ['srclang', req(STRING)], ['label', req(STRING)], ['src', req(STRING)], ['default', req(BOOLEAN)]]) }))
    case 'now': case 'separe::now': return STRING
    case 'identity': return orNull(STRING)
    case 'round': case 'math::avg': case 'math::min': case 'math::max': case 'geo::distance': return orNull(NUMBER)
    case 'math::sum': return NUMBER
    case 'string::startsWith': case 'geo::contains': case 'geo::intersects': return orNull(BOOLEAN)
    case 'string::split': return orNull(arr(STRING))
    case 'geo': case 'geo::latLng': return orNull({ k: 'ts', text: '{ type: string; coordinates: unknown }' })
    case 'array::compact': return mapT(a(), (x) => x.k === 'array' ? arr(nonNull(x.of)) : x.k === 'unknown' ? UNKNOWN : NULL)
    case 'array::unique': case 'separe::visible': return mapT(a(), (x) => x.k === 'array' || x.k === 'unknown' ? x : NULL)
    case 'separe::locale': return mapT(a(), (x) => x.k === 'localized' ? orNull(x.of) : x)
    case 'separe::descendants': return orNull(arr(STRING))
    case 'separe::ancestors': return orNull(arr(sameDoc(n.args[0], sc, m)))
    case 'separe::translation': return orNull(sameDoc(n.args[0], sc, m))
    case 'separe::translations': return arr(sameDoc(n.args[0], sc, m))
  }
  return UNKNOWN
}

/** `fn(_id, …)` on a document returns documents of the same type; otherwise any document. */
function sameDoc(arg: Node | undefined, sc: Scope, m: Model): T {
  if (arg?.t === 'attr' && arg.base === null && arg.name === '_id') {
    const tl = typeLiteral(sc.t, m)
    if (tl && m.docs.has(tl)) return m.docs.get(tl)!
  }
  return m.allDocs()
}

/** `POSTS_QUERY` → `PostsQuery`, `postsQuery` → `PostsQuery`. */
const typeNameOf = (name: string) => pascal(/^[A-Z0-9_]+$/.test(name) ? name.toLowerCase() : name)

// ---------------------------------------------------------------- entry points
interface QueryInput {
  /** Variable name (`POSTS_QUERY`); the result type is named after it (`PostsQueryResult`). */
  name?: string
  query: string
  /** Where it was found, for the comment above the type (`lib/queries.ts:12`). */
  source?: string
}

interface QueryTypeResult { name: string; typeName: string; query: string; type: string; source?: string; error?: string }

/** The result type of one query as TypeScript (unknown when it does not parse). */
export function inferQueryType(def: SchemaDefinition, locales: string[], query: string): string {
  return render(infer(parse(query), { t: NULL, parent: null }, buildModel(def, locales)), '')
}

/**
 * Schema types (as `separe typegen` always wrote) plus one `<Name>Result` type per query and the `SepareQueries`
 * map that types `client.fetch(query)` through module augmentation of `separe`.
 */
export function generateQueryTypes(def: SchemaDefinition, locales: string[], queries: QueryInput[], opts: { sites?: string[]; module?: string } = {}): { typescript: string; queries: QueryTypeResult[] } {
  const model = buildModel(def, locales)
  const used = new Set<string>()
  const results: QueryTypeResult[] = queries.map((q, i) => {
    let typeName = `${q.name ? typeNameOf(q.name) : `Query${i + 1}`}Result`
    for (let n = 2; used.has(typeName); n++) typeName = typeName.replace(/\d*Result$/, `${n}Result`)
    used.add(typeName)
    const name = q.name ?? `query${i + 1}`
    try {
      return { name, typeName, query: q.query, source: q.source, type: render(infer(parse(q.query), { t: NULL, parent: null }, model), '') }
    } catch (e) {
      return { name, typeName, query: q.query, source: q.source, type: 'unknown', error: (e as Error).message }
    }
  })
  const out = [generateTypes(def, locales, { sites: opts.sites, module: opts.module }).trimEnd(), '']
  if (results.length) {
    out.push('// ---------------------------------------------------------------- query results (defineQuery)', '')
    for (const r of results) {
      const where = [r.source, r.name].filter(Boolean).join(' ')
      out.push(`/** ${where.replace(/\*\//g, '* /')}${r.error ? ` (could not infer: ${r.error.replace(/\*\//g, '* /')})` : ''} */`)
      out.push(`export type ${r.typeName} = ${r.type}`, '')
    }
    const seen = new Set<string>()
    out.push(`declare module ${JSON.stringify(opts.module ?? 'separe')} {`, '  interface SepareQueries {')
    for (const r of results) {
      if (seen.has(r.query)) continue // the same text twice: one entry (duplicate keys would not compile)
      seen.add(r.query)
      out.push(`    ${JSON.stringify(r.query)}: ${r.typeName}`)
    }
    out.push('  }', '}', '')
  }
  return { typescript: out.join('\n'), queries: results }
}
