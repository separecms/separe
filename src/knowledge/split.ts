// TES-763 (M1): a document version or a file's text, split into passages with provenance. Pure functions only; the
// store and the commit listener are ./passages.ts.
//
// What becomes passages: rich text (Portable Text: any array whose items include blocks) and text fields, at any
// depth (inside objects, arrays of objects and localized values), of the document types the search index holds
// (no forms, templates or system types). Strings (titles, slugs, codes) are not passages: they are the document's
// label. `options.search: false` on a field leaves it out, as in the search index.
//
// How a field is split: its plain text is the blocks' text joined by blank lines (a text field's own text). A heading
// block starts a new passage and moves the heading trail; paragraphs join the passage until it would pass
// PASSAGE_TARGET characters; a block longer than PASSAGE_MAX is cut at sentence ends (else at spaces). Offsets are
// characters in the field's plain text, so a citation can point at the exact span.
//
// Keys are stable while the text they start with stays: `<path>#<block _key>` for rich text (`~<n>` for the n-th
// piece of a long block), `<path>@<offset>` for a text field, `page:<n>#<i>` for a file's page.
import type { Doc } from '../query/index.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import { isObj } from '../lib/json.ts'
import { isDocI18n } from '../schema/i18n.ts'
import { isTemplate } from '../content/templates.ts'
import { isIndexedType } from '../search/extract.ts'
import { searchOption } from '../search/option.ts'

/** A passage grows to about this many characters before the next paragraph starts a new one. */
export const PASSAGE_TARGET = 1200
/** A single block longer than this is cut into pieces. */
export const PASSAGE_MAX = 2000
/** Passages of one document version (a longer document keeps its first ones). */
export const MAX_PASSAGES = 2000
const MAX_DEPTH = 8

export interface Passage {
  /** Order in the source, from 0. */
  seq: number
  /** Stable key within the source (see the top of this file). */
  key: string
  /** The language of a localized value or of a translated document; '' when the value has none. */
  lang: string
  /** The field path: `body`, `sections[_key=="a1"].text`, `body.en`; `text` for a file. */
  path: string
  /** The heading trail at the passage's start: "Publishing › Checklist". */
  heading: string
  /** The page of a file (from 1); null for documents. */
  page: number | null
  /** Character offsets in the field's plain text (in the page's text for a file). */
  start: number
  end: number
  text: string
  /**
   * TES-763 (M3): the keys of later blocks joined into this passage (rich text: a paragraph after a heading, short
   * paragraphs that grew it). Not stored: a citation of a joined block is mapped back to this passage (PassageService.keyFor).
   */
  joined?: string[]
}

type Draft = Omit<Passage, 'seq'>

/** A unit of a field's plain text: a block (with its key, and its heading level when it is one) or a paragraph. */
interface Unit { key: string | null; level: number; start: number; end: number }

const HEADING = /^h([1-6])$/

/** The text of a Portable Text item: the spans of a block; the strings of any other item (a code block, a callout). */
function itemText(item: unknown): string {
  if (!isObj(item)) return typeof item === 'string' ? item : ''
  if (item._type === 'block') return (Array.isArray(item.children) ? item.children : []).map((c) => (isObj(c) && typeof c.text === 'string' ? c.text : '')).join('')
  const out: string[] = []
  deepText(item, out, 0)
  return out.join('\n')
}

const SKIP_KEYS = new Set(['asset', 'href', 'url', 'style', 'listItem', 'marks', 'markDefs', 'language', 'filename', 'level', 'icon', 'color'])
function deepText(v: unknown, out: string[], depth: number) {
  if (depth > MAX_DEPTH) return
  if (typeof v === 'string') { if (v.trim()) out.push(v.trim()); return }
  if (Array.isArray(v)) { for (const x of v) { if (isObj(x) && x._type === 'block') { const t = itemText(x); if (t.trim()) out.push(t.trim()) } else deepText(x, out, depth + 1) } return }
  if (isObj(v)) for (const k in v) if (!k.startsWith('_') && !SKIP_KEYS.has(k)) deepText(v[k], out, depth + 1)
}

export const isPortableText = (v: unknown): v is unknown[] => Array.isArray(v) && v.some((b) => isObj(b) && b._type === 'block')

/** Cut a long range at sentence ends (else at spaces) into pieces of at most PASSAGE_MAX characters. */
function pieces(text: string, start: number, end: number): [number, number][] {
  const out: [number, number][] = []
  let at = start
  while (end - at > PASSAGE_MAX) {
    const window = text.slice(at, at + PASSAGE_MAX)
    let cut = -1
    for (const m of window.matchAll(/[.!?…]["')\]]?\s+/g)) if (m.index + m[0].length >= PASSAGE_TARGET / 2) cut = m.index + m[0].length
    if (cut < 0) { const sp = window.lastIndexOf(' '); cut = sp > PASSAGE_TARGET / 2 ? sp + 1 : PASSAGE_MAX }
    out.push([at, at + cut])
    at += cut
  }
  if (end > at) out.push([at, end])
  return out
}

/** Group a field's units into passages: headings start one, paragraphs join until the target size. */
function group(text: string, units: Unit[], path: string, lang: string, keyOf: (u: Unit, piece: number) => string, out: Draft[]) {
  const trail: { level: number; title: string }[] = []
  let cur: { start: number; end: number; key: string; heading: string; joined: string[] } | null = null
  const flush = () => {
    if (cur) {
      const t = text.slice(cur.start, cur.end).trim()
      if (t) out.push({ key: cur.key, lang, path, heading: cur.heading, page: null, start: cur.start, end: cur.end, text: t, ...(cur.joined.length ? { joined: cur.joined } : {}) })
    }
    cur = null
  }
  for (const u of units) {
    const body = text.slice(u.start, u.end)
    if (!body.trim()) continue
    if (u.level) {
      flush()
      while (trail.length && trail[trail.length - 1].level >= u.level) trail.pop()
      trail.push({ level: u.level, title: body.trim().slice(0, 120) })
      cur = { start: u.start, end: u.end, key: keyOf(u, 0), heading: trail.map((x) => x.title).join(' › '), joined: [] }
      continue
    }
    const heading = trail.map((x) => x.title).join(' › ')
    const parts = u.end - u.start > PASSAGE_MAX ? pieces(text, u.start, u.end) : [[u.start, u.end] as [number, number]]
    parts.forEach(([s, e], i) => {
      if (cur && (e - cur.start > PASSAGE_TARGET || parts.length > 1)) flush()
      if (!cur) cur = { start: s, end: e, key: keyOf(u, i), heading, joined: [] }
      else { cur.end = e; cur.joined.push(keyOf(u, i)) }
    })
  }
  flush()
}

/** Passages of a rich-text value. */
function richText(value: unknown[], path: string, lang: string, out: Draft[]) {
  let text = ''
  const units: Unit[] = []
  for (const item of value) {
    const t = itemText(item).replace(/\r\n?/g, '\n')
    if (!t.trim()) continue
    if (text) text += '\n\n'
    const style = isObj(item) && typeof item.style === 'string' ? HEADING.exec(item.style) : null
    units.push({ key: isObj(item) && typeof item._key === 'string' && item._key ? item._key : null, level: style ? Number(style[1]) : 0, start: text.length, end: text.length + t.length })
    text += t
  }
  group(text, units, path, lang, (u, i) => (u.key ? `${path}#${u.key}${i ? `~${i}` : ''}` : `${path}@${u.start}`), out)
}

/** Passages of a plain text: paragraphs at blank lines; Markdown-style headings ("# Title") start a passage. */
export function plainText(value: string, path: string, lang: string, out: Draft[]) {
  const text = value.replace(/\r\n?/g, '\n')
  const units: Unit[] = []
  for (const m of text.matchAll(/[^\n]+(?:\n(?!\s*\n)[^\n]*)*/g)) {
    const h = /^(#{1,6})\s+\S/.exec(m[0])
    units.push({ key: null, level: h ? h[1].length : 0, start: m.index, end: m.index + m[0].length })
  }
  group(text, units, path, lang, (u, i) => `${path}@${u.start}${i ? `~${i}` : ''}`, out)
}

interface Walk { schema: SchemaIndex; langs: Set<string>; docLevel: boolean; out: Draft[] }

function walk(w: Walk, def: FieldDef | MemberDef, v: unknown, path: string, lang: string, depth: number) {
  if (v === undefined || v === null || depth > MAX_DEPTH || w.out.length >= MAX_PASSAGES) return
  const opt = searchOption(def)
  if (opt && 'exclude' in opt) return
  if (def.localized && !lang && !w.docLevel && isObj(v)) {
    for (const [l, x] of Object.entries(v)) if (w.langs.has(l)) walk(w, { ...def, localized: false }, x, `${path}.${l}`, l, depth)
    return
  }
  if (isPortableText(v)) { richText(v, path, lang, w.out); return }
  const t = def.type
  if (t === 'text' && typeof v === 'string') { if (v.trim()) plainText(v, path, lang, w.out); return }
  const named = w.schema.get(t)
  if (Array.isArray(v)) {
    const members = def.of ?? []
    for (const item of v) {
      if (!isObj(item)) continue
      const m = members.find((x) => (x.name ?? x.type) === item._type) ?? (members.length === 1 ? members[0] : undefined)
      if (m && typeof item._key === 'string') walk(w, m, item, `${path}[_key=="${item._key}"]`, lang, depth + 1)
    }
    return
  }
  const fields = named?.type === 'object' ? named.fields : def.fields
  if (!fields?.length || !isObj(v)) return
  for (const f of fields) walk(w, f, v[f.name], `${path}.${f.name}`, lang, depth + 1)
}

/** The type's documents give passages: the search index holds them (no forms, templates or system types). */
export const hasPassages = (t: TypeDef | undefined): t is TypeDef => isIndexedType(t)

/** The passages of one stored document version; null when its type gives none. */
export function splitDocument(schema: SchemaIndex, languages: string[], doc: Doc): Passage[] | null {
  if (isTemplate(doc)) return null
  const t = schema.get(doc._type)
  if (!hasPassages(t)) return null
  const docLevel = isDocI18n(t)
  const w: Walk = { schema, langs: new Set(languages), docLevel, out: [] }
  const lang = docLevel && typeof doc._lang === 'string' ? doc._lang : ''
  for (const f of t.fields) walk(w, f, doc[f.name], f.name, lang, 0)
  return w.out.slice(0, MAX_PASSAGES).map((p, seq) => ({ ...p, seq }))
}

/** The passages of a file's text, page by page (a file without pages is one page). */
export function splitPages(pages: string[]): Passage[] {
  const out: Passage[] = []
  pages.forEach((page, i) => {
    const drafts: Draft[] = []
    plainText(page, 'text', '', drafts)
    drafts.forEach((d, j) => { if (out.length < MAX_PASSAGES) out.push({ ...d, key: `page:${i + 1}#${j}`, page: i + 1, seq: out.length }) })
  })
  return out
}
