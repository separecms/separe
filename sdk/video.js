// TES-386 (0.40): helpers for `video` field values, for any frontend. Dependency-free like the rest of the SDK.
// `resolveVideo()` turns a stored value into what a player needs (the source URL, its MIME type, the poster URL and the
// <track> list); `videoToHTML()` renders it as HTML for websites without React. The React component is
// `<Video>` in `separe/react`. The server's GROQ helpers (separe::videoSrc, separe::videoPoster, separe::videoTracks) run
// this module, so a query and a frontend get the same URLs.
import { escapeHtml as esc, safeUrl } from './internal/html.js'

import { createImageUrlBuilder } from './image.js'
import { embedProvider } from './embed.js' // TES-388's provider table: YouTube and Vimeo are detected in one place

export const VIDEO_PROVIDERS = ['youtube', 'vimeo', 'mux', 'hls', 'url']
export const VIDEO_TRACK_KINDS = ['subtitles', 'captions', 'descriptions', 'chapters']

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v) => (typeof v === 'string' ? v : '')
const FILE_ID = /^file-([A-Za-z0-9]+)-([a-z0-9]+)$/
const EXT_TYPE = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', ogv: 'video/ogg', '3gp': 'video/3gpp', m3u8: 'application/x-mpegURL' }

function parse(url) {
  try { const u = new URL(url); return u.protocol === 'https:' || u.protocol === 'http:' ? u : null } catch { return null }
}
const host = (u) => u.hostname.toLowerCase().replace(/^www\.|^m\./, '')

/** The provider of an external video URL: youtube, vimeo, mux (stream.mux.com), hls (.m3u8) or url (a video file); null when it is not http(s). */
export function videoProvider(url) {
  const u = parse(str(url))
  if (!u) return null
  const p = embedProvider(u.href)
  if (p === 'youtube' || p === 'vimeo') return p
  if (host(u) === 'stream.mux.com') return 'mux'
  if (/\.m3u8$/i.test(u.pathname)) return 'hls'
  return 'url'
}

/** The YouTube video id of a watch, short, embed or youtu.be URL. */
function youtubeId(u) {
  if (host(u) === 'youtu.be') return u.pathname.split('/')[1] || null
  if (u.searchParams.get('v')) return u.searchParams.get('v')
  const m = /^\/(?:embed|shorts|live|v)\/([\w-]+)/.exec(u.pathname)
  return m ? m[1] : null
}
const vimeoId = (u) => /\/(?:video\/)?(\d+)(?:\/|$)/.exec(u.pathname)?.[1] ?? null
/** The Mux playback id of a stream.mux.com URL. */
export function muxPlaybackId(url) {
  const u = parse(str(url))
  return u && host(u) === 'stream.mux.com' ? (u.pathname.split('/')[1] ?? '').replace(/\.m3u8$/i, '') || null : null
}

/**
 * The player URL for an <iframe> of a YouTube or Vimeo video (YouTube's privacy-enhanced youtube-nocookie.com host),
 * with the playback hints as player parameters; null for other URLs.
 */
export function videoEmbedUrl(url, hints = {}) {
  const u = parse(str(url))
  if (!u) return null
  const p = videoProvider(u.href)
  const flags = []
  if (p === 'youtube') {
    const id = youtubeId(u)
    if (!id || !/^[\w-]{6,20}$/.test(id)) return null
    if (hints.autoplay) flags.push('autoplay=1')
    if (hints.muted) flags.push('mute=1')
    if (hints.loop) flags.push('loop=1', `playlist=${id}`)
    if (hints.controls === false) flags.push('controls=0')
    if (hints.playsInline) flags.push('playsinline=1')
    return `https://www.youtube-nocookie.com/embed/${id}${flags.length ? `?${flags.join('&')}` : ''}`
  }
  if (p === 'vimeo') {
    const id = vimeoId(u)
    if (!id) return null
    const h = u.searchParams.get('h') ?? (host(u) === 'vimeo.com' ? /\/\d+\/([a-f0-9]+)/.exec(u.pathname)?.[1] : null) // unlisted videos
    if (h) flags.push(`h=${h}`)
    if (hints.autoplay) flags.push('autoplay=1')
    if (hints.muted) flags.push('muted=1')
    if (hints.loop) flags.push('loop=1')
    if (hints.controls === false) flags.push('controls=0')
    if (hints.playsInline) flags.push('playsinline=1')
    return `https://player.vimeo.com/video/${id}${flags.length ? `?${flags.join('&')}` : ''}`
  }
  return null
}

/**
 * The URL of a file asset: a dereferenced asset's `url`, else built from its id (`file-<sha1>-<ext>`) and the
 * config (`baseUrl` or `apiHost`, plus `projectId` and `dataset`); null when neither works.
 */
export function fileAssetUrl(asset, config = {}) {
  if (isObj(asset) && typeof asset.url === 'string') return asset.url
  const ref = isObj(asset) ? str(asset._ref || asset._id) : str(asset)
  const m = FILE_ID.exec(ref)
  if (!m) return null
  const file = `${m[1]}.${m[2]}`
  let base = str(config.baseUrl || config.mediaUrl || config.apiHost).replace(/\/+$/, '')
  // TES-417: with `useProjectHostname`, `apiHost` is the base domain and the project host serves the project's files.
  if (base && !config.baseUrl && !config.mediaUrl && config.useProjectHostname && config.projectId) { const u = new URL(base); base = `${u.protocol}//${config.projectId}.${u.host}` }
  if (!base) return null
  if (/\/media\/files$/.test(base) || /\/files\/[^/]+\/[^/]+$/.test(base)) return `${base}/${file}`
  if (!config.projectId || !config.dataset) return null
  return `${base}/files/${config.projectId}/${config.dataset}/${file}`
}

const extOf = (url) => (/\.([a-z0-9]+)(?:[?#]|$)/i.exec(str(url))?.[1] ?? '').toLowerCase()
const muxImage = (id, width) => `https://image.mux.com/${id}/thumbnail.webp${width ? `?width=${Math.round(width)}` : ''}`

/** The poster URL: the poster image (sized with the image builder when one is configured), else the embed thumbnail, Mux's thumbnail or the asset's preview frame. */
function posterUrl(v, options) {
  const poster = isObj(v.poster) && isObj(v.poster.asset) ? v.poster : null
  if (poster) {
    if (typeof options.posterUrl === 'function') return str(options.posterUrl(poster)) || null
    const config = options.image ?? (options.projectId && (options.baseUrl || options.mediaUrl || options.apiHost) ? { baseUrl: options.baseUrl, mediaUrl: options.mediaUrl, apiHost: options.apiHost, useProjectHostname: options.useProjectHostname, projectId: options.projectId, dataset: options.dataset } : null)
    try {
      if (config || typeof poster.asset.url === 'string') {
        let b = createImageUrlBuilder(config ?? {}).image(poster)
        const w = options.posterWidth ?? v.width
        if (typeof w === 'number' && w > 0) b = b.width(Math.min(Math.round(w), 2560))
        return b.auto('format').url()
      }
    } catch { /* not a Separe image: fall through */ }
    if (typeof poster.asset.url === 'string') return poster.asset.url
  }
  if (isObj(v.embed) && typeof v.embed.thumbnailUrl === 'string') return v.embed.thumbnailUrl
  const mux = v.provider === 'mux' || videoProvider(v.url) === 'mux' ? muxPlaybackId(v.url) : null
  if (mux) return muxImage(mux, options.posterWidth)
  const thumb = isObj(v.asset) && isObj(v.asset.metadata) && isObj(v.asset.metadata.thumbnail) ? v.asset.metadata.thumbnail.url : undefined
  return typeof thumb === 'string' ? thumb : null
}

/** The <track> list of a video: `[{ kind, srclang, label, src, default }]`, tracks without a resolvable file left out. */
export function videoTracks(value, options = {}) {
  if (!isObj(value) || !Array.isArray(value.tracks)) return []
  const out = []
  for (const t of value.tracks) {
    if (!isObj(t) || !VIDEO_TRACK_KINDS.includes(t.kind)) continue
    const src = fileAssetUrl(t.asset, options)
    if (!src) continue
    const lang = str(t.lang)
    out.push({ kind: t.kind, srclang: lang, label: str(t.label) || languageName(lang, options.lang) || lang, src, default: t.default === true })
  }
  return out
}

function languageName(lang, displayIn) {
  if (!lang || typeof Intl === 'undefined' || !Intl.DisplayNames) return ''
  try { return new Intl.DisplayNames([displayIn || lang], { type: 'language' }).of(lang) ?? '' } catch { return '' }
}

/**
 * Everything a player needs from a `video` value, or null when it has no playable source:
 * `{ kind: 'video' | 'iframe', provider, src, type?, poster, tracks, width?, height?, duration?, aspectRatio?, title,
 * alt?, description?, autoplay, loop, muted, controls, playsInline }`. `kind` "iframe" (YouTube, Vimeo) is a player
 * URL for an <iframe>; "video" a URL for <video src> (HLS needs native support or hls.js). Uploaded files and tracks
 * resolve from a dereferenced asset (`video{..., asset->, tracks[]{..., asset->}}`) or from the ids with the config
 * (`{ baseUrl | apiHost, projectId, dataset }`); the poster uses the image builder with `image` (a client or config).
 */
export function resolveVideo(value, options = {}) {
  if (!isObj(value)) return null
  const hints = {
    autoplay: value.autoplay === true, loop: value.loop === true, muted: value.muted === true || value.autoplay === true,
    controls: value.controls !== false, playsInline: value.playsInline !== false,
  }
  let kind = 'video', provider = 'upload', src = null, type
  if (value.asset !== undefined && value.asset !== null) {
    src = fileAssetUrl(value.asset, options)
    type = (isObj(value.asset) && str(value.asset.mimeType)) || str(value.mimeType) || EXT_TYPE[extOf(src)] || undefined
  } else if (typeof value.url === 'string') {
    provider = videoProvider(value.url)
    if (!provider) return null
    if (provider === 'youtube' || provider === 'vimeo') { kind = 'iframe'; src = videoEmbedUrl(value.url, { ...hints, playsInline: value.playsInline === true }) }
    else {
      src = value.url
      type = provider === 'mux' || provider === 'hls' ? 'application/x-mpegURL' : str(value.mimeType) || EXT_TYPE[extOf(src)] || undefined
    }
  }
  if (!src) return null
  const width = typeof value.width === 'number' ? value.width : isObj(value.embed) && typeof value.embed.width === 'number' ? value.embed.width : undefined
  const height = typeof value.height === 'number' ? value.height : isObj(value.embed) && typeof value.embed.height === 'number' ? value.embed.height : undefined
  const alt = str(value.alt) || undefined
  return {
    kind, provider, src, ...(type ? { type } : {}),
    poster: posterUrl(value, options),
    tracks: kind === 'video' ? videoTracks(value, options) : [],
    ...(width ? { width } : {}), ...(height ? { height } : {}), ...(width && height ? { aspectRatio: width / height } : {}),
    ...(typeof value.duration === 'number' ? { duration: value.duration } : {}),
    title: alt || (isObj(value.embed) ? str(value.embed.title) : '') || 'Video',
    ...(alt ? { alt } : {}), ...(str(value.description) ? { description: value.description } : {}),
    ...hints,
  }
}

/** Allow http(s) and site-relative URLs only (javascript:, data: … become ''). */

/**
 * A video as HTML: `<video>` with its <source>, poster and <track> elements, or an <iframe> for YouTube and Vimeo.
 * Options are resolveVideo's plus `className`. Returns '' when the value has no playable source. HLS plays where the
 * browser supports it natively (Safari, iOS); attach hls.js to the element for the others.
 */
export function videoToHTML(value, options = {}) {
  const v = resolveVideo(value, options)
  if (!v || !safeUrl(v.src)) return ''
  const cls = options.className ? ` class="${esc(options.className)}"` : ''
  const size = v.width && v.height ? ` width="${v.width}" height="${v.height}"` : ''
  if (v.kind === 'iframe') {
    return `<iframe${cls} src="${esc(v.src)}" title="${esc(v.title)}"${size} loading="lazy" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`
  }
  const attrs = [v.controls && 'controls', v.autoplay && 'autoplay', v.loop && 'loop', v.muted && 'muted', v.playsInline && 'playsinline'].filter(Boolean).map((a) => ` ${a}`).join('')
  const poster = safeUrl(v.poster) ? ` poster="${esc(v.poster)}"` : ''
  const label = v.alt ? ` aria-label="${esc(v.alt)}"` : ''
  const tracks = v.tracks.filter((t) => safeUrl(t.src)).map((t) => `<track kind="${esc(t.kind)}" srclang="${esc(t.srclang)}" label="${esc(t.label)}" src="${esc(t.src)}"${t.default ? ' default' : ''}>`).join('')
  const cross = v.tracks.length ? ' crossorigin="anonymous"' : ''
  return `<video${cls}${size}${poster}${label}${attrs}${cross} preload="metadata"><source src="${esc(v.src)}"${v.type ? ` type="${esc(v.type)}"` : ''}>${tracks}</video>`
}

/** A video as a Markdown link (`[Product tour](https://…)`), for llms.txt and Markdown output; '' without a source. */
export function videoToMarkdown(value, options = {}) {
  const v = resolveVideo(value, options)
  const href = v && (v.kind === 'iframe' && isObj(value) ? safeUrl(value.url) : safeUrl(v.src))
  if (!v || !href) return ''
  return `[${v.title.replace(/([\\`*_[\]<>|])/g, '\\$1')}](${href.replace(/[()\s]/g, (c) => encodeURIComponent(c))})`
}
