// Portable Text helpers. Separe stores standard Portable Text, so for React use @portabletext/react
// (`<PortableText value={blocks} components={...} />`). This module covers plain text (meta descriptions)
// and a minimal, safe HTML renderer for non-React sites.

const isBlock = (b) => b && typeof b === 'object' && b._type === 'block' && Array.isArray(b.children)

/** Concatenate span text; blocks are separated by a blank line (same as @portabletext/toolkit). */
export function toPlainText(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter(isBlock)
    .map((b) => b.children.map((c) => (typeof c?.text === 'string' ? c.text : '')).join(''))
    .join('\n\n')
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHTML = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c])

/** Allow http(s), mailto, tel and relative URLs; anything else (javascript:, data:, ...) becomes "#". */
function safeHref(href) {
  const s = String(href ?? '').trim()
  // Browsers ignore control characters and whitespace inside schemes ("java\tscript:"), so test without them.
  const probe = s.replace(/[\u0000- \u007f]/g, '')
  if (/^(https?:|mailto:|tel:)/i.test(probe) || /^[/#?.]/.test(probe)) return s
  return /^[a-z][a-z0-9+.-]*:/i.test(probe) ? '#' : s
}

const STYLES = { normal: 'p', h1: 'h1', h2: 'h2', h3: 'h3', h4: 'h4', h5: 'h5', h6: 'h6', blockquote: 'blockquote' }
const DECORATORS = { strong: 'strong', em: 'em', code: 'code', underline: 'u', 'strike-through': 's' }

/** TES-482 (N3): a mention of a person: `{ _type: "mention", user }` (`user` is null for anonymous readers). */
const isPersonMention = (node) => !!node && typeof node === 'object' && node._ref === undefined && 'user' in node
/** The name shown for a person mention: `name` when the app set one, else "Member". */
const personName = (node) => (typeof node.name === 'string' && node.name.trim() ? node.name.trim() : 'Member')

/**
 * A mention as the query projected it (`children[]{..., _type == "mention" => { "title": @->title, "href": separe::url(_ref, $lang) }}`):
 * a link to the page, a span when it has no URL, nothing without a title (a document the reader may not see).
 */
function renderMention(node) {
  // TES-482 (N3): a person ({ user }): "@" and the `name` your app gives it, else "@Member" (anonymous readers get no
  // user id, and GROQ does not resolve one: a person's name is not public content).
  if (isPersonMention(node)) return `<span class="mention mention-person">@${escapeHTML(personName(node))}</span>`
  const title = typeof node?.title === 'string' ? node.title : ''
  if (!title) return ''
  const href = typeof node.href === 'string' && node.href ? `${safeHref(node.href)}${typeof node.block === 'string' && node.block ? `#${encodeURIComponent(node.block)}` : ''}` : ''
  return href ? `<a class="mention" href="${escapeHTML(href)}">${escapeHTML(title)}</a>` : `<span class="mention">${escapeHTML(title)}</span>`
}

function renderSpan(span, markDefs, components) {
  if (span?._type !== 'span') {
    const fn = components.types?.[span?._type] ?? (span?._type === 'mention' ? renderMention : null)
    return fn ? fn(span) : ''
  }
  let html = escapeHTML(span.text).replace(/\n/g, '<br/>')
  // Innermost first: decorators wrap the text, annotations (links) wrap the decorators.
  const marks = Array.isArray(span.marks) ? span.marks : []
  const defs = new Map((markDefs || []).map((d) => [d._key, d]))
  const decorators = marks.filter((m) => !defs.has(m))
  const annotations = marks.filter((m) => defs.has(m))
  for (const m of decorators) {
    const custom = components.marks?.[m]
    if (custom) html = custom(html, { _type: m })
    else if (DECORATORS[m]) html = `<${DECORATORS[m]}>${html}</${DECORATORS[m]}>`
  }
  for (const key of annotations) {
    const def = defs.get(key)
    const custom = components.marks?.[def._type]
    if (custom) html = custom(html, def)
    else if (def._type === 'link') {
      // An internal link (kind "internal") renders when the query projected its `href`; without one the text stays plain.
      if (def.kind === 'internal' && !def.href) continue
      const external = /^https?:/i.test(String(def.href ?? ''))
      const anchor = def.kind === 'internal' && typeof def.block === 'string' && def.block ? `#${encodeURIComponent(def.block)}` : ''
      html = `<a href="${escapeHTML(safeHref(def.href) + anchor)}"${external && def.blank ? ' target="_blank" rel="noopener noreferrer"' : ''}>${html}</a>`
    }
  }
  return html
}

function renderBlockContent(block, components) {
  return block.children.map((c) => renderSpan(c, block.markDefs, components)).join('')
}

/**
 * Render Portable Text to an HTML string. Unknown block types render as nothing unless
 * `components.types[type](value) => html` is given. Custom renderers must escape their own output.
 * Mentions and internal links render from what the query projected (`title` and `href` on a mention, `href` on a
 * link with kind "internal"): `<a class="mention" href>` and `<a href>`; see the GROQ recipe in the docs. A mention of a
 * person (`{ user }`) renders `<span class="mention mention-person">@Name</span>` with the `name` your app sets, else "@Member".
 * TES-722: to-do items render as `<ul class="todo-list"><li class="todo-item" data-checked>` with a disabled checkbox,
 * headings carry their `_key` as `id`, and the built-in blocks have defaults: `divider` (<hr class="divider">),
 * `callout` (<aside class="callout" data-tone>), `toggle` (<details class="toggle"><summary>), `tableOfContents`
 * (<nav class="toc"> with links to the headings) and `file` (a download link with its kind and size, when the query
 * projected `asset->`). `components.types` wins over them.
 * TES-723: a toggle heading and what it folds render as <details class="toggle-heading"><summary><h2 id>…</h2></summary>,
 * `columns` as <div class="columns" data-columns="2"> with a <div class="column"> each, `equation` as
 * <div class="equation" data-latex> with the LaTeX in <code> (KaTeX or MathJax can enhance it), `button` as
 * <p class="button-block"><a class="button" data-style> (`href` projected with separe::href(link), else an external
 * link's URL) and `breadcrumb` as <nav class="breadcrumb"> from the projected `trail` and `current`.
 */
export function toHTML(blocks, { components = {}, _depth = 0, _all } = {}) {
  if (!Array.isArray(blocks)) return ''
  // TES-723: the whole text (a table of contents inside a folded section or a column lists every heading).
  const all = _all ?? blocks
  let out = ''
  const stack = [] // open lists: { tag, kind, level }; each has an unclosed <li>
  const closeTo = (pred) => {
    while (stack.length && pred(stack[stack.length - 1])) out += `</li></${stack.pop().tag}>`
  }
  const inner = (value) => toHTML(value, { components, _depth: _depth + 1, _all: all })
  // TES-722: the built-in blocks of rich text (callout, divider, toggle, table of contents, file); `components.types` wins.
  // TES-723: and columns, equations, buttons, breadcrumbs and the sections of toggle headings.
  const builtIn = {
    syncedBlock: (b) => syncedHTML(b, components, _depth),
    divider: dividerHTML,
    callout: calloutHTML,
    toggle: (b) => toggleHTML(b, components, _depth),
    tableOfContents: () => tocHTML(all),
    file: fileHTML,
    columns: (b) => columnsHTML(b, _depth, inner),
    equation: equationHTML,
    button: buttonHTML,
    breadcrumb: breadcrumbHTML,
    toggleHeading: (b) => `<details class="toggle-heading"><summary>${textBlockHTML(b.heading, components)}</summary>${toHTML(b.body, { components, _depth, _all: all })}</details>`,
  }

  for (const block of foldToggleHeadings(blocks)) {
    if (isBlock(block) && block.listItem) {
      const level = block.level || 1
      const kind = block.listItem === 'number' ? 'number' : block.listItem === 'todo' ? 'todo' : 'bullet'
      const tag = kind === 'number' ? 'ol' : 'ul'
      closeTo((top) => top.level > level || (top.level === level && top.kind !== kind))
      const top = stack[stack.length - 1]
      // TES-722: a to-do item starts with a checkbox that shows whether it is done.
      const todo = kind === 'todo'
      const li = todo ? `<li class="todo-item" data-checked="${block.checked === true}"><input type="checkbox" disabled${block.checked === true ? ' checked' : ''}> ` : '<li>'
      const content = renderBlockContent(block, components)
      if (top && top.level === level) out += `</li>${li}${content}`
      else {
        // Nested lists open inside the parent's still-open <li>.
        out += `<${tag}${todo ? ' class="todo-list"' : ''}>${li}${content}`
        stack.push({ tag, kind, level })
      }
      continue
    }
    closeTo(() => true)
    if (isBlock(block)) out += textBlockHTML(block, components)
    else {
      const fn = block && (components.types?.[block._type] ?? builtIn[block._type])
      if (fn) out += fn(block)
    }
  }
  closeTo(() => true)
  return out
}

/** A text block that is not a list item: its style's element (a heading carries its block key as its id). */
function textBlockHTML(block, components) {
  const content = renderBlockContent(block, components)
  const style = block.style || 'normal'
  const custom = components.block?.[style]
  if (custom) return custom(content, block)
  const tag = STYLES[style] || 'p'
  // TES-722: a heading carries its block key as its id (a table of contents and links to a block point at it).
  const id = /^h[1-6]$/.test(tag) && typeof block._key === 'string' && BLOCK_KEY.test(block._key) ? ` id="${block._key}"` : ''
  return `<${tag}${id}>${content}</${tag}>`
}

/**
 * TES-723: rich text with each toggle heading ({ style: "h2", toggle: true }) and the blocks it folds (up to the next
 * heading of the same or a higher level) as one `{ _type: "toggleHeading", _key, heading, body }`, nested by level.
 * Other blocks stay as they are, so a renderer that maps `toggleHeading` (React: components.types) folds the sections.
 */
export function foldToggleHeadings(blocks) {
  if (!Array.isArray(blocks)) return []
  if (!blocks.some((b) => isToggleHeading(b))) return blocks
  const out = []
  const open = [] // { level, node }
  for (const b of blocks) {
    const h = isBlock(b) && !b.listItem ? HEADING.exec(b.style ?? '') : null
    if (h) while (open.length && open[open.length - 1].level >= Number(h[1])) open.pop()
    const into = open.length ? open[open.length - 1].node.body : out
    if (h && b.toggle === true) {
      const node = { _type: 'toggleHeading', _key: b._key, heading: b, body: [] }
      into.push(node)
      open.push({ level: Number(h[1]), node })
    } else into.push(b)
  }
  return out
}
const isToggleHeading = (b) => isBlock(b) && b.toggle === true && !b.listItem && HEADING.test(b.style ?? '')

/** A block key as headings carry it in their id (letters, digits, "-" and "_"). */
const BLOCK_KEY = /^[A-Za-z0-9_-]{1,64}$/
const HEADING = /^h([1-6])$/

/** TES-722: the headings of rich text, for a table of contents: { key, level, text }. Headings without text are left out. */
export function headingsOf(blocks, { maxLevel = 4 } = {}) {
  if (!Array.isArray(blocks)) return []
  const out = []
  for (const b of blocks) {
    const h = isBlock(b) && !b.listItem ? HEADING.exec(b.style ?? '') : null
    if (!h || Number(h[1]) > maxLevel) continue
    const text = b.children.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('').trim()
    if (text) out.push({ key: typeof b._key === 'string' && BLOCK_KEY.test(b._key) ? b._key : null, level: Number(h[1]), text })
  }
  return out
}

/** TES-722: a table of contents: nested lists of links to the headings (their ids are their block keys). */
function tocHTML(blocks) {
  const hs = headingsOf(blocks)
  if (!hs.length) return ''
  const top = Math.min(...hs.map((h) => h.level))
  let html = ''
  let depth = 0
  for (const h of hs) {
    // A level deeper than the next one opens one list (an h4 right under an h2 nests once).
    const d = Math.min(h.level - top + 1, depth + 1)
    if (d > depth) { html += '<ol>'; depth = d }
    else { html += '</li>'; while (depth > d) { html += '</ol></li>'; depth-- } }
    const label = escapeHTML(h.text)
    html += `<li>${h.key ? `<a href="#${h.key}">${label}</a>` : label}`
  }
  html += '</li>'
  while (depth > 1) { html += '</ol></li>'; depth-- }
  return `<nav class="toc" aria-label="Table of contents">${html}</ol></nav>`
}

const DIVIDER_STYLES = { dots: 'divider divider-dots', space: 'divider divider-space' }
/** TES-722: a divider: <hr>, lighter with style "dots" or "space". */
function dividerHTML(node) {
  return `<hr class="${DIVIDER_STYLES[node?.style] ?? 'divider'}">`
}

const TONES = new Set(['info', 'note', 'success', 'warning'])
/** TES-722: a callout: its plain text (line breaks kept) in <aside class="callout" data-tone>. */
function calloutHTML(node) {
  const tone = TONES.has(node?.tone) ? node.tone : 'info'
  const text = typeof node?.text === 'string' ? node.text.trim() : ''
  return text ? `<aside class="callout" data-tone="${tone}" role="note">${escapeHTML(text).replace(/\n/g, '<br/>')}</aside>` : ''
}

/** TES-722: a toggle: <details><summary>title</summary> and its body. */
function toggleHTML(node, components, depth) {
  const title = typeof node?.title === 'string' ? node.title.trim() : ''
  const body = depth < 3 ? toHTML(node?.body, { components, _depth: depth + 1 }) : ''
  if (!title && !body) return ''
  return `<details class="toggle"><summary>${escapeHTML(title)}</summary>${body}</details>`
}

/** TES-723: how deep columns inside toggles inside columns render. */
const NEST_DEPTH = 3

/** TES-723: columns side by side: <div class="columns" data-columns="N"> with a <div class="column"> each (CSS stacks them). */
function columnsHTML(node, depth, inner) {
  const cols = Array.isArray(node?.columns) ? node.columns.filter((c) => c && typeof c === 'object') : []
  if (!cols.length || depth >= NEST_DEPTH) return ''
  return `<div class="columns" data-columns="${cols.length}">${cols.map((c) => `<div class="column">${inner(c.body)}</div>`).join('')}</div>`
}

/**
 * TES-723: an equation: its LaTeX source in <div class="equation" data-latex>, as code. A site renders it with KaTeX or
 * MathJax (`katex.render(el.dataset.latex, el, { displayMode: true })`); without them the source shows.
 */
function equationHTML(node) {
  const latex = typeof node?.latex === 'string' ? node.latex.trim() : ''
  return latex ? `<div class="equation" data-latex="${escapeHTML(latex)}"><code class="language-latex">${escapeHTML(latex)}</code></div>` : ''
}

/** TES-723: a button's URL: the projected `href` (separe::href(link)), else an external, email, phone or anchor link's own. */
export function buttonHref(node) {
  if (typeof node?.href === 'string' && node.href) return node.href
  const l = node?.link && typeof node.link === 'object' ? node.link : null
  if (!l) return ''
  if (typeof l.href === 'string' && l.href) return l.kind === 'email' ? `mailto:${l.href}` : l.kind === 'phone' ? `tel:${l.href.replace(/[^\d+]/g, '')}` : l.href
  return l.kind === 'anchor' && typeof l.anchor === 'string' && l.anchor ? `#${l.anchor}` : ''
}
const BUTTON_STYLES = new Set(['primary', 'secondary', 'outline'])
/** TES-723: a button: <p class="button-block"><a class="button" data-style href>label</a></p>; nothing without a label and a URL. */
function buttonHTML(node) {
  const label = typeof node?.label === 'string' ? node.label.trim() : ''
  const href = safeHref(buttonHref(node))
  if (!label || !href || href === '#') return ''
  const style = BUTTON_STYLES.has(node.style) ? node.style : 'primary'
  const blank = node.link?.newTab === true && /^https?:/i.test(href) ? ' target="_blank" rel="noopener noreferrer"' : ''
  return `<p class="button-block"><a class="button" data-style="${style}" href="${escapeHTML(href)}"${blank}>${escapeHTML(label)}</a></p>`
}

/**
 * TES-723: a breadcrumb from what the query projected: `trail` (the ancestors, root first: { title, href }) and
 * `current` (the page's title). Nothing when neither is there.
 */
function breadcrumbHTML(node) {
  const trail = (Array.isArray(node?.trail) ? node.trail : []).filter((t) => t && typeof t.title === 'string' && t.title.trim())
  const current = typeof node?.current === 'string' ? node.current.trim() : ''
  if (!trail.length && !current) return ''
  const items = trail.map((t) => `<li>${typeof t.href === 'string' && t.href && safeHref(t.href) !== '#' ? `<a href="${escapeHTML(safeHref(t.href))}">${escapeHTML(t.title)}</a>` : escapeHTML(t.title)}</li>`)
  if (current) items.push(`<li aria-current="page">${escapeHTML(current)}</li>`)
  return `<nav class="breadcrumb" aria-label="Breadcrumb"><ol>${items.join('')}</ol></nav>`
}

/** "application/pdf", 2_400_000 → "PDF · 2.4 MB". */
export function fileMeta(mimeType, size) {
  const kind = typeof mimeType === 'string' && mimeType ? (mimeType.split('/')[1] ?? mimeType).split(/[.+;-]/).pop().toUpperCase() : ''
  const n = Number(size)
  const bytes = Number.isFinite(n) && n > 0 ? (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`) : ''
  return [kind, bytes].filter(Boolean).join(' · ')
}

/**
 * TES-722: a file block as the query projected it (`_type == "file" => { ..., asset-> }`): a download link with the file's
 * name, kind and size. Nothing without the asset's `url`.
 */
function fileHTML(node) {
  const a = node?.asset && typeof node.asset === 'object' ? node.asset : {}
  const url = typeof a.url === 'string' ? safeHref(a.url) : ''
  if (!url || url === '#') return ''
  const name = [node.title, a.originalFilename, a.title].find((x) => typeof x === 'string' && x.trim()) ?? 'Download'
  const meta = fileMeta(a.mimeType, a.size)
  return `<p class="file"><a href="${escapeHTML(url)}" download>${escapeHTML(name)}</a>${meta ? ` <span class="file-meta">${escapeHTML(meta)}</span>` : ''}</p>`
}

/** TES-482 (N4): how deep synced blocks inside synced blocks render (originals that show other originals). */
const SYNCED_DEPTH = 3

/**
 * TES-482 (N4): a synced block as the query projected it (`body[]{..., _type == "syncedBlock" => { "content": @->body }}`):
 * the original's blocks in `<div class="synced-block">`; nothing when `content` is null (a private or deleted original).
 */
function syncedHTML(node, components, depth) {
  if (!Array.isArray(node?.content) || depth >= SYNCED_DEPTH) return ''
  return `<div class="synced-block">${toHTML(node.content, { components, _depth: depth + 1 })}</div>`
}

// ------------------------------------------------------------------------------------------------ Markdown (TES-327)
// One Portable Text → Markdown converter for the SDK, the server (MCP and AI actions read block fields as Markdown)
// and plugins (the SEO plugin's Markdown pages). CommonMark output: text is escaped, links are filtered like toHTML, list items
// nest by three spaces per level. Block objects are rendered by `types[<_type>]`; without one, `image` gets a default
// and any other object is skipped (or passed to `unknownType`).

const MD_DECORATORS = { strong: '**', em: '*', 'strike-through': '~~' }

/** Escape characters that would turn plain text into Markdown syntax (inline only, no line-start rules). */
const escapeInline = (s) => String(s ?? '').replace(/([\\`*_[\]<>|~])/g, '\\$1')

/** Escape line starts that would become a heading, quote, list item or numbered list item. */
// TES-606: the indent is whitespace other than line breaks; \s* would rescan every following blank line from each
// line start (quadratic on long runs of line breaks). The markers found are the same.
const escapeLineStarts = (s) => s
  .replace(/^([^\S\r\n\u2028\u2029]*)([#>+-])(?=\s|$)/gm, '$1\\$2')
  .replace(/^([^\S\r\n\u2028\u2029]*)(\d+)([.)])(?=\s|$)/gm, '$1$2\\$3')

/** Escape text so Markdown renders it literally (`*`, `_`, brackets, a leading `#`, `-` or `1.`, …). */
export function escapeMarkdown(value) {
  return escapeLineStarts(escapeInline(value))
}

/** http(s), mailto, tel and relative URLs, with spaces and parentheses encoded; null for anything else (javascript:, data:). */
export function markdownUrl(href) {
  const s = String(href ?? '').trim()
  if (!s) return null
  const probe = s.replace(/[\u0000- \u007f]/g, '')
  if (!(/^(https?:|mailto:|tel:)/i.test(probe) || /^[/#?.]/.test(probe)) && /^[a-z][a-z0-9+.-]*:/i.test(probe)) return null
  return s.replace(/[()<>\s]/g, (c) => ({ '(': '%28', ')': '%29', '<': '%3C', '>': '%3E' })[c] ?? encodeURIComponent(c))
}

function codeSpan(text) {
  let longest = 0
  for (const m of String(text).matchAll(/`+/g)) longest = Math.max(longest, m[0].length)
  const fence = '`'.repeat(longest + 1)
  const pad = /^`|`$/.test(text) || /^ .* $/.test(text) ? ' ' : ''
  return `${fence}${pad}${text}${pad}${fence}`
}

/**
 * `[leading whitespace, the rest, trailing whitespace]` of a text, as /^(\s*)([\s\S]*?)(\s*)$/ splits it. TES-606: that
 * regex is quadratic on long whitespace runs inside the text; trim() removes the same whitespace as \s.
 */
function splitSpace(text) {
  const core = text.trim()
  if (!core) return [text, '', '']
  const start = text.length - text.trimStart().length
  return [text.slice(0, start), core, text.slice(start + core.length)]
}

/** Wrap text in a mark without wrapping its outer whitespace (`** x **` is not emphasis in CommonMark). */
function wrap(text, open, close = open) {
  const [lead, core, trail] = splitSpace(text)
  return core ? `${lead}${open}${core}${close}${trail}` : text
}

function inlineMarkdown(block, opts, ctx) {
  const defs = new Map((Array.isArray(block.markDefs) ? block.markDefs : []).filter((d) => d && typeof d === 'object').map((d) => [d._key, d]))
  // Adjacent spans with the same marks render as one (no "**a****b**").
  const children = []
  for (const c of block.children) {
    const prev = children[children.length - 1]
    const marks = Array.isArray(c?.marks) ? c.marks.filter((m) => typeof m === 'string') : []
    if (c?._type === 'span' && prev?._type === 'span' && prev.marks.join('\u0000') === marks.join('\u0000')) prev.text += String(c.text ?? '')
    else children.push(c?._type === 'span' ? { _type: 'span', text: String(c.text ?? ''), marks } : c)
  }
  let out = ''
  for (const c of children) {
    if (!c || typeof c !== 'object') continue
    if (c._type !== 'span') {
      const fn = opts.types?.[c._type] ?? (c._type === 'mention' ? defaultMention : undefined)
      out += fn ? String(fn(c, { ...ctx, inline: true }) ?? '') : ''
      continue
    }
    if (!c.text) continue
    let text
    if (c.marks.includes('code')) { const [lead, core, trail] = splitSpace(c.text); text = core ? `${lead}${codeSpan(core)}${trail}` : c.text }
    else text = escapeInline(c.text).replace(/\n/g, '  \n')
    for (const m of c.marks) if (!defs.has(m) && MD_DECORATORS[m]) text = wrap(text, MD_DECORATORS[m])
    for (const m of c.marks) {
      const def = defs.get(m)
      if (!def) continue
      const custom = opts.linkUrl ? opts.linkUrl(def) : undefined
      // `doc:<id>#<block>` names a document (the form agents write back); any other scheme is filtered.
      const href = typeof custom === 'string' && DOC_URL.test(custom) ? custom : markdownUrl(custom ?? def.href)
      if (href) text = wrap(text, '[', `](${href})`)
    }
    out += text
  }
  return escapeLineStarts(out.trim())
}

const DOC_URL = /^doc:[A-Za-z0-9_][A-Za-z0-9_.-]*(#[A-Za-z0-9_-]{1,64})?$/

/** A projected mention (`title`, `href`): a link, the title alone without a URL, nothing without a title. */
function defaultMention(node) {
  if (isPersonMention(node)) return escapeInline(`@${personName(node)}`) // TES-482 (N3)
  const title = typeof node.title === 'string' ? node.title : ''
  if (!title) return ''
  const url = markdownUrl(node.href)
  return url ? `[${escapeInline(title)}](${url})` : escapeInline(title)
}

/** TES-482 (N4): a synced block renders the original's blocks the query projected as `content` (nothing without them). */
function defaultSynced(node, ctx) {
  return Array.isArray(node?.content) && (ctx._depth ?? 0) < 3 ? ctx.toMarkdown(node.content) : ''
}

function defaultImage(node) {
  const alt = typeof node.alt === 'string' ? node.alt.trim() : ''
  const url = markdownUrl(node.url ?? node.asset?.url)
  if (url) return `![${escapeInline(alt)}](${url})`
  return alt ? `*${escapeInline(alt)}*` : ''
}

// TES-722: the built-in blocks of rich text. The server reads these forms back (dividers, callouts, toggles).
const MD_DIVIDERS = { dots: '* * *', space: '___' }
const MD_TONES = { info: 'INFO', note: 'NOTE', success: 'SUCCESS', warning: 'WARNING' }
const MD_DEFAULTS = {
  image: defaultImage,
  syncedBlock: defaultSynced,
  divider: (node) => MD_DIVIDERS[node?.style] ?? '---',
  // A GitHub-style alert (Obsidian callout): "> [!INFO]" then the plain text, one quoted line each.
  callout: (node) => {
    const text = typeof node?.text === 'string' ? node.text.trim() : ''
    return text ? [`> [!${MD_TONES[node.tone] ?? 'INFO'}]`, ...text.split('\n').map((l) => (l.trim() ? `> ${l.trimEnd()}` : '>'))].join('\n') : ''
  },
  toggle: (node, ctx) => {
    const title = typeof node?.title === 'string' ? node.title.trim() : ''
    const body = (ctx._depth ?? 0) < 3 ? ctx.toMarkdown(node?.body) : ''
    if (!title && !body) return ''
    return `<details>\n<summary>${escapeHTML(title)}</summary>\n\n${body ? `${body}\n\n` : ''}</details>`
  },
  // The headings of the text as nested links (the server writes the line [TOC] instead, which it reads back).
  tableOfContents: (_node, ctx) => {
    const hs = headingsOf(ctx.blocks)
    const top = Math.min(...hs.map((h) => h.level))
    return hs.map((h) => `${'   '.repeat(h.level - top)}- ${h.key ? `[${escapeInline(h.text)}](#${h.key})` : escapeInline(h.text)}`).join('\n')
  },
  file: (node) => {
    const a = node?.asset && typeof node.asset === 'object' ? node.asset : {}
    const url = markdownUrl(a.url)
    if (!url) return ''
    const name = [node.title, a.originalFilename, a.title].find((x) => typeof x === 'string' && x.trim()) ?? 'Download'
    const meta = fileMeta(a.mimeType, a.size)
    return `[${escapeInline(name)}](${url})${meta ? ` (${meta})` : ''}`
  },
  // TES-723: columns as HTML blocks with the Markdown inside (the server reads them back), equations between $$ lines,
  // a button as its link, a breadcrumb as its trail.
  columns: (node, ctx) => {
    const cols = Array.isArray(node?.columns) ? node.columns.filter((c) => c && typeof c === 'object') : []
    if (!cols.length || (ctx._depth ?? 0) >= 3) return ''
    return ['<div class="columns">', ...cols.map((c) => { const md = ctx.toMarkdown(c.body); return md ? `<div class="column">\n\n${md}\n\n</div>` : '<div class="column">\n</div>' }), '</div>'].join('\n')
  },
  equation: (node) => {
    const latex = typeof node?.latex === 'string' ? node.latex.trim() : ''
    return latex ? `$$\n${latex}\n$$` : ''
  },
  button: (node) => {
    const label = typeof node?.label === 'string' ? node.label.trim() : ''
    const url = markdownUrl(buttonHref(node))
    return label && url ? `[${escapeInline(label)}](${url})` : ''
  },
  breadcrumb: (node) => {
    const trail = (Array.isArray(node?.trail) ? node.trail : []).filter((t) => t && typeof t.title === 'string' && t.title.trim())
    const parts = trail.map((t) => { const url = markdownUrl(t.href); return url ? `[${escapeInline(t.title)}](${url})` : escapeInline(t.title) })
    if (typeof node?.current === 'string' && node.current.trim()) parts.push(escapeInline(node.current.trim()))
    return parts.join(' › ')
  },
}

/**
 * Portable Text to Markdown: paragraphs, headings h1–h6, blockquotes, nested bullet and numbered lists, the decorators
 * strong, em, code and strike-through (underline has no Markdown and stays plain), links (unsafe URLs keep the text
 * only) and inline objects. Options:
 *   types        `{ [_type]: (node, ctx) => string }` for block and inline objects; `ctx` has `toMarkdown`, `escape`
 *                and `inline` (true inside a paragraph). Wins over the defaults.
 *   unknownType  `(node, ctx) => string` for block objects without a serializer. Default: skipped (no output).
 *   linkUrl      `(markDef) => string | null` resolves annotations to URLs (internal links); default `markDef.href`.
 * Built-in defaults: `image` renders `![alt](url)` when the node has `url` or `asset.url`, else its alt text in italics;
 * `mention` renders `[title](href)` when the query projected them (the title alone without `href`, nothing without a title);
 * a person mention (`{ user }`) renders `@Name` (`name` when your app sets one, else `@Member`).
 * TES-722: to-do items are `- [ ] text` and `- [x] text`; `divider` is `---` (`* * *` dots, `___` space), `callout` a
 * GitHub-style alert (`> [!INFO]`, `[!NOTE]`, `[!SUCCESS]`, `[!WARNING]`), `toggle` a `<details>` element with its
 * body, `tableOfContents` the headings as nested links, `file` a link with its kind and size (with `asset->` projected).
 * TES-723: a toggle heading is `<details><summary><h2>Title</h2></summary>` around what it folds, `columns` a
 * `<div class="columns">` with a `<div class="column">` per column (Markdown inside), `equation` the LaTeX between `$$`
 * lines, `button` a link with its label, `breadcrumb` the projected trail joined by " › ".
 */
export function toMarkdown(value, opts = {}) {
  const given = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : []
  // TES-723: a toggle heading folds what follows it: <details><summary><h2>Title</h2></summary> … </details>.
  const blocks = foldToggleHeadings(given)
  const all = opts._all ?? given
  const depth = opts._depth ?? 0
  const ctx = { toMarkdown: (v) => toMarkdown(v, { ...opts, _depth: depth + 1, _all: all }), escape: escapeMarkdown, inline: false, _depth: depth }
  const parts = [] // { text, list }
  const counters = []
  let kinds = [] // list kind per open level
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue
    if (isBlock(b)) {
      const text = inlineMarkdown(b, opts, ctx)
      if (b.listItem) {
        const level = Math.max(1, Math.floor(Number(b.level) || 1))
        const kind = b.listItem === 'number' ? 'number' : b.listItem === 'todo' ? 'todo' : 'bullet'
        if (kinds[level - 1] !== kind) counters[level - 1] = 0
        counters.length = level
        kinds = kinds.slice(0, level)
        kinds[level - 1] = kind
        counters[level - 1] = (counters[level - 1] ?? 0) + 1
        // TES-722: a to-do item is a GitHub task list item: "- [ ] text", "- [x] text".
        const marker = kind === 'number' ? `${counters[level - 1]}.` : kind === 'todo' ? (b.checked === true ? '- [x]' : '- [ ]') : '-'
        const indent = '   '.repeat(level - 1)
        parts.push({ text: `${indent}${marker} ${text.replace(/\n/g, `\n${indent}${' '.repeat(marker.length + 1)}`)}`, list: true })
        continue
      }
      counters.length = 0
      kinds = []
      if (!text) continue
      const h = /^h([1-6])$/.exec(b.style ?? '')
      if (h) parts.push({ text: `${'#'.repeat(Number(h[1]))} ${text.replace(/ {2}\n/g, ' ')}` })
      else if (b.style === 'blockquote') parts.push({ text: `> ${text.replace(/\n/g, '\n> ')}` })
      else parts.push({ text })
      continue
    }
    counters.length = 0
    kinds = []
    if (b._type === 'toggleHeading' && !opts.types?.toggleHeading && isBlock(b.heading)) {
      const h = /^h([1-6])$/.exec(b.heading.style ?? '')?.[1] ?? '2'
      const title = inlineMarkdown(b.heading, opts, ctx).replace(/ {2}\n/g, ' ')
      const body = toMarkdown(b.body, { ...opts, _depth: depth, _all: all })
      parts.push({ text: `<details>\n<summary><h${h}>${title}</h${h}></summary>\n\n${body ? `${body}\n\n` : ''}</details>` })
      continue
    }
    const fn = opts.types?.[b._type] ?? MD_DEFAULTS[b._type] ?? opts.unknownType
    const md = fn ? String(fn(b, { ...ctx, blocks: all }) ?? '').trim() : ''
    if (md) parts.push({ text: md })
  }
  return parts.reduce((out, p, i) => (i === 0 ? p.text : `${out}${p.list && parts[i - 1].list ? '\n' : '\n\n'}${p.text}`), '')
}
