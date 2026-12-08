// TES-482 (N4): Notion's Markdown export → Portable Text. Notion writes CommonMark with a few extras, mapped to the
// blocks the target field takes, with a fallback for each when it does not:
//   - fenced code → `code` (fallback: paragraphs); $$ equations $$ → `equation` (TES-723; fallback: `code` with language "latex");
//   - <details><summary><h2>…</h2></summary> toggle headings → a heading with toggle: true, its content after it (TES-723);
//   - pipe tables → `table` (fallback: one paragraph per row, cells joined with " | ");
//   - <aside> callouts → the `callout` object (icon, tone, text) (fallback: a quote with the icon first);
//   - <details><summary> toggles → `toggle` (title, body) (TES-722; fallback: the summary in bold, then the content);
//   - - [ ] / - [x] to-dos → to-do items (fallback: bullet items starting with ☐ / ☑); --- → `divider` (else left out);
//   - images and files next to the page → uploaded and placed as `image` / `file` blocks (fallback: their name);
//   - links to other pages of the export → mentions (when the text is the page's title) or links to the document;
//   - a link to a database's CSV on a line of its own → a linked view of the imported database (`databaseView`).
// The text is untrusted: HTML tags are removed (their text stays), and Portable Text holds text, never markup.
import { markdownToBlocks } from '../../content/markdown.ts'
import { newKey } from '../../lib/ids.ts'

export interface ConvertCtx {
  /** The member types the target field takes (block, image, file, code, table, callout, databaseView …). */
  members: Set<string>
  /** The block member takes mentions of documents / internal links. */
  mentions: boolean
  /** TES-722: the block member takes to-do items (its lists allow "todo"). */
  todo?: boolean
  internalLinks: boolean
  /** A link target (the href as written, relative to the page's file) → the imported document, a database's type, or a file. */
  resolve(href: string): { doc?: { id: string; title: string }; database?: { type: string }; file?: { path: string; image: boolean } } | null
  /** A file of the export → the reference to put in the block (a placeholder until the upload). */
  asset(path: string, image: boolean): string
  /** Counts what fell back or was left out, by kind (the import report's `unsupported`). */
  note(kind: string, example: string): void
}

type Block = Record<string, unknown>
const ICON = /^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*)\s*/u

/**
 * HTML tags out, their text kept; entities that Notion writes decoded. Linear (review): a tag is at most 1,000
 * characters without "<" inside, so a line of "<a<a<a…" no longer rescans to its end from every "<".
 */
export function stripHtml(s: string): string {
  return s.replace(/<br\s{0,10}\/?>/gi, '\n').replace(/<\/?[A-Za-z][^<>]{0,1000}>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
}

const span = (text: string, marks: string[] = []) => ({ _type: 'span', _key: newKey(), text, marks })
const para = (text: string, style = 'normal', marks: string[] = []): Block => ({ _type: 'block', _key: newKey(), style, markDefs: [], children: [span(text, marks)] })

const decodeSafe = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
const SAFE_HREF = /^(https?:|mailto:|tel:)/i
type Child = Record<string, unknown> & { _type: string; text?: string; marks?: string[] }
type MarkDef = Record<string, unknown> & { _key: string; _type: string; href?: string; kind?: string }

/**
 * TES-482 (N4, review): the links of one parsed block, filtered after parsing with the same tokenizer the server uses
 * (markdownToBlocks), so an escaped label ("[x\\]](…)") cannot slip past a filter that reads the text differently:
 *   - a link to a page of the export becomes a mention (its text is the page's title) or a link to the document;
 *   - http(s), mailto and tel links stay; any other link loses its target and keeps its text;
 *   - mentions and links to documents written in the imported text itself are dropped (the text stays for links):
 *     only the importer's own rewriting may point at documents, and imported text never mentions a person.
 */
function filterLinks(b: Block, cx: ConvertCtx): Block {
  if (b._type !== 'block') return b
  const defs = new Map<string, MarkDef>()
  for (const d of (Array.isArray(b.markDefs) ? b.markDefs : []) as MarkDef[]) defs.set(d._key, d)
  const keep = new Map<string, MarkDef>() // mark key → the def that stays
  const mentionOf = new Map<string, { id: string; title: string }>() // mark key → the page its text names
  const kids = (Array.isArray(b.children) ? b.children : []) as Child[]
  for (const [key, d] of defs) {
    if (d._type !== 'link') continue // only links come from Markdown
    if (d.kind === 'internal' || typeof d.href !== 'string') { cx.note('link_dropped', 'doc:'); continue }
    const href = d.href
    if (SAFE_HREF.test(href)) { keep.set(key, { _key: key, _type: 'link', href }); continue }
    const hit = cx.resolve(href)
    if (hit?.doc) {
      const text = kids.filter((c) => c.marks?.includes(key)).map((c) => c.text ?? '').join('').trim()
      if (cx.mentions && text === hit.doc.title.trim()) mentionOf.set(key, hit.doc)
      else if (cx.internalLinks) keep.set(key, { _key: key, _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: hit.doc.id, _weak: true } })
      else cx.note('internal_link_as_text', text.slice(0, 60))
      continue
    }
    if (hit?.file) { cx.note('inline_file_link', href.slice(0, 80)); continue }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) cx.note('link_dropped', href.slice(0, 80)) // javascript:, data:, doc:, user: …
    else cx.note('unresolved_link', decodeSafe(href).slice(0, 120))
  }
  const children: Child[] = []
  const placed = new Set<string>()
  for (const c of kids) {
    if (c._type === 'mention') { cx.note('mention_dropped', typeof c.user === 'string' ? 'a person' : 'a document'); continue } // written in the text
    if (c._type !== 'span') continue
    const m = (c.marks ?? []).find((k) => mentionOf.has(k))
    if (m) {
      if (!placed.has(m)) { placed.add(m); children.push({ _type: 'mention', _key: newKey(), _ref: mentionOf.get(m)!.id, _weak: true }) }
      continue
    }
    children.push({ ...c, marks: (c.marks ?? []).filter((k) => !defs.has(k) || keep.has(k)) })
  }
  if (!children.length) children.push(span(''))
  return { ...b, markDefs: [...keep.values()], children }
}

/** Markdown text (no special blocks) → blocks, parsed by the server's own Markdown reader, then the links filtered. */
function textBlocks(md: string, cx: ConvertCtx): Block[] {
  if (!md.trim()) return []
  const lines = md.split('\n').map((l) => {
    // To-dos: Notion writes "- [ ] task" / "- [x] task".
    const todo = /^(\s*)[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(l)
    if (todo && cx.todo) return `${todo[1]}- [${todo[2]}] ${stripHtml(todo[3])}`
    if (todo) { cx.note('todo_as_bullet', todo[3].slice(0, 60)); return `${todo[1]}- ${todo[2] === ' ' ? '☐' : '☑'} ${stripHtml(todo[3])}` }
    return stripHtml(l)
  })
  return (markdownToBlocks(lines.join('\n'), { todo: !!cx.todo }) as Block[]).map((b) => filterLinks(b, cx))
}

function table(lines: string[], cx: ConvertCtx): Block[] {
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => stripHtml(c.trim()).replace(/\\\|/g, '|'))
  const rows = lines.filter((l) => !/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l)).map(cells)
  if (cx.members.has('table')) return [{ _type: 'table', _key: newKey(), headerRow: true, rows: rows.map((c) => ({ _type: 'tableRow', _key: newKey(), cells: c })) }]
  cx.note('table_as_text', rows[0]?.join(' | ') ?? '')
  return rows.map((c) => para(c.join(' | ')))
}

function code(text: string, language: string, cx: ConvertCtx): Block[] {
  if (cx.members.has('code')) return [{ _type: 'code', _key: newKey(), code: text, ...(language ? { language: language.toLowerCase() } : {}) }]
  cx.note('code_as_text', text.split('\n')[0].slice(0, 60))
  return text.split('\n').map((l) => para(l, 'normal', ['code']))
}

function callout(inner: string, cx: ConvertCtx): Block[] {
  const text = stripHtml(inner).trim()
  const m = ICON.exec(text)
  const icon = m?.[1] ?? ''
  const body = (m ? text.slice(m[0].length) : text).replace(/\n{3,}/g, '\n\n').trim()
  if (cx.members.has('callout')) return [{ _type: 'callout', _key: newKey(), ...(icon ? { icon } : {}), tone: icon === '⚠️' || icon === '❗' || icon === '🚨' ? 'warning' : icon === '✅' ? 'success' : 'info', text: body }]
  cx.note('callout_as_quote', body.slice(0, 60))
  return textBlocks(body.split('\n').map((l, i) => `> ${i === 0 && icon ? `${icon} ` : ''}${l}`).join('\n'), cx)
}

/** One file line (an image or a file link on a line of its own) → a block, or null when it is no such line. */
function fileLine(line: string, cx: ConvertCtx): Block[] | null {
  const m = /^\s{0,40}(!?)\[([^[\]]{0,1000})\]\(([^()[\]\s]{1,2048})\)\s{0,40}$/.exec(line)
  if (!m) return null
  const [, bang, label, href] = m
  const hit = /^(https?:|mailto:)/i.test(href) ? null : cx.resolve(href)
  if (hit?.database) {
    if (cx.members.has('databaseView')) return [{ _type: 'databaseView', _key: newKey(), view: `default.${hit.database.type}.table` }]
    return null
  }
  if (!hit?.file) {
    if (bang) { cx.note(/^https?:/i.test(href) ? 'external_image' : 'missing_file', href.slice(0, 120)); return label ? [para(label)] : [] }
    return null
  }
  const image = hit.file.image
  const kind = image ? 'image' : 'file'
  if (!cx.members.has(kind)) { cx.note(`${kind}_as_text`, label || hit.file.path); return [para(label || hit.file.path.split('/').pop()!)] }
  return [{ _type: kind, _key: newKey(), asset: { _type: 'reference', _ref: cx.asset(hit.file.path, image) }, ...(image && label ? { alt: label } : {}) }]
}

/**
 * A Notion page's Markdown (without its title line and property lines) → Portable Text for a field that takes the
 * members in `cx.members`.
 */
export function notionToBlocks(md: string, cx: ConvertCtx): Block[] {
  const out: Block[] = []
  const lines = md.replace(/\r\n?/g, '\n').split('\n')
  let buf: string[] = []
  const flush = () => { if (buf.length) out.push(...textBlocks(buf.join('\n'), cx)); buf = [] }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const t = line.trim()
    // Fenced code.
    const fence = /^(`{3,}|~{3,})\s*([\w+#.-]*)/.exec(t)
    if (fence) {
      flush()
      const body: string[] = []
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i])
      out.push(...code(body.join('\n'), fence[2], cx))
      continue
    }
    // Block equations.
    if (t === '$$' || (t.startsWith('$$') && t.endsWith('$$') && t.length > 4)) {
      flush()
      let tex = t.length > 4 ? t.slice(2, -2) : ''
      if (t === '$$') { const body: string[] = []; for (i++; i < lines.length && lines[i].trim() !== '$$'; i++) body.push(lines[i]); tex = body.join('\n') }
      // TES-723: an equation block where the field takes one, else code with language "latex".
      if (cx.members.has('equation') && tex.trim()) { out.push({ _type: 'equation', _key: newKey(), latex: tex.trim() }); continue }
      cx.note('equation_as_code', tex.slice(0, 60))
      out.push(...code(tex.trim(), 'latex', cx))
      continue
    }
    // Callouts.
    if (/^<aside>/i.test(t)) {
      flush()
      const body: string[] = [t.replace(/^<aside>/i, '')]
      if (!/<\/aside>\s*$/i.test(t)) for (i++; i < lines.length && !/<\/aside>/i.test(lines[i]); i++) body.push(lines[i])
      if (i < lines.length && /<\/aside>/i.test(lines[i]) && body[0] !== lines[i]) body.push(lines[i].replace(/<\/aside>.*$/i, ''))
      out.push(...callout(body.join('\n').replace(/<\/aside>\s*$/i, ''), cx))
      continue
    }
    // Toggles: a toggle block with the content converted inside it (one level), else the summary in bold, the content after it.
    const summary = /^<details>\s*(?:<summary>(.*?)<\/summary>)?/i.exec(t)
    // TES-723: a toggle heading (<summary><h2>…</h2></summary>) is a heading with toggle: true, its content after it.
    const heading = summary?.[1] ? /^\s*<h([1-6])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>\s*$/i.exec(summary[1]) : null
    if (heading) {
      flush()
      const inner: string[] = []
      let depth = 1
      for (i++; i < lines.length; i++) {
        const u = lines[i].trim()
        if (/^<details>/i.test(u)) depth++
        if (/^<\/details>/i.test(u) && --depth === 0) break
        inner.push(lines[i])
      }
      const text = stripHtml(heading[2]).trim()
      if (text) out.push({ ...para(text, `h${heading[1]}`), toggle: true })
      out.push(...notionToBlocks(inner.join('\n'), cx))
      continue
    }
    if (summary && cx.members.has('toggle')) {
      flush()
      let title = summary[1]
      const inner: string[] = []
      let depth = 1
      for (i++; i < lines.length; i++) {
        const u = lines[i].trim()
        if (/^<details>/i.test(u)) depth++
        if (/^<\/details>/i.test(u) && --depth === 0) break
        if (title === undefined && !inner.some((x) => x.trim()) && /^<summary>(.*?)<\/summary>$/i.test(u)) { title = /^<summary>(.*?)<\/summary>$/i.exec(u)![1]; continue }
        inner.push(lines[i])
      }
      const body = notionToBlocks(inner.join('\n'), { ...cx, members: new Set([...cx.members].filter((m) => m !== 'toggle')) })
      const text = stripHtml(title ?? '').trim()
      out.push({ _type: 'toggle', _key: newKey(), ...(text ? { title: text } : {}), ...(body.length ? { body } : {}) })
      continue
    }
    if (summary) {
      flush()
      cx.note('toggle_flattened', stripHtml(summary[1] ?? '').slice(0, 60))
      if (summary[1]) out.push(para(stripHtml(summary[1]).trim(), 'normal', ['strong']))
      continue
    }
    if (/^<\/?(details|summary)>$/i.test(t)) continue
    // Tables.
    if (/^\|.*\|$/.test(t) && i + 1 < lines.length && /^\|?\s*:?-{2,}/.test(lines[i + 1].trim())) {
      flush()
      const rows: string[] = []
      for (; i < lines.length && /^\|.*\|$/.test(lines[i].trim()); i++) rows.push(lines[i])
      i--
      out.push(...table(rows, cx))
      continue
    }
    // Dividers: a divider block where the field takes one, else left out.
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { flush(); if (cx.members.has('divider')) out.push({ _type: 'divider', _key: newKey() }); continue }
    // Images and files on a line of their own; a database link becomes a linked view.
    const f = fileLine(line, cx)
    if (f) { flush(); out.push(...f); continue }
    buf.push(line)
  }
  flush()
  return out
}
