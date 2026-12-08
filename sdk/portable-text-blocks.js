// TES-351 (0.30): Markdown and plain-HTML serializers for the article block types (gallery, code, table, embed; TES-391: video), for
// websites that do not use React and for Markdown output (llms.txt, AI bots). Dependency-free, like the rest of the SDK.
// Each serializer takes the block value and returns a string; the `*Serializers` maps plug into the Portable Text
// renderers' per-type option: `toHTML(blocks, { components: { types: htmlSerializers } })` and
// `toMarkdown(blocks, { types: markdownSerializers })` (separe/portable-text). A renderer's context passed as the second
// argument is ignored; bind image options with `withOptions`.

import { createImageUrlBuilder } from './image.js'
import { escapeHTML } from './portable-text.js'
import { embedProviderName } from './embed.js'
import { videoToHTML, videoToMarkdown } from './video.js' // TES-391: video blocks

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v) => (typeof v === 'string' ? v : '')

/** Allow http(s) and relative URLs only (javascript:, data: … become ''). */
function safeUrl(u) {
  const s = str(u).trim()
  const probe = s.replace(/[\u0000- \u007f]/g, '')
  if (/^https?:/i.test(probe) || /^\/(?!\/)/.test(probe)) return s
  return ''
}

/** The URL of one gallery image: `options.imageUrl`, else the image builder (`options.image`), else a dereferenced `asset.url`. */
export function blockImageUrl(image, options = {}, width = 1200) {
  if (!isObj(image)) return ''
  try {
    if (typeof options.imageUrl === 'function') return safeUrl(options.imageUrl(image, width))
    if (options.image) return safeUrl(createImageUrlBuilder(options.image).image(image).width(width).fit('max').auto('format').url())
  } catch { /* fall through */ }
  return safeUrl(isObj(image.asset) ? image.asset.url : image.url)
}

const images = (value) => (isObj(value) && Array.isArray(value.images) ? value.images.filter(isObj) : [])
const altOf = (img) => str(img.alt).trim()

// ---------------------------------------------------------------- Markdown

const mdText = (s) => str(s).replace(/([\\`*_[\]<>|])/g, '\\$1').replace(/\s*\n\s*/g, ' ').trim()
const mdUrl = (u) => u.replace(/[()\s]/g, (c) => encodeURIComponent(c))

/** A gallery as Markdown images (`![alt](url)`) with their captions in italics; images without a URL become their alt text. */
export function galleryToMarkdown(value, options = {}) {
  return images(value).map((img) => {
    const url = blockImageUrl(img, options)
    const alt = altOf(img)
    const line = url ? `![${mdText(alt)}](${mdUrl(url)})` : alt ? `*[Image: ${mdText(alt)}]*` : ''
    const caption = str(img.caption).trim()
    return [line, caption ? `*${mdText(caption)}*` : ''].filter(Boolean).join('\n')
  }).filter(Boolean).join('\n\n')
}

/** A code block as a fenced block with its language (the fence grows past any backticks inside the code). */
export function codeToMarkdown(value) {
  if (!isObj(value)) return ''
  const code = str(value.code).replace(/\s+$/, '')
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((m) => m.length))
  const fence = '`'.repeat(Math.max(3, longest + 1))
  const lang = str(value.language).replace(/[^\w#+.-]/g, '')
  const name = str(value.filename).trim()
  return `${name ? `\`${name.replace(/`/g, '')}\`\n\n` : ''}${fence}${lang}\n${code}\n${fence}`
}

const cellsOf = (row) => (isObj(row) && Array.isArray(row.cells) ? row.cells.map((c) => (typeof c === 'string' ? c : c == null ? '' : String(c))) : [])
const tableRows = (value) => (isObj(value) && Array.isArray(value.rows) ? value.rows.map(cellsOf).filter((r) => r.length) : [])

/** A table as a GitHub-flavoured Markdown table. Without a header row the first line of the Markdown table is left empty. */
export function tableToMarkdown(value) {
  const rows = tableRows(value)
  if (!rows.length) return ''
  const width = Math.max(...rows.map((r) => r.length))
  const pad = (r) => [...r, ...Array(width - r.length).fill('')]
  const cell = (c) => mdText(c) || ' '
  const line = (r) => `| ${pad(r).map(cell).join(' | ')} |`
  const header = value.headerRow ? rows[0] : Array(width).fill('')
  const body = value.headerRow ? rows.slice(1) : rows
  const out = [line(header), `| ${Array(width).fill('---').join(' | ')} |`, ...body.map(line)]
  const caption = str(value.caption).trim()
  return caption ? `${out.join('\n')}\n\n*${mdText(caption)}*` : out.join('\n')
}

/** An embed as a link with its title (and provider): `[Launch video (YouTube)](https://…)`. */
export function embedToMarkdown(value) {
  if (!isObj(value)) return ''
  const url = safeUrl(value.url)
  if (!url) return ''
  const title = str(value.title).trim() || url
  const provider = providerName(value)
  return `[${mdText(title)}${provider && provider.toLowerCase() !== title.toLowerCase() ? ` (${mdText(provider)})` : ''}](${mdUrl(url)})`
}

// ---------------------------------------------------------------- HTML

function providerName(value) {
  const p = str(value.provider).trim()
  if (p) return embedProviderName(p) // TES-388: the shared provider table (separe/embed)
  try { return new URL(str(value.url)).hostname.replace(/^www\./, '') } catch { return '' }
}

/**
 * A gallery as `<figure class="pt-gallery" data-display="grid|carousel">` with one `<figure>` per image (the caption in
 * `<figcaption>`); style the two displays with CSS (a grid, or a horizontally scrolling row with scroll snapping).
 */
export function galleryToHTML(value, options = {}) {
  const list = images(value)
  if (!list.length) return ''
  const display = value.display === 'carousel' ? 'carousel' : 'grid'
  const items = list.map((img) => {
    const url = blockImageUrl(img, options, options.width ?? 1200)
    if (!url) return ''
    const caption = str(img.caption).trim()
    return `<figure><img src="${escapeHTML(url)}" alt="${escapeHTML(altOf(img))}" loading="lazy" decoding="async"/>${caption ? `<figcaption>${escapeHTML(caption)}</figcaption>` : ''}</figure>`
  }).join('')
  return items ? `<div class="pt-gallery" data-display="${display}" data-count="${list.length}">${items}</div>` : ''
}

/** TES-384: a code value's language, safe for a class name (`language-…`); '' when none. */
export function codeLanguage(value) {
  return isObj(value) ? str(value.language).trim().replace(/[^\w#+.-]/g, '') : ''
}

/**
 * TES-384: the lines of a code value (a `code` field or Portable Text block) as `{ number, text, highlighted }`, with
 * trailing whitespace trimmed from the end of the code. The building block of `<Code>` (separe/react) and of
 * `codeToHTML(value, { lines: true })`; use it to render lines with your own markup or highlighter.
 */
export function codeLines(value) {
  if (!isObj(value)) return []
  const code = str(value.code).replace(/\s+$/, '')
  if (!code) return []
  const marked = new Set(Array.isArray(value.highlightedLines) ? value.highlightedLines.filter((n) => Number.isInteger(n) && n > 0) : [])
  return code.split('\n').map((text, i) => ({ number: i + 1, text, highlighted: marked.has(i + 1) }))
}

/**
 * A code block as `<pre><code class="language-…">` (escaped; highlight it on the website if you want), with an optional
 * filename. TES-384: `{ lines: true }` wraps each line in `<span class="line" data-line="n">` (`data-highlighted` on the
 * highlighted lines), so CSS can show line numbers and tint lines.
 */
export function codeToHTML(value, options = {}) {
  if (!isObj(value)) return ''
  const lang = codeLanguage(value)
  const name = str(value.filename).trim()
  const lines = Array.isArray(value.highlightedLines) ? value.highlightedLines.filter((n) => Number.isInteger(n) && n > 0) : []
  const body = isObj(options) && options.lines === true
    ? codeLines(value).map((l) => `<span class="line" data-line="${l.number}"${l.highlighted ? ' data-highlighted=""' : ''}>${escapeHTML(l.text)}\n</span>`).join('')
    : escapeHTML(str(value.code).replace(/\s+$/, ''))
  const code = `<pre${lines.length ? ` data-highlighted-lines="${lines.join(',')}"` : ''}><code${lang ? ` class="language-${lang}"` : ''}>${body}</code></pre>`
  return name ? `<figure class="pt-code"><figcaption>${escapeHTML(name)}</figcaption>${code}</figure>` : code
}

/** A table as `<table>` (the first row in `<thead>` with `headerRow`), with its caption. */
export function tableToHTML(value) {
  const rows = tableRows(value)
  if (!rows.length) return ''
  const width = Math.max(...rows.map((r) => r.length))
  const tr = (r, tag) => `<tr>${[...r, ...Array(width - r.length).fill('')].map((c) => `<${tag}${tag === 'th' ? ' scope="col"' : ''}>${escapeHTML(c)}</${tag}>`).join('')}</tr>`
  const caption = str(value.caption).trim()
  const head = value.headerRow ? `<thead>${tr(rows[0], 'th')}</thead>` : ''
  const body = (value.headerRow ? rows.slice(1) : rows).map((r) => tr(r, 'td')).join('')
  return `<table>${caption ? `<caption>${escapeHTML(caption)}</caption>` : ''}${head}<tbody>${body}</tbody></table>`
}

/**
 * An embed as a link card (thumbnail, title, provider). The provider's player HTML (`value.html`) is untrusted and is
 * never inserted; build a player from `url` and `provider` yourself when you want one.
 */
export function embedToHTML(value) {
  if (!isObj(value)) return ''
  const url = safeUrl(value.url)
  if (!url) return ''
  const title = str(value.title).trim() || url
  const thumb = safeUrl(value.thumbnailUrl)
  const provider = providerName(value)
  return `<figure class="pt-embed"${provider ? ` data-provider="${escapeHTML(str(value.provider) || provider)}"` : ''}><a href="${escapeHTML(url)}" rel="noopener noreferrer">${thumb ? `<img src="${escapeHTML(thumb)}" alt="" loading="lazy"/>` : ''}<span>${escapeHTML(title)}</span></a>${provider ? `<figcaption>${escapeHTML(provider)}</figcaption>` : ''}</figure>`
}

// ---------------------------------------------------------------- video (TES-391)

/** Serializer options only: toMarkdown passes its render context (`toMarkdown`, `escape`) as the second argument. */
const optionsOf = (o) => (isObj(o) && typeof o.toMarkdown !== 'function' ? o : {})

/**
 * TES-391: a `video` block (the video field type) as HTML: `<video>` with its source, poster and `<track>`s, or a
 * lazy `<iframe>` for YouTube and Vimeo, in a `<figure class="pt-video">` with the description as caption. Uploaded
 * files resolve from a dereferenced asset (`_type == "video" => { asset->, tracks[]{..., asset->} }`) or from
 * `{ apiHost | baseUrl, projectId, dataset }`; the poster uses the image builder with `image`. '' without a source.
 */
export function videoBlockToHTML(value, options = {}) {
  const player = videoToHTML(value, optionsOf(options))
  if (!player) return ''
  const caption = isObj(value) ? str(value.description).trim() : ''
  return `<figure class="pt-video">${player}${caption ? `<figcaption>${escapeHTML(caption)}</figcaption>` : ''}</figure>`
}

/** TES-391: a `video` block as a Markdown link (`[alt text](url)`; YouTube and Vimeo link the page); '' without a source. */
export function videoBlockToMarkdown(value, options = {}) {
  return videoToMarkdown(value, optionsOf(options))
}

// ---------------------------------------------------------------- maps

/** Bind serializer options (image URLs) once: `toHTML(body, { components: { types: withOptions(htmlSerializers, { image: client }) } })`. */
export function withOptions(serializers, options) {
  return Object.fromEntries(Object.entries(serializers).map(([k, fn]) => [k, (value) => fn(value, options)]))
}

/** Per-type Markdown serializers for the article block types, keyed by `_type`. */
export const markdownSerializers = { gallery: galleryToMarkdown, code: codeToMarkdown, table: tableToMarkdown, embed: embedToMarkdown, video: videoBlockToMarkdown }
/** Per-type HTML serializers for the article block types, keyed by `_type` (for `toHTML`'s `components.types`). */
export const htmlSerializers = { gallery: galleryToHTML, code: codeToHTML, table: tableToHTML, embed: embedToHTML, video: videoBlockToHTML }
