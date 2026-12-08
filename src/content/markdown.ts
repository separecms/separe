// Minimal Markdown <-> Portable Text conversion. LLMs write Markdown well and Portable Text poorly,
// so block fields accept Markdown strings on write and the admin edits blocks via inline Markdown.
// TES-327: Portable Text → Markdown is the SDK's toMarkdown (separe/portable-text); markdownToBlocks reads its output
// back (escapes, hard breaks, nested lists), so a field read as Markdown and written back keeps its text.
import { newKey } from '../lib/ids.ts'
import { toMarkdown, escapeMarkdown, markdownUrl } from '../../sdk/portable-text.js'
import { calloutTone } from '../schema/fields/types/notion-blocks.ts' // TES-722
import { linkFromString } from '../schema/fields/shared/link.ts' // TES-723: a button's link
import { normalizeLanguage, parseTableText } from '../schema/fields/types/article.ts' // TES-744: code and tables

interface Span { _type: 'span'; _key: string; text: string; marks: string[] }
/** TES-482: an inline mention of a document (a weak reference; no stored title). */
interface Mention { _type: 'mention'; _key: string; _ref: string; _weak: true; block?: string }
/** TES-482 (N3): an inline mention of a person (the user id only; never a name or an email). */
interface PersonMention { _type: 'mention'; _key: string; user: string }
interface Ref { _type: 'reference'; _ref: string; _weak: true }
export interface Block {
  _type: 'block'; _key: string; style: string; markDefs: { _key: string; _type: string; href?: string; kind?: 'internal'; reference?: Ref; block?: string }[]
  /** Spans, and inline objects such as mentions ({ _type: "mention", _ref }), which have no text. */
  children: Span[]; listItem?: 'bullet' | 'number' | 'todo'; level?: number
  /** TES-722: a to-do item is done. */
  checked?: boolean
  /** TES-723: a toggle heading. */
  toggle?: boolean
}

/**
 * TES-522 (0.77): a linked view, as blocksToMarkdown writes it (the line reads back as the block). TES-522: with the
 * block's own filters and sort, the line carries them as `linked` (the query_view argument of the same name); written
 * for a page (`page`), it also names the page and the block's `_key`, so the line is query_view's arguments as they are.
 */
export interface DatabaseViewBlock { [key: string]: unknown; _type: 'databaseView'; _key: string; view: string }
// `s`: a value may hold U+2028 or U+2029 (the writer escapes them; a line written by hand may not).
const DATABASE_VIEW_LINE = /^\[databaseView: query_view (\{.+\})\]$/s
const VIEW_ID_TEXT = /^[A-Za-z0-9_.-]{1,140}$/
const LINKED_KEYS = ['filter', 'sort', 'filterMode']
/** A linked view's line read back as its block (null: not a valid line, so it stays text). */
function databaseViewOf(json: string): DatabaseViewBlock | null {
  let o: unknown
  try { o = JSON.parse(json) } catch { return null }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null
  const { id, linked, pageId: _page, block: _block, ...rest } = o as Record<string, unknown> // pageId and block say where it was read
  if (typeof id !== 'string' || !VIEW_ID_TEXT.test(id) || Object.keys(rest).length) return null
  const block: DatabaseViewBlock = { _type: 'databaseView', _key: newKey(), view: id }
  if (linked !== undefined) {
    if (!linked || typeof linked !== 'object' || Array.isArray(linked) || Object.keys(linked).some((k) => !LINKED_KEYS.includes(k))) return null
    for (const k of LINKED_KEYS) if ((linked as Record<string, unknown>)[k] !== undefined) block[k] = (linked as Record<string, unknown>)[k]
  }
  return block
}

/** TES-482 (N4): a synced block as a line of its own: `[syncedBlock: doc:<id of the original>]`. */
const SYNCED_LINE = /^\[syncedBlock: doc:([A-Za-z0-9_][A-Za-z0-9_.-]{0,199})\]$/
export interface SyncedBlockLine { [key: string]: unknown; _type: 'syncedBlock'; _key: string; _ref: string; _weak: true }

/** TES-722: the blocks a field takes, as Markdown reads them (each only where the field has the block). */
export interface MarkdownBlockOptions {
  /** TES-522: the field has a `databaseView` member: a linked view's line is the block. */
  linkedViews?: boolean
  /** TES-482 (N4): the field takes synced blocks. */
  syncedBlocks?: boolean
  /** TES-722: "- [ ] text" and "- [x] text" are to-do items (else bullets with that text). */
  todo?: boolean
  /** TES-722: "---" ("* * *", "___") is a divider block. */
  divider?: boolean
  /** TES-722: a GitHub-style alert ("> [!INFO]") is a callout block; a list: the tones the field's callout allows. */
  callout?: boolean | string[]
  /** TES-722: <details><summary>…</summary> … </details> is a toggle block. */
  toggle?: boolean
  /** TES-722: a line [TOC] is a table of contents. */
  tableOfContents?: boolean
  /** TES-723: <div class="columns"> with a <div class="column"> per column is a columns block. */
  columns?: boolean
  /** TES-723: $$ on a line, the LaTeX, $$ on a line (or $$ … $$ on one line) is an equation block. */
  equation?: boolean
  /** TES-723: a line [button: Label](url) ([button secondary: …], [button outline: …]) is a button block. */
  button?: boolean
  /** TES-723: a line [breadcrumb] is a breadcrumb block. */
  breadcrumb?: boolean
  /** TES-744: a fenced code block is a block of this member (the field's built-in `code` member); without it, one code-marked paragraph with its line breaks. */
  code?: string
  /** TES-744: a pipe table is a block of this member (the field's built-in `table` member); without it, one paragraph with its lines. */
  table?: string
}

/**
 * TES-744: a Markdown construct the converter did not turn into a block of its own (a table without a table member,
 * an image, raw HTML, …). The write pipeline reports each one as a `markdown_flattened` warning at the block's path.
 */
export interface MarkdownNote { block: object; construct: string; hint: string }
let notes: MarkdownNote[] | null = null
/** Run `fn` (a normalization) and return the Markdown notes it produced. */
export function collectMarkdownNotes<T>(fn: () => T): { result: T; notes: MarkdownNote[] } {
  const prev = notes
  const mine: MarkdownNote[] = []
  notes = mine
  try { return { result: fn(), notes: mine } } finally { notes = prev }
}
const NOTE_HINTS: Record<string, string> = {
  'code block': 'Add a { "type": "code" } member to the field, or send the code as its own item: { "_type": "code", "code": "…", "language": "js" }. The text was kept as one code-marked paragraph.',
  table: 'Add a { "type": "table" } member to the field, or send the table as its own item: { "_type": "table", "rows": [["Name", "Price"], ["Tea", "2 €"]] }. The lines were kept as text.',
  image: 'Upload the file (upload_asset, or client.assets.upload in a script) and send the image as its own item: { "_type": "<the field\'s image member>", "asset": "<asset id>" }.',
  'horizontal rule': 'Add a { "type": "divider" } member to the field to keep it as a divider, or leave the line out.',
  html: 'Convert the HTML to blocks before sending it (docs/guides/migrating/wordpress.md#3-convert-html-to-portable-text), or send Markdown.',
  footnote: 'Write the footnote into the text, or map footnotes to a custom block member.',
  'link reference': 'Write the link inline: [text](https://…).',
  shortcode: 'Map the shortcode to a block member (an embed, a gallery, …) in the import script.',
}
const note = (block: object, construct: string) => { if (notes && !notes.some((n) => n.block === block && n.construct === construct)) notes.push({ block, construct, hint: NOTE_HINTS[construct] }) }
const CODE_FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/
const TABLE_SEPARATOR = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const SETEXT = /^ {0,3}(=+|-+)\s*$/
/** Constructs inside text that stay text (a note each, per block). */
const TEXT_CONSTRUCTS: [RegExp, string][] = [ // bounded repeats: linear on any line (test/regex-dos.test.ts)
  [/!\[[^\]]{0,1000}\]\([^)]{0,2048}\)/, 'image'],
  [/<\/?[A-Za-z][A-Za-z0-9-]{0,40}(?:\s[^<>]{0,1000})?\/?>|<!--/, 'html'],
  [/\[\^[^\]\s]{1,100}\]/, 'footnote'],
  [/^\s{0,3}\[[^\]^][^\]]{0,1000}\]:\s*\S/, 'link reference'],
  [/\{\{[<%][^{}]{0,1000}[%>]\}\}|\{%[^{}]{0,1000}%\}|\[(?:caption|gallery|embed|video|audio|playlist)\b[^\]]{0,1000}\]/, 'shortcode'],
]
/** TES-722: a block object read from Markdown (divider, callout, toggle, table of contents). */
export interface NotionBlock { [key: string]: unknown; _type: string; _key: string }
export type MarkdownBlock = Block | DatabaseViewBlock | SyncedBlockLine | NotionBlock

const THEMATIC_BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const ALERT = /^\s*>\s?\[!([A-Za-z]+)\]\s*(.*)$/
const DETAILS_OPEN = /^\s*<details(?:\s[^>]*)?>(.*)$/i
const SUMMARY = /^\s*<summary>([\s\S]*?)<\/summary>/i
const TOC_LINE = /^\s*(?:\[toc\]|\[\[_toc_\]\]|\{\{toc\}\})\s*$/i
const TODO_ITEM = /^\[([ xX])\](?:\s+([\s\S]*))?$/
// TES-723
const COLUMNS_OPEN = /^\s*<div\s+class=(["'])columns\1[^>]*>(.*)$/i
const COLUMN_OPEN = /^\s*<div\s+class=(["'])column\1[^>]*>(.*)$/i
const EQUATION_FENCE = /^\s*\$\$(.*)$/
const BUTTON_LINE = /^\s*\[button(?:\s+(primary|secondary|outline))?:\s*((?:\\.|[^\[\]\\]){1,1000})\](?:\(([^()\s]{1,2048})\))?\s*$/i
const BREADCRUMB_LINE = /^\s*\[breadcrumbs?\]\s*$/i
/** A heading as the summary of a <details> (a toggle heading): <h2>Title</h2>, or "## Title". */
const SUMMARY_HEADING = /^\s*(?:<h([1-6])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>|(#{1,6})\s+([\s\S]*?))\s*$/i
const decodeEntities = (s: string) => s.replace(/&(?:lt|gt|amp|quot|#39);/g, (e) => HTML_ENTITIES[e])
const HTML_ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&#39;': "'" }
const htmlText = (s: string) => s.replace(/<[^>]*>/g, '').replace(/&(?:lt|gt|amp|quot|#39);/g, (e) => HTML_ENTITIES[e]).trim()

/**
 * The lines of a <details> element that starts on line `i` (its opening tag's rest is `rest`): the inner lines and the
 * index of the line with the closing tag. Nested <details> count, so an inner one does not end it.
 */
function detailsLines(lines: string[], i: number, rest: string): { inner: string[]; end: number } {
  const inner: string[] = []
  let open = 1
  let line = rest
  for (;;) {
    const opens = (line.match(/<details(?:\s[^>]*)?>/gi) ?? []).length
    const closes = (line.match(/<\/details>/gi) ?? []).length
    if (open + opens - closes <= 0) { inner.push(line.replace(/<\/details>\s*$/i, '')); return { inner, end: i } }
    open += opens - closes
    inner.push(line)
    if (i + 1 >= lines.length) return { inner, end: i }
    line = lines[++i]
  }
}

/**
 * TES-723: the lines of a <div> that starts on line `i` (its opening tag's rest is `rest`): the inner lines and the index
 * of the line with its closing tag. Nested <div>s count.
 */
function divLines(lines: string[], i: number, rest: string): { inner: string[]; end: number } {
  const inner: string[] = []
  let open = 1
  let line = rest
  for (;;) {
    const opens = (line.match(/<div(?:\s[^>]*)?>/gi) ?? []).length
    const closes = (line.match(/<\/div>/gi) ?? []).length
    if (open + opens - closes <= 0) { inner.push(line.replace(/<\/div>\s*$/i, '')); return { inner, end: i } }
    open += opens - closes
    inner.push(line)
    if (i + 1 >= lines.length) return { inner, end: i }
    line = lines[++i]
  }
}

/** TES-723: the Markdown of each <div class="column"> inside a columns <div> (text outside the columns is left out). */
function columnSources(inner: string[]): string[] {
  const cols: string[] = []
  for (let i = 0; i < inner.length; i++) {
    const m = inner[i].match(COLUMN_OPEN)
    if (!m) continue
    const { inner: col, end } = divLines(inner, i, m[2])
    cols.push(col.join('\n'))
    i = end
  }
  return cols
}

/** TES-723: a button's link from its Markdown target: doc:<id> (a document, #<anchor> kept) or a URL, an address, a number. */
function buttonLink(target: string): Record<string, unknown> {
  const doc = DOC.exec(target)
  if (doc) return { _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: doc[1].replace(/^drafts\./, '') }, ...(doc[2] ? { anchor: doc[2] } : {}) }
  return { _type: 'link', ...linkFromString(target) }
}

/**
 * Markdown → Portable Text. TES-522: `linkedViews` (the field has a `databaseView` member) reads a linked view's line
 * as the block; without it the line stays text. TES-722: to-do items, dividers, callouts, toggles and tables of contents
 * are read where the field takes them (`opts`); elsewhere they stay text (a divider line, an alert, a bullet).
 */
export function markdownToBlocks(md: string, opts: MarkdownBlockOptions = {}): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  // A paragraph or a quote collects its lines: a line that ends in two spaces (or a backslash) is a hard break, any
  // other line break joins with a space.
  let buf: string[] = []
  let style = 'normal'
  // List levels follow the indentation relative to the enclosing items (2, 3 or 4 spaces all nest).
  let indents: number[] = []
  /** TES-744: the constructs a block's source lines hold that stay text. */
  const textNotes = (b: object, src: string[]) => { if (notes) for (const [re, what] of TEXT_CONSTRUCTS) if (src.some((l) => re.test(l.replace(/`[^`]*`/g, '')))) note(b, what) } // inline code is code
  const flush = () => {
    if (buf.length) {
      const text = buf.reduce((out, l, i) => (i === 0 ? l.trim() : / {2,}$|\\$/.test(buf[i - 1]) ? `${out.replace(/\\$/, '')}\n${l.trim()}` : `${out.replace(/\\$/, '')} ${l.trim()}`), '')
      const b = inlineBlock(text, style)
      textNotes(b, buf)
      blocks.push(b)
    }
    buf = []
    style = 'normal'
  }
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const line = raw.trimEnd()
    if (!line.trim()) { flush(); continue }
    let m: RegExpMatchArray | null
    // TES-744: a fenced code block (``` or ~~~, with a language) is the field's code block, or one code-marked
    // paragraph that keeps its line breaks; it used to become paragraph text with its lines joined.
    if ((m = line.match(CODE_FENCE))) {
      flush()
      indents = []
      const fence = m[2]
      const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}\\s*$`)
      const code: string[] = []
      let j = i + 1
      for (; j < lines.length && !close.test(lines[j]); j++) code.push(m[1] ? lines[j].replace(new RegExp(`^ {0,${m[1].length}}`), '') : lines[j])
      i = j
      const text = code.join('\n')
      if (opts.code) blocks.push({ _type: opts.code, _key: newKey(), code: text, ...(m[3] ? { language: normalizeLanguage(m[3]) } : {}) })
      else {
        const b: Block = { _type: 'block', _key: newKey(), style: 'normal', markDefs: [], children: [{ _type: 'span', _key: newKey(), text, marks: ['code'] }] }
        note(b, 'code block')
        blocks.push(b)
      }
      continue
    }
    // TES-744: a pipe table (a header row, then the separator) is the field's table block, or its lines as text.
    if (line.trim().startsWith('|') && i + 1 < lines.length && lines[i + 1].includes('-') && TABLE_SEPARATOR.test(lines[i + 1])) {
      flush()
      indents = []
      const rows: string[] = [line]
      let j = i + 1
      for (; j < lines.length && lines[j].trim().startsWith('|'); j++) rows.push(lines[j])
      i = j - 1
      const parsed = opts.table ? parseTableText(rows.join('\n')) : null
      if (parsed) blocks.push({ _type: opts.table!, _key: newKey(), rows: parsed.rows.map((cells) => ({ _type: 'tableRow', _key: newKey(), cells })), ...(parsed.header ? { headerRow: true } : {}) })
      else {
        const b: Block = { _type: 'block', _key: newKey(), style: 'normal', markDefs: [], children: [{ _type: 'span', _key: newKey(), text: rows.map((r) => r.trim()).join('\n'), marks: [] }] }
        note(b, 'table')
        blocks.push(b)
      }
      continue
    }
    // TES-744: a setext heading ("Title" over "=====" or "-----").
    if (buf.length && style === 'normal' && (m = line.match(SETEXT))) {
      style = m[1][0] === '=' ? 'h1' : 'h2'
      flush()
      continue
    }
    // TES-722: a divider line (before list items: "- - -" is a break, not a list).
    if (opts.divider && (m = line.match(THEMATIC_BREAK))) {
      flush()
      indents = []
      blocks.push({ _type: 'divider', _key: newKey(), ...(m[1] === '*' ? { style: 'dots' } : m[1] === '_' ? { style: 'space' } : {}) })
      continue
    }
    if ((m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/))) {
      flush()
      const indent = m[1].replace(/\t/g, '    ').length
      while (indents.length && indents[indents.length - 1] > indent) indents.pop()
      if (!indents.length || indents[indents.length - 1] < indent) indents.push(indent)
      // TES-722: "- [ ] text" and "- [x] text" are to-do items where the field has them.
      const todo = opts.todo && !/\d/.test(m[2]) ? TODO_ITEM.exec(m[3]) : null
      const b = inlineBlock(todo ? todo[2] ?? '' : m[3], 'normal')
      textNotes(b, [m[3]])
      b.listItem = todo ? 'todo' : /\d/.test(m[2]) ? 'number' : 'bullet'
      b.level = indents.length
      if (todo) b.checked = todo[1] !== ' '
      blocks.push(b)
      continue
    }
    indents = []
    // TES-744: a horizontal rule in a field without a divider stays a line of text (said so).
    if (!opts.divider && THEMATIC_BREAK.test(line)) {
      flush()
      const b = inlineBlock(line.trim(), 'normal')
      note(b, 'horizontal rule')
      blocks.push(b)
      continue
    }
    if (opts.linkedViews && (m = line.trim().match(DATABASE_VIEW_LINE))) { const b = databaseViewOf(m[1]); if (b) { flush(); blocks.push(b); continue } }
    if (opts.syncedBlocks && (m = line.trim().match(SYNCED_LINE))) { flush(); blocks.push({ _type: 'syncedBlock', _key: newKey(), _ref: m[1].replace(/^drafts\./, ''), _weak: true }); continue }
    if (opts.tableOfContents && TOC_LINE.test(line)) { flush(); blocks.push({ _type: 'tableOfContents', _key: newKey() }); continue }
    // TES-723: a breadcrumb, a button and an equation where the field takes them.
    if (opts.breadcrumb && BREADCRUMB_LINE.test(line)) { flush(); blocks.push({ _type: 'breadcrumb', _key: newKey() }); continue }
    if (opts.button && (m = line.match(BUTTON_LINE))) {
      flush()
      const style = m[1]?.toLowerCase()
      blocks.push({ _type: 'button', _key: newKey(), label: unescape(m[2]).trim(), ...(m[3] ? { link: buttonLink(m[3]) } : {}), ...(style && style !== 'primary' ? { style } : {}) })
      continue
    }
    if (opts.equation && (m = line.match(EQUATION_FENCE))) {
      const rest = m[1]
      // "$$ x $$" on one line, or "$$" … "$$" over several (a line ending in $$ closes it).
      const one = /^(.*)\$\$\s*$/.exec(rest)
      if (one && rest.trim() !== '') { flush(); blocks.push({ _type: 'equation', _key: newKey(), latex: one[1].trim() }); continue }
      const tex: string[] = rest.trim() ? [rest] : []
      let j = i + 1
      for (; j < lines.length; j++) {
        const close = /^(.*?)\$\$\s*$/.exec(lines[j])
        if (close) { if (close[1].trim()) tex.push(close[1]); break }
        tex.push(lines[j])
      }
      if (j < lines.length) { flush(); i = j; blocks.push({ _type: 'equation', _key: newKey(), latex: tex.join('\n').trim() }); continue }
    }
    // TES-723: <div class="columns"> with a <div class="column"> per column; each column is read like the field, without
    // columns or a table of contents of its own.
    if (opts.columns && (m = line.match(COLUMNS_OPEN))) {
      flush()
      const { inner, end } = divLines(lines, i, m[2])
      i = end
      const columns = columnSources(inner).map((src) => {
        const body = markdownToBlocks(src, { ...opts, columns: false, tableOfContents: false })
        return { _type: 'column', _key: newKey(), ...(body.length ? { body } : {}) }
      })
      blocks.push({ _type: 'columns', _key: newKey(), columns })
      continue
    }
    // TES-723: <details><summary><h2>Title</h2></summary> … </details> is a toggle heading followed by its content
    // (headings are in every rich text, so this needs no member); the content stays in the text after the heading.
    if ((m = line.match(DETAILS_OPEN))) {
      const { inner, end } = detailsLines(lines, i, m[1])
      const all = inner.join('\n')
      const sm = all.match(SUMMARY)
      const hm = sm ? SUMMARY_HEADING.exec(sm[1]) : null
      if (hm) {
        flush()
        i = end
        const level = Number(hm[1] ?? hm[3].length)
        const heading = inlineBlock(decodeEntities((hm[2] ?? hm[4]).replace(/\s*\n\s*/g, ' ').trim()), `h${level}`)
        blocks.push({ ...heading, toggle: true }, ...markdownToBlocks(all.slice((sm!.index ?? 0) + sm![0].length), opts))
        continue
      }
    }
    // TES-722: "> [!WARNING]" and the quote lines after it are a callout (plain text, line breaks kept).
    if (opts.callout && (m = raw.match(ALERT)) && calloutTone(m[1])) {
      flush()
      const text: string[] = m[2].trim() ? [m[2].trim()] : []
      while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1])) text.push(lines[++i].replace(/^\s*>\s?/, '').trimEnd())
      const allowed = Array.isArray(opts.callout) ? opts.callout : null
      let tone = calloutTone(m[1])!
      if (allowed && !allowed.includes(tone)) tone = allowed.includes('info') ? 'info' : allowed[0]
      blocks.push({ _type: 'callout', _key: newKey(), tone, text: text.join('\n').trim() })
      continue
    }
    // TES-722: <details><summary>Title</summary> … </details> is a toggle; its body is read like the field, without
    // toggles of its own (one level, as the field's toggle member holds).
    if (opts.toggle && (m = line.match(DETAILS_OPEN))) {
      flush()
      const { inner, end } = detailsLines(lines, i, m[1])
      i = end
      const all = inner.join('\n')
      const sm = all.match(SUMMARY)
      const title = sm ? htmlText(sm[1]) : ''
      const body = markdownToBlocks(sm ? all.slice((sm.index ?? 0) + sm[0].length) : all, { ...opts, toggle: false, tableOfContents: false, columns: false })
      blocks.push({ _type: 'toggle', _key: newKey(), title, ...(body.length ? { body } : {}) })
      continue
    }
    if ((m = line.match(/^(#{1,6})\s+(.*)$/))) { flush(); const b = inlineBlock(m[2], `h${m[1].length}`); textNotes(b, [m[2]]); blocks.push(b); continue }
    if ((m = raw.match(/^\s*>\s?(.*)$/))) {
      if (style !== 'blockquote') { flush(); style = 'blockquote' }
      buf.push(m[1])
      continue
    }
    if (style !== 'normal') flush()
    buf.push(raw)
  }
  flush()
  return blocks
}

const ESCAPABLE = '\\\\`*_{}\\[\\]()#+\\-.!|<>~'
const unescape = (s: string) => s.replace(new RegExp(`\\\\([${ESCAPABLE}])`, 'g'), '$1')

/** `doc:<id>` and `doc:<id>#<block>`: a document (and one block of it) in Markdown links and mentions (TES-482). */
const DOC = /^doc:([A-Za-z0-9_][A-Za-z0-9_.-]*)(?:#([A-Za-z0-9_-]{1,64}))?$/
/** TES-482 (N3): `user:<id>`: a person in a mention (src/schema/fields/types/mention.ts USER_URL). */
const USER = /^user:([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$/
/** A user id as a person mention stores it (src/schema/fields/types/mention.ts USER_ID). */
const USER_ID = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/

/**
 * Parse inline markdown: **strong**, *em* / _em_, `code`, ~~strike~~, [text](href) and backslash escapes.
 * TES-482: `@[Title](doc:<id>)` is a mention (the title is not stored) and `[text](doc:<id>)` or
 * `[text](doc:<id>#<block>)` an internal link. (N3) `@[Name](user:<id>)` mentions a person (the name is not stored).
 */
/** TES-482 (N4, review): the longest link label and link target the inline parser reads (longer ones stay text). */
export const MAX_LABEL = 1000
export const MAX_TARGET = 2048

export function inlineBlock(text: string, style: string): Block {
  const markDefs: Block['markDefs'] = []
  const children: (Span | Mention | PersonMention)[] = []
  const re = new RegExp([
    `\\\\([${ESCAPABLE}])`, // 1 an escaped character is plain text
    '\\*\\*((?:\\\\.|[^*\\\\])+)\\*\\*', '__((?:\\\\.|[^_\\\\])+)__', // 2, 3 strong
    '\\*((?:\\\\.|[^*\\\\])+)\\*', '_((?:\\\\.|[^_\\\\])+)_', // 4, 5 em
    '`([^`]+)`', // 6 code (literal)
    '~~((?:\\\\.|[^~\\\\])+)~~', // 7 strike-through
    // TES-482 (N4, review): linear on any input. A label is at most 1,000 characters without an unescaped "[" (an escaped
    // one, as toMarkdown writes it, is fine) and a target at most 2,048 without "(", ")", "[", "]" or spaces, so a scan
    // that fails stops at the next bracket instead of running to the end of the line from every "[" (a line of "["
    // took hours).
    `\\[((?:\\\\.|[^\\[\\]\\\\]){1,${MAX_LABEL}})\\]\\(([^()\\[\\]\\s]{1,${MAX_TARGET}})\\)`, // 8, 9 link
    `@\\[(?:\\\\.|[^\\[\\]\\\\]){0,${MAX_LABEL}}\\]\\(((?:doc|user):[^()\\[\\]\\s]{1,${MAX_TARGET}})\\)`, // 10 a mention: @[Title](doc:<id>) or (N3) @[Name](user:<id>); the title or name is not stored
    `<((?:https?:\\/\\/|mailto:)[^<>\\s]{1,${MAX_TARGET}})>`, // 11 TES-744: an autolink <https://…>
  ].join('|'), 'g')
  const push = (t: string, marks: string[]) => {
    if (!t) return
    const prev = children[children.length - 1]
    if (prev?._type === 'span' && prev.marks.length === marks.length && prev.marks.every((x, i) => x === marks[i])) prev.text += t
    else children.push({ _type: 'span', _key: newKey(), text: t, marks })
  }
  // TES-482: marks nest (`**[text](doc:<id>)**`, a link around emphasis): the inside of strong, em, strike-through and
  // of a link's text is parsed again with the outer marks kept.
  const parse = (src: string, outer: string[], depth: number) => {
    const rx = new RegExp(re.source, 'g')
    let last = 0
    let m: RegExpExecArray | null
    const inner = (t: string, mark: string) => (depth < 4 ? parse(t, [...outer, mark], depth + 1) : push(unescape(t), [...outer, mark]))
    while ((m = rx.exec(src))) {
      push(src.slice(last, m.index), outer)
      if (m[1]) push(m[1], outer)
      else if (m[2] ?? m[3]) inner(m[2] ?? m[3], 'strong')
      else if (m[4] ?? m[5]) inner(m[4] ?? m[5], 'em')
      else if (m[6]) push(m[6], [...outer, 'code'])
      else if (m[7]) inner(m[7], 'strike-through')
      else if (m[8]) {
        const key = newKey()
        const doc = DOC.exec(m[9])
        markDefs.push(doc ? { _key: key, _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: doc[1].replace(/^drafts\./, ''), _weak: true }, ...(doc[2] ? { block: doc[2] } : {}) } : { _key: key, _type: 'link', href: m[9] })
        inner(m[8], key)
      } else if (m[10]) {
        const doc = DOC.exec(m[10])
        const user = USER.exec(m[10]) // TES-482 (N3): a person
        if (doc) children.push({ _type: 'mention', _key: newKey(), _ref: doc[1].replace(/^drafts\./, ''), _weak: true, ...(doc[2] ? { block: doc[2] } : {}) })
        else if (user) children.push({ _type: 'mention', _key: newKey(), user: user[1] })
        else push(m[0], outer)
      } else if (m[11]) {
        const key = newKey()
        markDefs.push({ _key: key, _type: 'link', href: m[11] })
        push(m[11].replace(/^mailto:/, ''), [...outer, key])
      }
      last = rx.lastIndex
    }
    push(src.slice(last), outer)
  }
  parse(text, [], 0)
  if (!children.length) children.push({ _type: 'span', _key: newKey(), text: '', marks: [] })
  return { _type: 'block', _key: newKey(), style, markDefs, children: children as Span[] }
}

/** Inverse of inlineBlock for editing (used by the admin and agents reading content). */
export function blockToInlineMarkdown(b: Partial<Block>): string {
  const defs = new Map((b.markDefs ?? []).map((d) => [d._key, d]))
  return (b.children ?? []).map((s) => {
    const m = s as unknown as Mention
    // TES-482 (N3): a person; an id that is not a user id (stored before the check) is never written as markup (review)
    if (m._type === 'mention' && 'user' in s && m._ref === undefined) { const u = (s as unknown as PersonMention).user; return typeof u === 'string' && USER_ID.test(u) ? `@[${u}](user:${u})` : '@Member' }
    if (m._type === 'mention') return `@[${m._ref}](doc:${m._ref}${m.block ? `#${m.block}` : ''})`
    let t = s.text ?? ''
    for (const mark of s.marks ?? []) {
      if (mark === 'strong') t = `**${t}**`
      else if (mark === 'em') t = `*${t}*`
      else if (mark === 'code') t = '`' + t + '`'
      else if (mark === 'strike-through') t = `~~${t}~~`
      else if (defs.get(mark)?._type === 'link') {
        const d = defs.get(mark)!
        t = `[${t}](${d.reference ? `doc:${d.reference._ref}${d.block ? `#${d.block}` : ''}` : d.href})`
      }
    }
    return t
  }).join('')
}

/** TES-482: the title of a mentioned document as the reader may see it (null: no access, or deleted). */
export type MentionTitle = (id: string) => string | null | undefined

/**
 * Portable Text as Markdown for agents (MCP get_document markdown, AI action prompts): the SDK's toMarkdown, with
 * block objects shown as a `[type]` placeholder so the reader knows something is there. TES-482: mentions are written
 * `@[Title](doc:<id>)` (the id stands in when `title` gives none) and internal links `[text](doc:<id>#<block>)`, the
 * forms markdownToBlocks reads back. TES-522: a linked view is `[databaseView: query_view { "id": "<view>" }]`.
 * TES-482 (N3): a person is `@[Name](user:<id>)` with the name `opts.person` gives (the id without it); a person
 * mention without an id (an anonymous reader's) is `@Member`.
 */
export function blocksToMarkdown(blocks: unknown[], title?: MentionTitle, opts: { page?: string; person?: (id: string) => string } = {}): string {
  const placeholder = (node: { _type?: unknown }) => `[${String(node._type)}]`
  const anchor = (id: string, block: unknown) => `doc:${id}${typeof block === 'string' && block ? `#${block}` : ''}`
  const mention = (node: { _ref?: unknown; block?: unknown; user?: unknown }) => {
    if ('user' in node && node._ref === undefined) {
      if (typeof node.user !== 'string' || !node.user) return '@Member'
      if (!USER_ID.test(node.user)) return '@Member' // review: an id that is not a user id never becomes markup
      return `@[${escapeMarkdown(opts.person?.(node.user) || node.user)}](user:${node.user})`
    }
    if (typeof node._ref !== 'string') return ''
    return `@[${escapeMarkdown(title?.(node._ref) || node._ref)}](${anchor(node._ref, node.block)})`
  }
  const linkUrl = (def: Record<string, unknown>) => { const r = (def?.reference as { _ref?: unknown } | undefined)?._ref; return typeof r === 'string' ? anchor(r, def.block) : undefined }
  // TES-522 (0.77): a linked view names its view only (its rows are read with the reader's access: query_view).
  // TES-522: the block's own filters and sort go along as `linked` (query_view { id, linked, pageId: <this page> }).
  const databaseView = (node: Record<string, unknown>) => {
    if (typeof node.view !== 'string' || !node.view) return '[databaseView]'
    // Without the editor's `_key`s on the items: the line is what query_view takes as `linked`.
    const clean = (v: unknown): unknown => (Array.isArray(v) ? v.map(clean) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('_')).map(([k, x]) => [k, clean(x)])) : v)
    const linked = Object.fromEntries(LINKED_KEYS.filter((k) => node[k] !== undefined && node[k] !== null).map((k) => [k, clean(node[k])]))
    const where = opts.page && typeof node._key === 'string' && node._key ? `, "pageId": ${JSON.stringify(opts.page)}, "block": ${JSON.stringify(node._key)}` : ''
    // U+2028 and U+2029 are line breaks to Markdown readers: escaped, the line stays one line (JSON reads them back).
    const json = (v: unknown) => JSON.stringify(v).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
    return `[databaseView: query_view { "id": ${JSON.stringify(node.view)}${where}${Object.keys(linked).length ? `, "linked": ${json(linked)}` : ''} }]`
  }
  // TES-482 (N4): a synced block names its original (get_document { format: "text" } gives the original's content next to the Markdown).
  const syncedBlock = (node: { _ref?: unknown }) => (typeof node._ref === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,199}$/.test(node._ref) ? `[syncedBlock: doc:${node._ref}]` : '[syncedBlock]')
  // TES-722: to-do items ("- [x]"), dividers ("---"), callouts ("> [!INFO]") and toggles (<details>) are the SDK's
  // forms, which markdownToBlocks reads back; a table of contents is the line [TOC] (the SDK lists the headings instead).
  // TES-723: a button is the line [button: Label](url) (doc:<id> for a document) and a breadcrumb the line [breadcrumb],
  // which markdownToBlocks reads back; columns, equations and toggle headings are the SDK's forms.
  const button = (node: Record<string, unknown>) => {
    const label = typeof node.label === 'string' ? node.label.trim() : ''
    const l = (node.link && typeof node.link === 'object' ? node.link : {}) as Record<string, unknown>
    const ref = (l.reference as { _ref?: unknown } | undefined)?._ref
    const target = typeof ref === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(ref) ? anchor(ref, l.kind === 'internal' ? l.anchor : undefined)
      : l.kind === 'email' && typeof l.href === 'string' ? `mailto:${l.href}` : l.kind === 'phone' && typeof l.href === 'string' ? `tel:${l.href}`
      : l.kind === 'anchor' && typeof l.anchor === 'string' ? `#${l.anchor}` : typeof l.href === 'string' ? l.href : ''
    const url = target.startsWith('doc:') ? target : markdownUrl(target)
    const style = node.style === 'secondary' || node.style === 'outline' ? ` ${node.style}` : ''
    return label || url ? `[button${style}: ${escapeMarkdown(label)}]${url ? `(${url})` : ''}` : '[button]'
  }
  return toMarkdown(blocks as never, { types: { image: placeholder, file: placeholder, mention, databaseView, syncedBlock, tableOfContents: () => '[TOC]', button, breadcrumb: () => '[breadcrumb]' }, unknownType: placeholder, linkUrl })
}
