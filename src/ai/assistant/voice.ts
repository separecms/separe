// TES-1000: speaking to the assistant (the panel and Craft, in a project and outside projects). The person records a
// message, the server turns it into text with the Transcription model (Server admin › AI › Use for), and the text goes
// into the composer: the person reads it and sends it, so it is their own message like a typed one.
//
//   - The recording is held in memory for the one provider request. It is never written to disk, stored or logged: the
//     AI log keeps its length, model, cost and status (feature "assistant", details.purpose "voice"), never the words.
//   - What it is is decided by its bytes, not by the type the client names; its length is read from the container. A
//     recording whose length cannot be read is refused: the limit and the budget need it.
//   - The assistant's own gate, messages per minute and the AI budget hold, as for a message.
import type { App } from '../../server/context.ts'
import type { Access, Principal } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { sniff } from '../../media/detect.ts'
import { probeMedia } from '../../media/probe.ts'
import { assertBudgetCovers, languageTag, LANG_RE, transcribeStatus } from '../../media/transcribe.ts'
import { aiProvider, serverAiProvider, serverAiRefusal, type AiCallOptions } from '../access.ts'
import { providerForPurpose } from '../instance.ts'
import { transcriptionPerMinute, transcriptionUnavailable, TRANSCRIPTION_HINT, type LlmProvider } from '../provider.ts'
import { agents } from '../../agent/index.ts'

const MB = 1024 * 1024
/** One recording: at most 5 minutes and 10 MB. */
export const VOICE_LIMITS = { seconds: 300, bytes: 10 * MB } as const
/** A recorder stops on its own clock, and the container says a little more: nobody loses five minutes over half a second. */
const SLACK_SECONDS = 2
/** What browsers record and phones send, by content; the name the provider gets says the same. */
const FORMATS: Record<string, string> = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav' }

export interface VoiceAnswer { text: string; /** The language heard (or given), as a tag; null when the model did not say. */ language: string | null; seconds: number }
export type VoiceStatus = { available: true; maxSeconds: number } | { available: false; reason: { code: string; message: string; hint?: string } }

const mb = (n: number) => `${(n / MB).toFixed(1)} MB`
export const recordingTooLarge = (bytes: number, max: number) => new SepareError(413, 'payload_too_large', `A recording has at most ${Math.round(max / MB)} MB (this one has ${mb(bytes)})`, { details: { bytes, maxBytes: max }, hint: 'Record a shorter message, or speak it in parts' })
const unsupported = (message: string, mimeType: string | null) => new SepareError(415, 'unsupported_audio', message, { details: { mimeType, formats: Object.values(FORMATS) }, hint: 'Send one recording as webm, ogg, mp4 (m4a), mp3 or wav, with sound and no video' })

/** The recording as its bytes say, within the limits, or a coded error. */
export function checkRecording(bytes: Uint8Array): { mimeType: string; filename: string; seconds: number } {
  if (bytes.byteLength > VOICE_LIMITS.bytes) throw recordingTooLarge(bytes.byteLength, VOICE_LIMITS.bytes)
  if (!bytes.byteLength) throw unsupported('The recording is empty', null)
  const mimeType = sniff(bytes, 'recording')
  const ext = FORMATS[mimeType]
  if (!ext) throw unsupported('This is not a recording the assistant can read', mimeType)
  const seconds = probeMedia(bytes, mimeType).duration
  if (seconds === undefined) throw unsupported('The length of this recording cannot be read; it may be empty or damaged', mimeType)
  if (seconds > VOICE_LIMITS.seconds + SLACK_SECONDS) {
    throw new SepareError(413, 'audio_too_long', `A recording has at most ${VOICE_LIMITS.seconds / 60} minutes (this one has ${Math.ceil(seconds / 6) / 10})`, { details: { seconds, maxSeconds: VOICE_LIMITS.seconds }, hint: 'Record a shorter message, or speak it in parts' })
  }
  return { mimeType, filename: `voice.${ext}`, seconds }
}

/** The language the person speaks, as the request names it: a tag, or 400. */
export function voiceLanguage(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null
  if (typeof v !== 'string' || !LANG_RE.test(v)) throw new SepareError(400, 'bad_request', 'language must be a language tag', { details: { field: 'language' }, hint: 'For example "en" or "sk"; leave it out to let the model hear it' })
  return v
}

/** Who speaks, and where: a project (its AI settings and budget), or outside projects (the server's model). */
export type VoicePlace = { access: Access; dataset: string } | { principal: Principal }

const LOGGED: Pick<AiCallOptions, 'logAs' | 'bodies' | 'details'> = { logAs: 'assistant', bodies: false, details: { purpose: 'voice' } }
/** Above projects a call has a caller and no project permissions (src/ai/access.ts serverAiProvider sets the project). */
const outside = (p: Principal) => ({ principal: p }) as Access

/**
 * A recording as text. The caller checked who asks (a person signed in) and the assistant's gate, and took a message
 * slot. Nothing is stored: the answer is the only copy of the words.
 */
export async function transcribeVoice(app: App, place: VoicePlace, o: { bytes: Uint8Array; language: string | null; signal?: AbortSignal }): Promise<VoiceAnswer> {
  const rec = checkRecording(o.bytes)
  const provider: LlmProvider = 'access' in place ? aiProvider(app, place.access, 'transcribe', { dataset: place.dataset, ...LOGGED }) : serverAiProvider(app, null, outside(place.principal), 'transcribe', LOGGED)
  if (!provider.canTranscribe || !provider.transcribe) throw transcriptionUnavailable([{ provider: provider.name, model: provider.model }])
  const model = provider.transcriptionModel ?? provider.model
  if ('access' in place) assertBudgetCovers(app, { access: place.access, dataset: place.dataset, ...LOGGED }, transcriptionPerMinute(model).usd * (rec.seconds / 60), { parts: 1, seconds: rec.seconds, model })
  const r = await provider.transcribe({ bytes: o.bytes, mimeType: rec.mimeType, filename: rec.filename, ...(o.language ? { language: o.language } : {}), durationHint: rec.seconds, signal: o.signal })
  return { text: r.text.trim(), language: languageTag(r.language) ?? o.language, seconds: Math.round(rec.seconds * 10) / 10 }
}

/** Can this person speak to the assistant here (status.voice)? Asked once the assistant itself is available. Never throws. */
export function voiceStatus(app: App, place: VoicePlace): VoiceStatus {
  const no = (code: string, message: string, hint?: string | null): VoiceStatus => ({ available: false, reason: { code, message, ...(hint ? { hint } : {}) } })
  if ('access' in place) {
    const st = transcribeStatus(app, place.access)
    return st.canUse ? { available: true, maxSeconds: VOICE_LIMITS.seconds } : no(st.reason ?? 'transcription_unavailable', st.message ?? 'Speech cannot be turned into text here', st.hint)
  }
  const err = serverAiRefusal(app, null)
  if (err) return no(err.code, err.message, err.hint)
  const svc = agents(app)
  let p: LlmProvider | null = null
  try { p = svc.hasOverride ? svc.provider : providerForPurpose(app, 'transcription') } catch { p = null }
  return p?.canTranscribe ? { available: true, maxSeconds: VOICE_LIMITS.seconds } : no('transcription_unavailable', 'The server\'s AI model cannot turn speech into text', TRANSCRIPTION_HINT)
}
