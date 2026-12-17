// WS-R (TES-148): JSON Schema (draft 2020-12) of the stored documents, generated from the content schema.
// Served by GET /v1/projects/:pid/schema/json-schema, `separe schema pull --format json-schema` and MCP
// get_schema { format: "json-schema" }. Sugar field types are expanded first (like typegen), so the schema
// describes what is stored and returned by queries. It is descriptive: Separe's own validator stays the authority
// (custom rules, uniqueness, reference targets and conditional fields are not expressed here).
import { isPrivateField } from './groups.ts' // TES-858
import type { FieldDef, MemberDef, SchemaDefinition, TypeDef } from './types.ts'
import { GEOJSON_SCHEMA, GEOJSON_TYPES, geometryOf } from './fields/shared/geometry.ts' // TES-385
import { expandSchema, getFieldType } from './fields/index.ts'
import { setting } from './fields/registry.ts'
import { listValues } from './fields/types/text.ts'
import { countryAllowList } from './fields/types/country.ts' // TES-445
import { toggleBodyMembers } from './fields/types/notion-blocks.ts' // TES-722
import { columnBodyMembers } from './fields/types/notion-layout.ts' // TES-723
import { isCondition } from './fields/shared/conditions.ts'
import { COUNTRY_CODES } from '../../sdk/countries.js'
import { SepareError } from '../lib/errors.ts'
import { embargoField } from '../content/embargo.ts' // TES-559
import { isRequired, plainRules } from './rules.ts' // TES-750

type JS = Record<string, unknown>
const DRAFT = 'https://json-schema.org/draft/2020-12/schema'

const rulesOf = plainRules
const ruleNum = (f: FieldDef | MemberDef, k: 'min' | 'max' | 'length') => {
  for (const r of rulesOf(f)) if ((r.level ?? 'error') === 'error' && typeof r[k] === 'number') return r[k] as number
  return undefined
}

/** Shared value shapes, referenced from fields as #/$defs/separe.<name>. */
/** TES-457: the transcript of an audio or uploaded video value (Transcribe in the Studio, transcribe_asset). */
const TRANSCRIPT: JS = { type: 'object', description: 'Text and timed segments (seconds), from transcribe_asset; editable', properties: { _type: { const: 'audioTranscript' }, text: { type: 'string' }, lang: { type: 'string' },
  segments: { type: 'array', items: { type: 'object', required: ['start', 'end', 'text'], properties: { _key: { type: 'string' }, start: { type: 'number', minimum: 0 }, end: { type: 'number', minimum: 0 }, text: { type: 'string' } } } } } }

const SHARED: Record<string, JS> = {
  'separe.reference': { type: 'object', required: ['_ref'], properties: { _type: { const: 'reference' }, _ref: { type: 'string', description: 'Published document id' }, _weak: { type: 'boolean' }, _key: { type: 'string' } } },
  'separe.slug': { type: 'object', required: ['current'], properties: { _type: { const: 'slug' }, current: { type: 'string' } } },
  'separe.image': {
    type: 'object', required: ['asset'],
    properties: {
      _type: { const: 'image' }, asset: { $ref: '#/$defs/separe.reference' }, alt: { type: 'string' },
      crop: { type: 'object', properties: { top: { type: 'number' }, bottom: { type: 'number' }, left: { type: 'number' }, right: { type: 'number' } } },
      hotspot: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' }, width: { type: 'number' }, height: { type: 'number' } } },
      // TES-573: points of a field with options.points (x, y: fractions of the original image)
      points: { type: 'array', items: { type: 'object', required: ['x', 'y'], properties: { _type: { const: 'imagePoint' }, _key: { type: 'string' }, x: { type: 'number', minimum: 0, maximum: 1 }, y: { type: 'number', minimum: 0, maximum: 1 }, ref: { $ref: '#/$defs/separe.reference' }, href: { type: 'string' }, label: { anyOf: [{ type: 'string' }, { type: 'object', additionalProperties: { type: 'string' } }] } } } },
    },
  },
  'separe.file': { type: 'object', required: ['asset'], properties: { _type: { const: 'file' }, asset: { $ref: '#/$defs/separe.reference' } } },
  'separe.geopoint': { type: 'object', required: ['lat', 'lng'], properties: { _type: { const: 'geopoint' }, lat: { type: 'number', minimum: -90, maximum: 90 }, lng: { type: 'number', minimum: -180, maximum: 180 }, alt: { type: 'number' }, address: { type: 'string' }, zoom: { type: 'number' } } },
  // TES-385: map fields with options.geometry other than "point" store GeoJSON.
  'separe.geojsonPoint': GEOJSON_SCHEMA.Point,
  'separe.geojsonMultiPoint': GEOJSON_SCHEMA.MultiPoint,
  'separe.geojsonLineString': GEOJSON_SCHEMA.LineString,
  'separe.geojsonPolygon': GEOJSON_SCHEMA.Polygon,
  'separe.link': {
    type: 'object', required: ['kind'],
    properties: { _type: { const: 'link' }, kind: { enum: ['internal', 'external', 'email', 'phone', 'file', 'anchor'] }, reference: { $ref: '#/$defs/separe.reference' }, href: { type: 'string' }, text: { type: 'string' }, newTab: { type: 'boolean' }, anchor: { type: 'string' } },
  },
  'separe.embed': { type: 'object', required: ['url'], properties: { _type: { const: 'embed' }, url: { type: 'string', format: 'uri' }, provider: { type: 'string' }, title: { type: 'string' }, thumbnailUrl: { type: 'string' }, thumbnailWidth: { type: 'number' }, thumbnailHeight: { type: 'number' }, html: { type: 'string' }, width: { type: 'number' }, height: { type: 'number' }, fetchedAt: { type: 'string', format: 'date-time' }, authorName: { type: 'string' }, authorHandle: { type: 'string' }, authorUrl: { type: 'string' }, text: { type: 'string' }, publishedAt: { type: 'string' }, postId: { type: 'string' } } },
  // TES-386
  'separe.video': {
    type: 'object', description: 'An uploaded video (asset) or an external source (url), not both',
    properties: {
      _type: { const: 'video' }, asset: { $ref: '#/$defs/separe.reference' }, url: { type: 'string', format: 'uri' }, provider: { enum: ['youtube', 'vimeo', 'mux', 'hls', 'url'] },
      embed: { $ref: '#/$defs/separe.embed' }, poster: { $ref: '#/$defs/separe.image' },
      posterTime: { type: 'number', minimum: 0 }, duration: { type: 'number', minimum: 0, description: 'Seconds' }, width: { type: 'number', minimum: 0 }, height: { type: 'number', minimum: 0 },
      codec: { type: 'string' }, mimeType: { type: 'string' }, alt: { type: 'string' }, description: { type: 'string' },
      tracks: { type: 'array', items: { type: 'object', required: ['kind', 'lang', 'asset'], properties: { _type: { const: 'videoTrack' }, _key: { type: 'string' }, kind: { enum: ['subtitles', 'captions', 'descriptions', 'chapters'] }, lang: { type: 'string' }, label: { type: 'string' }, asset: { $ref: '#/$defs/separe.reference' }, default: { type: 'boolean' } } } },
      autoplay: { type: 'boolean' }, loop: { type: 'boolean' }, muted: { type: 'boolean' }, controls: { type: 'boolean' }, playsInline: { type: 'boolean' },
      transcript: TRANSCRIPT,
    },
  },
  // audio-field
  'separe.audio': {
    type: 'object', description: 'An uploaded audio file with its title, cover image, duration and chapters',
    properties: {
      _type: { const: 'audio' }, asset: { $ref: '#/$defs/separe.reference' }, title: { type: 'string' }, description: { type: 'string' }, cover: { $ref: '#/$defs/separe.image' },
      duration: { type: 'number', minimum: 0, description: 'Seconds' }, mimeType: { type: 'string' }, codec: { type: 'string' },
      chapters: { type: 'array', items: { type: 'object', required: ['start', 'title'], properties: { _type: { const: 'audioChapter' }, _key: { type: 'string' }, start: { type: 'number', minimum: 0, description: 'Seconds' }, title: { type: 'string' } } } },
      transcript: TRANSCRIPT,
    },
  },
  // TES-351: article blocks
  'separe.gallery': {
    type: 'object', properties: {
      _type: { type: 'string' }, display: { enum: ['grid', 'carousel'] },
      images: { type: 'array', items: { allOf: [{ $ref: '#/$defs/separe.image' }, { type: 'object', required: ['_key'], properties: { _key: { type: 'string' }, caption: { type: 'string' } } }] } },
    },
  },
  'separe.code': { type: 'object', properties: { _type: { type: 'string' }, code: { type: 'string' }, language: { type: 'string' }, filename: { type: 'string' }, highlightedLines: { type: 'array', items: { type: 'integer', minimum: 1 } } } },
  'separe.table': {
    type: 'object', properties: {
      _type: { type: 'string' }, caption: { type: 'string' }, headerRow: { type: 'boolean', description: 'The first row is the header' },
      rows: { type: 'array', items: { type: 'object', required: ['_key', 'cells'], properties: { _type: { const: 'tableRow' }, _key: { type: 'string' }, cells: { type: 'array', items: { type: 'string' } } } } },
    },
  },
  // TES-722: Notion's basic blocks
  'separe.divider': { type: 'object', properties: { _type: { type: 'string' }, style: { enum: ['line', 'dots', 'space'] } } },
  'separe.callout': { type: 'object', properties: { _type: { type: 'string' }, tone: { enum: ['info', 'note', 'success', 'warning'] }, text: { type: 'string', description: 'Plain text; line breaks are kept' } } },
  'separe.tableOfContents': { type: 'object', description: 'Lists the headings of the text it sits in; stores nothing', properties: { _type: { type: 'string' } } },
  // TES-723: equations, buttons and breadcrumbs (columns are built per field: a column's body holds the field's members)
  'separe.equation': { type: 'object', properties: { _type: { type: 'string' }, latex: { type: 'string', maxLength: 10000, description: 'LaTeX source, without $$' } } },
  'separe.breadcrumb': { type: 'object', description: 'The page\'s trail in its page tree; stores nothing', properties: { _type: { type: 'string' } } },
  'separe.countryCode': { type: 'string', enum: [...COUNTRY_CODES], description: 'ISO 3166-1 alpha-2 code, upper case (XK: Kosovo)' }, // TES-445
  'separe.userRef': { type: 'object', required: ['id'], properties: { _type: { const: 'userRef' }, id: { type: 'string' }, _key: { type: 'string' } } },
  'separe.block': {
    type: 'object', required: ['_type', 'children'], description: 'Portable Text block',
    properties: {
      _type: { const: 'block' }, _key: { type: 'string' }, style: { type: 'string' }, listItem: { enum: ['bullet', 'number', 'todo'] }, level: { type: 'integer', minimum: 1 }, checked: { type: 'boolean', description: 'A to-do item (listItem "todo") is done' }, toggle: { type: 'boolean', description: 'A toggle heading: folds the blocks after it up to the next heading of its level or higher' },
      markDefs: { type: 'array', items: { type: 'object', required: ['_key', '_type'], properties: { _key: { type: 'string' }, _type: { type: 'string' } } } },
      children: { type: 'array', items: { type: 'object', required: ['_type', 'text'], properties: { _type: { const: 'span' }, _key: { type: 'string' }, text: { type: 'string' }, marks: { type: 'array', items: { type: 'string' } } } } },
    },
  },
}

interface JsonSchemaOptions {
  /** Project locales (localized fields become an object keyed by locale). */
  locales: string[]
  /** Only this type (document or object); 404 when unknown. */
  type?: string
  title?: string
}

/** JSON Schema 2020-12 for a project's documents: `oneOf` the document types, each type under `$defs`. */
export function schemaJsonSchema(def: SchemaDefinition | { def: SchemaDefinition }, opts: JsonSchemaOptions): JS {
  const raw = 'def' in def ? def.def : def
  const schema = expandSchema(raw, { multiLocale: opts.locales.length > 1 })
  const objectNames = new Set(schema.types.filter((t) => t.type === 'object').map((t) => t.name))
  const used = new Set<string>()
  const ref = (name: string) => { used.add(name); return { $ref: `#/$defs/${name}` } }

  const localized = (inner: JS): JS => ({ type: 'object', description: 'One value per locale', properties: Object.fromEntries(opts.locales.map((l) => [l, inner])), additionalProperties: false })

  const objectOf = (fields: FieldDef[] | undefined, extra: JS = {}, required: string[] = [], owner?: TypeDef): JS => {
    const props: JS = { ...extra }
    const req = [...required]
    for (const f of fields ?? []) {
      if (!objectNames.has(f.type) && getFieldType(f.type)?.noValue) continue
      // TES-858: a private field is marked and never required (readers without content:private-fields never get it).
      const priv = !!owner && isPrivateField(owner, f)
      props[f.name] = priv ? { ...fieldSchema(f), 'x-separe-private': true } : fieldSchema(f)
      if (isRequired(f) && !isCondition(f.hidden) && !priv) req.push(f.name)
    }
    return { type: 'object', properties: props, ...(req.length ? { required: req } : {}) }
  }

  const withDoc = (s: JS, f: FieldDef | MemberDef): JS => {
    const out: JS = { ...s }
    if (f.title) out.title = f.title
    if (f.description) out.description = f.description
    if ((f as FieldDef).deprecated) out.deprecated = true
    if ((f as FieldDef).readOnly === true) out.readOnly = true
    return out
  }

  /** The value of one field or array member, without localization. */
  const valueSchema = (f: FieldDef | MemberDef): JS => {
    if (objectNames.has(f.type)) return ref(f.type)
    const min = ruleNum(f, 'min'), max = ruleNum(f, 'max'), len = ruleNum(f, 'length')
    const strBounds = { ...(min !== undefined ? { minLength: min } : {}), ...(max !== undefined ? { maxLength: max } : {}), ...(len !== undefined ? { minLength: len, maxLength: len } : {}) }
    const arrBounds = { ...(min !== undefined ? { minItems: min } : {}), ...(max !== undefined ? { maxItems: max } : {}), ...(len !== undefined ? { minItems: len, maxItems: len } : {}) }
    switch (f.type) {
      case 'string': case 'text': {
        const list = listValues(f)
        return list.length ? { enum: list } : { type: 'string', ...strBounds }
      }
      case 'url': return { type: 'string', format: f.options?.allowRelative ? 'uri-reference' : 'uri' }
      case 'email': return { type: 'string', format: 'email' }
      case 'date': return { type: 'string', format: 'date' }
      case 'datetime': return { type: 'string', format: 'date-time' }
      case 'time': return { type: 'string', pattern: '^\\d{2}:\\d{2}(:\\d{2})?$' }
      case 'color': return { type: 'string', pattern: '^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$' }
      case 'country': { const allowed = countryAllowList(f); return allowed ? { type: 'string', enum: allowed } : ref('separe.countryCode') } // TES-445
      case 'number': case 'range': {
        const list = listValues(f)
        if (list.length) return { enum: list }
        const integer = rulesOf(f).some((r) => r.integer)
        return { type: integer ? 'integer' : 'number', ...(min !== undefined ? { minimum: min } : {}), ...(max !== undefined ? { maximum: max } : {}) }
      }
      case 'boolean': return { type: 'boolean' }
      case 'slug': return ref('separe.slug')
      case 'reference': {
        const to = (f.to ?? []).map((t) => t.type)
        return { ...ref('separe.reference'), ...(to.length ? { description: `Reference to ${to.join(' or ')}` } : {}) }
      }
      case 'image': return f.fields?.length ? { allOf: [ref('separe.image'), objectOf(f.fields)] } : ref('separe.image')
      case 'file': return f.fields?.length ? { allOf: [ref('separe.file'), objectOf(f.fields)] } : ref('separe.file')
      case 'geopoint': {
        const mode = geometryOf(f)
        if (mode === 'point') return ref('separe.geopoint')
        const kinds = GEOJSON_TYPES[mode].map((t) => ref(`separe.geojson${t}`))
        return kinds.length === 1 ? kinds[0] : { oneOf: kinds }
      }
      case 'link': return ref('separe.link')
      case 'embed': return ref('separe.embed')
      case 'video': { // TES-386: its poster and embed use the shared image and embed shapes
        ref('separe.image'); ref('separe.embed')
        return f.fields?.length ? { allOf: [ref('separe.video'), objectOf(f.fields)] } : ref('separe.video')
      }
      case 'audio': { // audio-field: its cover uses the shared image shape
        ref('separe.image')
        return f.fields?.length ? { allOf: [ref('separe.audio'), objectOf(f.fields)] } : ref('separe.audio')
      }
      case 'gallery': {
        ref('separe.image') // the gallery's images use it
        return f.fields?.length ? { allOf: [ref('separe.gallery'), { type: 'object', properties: { images: { type: 'array', items: objectOf(f.fields) } } }] } : ref('separe.gallery')
      }
      case 'code': return ref('separe.code')
      case 'table': return ref('separe.table')
      // TES-722: Notion's basic blocks (a toggle's body is rich text of the members it holds)
      case 'divider': return ref('separe.divider')
      case 'callout': return ref('separe.callout')
      case 'tableOfContents': return ref('separe.tableOfContents')
      case 'toggle': return { type: 'object', properties: { _type: { type: 'string' }, title: { type: 'string' }, body: valueSchema({ name: 'body', type: 'array', of: toggleBodyMembers(f) } as FieldDef) } }
      // TES-723
      case 'columns': return { type: 'object', properties: { _type: { type: 'string' }, columns: { type: 'array', minItems: 2, maxItems: 4, items: { type: 'object', properties: { _type: { const: 'column' }, _key: { type: 'string' }, body: valueSchema({ name: 'body', type: 'array', of: columnBodyMembers(f) } as FieldDef) } } } } }
      case 'equation': return ref('separe.equation')
      case 'breadcrumb': return ref('separe.breadcrumb')
      case 'button': return { type: 'object', properties: { _type: { type: 'string' }, label: { type: 'string' }, link: ref('separe.link'), style: { enum: ['primary', 'secondary', 'outline'] } } }
      case 'block': return ref('separe.block')
      case 'json': return {}
      case 'user': return setting(f, 'multiple') ? { type: 'array', items: ref('separe.userRef'), ...arrBounds } : ref('separe.userRef')
      case 'object': return objectOf(f.fields)
      case 'array': {
        // Sanity: an array of strings with options.list is a set of predefined values (checkboxes).
        const list = Array.isArray(f.options?.list) ? (f.options.list as unknown[]).map((o) => (o && typeof o === 'object' ? (o as { value: unknown }).value : o)) : null
        if (list?.length && (f.of ?? []).every((m) => m.type === 'string' || m.type === 'number')) return { type: 'array', items: { enum: list }, uniqueItems: true, ...arrBounds }
        const members = (f.of ?? []).map(memberSchema)
        return { type: 'array', items: members.length === 1 ? members[0] : members.length ? { anyOf: members } : {}, ...arrBounds }
      }
    }
    // Plugin and future field types: describe the value shape in words.
    const t = getFieldType(f.type)
    let hint = ''
    try { hint = t?.agentHint(f as FieldDef) ?? '' } catch { /* plugin hint failed */ }
    return hint ? { description: `${f.type}: ${hint}` } : {}
  }

  /** An array member: primitives as values, objects carry `_type` (the member name) and `_key`. */
  const memberSchema = (m: MemberDef): JS => {
    const s = valueSchema(m)
    if (m.type === 'block' || getFieldType(m.type)?.primitive) return withDoc(s, m)
    const name = m.name ?? m.type
    const keyed = { type: 'object', required: ['_key'], properties: { _type: { const: name }, _key: { type: 'string' } } }
    return withDoc({ allOf: [s, keyed] }, m)
  }

  // 0.44 (TES-421): a document-level i18n type is in one language, so `localized` has no effect inside it. A localized
  // field of an object type (the SEO plugin's `seo`) is per language in field-level types and one value in
  // document-level ones, so its schema accepts both.
  let scope: 'field' | 'one' | 'object' = 'field'
  function fieldSchema(f: FieldDef): JS {
    const v = valueSchema(f)
    if (!f.localized || scope === 'one') return withDoc(v, f)
    return withDoc(scope === 'object' ? { anyOf: [localized(v), v], description: 'One value per locale (one value in document-level i18n types)' } : localized(v), f)
  }

  const typeSchema = (t: TypeDef): JS => {
    scope = t.type === 'object' ? 'object' : t.i18n === 'document' ? 'one' : 'field'
    try { return typeSchemaOf(t) } finally { scope = 'field' }
  }
  const typeSchemaOf = (t: TypeDef): JS => {
    if (t.type === 'document') {
      const sys: JS = {
        _id: { type: 'string', description: 'Document id; drafts are prefixed with "drafts."' }, _type: { const: t.name },
        _rev: { type: 'string' }, _createdAt: { type: 'string', format: 'date-time' }, _updatedAt: { type: 'string', format: 'date-time' },
      }
      if (t.siteScoped || t.singleton === 'perSite') sys._sites = { type: 'array', items: { type: 'string' }, description: 'Sites this document appears on' }
      if (t.i18n === 'document') {
        sys._lang = opts.locales.length ? { enum: opts.locales } : { type: 'string' }
        sys._translationOf = { type: 'string', description: 'Base id of the source-language document' }
      }
      // TES-684: a locked type's documents are read-only (options.locked).
      const locked = (t.options as { locked?: unknown } | undefined)?.locked === true
      return { ...objectOf(t.fields, sys, ['_id', '_type'], t), ...(t.title ? { title: t.title } : {}), ...(t.description ? { description: t.description } : {}), ...(locked ? { readOnly: true, 'x-separe-locked': true } : {}), ...(embargoField(t) ? { 'x-separe-embargo': embargoField(t)!.name } : {}) } // TES-559
    }
    return { ...objectOf(t.fields, { _type: { const: t.name } }), ...(t.title ? { title: t.title } : {}), ...(t.description ? { description: t.description } : {}) }
  }

  const types = schema.types.filter((t) => t.type === 'document' || t.type === 'object')
  if (opts.type && !types.some((t) => t.name === opts.type)) {
    throw new SepareError(404, 'not_found', `Type "${opts.type}" not found`, { hint: `Types: ${types.map((t) => t.name).join(', ')}` })
  }
  const defs: JS = {}
  for (const t of types) defs[t.name] = typeSchema(t)
  for (const name of [...used]) if (SHARED[name]) defs[name] = SHARED[name]
  // Shared shapes reference each other (image → reference).
  if (used.has('separe.image') || used.has('separe.file') || used.has('separe.link') || used.has('separe.video') || used.has('separe.audio')) defs['separe.reference'] = SHARED['separe.reference']
  const docs = types.filter((t) => t.type === 'document').map((t) => ({ $ref: `#/$defs/${t.name}` }))
  // 0.121: one type carries only the definitions it reaches (it carried every type of the schema).
  if (opts.type) {
    const keep = new Set<string>(), todo = [opts.type]
    while (todo.length) {
      const name = todo.pop()!
      if (keep.has(name) || !defs[name]) continue
      keep.add(name)
      for (const m of JSON.stringify(defs[name]).matchAll(/"#\/\$defs\/([^"]+)"/g)) todo.push(m[1])
    }
    for (const name of Object.keys(defs)) if (!keep.has(name)) delete defs[name]
  }
  return {
    $schema: DRAFT,
    ...(opts.title ? { title: opts.title } : {}),
    description: opts.type ? `Type "${opts.type}" (generated by Separe from schema version ${'version' in def ? (def as { version: number }).version : 'n/a'})` : `Documents of every type (generated by Separe from schema version ${'version' in def ? (def as { version: number }).version : 'n/a'})`,
    ...(opts.type ? { $ref: `#/$defs/${opts.type}` } : { oneOf: docs }),
    $defs: defs,
  }
}
