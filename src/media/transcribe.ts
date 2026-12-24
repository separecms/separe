// TES-457: transcripts of audio and video files. One audio or video asset → { text, lang, segments } through the
// project's AI provider when it can transcribe (OpenAI, OpenRouter and OpenAI-compatible /audio/transcriptions, e.g.
// whisper-1; Anthropic cannot), under the project's AI governance: the AI module, ai:use, the budget and the AI log
// (feature "transcribe"; src/ai/access.ts).
//
// The transcript is stored on the field value (`transcript` of an audio or video field), where it is editable in the
// Studio, searchable (src/search/extract.ts) and served as WebVTT (transcriptVtt; GET …/transcript.vtt). The service
// itself writes nothing unless the caller names a document and a field (the MCP tool's documentId and path), and then
// only the draft, through ContentService.
//
// Privacy: private files (form uploads) are never sent; files of a private dataset only when the project's AI settings
// allow it (settings.ai.privateMedia, Settings › AI › Advanced).
//
// Size: a provider takes at most 25 MB per request (OpenAI). Longer MP3 and WAV files are split without decoding (MP3 at
// frame boundaries, WAV at sample boundaries) into parts under that limit, transcribed one after the other and joined
// with their time offsets. Other formats over the limit are refused with a hint (no ffmpeg on the server).
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { FieldDef, TypeDef } from '../schema/types.ts'
import { readFile } from 'node:fs/promises'
import { SepareError, documentNotFound } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { assertCan } from '../auth/permissions.ts'
import { aiProvider, aiStatus, type AiCallOptions } from '../ai/access.ts'
import { assertMediaMaySend as assertDatasetMediaMaySend } from '../ai/media-privacy.ts'
import type { Access } from '../auth/permissions.ts'
import { TRANSCRIPTION_HINT, transcriptionPerMinute, type TranscriptSegment } from '../ai/provider.ts'
import { BITRATES, RATES } from './probe.ts'
import { tightestBudget } from '../ai/budget.ts'
import { projectAiSettings } from '../ai/access.ts'
import { recordAiUsage } from '../ai/log.ts'
import { agents } from '../agent/index.ts'
import { blobLocalPath } from './media.ts'

const MB = 1024 * 1024
/** What one provider request may carry (OpenAI: 25 MB); parts stay a little under it. */
export const TRANSCRIBE_PART_BYTES = 24 * MB
/** The largest file the server transcribes (split into parts). */
export const TRANSCRIBE_MAX_BYTES = 200 * MB
/** The limits in effect (tests lower them to exercise splitting without 25 MB fixtures). */
export const transcribeLimits = { partBytes: TRANSCRIBE_PART_BYTES, maxBytes: TRANSCRIBE_MAX_BYTES }
/** Formats a part may be sent in (what /audio/transcriptions takes). */
const SENDABLE = /^(audio\/(mpeg|mp3|mp4|m4a|x-m4a|aac|wav|x-wav|wave|vnd\.wave|webm|ogg|opus|flac|x-flac)|video\/(mp4|webm|mpeg|quicktime))$/
export const WAV = new Set(['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'])
/** Can a file of this type be sent to /audio/transcriptions? (Every WAV type above is.) */
export const sendable = (mimeType: string) => SENDABLE.test(mimeType)

/** The stored shape (audio-field and video-field `transcript`). */
export interface Transcript { _type: 'audioTranscript'; text: string; lang?: string; segments: { _key: string; start: number; end: number; text: string }[] }

export interface TranscribeInput { assetId: string; lang?: string; prompt?: string; dryRun?: boolean }
export interface TranscribeAnswer {
  assetId: string
  dryRun: boolean
  /** The transcript (not on a dry run). */
  transcript?: Transcript
  model: string | null
  provider: string | null
  /** Seconds of audio: what the provider reported, else the file's header. */
  duration: number | null
  /** Provider requests the file needs (it is split above TRANSCRIBE_PART_BYTES). */
  parts: number
  bytes: number
  costUsd: number | null
  estimatedCostUsd?: number | null
  /** The estimate uses the default per-minute price (a model without a price) or the file size (no duration in its header). */
  costEstimated?: boolean
  message?: string
}

const round3 = (n: number) => Math.round(n * 1000) / 1000
const key = () => Math.random().toString(36).slice(2, 10)

// ------------------------------------------------------------------------------------------------ access checks

/** An audio or video file asset the caller may read, or a coded error. */
export function transcribableAsset(app: App, ctx: Ctx, id: unknown): Doc {
  if (typeof id !== 'string' || !id) throw new SepareError(400, 'bad_request', 'assetId is required', { hint: 'Audio and video files have ids like file-<sha1>-mp3; list them with list_assets { kind: "audio" }' })
  const doc = app.content.documentsFor(ctx, [id])[0]
  if (!doc || doc._type !== 'separe.fileAsset') throw new SepareError(404, 'not_found', `File asset ${id} not found`, { hint: 'Audio and video files have ids like file-<sha1>-mp3; list them with list_assets { kind: "audio" }' })
  const mime = String(doc.mimeType ?? '')
  if (!/^(audio|video)\//.test(mime)) throw new SepareError(422, 'transcription_unsupported_asset', `${id} is ${mime || 'not an audio or video file'}; only audio and video files have speech to transcribe`, { hint: 'Pass the asset of an audio or video field' })
  return doc
}

/** Private files never leave the server; files of a private dataset only with settings.ai.privateMedia (src/ai/media-privacy.ts). */
export function assertMediaMaySend(app: App, ctx: Ctx, doc: Doc) {
  assertDatasetMediaMaySend(app, ctx.project.id, ctx.ds, doc)
}

// ------------------------------------------------------------------------------------------------ splitting

export interface AudioPart { bytes: Uint8Array; offset: number; mimeType: string; filename: string }

/** The parts a file is sent in: the whole file when it fits, else MP3 frames or WAV samples cut under `maxPart`. */
export function splitAudio(bytes: Uint8Array, mimeType: string, filename: string, maxPart = transcribeLimits.partBytes): AudioPart[] {
  if (bytes.byteLength <= maxPart) return [{ bytes, offset: 0, mimeType, filename }]
  const stem = filename.replace(/\.[^.]+$/, '') || 'audio'
  const parts = mimeType === 'audio/mpeg' || mimeType === 'audio/mp3' ? splitMp3(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), maxPart)
    : WAV.has(mimeType) ? splitWav(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), maxPart) : null
  if (!parts) throw tooLargeToSend(bytes.byteLength, mimeType, maxPart)
  const ext = mimeType === 'audio/mpeg' || mimeType === 'audio/mp3' ? 'mp3' : 'wav'
  return parts.map((p, i) => ({ bytes: new Uint8Array(p.bytes), offset: p.offset, mimeType, filename: `${stem}-part${i + 1}.${ext}` }))
}

/** MP3 and WAV are split into parts; other formats must fit one request. */
export const splittable = (mimeType: string) => mimeType === 'audio/mpeg' || mimeType === 'audio/mp3' || WAV.has(mimeType)

function tooLargeToSend(bytes: number, mimeType: string, maxPart = transcribeLimits.partBytes): SepareError {
  return new SepareError(413, 'transcription_too_large', `The file is ${(bytes / MB).toFixed(1)} MB; a transcription request takes at most ${+(maxPart / MB).toFixed(2)} MB, and only MP3 and WAV files are split into parts`, {
    details: { bytes, maxPartBytes: maxPart, mimeType },
    hint: 'Convert the recording to MP3 (64 kb/s mono keeps speech clear and makes an hour about 29 MB) and upload that, or upload shorter parts',
  })
}

/** One MPEG audio frame header at `p`: its length in bytes and its duration in seconds; null when there is none. */
function mp3Frame(b: Buffer, p: number): { length: number; seconds: number } | null {
  if (p + 4 > b.byteLength || b[p] !== 0xff || (b[p + 1] & 0xe0) !== 0xe0) return null
  const verBits = (b[p + 1] >> 3) & 3, layerBits = (b[p + 1] >> 1) & 3
  if (verBits === 1 || layerBits === 0) return null
  const layer = 4 - layerBits, v = verBits === 3 ? 1 : 2
  const kbps = (BITRATES[`${v}-${layer}`] ?? [])[(b[p + 2] >> 4) & 15] ?? 0
  const rate = RATES[verBits]?.[(b[p + 2] >> 2) & 3]
  if (!kbps || !rate) return null // free-format or reserved: cannot be walked
  const pad = (b[p + 2] >> 1) & 1
  const samples = layer === 1 ? 384 : layer === 3 && v === 2 ? 576 : 1152
  const length = layer === 1 ? Math.floor((12 * kbps * 1000) / rate + pad) * 4 : Math.floor(((samples / 8) * kbps * 1000) / rate) + pad
  return length > 4 ? { length, seconds: samples / rate } : null
}

/** Bytes after the last frame an MP3 may end with (ID3v1, APE and Lyrics tags) before it counts as unread audio. */
const MP3_TAIL_SLACK = 64 * 1024

/** A frame at `p` that the next frame confirms (or that ends the file): resynchronising on one 0xFF byte is not enough. */
function confirmedFrame(b: Buffer, p: number) {
  const f = mp3Frame(b, p)
  if (!f) return null
  const next = p + f.length
  return next >= b.byteLength - 4 || mp3Frame(b, next) ? f : null
}

/**
 * MP3 parts cut at frame boundaries (the ID3 tag stays with the first part). Junk between frames (a corrupted run, an
 * embedded chunk) is skipped, however long, and left out of the parts. Null when no frame can be walked; a file whose
 * tail after the last frame is more than MP3_TAIL_SLACK is refused (TES-457: never transcribe part of a file silently).
 */
function splitMp3(b: Buffer, maxPart: number): { bytes: Buffer; offset: number }[] | null {
  let p = 0
  if (b.toString('latin1', 0, 3) === 'ID3') p = 10 + (((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f)) + (b[5] & 0x10 ? 10 : 0)
  const out: { bytes: Buffer; offset: number }[] = []
  let start = 0, startTime = 0, time = 0, frames = 0
  while (p < b.byteLength) {
    let f = mp3Frame(b, p)
    if (!f) {
      // Resynchronise: the next frame header the frame after it confirms, anywhere in the rest of the file.
      let q = b.indexOf(0xff, p + 1)
      while (q >= 0 && !confirmedFrame(b, q)) q = b.indexOf(0xff, q + 1)
      if (q < 0) break
      if (p > start) { out.push({ bytes: b.subarray(start, p), offset: startTime }); start = q; startTime = time } // the junk stays out
      else start = q
      p = q
      f = mp3Frame(b, p)!
    }
    if (p + f.length - start > maxPart && p > start) {
      out.push({ bytes: b.subarray(start, p), offset: startTime })
      start = p; startTime = time
    }
    p += f.length
    time += f.seconds
    frames++
  }
  if (!frames) return null
  if (b.byteLength - Math.min(p, b.byteLength) > MP3_TAIL_SLACK) {
    throw new SepareError(422, 'transcription_unsupported_asset', `${((b.byteLength - p) / MB).toFixed(1)} MB at the end of the MP3 file are not audio frames this server can read, so a transcript would miss them`, {
      details: { bytes: b.byteLength, unread: b.byteLength - p },
      hint: 'Convert the recording to a plain MP3 (constant bit rate) or WAV and upload that',
    })
  }
  out.push({ bytes: b.subarray(start, Math.min(p, b.byteLength)), offset: startTime })
  return out.every((x) => x.bytes.byteLength <= maxPart) ? out : null
}

/** WAV parts: the data chunk cut at whole sample frames, each part with the original `fmt ` chunk and its own header. */
function splitWav(b: Buffer, maxPart: number): { bytes: Buffer; offset: number }[] | null {
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') return null
  let p = 12, fmt: Buffer | null = null, data: { at: number; size: number } | null = null
  while (p + 8 <= b.byteLength) {
    const id = b.toString('latin1', p, p + 4), size = b.readUInt32LE(p + 4)
    if (id === 'fmt ') fmt = b.subarray(p, p + 8 + size)
    if (id === 'data') { data = { at: p + 8, size: Math.min(size, b.byteLength - p - 8) }; break }
    p += 8 + size + (size & 1)
  }
  if (!fmt || !data) return null
  const byteRate = fmt.readUInt32LE(16), align = fmt.readUInt16LE(20)
  if (!byteRate || !align) return null
  const header = 12 + fmt.byteLength + 8
  const per = Math.floor((maxPart - header) / align) * align
  if (per <= 0) return null
  const out: { bytes: Buffer; offset: number }[] = []
  for (let off = 0; off < data.size; off += per) {
    const len = Math.min(per, data.size - off)
    const part = Buffer.alloc(header + len)
    part.write('RIFF', 0, 'latin1'); part.writeUInt32LE(part.byteLength - 8, 4); part.write('WAVE', 8, 'latin1')
    fmt.copy(part, 12)
    part.write('data', 12 + fmt.byteLength, 'latin1'); part.writeUInt32LE(len, 16 + fmt.byteLength)
    b.copy(part, header, data.at + off, data.at + off + len)
    out.push({ bytes: part, offset: off / byteRate })
  }
  return out
}

// ------------------------------------------------------------------------------------------------ the transcript

/** Whisper's language codes; a reported name ("english") maps back to its code through Intl.DisplayNames. */
const LANGUAGE_CODES = 'en zh de es ru ko fr ja pt tr pl ca nl ar sv it id hi fi vi he uk el ms cs ro da hu ta no th ur hr bg lt la mi ml cy sk te fa lv bn sr az sl kn et mk br eu is hy ne mn bs kk sq sw gl mr pa si km sn yo so af oc ka be tg sd gu am yi lo uz fo ht ps tk nn mt sa lb my bo tl mg as tt haw ln ha ba jv su yue'.split(' ')
let names: Map<string, string> | null = null
/** A language as the provider reports it ("english", "en") → a language tag ("en"); undefined when unknown. */
export function languageTag(v: string | undefined): string | undefined {
  if (!v) return undefined
  const s = v.trim().toLowerCase()
  if (/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(s) && (s.length <= 3 || s.includes('-'))) return s
  if (!names) {
    names = new Map()
    try { const dn = new Intl.DisplayNames(['en'], { type: 'language' }); for (const c of LANGUAGE_CODES) { const n = dn.of(c); if (n) names.set(n.toLowerCase(), c) } } catch { /* no Intl data */ }
    for (const [n, c] of [['myanmar', 'my'], ['haitian creole', 'ht'], ['nynorsk', 'nn'], ['javanese', 'jv'], ['cantonese', 'yue'], ['castilian', 'es'], ['flemish', 'nl'], ['moldavian', 'ro']]) names.set(n, c)
  }
  return names.get(s)
}

/** Seconds a line of text takes to say (about 15 characters a second, at least 1.5 s): cues of models without timing. */
export const speakingSeconds = (text: string) => Math.max(1.5, Math.round((text.length / 15) * 10) / 10)

/**
 * TES-457: timed lines from text alone (models that return no segments, such as OpenAI's gpt-4o transcribe models):
 * the text split into sentences, spread over `duration` in proportion to their length (without a duration, at speaking
 * pace). Captions, not a precise alignment.
 */
export function sentenceCues(text: string, duration?: number): TranscriptSegment[] {
  const sentences = text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?…。！？])\s+/).map((x) => x.trim()).filter(Boolean)
  if (!sentences.length) return []
  const weights = sentences.map((x) => Math.max(1, x.length))
  const total = weights.reduce((a, b) => a + b, 0)
  const span = duration && duration > 0 ? duration : sentences.reduce((a, x) => a + speakingSeconds(x), 0)
  const out: TranscriptSegment[] = []
  let t = 0
  sentences.forEach((x, i) => {
    const len = (span * weights[i]) / total
    out.push({ start: round3(t), end: round3(i === sentences.length - 1 ? span : t + len), text: x })
    t += len
  })
  return out
}

/** Parts' segments on one timeline: each part's times move by its offset; a part without segments gets sentence cues. */
export function joinTranscript(parts: { offset: number; text: string; segments: TranscriptSegment[]; duration?: number }[], lang?: string): Transcript {
  const segments: Transcript['segments'] = []
  for (const p of parts) {
    const list = p.segments.length ? p.segments : p.text ? sentenceCues(p.text, p.duration) : []
    for (const s of list) {
      const text = s.text.replace(/\s+/g, ' ').trim()
      if (!text) continue
      segments.push({ _key: key(), start: round3(p.offset + s.start), end: round3(p.offset + Math.max(s.start, s.end)), text })
    }
  }
  const text = parts.map((p) => p.text.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join(' ')
  return { _type: 'audioTranscript', text, ...(lang ? { lang } : {}), segments }
}

/** "00:01:02.345" (WebVTT timestamps always carry hours here). */
function vttTime(seconds: number): string {
  const ms = Math.max(0, Math.round(seconds * 1000))
  const h = Math.floor(ms / 3_600_000), m = Math.floor((ms % 3_600_000) / 60_000), s = Math.floor((ms % 60_000) / 1000)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`
}
/** Cue text: escaped, and with every line break kind (CR, LF, CRLF) one LF, so no blank line can end a cue early. */
const vttText = (t: string) => t.replace(/-->/g, '→').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r\n?/g, '\n').replace(/\n[ \t]*(\n[ \t]*)+/g, '\n')

/**
 * A transcript value as WebVTT (a `<track>` file): one cue per segment. A transcript without segments gets sentence
 * cues spread over `duration` (sentenceCues); an empty one is a file with no cues.
 */
export function transcriptVtt(t: unknown, duration?: number): string {
  const v = isObj(t) ? t : {}
  const segs = Array.isArray(v.segments) ? (v.segments as unknown[]).filter((s): s is Obj => isObj(s) && typeof s.text === 'string' && typeof s.start === 'number') : []
  const lines = ['WEBVTT', '']
  const cues = segs.length ? segs.map((s) => ({ start: s.start as number, end: typeof s.end === 'number' ? Math.max(s.end, s.start as number) : (s.start as number) + speakingSeconds(String(s.text)), text: String(s.text) }))
    : typeof v.text === 'string' && v.text.trim() ? sentenceCues(v.text, duration) : []
  cues.forEach((c, i) => {
    const text = vttText(c.text.trim())
    if (!text) return
    lines.push(String(i + 1), `${vttTime(c.start)} --> ${vttTime(c.end > c.start ? c.end : c.start + speakingSeconds(c.text))}`, text, '')
  })
  return lines.join('\n')
}

// ------------------------------------------------------------------------------------------------ transcribe

/**
 * TES-457: refuse up front (402 ai_budget_exceeded, logged as a budget refusal) when the project's AI budget, or the cap of its organization's connection, has less
 * left than the estimated cost of the whole file.
 */
export function assertBudgetCovers(app: App, by: { access: Access; dataset: string } & Pick<AiCallOptions, 'logAs' | 'details'>, estimateUsd: number, facts: { parts: number; seconds: number; model: string }) {
  const pid = by.access.projectId
  const s = projectAiSettings(app, pid)
  const b = tightestBudget(app, pid, s.budget)
  if (!b || estimateUsd <= b.remainingUsd) return
  const { state: st, error: base } = b
  const err = new SepareError(402, 'ai_budget_exceeded', `This transcription is estimated at ${estimateUsd.toFixed(4)} USD (${Math.max(1, Math.round(facts.seconds / 60))} min, ${facts.parts} request${facts.parts === 1 ? '' : 's'}); ${b.organizationId ? 'less is left of the spending cap of the organization\'s AI connection' : `the project has ${b.remainingUsd.toFixed(4)} USD left of its AI budget`} for ${st.period === 'day' ? 'today' : `this ${st.period}`}`, {
    details: { ...(base.details as object), estimatedCostUsd: estimateUsd, ...(b.organizationId ? {} : { remainingUsd: b.remainingUsd }), ...facts },
    hint: `Nothing was sent. Transcribe a shorter file, wait for the budget to reset (${st.resetsAt}), or ${b.organizationId ? 'an administrator of the organization raises the cap in Organization settings › AI › Connections' : 'an instance admin raises it in Server admin › AI › Projects'}`,
  })
  recordAiUsage(app, { projectId: pid, access: by.access, feature: by.logAs ?? 'transcribe', dataset: by.dataset, status: 'budget', errorCode: err.code, errorMessage: err.message, modelRequested: facts.model, details: { ...by.details, estimatedCostUsd: estimateUsd, parts: facts.parts } })
  throw err
}

/**
 * Whether `access` can transcribe in its project now (the Studio's Transcribe button): `canUse` with the project's
 * Transcription chain, else why not: the AI refusal (ai_forbidden, ai_budget_exceeded, …) or transcription_unavailable.
 */
export function transcribeStatus(app: App, access: Access): { canUse: boolean; available: boolean; provider: string | null; model: string | null; reason: string | null; message: string | null; hint: string | null } {
  const st = aiStatus(app, access, 'transcribe')
  if (st.available && !st.canTranscribe) {
    return { canUse: false, available: false, provider: st.provider, model: st.model, reason: 'transcription_unavailable', message: `The project's AI model (${st.provider} ${st.model}) cannot transcribe audio`, hint: TRANSCRIPTION_HINT }
  }
  return { canUse: st.canUse && st.canTranscribe, available: st.available && st.canTranscribe, provider: st.provider, model: st.transcriptionModel ?? st.model, reason: st.reason, message: st.message, hint: st.hint }
}

export const LANG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/

/** The file's duration as its header says (asset metadata), for estimates. */
const headerDuration = (doc: Doc): number | null => {
  const d = (doc.metadata as Obj | undefined)?.duration
  return typeof d === 'number' && Number.isFinite(d) && d > 0 ? d : null
}

/**
 * Transcribe an audio or video asset. Needs content:write and AI in the project (ai:use, the budget); the result is
 * returned, not stored (the Studio puts it into the field, transcribeIntoDocument into a draft). `dryRun` checks
 * everything and estimates the cost without sending the file.
 */
export async function transcribeAsset(app: App, ctx: Ctx, input: TranscribeInput): Promise<TranscribeAnswer> {
  assertCan(ctx.access, 'content:write', ctx.ds.name)
  const doc = transcribableAsset(app, ctx, input.assetId)
  assertMediaMaySend(app, ctx, doc)
  const lang = input.lang === undefined || input.lang === null || input.lang === '' ? undefined : String(input.lang)
  if (lang !== undefined && !LANG_RE.test(lang)) throw new SepareError(400, 'bad_request', 'lang must be a language tag such as "en" or "de"', { hint: 'Leave it out to let the model detect the language' })
  const prompt = typeof input.prompt === 'string' && input.prompt.trim() ? input.prompt.trim().slice(0, 800) : undefined
  const provider = aiProvider(app, ctx.access, 'transcribe', { dataset: ctx.ds.name, details: { assetId: doc._id, mimeType: doc.mimeType ?? null, bytes: doc.size ?? null } })
  if (!provider.canTranscribe || !provider.transcribe) {
    throw new SepareError(409, 'transcription_unavailable', `The project's AI model (${provider.name} ${provider.model}) cannot transcribe audio`, { details: { provider: provider.name, model: provider.model }, hint: TRANSCRIPTION_HINT })
  }
  const size = typeof doc.size === 'number' ? doc.size : 0
  if (size > transcribeLimits.maxBytes) {
    throw new SepareError(413, 'transcription_too_large', `The file is ${(size / MB).toFixed(0)} MB; the server transcribes files up to ${+(transcribeLimits.maxBytes / MB).toFixed(2)} MB`, { details: { bytes: size, maxBytes: transcribeLimits.maxBytes }, hint: 'Upload a smaller file: MP3 at 64 kb/s mono keeps speech clear' })
  }
  const mime = String(doc.mimeType)
  const est = headerDuration(doc)
  const sttModel = provider.transcriptionModel ?? provider.model
  if (input.dryRun) {
    if (size > transcribeLimits.partBytes && !splittable(mime)) throw tooLargeToSend(size, mime)
    const parts = Math.max(1, Math.ceil(size / transcribeLimits.partBytes))
    return { assetId: doc._id, dryRun: true, model: sttModel, provider: provider.name, duration: est, parts, bytes: size, costUsd: null,
      estimatedCostUsd: Math.round(transcriptionPerMinute(sttModel).usd * ((est ?? size / 16_000) / 60) * 1e6) / 1e6, costEstimated: transcriptionPerMinute(sttModel).estimated || est === null,
      message: `Would send ${parts} request${parts === 1 ? '' : 's'} (${(size / MB).toFixed(1)} MB) to ${provider.name}` }
  }
  if (!SENDABLE.test(mime)) {
    throw new SepareError(422, 'transcription_unsupported_asset', `${mime} cannot be sent for transcription`, { hint: 'Transcription takes MP3, MP4/M4A, WAV, WebM, Ogg/Opus and FLAC files' })
  }
  const local = await blobLocalPath(app.blobs, app.blobKey(ctx.project.id, String(doc.path ?? '')))
  if (!local) throw new SepareError(404, 'not_found', `The file of ${doc._id} is missing`, { hint: 'Upload it again in the media library' })
  const bytes = new Uint8Array(await readFile(local))
  const parts = splitAudio(bytes, mime, String(doc.originalFilename ?? `${doc._id}.${doc.extension ?? 'mp3'}`))
  // TES-457: the whole file must fit the budget before the first part is sent (a refusal half-way would bill the parts
  // sent and throw their transcript away).
  const total = est ?? bytes.byteLength / 16_000
  const estimate = Math.round(transcriptionPerMinute(sttModel).usd * (total / 60) * 1e6) / 1e6
  assertBudgetCovers(app, { access: ctx.access, dataset: ctx.ds.name }, estimate, { parts: parts.length, seconds: Math.round(total), model: sttModel })
  agents(app).takeActionSlot(ctx.access) // the caller's AI action rate limit (HTTP, MCP and plugins share it)
  const done: { offset: number; text: string; segments: TranscriptSegment[]; duration?: number }[] = []
  let model = sttModel, who = provider.name, cost: number | null = null, heard = 0, reported: string | undefined
  for (const [i, part] of parts.entries()) {
    // The part's length as the header says: the next part's start, or the file's end (prices and sentence cues use it).
    const hint = parts[i + 1] ? parts[i + 1].offset - part.offset : est !== null ? Math.max(0, est - part.offset) : undefined
    const r = await provider.transcribe({ bytes: part.bytes, mimeType: part.mimeType, filename: part.filename, language: lang?.split('-')[0], prompt, ...(hint ? { durationHint: hint } : {}) })
    done.push({ offset: part.offset, text: r.text, segments: r.segments, duration: r.duration ?? hint })
    model = r.model; who = r.provider; reported ??= r.language
    if (typeof r.usage?.costUsd === 'number') cost = Math.round(((cost ?? 0) + r.usage.costUsd) * 1e6) / 1e6
    if (typeof r.duration === 'number') heard = Math.max(heard, part.offset + r.duration)
  }
  const transcript = joinTranscript(done, lang ?? languageTag(reported))
  return { assetId: doc._id, dryRun: false, transcript, model, provider: who, duration: heard ? round3(heard) : est, parts: parts.length, bytes: bytes.byteLength, costUsd: cost }
}

// ------------------------------------------------------------------------------------------------ into a document

/** A dot path ("episode", "media.audio") to an audio or video field of a document type; array items are not supported. */
export function mediaFieldAt(app: App, ctx: Ctx, type: TypeDef, path: string): FieldDef {
  if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(path)) throw new SepareError(422, 'unsupported_path', `"${path}" is not a field path such as "episode" or "media.audio"`, { hint: 'Array items are not supported: read the transcript from the result and write it with a patch' })
  const schema = app.schemas.get(ctx.project.id)
  let fields = type.fields
  let field: FieldDef | undefined
  const segs = path.split('.')
  segs.forEach((seg, i) => {
    field = fields.find((f) => f.name === seg)
    if (!field) throw new SepareError(422, 'unknown_field', `${type.name} has no field ${segs.slice(0, i + 1).join('.')}`, { hint: `Fields: ${fields.map((f) => f.name).join(', ')}` })
    if (i < segs.length - 1) {
      const named = schema.get(field.type)
      const sub = named?.type === 'object' ? named.fields : field.fields
      if (!sub?.length) throw new SepareError(422, 'unknown_field', `${segs.slice(0, i + 1).join('.')} has no sub-fields`)
      fields = sub
    }
  })
  const f = field!
  if (f.type !== 'audio' && f.type !== 'video') throw new SepareError(422, 'transcription_unsupported_field', `${path} is a ${f.type} field; transcripts belong to audio and video fields`, { hint: 'Name an audio or video field' })
  if (f.localized) throw new SepareError(422, 'unsupported_path', `${path} is a localized field; transcribe_asset writes only fields that are not localized`, { hint: 'Read the transcript from the result and write it with a patch to the language you want' })
  return f
}

/**
 * The MCP path: transcribe the file of an audio or video field of a document and write the transcript into its draft
 * (`<path>.transcript`), through ContentService like any edit. The field must hold an uploaded file.
 */
export async function transcribeIntoDocument(app: App, ctx: Ctx, input: TranscribeInput & { documentId: string; path: string }): Promise<TranscribeAnswer & { documentId: string; path: string; written: boolean }> {
  const base = String(input.documentId).replace(/^drafts\./, '')
  const [draft, published] = app.content.documentsFor(ctx, [`drafts.${base}`, base])
  const doc = draft ?? published ?? null
  if (!doc) throw documentNotFound(base)
  const type = app.schemas.get(ctx.project.id).get(String(doc._type))
  if (!type || type.type !== 'document') throw new SepareError(422, 'transcription_unsupported_field', `${base} is not a content document`)
  mediaFieldAt(app, ctx, type, input.path)
  let value: unknown = doc
  for (const seg of input.path.split('.')) value = isObj(value) ? value[seg] : undefined
  const ref = isObj(value) && isObj(value.asset) && typeof value.asset._ref === 'string' ? value.asset._ref : null
  if (!ref) throw new SepareError(422, 'transcription_no_file', `${input.path} of ${base} has no uploaded file`, { hint: 'Upload the audio with upload_asset and set it on the field first (external videos cannot be transcribed)' })
  if (input.assetId && input.assetId !== ref) throw new SepareError(400, 'bad_request', `${input.path} holds ${ref}, not ${input.assetId}`, { hint: 'Leave assetId out when you pass documentId and path' })
  const r = await transcribeAsset(app, ctx, { ...input, assetId: ref })
  if (r.dryRun || !r.transcript) return { ...r, documentId: base, path: input.path, written: false }
  app.content.actions(ctx, [{ actionType: 'edit', id: base, patch: { set: { [`${input.path}.transcript`]: r.transcript } } } as never], { strict: false, agent: { kind: 'llm', via: ctx.access.agent?.via ?? 'mcp', action: 'transcribe', provider: r.provider ?? undefined, model: r.model ?? undefined } })
  return { ...r, documentId: base, path: input.path, written: true }
}
