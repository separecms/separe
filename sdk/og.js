// 0.44 (TES-414): share card templates for Share images (the SEO plugin). Dependency-free; it runs in Node, the
// browser and the server, which uses the same checks and the same binding code (plugins/seo/cards/render.js).
//
// A template is data, not code: a tree of elements in Satori's input shape ({ type, props: { style, children } })
// with bindings. The server never runs template code, so a template deployed with the schema cannot fetch URLs, read
// files or loop. Developers write it with h() or JSX (`/** @jsxImportSource separe/og */`); components run here, when
// the template is defined.
//
//   strings     "{{title}}", "{{theme.accent}}", "Blog · {{site.name}}"     interpolated card values
//   elements    $if: "image", $unless: "image"                               render only when the value is (not) empty
//   sizes       { $fit: "title", steps: [[0, 72], [40, 60], [80, 48]] }      the last step whose length ≤ the value's length
//   colours     "{{theme.onAccent}}"                                       the text colour to use on the accent colour
//   images      src: "{{image}}" | "{{logo}}"                                only from bindings, never a URL
//
// A template can also be a layout: blocks in rows (what the Studio's builder saves), which ogLayoutRoot() turns into
// such a tree. One tree, one set of checks and one renderer for both.
//
// Docs: docs/guides/share-images.md, docs/reference/share-images.md.

/** The values a template can bind. `theme.*` are the theme tokens. */
export const OG_VALUES = ['title', 'subtitle', 'eyebrow', 'image', 'logo', 'alt', 'date', 'author', 'site.name', 'site.host', 'type.title']
/** Theme tokens: colours, fonts and images. Code (the template, the type) wins over the Studio. */
export const OG_THEME_KEYS = ['background', 'text', 'muted', 'accent', 'fallbackBackground', 'headingFont', 'bodyFont', 'logo', 'fallbackImage']
const COLOR_KEYS = new Set(['background', 'text', 'muted', 'accent', 'fallbackBackground'])
const FONT_KEYS = new Set(['headingFont', 'bodyFont'])
const IMAGE_KEYS = new Set(['logo', 'fallbackImage'])
/** What a template can bind. `theme.onAccent` is no token: it is the text colour that can be read on the accent colour. */
export const OG_BINDINGS = [...OG_VALUES, ...OG_THEME_KEYS.map((k) => `theme.${k}`), 'theme.onAccent']
/** Elements a template may use (Satori renders them; images only from bindings). */
export const OG_ELEMENTS = ['div', 'span', 'p', 'img']
/** The default card size: what Facebook, LinkedIn, X and Slack expect. */
export const OG_SIZE = { width: 1200, height: 630 }
export const OG_LIMITS = { nodes: 300, depth: 16, bytes: 64 * 1024 }

const NAME = /^[a-z][a-zA-Z0-9-]{0,47}$/
const BINDING = /\{\{\s*([a-zA-Z.]+|field\.[a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g
/** `field.<name>`: a public top-level field of the document. A type without that field shows nothing there. */
const FIELD = /^field\.[a-zA-Z][a-zA-Z0-9_]{0,63}$/
const isBinding = (name) => typeof name === 'string' && (OG_BINDINGS.includes(name) || FIELD.test(name))
const IMAGE_SRC = /^\{\{\s*(image|logo|theme\.logo|theme\.fallbackImage)\s*\}\}$/
const COLOR = /^(#[0-9a-fA-F]{3,8}|(rgb|rgba|hsl|hsla)\([0-9.,%\s/-]+\)|[a-zA-Z]{3,20})$/
const ASSET_ID = /^(image|file)-[a-zA-Z0-9-]{8,200}$/
const FONT_NAME = /^[A-Za-z0-9][A-Za-z0-9 -]{0,47}$/
const PROP_KEYS = new Set(['style', 'children', 'src', 'width', 'height', 'alt', '$if', '$unless'])
const TYPE_OPTION_KEYS = new Set(['template', 'title', 'subtitle', 'eyebrow', 'image', 'alt', 'theme', 'prefer'])
const TEMPLATE_KEYS = new Set(['name', 'title', 'description', 'size', 'format', 'theme', 'root', 'layout', '_og'])

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const fail = (m) => { throw new Error(m) }

// ------------------------------------------------------------------------------------------------ building

/** A fragment: its children are spliced into the parent. */
export const Fragment = Symbol.for('separe.og.fragment')

function flatten(children, out = []) {
  for (const c of Array.isArray(children) ? children : [children]) {
    if (c === null || c === undefined || c === false || c === true) continue
    if (Array.isArray(c)) flatten(c, out)
    else if (isObj(c) && c.type === Fragment) flatten(c.props?.children, out)
    else out.push(typeof c === 'number' ? String(c) : c)
  }
  return out
}

/**
 * An element: `h('div', { style }, ...children)`. A function type is a component and runs now, with its props. The
 * result is plain data: `{ type, props: { ...props, children } }`.
 */
export function h(type, props, ...children) {
  const p = { ...(props ?? {}) }
  const kids = flatten(children.length ? children : p.children)
  if (typeof type === 'function') return type({ ...p, children: kids.length === 1 ? kids[0] : kids })
  if (type === Fragment) return { type: Fragment, props: { children: kids } }
  delete p.key
  delete p.children
  return { type, props: { ...p, ...(kids.length ? { children: kids.length === 1 ? kids[0] : kids } : {}) } }
}

/** `{{name}}`: a card value inside a string, a style or an image `src`. */
export const slot = (name) => `{{${name}}}`
/** A size that depends on a value's length: `fit('title', [[0, 72], [40, 60], [80, 48]])`. */
export const fit = (value, steps) => ({ $fit: value, steps })

// ------------------------------------------------------------------------------------------------ checks

function bindingsIn(s) { return [...String(s).matchAll(BINDING)].map((m) => m[1]) }

function checkString(s, path, issues) {
  for (const b of bindingsIn(s)) if (!isBinding(b)) issues.push({ path, message: `Unknown value {{${b}}}. Use ${OG_VALUES.join(', ')}, field.<name> or theme.<${OG_THEME_KEYS.join('|')}>` })
}

function checkFit(v, path, issues) {
  if (!isBinding(v.$fit)) issues.push({ path: `${path}.$fit`, message: `$fit names a value: ${OG_VALUES.join(', ')}` })
  const steps = v.steps
  if (!Array.isArray(steps) || !steps.length || steps.length > 12 || steps.some((s) => !Array.isArray(s) || s.length !== 2 || !s.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 2000))) {
    issues.push({ path: `${path}.steps`, message: 'steps is a list of [minimum length, size] pairs, e.g. [[0, 72], [40, 60], [80, 48]]' })
  }
  for (const k of Object.keys(v)) if (k !== '$fit' && k !== 'steps') issues.push({ path: `${path}.${k}`, message: `Unknown key "${k}" in $fit (use $fit and steps)` })
}

function checkNode(node, path, issues, state, depth) {
  if (++state.nodes > OG_LIMITS.nodes) { if (!state.tooMany) issues.push({ path, message: `A template has at most ${OG_LIMITS.nodes} elements and texts` }); state.tooMany = true; return }
  if (depth > OG_LIMITS.depth) return issues.push({ path, message: `Elements nest at most ${OG_LIMITS.depth} deep` })
  if (typeof node === 'string') return checkString(node, path, issues)
  if (typeof node === 'number') return
  if (!isObj(node)) return issues.push({ path, message: 'An element is { type, props } (build it with h() or JSX) or a string' })
  if (!OG_ELEMENTS.includes(node.type)) return issues.push({ path: `${path}.type`, message: `Element type ${JSON.stringify(typeof node.type === 'symbol' ? 'Fragment' : node.type)} is not supported; use ${OG_ELEMENTS.join(', ')}` })
  const props = node.props ?? {}
  if (!isObj(props)) return issues.push({ path: `${path}.props`, message: 'props must be an object' })
  for (const k of Object.keys(props)) if (!PROP_KEYS.has(k)) issues.push({ path: `${path}.props.${k}`, message: `Unknown prop "${k}" (use ${[...PROP_KEYS].join(', ')})` })
  for (const k of ['$if', '$unless']) if (props[k] !== undefined && !isBinding(props[k])) issues.push({ path: `${path}.props.${k}`, message: `${k} names a value: ${OG_VALUES.join(', ')} or theme.<token>` })
  for (const k of ['width', 'height']) if (props[k] !== undefined && !(typeof props[k] === 'number' && props[k] > 0 && props[k] <= 4000)) issues.push({ path: `${path}.props.${k}`, message: `${k} must be a number of pixels` })
  if (node.type === 'img') {
    if (typeof props.src !== 'string' || !IMAGE_SRC.test(props.src)) issues.push({ path: `${path}.props.src`, message: 'An image src is a binding: "{{image}}", "{{logo}}", "{{theme.logo}}" or "{{theme.fallbackImage}}" (templates never load URLs)' })
    if (props.children !== undefined) issues.push({ path: `${path}.props.children`, message: 'An img has no children' })
  } else if (props.src !== undefined) issues.push({ path: `${path}.props.src`, message: 'Only img elements take src' })
  if (props.style !== undefined) {
    if (!isObj(props.style)) issues.push({ path: `${path}.props.style`, message: 'style is an object of CSS properties in camelCase' })
    else for (const [k, v] of Object.entries(props.style)) {
      const p = `${path}.props.style.${k}`
      if (!/^[a-zA-Z]{1,40}$/.test(k)) issues.push({ path: p, message: 'Style properties are camelCase names (fontSize, backgroundColor)' })
      else if (typeof v === 'number') { if (!Number.isFinite(v)) issues.push({ path: p, message: 'Not a finite number' }) }
      else if (typeof v === 'string') {
        if (v.length > 400) issues.push({ path: p, message: 'Style values are at most 400 characters' })
        if (/url\s*\(/i.test(v)) issues.push({ path: p, message: 'url() is not allowed in templates; use an img element with src "{{image}}"' })
        // TES-605 (review): nor anything else that loads a resource or could spell one (a CSS escape).
        else if (/image-set\s*\(/i.test(v) || v.includes('\\')) issues.push({ path: p, message: 'image-set() and CSS escapes (a backslash) are not allowed in template styles' })
        checkString(v, p, issues)
      } else if (isObj(v) && '$fit' in v) checkFit(v, p, issues)
      else issues.push({ path: p, message: 'A style value is a string, a number or { $fit, steps }' })
    }
  }
  const kids = props.children === undefined ? [] : Array.isArray(props.children) ? props.children : [props.children]
  kids.forEach((c, i) => checkNode(c, `${path}.props.children${Array.isArray(props.children) ? `[${i}]` : ''}`, issues, state, depth + 1))
}

/** Problems with a theme (partial): `[{ path, message }]`, paths relative to the theme. */
export function checkOgTheme(theme) {
  const issues = []
  if (theme === undefined) return issues
  if (!isObj(theme)) return [{ path: '', message: `theme is an object of ${OG_THEME_KEYS.join(', ')}` }]
  for (const [k, v] of Object.entries(theme)) {
    if (!OG_THEME_KEYS.includes(k)) { issues.push({ path: k, message: `Unknown theme key "${k}" (use ${OG_THEME_KEYS.join(', ')})` }); continue }
    if (v === null || v === undefined) continue
    if (COLOR_KEYS.has(k) && (typeof v !== 'string' || !COLOR.test(v.trim()))) issues.push({ path: k, message: `${k} is a CSS colour, e.g. "#2b3fd8" or "rgb(43 63 216)"` })
    if (FONT_KEYS.has(k) && (typeof v !== 'string' || !(FONT_NAME.test(v) || ASSET_ID.test(v)))) issues.push({ path: k, message: `${k} is a font family that ships with the plugin (Inter, Funnel Display, Source Serif 4) or the id of a font file in the media library (file-…)` })
    if (IMAGE_KEYS.has(k) && (typeof v !== 'string' || !/^image-/.test(v) || !ASSET_ID.test(v))) issues.push({ path: k, message: `${k} is the id of an image in the media library (image-…)` })
  }
  return issues
}

// ------------------------------------------------------------------------------------------------ layouts

/** The blocks of a layout: what each one shows, and whether it stands in a row (top, bottom), in the middle or both. */
export const OG_BLOCKS = ['logo', 'siteName', 'eyebrow', 'title', 'subtitle', 'author', 'date', 'siteAddress', 'field', 'text', 'line']
export const OG_LAYOUT_LIMITS = { row: 3, middle: 6, text: 80, affix: 20, titleLines: 5, subtitleLines: 4 }
const PLACES = ['right', 'left', 'behind', 'none']
const BLOCK_KEYS = { title: ['size', 'lines'], subtitle: ['lines'], field: ['field', 'before', 'after'], text: ['text'] }
const MIDDLE_ONLY = new Set(['title', 'subtitle'])
const FIELD_NAME = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/

const oneOf = (list) => list.map((x) => `"${x}"`).join(', ')
/** Text a layout says itself: one plain line. A binding in it would show what no block of the layout says it shows. */
function checkLayoutText(v, max, path, issues, { empty = false } = {}) {
  if (typeof v !== 'string' || (!empty && !v.trim()) || v.length > max || /[\u0000-\u001f]/.test(v)) return issues.push({ path, message: `One line of text, at most ${max} characters` })
  if (/\{\{|\}\}/.test(v)) issues.push({ path, message: 'Text cannot hold {{values}}: add a block that shows the value' })
}

function checkBlock(b, area, path, issues) {
  if (!isObj(b)) return issues.push({ path, message: 'A block is an object: { "block": "title" }' })
  if (!OG_BLOCKS.includes(b.block)) return issues.push({ path: `${path}.block`, message: `Unknown block ${JSON.stringify(b.block)?.slice(0, 60)}. Blocks: ${OG_BLOCKS.join(', ')}` })
  if (area !== 'middle' && MIDDLE_ONLY.has(b.block)) issues.push({ path, message: `The ${b.block} goes in "middle": a row at the top or bottom has one line` })
  const keys = BLOCK_KEYS[b.block] ?? []
  for (const k of Object.keys(b)) if (k !== 'block' && !keys.includes(k)) issues.push({ path: `${path}.${k}`, message: `Unknown key "${k}" in a ${b.block} block${keys.length ? ` (use ${keys.join(', ')})` : ''}` })
  if (b.block === 'title' && b.size !== undefined && !['s', 'm', 'l'].includes(b.size)) issues.push({ path: `${path}.size`, message: 'size is "s", "m" or "l"' })
  if (b.lines !== undefined && keys.includes('lines')) {
    const max = b.block === 'title' ? OG_LAYOUT_LIMITS.titleLines : OG_LAYOUT_LIMITS.subtitleLines
    if (!Number.isInteger(b.lines) || b.lines < 1 || b.lines > max) issues.push({ path: `${path}.lines`, message: `lines is a whole number from 1 to ${max}` })
  }
  if (b.block === 'text') checkLayoutText(b.text, OG_LAYOUT_LIMITS.text, `${path}.text`, issues)
  if (b.block === 'field') {
    if (typeof b.field !== 'string' || !FIELD_NAME.test(b.field)) issues.push({ path: `${path}.field`, message: 'field is the name of a field of the document type, e.g. "price"' })
    for (const k of ['before', 'after']) if (b[k] !== undefined) checkLayoutText(b[k], OG_LAYOUT_LIMITS.affix, `${path}.${k}`, issues, { empty: true })
  }
}

/** Problems with a layout: `[{ path, message }]`, paths relative to the layout. */
export function checkOgLayout(layout) {
  if (!isObj(layout)) return [{ path: '', message: 'layout is { image, ground, top, middle, bottom }' }]
  const issues = []
  for (const k of Object.keys(layout)) if (!['image', 'ground', 'top', 'middle', 'bottom'].includes(k)) issues.push({ path: k, message: `Unknown key "${k}" (use image, ground, top, middle, bottom)` })
  const { image, ground } = layout
  if (image !== undefined) {
    if (!isObj(image)) issues.push({ path: 'image', message: 'image is { place, size }' })
    else {
      for (const k of Object.keys(image)) if (k !== 'place' && k !== 'size') issues.push({ path: `image.${k}`, message: `Unknown key "${k}" (use place, size)` })
      if (!PLACES.includes(image.place)) issues.push({ path: 'image.place', message: `place is ${oneOf(PLACES)}` })
      if (image.size !== undefined && image.size !== 'third' && image.size !== 'half') issues.push({ path: 'image.size', message: 'size is "third" or "half" (of the card\'s width)' })
    }
  }
  if (ground !== undefined && ground !== 'background' && ground !== 'accent') issues.push({ path: 'ground', message: 'ground is "background" or "accent"' })
  let blocks = 0
  for (const area of ['top', 'middle', 'bottom']) {
    const list = layout[area]
    if (list === undefined) continue
    if (!Array.isArray(list)) { issues.push({ path: area, message: `${area} is a list of blocks` }); continue }
    const max = area === 'middle' ? OG_LAYOUT_LIMITS.middle : OG_LAYOUT_LIMITS.row
    if (list.length > max) { issues.push({ path: area, message: `At most ${max} blocks fit in "${area}"` }); continue }
    list.forEach((b, i) => checkBlock(b, area, `${area}[${i}]`, issues))
    blocks += list.length
  }
  if (!blocks && !issues.length) issues.push({ path: '', message: 'Add at least one block, e.g. "middle": [{ "block": "title" }]' })
  for (const one of ['title', 'subtitle']) if ((Array.isArray(layout.middle) ? layout.middle : []).filter((b) => b?.block === one).length > 1) issues.push({ path: 'middle', message: `The ${one} stands on a card once` })
  return issues
}

/** Sizes of the title, by its length, for each width of the text. */
const TITLE_SIZES = {
  full: { from: [0, 36, 64, 96], s: [54, 46, 40, 34], m: [68, 58, 48, 40], l: [84, 72, 58, 46] },
  third: { from: [0, 32, 58, 92], s: [48, 42, 36, 32], m: [62, 53, 45, 37], l: [76, 64, 52, 42] },
  half: { from: [0, 28, 52, 88], s: [44, 38, 32, 28], m: [56, 48, 40, 34], l: [66, 55, 45, 36] },
}
const CARD = { width: 1200, height: 630, pad: 64, row: 48, gap: 32 }
/** The height each block of the middle takes, its margin included; the title gets what the others leave. */
const HEIGHTS = { logo: 84, siteName: 50, eyebrow: 44, author: 50, date: 50, siteAddress: 50, field: 62, text: 50, line: 34 }

/** In a row: one line, cut with an ellipsis when the row is full. */
const inRow = { display: 'block', flexShrink: 1, minWidth: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
const clamped = (lines) => ({ display: 'block', lineClamp: lines, overflowWrap: 'anywhere' })

/** One block. `colour` has the text colours of the ground it stands on; `row`: it stands in the top or bottom row. */
function blockNode(b, colour, { row, width, titleRoom }) {
  const body = { fontFamily: '{{theme.bodyFont}}', letterSpacing: 0 }
  const line = (value, text, style) => h('div', { ...(value ? { $if: value } : {}), style: { ...body, ...(row ? inRow : clamped(1)), fontSize: 24, fontWeight: 400, lineHeight: 1.3, color: colour.muted, ...(row ? {} : { width: '100%', marginTop: 18 }), ...style } }, text)
  switch (b.block) {
    case 'logo': return h('img', { src: '{{logo}}', $if: 'logo', height: row ? CARD.row : 64, style: { height: row ? CARD.row : 64, maxWidth: 240, objectFit: 'contain', flexShrink: 0, ...(row ? {} : { marginBottom: 20, alignSelf: 'flex-start' }) } })
    case 'siteName': return line('site.name', '{{site.name}}', { fontFamily: '{{theme.headingFont}}', fontSize: 28, fontWeight: 700, color: colour.text })
    case 'eyebrow': return line('eyebrow', '{{eyebrow}}', { fontSize: 22, fontWeight: 700, color: colour.accent, letterSpacing: 1.5, textTransform: 'uppercase', ...(row ? {} : { marginTop: 0, marginBottom: 14 }) })
    case 'title': {
      const { from, ...sizes } = TITLE_SIZES[width]
      const size = sizes[b.size ?? 'm']
      const steps = from.map((n, i) => [n, size[i]])
      const lines = from.map((n, i) => [n, Math.max(1, Math.min(b.lines ?? 3, Math.floor(titleRoom / (size[i] * 1.1))))])
      return h('div', { style: { display: 'block', width: '100%', fontFamily: '{{theme.headingFont}}', fontSize: fit('title', steps), fontWeight: 700, lineHeight: 1.1, letterSpacing: -1, color: colour.text, lineClamp: fit('title', lines), overflowWrap: 'anywhere' } }, '{{title}}')
    }
    case 'subtitle': return line('subtitle', '{{subtitle}}', { ...clamped(b.lines ?? 2), fontSize: 26, lineHeight: 1.4 })
    case 'author': return line('author', '{{author}}', { color: colour.text, fontWeight: 700 })
    case 'date': return line('date', '{{date}}', row ? { flexShrink: 0 } : {})
    case 'siteAddress': return line('site.host', '{{site.host}}', {})
    case 'field': return line(`field.${b.field}`, `${b.before ?? ''}{{field.${b.field}}}${b.after ?? ''}`, row ? { color: colour.text, fontWeight: 700 } : { fontSize: 34, fontWeight: 700, color: colour.text })
    case 'text': return line(null, b.text, {})
    default: return h('div', { style: { width: 48, height: 6, borderRadius: 3, backgroundColor: colour.accent, flexShrink: 0, ...(row ? {} : { marginTop: 14, marginBottom: 14 }) } })
  }
}

/** The blocks of a row, side by side from edge to edge. A logo and a line stand with the block after them. */
function rowNode(blocks, colour, opts) {
  if (!blocks.length) return null
  const items = []
  let held = []
  blocks.forEach((b, i) => {
    held.push(blockNode(b, colour, { ...opts, row: true }))
    if ((b.block === 'logo' || b.block === 'line') && i < blocks.length - 1) return
    items.push(held.length === 1 ? held[0] : h('div', { style: { flexShrink: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 16 } }, held))
    held = []
  })
  return h('div', { style: { display: 'flex', width: '100%', height: CARD.row, alignItems: 'center', justifyContent: 'space-between', gap: 32, flexShrink: 0 } }, items)
}

/** The text of the card, from the top row to the bottom row, in a column of `width` (full, third or half has the picture). */
function textColumn(layout, colour, { width, style, justify = 'center', $if, $unless }) {
  const { top = [], middle = [], bottom = [] } = layout
  const rows = [top, bottom].filter((r) => r.length).length
  const taken = middle.reduce((sum, b) => sum + (b.block === 'subtitle' ? 18 + (b.lines ?? 2) * 37 : HEIGHTS[b.block] ?? 0), 0)
  const opts = { width, titleRoom: CARD.height - 2 * CARD.pad - rows * (CARD.row + CARD.gap / 2) - taken }
  return h('div', { ...($if ? { $if } : {}), ...($unless ? { $unless } : {}), style: { display: 'flex', flexDirection: 'column', height: CARD.height, padding: CARD.pad, ...style } },
    rowNode(top, colour, opts),
    h('div', { style: { display: 'flex', flexDirection: 'column', flexGrow: 1, flexShrink: 1, justifyContent: justify, width: '100%', overflow: 'hidden', ...(justify === 'flex-end' && bottom.length ? { paddingBottom: 20 } : {}) } }, middle.map((b) => blockNode(b, colour, { ...opts, row: false }))),
    rowNode(bottom, colour, opts))
}

/**
 * The tree of a layout. Text on the accent colour takes the colour that can be read on it, text on a picture is white
 * on a dark fade, and a page without a picture gives its room to the text.
 */
export function ogLayoutRoot(layout) {
  const { place = 'none', size = 'third' } = layout.image ?? {}
  const accent = layout.ground === 'accent'
  const ground = accent ? '{{theme.accent}}' : '{{theme.background}}'
  const on = accent ? { text: '{{theme.onAccent}}', muted: '{{theme.onAccent}}', accent: '{{theme.onAccent}}' } : { text: '{{theme.text}}', muted: '{{theme.muted}}', accent: '{{theme.accent}}' }
  const { width: W, height: H, pad } = CARD
  const plain = (cond) => textColumn(layout, on, { width: 'full', $unless: cond, style: { width: W } })
  const root = (...kids) => h('div', { style: { display: 'flex', width: W, height: H, backgroundColor: ground, color: on.text, fontFamily: '{{theme.bodyFont}}' } }, kids)
  if (place === 'none') return root(plain())
  if (place === 'behind') {
    const white = { text: '#ffffff', muted: '#ffffff', accent: '#ffffff' }
    return root(
      h('img', { src: '{{image}}', width: W, height: H, style: { position: 'absolute', top: 0, left: 0, width: W, height: H, objectFit: 'cover' } }),
      textColumn(layout, white, { width: 'full', $if: 'image', justify: 'flex-end', style: { width: W, backgroundColor: 'rgba(10,10,14,0.45)', backgroundImage: 'linear-gradient(to top, rgba(10,10,14,0.75) 0%, rgba(10,10,14,0.4) 55%, rgba(10,10,14,0) 100%)' } }),
      plain('image'))
  }
  const w = size === 'half' ? W / 2 : W / 3
  const side = place === 'left' ? { left: 0 } : { right: 0 }
  return root(
    h('div', { $if: 'image', style: { display: 'flex', position: 'absolute', top: 0, ...side, width: w, height: H, backgroundColor: '{{theme.fallbackBackground}}' } },
      h('img', { src: '{{image}}', width: w, height: H, style: { width: w, height: H, objectFit: 'cover' } })),
    textColumn(layout, on, { width: size, $if: 'image', style: { width: W - w, ...(place === 'left' ? { marginLeft: w, paddingLeft: pad - 8 } : { paddingRight: pad - 8 }) } }),
    plain('image'))
}

/** The tree a template draws: its own `root`, or the one its `layout` stands for. */
export const ogTemplateRoot = (def) => def?.root ?? (isObj(def?.layout) ? ogLayoutRoot(def.layout) : undefined)

/** The values a tree binds, by name (`title`, `field.price`, `theme.accent`), in its text, its styles and its conditions. */
export function ogValuesIn(root, out = new Set()) {
  if (typeof root === 'string') for (const b of bindingsIn(root)) out.add(b)
  else if (Array.isArray(root)) for (const x of root) ogValuesIn(x, out)
  else if (isObj(root)) for (const [k, v] of Object.entries(root)) { if (k === '$if' || k === '$unless' || k === '$fit') out.add(v); else ogValuesIn(v, out) }
  return out
}

// ------------------------------------------------------------------------------------------------ templates

/** Problems with a template definition: `[{ path, message }]` (empty when it is valid). */
export function checkOgTemplate(def) {
  if (!isObj(def)) return [{ path: '', message: 'A template is an object: defineOgTemplate({ name, root }) or ({ name, layout })' }]
  const issues = []
  for (const k of Object.keys(def)) if (!TEMPLATE_KEYS.has(k)) issues.push({ path: k, message: `Unknown template key "${k}" (use name, title, description, size, format, theme, and root or layout)` })
  if (typeof def.name !== 'string' || !NAME.test(def.name)) issues.push({ path: 'name', message: 'name must match ^[a-z][a-zA-Z0-9-]{0,47}$, e.g. "article"' })
  for (const k of ['title', 'description']) if (def[k] !== undefined && (typeof def[k] !== 'string' || def[k].length > 300)) issues.push({ path: k, message: `${k} is a string of at most 300 characters` })
  if (def.size !== undefined) {
    const s = def.size
    if (!isObj(s) || !Number.isInteger(s.width) || !Number.isInteger(s.height) || s.width < 200 || s.width > 2400 || s.height < 100 || s.height > 2400) issues.push({ path: 'size', message: 'size is { width, height } in whole pixels, 200–2400 wide and 100–2400 high (default 1200 × 630)' })
  }
  if (def.format !== undefined && def.format !== 'jpeg' && def.format !== 'png') issues.push({ path: 'format', message: 'format is "jpeg" (default, about 5× smaller) or "png"' })
  issues.push(...checkOgTheme(def.theme).map((i) => ({ ...i, path: i.path ? `theme.${i.path}` : 'theme' })))
  if (def.layout !== undefined) {
    if (def.root !== undefined) issues.push({ path: 'layout', message: 'A template has a root (elements) or a layout (blocks), not both' })
    if (def.size !== undefined) issues.push({ path: 'size', message: 'A layout is drawn at 1200 × 630; use a root for another size' })
    issues.push(...checkOgLayout(def.layout).map((i) => ({ ...i, path: i.path ? `layout.${i.path}` : 'layout' })))
  } else if (def.root === undefined) issues.push({ path: 'root', message: 'root is the card: one element, built with h() or JSX (or layout: a list of blocks)' })
  else if (!isObj(def.root)) issues.push({ path: 'root', message: 'root is one element ({ type, props })' })
  else {
    let size = 0
    try { size = JSON.stringify(def.root).length } catch { size = Infinity }
    if (size > OG_LIMITS.bytes) issues.push({ path: 'root', message: `The template is ${Math.round(size / 1024)} KB; at most ${OG_LIMITS.bytes / 1024} KB` })
    else checkNode(def.root, 'root', issues, { nodes: 0 }, 1)
  }
  return issues
}

/**
 * Problems with a type's `options.og`: `[{ path, message }]`, paths relative to `og`. `checkExpression(expr)` returns
 * a GROQ-lite parse error or null (the server passes its parser; without it, expressions are only checked for type).
 */
export function checkOgTypeOptions(value, { checkExpression } = {}) {
  if (value === true || value === false) return []
  if (!isObj(value)) return [{ path: '', message: 'options.og is false (no card), true (the defaults) or { template, title, subtitle, eyebrow, image, alt, theme, prefer }' }]
  const issues = []
  for (const k of Object.keys(value)) if (!TYPE_OPTION_KEYS.has(k)) issues.push({ path: k, message: `Unknown key "${k}" (use ${[...TYPE_OPTION_KEYS].join(', ')})` })
  const t = value.template
  if (t !== undefined) {
    if (typeof t === 'string') { if (!NAME.test(t)) issues.push({ path: 'template', message: 'template is a template name ("standard", "split", "banner", "minimal") or defineOgTemplate(...)' }) }
    else issues.push(...checkOgTemplate(t).map((i) => ({ ...i, path: i.path ? `template.${i.path}` : 'template' })))
  }
  for (const k of ['title', 'subtitle', 'eyebrow', 'image', 'alt']) {
    const e = value[k]
    if (e === undefined || e === null) continue
    if (typeof e !== 'string' || !e.trim() || e.length > 500) { issues.push({ path: k, message: `${k} is a GROQ-lite expression evaluated on the document, e.g. "title" or "coalesce(excerpt, seo.metaDescription)"` }); continue }
    const err = checkExpression?.(e)
    if (err) issues.push({ path: k, message: `Invalid expression: ${err}` })
  }
  issues.push(...checkOgTheme(value.theme).map((i) => ({ ...i, path: i.path ? `theme.${i.path}` : 'theme' })))
  if (value.prefer !== undefined && value.prefer !== 'card' && value.prefer !== 'image') issues.push({ path: 'prefer', message: 'prefer is "card" (default: the card wins over the featured image) or "image" (a document\'s featured image wins; documents without one get the card)' })
  return issues
}

/** A share card template (checked now: a mistake throws with every problem and its path). */
export function defineOgTemplate(def) {
  const issues = checkOgTemplate(def)
  if (issues.length) fail(`defineOgTemplate(${isObj(def) && typeof def.name === 'string' ? def.name : '?'}): ${issues.map((i) => `${i.path || '(template)'}: ${i.message}`).join('; ')}`)
  return { ...def, _og: 1 }
}

// ------------------------------------------------------------------------------------------------ binding

const valueOf = (values, name) => {
  const v = values[name]
  return v === undefined || v === null ? '' : String(v)
}
const interpolate = (s, values) => String(s).replace(BINDING, (_, name) => valueOf(values, name))
/** Style text that loads a resource (url(), image-set()); a CSS escape (a backslash) from a value could spell one. */
const UNSAFE_STYLE = /url\s*\(|image-set\s*\(/i
const present = (values, name) => valueOf(values, name).trim() !== ''

function fitSize(v, values) {
  const len = [...valueOf(values, v.$fit)].length
  let size = v.steps[0]?.[1] ?? 16
  for (const [min, s] of v.steps) if (len >= min) size = s
  return size
}

/**
 * The template's tree with every binding applied: the input Satori renders. `values` maps binding names
 * (`title`, `theme.accent`, …) to strings; images are data URLs. Elements whose `$if` is empty (or `$unless` is set)
 * are left out, and a div with several children gets `display: flex` (Satori needs it).
 */
export function bindOgTemplate(root, values) {
  const bind = (node) => {
    if (typeof node === 'string') return interpolate(node, values)
    if (typeof node === 'number') return String(node)
    if (!isObj(node)) return null
    const props = node.props ?? {}
    if (props.$if !== undefined && !present(values, props.$if)) return null
    if (props.$unless !== undefined && present(values, props.$unless)) return null
    const style = {}
    for (const [k, v] of Object.entries(props.style ?? {})) {
      if (typeof v !== 'string') { style[k] = isObj(v) ? fitSize(v, values) : v; continue }
      const bound = interpolate(v, values)
      // TES-605: checkOgTemplate refuses url() in the template, but a bound value (a document's title, say) could
      // bring one in, and the renderer would fetch it. Such a style value is left out.
      if (UNSAFE_STYLE.test(bound) || (bound !== v && bound.includes('\\'))) continue
      style[k] = bound
    }
    const out = { ...props }
    delete out.$if
    delete out.$unless
    if (node.type === 'img') {
      const src = interpolate(props.src, values)
      if (!src) return null
      out.src = src
    }
    const raw = props.children === undefined ? [] : Array.isArray(props.children) ? props.children : [props.children]
    const kids = raw.map(bind).filter((c) => c !== null && c !== '')
    if (node.type !== 'img') {
      if (kids.length) out.children = kids.length === 1 ? kids[0] : kids
      else delete out.children
      if (kids.length > 1 && style.display === undefined) style.display = 'flex'
    }
    out.style = style
    return { type: node.type, props: out }
  }
  return bind(root)
}
