// TES-351 (0.30): article blocks as built-in field types. Each works as a field (`{ name: 'photos', type: 'gallery' }`)
// and as an array or Portable Text member (`of: [{ type: 'block' }, { type: 'gallery' }, { type: 'code' }]`). The values
// keep Sanity's community shapes: `code` is @sanity/code-input's, `table` is @sanity/table's (plus a caption and a
// header-row flag), `gallery` is the usual gallery object of the Sanity docs (images plus a display choice).
// A schema object type with the same name wins over these (registry.ts `fieldTypeIn`), so older schemas that define
// their own `gallery`, `code` or `table` object keep working unchanged.
import { defineFieldType, rulesOf, setting, type AnyField, type FieldIssue } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkSettings } from '../check.ts'
import { focalPointIssues } from './media.ts'
import type { FieldDef, MemberDef } from '../../types.ts'

/** Unknown keys warn; system keys (`_type`, `_key`, page builder visibility …) are never reported. */
function unknownKeys(value: Record<string, unknown>, known: Set<string>): FieldIssue[] {
  return Object.keys(value).filter((k) => !k.startsWith('_') && !known.has(k)).map((k) => ({ code: 'unknown_field', level: 'warning' as const, at: k }))
}

// ------------------------------------------------------------------------------------------------ gallery

const GALLERY_DISPLAYS = ['grid', 'carousel'] as const
const GALLERY_KEYS = new Set(['images', 'display'])

/**
 * The image member every gallery item is validated and normalized against: a caption, the gallery's own extra fields,
 * and TES-685: `options.hotspot` (off unless the gallery turns it on; it shows "Focal point and crop" in the Studio).
 */
function galleryImageMember(f: AnyField): MemberDef {
  const own = Array.isArray(f.fields) ? f.fields : []
  const fields: FieldDef[] = [...(own.some((x) => x?.name === 'caption') ? [] : [{ name: 'caption', type: 'string', title: 'Caption' }]), ...own]
  const accept = setting<string>(f, 'accept'), maxSize = setting<number>(f, 'maxSize')
  const options = { ...(setting<boolean>(f, 'hotspot') === true ? { hotspot: true } : {}), ...(accept !== undefined ? { accept } : {}), ...(maxSize !== undefined ? { maxSize } : {}) }
  return { type: 'image', fields, ...(Object.keys(options).length ? { options } : {}) }
}
const imagesDef = (f: AnyField): FieldDef => ({ name: 'images', type: 'array', of: [galleryImageMember(f)] })

export const galleryType = defineFieldType({
  name: 'gallery', title: 'Gallery', category: 'content',
  description: 'Several images (each with alt text and a caption) shown together: { _type: "gallery", images: [{ _type: "image", _key, asset, alt?, caption?, hotspot?, crop? }…], display?: "grid" | "carousel" }. options.hotspot: true lets editors set a focal point and crop per image (the image field\'s shapes; without them an image uses the media library\'s default). Works as a field and as a Portable Text block.',
  checkDef(f, ctx) {
    const out = checkSettings(f, ctx.path, { accept: 'string', maxSize: 'number', hotspot: 'boolean' })
    if (f.fields !== undefined) {
      if (!Array.isArray(f.fields)) out.push({ path: `${ctx.path}.fields`, message: 'fields must be an array of extra fields for each image (alt and caption are built in)' })
      else ctx.checkFields(f.fields, `${ctx.path}.fields`)
    }
    return out
  },
  isEmpty: (v) => isObj(v) && (!Array.isArray(v.images) || v.images.length === 0),
  validate(value, f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"gallery","images":[{"_type":"image","asset":{"_ref":"image-…"}}]}', value)]
    const out: FieldIssue[] = []
    const images = value.images
    if (images !== undefined && !Array.isArray(images)) return [{ code: 'type_mismatch', level: 'error', at: 'images', stop: true, message: 'images must be an array of image values', hint: 'Send "images": [{ "_type": "image", "asset": { "_type": "reference", "_ref": "image-…" } }]; a list of asset ids is accepted' }]
    if (Array.isArray(images)) {
      ctx.value(imagesDef(f), images, 'images')
      // TES-685: each image's own focal point and crop (kept and checked whether or not options.hotspot is on).
      images.forEach((img, i) => { if (isObj(img)) out.push(...focalPointIssues(img, `images[${i}]`)) })
      for (const r of rulesOf(f)) {
        const level = r.level ?? 'error'
        if (typeof r.min === 'number' && images.length < r.min) out.push({ code: 'min', level, at: 'images', message: r.message ?? `Needs at least ${r.min} image${r.min === 1 ? '' : 's'}` })
        if (typeof r.max === 'number' && images.length > r.max) out.push({ code: 'max', level, at: 'images', message: r.message ?? `Holds at most ${r.max} image${r.max === 1 ? '' : 's'}` })
      }
    }
    if (value.display !== undefined && !(GALLERY_DISPLAYS as readonly unknown[]).includes(value.display)) {
      out.push({ code: 'not_in_list', level: 'error', at: 'display', received: value.display, hint: `Allowed: ${GALLERY_DISPLAYS.join(', ')} (or leave it out for a grid)` })
    }
    out.push(...unknownKeys(value, GALLERY_KEYS))
    return out
  },
  normalize(v, f, ctx) {
    // A list of images or asset ids, or one asset id, is a gallery of those images.
    if (typeof v === 'string') v = v.trim() ? [v.trim()] : undefined
    if (Array.isArray(v)) v = { images: v }
    if (!isObj(v)) return v
    v._type ??= 'gallery'
    if (typeof v.images === 'string') v.images = [v.images]
    if (Array.isArray(v.images)) v.images = ctx.value(imagesDef(f), v.images)
    if (typeof v.display === 'string') {
      const d = v.display.trim().toLowerCase()
      v.display = d === 'slider' || d === 'slideshow' ? 'carousel' : d
    }
    return v
  },
  // `min` / `max` rules count the images (checked in validate; the generic constraints skip objects).
  tsType: (f, ctx) => (Array.isArray(f.fields) && f.fields.length ? `SepareGallery<${ctx.objectLiteral(f.fields)}>` : 'SepareGallery'),
  agentHint: (f) => '{"_type":"gallery","images":[{"_type":"image","asset":{"_type":"reference","_ref":"image-…"},"alt":"…","caption":"…"}],"display":"grid"|"carousel"}; upload each file with upload_asset and use its "imageValue"; a list of asset ids is accepted' +
    (setting<boolean>(f, 'hotspot') === true
      ? '. Focal points are on: an image may carry "hotspot":{"x","y","width","height"} and "crop":{"top","bottom","left","right"} (fractions 0–1; leave both out to use the media library\'s default); set one image\'s with edit_document set {"<field>.images[_key==\\"<key>\\"].hotspot": {…}}'
      : ''),
  describe(f) {
    const extra = (Array.isArray(f.fields) ? f.fields : []).map((x) => x.name)
    return extra.length ? `gallery{${extra.join(',')}}` : 'gallery'
  },
  translatable: () => false,
  groq: 'images[]{..., "alt": separe::imageAlt(@, $lang)} gives every image with its alt text (and its hotspot and crop); "thumb": separe::imageUrl(@, {"w": 400, "h": 400, "fit": "crop"}) is a square cut around the focal point; display is "grid" (the default) or "carousel"; count(images) is the number of photos.',
  optionsSchema: { type: 'object', properties: {
    hotspot: { type: 'boolean', title: 'Focal point and crop', description: 'Editors set a focal point and crop for each image' },
    accept: { type: 'string', default: 'image/*', title: 'Accepted file types' },
    maxSize: { type: 'integer', minimum: 1, title: 'Maximum file size per image (bytes)' },
  } },
  fieldKeys: { fields: { type: 'array', description: 'Extra fields on each image (alt and caption are built in)' } },
})

// ------------------------------------------------------------------------------------------------ code

const CODE_KEYS = new Set(['code', 'language', 'filename', 'highlightedLines'])
/** Common aliases → the language names @sanity/code-input stores. */
const LANGUAGE_ALIASES: Record<string, string> = {
  js: 'javascript', jsx: 'jsx', ts: 'typescript', tsx: 'tsx', mjs: 'javascript', cjs: 'javascript',
  sh: 'sh', shell: 'sh', bash: 'sh', zsh: 'sh', console: 'sh', py: 'python', rb: 'ruby', md: 'markdown', yml: 'yaml',
  htm: 'html', xml: 'xml', svg: 'xml', 'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', golang: 'go', rs: 'rust', kt: 'kotlin', text: 'text', txt: 'text', plaintext: 'text',
}
export function normalizeLanguage(s: string): string {
  const l = s.trim().toLowerCase()
  return LANGUAGE_ALIASES[l] ?? l
}

/**
 * TES-384: the field's language list, `options.languages` (else Sanity's `options.languageAlternatives`): `[{ title, value }]`
 * or plain language names. Empty when the field lists none (any language is accepted).
 */
function languageValues(f: AnyField): string[] {
  const alts = setting<unknown[]>(f, 'languages') ?? setting<unknown[]>(f, 'languageAlternatives')
  if (!Array.isArray(alts)) return []
  return alts.map((a) => (typeof a === 'string' ? a : isObj(a) && typeof a.value === 'string' ? a.value : '')).filter(Boolean)
}
const isLanguageList = (alts: unknown) => Array.isArray(alts) && alts.every((a) => typeof a === 'string' || (isObj(a) && typeof a.value === 'string'))

/** "1, 3-5" → [1, 3, 4, 5] (deduplicated, sorted); numbers pass through. */
export function parseLineList(v: unknown): unknown {
  if (typeof v === 'number') return [v]
  if (typeof v !== 'string') return v
  const out = new Set<number>()
  for (const part of v.split(/[\s,]+/).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part)
    if (!m) return v
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a
    for (let i = Math.min(a, b); i <= Math.max(a, b) && out.size < 10_000; i++) out.add(i)
  }
  return [...out].sort((x, y) => x - y)
}

export const codeType = defineFieldType({
  name: 'code', title: 'Code', category: 'content',
  description: 'A code snippet in @sanity/code-input\'s shape: { _type: "code", code, language?, filename?, highlightedLines?: number[] }. Works as a field and as a Portable Text block (the same value, so content moves between them). Options: languages (the picker list), language (the default), withFilename.',
  checkDef(f, ctx) {
    const out = checkSettings(f, ctx.path, { language: 'string', withFilename: 'boolean' })
    for (const key of ['languages', 'languageAlternatives'] as const) {
      const alts = setting<unknown>(f, key)
      if (alts !== undefined && !isLanguageList(alts)) out.push({ path: `${ctx.path}.options.${key}`, message: `${key} must be an array of { title, value } (or language names)` })
    }
    const langs = languageValues(f), def = setting<unknown>(f, 'language')
    if (langs.length && typeof def === 'string' && def && !langs.includes(def) && !langs.includes(normalizeLanguage(def))) {
      out.push({ path: `${ctx.path}.options.language`, message: `The default language "${def}" is not in the field's languages (${langs.join(', ')})` })
    }
    return out
  },
  isEmpty: (v) => isObj(v) && (typeof v.code !== 'string' || !v.code.trim()),
  validate(value, f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"code","code":"…","language":"typescript"}', value)]
    const out: FieldIssue[] = []
    if (value.code !== undefined && typeof value.code !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: 'code', message: 'code must be a string' })
    for (const k of ['language', 'filename'] as const) if (value[k] !== undefined && typeof value[k] !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: k, message: `${k} must be a string` })
    const allowed = languageValues(f)
    if (allowed.length && typeof value.language === 'string' && value.language && !allowed.includes(value.language)) {
      out.push({ code: 'not_in_list', level: 'error', at: 'language', received: value.language, hint: `Languages: ${allowed.join(', ')}` })
    }
    const hl = value.highlightedLines
    if (hl !== undefined && (!Array.isArray(hl) || !hl.every((n) => typeof n === 'number' && Number.isInteger(n) && n > 0))) {
      out.push({ code: 'type_mismatch', level: 'error', at: 'highlightedLines', message: 'highlightedLines must be an array of line numbers (1, 2, …)', hint: 'e.g. [2, 3, 4]; the string "2-4" is accepted on write' })
    } else if (Array.isArray(hl) && typeof value.code === 'string') {
      // TES-384: a highlighted line past the end of the code is kept but reported (the code got shorter, or a typo).
      const lines = value.code.replace(/\n$/, '').split('\n').length
      const past = hl.filter((n) => (n as number) > lines)
      if (past.length) out.push({ code: 'code_line_out_of_range', level: 'warning', at: 'highlightedLines', received: past, message: `The code has ${lines} line${lines === 1 ? '' : 's'}; highlighted line${past.length === 1 ? '' : 's'} ${past.join(', ')} ${past.length === 1 ? 'is' : 'are'} past the end`, hint: `Highlight lines 1 to ${lines}, or remove the extra numbers` })
    }
    out.push(...unknownKeys(value, CODE_KEYS))
    return out
  },
  normalize(v, f) {
    if (typeof v === 'string') {
      // A Markdown code fence carries its language: ```ts\n…\n```.
      const fence = /^\s*```([\w#+.-]*)[^\n]*\n([\s\S]*?)\n?```\s*$/.exec(v)
      v = fence ? { code: fence[2], ...(fence[1] ? { language: fence[1] } : {}) } : { code: v }
    }
    if (!isObj(v)) return v
    v._type ??= 'code'
    if (typeof v.language === 'string') {
      const l = normalizeLanguage(v.language)
      if (l) v.language = l
      else delete v.language
    } else if (v.language === undefined && typeof setting<string>(f, 'language') === 'string' && typeof v.code === 'string') v.language = setting<string>(f, 'language')
    if (v.highlightedLines !== undefined) v.highlightedLines = parseLineList(v.highlightedLines)
    if (Array.isArray(v.highlightedLines) && v.highlightedLines.length === 0) delete v.highlightedLines
    return v
  },
  // TES-384: a field with a language list types `language` as those names.
  tsType: (f) => {
    const langs = [...new Set(languageValues(f))]
    return langs.length ? `SepareCode<${langs.map((l) => JSON.stringify(l)).join(' | ')}>` : 'SepareCode'
  },
  agentHint: (f) => {
    const langs = languageValues(f), def = setting<string>(f, 'language')
    return `{"_type":"code","code":"…","language":"${def ?? langs[0] ?? 'typescript'}","filename"?:"…","highlightedLines"?:[2,3]}; a plain string is accepted (a Markdown code fence sets the language); highlightedLines are 1-based line numbers ("2, 4-6" is accepted)${langs.length ? `. Languages: ${langs.join(', ')}` : ''}${def ? `. Without a language the default "${def}" is used` : ''}`
  },
  describe: (f) => { const langs = languageValues(f); return langs.length ? `code(${langs.join('|')})` : 'code' },
  translatable: () => false,
  groq: 'code{code, language, filename, highlightedLines}; render code as text in <pre><code> (escape it) and highlight it on the website if you want.',
  optionsSchema: { type: 'object', properties: {
    languages: { type: 'array', title: 'Languages to choose from', description: 'Language names (typescript, sh, …) or { title, value }; empty = common languages', items: { type: 'string' } },
    language: { type: 'string', title: 'Default language', description: 'e.g. typescript, html, css, sh' },
    withFilename: { type: 'boolean', title: 'Show a filename field' },
    languageAlternatives: { type: 'array', title: 'Languages (Sanity name)', description: '@sanity/code-input\'s name for languages: [{ title, value }]', items: { type: 'object', properties: { title: { type: 'string' }, value: { type: 'string' } } } },
  } },
})

// ------------------------------------------------------------------------------------------------ table

const TABLE_KEYS = new Set(['rows', 'caption', 'headerRow'])
const ROWS_DEF: FieldDef = { name: 'rows', type: 'array', of: [{ type: 'object', name: 'tableRow', fields: [{ name: 'cells', type: 'array', of: [{ type: 'string' }] }] }] }
const cellText = (c: unknown) => (c === null || c === undefined ? '' : typeof c === 'string' ? c : typeof c === 'number' || typeof c === 'boolean' ? String(c) : c)

/** A Markdown pipe table or tab-separated text (pasted from a spreadsheet) → rows of cells; null when it is neither. */
export function parseTableText(s: string): { rows: string[][]; header: boolean } | null {
  const lines = s.replace(/\r\n?/g, '\n').split('\n').filter((l) => l.trim())
  if (!lines.length) return null
  if (lines.every((l) => l.trim().startsWith('|'))) {
    const split = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'))
    const sep = lines.length > 1 && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[1])
    const rows = lines.filter((_, i) => !(sep && i === 1)).map(split)
    return { rows, header: sep }
  }
  if (lines.some((l) => l.includes('\t'))) return { rows: lines.map((l) => l.split('\t')), header: false }
  return null
}

export const tableType = defineFieldType({
  name: 'table', title: 'Table', category: 'content',
  description: 'A table of text cells in @sanity/table\'s shape: { _type: "table", rows: [{ _key, _type: "tableRow", cells: [string] }], caption?, headerRow?: boolean (the first row is the header) }. Works as a field and as a Portable Text block.',
  isEmpty: (v) => isObj(v) && (!Array.isArray(v.rows) || v.rows.every((r) => !isObj(r) || !Array.isArray(r.cells) || r.cells.every((c) => typeof c !== 'string' || !c.trim()))),
  validate(value, _f, ctx) {
    if (!isObj(value)) return [ctx.mismatch('{"_type":"table","rows":[{"_type":"tableRow","cells":["…"]}]}', value)]
    const out: FieldIssue[] = []
    const rows = value.rows
    if (rows !== undefined && !Array.isArray(rows)) return [{ code: 'type_mismatch', level: 'error', at: 'rows', stop: true, message: 'rows must be an array of { _type: "tableRow", cells: [string] }', hint: 'Rows as arrays of strings are accepted on write: "rows": [["Name", "Price"], ["Tea", "2 €"]]' }]
    if (Array.isArray(rows)) {
      ctx.value(ROWS_DEF, rows, 'rows')
      const widths = rows.map((r) => (isObj(r) && Array.isArray(r.cells) ? r.cells.length : 0))
      const most = Math.max(0, ...widths)
      const short = widths.findIndex((w) => w !== most)
      if (short >= 0) out.push({ code: 'table_uneven_rows', level: 'warning', at: `rows[${short}]`, received: widths[short], message: `Row ${short + 1} has ${widths[short]} cell${widths[short] === 1 ? '' : 's'}; the widest row has ${most}`, hint: 'Give every row the same number of cells (use "" for an empty cell)' })
    }
    if (value.caption !== undefined && typeof value.caption !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: 'caption', message: 'caption must be a string' })
    if (value.headerRow !== undefined && typeof value.headerRow !== 'boolean') out.push({ code: 'type_mismatch', level: 'error', at: 'headerRow', message: 'headerRow must be true or false' })
    out.push(...unknownKeys(value, TABLE_KEYS))
    return out
  },
  normalize(v) {
    if (typeof v === 'string') {
      const parsed = parseTableText(v)
      if (!parsed) return v
      v = { rows: parsed.rows, ...(parsed.header ? { headerRow: true } : {}) }
    }
    if (Array.isArray(v)) v = { rows: v }
    if (!isObj(v)) return v
    v._type ??= 'table'
    if (Array.isArray(v.rows)) {
      v.rows = v.rows.map((r) => {
        const row = Array.isArray(r) ? { cells: r } : r
        if (!isObj(row)) return row
        if (row._type === undefined) row._type = 'tableRow'
        if (Array.isArray(row.cells)) row.cells = row.cells.map(cellText)
        return row
      })
    }
    if (v.headerRow === 'true' || v.headerRow === 1) v.headerRow = true
    else if (v.headerRow === 'false' || v.headerRow === 0) v.headerRow = false
    return v
  },
  tsType: () => 'SepareTable',
  agentHint: () => '{"_type":"table","headerRow":true,"rows":[{"_type":"tableRow","cells":["Plan","Price"]},{"_type":"tableRow","cells":["Basic","9 €"]}],"caption"?:"…"}; rows as arrays of strings, a Markdown table or tab-separated text are accepted',
  describe: () => 'table',
  translatable: () => true,
  groq: 'rows[].cells gives the cell text row by row; with headerRow true the first row is the header.',
  optionsSchema: { type: 'object', properties: {} },
})
