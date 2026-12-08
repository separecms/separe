// TES-386 (0.40): video, a first-class field type like `image`. One value holds either an uploaded video (a file asset in
// the media library, played with Range requests) or an external source (YouTube or Vimeo through the `embed` resolver,
// an HLS or Mux stream, or a video file URL), plus a poster image (a frame the Studio captures in the browser, or an
// uploaded image), the metadata the browser or the server's header probe can read, WebVTT tracks per language, alt
// text and playback hints for the frontend. No transcoding: the server stores and serves the bytes it was given.
import { defineFieldType, keyNames, setting, type AnyField, type FieldIssue, type NormalizeCtx, type ValueCtx } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkSettings, settingPath } from '../check.ts'
import type { FieldDef } from '../../types.ts'
import { formatBytes, uploadHint } from '../shared/values.ts'
import { embedProvider } from './media.ts'
import { normalizeTranscript, validateTranscript } from './audio.ts' // TES-457

/** Sources a video field can take: an upload, or (with `options.external`) one of the external providers. */
export const VIDEO_PROVIDERS = ['youtube', 'vimeo', 'mux', 'hls', 'url'] as const
export type VideoProvider = (typeof VIDEO_PROVIDERS)[number]
export const VIDEO_TRACK_KINDS = ['subtitles', 'captions', 'descriptions', 'chapters'] as const
const HINTS = ['autoplay', 'loop', 'muted', 'controls', 'playsInline'] as const
const NUMBERS = ['duration', 'width', 'height', 'posterTime'] as const
const STRINGS = ['codec', 'mimeType', 'description', 'provider'] as const
const VIDEO_KEYS = new Set(['_type', '_key', 'asset', 'url', 'embed', 'poster', 'tracks', 'alt', 'transcript', ...HINTS, ...NUMBERS, ...STRINGS])
const TRACK_KEYS = new Set(['_type', '_key', 'kind', 'lang', 'label', 'asset', 'default'])
/** BCP 47 language tags as `<track srclang>` takes them: en, pt-BR, zh-Hant. */
const LANG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/
const EMBED_DEF: FieldDef = { name: 'embed', type: 'embed' }
const POSTER_DEF: FieldDef = { name: 'poster', type: 'image' }

/**
 * The provider of an external video URL: youtube and vimeo (the `embed` resolver's own detection), mux
 * (stream.mux.com), hls (a `.m3u8` playlist) or url (any other http(s) URL: a video file). Undefined for anything that
 * is not an http(s) URL.
 */
export function videoProvider(url: string): VideoProvider | undefined {
  let u: URL
  try { u = new URL(url) } catch { return undefined }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return undefined
  const p = embedProvider(url)
  if (p === 'youtube' || p === 'vimeo') return p
  if (u.hostname.toLowerCase() === 'stream.mux.com') return 'mux'
  if (/\.m3u8$/i.test(u.pathname)) return 'hls'
  return 'url'
}

/** `options.external`: false (default, uploads only), true (any external source) or a list of providers. */
export function allowedExternal(f: AnyField): VideoProvider[] {
  const v = setting<unknown>(f, 'external')
  if (v === true) return [...VIDEO_PROVIDERS]
  if (Array.isArray(v)) return v.filter((x): x is VideoProvider => (VIDEO_PROVIDERS as readonly string[]).includes(x as string))
  return []
}

const fileRef = (v: unknown) => {
  if (typeof v === 'string') return { _type: 'reference', _ref: v }
  if (isObj(v)) {
    if (typeof v._id === 'string' && !v._ref) return { _type: 'reference', _ref: v._id }
    v._type = 'reference'
  }
  return v
}

function normalizeVideo(v: unknown, f: AnyField, ctx: NormalizeCtx): unknown {
  if (typeof v === 'string') {
    const s = v.trim()
    if (!s) return undefined
    if (s.startsWith('file-')) return { _type: 'video', asset: { _type: 'reference', _ref: s } }
    const provider = videoProvider(s)
    return provider ? { _type: 'video', url: s, provider } : v
  }
  if (!isObj(v)) return v
  v._type ??= 'video'
  if (v.asset !== undefined) v.asset = fileRef(v.asset)
  if (typeof v.url === 'string') {
    v.url = v.url.trim()
    const p = videoProvider(v.url as string)
    if (p) v.provider = p // derived from the URL, never trusted from the input
  } else if (v.url === undefined && v.asset !== undefined) delete v.provider
  if (v.embed !== undefined) v.embed = ctx.value(EMBED_DEF, v.embed)
  if (typeof v.poster === 'string' && v.poster.startsWith('image-')) v.poster = { _type: 'image', asset: { _type: 'reference', _ref: v.poster } }
  else if (v.poster !== undefined) v.poster = ctx.value(POSTER_DEF, v.poster)
  if (Array.isArray(v.tracks)) {
    for (const t of v.tracks) {
      if (!isObj(t)) continue
      t._type = 'videoTrack'
      if (t.lang === undefined && typeof t.srclang === 'string') { t.lang = t.srclang; delete t.srclang }
      if (t.kind === undefined) t.kind = 'subtitles'
      if (t.asset !== undefined) t.asset = fileRef(t.asset)
    }
  }
  normalizeTranscript(v)
  if (f.fields) ctx.fields(f.fields, v)
  return v
}

function validateVideo(value: unknown, f: AnyField, ctx: ValueCtx): FieldIssue[] {
  if (!isObj(value)) return [ctx.mismatch('{"_type":"video","asset":{"_ref":"file-…"}} or {"_type":"video","url":"https://…"}', value)]
  const out: FieldIssue[] = []
  const hasAsset = value.asset !== undefined, hasUrl = value.url !== undefined && value.url !== ''
  if (hasAsset && hasUrl) out.push({ code: 'video_source_conflict', level: 'error', at: 'url', message: 'A video has either an uploaded asset or an external url, not both', hint: 'Remove "url" to play the upload, or "asset" to play the external source' })
  if (hasAsset) {
    if (isObj(value.asset)) ctx.asset('file', value.asset._ref, setting<string>(f, 'accept') ?? 'video/*', 'asset', setting<number>(f, 'maxSize'))
    else out.push({ code: 'type_mismatch', level: 'error', at: 'asset', received: value.asset, message: 'asset must be a reference to a file asset', hint: uploadHint('file', 'then reference its _id: { "_type": "video", "asset": { "_type": "reference", "_ref": "<file id>" } } (upload_asset returns it as videoValue)') })
  }
  if (hasUrl) {
    const provider = typeof value.url === 'string' ? videoProvider(value.url) : undefined
    if (!provider) out.push({ code: 'invalid_video_url', level: 'error', at: 'url', received: value.url, stop: true, message: 'url must be an http(s) URL' })
    else {
      const allowed = allowedExternal(f)
      if (!allowed.includes(provider)) {
        out.push({ code: 'video_source_not_allowed', level: 'error', at: 'url', received: provider,
          message: allowed.length ? `${provider} sources are not allowed here` : 'This field takes uploaded videos only',
          hint: allowed.length ? `Allowed external sources: ${allowed.join(', ')}` : `${uploadHint('file', 'then reference its _id as asset._ref (upload_asset returns the value as videoValue)')}; or set options.external on the field` })
      }
    }
  }
  if (isObj(value.embed)) ctx.value(EMBED_DEF, value.embed, 'embed')
  else if (value.embed !== undefined) out.push({ code: 'type_mismatch', level: 'error', at: 'embed', message: 'embed must be the resolved embed object' })
  if (value.poster !== undefined) ctx.value(POSTER_DEF, value.poster, 'poster')
  for (const k of NUMBERS) {
    const n = value[k]
    if (n !== undefined && (typeof n !== 'number' || !Number.isFinite(n) || n < 0)) out.push({ code: 'type_mismatch', level: 'error', at: k, received: n, message: `${k} must be a number ≥ 0` })
  }
  for (const k of STRINGS) if (value[k] !== undefined && typeof value[k] !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: k, message: `${k} must be a string` })
  if (value.alt !== undefined && typeof value.alt !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: 'alt', message: 'alt must be a string' })
  for (const k of HINTS) if (value[k] !== undefined && typeof value[k] !== 'boolean') out.push({ code: 'type_mismatch', level: 'error', at: k, message: `${k} must be true or false` })
  // Browsers block autoplay with sound: an autoplaying video must be muted to start.
  if (value.autoplay === true && value.muted !== true && value.provider !== 'youtube' && value.provider !== 'vimeo') {
    out.push({ code: 'video_autoplay_unmuted', level: 'warning', at: 'autoplay', message: 'Browsers start a video on their own only when it is muted', hint: 'Set "muted": true as well' })
  }
  if (value.tracks !== undefined) {
    if (!Array.isArray(value.tracks)) out.push({ code: 'type_mismatch', level: 'error', at: 'tracks', message: 'tracks must be an array of { kind, lang, asset }' })
    else validateTracks(value.tracks, ctx, out)
  }
  if (value.transcript !== undefined) validateTranscript(value.transcript, out)
  const fields = f.fields ?? []
  for (const k of Object.keys(value)) if (!VIDEO_KEYS.has(k) && !fields.some((x) => x.name === k)) out.push({ code: 'unknown_field', level: 'warning', at: k, expected: [...keyNames(VIDEO_KEYS), ...fields.map((x) => x.name)] })
  if (fields.length) ctx.fields(fields, value, new Set([...VIDEO_KEYS].filter((k) => !fields.some((x) => x.name === k))))
  return out
}

function validateTracks(tracks: unknown[], ctx: ValueCtx, out: FieldIssue[]) {
  const seen = new Set<string>()
  let defaults = 0
  tracks.forEach((t, i) => {
    const at = (k?: string) => `tracks[${i}]${k ? `.${k}` : ''}`
    if (!isObj(t)) { out.push({ code: 'type_mismatch', level: 'error', at: at(), message: 'A track is { kind, lang, asset }' }); return }
    if (!(VIDEO_TRACK_KINDS as readonly string[]).includes(t.kind as string)) out.push({ code: 'invalid_video_track', level: 'error', at: at('kind'), received: t.kind, message: `kind must be one of ${VIDEO_TRACK_KINDS.join(', ')}` })
    if (typeof t.lang !== 'string' || !LANG_RE.test(t.lang)) out.push({ code: 'invalid_video_track', level: 'error', at: at('lang'), received: t.lang, message: 'lang must be a language tag such as "en" or "pt-BR"' })
    if (t.label !== undefined && typeof t.label !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: at('label'), message: 'label must be a string' })
    if (t.default !== undefined && typeof t.default !== 'boolean') out.push({ code: 'type_mismatch', level: 'error', at: at('default'), message: 'default must be true or false' })
    if (t.default === true) defaults++
    if (!isObj(t.asset)) out.push({ code: 'invalid_video_track', level: 'error', at: at('asset'), received: t.asset, message: 'A track needs its WebVTT file', hint: 'Upload the .vtt file with upload_asset and use {"_type":"reference","_ref":"file-…"}' })
    else ctx.asset('file', t.asset._ref, 'text/vtt', at('asset'))
    const id = `${String(t.kind)}:${String(t.lang)}`
    if (seen.has(id)) out.push({ code: 'duplicate_video_track', level: 'warning', at: at('lang'), message: `Two ${String(t.kind)} tracks in ${String(t.lang)}`, hint: 'Give each language one track per kind' })
    seen.add(id)
    for (const k of Object.keys(t)) if (!TRACK_KEYS.has(k)) out.push({ code: 'unknown_field', level: 'warning', at: at(k), expected: keyNames(TRACK_KEYS) }) // TES-719: the nearest name in the hint
  })
  if (defaults > 1) out.push({ code: 'invalid_video_track', level: 'warning', at: 'tracks', message: 'More than one track is marked default', hint: 'Browsers show only the first default track' })
}

export const videoType = defineFieldType({
  name: 'video', title: 'Video', category: 'content',
  description: 'A video: an uploaded file asset or (options.external) a YouTube, Vimeo, HLS, Mux or video file URL, with a poster image, metadata (duration, width, height, codec), WebVTT tracks per language, alt text and playback hints: ' +
    '{ _type: "video", asset?, url?, provider?, embed?, poster?, duration?, width?, height?, codec?, mimeType?, tracks?: [{ kind, lang, label?, asset, default? }], alt?, description?, transcript?, autoplay?, loop?, muted?, controls?, playsInline? }. ' +
    'transcript ({ text, lang?, segments?: [{ start, end, text }] }) of an uploaded video comes from transcribe_asset; it is served as WebVTT for a captions <track>.',
  checkDef(f, ctx) {
    const out = checkSettings(f, ctx.path, { accept: 'string', maxSize: 'number' })
    if (Array.isArray(f.fields)) ctx.checkFields(f.fields, `${ctx.path}.fields`)
    const ext = setting<unknown>(f, 'external')
    if (ext !== undefined && typeof ext !== 'boolean' && !(Array.isArray(ext) && ext.every((x) => (VIDEO_PROVIDERS as readonly string[]).includes(x as string)))) {
      out.push({ path: settingPath(f, 'external', ctx.path), message: `external must be true, false or a list of: ${VIDEO_PROVIDERS.join(', ')}` })
    }
    return out
  },
  isEmpty: (v) => isObj(v) && !isObj(v.asset) && (typeof v.url !== 'string' || v.url === ''),
  validate: validateVideo,
  normalize: normalizeVideo,
  tsType: (f, ctx) => (f.fields?.length ? `SepareVideo & ${ctx.objectLiteral(f.fields)}` : 'SepareVideo'),
  agentHint: (f) => {
    const ext = allowedExternal(f)
    return '{"_type":"video","asset":{"_type":"reference","_ref":"file-…"},"poster"?:<imageValue>,"tracks"?:[{"kind":"subtitles","lang":"en","asset":{"_type":"reference","_ref":"file-…"}}],"alt"?:"…","muted"?:true}; ' +
      'upload the video with upload_asset and use its "videoValue" (a file asset id string is accepted); tracks are WebVTT files uploaded the same way' +
      (ext.length ? `; or an external source {"_type":"video","url":"https://…"} (${ext.join(', ')}), a plain URL string is accepted`
        // TES-391: the schema digest asks once per type; the type line shows video(+youtube|…) where links are allowed.
        : f.options === undefined ? '; where the schema shows video(+youtube|vimeo|…) a link works too: {"_type":"video","url":"https://…"}' : '')
  },
  describe: (f) => {
    const ext = allowedExternal(f)
    const max = setting<number>(f, 'maxSize')
    const extra = (f.fields ?? []).map((x) => x.name)
    return `video${extra.length ? `{${extra.join(',')}}` : ''}${ext.length ? `(+${ext.join('|')})` : ''}${typeof max === 'number' ? ` ≤${formatBytes(max)}` : ''}`
  },
  translatable: () => false,
  fromForm: (s) => (s === '' ? undefined : s.startsWith('file-') ? s : { _type: 'video', url: s }),
  groq: 'separe::videoSrc(video) is the URL to play (an <iframe> player URL for YouTube and Vimeo), separe::videoPoster(video, {"w": 1280}) the poster URL, separe::videoTracks(video) the <track> list [{kind, srclang, label, src, default}].',
  optionsSchema: {
    type: 'object',
    properties: {
      external: { title: 'External sources', description: 'true allows YouTube, Vimeo, HLS, Mux and video file URLs; a list allows only those', anyOf: [{ type: 'boolean' }, { type: 'array', items: { type: 'string', enum: [...VIDEO_PROVIDERS] } }] },
      accept: { type: 'string', default: 'video/*', title: 'Accepted MIME types' },
      maxSize: { type: 'integer', minimum: 1, title: 'Maximum file size (bytes)' },
    },
  },
})
