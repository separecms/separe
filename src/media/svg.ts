// WS-P (TES-222): SVG sanitizer. Untrusted SVG is re-serialized from an allow-list at upload time, so the stored
// file is safe wherever it is served (the CDN adds a restrictive CSP on top).
//
// What is removed (see docs/guides/images-and-media/library.md#svg-safety):
//  - DOCTYPE (with any internal subset), entity declarations and undefined entity references: no XXE, no entity
//    expansion ("billion laughs"); only the five XML entities and numeric character references survive.
//  - comments, processing instructions, CDATA outside <style>;
//  - every element not on the allow-list, with its whole subtree: script, foreignObject, iframe, embed, object,
//    audio, video, canvas, html-namespace elements, editor metadata (sodipodi, inkscape, …);
//  - event handler attributes (on*), attributes in foreign namespaces, xml:base, and any attribute whose value
//    contains javascript:, vbscript: or data:text/html;
//  - external references: href / xlink:href may only point inside the document (#id) or be an inline raster image
//    (data:image/png|jpeg|gif|webp;base64) on <image>/<feImage>; url(…) in attributes and CSS may only be url(#id);
//    CSS @import, expression(), behavior and -moz-binding are dropped;
//  - animation elements (set, animate…) that target href, event handlers or style.
// Malformed XML (unterminated or mismatched tags) is rejected (415 invalid_svg), never repaired (audit 0.3, P).
// The parser never resolves anything and never rasterizes the SVG; dimensions come from width/height/viewBox.
import { SepareError } from '../lib/errors.ts'
import { asciiLower, isJsSpace } from '../lib/scan.ts'

const ELEMENTS = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'title', 'desc', 'metadata', 'switch', 'view',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textpath', 'image', 'marker', 'pattern', 'clippath', 'mask', 'style',
  'lineargradient', 'radialgradient', 'stop', 'filter',
  'feblend', 'fecolormatrix', 'fecomponenttransfer', 'fecomposite', 'feconvolvematrix', 'fediffuselighting', 'fedisplacementmap',
  'fedistantlight', 'fedropshadow', 'feflood', 'fefunca', 'fefuncb', 'fefuncg', 'fefuncr', 'fegaussianblur', 'feimage', 'femerge',
  'femergenode', 'femorphology', 'feoffset', 'fepointlight', 'fespecularlighting', 'fespotlight', 'fetile', 'feturbulence',
  'animate', 'animatemotion', 'animatetransform', 'mpath', 'set',
])
const ANIMATION = new Set(['animate', 'animatemotion', 'animatetransform', 'set'])
const RASTER_DATA_URI = /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]*$/i
const DANGEROUS_VALUE = /(java|vb)script\s*:|data\s*:\s*text\/html|data\s*:\s*image\/svg/i
const NAME_RE = /^[A-Za-z_][\w.:-]*$/

interface SvgSanitizeReport { removedElements: string[]; removedAttributes: string[]; externalReferences: number; changed: boolean }
interface SanitizedSvg { svg: string; bytes: Uint8Array; width: number; height: number; report: SvgSanitizeReport }

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][\w.-]*);?/gi, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : ''
    }
    return XML_ENTITIES[e] ?? '' // undefined (DOCTYPE-declared) entities are dropped, never expanded
  })
}
const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;')

/** The longest CSS text (a <style> element's text or a style attribute) an SVG may carry. */
const MAX_CSS = 2 * 1048576

/** CSS from <style> or a style attribute with external fetches and script-ish constructs removed. */
function sanitizeCss(css: string, report?: SvgSanitizeReport): string {
  if (css.length > MAX_CSS) throw new SepareError(415, 'invalid_svg', 'SVG style text is too large', { hint: `Keep each <style> element and style attribute under ${MAX_CSS / 1048576} MB; embedded fonts and images are removed from SVG styles anyway.` })
  let out = removeCssComments(css)
  // WS-S (S-41): CSS escapes can spell url( or @import without the letters (\75 rl(); remove every escape first.
  // image-set() and src() take plain strings as URLs: neutralized like url().
  out = out.replace(/\\[0-9a-f]{1,6}\s?/gi, '').replace(/\\/g, '')
  out = out.replace(/(-webkit-)?image-set\s*\(|\bsrc\s*\(/gi, () => { if (report) report.externalReferences++; return 'none(' })
  out = out.replace(/@import[^;]*;?/gi, () => { if (report) report.externalReferences++; return '' })
  out = replaceUrls(out, (m, target) => {
    if (/^#[\w.:-]+$/.test(target.trim())) return `url(#${target.trim().slice(1)})`
    if (RASTER_DATA_URI.test(target.trim())) return m
    if (report) report.externalReferences++
    return 'none'
  })
  out = out.replace(/expression\s*\(|behavior\s*:|-moz-binding|(java|vb)script\s*:/gi, '')
  // WS-S (S-41): an unterminated url(… at the end is still a URL token for browsers; only url(#id) may remain.
  out = out.replace(/url\s*\((?!#[\w.:-]+\))/gi, () => { if (report) report.externalReferences++; return 'none(' })
  return out.replace(/<\/?\s*style/gi, '')
}

/** `css.replace(/\/\*[\s\S]*?\*\//g, '')` in one pass (0.94.1, TES-595: the regex rescans to the end from every unclosed comment). */
function removeCssComments(css: string): string {
  let out = '', i = 0
  for (;;) {
    const a = css.indexOf('/*', i)
    if (a < 0) break
    const b = css.indexOf('*/', a + 2)
    if (b < 0) break // an unclosed comment stays, and so does every later one (none of them is closed either)
    out += css.slice(i, a)
    i = b + 2
  }
  return i ? out + css.slice(i) : css
}

/**
 * `css.replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (m, q, target) => fn(m, target))` in linear time (0.94.1, TES-595:
 * the regex scans to the end of the line from every unclosed url(, and is cubic on long whitespace runs). It finds
 * the regex's matches, so the sanitized output is unchanged. After `url(` and its whitespace, at s:
 *  - a quote q at s: the target ends at the first q (before the next line break) that is followed by optional
 *    whitespace and `)`;
 *  - otherwise (no quote, or no such closing quote): the target runs from s to the whitespace before the first `)`,
 *    and must not cross a line break.
 */
function replaceUrls(css: string, fn: (match: string, target: string) => string): string {
  const n = css.length
  const lower = asciiLower(css)
  const code = (i: number) => css.charCodeAt(i)
  const isLineBreak = (c: number) => c === 10 || c === 13 || c === 0x2028 || c === 0x2029
  // Forward searches remember their last answer: the starts only grow, so each part of the text is read once.
  const remember = (find: (from: number) => number) => {
    let f = Infinity, a = -1
    return (from: number) => { if (from >= f && from <= a) return a; f = from; a = find(from); return a }
  }
  const nextBreak = remember((from) => { for (let i = from; i < n; i++) if (isLineBreak(code(i))) return i; return n })
  const nextParen = remember((from) => { const r = css.indexOf(')', from); return r < 0 ? n : r })
  const spaceBefore = (r: number) => { let u = r; while (u > 0 && isJsSpace(code(u - 1))) u--; return u }
  let lastParen = -1, lastSpace = -1
  const spaceRunBefore = (r: number) => { if (r !== lastParen) { lastParen = r; lastSpace = spaceBefore(r) } return lastSpace }
  // The first quote q at or after `from` that is followed by optional whitespace and `)` (n when there is none).
  const closingQuote = (q: number) => remember((from) => {
    for (let r = css.indexOf(')', from); r >= 0; r = css.indexOf(')', r + 1)) {
      const t = spaceBefore(r) - 1
      if (t >= from && code(t) === q) return t
    }
    return n
  })
  const closing: Record<number, (from: number) => number> = { 34: closingQuote(34), 39: closingQuote(39) }
  let out = '', last = 0
  let p = lower.indexOf('url(')
  while (p >= 0) {
    let s = p + 4
    while (s < n && isJsSpace(code(s))) s++
    let end = -1, target = ''
    const q = code(s)
    if (q === 34 || q === 39) {
      const t = closing[q](s + 1)
      if (t < n && nextBreak(s) > t) {
        let j = t + 1
        while (isJsSpace(code(j))) j++
        end = j + 1
        target = css.slice(s + 1, t)
      }
    }
    if (end < 0) {
      const r = nextParen(s)
      if (r < n) {
        const u = Math.max(s, spaceRunBefore(r))
        if (nextBreak(s) >= u) { end = r + 1; target = css.slice(s, u) }
      }
    }
    if (end < 0) { p = lower.indexOf('url(', p + 1); continue }
    out += css.slice(last, p) + fn(css.slice(p, end), target)
    last = end
    p = lower.indexOf('url(', end)
  }
  return last ? out + css.slice(last) : css
}

interface Attr { name: string; value: string }

function cleanAttrs(el: string, attrs: Attr[], report: SvgSanitizeReport): Attr[] | null {
  const out: Attr[] = []
  for (const { name, value } of attrs) {
    const lname = name.toLowerCase()
    const drop = () => { report.removedAttributes.push(name) }
    if (!NAME_RE.test(name)) { drop(); continue }
    if (lname.startsWith('on')) { drop(); continue }
    const prefix = lname.includes(':') ? lname.split(':')[0] : ''
    if (prefix && !['xlink', 'xml', 'xmlns'].includes(prefix)) { drop(); continue }
    if (prefix === 'xmlns' && lname !== 'xmlns:xlink') { drop(); continue }
    if (lname === 'xmlns' && value !== 'http://www.w3.org/2000/svg') continue
    if (lname === 'xml:base' || lname === 'src' || lname === 'action' || lname === 'formaction') { drop(); continue }
    if (DANGEROUS_VALUE.test(value.replace(/[\s\u0000-\u001f]/g, ''))) { drop(); continue }
    if (lname === 'href' || lname === 'xlink:href') {
      const v = value.trim()
      const internal = /^#[\w.:-]*$/.test(v)
      const raster = (el === 'image' || el === 'feimage') && RASTER_DATA_URI.test(v)
      if (!internal && !raster) { report.externalReferences++; drop(); continue }
      out.push({ name, value: v })
      continue
    }
    if (lname === 'style') { out.push({ name, value: sanitizeCss(value, report) }); continue }
    // WS-S (S-41): presentation attributes are parsed as CSS; an escaped function name could hide url( (\75 rl()).
    if (/\\/.test(value) && /\(/.test(value)) { drop(); continue }
    if (/url\s*\(/i.test(value)) {
      const v = replaceUrls(value, (_m, target) => {
        if (/^#[\w.:-]+$/.test(target.trim())) return `url(#${target.trim().slice(1)})`
        report.externalReferences++
        return 'none'
      }).replace(/url\s*\((?!#[\w.:-]+\))/gi, () => { report.externalReferences++; return 'none(' }) // an unterminated url(… too, as in CSS
      out.push({ name, value: v })
      continue
    }
    if (ANIMATION.has(el) && lname === 'attributename' && /^(on|href$|xlink:href$|style$)/i.test(value.trim())) return null
    out.push({ name, value })
  }
  return out
}

function parseAttrs(src: string): Attr[] | null {
  const attrs: Attr[] = []
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const value = m[2] ?? m[3] ?? m[4]
    if (value === undefined) continue // boolean attributes do not exist in XML
    attrs.push({ name: m[1], value: decodeEntities(value) })
  }
  return attrs
}

const MAX_DEPTH = 256
const malformed = (why: string) => new SepareError(415, 'invalid_svg', `Malformed SVG: ${why}`, { hint: 'The file is not well-formed XML; export it again from your editor.' })
const MAX_NODES = 200_000

/** Sanitize SVG bytes. Throws 415 invalid_svg when no <svg> root element survives. */
export function sanitizeSvg(bytes: Uint8Array): SanitizedSvg {
  const text = decodeSvg(bytes)
  const report: SvgSanitizeReport = { removedElements: [], removedAttributes: [], externalReferences: 0, changed: false }
  const out: string[] = []
  const stack: string[] = [] // open (kept) elements
  let skipDepth = 0 // > 0 while inside a dropped subtree
  let skipName = ''
  let nodes = 0
  let rootSeen = false
  let rootAttrs: Attr[] = []
  const unwrapped: string[] = [], unwrappedAt: number[] = [] // open <a> elements whose content is kept
  // 0.94.1 (review): the text of a <style> element is collected (text and CDATA; comments and processing instructions
  // add nothing, as for the browser) and sanitized once at </style>. Sanitizing each piece on its own let
  // `u<!-- -->rl(…)` or `@imp<?x?>ort` come out whole.
  const styleText: string[] = []
  let i = 0
  const n = text.length
  const removed = (name: string) => { if (!report.removedElements.includes(name)) report.removedElements.push(name) }

  while (i < n) {
    if (++nodes > MAX_NODES) throw new SepareError(415, 'invalid_svg', 'SVG is too complex', { hint: 'Simplify the file (fewer than 200 000 nodes).' })
    const lt = text.indexOf('<', i)
    const chunk = lt < 0 ? text.slice(i) : text.slice(i, lt)
    if (chunk && !skipDepth && stack.length) {
      const cur = stack[stack.length - 1]
      const t = decodeEntities(chunk)
      if (cur === 'style') styleText.push(t)
      else out.push(escText(t))
    }
    if (lt < 0) break
    i = lt
    if (text.startsWith('<!--', i)) { const e = text.indexOf('-->', i + 4); if (e < 0) throw malformed('unterminated comment'); i = e + 3; continue }
    if (text.startsWith('<![CDATA[', i)) {
      const e = text.indexOf(']]>', i + 9)
      if (e < 0) throw malformed('unterminated CDATA section')
      const body = text.slice(i + 9, e)
      i = e + 3
      if (!skipDepth && stack.length) {
        if (stack[stack.length - 1] === 'style') styleText.push(body)
        else out.push(escText(body))
      }
      continue
    }
    if (text.startsWith('<?', i)) { const e = text.indexOf('?>', i + 2); if (e < 0) throw malformed('unterminated processing instruction'); i = e + 2; continue }
    if (text.startsWith('<!', i)) {
      // DOCTYPE / ENTITY / ELEMENT declarations, including an internal subset: dropped without interpretation.
      let j = i + 2, depth = 0
      for (; j < n; j++) { const c = text[j]; if (c === '[') depth++; else if (c === ']') depth--; else if (c === '>' && depth <= 0) break }
      if (j >= n) throw malformed('unterminated declaration')
      if (/^<!doctype/i.test(text.slice(i, i + 9))) report.changed = true
      i = j + 1
      continue
    }
    if (text[i + 1] === '/') {
      const e = text.indexOf('>', i)
      if (e < 0) throw malformed('unterminated end tag')
      const qn = text.slice(i + 2, e).trim().toLowerCase()
      i = e + 1
      if (skipDepth) { if (qn === skipName) skipDepth--; continue }
      if (unwrapped.length && unwrapped[unwrapped.length - 1] === qn && unwrappedAt[unwrappedAt.length - 1] === stack.length) { unwrapped.pop(); unwrappedAt.pop(); continue }
      const local = (qn.includes(':') ? qn.split(':').pop()! : qn)
      // Well-formedness: an end tag must close the innermost open element (no repair of broken markup).
      if (!stack.length || stack[stack.length - 1].toLowerCase() !== local) throw malformed(`unexpected </${qn}>`)
      if (stack[stack.length - 1] === 'style') { out.push(escText(sanitizeCss(styleText.join(''), report))); styleText.length = 0 }
      out.push(`</${stack.pop()}>`)
      continue
    }
    // Start tag: find its end, honouring quotes.
    let j = i + 1, q = ''
    for (; j < n; j++) { const c = text[j]; if (q) { if (c === q) q = '' } else if (c === '"' || c === "'") q = c; else if (c === '>') break }
    if (j >= n) throw malformed('unterminated start tag')
    const raw = text.slice(i + 1, j)
    i = j + 1
    const m = /^([A-Za-z_][\w.:-]*)([\s\S]*)$/.exec(raw)
    if (!m) throw malformed('invalid tag')
    const selfClosing = /\/\s*$/.test(m[2])
    const qname = m[1]
    const local = (qname.includes(':') ? qname.split(':').pop()! : qname).toLowerCase()
    const prefix = qname.includes(':') ? qname.split(':')[0].toLowerCase() : ''
    if (skipDepth) { if (!selfClosing && qname.toLowerCase() === skipName) skipDepth++; continue }
    // A <style> holds CSS text only: an element inside it is dropped with its content.
    if (stack[stack.length - 1] === 'style') { removed(qname); if (!selfClosing) { skipDepth = 1; skipName = qname.toLowerCase() } continue }
    // Links are unwrapped (their content stays, the link goes): an SVG never navigates or fetches anything.
    if (local === 'a' && stack.length) { removed(qname); if (!selfClosing) { unwrapped.push(qname.toLowerCase()); unwrappedAt.push(stack.length) } continue }
    const allowed = ELEMENTS.has(local) && (!prefix || prefix === 'svg') && (stack.length > 0 || local === 'svg') && stack.length < MAX_DEPTH
    let attrs = allowed ? cleanAttrs(local, parseAttrs(m[2].replace(/\/\s*$/, '')) ?? [], report) : null
    if (local === 'style' && attrs && attrs.some((a) => a.name.toLowerCase() === 'type' && !/^\s*text\/css\s*$/i.test(a.value))) attrs = null
    if (!allowed || !attrs || (rootSeen && !stack.length)) {
      removed(qname)
      if (!selfClosing) { skipDepth = 1; skipName = qname.toLowerCase() }
      continue
    }
    const name = canonicalName(local)
    if (!stack.length) {
      rootSeen = true
      rootAttrs = attrs
      if (!attrs.some((a) => a.name === 'xmlns')) attrs.unshift({ name: 'xmlns', value: 'http://www.w3.org/2000/svg' })
      if (attrs.some((a) => /^xlink:/i.test(a.name)) || /xlink:/i.test(text) ) { if (!attrs.some((a) => a.name === 'xmlns:xlink')) attrs.push({ name: 'xmlns:xlink', value: 'http://www.w3.org/1999/xlink' }) }
    }
    const attrText = attrs.map((a) => ` ${a.name}="${escAttr(a.value)}"`).join('')
    if (selfClosing) out.push(`<${name}${attrText}/>`)
    else { out.push(`<${name}${attrText}>`); stack.push(name) }
  }
  if (stack.length || skipDepth || unwrapped.length) throw malformed(`<${stack[stack.length - 1] ?? skipName}> is not closed`)
  if (!rootSeen) throw new SepareError(415, 'invalid_svg', 'Not a usable SVG (no <svg> root element)', { hint: 'Export the file again as plain SVG.' })
  const svg = out.join('')
  report.changed ||= report.removedElements.length > 0 || report.removedAttributes.length > 0 || report.externalReferences > 0
  const { width, height } = svgDimensions(rootAttrs)
  return { svg, bytes: new TextEncoder().encode(svg), width, height, report }
}

// SVG element names are case-sensitive; the allow-list compares lower-cased names, output uses the canonical casing.
const CANONICAL: Record<string, string> = Object.fromEntries([
  'textPath', 'clipPath', 'linearGradient', 'radialGradient', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite', 'feConvolveMatrix',
  'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight', 'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur',
  'feImage', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset', 'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
  'animateMotion', 'animateTransform',
].map((n) => [n.toLowerCase(), n]))
const canonicalName = (local: string) => CANONICAL[local] ?? local

function decodeSvg(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2))
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2))
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 200)).toString('latin1')
  const enc = /encoding\s*=\s*["']([\w-]+)["']/i.exec(head)?.[1]?.toLowerCase()
  if (enc && enc !== 'utf-8' && enc !== 'utf8') { try { return new TextDecoder(enc).decode(bytes) } catch { /* unknown label: fall back to UTF-8 */ } }
  const s = new TextDecoder('utf-8').decode(bytes)
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s
}

const UNIT: Record<string, number> = { '': 1, px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, em: 16, ex: 8 }
function length(v: string | undefined): number | undefined {
  const m = /^\s*([0-9]*\.?[0-9]+(?:e[-+]?\d+)?)\s*(px|pt|pc|mm|cm|in|em|ex)?\s*$/i.exec(v ?? '')
  if (!m) return undefined
  const n = parseFloat(m[1]) * UNIT[(m[2] ?? '').toLowerCase()]
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/** Intrinsic size from width/height (absolute units), else the viewBox. */
function svgDimensions(attrs: Attr[]): { width: number; height: number } {
  const get = (k: string) => attrs.find((a) => a.name.toLowerCase() === k.toLowerCase())?.value
  const vb = get('viewBox')?.trim().split(/[\s,]+/).map(Number)
  const vbOk = vb && vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0
  let w = length(get('width')), h = length(get('height'))
  if (vbOk) {
    if (w && !h) h = (w * vb![3]) / vb![2]
    if (h && !w) w = (h * vb![2]) / vb![3]
    if (!w && !h) { w = vb![2]; h = vb![3] }
  }
  // No intrinsic size: 0 × 0, and image uploads are refused (as WS-S's svgMetadata does); files keep no dimensions.
  if (!w || !h) return { width: 0, height: 0 }
  const clamp = (x: number) => Math.min(100000, Math.max(1, Math.round(x)))
  return { width: clamp(w), height: clamp(h) }
}
