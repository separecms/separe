// TES-432: what the search index holds for a document. The schema decides: every text field is indexed with a
// weight, Portable Text as plain text, and `options.search` on a field changes it:
//   options: { search: false }            not indexed (nor anything inside it)
//   options: { search: { weight: 8 } }    indexed with this weight (1–10); fields inside it inherit the weight
//   options: { search: true }             indexed with the default weight (turns on slugs, URLs, emails, code, select values)
// Defaults: the title field 10, other top-level strings 5, top-level text fields 2, everything else (rich text, nested
// fields, lists of strings) 1. Weights fall into four levels the engines rank by: 8–10, 4–7, 2–3 and 1.
//
// A document version gives one row per language: a document-level translation (`i18n: "document"`) one row in its
// `_lang`; a type with localized fields one row per language that has a value (the default language always), each
// with the language's values and the fields that are not localized. Pure functions only.
//
// Form submissions are not indexed (types with a `form` block): they are personal data, and Submissions has its
// own search (src/forms/submissions.ts).
import { createHash } from 'node:crypto'
import type { Doc } from '../query/index.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import { memberTypeName } from '../schema/builtins.ts'
import { isSystemType } from '../auth/permissions.ts'
import { isDocI18n, isPerSite, isSiteScoped, siteOfPerSiteId } from '../schema/i18n.ts'
import { privacyOf, isPrivateDoc, inheritsVisibility } from '../content/visibility.ts'
import { isTemplate } from '../content/templates.ts' // TES-482 (N1)
import { privateFieldNames } from '../schema/private-fields.ts' // TES-858
import { documentTitle, titleField } from '../schema/title.ts'
import { isObj } from '../lib/json.ts'
import { searchOption } from './option.ts'
import { words } from './text.ts'
export { searchOption, checkSearchOption, type SearchOption } from './option.ts'

/** Bumped when the extraction changes, so every index is rebuilt with the new rules. 3 (TES-457): transcripts. */
export const EXTRACTOR_VERSION = 3

/** The four weight levels the engines rank by (SQLite FTS5 columns a–d, Postgres weights A–D). */
export const LEVELS = [10, 5, 2, 1] as const
export type Level = 0 | 1 | 2 | 3
/** A weight (1–10) → its level: 8–10 → 0 (A), 4–7 → 1 (B), 2–3 → 2 (C), 1 → 3 (D). */
export const levelOf = (weight: number): Level => (weight >= 8 ? 0 : weight >= 4 ? 1 : weight >= 2 ? 2 : 3)

/** Text of one field (all of its values in one language), with its weight level. */
export interface IndexedField { path: string; level: Level; text: string }

/** One row of the index: a document version (published or draft) in one language. */
export interface IndexRow {
  /** The stored id: `drafts.<id>` for a draft. */
  id: string
  base: string
  draft: boolean
  type: string
  lang: string
  /** isPrivateDoc: private type, private document, or a page under a private page. */
  private: boolean
  /** Site ids of a site-scoped document; null: the document belongs to every site. */
  sites: string[] | null
  /** Ids of the taxonomy terms the document references. */
  terms: string[]
  title: string
  updatedAt: string
  rev: string
  fields: IndexedField[]
  /** The row's distinct vocabulary words (rowWords), set before the row is stored. */
  words?: string[]
}

/** Words of 3 to 40 characters are typo candidates (search_terms). */
const VOCABULARY_WORD = (w: string) => { const n = [...w].length; return n >= 3 && n <= 40 }

/** The distinct vocabulary words of a row's fields (what the row counts in search_terms). */
export function rowWords(fields: IndexedField[]): string[] {
  const out = new Set<string>()
  for (const f of fields) for (const w of words(f.text)) if (VOCABULARY_WORD(w)) out.add(w)
  return [...out]
}

/** Control characters are no text (and Postgres stores no NUL in text or JSON): spaces. */
const clean = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')

/** Text a row may hold, in characters (longer documents are indexed up to here). */
const MAX_ROW_CHARS = 200_000
const MAX_DEPTH = 8
/** Field types whose values are text people search. */
const TEXT = new Set(['string', 'text'])
/** Field types indexed only when `options.search` asks for it (their values are codes, addresses or code). */
const OPT_IN = new Set(['slug', 'url', 'email', 'code', 'table', 'link', 'json', 'country', 'color', 'date', 'datetime', 'time', 'number', 'range'])
/** Field types that hold no text of their own (references are followed by their own documents). */
const NO_TEXT = new Set(['reference', 'user', 'mention', 'inverse', 'rollup', 'formula', 'databaseView', 'syncedBlock', 'message', 'geopoint', 'boolean', 'embed'])

/** The index holds documents of this type: a document type of the schema, not a built-in asset type, not a form. */
export const isIndexedType = (t: TypeDef | undefined): t is TypeDef => !!t && t.type === 'document' && !isSystemType(t.name) && !t.form

/** Document types the index holds (isIndexedType). */
export function indexedTypes(schema: SchemaIndex): TypeDef[] {
  return schema.documentTypes().filter(isIndexedType)
}

export interface ExtractContext {
  schema: SchemaIndex
  /** The project's language ids. */
  languages: string[]
  defaultLanguage: string
}

type Emit = (lang: string | null, path: string, level: Level, text: string) => void

interface Walk { schema: SchemaIndex; langs: Set<string>; docLevel: boolean; emit: Emit; terms: Set<string> }

/** The default weight of a field that `options.search` does not set. */
function defaultWeight(type: string, top: boolean, isTitle: boolean): number {
  if (isTitle) return 10
  if (top && type === 'string') return 5
  if (top && type === 'text') return 2
  return 1
}

/** Every string inside a value (keys starting with "_" and asset references left out): opt-in fields of other shapes. */
function deepStrings(v: unknown, out: string[], depth = 0) {
  if (depth > MAX_DEPTH) return
  if (typeof v === 'string') { if (v.trim()) out.push(v) }
  else if (Array.isArray(v)) for (const x of v) deepStrings(x, out, depth + 1)
  else if (isObj(v)) for (const k in v) if (!k.startsWith('_') && k !== 'asset') deepStrings(v[k], out, depth + 1)
}

/** TES-457: a transcript's text, else its segments' text joined. */
function transcriptText(t: unknown): string {
  if (!isObj(t)) return ''
  if (typeof t.text === 'string' && t.text.trim()) return t.text
  return Array.isArray(t.segments) ? t.segments.map((s) => (isObj(s) && typeof s.text === 'string' ? s.text : '')).filter(Boolean).join(' ') : ''
}

/** Plain text of Portable Text blocks (the spans' text, a line per block). */
function blockText(b: Record<string, unknown>): string {
  const children = Array.isArray(b.children) ? b.children : []
  return children.map((c) => (isObj(c) && typeof c.text === 'string' ? c.text : '')).join('')
}

function walkValue(w: Walk, def: FieldDef | MemberDef, v: unknown, path: string, weight: number | null, lang: string | null, depth: number) {
  if (v === undefined || v === null || depth > MAX_DEPTH) return
  const opt = searchOption(def)
  if (opt && 'exclude' in opt) return
  const forced = !!opt
  const own = opt && 'weight' in opt && opt.weight !== null ? opt.weight : weight
  // A localized value (not inside another localized one, not in a document-level type): one value per language.
  if (def.localized && lang === null && !w.docLevel && isObj(v)) {
    for (const [l, x] of Object.entries(v)) if (w.langs.has(l)) walkValue(w, { ...def, localized: false }, x, path, weight, l, depth)
    return
  }
  const t = def.type
  const named = w.schema.get(t)
  const fieldWeight = own ?? 1
  if (TEXT.has(t)) {
    if (typeof v !== 'string' || !v.trim()) return
    // A string with a list of options stores a code ("draft"): indexed only when asked for.
    if (t === 'string' && def.options?.list && !forced) return
    w.emit(lang, path, levelOf(fieldWeight), v)
    return
  }
  if (t === 'block') {
    if (isObj(v)) { const s = blockText(v); if (s.trim()) w.emit(lang, path, levelOf(fieldWeight), s) }
    return
  }
  // TES-457: audio and uploaded video values: what is said in them (their transcript) is text people search, at the
  // field's weight (default 1); the value's own sub-fields are walked as usual.
  if ((t === 'audio' || t === 'video') && !named) {
    if (!isObj(v)) return
    const text = transcriptText(v.transcript)
    if (text) w.emit(lang, path, levelOf(fieldWeight), text)
    for (const f of def.fields ?? []) walkValue(w, f, v[f.name], path, own, lang, depth + 1)
    return
  }
  if (OPT_IN.has(t) && !named) {
    if (!forced) return
    const out: string[] = []
    if (t === 'slug' && isObj(v)) { if (typeof v.current === 'string') out.push(v.current) }
    else if (t === 'code' && isObj(v)) { if (typeof v.code === 'string') out.push(v.code) }
    else deepStrings(v, out)
    for (const s of out) w.emit(lang, path, levelOf(fieldWeight), s)
    return
  }
  if (NO_TEXT.has(t) && !named) return
  if (t === 'array') {
    if (!Array.isArray(v)) return
    const members = def.of ?? []
    for (const item of v) {
      if (isObj(item)) {
        const m = members.find((x) => memberTypeName(x) === item._type) ?? (members.length === 1 ? members[0] : undefined)
        if (m) walkValue(w, m, item, path, own, lang, depth + 1)
      } else if (typeof item === 'string') {
        const m = members.find((x) => x.type === 'string' || x.type === 'text')
        if (m) walkValue(w, m, item, path, own, lang, depth + 1)
      }
    }
    return
  }
  // Objects: inline objects, named object types, and assets with fields of their own (an image's caption).
  const fields = named?.type === 'object' ? named.fields : def.fields
  if (!fields?.length || !isObj(v)) {
    // Another value shape (a plugin's field type): only when asked for.
    if (forced) { const out: string[] = []; deepStrings(v, out); for (const s of out) w.emit(lang, path, levelOf(fieldWeight), s) }
    return
  }
  for (const f of fields) walkValue(w, f, v[f.name], path, own, lang, depth + 1)
}

/** Term ids referenced by the document's taxonomy fields (top level: `categories`, `topics`). */
function collectTerms(t: TypeDef, doc: Doc, out: Set<string>) {
  for (const f of t.fields) {
    if (!f.taxonomy) continue
    const v = doc[f.name]
    for (const r of Array.isArray(v) ? v : [v]) if (isObj(r) && typeof r._ref === 'string' && r._ref) out.add(r._ref.replace(/^drafts\./, ''))
  }
}

/** What a row knows of its document besides the text (a large write updates these at once, the text later). */
export interface RowFacts { id: string; base: string; draft: boolean; type: string; private: boolean; sites: string[] | null; terms: string[] }

/** The facts of one stored document version; null when its type is not indexed. */
export function factsOf(cx: ExtractContext, doc: Doc): RowFacts | null {
  if (isSystemType(doc._type) || isTemplate(doc)) return null // TES-482 (N1): templates are never indexed
  const t = cx.schema.get(doc._type)
  if (!isIndexedType(t)) return null
  const terms = new Set<string>()
  collectTerms(t, doc, terms)
  const base = doc._id.startsWith('drafts.') ? doc._id.slice(7) : doc._id
  const sites = !isSiteScoped(t) ? null
    : isPerSite(t) ? [siteOfPerSiteId(t.name, doc._id)].filter((s): s is string => !!s)
    : Array.isArray(doc._sites) ? [...new Set((doc._sites as unknown[]).filter((s): s is string => typeof s === 'string'))] : []
  return { id: doc._id, base, draft: doc._id !== base, type: doc._type, private: isPrivateDoc(doc, privacyOf(cx.schema)), sites, terms: [...terms] }
}

/** The rows of one stored document version; null when its type is not indexed (assets, forms, types the schema lacks). */
export function extractRows(cx: ExtractContext, doc: Doc): IndexRow[] | null {
  const facts = factsOf(cx, doc)
  if (!facts) return null
  const t = cx.schema.get(doc._type)!
  const docLevel = isDocI18n(t)
  const langs = new Set(cx.languages)
  const shared: IndexedField[] = []
  const perLang = new Map<string, IndexedField[]>()
  const emit: Emit = (lang, path, level, text) => {
    const list = lang === null ? shared : (perLang.get(lang) ?? perLang.set(lang, []).get(lang)!)
    list.push({ path, level, text: clean(text) })
  }
  const w: Walk = { schema: cx.schema, langs, docLevel, emit, terms: new Set() }
  const title = titleField(t)
  // TES-858: private fields are not indexed: the index serves every reader, so public search never matches them.
  const hidden = new Set(privateFieldNames(t))
  for (const f of t.fields) if (!hidden.has(f.name)) walkValue(w, f, doc[f.name], f.name, searchOptionWeight(f, defaultWeight(f.type, true, f.name === title)), null, 0)
  const rowLangs = docLevel
    ? [typeof doc._lang === 'string' && langs.has(doc._lang) ? doc._lang : cx.defaultLanguage]
    : [...new Set([cx.defaultLanguage, ...[...perLang.keys()].filter((l) => perLang.get(l)!.length)])]
  return rowLangs.map((lang) => ({
    ...facts, lang, title: title && hidden.has(title) ? '' : clean(documentTitle(t, doc, lang).slice(0, 500)), updatedAt: String(doc._updatedAt ?? ''), rev: String(doc._rev ?? ''),
    fields: merge([...shared, ...(perLang.get(lang) ?? [])]),
  }))
}

/** A top-level field's weight: its own `options.search` weight, else its default. */
function searchOptionWeight(f: FieldDef, def: number): number {
  const o = searchOption(f)
  return o && 'weight' in o && o.weight !== null ? o.weight : def
}

/** One entry per top-level field and level, the texts joined by lines, capped at MAX_ROW_CHARS for the row. */
function merge(fields: IndexedField[]): IndexedField[] {
  const by = new Map<string, IndexedField>()
  let left = MAX_ROW_CHARS
  for (const f of fields) {
    if (left <= 0) break
    const text = f.text.length > left ? f.text.slice(0, left) : f.text
    left -= text.length + 1
    const key = `${f.path}\u0000${f.level}`
    const cur = by.get(key)
    if (cur) cur.text += `\n${text}`
    else by.set(key, { path: f.path, level: f.level, text })
  }
  return [...by.values()]
}

// ------------------------------------------------------------------------------------------------ signature

/**
 * What extraction reads of a field, or null when the field gives no text (a boolean, a number without
 * `options.search`, a reference): a change to such a field does not touch the index.
 */
function fieldPlan(schema: SchemaIndex, f: FieldDef | MemberDef, depth: number, memo: Map<string, unknown>): unknown {
  if (depth > MAX_DEPTH) return null
  const opt = searchOption(f)
  if (opt && 'exclude' in opt) return null
  const forced = !!opt
  const t = f.type
  const named = schema.get(t)
  const head = [('name' in f ? f.name : '') ?? '', t, !!f.localized, opt && 'weight' in opt ? opt.weight : null, forced]
  if (TEXT.has(t)) return t === 'string' && f.options?.list && !forced ? null : head
  if (t === 'block') return head
  if (OPT_IN.has(t) && !named) return forced ? head : null
  if (NO_TEXT.has(t) && !named) return null
  if (t === 'array') {
    // The number of member types counts (one member type is matched by items of any _type).
    const members = (f.of ?? []).map((m) => fieldPlan(schema, m, depth + 1, memo)).filter((m) => m !== null)
    return members.length ? [...head, (f.of ?? []).length === 1, members] : null
  }
  const fields = named?.type === 'object' ? named.fields : f.fields
  if (!fields?.length) return forced ? head : null
  // A named object type is planned once per depth (a type that holds itself stays bounded).
  const key = named?.type === 'object' ? `${named.name}\u0000${depth}\u0000${JSON.stringify(head)}` : null
  if (key && memo.has(key)) return memo.get(key)
  const sub = fields.map((x) => fieldPlan(schema, x, depth + 1, memo)).filter((x) => x !== null)
  const plan = sub.length ? [...head, sub] : null
  if (key) memo.set(key, plan)
  return plan
}

/**
 * What the index of a project depends on besides the documents: for each indexed type, the fields that give text
 * (their weights, `options.search`, localization), the title, the taxonomy fields, document-level translation and
 * sites, and the visibility rules (private types, per-document visibility, page trees that inherit it); the languages
 * and the extractor version. A change rebuilds the project's indexes. A change to anything else (a new boolean field,
 * a validation rule, a description) does not.
 */
export function indexSignature(cx: ExtractContext, engine: string): string {
  const memo = new Map<string, unknown>()
  const types = indexedTypes(cx.schema).map((t) => [t.name, isDocI18n(t), isSiteScoped(t), isPerSite(t), t.visibility ?? null, !!t.perDocumentVisibility, inheritsVisibility(t),
    titleField(t) ?? null, t.fields.filter((f) => f.taxonomy).map((f) => f.name), t.fields.map((f) => fieldPlan(cx.schema, f, 0, memo)).filter((x) => x !== null), privateFieldNames(t)]) // TES-858
  const data = JSON.stringify([EXTRACTOR_VERSION, engine, cx.languages, cx.defaultLanguage, types])
  return createHash('sha256').update(data).digest('hex').slice(0, 32)
}
