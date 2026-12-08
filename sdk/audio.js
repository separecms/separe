// audio-field: helpers for `audio` field values, for any frontend. Dependency-free like the rest of the SDK.
// `resolveAudio()` turns a stored value into what a player needs (the file URL, its MIME type, the duration, the cover
// URL and the chapters); `audioToHTML()` renders it as HTML for websites without React.
import { escapeHtml as esc, safeUrl } from './internal/html.js'
import { createImageUrlBuilder } from './image.js'
import { fileAssetUrl } from './video.js'

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v) => (typeof v === 'string' ? v : '')
const EXT_TYPE = { mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', oga: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', weba: 'audio/webm', webm: 'audio/webm' }

/** Seconds as a clock: 75 → "1:15", 3725 → "1:02:05"; '' for anything that is not a number. */
export function formatDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return ''
  const t = Math.round(seconds), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = String(t % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

/** Seconds as an ISO 8601 duration for structured data (schema.org `duration`): 75 → "PT1M15S"; '' without a number. */
export function isoDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return ''
  const t = Math.round(seconds), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}${s || (!h && !m) ? `${s}S` : ''}`
}

/** The MIME type: the value's, else the dereferenced asset's, else from the file extension of the id or URL. */
function typeOf(v, src) {
  const t = str(v.mimeType) || (isObj(v.asset) ? str(v.asset.mimeType) : '')
  if (t) return t
  const ref = isObj(v.asset) ? str(v.asset._ref || v.asset._id) : ''
  const ext = (/-([a-z0-9]+)$/.exec(ref)?.[1] ?? /\.([a-z0-9]+)(?:[?#]|$)/i.exec(str(src))?.[1] ?? '').toLowerCase()
  return EXT_TYPE[ext]
}

function coverUrl(v, options) {
  const cover = isObj(v.cover) && isObj(v.cover.asset) ? v.cover : null
  if (!cover) return null
  if (typeof options.coverUrl === 'function') return str(options.coverUrl(cover)) || null
  const config = options.image ?? (options.projectId && (options.baseUrl || options.mediaUrl || options.apiHost) ? { baseUrl: options.baseUrl, mediaUrl: options.mediaUrl, apiHost: options.apiHost, useProjectHostname: options.useProjectHostname, projectId: options.projectId, dataset: options.dataset } : null)
  try {
    if (config || typeof cover.asset.url === 'string') {
      const w = options.coverWidth ?? 600
      return createImageUrlBuilder(config ?? {}).image(cover).width(Math.round(w)).height(Math.round(w)).fit('crop').auto('format').url()
    }
  } catch { /* not a Separe image: fall through */ }
  return typeof cover.asset.url === 'string' ? cover.asset.url : null
}

/**
 * Everything a player needs from an `audio` value, or null when it has no file:
 * `{ src, type?, duration?, durationText, title, description?, cover, chapters: [{ start, title, time }] }`.
 * The file resolves from a dereferenced asset (`audio{..., asset->}`) or from its id with the config
 * (`{ baseUrl | apiHost, projectId, dataset }`); the duration is the value's, else the asset's metadata.
 */
export function resolveAudio(value, options = {}) {
  if (!isObj(value) || value.asset === undefined) return null
  const src = fileAssetUrl(value.asset, options)
  if (!src) return null
  const meta = isObj(value.asset) && isObj(value.asset.metadata) ? value.asset.metadata : {}
  const duration = typeof value.duration === 'number' ? value.duration : typeof meta.duration === 'number' ? meta.duration : undefined
  const chapters = (Array.isArray(value.chapters) ? value.chapters : [])
    .filter((c) => isObj(c) && typeof c.start === 'number' && Number.isFinite(c.start) && str(c.title))
    .map((c) => ({ start: c.start, title: c.title, time: formatDuration(c.start) }))
    .sort((a, b) => a.start - b.start)
  const title = str(value.title) || (isObj(value.asset) ? str(value.asset.title) || str(value.asset.originalFilename) : '') || 'Audio'
  return {
    src, type: typeOf(value, src), duration, durationText: formatDuration(duration), title,
    ...(str(value.description) ? { description: value.description } : {}),
    cover: coverUrl(value, options), chapters,
  }
}

/** Allow http(s) and site-relative URLs only (javascript:, data: … become ''). */

/**
 * An audio value as HTML: `<audio controls preload="metadata">` with its <source>, labelled with the title. Options
 * are resolveAudio's plus `className`. Returns '' when the value has no playable file.
 */
export function audioToHTML(value, options = {}) {
  const a = resolveAudio(value, options)
  if (!a || !safeUrl(a.src)) return ''
  const cls = options.className ? ` class="${esc(options.className)}"` : ''
  return `<audio${cls} controls preload="metadata" aria-label="${esc(a.title)}"><source src="${esc(a.src)}"${a.type ? ` type="${esc(a.type)}"` : ''}></audio>`
}

/** An audio value as a Markdown link (`[Episode 12 (24:10)](https://…)`), for llms.txt and Markdown output; '' without a file. */
export function audioToMarkdown(value, options = {}) {
  const a = resolveAudio(value, options)
  const href = a && safeUrl(a.src)
  if (!href) return ''
  const label = `${a.title}${a.durationText ? ` (${a.durationText})` : ''}`
  return `[${label.replace(/([\\`*_[\]<>|])/g, '\\$1')}](${href.replace(/[()\s]/g, (c) => encodeURIComponent(c))})`
}
