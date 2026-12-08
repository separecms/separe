// Audio field (audio-field): a first-class field type like `video`. The value references an uploaded audio file (a file
// asset in the media library, played with Range requests) and carries what a website needs to present it: a title and
// description, an optional cover image, the duration, MIME type and codec (read from the file's header at upload or by
// the browser), chapters and (TES-457) the transcript: text and timed segments, filled by Transcribe in the Studio or the
// MCP tool transcribe_asset (src/media/transcribe.ts), editable, searchable and served as WebVTT. No transcoding: the
// server stores and serves the bytes it was given.
import { defineFieldType, keyNames, setting, type AnyField, type FieldIssue, type NormalizeCtx, type ValueCtx } from '../registry.ts'
import { isObj } from '../../../lib/json.ts'
import { checkSettings, settingPath } from '../check.ts'
import type { FieldDef } from '../../types.ts'
import { formatBytes, uploadHint } from '../shared/values.ts'

const NUMBERS = ['duration'] as const
const STRINGS = ['title', 'description', 'mimeType', 'codec'] as const
const AUDIO_KEYS = new Set(['_type', '_key', 'asset', 'cover', 'chapters', 'transcript', ...NUMBERS, ...STRINGS])
const CHAPTER_KEYS = new Set(['_type', '_key', 'start', 'title'])
const TRANSCRIPT_KEYS = new Set(['_type', 'text', 'lang', 'segments'])
const SEGMENT_KEYS = new Set(['_type', '_key', 'start', 'end', 'text'])
/** BCP 47 language tags: en, pt-BR, zh-Hant. */
const LANG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/
const COVER_DEF: FieldDef = { name: 'cover', type: 'image' }

/** "1:05", "01:02:03" or "75.5" → seconds; numbers pass through. Undefined when it is not a time. */
export function parseTime(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  if (typeof v !== 'string') return undefined
  const s = v.trim()
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s)
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(s)
  if (!m) return undefined
  const h = Number(m[1] ?? 0), min = Number(m[2]), sec = Number(m[3])
  return min < 60 && sec < 60 ? h * 3600 + min * 60 + sec : undefined
}

/** 75 → "1:15", 3725 → "1:02:05". */
export function formatTime(seconds: number): string {
  const t = Math.round(seconds), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = String(t % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

const fileRef = (v: unknown) => {
  if (typeof v === 'string') return { _type: 'reference', _ref: v }
  if (isObj(v)) {
    if (typeof v._id === 'string' && !v._ref) return { _type: 'reference', _ref: v._id }
    v._type = 'reference'
  }
  return v
}

/** options.cover (default true): false hides the cover image. */
const coverAllowed = (f: AnyField) => setting<unknown>(f, 'cover') !== false

function normalizeAudio(v: unknown, f: AnyField, ctx: NormalizeCtx): unknown {
  if (typeof v === 'string') {
    const s = v.trim()
    if (!s) return undefined
    return s.startsWith('file-') ? { _type: 'audio', asset: { _type: 'reference', _ref: s } } : v
  }
  if (!isObj(v)) return v
  v._type ??= 'audio'
  if (v.asset !== undefined) v.asset = fileRef(v.asset)
  if (typeof v.cover === 'string' && v.cover.startsWith('image-')) v.cover = { _type: 'image', asset: { _type: 'reference', _ref: v.cover } }
  else if (v.cover !== undefined) v.cover = ctx.value(COVER_DEF, v.cover)
  if (Array.isArray(v.chapters)) {
    for (const c of v.chapters) {
      if (!isObj(c)) continue
      c._type = 'audioChapter'
      const t = parseTime(c.start)
      if (t !== undefined) c.start = Math.round(t * 1000) / 1000
    }
  }
  normalizeTranscript(v)
  if (f.fields) ctx.fields(f.fields, v)
  return v
}

function validateAudio(value: unknown, f: AnyField, ctx: ValueCtx): FieldIssue[] {
  if (!isObj(value)) return [ctx.mismatch('{"_type":"audio","asset":{"_ref":"file-…"}}', value)]
  const out: FieldIssue[] = []
  let duration = typeof value.duration === 'number' ? value.duration : undefined
  if (value.asset !== undefined) {
    if (isObj(value.asset)) {
      ctx.asset('file', value.asset._ref, setting<string>(f, 'accept') ?? 'audio/*', 'asset', setting<number>(f, 'maxSize'))
      // The server's own reading of the file wins over the value's copy.
      const a = typeof value.asset._ref === 'string' ? ctx.lookup(value.asset._ref) : undefined
      if (typeof a?.duration === 'number') duration = a.duration
    } else out.push({ code: 'type_mismatch', level: 'error', at: 'asset', received: value.asset, message: 'asset must be a reference to a file asset', hint: uploadHint('file', 'then reference its _id: { "_type": "audio", "asset": { "_type": "reference", "_ref": "<file id>" } } (upload_asset returns it as audioValue)') })
  }
  for (const k of NUMBERS) {
    const n = value[k]
    if (n !== undefined && (typeof n !== 'number' || !Number.isFinite(n) || n < 0)) out.push({ code: 'type_mismatch', level: 'error', at: k, received: n, message: `${k} must be a number of seconds ≥ 0` })
  }
  for (const k of STRINGS) if (value[k] !== undefined && typeof value[k] !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: k, message: `${k} must be a string` })
  const max = setting<number>(f, 'maxDuration')
  if (typeof max === 'number' && max > 0 && typeof duration === 'number' && duration > max + 0.5) {
    out.push({ code: 'audio_too_long', level: 'error', at: 'asset', received: duration,
      message: `The audio is ${formatTime(duration)} long; this field takes at most ${formatTime(max)}`, hint: `Trim it or upload a shorter file (options.maxDuration is ${max} seconds)` })
  }
  if (value.cover !== undefined) {
    if (!coverAllowed(f)) out.push({ code: 'audio_cover_disabled', level: 'warning', at: 'cover', message: 'This field has no cover image (options.cover is false)', hint: 'Remove "cover"' })
    ctx.value(COVER_DEF, value.cover, 'cover')
  }
  if (value.chapters !== undefined) {
    if (!Array.isArray(value.chapters)) out.push({ code: 'type_mismatch', level: 'error', at: 'chapters', message: 'chapters must be an array of { start, title }' })
    else validateChapters(value.chapters, duration, out)
  }
  if (value.transcript !== undefined) validateTranscript(value.transcript, out)
  const fields = f.fields ?? []
  for (const k of Object.keys(value)) if (!AUDIO_KEYS.has(k) && !fields.some((x) => x.name === k)) out.push({ code: 'unknown_field', level: 'warning', at: k, expected: [...keyNames(AUDIO_KEYS), ...fields.map((x) => x.name)] })
  if (fields.length) ctx.fields(fields, value, new Set([...AUDIO_KEYS].filter((k) => !fields.some((x) => x.name === k))))
  return out
}

function validateChapters(chapters: unknown[], duration: number | undefined, out: FieldIssue[]) {
  let last = -1
  chapters.forEach((c, i) => {
    const at = (k?: string) => `chapters[${i}]${k ? `.${k}` : ''}`
    if (!isObj(c)) { out.push({ code: 'type_mismatch', level: 'error', at: at(), message: 'A chapter is { start, title }' }); return }
    const start = c.start
    if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) {
      out.push({ code: 'invalid_audio_chapter', level: 'error', at: at('start'), received: start, message: 'start must be a number of seconds ≥ 0', hint: 'Use seconds (75) or a time ("1:15")' })
    } else {
      if (typeof duration === 'number' && start > duration) out.push({ code: 'invalid_audio_chapter', level: 'warning', at: at('start'), received: start, message: `The chapter starts after the end of the audio (${formatTime(duration)})` })
      if (start < last) out.push({ code: 'invalid_audio_chapter', level: 'warning', at: at('start'), received: start, message: 'Chapters are not in time order', hint: 'Sort the chapters by start' })
      last = start
    }
    if (typeof c.title !== 'string' || !c.title.trim()) out.push({ code: 'invalid_audio_chapter', level: 'error', at: at('title'), received: c.title, message: 'A chapter needs a title' })
    for (const k of Object.keys(c)) if (!CHAPTER_KEYS.has(k)) out.push({ code: 'unknown_field', level: 'warning', at: at(k), expected: keyNames(CHAPTER_KEYS) }) // TES-719: the nearest name in the hint
  })
}

/** TES-457: `transcript` of an audio or video value: its _type, and times given as "1:05" become seconds. */
export function normalizeTranscript(v: Record<string, unknown>) {
  if (!isObj(v.transcript)) return
  v.transcript._type = 'audioTranscript'
  if (Array.isArray(v.transcript.segments)) {
    for (const s of v.transcript.segments) {
      if (!isObj(s)) continue
      for (const k of ['start', 'end'] as const) { const t = parseTime(s[k]); if (t !== undefined) s[k] = t }
    }
  }
}

/** TES-457: the transcript of an audio or video value: { text?, lang?, segments?: [{ start, end, text }] }. */
export function validateTranscript(t: unknown, out: FieldIssue[]) {
  if (!isObj(t)) { out.push({ code: 'type_mismatch', level: 'error', at: 'transcript', message: 'transcript must be { text?, lang?, segments? }' }); return }
  if (t.text !== undefined && typeof t.text !== 'string') out.push({ code: 'type_mismatch', level: 'error', at: 'transcript.text', message: 'text must be a string' })
  if (t.lang !== undefined && (typeof t.lang !== 'string' || !LANG_RE.test(t.lang))) out.push({ code: 'invalid_audio_transcript', level: 'error', at: 'transcript.lang', received: t.lang, message: 'lang must be a language tag such as "en" or "pt-BR"' })
  if (t.segments !== undefined) {
    if (!Array.isArray(t.segments)) out.push({ code: 'type_mismatch', level: 'error', at: 'transcript.segments', message: 'segments must be an array of { start, end, text }' })
    else t.segments.forEach((s, i) => {
      const at = `transcript.segments[${i}]`
      if (!isObj(s)) { out.push({ code: 'type_mismatch', level: 'error', at, message: 'A segment is { start, end, text }' }); return }
      const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0
      if (!ok(s.start) || !ok(s.end) || (s.end as number) < (s.start as number)) out.push({ code: 'invalid_audio_transcript', level: 'error', at, message: 'A segment needs start ≤ end, in seconds' })
      if (typeof s.text !== 'string') out.push({ code: 'invalid_audio_transcript', level: 'error', at: `${at}.text`, message: 'A segment needs its text' })
      for (const k of Object.keys(s)) if (!SEGMENT_KEYS.has(k)) out.push({ code: 'unknown_field', level: 'warning', at: `${at}.${k}`, expected: keyNames(SEGMENT_KEYS) })
    })
  }
  for (const k of Object.keys(t)) if (!TRANSCRIPT_KEYS.has(k)) out.push({ code: 'unknown_field', level: 'warning', at: `transcript.${k}`, expected: keyNames(TRANSCRIPT_KEYS) })
}

export const audioType = defineFieldType({
  name: 'audio', title: 'Audio', category: 'content',
  description: 'An audio file (a podcast episode, a narrated article, an interview): an uploaded file asset with a title, description, cover image, duration, MIME type, codec and chapters: ' +
    '{ _type: "audio", asset, title?, description?, cover?, duration?, mimeType?, codec?, chapters?: [{ start, title }], transcript? }. transcript ({ text, lang?, segments?: [{ start, end, text }] }) comes from transcribe_asset (or the Studio\'s Transcribe) and stays editable.',
  checkDef(f, ctx) {
    const out = checkSettings(f, ctx.path, { accept: 'string', maxSize: 'number', maxDuration: 'number', cover: 'boolean' })
    if (Array.isArray(f.fields)) ctx.checkFields(f.fields, `${ctx.path}.fields`)
    for (const k of ['maxSize', 'maxDuration']) {
      const v = setting<unknown>(f, k)
      if (typeof v === 'number' && Number.isFinite(v) && v <= 0) out.push({ path: settingPath(f, k, ctx.path), message: `${k} must be greater than 0` })
    }
    const accept = setting<unknown>(f, 'accept')
    if (typeof accept === 'string' && accept.split(',').map((s) => s.trim().toLowerCase()).some((p) => p.startsWith('image/') || p.startsWith('video/'))) {
      out.push({ path: settingPath(f, 'accept', ctx.path), message: 'accept lists audio types (audio/*, audio/mpeg, .mp3); use a video or image field for other media' })
    }
    return out
  },
  isEmpty: (v) => isObj(v) && !isObj(v.asset),
  validate: validateAudio,
  normalize: normalizeAudio,
  tsType: (f, ctx) => (f.fields?.length ? `SepareAudio & ${ctx.objectLiteral(f.fields)}` : 'SepareAudio'),
  agentHint: (f) => '{"_type":"audio","asset":{"_type":"reference","_ref":"file-…"},"title"?:"…"' + (coverAllowed(f) ? ',"cover"?:<imageValue>' : '') + ',"chapters"?:[{"start":"0:00","title":"Intro"}]}; ' +
    'upload the audio with upload_asset and use its "audioValue" (it carries duration, mimeType and codec); a file asset id string is accepted',
  describe: (f) => {
    const max = setting<number>(f, 'maxSize'), long = setting<number>(f, 'maxDuration')
    const extra = (f.fields ?? []).map((x) => x.name)
    return `audio${extra.length ? `{${extra.join(',')}}` : ''}${typeof long === 'number' ? ` ≤${formatTime(long)}` : ''}${typeof max === 'number' ? ` ≤${formatBytes(max)}` : ''}`
  },
  translatable: () => false,
  fromForm: (s) => (s === '' ? undefined : s),
  groq: 'audio.asset->url is the file to play, audio.asset->mimeType its type; duration is in seconds; cover is an image (separe::imageUrl(audio.cover, {"w": 600})); audio.transcript.text is the transcript, audio.transcript.segments its timed lines (WebVTT: GET /p/<project>/v1/transcripts/<dataset>/<document id>.vtt?field=<path>).',
  optionsSchema: {
    type: 'object',
    properties: {
      accept: { type: 'string', default: 'audio/*', title: 'Accepted MIME types' },
      maxSize: { type: 'integer', minimum: 1, title: 'Maximum file size (bytes)' },
      maxDuration: { type: 'number', exclusiveMinimum: 0, title: 'Maximum duration (seconds)' },
      cover: { type: 'boolean', default: true, title: 'Cover image', description: 'false hides the cover image' },
    },
  },
})
