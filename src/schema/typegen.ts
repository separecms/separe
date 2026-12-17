// TypeScript type generation from a schema (like Sanity TypeGen, schema part only).
import { isPrivateField } from './private-fields.ts' // TES-858
import type { FieldDef, MemberDef, Rule, SchemaDefinition } from './types.ts'
import { expandSchema, getFieldType, type TypegenCtx } from './fields/index.ts'
import { isCondition } from './fields/shared/conditions.ts' // WS-L: every field type's tsType comes from the registry
import { formInputFields } from '../../sdk/forms.js' // WS-G (0.15)
import { COUNTRY_CODES } from '../../sdk/countries.js' // TES-445
import { embargoField } from '../content/embargo.ts' // TES-559

const pascal = (s: string) => s.replace(/(^|[^a-zA-Z0-9])([a-zA-Z0-9])/g, (_, __, c: string) => c.toUpperCase())

/**
 * TES-618: the names the generated file declares itself (the preamble and the summary types). Names starting with
 * "Separe" need no entry: schema type names starting with "separe" are reserved.
 */
export const BUILTIN_TS_NAMES: ReadonlySet<string> = new Set(['Locale', 'Localized', 'Reference', 'Slug', 'ImageCrop', 'ImageHotspot', 'PortableTextSpan',
  'PortableTextBlock', 'DocumentBase', 'SiteId', 'AllDocuments', 'DocumentType', 'FormSubmissions', 'CountryCode'])

/**
 * TES-618: the interface name of each schema type: its name in PascalCase (`post` → `Post`). A type named like a
 * built-in (`slug`, `reference`, `locale` …) is written as `Schema<Name>` (`SchemaSlug`), so the file never declares a
 * name twice. src/query/typegen.ts names the types the same way.
 */
export function schemaTypeNames(types: readonly { name: string }[]): Map<string, string> {
  const taken = new Set<string>(BUILTIN_TS_NAMES)
  for (const t of types) taken.add(pascal(t.name))
  const out = new Map<string, string>()
  for (const t of types) {
    let n = pascal(t.name)
    if (BUILTIN_TS_NAMES.has(n)) {
      const base = `Schema${n}`
      n = base
      for (let i = 2; taken.has(n); i++) n = `${base}${i}`
      taken.add(n)
    }
    out.set(t.name, n)
  }
  return out
}
const isRequired = (f: FieldDef | MemberDef) => {
  const v = f.validation
  return (v == null ? [] : Array.isArray(v) ? v : [v]).some((r) => !('expr' in r) && (r as Rule).required === true && ((r as Rule).level ?? 'error') === 'error')
}

/**
 * TES-483: does the schema have something a profile is read through: the profile type, or a `user` field at any depth?
 * Then the generated types have `SepareProfile`, and `->` on a user field is typed as one (src/query/typegen.ts).
 */
export function hasProfiles(schema: SchemaDefinition): boolean {
  const user = (fields: unknown): boolean => Array.isArray(fields) && fields.some((f) => f && typeof f === 'object' &&
    ((f as FieldDef).type === 'user' || user((f as FieldDef).fields) || user((f as { of?: unknown }).of)))
  return schema.types.some((t) => (t.type === 'object' && t.profile === true) || user(t.fields) || user((t as { of?: unknown }).of))
}

export function generateTypes(schema: SchemaDefinition, locales: string[], opts: { sites?: string[]; module?: string } = {}): string {
  schema = expandSchema(schema, { multiLocale: locales.length > 1 }) // WS-H: taxonomies → document types, terms → references
  const names = schemaTypeNames(schema.types) // TES-618
  const nameOf = (type: string) => names.get(type) ?? pascal(type)
  const objectNames = new Set(schema.types.filter((t) => t.type === 'object').map((t) => t.name))
  const objectTypes = new Map(schema.types.filter((t) => t.type === 'object').map((t) => [t.name, t]))
  // 0.44 (TES-421): a document-level i18n type is in one language, so `localized` has no effect inside it. While its
  // interface is written, an object type with localized fields inside (the SEO plugin's `seo`) is written inline,
  // with one value per field.
  let oneLanguage = false
  const inlining = new Set<string>()
  const localizedInside = (fields: (FieldDef | MemberDef)[] | undefined, seen = new Set<string>()): boolean => (fields ?? []).some((f) => {
    if (f.localized) return true
    if (f.fields && localizedInside(f.fields, seen)) return true
    if (f.of && localizedInside(f.of, seen)) return true
    const named = objectTypes.get(f.type)
    if (!named || seen.has(named.name)) return false
    seen.add(named.name)
    return localizedInside(named.fields, seen)
  })
  const tsType = (f: FieldDef | MemberDef): string => {
    if (objectNames.has(f.type)) { // a schema object type wins over a field type of the same name
      const named = objectTypes.get(f.type)!
      if (oneLanguage && !inlining.has(named.name) && localizedInside(named.fields)) {
        inlining.add(named.name)
        try { return objectLiteral(named.fields).replace(/^\{\n/, `{\n    _type?: ${JSON.stringify(named.name)}\n`) } finally { inlining.delete(named.name) }
      }
      return nameOf(f.type)
    }
    const def = getFieldType(f.type)
    return def ? def.tsType(f, ctx) : 'unknown'
  }
  const ctx: TypegenCtx = { ts: (f) => tsType(f), objectLiteral: (fields) => objectLiteral(fields), objectNames, types: schema.types }
  const prop = (f: FieldDef, priv = false) => {
    const t = f.localized && !oneLanguage ? `Localized<${tsType(f)}>` : tsType(f)
    // TES-858: a private field is optional: readers without content:private-fields (websites) never get it.
    const text = [f.description?.replace(/\*\//g, ''), priv ? 'Private: only readers with content:private-fields get it (absent for websites and anonymous readers)' : ''].filter((x): x is string => !!x).reduce((a, b) => (a ? `${a}${/[.!?]$/.test(a) ? ' ' : '. '}${b}` : b), '')
    const doc = text ? `  /** ${text} */\n` : ''
    // WS-L: fields hidden by a condition are optional even when required (they are not validated while hidden).
    return `${doc}  ${f.name}${isRequired(f) && !isCondition(f.hidden) && !priv ? '' : '?'}: ${t}`
  }
  // WS-L: value-less fields (message) have no property.
  const valued = (fields: FieldDef[]) => fields.filter((f) => objectNames.has(f.type) || !getFieldType(f.type)?.noValue)
  const objectLiteral = (fields: FieldDef[]) => `{\n${valued(fields).map((f) => '  ' + prop(f).replace(/\n/g, '\n  ')).join('\n')}\n  }`

  const out: string[] = [
    '// Generated by `separe typegen`. Do not edit by hand.',
    `export type Locale = ${locales.map((l) => JSON.stringify(l)).join(' | ') || 'string'}`,
    'export type Localized<T> = Partial<Record<Locale, T>>',
    'export interface Reference<T extends string = string> { _type: "reference"; _ref: string; _weak?: boolean; /** target type */ __to?: T }',
    'export interface Slug { _type: "slug"; current: string }',
    'export interface ImageCrop { top: number; bottom: number; left: number; right: number }',
    'export interface ImageHotspot { x: number; y: number; width: number; height: number }',
    'export interface SepareImage { _type?: "image"; asset: Reference<"separe.imageAsset">; crop?: ImageCrop; hotspot?: ImageHotspot; alt?: string }',
    'export interface SepareFile { _type?: "file"; asset: Reference<"separe.fileAsset"> }',
    // TES-573: points on an image (options.points): x and y are fractions of the original image
    'export interface SepareImagePoint<T extends string = string> { _type?: "imagePoint"; _key: string; /** 0–1 of the original image width */ x: number; /** 0–1 of the original image height */ y: number; ref?: Reference<T>; href?: string; label?: string | Localized<string> }',
    'export interface PortableTextSpan { _type: "span"; _key: string; text: string; marks?: string[] }',
    // TES-482: mentions (inline, in a block\'s children) and internal links (a markDef); weak references without a stored title
    'export interface SepareMention<T extends string = string> { _type: "mention"; _key: string; _ref: string; _weak?: boolean; /** _key of a block in the target */ block?: string; /** target type */ __to?: T }',
    // TES-482 (N3): a mention of a person: the user id only (null for anonymous readers)
    'export interface SeparePersonMention { _type: "mention"; _key: string; /** user id; null for anonymous readers */ user: string | null }',
    'export interface SepareInternalLink { _type: "link"; _key: string; kind: "internal"; reference: Reference; /** _key of a block in the target */ block?: string }',
    'export interface PortableTextBlock { _type: "block"; _key: string; style?: string; listItem?: "bullet" | "number" | "todo"; level?: number; /** a to-do item is done */ checked?: boolean; /** a toggle heading (a heading that folds what follows it) */ toggle?: boolean; markDefs?: Array<SepareInternalLink | { _key: string; _type: string; [k: string]: unknown }>; children: Array<PortableTextSpan | SepareMention | SeparePersonMention> }',
    'export interface DocumentBase { _id: string; _rev: string; _createdAt: string; _updatedAt: string; /** AI provenance: set when an AI agent wrote or changed the document (server-managed; separe/ai-disclosure) */ _ai?: SepareAiStamp }',
    // TES-560: the AI stamp
    'export interface SepareAiStamp { generated: "generated" | "assisted"; writtenAt: string; reviewedAt?: string; review?: "edit" | "publish" | "mark" | "approval" }',
    // WS-L field types
    'export interface SepareLink { _type?: "link"; kind: "internal" | "external" | "email" | "phone" | "file" | "anchor"; reference?: Reference; href?: string; text?: string; newTab?: boolean; anchor?: string }',
    'export interface SepareUserRef { _type: "userRef"; id: string }',
    // TES-569: a byline (people with roles, in display order; the first author is the lead author)
    'export interface SepareBylineCredit<T extends string = string, R extends string = string> { _type?: "bylineCredit"; _key: string; person: Reference<T>; role: R }',
    'export type SepareByline<T extends string = string, R extends string = string> = Array<SepareBylineCredit<T, R>>',
    'export interface SepareEmbed { _type?: "embed"; url: string; provider?: string; title?: string; thumbnailUrl?: string; thumbnailWidth?: number; thumbnailHeight?: number; html?: string; width?: number; height?: number; fetchedAt?: string; authorName?: string; authorHandle?: string; authorUrl?: string; text?: string; publishedAt?: string; postId?: string }',
    // TES-386: video
    'export interface SepareVideoTrack { _type?: "videoTrack"; _key: string; kind: "subtitles" | "captions" | "descriptions" | "chapters"; lang: string; label?: string; asset: Reference<"separe.fileAsset">; default?: boolean }',
    'export interface SepareVideo { _type?: "video"; asset?: Reference<"separe.fileAsset">; url?: string; provider?: "youtube" | "vimeo" | "mux" | "hls" | "url"; embed?: SepareEmbed; poster?: SepareImage; posterTime?: number; duration?: number; width?: number; height?: number; codec?: string; mimeType?: string; tracks?: SepareVideoTrack[]; alt?: string; description?: string; transcript?: SepareAudioTranscript; autoplay?: boolean; loop?: boolean; muted?: boolean; controls?: boolean; playsInline?: boolean }',
    // audio-field: audio (TES-457: the transcript, also on uploaded videos)
    'export interface SepareAudioChapter { _type?: "audioChapter"; _key: string; start: number; title: string }',
    'export interface SepareAudioTranscript { _type?: "audioTranscript"; text?: string; lang?: string; segments?: Array<{ _key?: string; start: number; end: number; text: string }> }',
    'export interface SepareAudio { _type?: "audio"; asset?: Reference<"separe.fileAsset">; title?: string; description?: string; cover?: SepareImage; duration?: number; mimeType?: string; codec?: string; chapters?: SepareAudioChapter[]; transcript?: SepareAudioTranscript }',
    // TES-351: article blocks
    'export interface SepareGallery<TImage = {}> { _type?: "gallery"; images?: Array<SepareImage & { _key: string; caption?: string } & TImage>; display?: "grid" | "carousel" }',
    'export interface SepareCode<TLanguage extends string = string> { _type?: "code"; code?: string; language?: TLanguage; filename?: string; highlightedLines?: number[] }',
    'export interface SepareTableRow { _type: "tableRow"; _key: string; cells: string[] }',
    'export interface SepareTable { _type?: "table"; rows?: SepareTableRow[]; caption?: string; headerRow?: boolean }',
    // TES-722: Notion's basic blocks
    'export interface SepareDivider { _type?: "divider"; style?: "line" | "dots" | "space" }',
    'export interface SepareCallout { _type?: "callout"; tone?: "info" | "note" | "success" | "warning"; /** plain text, line breaks kept */ text?: string }',
    'export interface SepareToggle<TBody = PortableTextBlock[]> { _type?: "toggle"; title?: string; body?: TBody }',
    'export interface SepareTableOfContents { _type?: "tableOfContents" }',
    // TES-723: columns, equations, buttons and breadcrumbs
    'export interface SepareColumn<TBody = PortableTextBlock[]> { _type?: "column"; _key: string; body?: TBody }',
    'export interface SepareColumns<TBody = PortableTextBlock[]> { _type?: "columns"; /** 2 to 4 */ columns?: SepareColumn<TBody>[] }',
    'export interface SepareEquation { _type?: "equation"; /** LaTeX source, without $$ */ latex?: string }',
    'export interface SepareButton { _type?: "button"; label?: string; link?: SepareLink; /** primary when unset */ style?: "primary" | "secondary" | "outline" }',
    'export interface SepareBreadcrumb { _type?: "breadcrumb" }',
    // TES-522 (0.77): a linked view of another database in rich text (a Studio and agent block; websites skip it)
    // TES-482 (N4): a synced block: a weak reference to the original whose body it shows (resolve it with @->)
    'export interface SepareSyncedBlock<T extends string = string> { _type: "syncedBlock"; _key: string; _ref: string; _weak?: boolean; /** original type */ __to?: T }',
    'export interface SepareDatabaseView { _type?: "databaseView"; view: string; filter?: unknown[]; sort?: { field: string; dir?: "asc" | "desc" }[]; filterMode?: "and" | "replace" }',
    // WS-C: sites and document-level translations
    `export type SiteId = ${opts.sites?.length ? opts.sites.map((s) => JSON.stringify(s)).join(' | ') : 'string'}`,
    '',
  ]
  const preamble = out.length
  for (const t of schema.types) {
    // TES-684: a locked type says so (options.locked: its documents are read-only).
    const lockNote = t.type === 'document' && (t.options as { locked?: unknown } | undefined)?.locked === true ? 'Locked (options.locked): documents of this type are read-only' : ''
    // TES-559: a type with an embargo names its field (options.embargo: not published before that time).
    const embargo = embargoField(t)
    const embargoNote = embargo ? `Embargo (options.embargo): not published before the time in ${embargo.name}` : ''
    // A part that ends a sentence already is followed by a space only (no "..").
    const docText = [t.description?.replace(/\*\//g, ''), lockNote, embargoNote].filter((x): x is string => !!x).reduce((a, b) => (a ? `${a}${/[.!?]$/.test(a) ? ' ' : '. '}${b}` : b), '')
    const doc = docText ? `/** ${docText} */\n` : ''
    if (t.type === 'document') {
      const sys = [ // WS-C system fields
        ...(t.siteScoped || t.singleton === 'perSite' ? ['  /** Sites this document appears on */\n  _sites: SiteId[]'] : []),
        ...(t.i18n === 'document' ? ['  /** Document language */\n  _lang: Locale', '  /** Base id of the source-language document (absent on the source itself) */\n  _translationOf?: string'] : []),
        ...(t.i18n === 'document' && t.translationSync ? ['  /** Fields this translation keeps its own value for (translation sync opt-outs) */\n  _syncUnlinked?: string[]'] : []), // TES-247
        ...(t.perDocumentVisibility === true ? [`  /** Who may read this document (absent: the type default, "${t.visibility === 'private' ? 'private' : 'public'}") */\n  _visibility?: 'public' | 'private'`] : []), // TES-455
        ...(t.perDocumentVisibility === true && t.tree ? ['  /** What the page inherits from the nearest parent page with its own `_visibility` (kept by the server; read-only) */\n  _inheritedVisibility?: \'public\' | \'private\''] : []), // TES-477
      ].map((x) => x + '\n').join('')
      oneLanguage = t.i18n === 'document'
      // TES-482 (N2): rollups and formulas: read-only and optional (computed, never stored; a query projects their `groq`).
      const computed = t.fields.filter((f) => f.type === 'rollup' || f.type === 'formula').map((f) => `  /** Computed (${f.type}${f.returns ? ` → ${f.returns}` : ''}): not stored; project it with its GROQ expression${f.groq ? `: ${String(f.groq).replace(/\*\//g, '')}` : ''} */\n  readonly ${f.name}?: ${tsType(f)} | null`)
      out.push(`${doc}export interface ${nameOf(t.name)} extends DocumentBase {\n  _type: ${JSON.stringify(t.name)}\n${sys}${[...valued(t.fields).map((f) => prop(f, isPrivateField(t, f))), ...computed].join('\n')}\n}\n`)
      oneLanguage = false
      // TES-482: computed relations (the other side of a reference field with `inverse`): not stored, so not part of the
      // document type. Query each with its GROQ expression, e.g. "posts": *[_type == "post" && author._ref == ^._id].
      const inverse = t.fields.filter((f) => f.type === 'inverse' && f.from)
      if (inverse.length) {
        out.push(`/** Computed relations of ${nameOf(t.name)} (not stored; project them in your query). */\nexport interface ${nameOf(t.name)}Inverse {\n${inverse.map((f) => `  /** ${String(f.groq ?? '').replace(/\*\//g, '')} */\n  ${f.name}: ${nameOf(f.from!.type)}[]`).join('\n')}\n}\n`)
      }
    } else {
      out.push(`${doc}export interface ${nameOf(t.name)} {\n  _type?: ${JSON.stringify(t.name)}\n${valued(t.fields).map((f) => prop(f)).join('\n')}\n}\n`)
    }
  }
  const docs = schema.types.filter((t) => t.type === 'document').map((t) => nameOf(t.name))
  out.push(`export type AllDocuments = ${docs.join(' | ') || 'never'}`)
  out.push(`export type DocumentType = AllDocuments['_type']`)
  // TES-483: the public profile a website reads (client.profiles, `->` on a user field), written when the schema has a
  // profile type or a `user` field. `fields` are the profile type's public fields only (none without a profile type:
  // every account has the basic profile): nothing else is ever returned to a website.
  const profileType = schema.types.find((t) => t.type === 'object' && t.profile === true)
  if (hasProfiles(schema)) {
    const shown = profileType ? valued(profileType.fields).filter((f) => f.audience === 'public').map((f) => JSON.stringify(f.name)) : []
    out.push('', '/** A public profile (the profiles module): what `->` on a user field and `client.profiles` return. */',
      `export interface SepareProfile { _type: "separe.profile"; _id: string; name: string | null; avatar?: { url: string } | null; title?: string; bio?: string; pronouns?: string; links?: Array<{ label: string; url: string }>; slug: string | null; fields: ${profileType && shown.length ? `Partial<Pick<${nameOf(profileType.name)}, ${shown.join(' | ')}>>` : '{}'}; updatedAt: string | null }`)
  }
  // WS-G (0.15): what each form accepts from the website (client.forms.submit, validateForm), and the SepareForms map.
  const forms = schema.types.filter((t) => t.type === 'document' && t.visibility === 'private' && t.form?.enabled)
  if (forms.length) {
    out.push('', '// ---------------------------------------------------------------- form submissions (what each website form sends)', '')
    for (const t of forms) {
      const props = valued(formInputFields(t as never) as unknown as FieldDef[]).map((f) => {
        // TES-566: a reference field takes the document's id (or { _ref }); with `multiple`, a list of them.
        const refArray = f.type === 'array' && (f.of ?? []).length > 0 && (f.of ?? []).every((m) => m.type === 'reference')
        const ts = f.type === 'file' || f.type === 'image' ? 'Blob' : f.type === 'reference' ? 'string | { _ref: string }' : refArray ? 'Array<string | { _ref: string }>' : tsType(f)
        const req = isRequired(f) || !!f.options?.consent
        const doc = f.title ? `  /** ${String(f.title).replace(/\*\//g, '')} */\n` : ''
        return `${doc}  ${f.name}${req && !isCondition(f.hidden) ? '' : '?'}: ${ts}`
      })
      if (t.siteScoped) props.push('  /** The site the form was on (stored in _sites) */\n  _site?: SiteId')
      if (t.i18n === 'document') props.push('  /** The language of the page (stored in _lang) */\n  _lang?: Locale')
      out.push(`/** Values the "${t.name}" form accepts (POST /forms/<dataset>/${t.name}). */`, `export interface ${nameOf(t.name)}Submission {\n${props.join('\n')}\n}`, '')
    }
    out.push(`export interface FormSubmissions {\n${forms.map((t) => `  ${JSON.stringify(t.name)}: ${nameOf(t.name)}Submission`).join('\n')}\n}`, '')
    out.push(`declare module ${JSON.stringify(opts.module ?? 'separe')} {`, '  interface SepareForms extends FormSubmissions {}', '}')
  }
  // TES-445: country fields without an allow-list are typed CountryCode, the union of every ISO 3166-1 alpha-2 code
  // (about 2 KB, written only when a field uses it; the editor completes the codes).
  if (out.slice(preamble).some((s) => /\bCountryCode\b/.test(s))) {
    const codes = COUNTRY_CODES.map((c) => JSON.stringify(c))
    const rows: string[] = []
    for (let i = 0; i < codes.length; i += 20) rows.push(`  | ${codes.slice(i, i + 20).join(' | ')}`)
    out.splice(preamble - 1, 0, '/** ISO 3166-1 alpha-2 country codes (XK: Kosovo), the value of `country` fields. Names: countryName(code, locale) from separe/countries. */', 'export type CountryCode =', ...rows)
  }
  return out.join('\n') + '\n'
}
