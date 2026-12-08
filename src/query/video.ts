// TES-386: GROQ helpers for `video` fields. They dereference the video, poster and track assets and run the SDK's own
// resolver (sdk/video.js), so a query and `resolveVideo()` on a website give the same URLs:
//   separe::videoSrc(video)            the URL to play (YouTube and Vimeo: the <iframe> player URL)
//   separe::videoPoster(video, opts?)  the poster URL (opts: separe::imageUrl's options, applied to the poster image)
//   separe::videoTracks(video, $lang?) the <track> list [{ kind, srclang, label, src, default }]
import { resolveVideo, videoTracks as tracksOf } from '../../sdk/video.js'
import type { DatasetView } from './evaluate.ts'
import { imageUrl } from './image-url.ts'
import { isObj, type Obj } from '../lib/json.ts'

/** The asset document of a reference (or a dereferenced asset), else the value unchanged. */
function deref(v: unknown, data: DatasetView): unknown {
  if (isObj(v) && typeof v._ref === 'string') return data.byId(v._ref) ?? v
  if (typeof v === 'string' && /^(file|image)-/.test(v)) return data.byId(v) ?? { _ref: v }
  return v
}

/** The video value with its asset, poster asset and track assets dereferenced; null when it is not a video. */
function expand(v: unknown, data: DatasetView): Obj | null {
  if (!isObj(v) || (v.asset === undefined && typeof v.url !== 'string')) return null
  const out: Obj = { ...v, asset: v.asset === undefined ? undefined : deref(v.asset, data) }
  if (isObj(v.poster)) out.poster = { ...v.poster, asset: deref(v.poster.asset, data) }
  if (Array.isArray(v.tracks)) out.tracks = v.tracks.map((t) => (isObj(t) ? { ...t, asset: deref(t.asset, data) } : t))
  return out
}

export function videoSrc(v: unknown, data: DatasetView): string | null {
  const x = expand(v, data)
  return x ? resolveVideo(x)?.src ?? null : null
}

export function videoPoster(v: unknown, opts: unknown, data: DatasetView): string | null {
  const x = expand(v, data)
  if (!x) return null
  // The poster image goes through separe::imageUrl (crop, hotspot, the same option checks); without options it is resized to the video's width.
  const o = opts ?? (typeof x.width === 'number' && x.width > 0 ? { w: Math.min(Math.round(x.width), 2560), auto: 'format' } : { auto: 'format' })
  const poster = isObj(v) && isObj(v.poster) ? imageUrl(v.poster, o, data) : null
  if (poster) return poster
  const r = resolveVideo({ ...x, poster: undefined }, typeof (o as Obj).w === 'number' ? { posterWidth: (o as Obj).w as number } : {})
  return r?.poster ?? null
}

export function videoTracks(v: unknown, lang: unknown, data: DatasetView): unknown[] | null {
  const x = expand(v, data)
  return x ? tracksOf(x, typeof lang === 'string' ? { lang } : {}) : null
}
