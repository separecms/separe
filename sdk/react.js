// TES-384 (0.40): React components for Separe values, with React as an optional peer dependency (no JSX, no hooks, so
// they render in React Server Components). `<Code>` renders a `code` field or Portable Text `code` block, the same
// markup as `codeToHTML(value, { lines: true })` from separe/portable-text-blocks: a <figure> with the filename, and
// <pre><code class="language-…"> with one <span class="line"> per line (`data-highlighted` on highlighted lines).
// Plug it into @portabletext/react as `components={{ types: { code: Code } }}`. TES-386: `<Video>` renders a `video` field.
// 2026-11-22: `blockComponents` and `<Sections>`, the registry websites use to render custom blocks and page-builder
// sections, including the ones a plugin ships with its types (a plugin's `next.js`: `export const components = {…}`).
import { createElement as h } from 'react'
import { codeLines, codeLanguage } from './portable-text-blocks.js'
import { resolveVideo } from './video.js'

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * A code snippet. Props: `value` (the code value), `className` (added to the <figure>), `lineNumbers` (sets
 * `data-line-numbers` on <pre> for your CSS), `renderLine(line, language)` (the content of each line, e.g. a
 * highlighter's tokens; the text by default) and `showLanguage` (the language in the caption when there is no filename).
 */
export function Code({ value, className, lineNumbers = false, renderLine, showLanguage = false }) {
  if (!isObj(value)) return null
  const lines = codeLines(value)
  if (!lines.length) return null
  const lang = codeLanguage(value)
  const filename = typeof value.filename === 'string' ? value.filename.trim() : ''
  const caption = filename || (showLanguage ? lang : '')
  const code = h('code', { className: lang ? `language-${lang}` : undefined },
    lines.map((line) => h('span', { key: line.number, className: 'line', 'data-line': line.number, 'data-highlighted': line.highlighted ? '' : undefined },
      renderLine ? renderLine(line, lang) : line.text, '\n')))
  const pre = h('pre', { 'data-language': lang || undefined, 'data-line-numbers': lineNumbers ? '' : undefined }, code)
  return h('figure', { className: className ? `separe-code ${className}` : 'separe-code', 'data-language': lang || undefined },
    caption ? h('figcaption', null, caption) : null, pre)
}

// TES-386 (0.40): `<Video>` renders a `video` field value: <video> with the poster, the source and the WebVTT <track>s,
// or a lazy <iframe> for YouTube and Vimeo, from resolveVideo() (separe/video). Server-component safe like `<Code>`.
// HLS and Mux streams play natively where the browser can (Safari, iOS); pass `hls` (the hls.js class) from a client
// component for the others: it attaches through a ref callback, keeps the player across re-renders and destroys it
// when the element goes away. TES-391: it also plugs into @portabletext/react as `components={{ types: { video: Video } }}`
// (the renderer's own props, isInline, index and renderNode, are not passed on to the element).
export function Video({ value, options, hls: Hls, className, style, isInline: _inline, index: _index, renderNode: _render, ...rest }) {
  const v = resolveVideo(value, options)
  if (!v) return null
  const ratio = v.aspectRatio ? { aspectRatio: String(v.aspectRatio) } : null
  if (v.kind === 'iframe') {
    return h('iframe', {
      src: v.src, title: v.title, className, style: { border: 0, width: '100%', ...(ratio ?? { aspectRatio: '16 / 9' }), ...style },
      loading: 'lazy', allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen', allowFullScreen: true, referrerPolicy: 'strict-origin-when-cross-origin', ...rest,
    })
  }
  const stream = v.type === 'application/x-mpegURL' && Hls ? v.src : null
  return h('video', {
    className, style: ratio ? { ...ratio, ...style } : style,
    poster: v.poster ?? undefined, width: v.width, height: v.height,
    controls: v.controls, autoPlay: v.autoplay, loop: v.loop, muted: v.muted, playsInline: v.playsInline,
    preload: v.autoplay ? 'auto' : 'metadata', 'aria-label': v.alt, crossOrigin: v.tracks.length ? 'anonymous' : undefined,
    ...(stream ? { ref: (el) => attachHls(el, stream, Hls) } : {}), ...rest,
  },
  // With hls.js attached, the element's src (a MediaSource) takes precedence over the <source>.
  h('source', { src: v.src, type: v.type }),
  ...v.tracks.map((t) => h('track', { key: `${t.kind}-${t.srclang}-${t.src}`, kind: t.kind, srcLang: t.srclang, label: t.label, src: t.src, default: t.default })))
}

const players = new WeakMap()
/** hls.js on a <video> (unless the browser plays HLS itself). Re-renders keep the player; it is destroyed once the element is gone. */
function attachHls(el, src, Hls) {
  if (!el) return undefined
  if (el.canPlayType('application/vnd.apple.mpegurl') || (typeof Hls.isSupported === 'function' && !Hls.isSupported())) return undefined
  const cur = players.get(el)
  if (cur?.src !== src) {
    cur?.player.destroy()
    const player = new Hls()
    player.loadSource(src)
    player.attachMedia(el)
    players.set(el, { src, player })
  }
  // React 19 calls this when the ref changes or the element unmounts; only a detached element loses its player.
  return () => queueMicrotask(() => { if (!el.isConnected) { players.get(el)?.player.destroy(); players.delete(el) } })
}

// ------------------------------------------------------------------------------------------------ blocks and sections

const isComponent = (c) => typeof c === 'function' || (isObj(c) && typeof c.$$typeof === 'symbol')

/**
 * One map of components by `_type` from component kits: a plugin's `components` export, your own map, or a kit with a
 * `components` key. Later kits win, so your own component replaces a plugin's. Entries that are not components (null,
 * undefined) remove a type. The map plugs into `<Sections components>` and into @portabletext/react as
 * `components={{ types: map }}`: every component gets `{ value }`.
 */
export function blockComponents(...kits) {
  const out = {}
  for (const kit of kits) {
    const map = isObj(kit) && isObj(kit.components) ? kit.components : kit
    if (!isObj(map)) continue
    for (const [type, c] of Object.entries(map)) {
      if (isComponent(c)) out[type] = c
      else if (c === null || c === undefined) delete out[type]
    }
  }
  return out
}

const at = (v) => (typeof v === 'string' && v ? Date.parse(v) : NaN)
/** Is a page-builder item visible now? The same rule as GROQ `separe::visible()`: not `_hidden`, inside its window. */
export function isVisibleItem(item, now = Date.now()) {
  if (!isObj(item)) return true
  if (item._hidden === true) return false
  const from = at(item._visibleFrom), until = at(item._visibleUntil)
  if (!Number.isNaN(from) && now < from) return false
  if (!Number.isNaN(until) && now >= until) return false
  return true
}

/**
 * Render a list of sections (a page-builder array) or blocks: each item with the component of its `_type`, keyed by
 * `_key`. An item without a component renders `fallback` (a component that gets `{ value }`; nothing by default).
 * Items that are hidden or outside their schedule are skipped (pass `all` to render them, e.g. in a preview); query
 * with `separe::visible(sections)` as well, so cached pages leave them out too. Extra props reach every component.
 */
export function Sections({ value, components, fallback, all = false, now, ...props }) {
  if (!Array.isArray(value) || !value.length) return null
  const map = isObj(components) ? components : {}
  const t = now === undefined ? Date.now() : typeof now === 'number' ? now : Date.parse(now)
  const items = all ? value : value.filter((item) => isVisibleItem(item, t))
  // An array of keyed elements (no Fragment import, so a createElement-only React stub or Preact works too).
  return items.map((item, index) => {
    const type = isObj(item) && typeof item._type === 'string' ? item._type : ''
    const C = Object.hasOwn(map, type) && isComponent(map[type]) ? map[type] : fallback
    if (!C) return null
    return h(C, { key: (isObj(item) && item._key) || `${type}-${index}`, value: item, index, ...props })
  })
}

// ------------------------------------------------------------------------------------------------ synced blocks

/**
 * TES-482 (N4): a synced block (`{ _type: "syncedBlock", content }`, `content` projected with `"content": @->body`):
 * `<div class="synced-block">` around what `children(blocks)` renders, usually your PortableText with the same
 * components. Nothing when `content` is null (a private or deleted original). With @portabletext/react:
 *   types: { syncedBlock: ({ value }) => <SyncedBlock value={value}>{(blocks) => <PortableText value={blocks} components={components} />}</SyncedBlock> }
 */
export function SyncedBlock({ value, children, className }) {
  if (!isObj(value) || !Array.isArray(value.content) || !value.content.length || typeof children !== 'function') return null
  return h('div', { className: className ? `synced-block ${className}` : 'synced-block', 'data-synced': typeof value._ref === 'string' ? value._ref : undefined }, children(value.content))
}
