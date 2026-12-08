// TES-009: stega encoding for visual editing. A content source map (`resultSourceMap` from the query API) says which
// document field each result value came from; stega appends that origin to the string itself as invisible characters,
// so a page renders it unchanged and the visual-editing overlay can find it in the DOM.
//
// Block format: U+2063, then the UTF-8 bytes of a compact JSON payload, 2 bits per character from
// [U+200B, U+200C, U+200D, U+2060], then U+2064. stegaClean() removes complete blocks only, so emoji sequences and
// other zero-width characters in the content are left alone.

const START = '⁣'
const END = '⁤'
const DIGITS = ['​', '‌', '‍', '⁠']
const DIGIT_VALUE = new Map(DIGITS.map((d, i) => [d, i]))
const BLOCK_RE = /⁣[​‌‍⁠]+⁤/g
const ORIGIN = 'separe'

/** Encode a payload `{ projectId, dataset, id, type, path, studioUrl? }` as an invisible block. */
export function stegaEncode(payload) {
  const compact = { o: ORIGIN, p: payload.projectId, d: payload.dataset, i: payload.id, y: payload.type, f: payload.path }
  if (payload.studioUrl) compact.s = payload.studioUrl
  const bytes = new TextEncoder().encode(JSON.stringify(compact))
  let out = START
  for (const b of bytes) out += DIGITS[(b >> 6) & 3] + DIGITS[(b >> 4) & 3] + DIGITS[(b >> 2) & 3] + DIGITS[b & 3]
  return out + END
}

function decodeBlock(block) {
  const body = block.slice(1, -1)
  if (body.length % 4) return null
  const bytes = new Uint8Array(body.length / 4)
  for (let i = 0; i < bytes.length; i++) {
    let b = 0
    for (let j = 0; j < 4; j++) b = (b << 2) | DIGIT_VALUE.get(body[i * 4 + j])
    bytes[i] = b
  }
  try {
    const c = JSON.parse(new TextDecoder().decode(bytes))
    if (!c || c.o !== ORIGIN || typeof c.i !== 'string' || typeof c.f !== 'string') return null
    return { origin: ORIGIN, projectId: c.p, dataset: c.d, id: c.i, type: c.y, path: c.f, ...(c.s ? { studioUrl: c.s } : {}) }
  } catch {
    return null
  }
}

/** Every payload encoded in `text`. */
export function stegaDecodeAll(text) {
  if (typeof text !== 'string' || !text.includes(START)) return []
  return (text.match(BLOCK_RE) ?? []).map(decodeBlock).filter(Boolean)
}

/** The first payload encoded in `text`, or null. */
export function stegaDecode(text) {
  return stegaDecodeAll(text)[0] ?? null
}

/** `{ cleaned, encoded }`: the visible text and the invisible blocks. */
export function stegaSplit(text) {
  if (typeof text !== 'string') return { cleaned: text, encoded: '' }
  const encoded = (text.match(BLOCK_RE) ?? []).join('')
  return { cleaned: encoded ? text.replace(BLOCK_RE, '') : text, encoded }
}

/**
 * Remove stega from a string or from any JSON value (objects and arrays are copied). Use it wherever a value is
 * compared, parsed or used outside rendered text: `<title>`, dates, `switch (stegaClean(layout))`, URLs, ids.
 */
export function stegaClean(value) {
  if (typeof value === 'string') return value.includes(START) ? value.replace(BLOCK_RE, '') : value
  if (Array.isArray(value)) return value.map(stegaClean)
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out = {}
    for (const k of Object.keys(value)) out[k] = stegaClean(value[k])
    return out
  }
  return value
}

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
/** Result path in the source map's format: `$[0].title`, `$.author.name`, `$['odd key']`. */
export function formatResultPath(segs) {
  let out = '$'
  for (const s of segs) out += typeof s === 'number' ? `[${s}]` : IDENT.test(s) ? `.${s}` : `[${JSON.stringify(s).replace(/^"|"$/g, "'")}]`
  return out
}

/** Keys whose values are not prose (identifiers, links, styles, dates): never encoded by default. */
const SKIP_KEYS = new Set(['slug', 'current', 'href', 'url', 'src', 'srcset', 'link', 'email', 'phone', 'tel', 'style', 'listItem', 'marks', 'markDefs', 'color', 'icon',
  'id', 'key', 'type', 'lang', 'locale', 'language', 'date', 'datetime', 'time', 'publishedAt', 'code', 'format', 'mimeType', 'extension', 'variant', 'layout', 'align', 'target', 'rel', 'path'])
const NOT_PROSE = /^(?:https?:|mailto:|tel:|\/|#|\.{1,2}\/|\d{4}-\d{2}-\d{2})|^#[0-9a-f]{3,8}$/i

/** The default stega filter: prose only (no slugs, URLs, dates, colors, style or layout keys, nothing under `_`). */
export function defaultStegaFilter({ value, resultPath, sourcePath }) {
  if (typeof value !== 'string' || !value.trim() || NOT_PROSE.test(value)) return false
  const keys = resultPath.filter((s) => typeof s === 'string')
  if (keys.some((k) => k.startsWith('_'))) return false
  const last = keys[keys.length - 1]
  if (last && SKIP_KEYS.has(last)) return false
  if (/(^|\.)slug(\.|$)|\.current$/.test(sourcePath)) return false
  return true
}

/**
 * Encode the source map into the strings of a query result (returns a copy).
 * Options: { projectId, dataset, studioUrl?, filter?(ctx) } where `filter` gets
 * `{ value, resultPath, sourcePath, document, filterDefault }` and returns whether to encode.
 */
export function stegaEncodeResult(result, sourceMap, options = {}) {
  if (!sourceMap || !sourceMap.mappings) return result
  const { projectId, dataset, studioUrl, filter } = options
  const walk = (v, segs) => {
    if (typeof v === 'string') {
      const m = sourceMap.mappings[formatResultPath(segs)]
      if (!m) return v
      const document = sourceMap.documents[m.document]
      const sourcePath = sourceMap.paths[m.path]
      if (!document || typeof sourcePath !== 'string') return v
      const clean = stegaClean(v)
      const ctx = { value: clean, resultPath: segs, sourcePath, document, filterDefault: defaultStegaFilter }
      if (!(filter ? filter(ctx) : defaultStegaFilter(ctx))) return v
      return clean + stegaEncode({ projectId, dataset, id: String(document._id).replace(/^drafts\./, ''), type: document._type, path: sourcePath, studioUrl })
    }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, [...segs, i]))
    if (v && typeof v === 'object') {
      const out = {}
      for (const k of Object.keys(v)) out[k] = walk(v[k], [...segs, k])
      return out
    }
    return v
  }
  return walk(result, [])
}

// ---------------------------------------------------------------- data-separe attributes

/** The `data-separe` attribute value for one field: JSON `{ origin, projectId, dataset, id, type, path, studioUrl? }`. */
export function encodeDataAttribute(payload) {
  return JSON.stringify({ origin: ORIGIN, projectId: payload.projectId, dataset: payload.dataset, id: String(payload.id).replace(/^drafts\./, ''), type: payload.type, path: payload.path, ...(payload.studioUrl ? { studioUrl: payload.studioUrl } : {}) })
}

export function decodeDataAttribute(value) {
  if (typeof value !== 'string' || !value) return null
  try {
    const v = JSON.parse(value)
    return v && v.origin === ORIGIN && typeof v.id === 'string' && typeof v.path === 'string' ? v : null
  } catch {
    return null
  }
}

/**
 * `const attr = createDataAttribute({ projectId, dataset, studioUrl, id: post._id, type: 'post' })`, then
 * `<img data-separe={attr('mainImage')} />`. Use it for elements without text (images, sections, videos).
 */
export function createDataAttribute(base) {
  if (!base || !base.id || !base.type) throw new Error('createDataAttribute: `id` and `type` are required')
  return (path) => encodeDataAttribute({ ...base, path })
}
