// TES-1000: speaking a message instead of typing it, for every surface of the chat. One recording at a time: the
// microphone with a live level, or (without a transcription model on the server) the browser's own speech recognition.
// The words go into the message box to read and edit; nothing is sent from here. The microphone is released on every
// way out: Done, Cancel, the time limit, an error, another page, and when the message box goes away.
import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import type { assistantApi, VoiceStatus } from '@/lib/assistant'
import { ApiError } from '@/lib/api'
import { isAbort, sentence } from '@/lib/assistant-errors'
import { storage } from '@/lib/hooks'

type Api = ReturnType<typeof assistantApi>

/** The parts of the Web Speech API used here (TypeScript has no types for it). */
interface Recognition {
  lang: string; continuous: boolean; interimResults: boolean
  start(): void; stop(): void; abort(): void
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
}
type RecognitionClass = new () => Recognition
const browserSpeech = (): RecognitionClass | null => {
  const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/** The longest recording when the server says none (the browser's recognition). */
const MAX_SECONDS = 300
const NOTICE_KEY = 'voice.browserNotice'
/** Shorter than this is a slip of the finger, not a message. */
const MIN_SECONDS = 0.4
/** Levels kept for the picture of the voice, the newest last. */
const LEVELS = 90
const TICK_MS = 90

/** How this person can speak a message here. */
export type VoiceWay = { kind: 'server'; maxSeconds: number } | { kind: 'browser'; maxSeconds: number } | { kind: 'none'; why: 'insecure' | 'no-model' | 'unsupported' }
export function voiceWay(status: VoiceStatus | undefined): VoiceWay {
  // Browsers give out the microphone on https (and on localhost) only.
  if (!window.isSecureContext) return { kind: 'none', why: 'insecure' }
  if (status?.available) return typeof MediaRecorder !== 'undefined' && navigator.mediaDevices ? { kind: 'server', maxSeconds: status.maxSeconds } : { kind: 'none', why: 'unsupported' }
  return browserSpeech() ? { kind: 'browser', maxSeconds: MAX_SECONDS } : { kind: 'none', why: 'no-model' }
}

export interface VoiceProblem { title: string; text: string; /** The recording is kept: it can be sent again without speaking again. */ again?: boolean }
export type VoiceState =
  | { phase: 'idle' }
  /** The browser's recognition, before its first use: whose service hears it. */
  | { phase: 'notice' }
  | { phase: 'asking' }
  | { phase: 'recording'; seconds: number; levels: number[]; /** The browser's recognition: the words so far. */ words?: string }
  | { phase: 'writing' }
  | { phase: 'problem'; problem: VoiceProblem }

const DENIED: VoiceProblem = { title: 'The microphone is blocked', text: 'Allow the microphone for this page in the address bar of your browser, then try again.' }
const NO_MIC: VoiceProblem = { title: 'No microphone found', text: 'Connect a microphone, or choose one in the settings of your computer, then try again.' }
const EMPTY: VoiceProblem = { title: 'No words in the recording', text: 'Check that the right microphone is on, then try again.' }
const NETWORK: VoiceProblem = { title: 'The browser could not turn speech into text', text: 'Its speech service did not answer. Try again, or type the message.' }

const micProblem = (e: unknown): VoiceProblem => {
  const name = (e as { name?: string } | null)?.name ?? ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return DENIED
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return NO_MIC
  if (name === 'NotReadableError' || name === 'AbortError') return { title: 'The microphone is busy', text: 'Another app uses it. Close that app, then try again.' }
  return { title: 'The recording did not start', text: 'Try again, or type the message.' }
}
const said = (e: ApiError) => [sentence(e.message), sentence(e.hint)].filter(Boolean).join(' ')
const sendProblem = (e: unknown): VoiceProblem => {
  const code = e instanceof ApiError ? e.code : ''
  if (code === 'transcription_unavailable') return { title: 'Speech cannot be turned into text now', text: said(e as ApiError), again: true }
  if (code === 'audio_too_long' || code === 'payload_too_large') return { title: 'The recording is too long', text: 'Speak the message in shorter parts.' }
  if (code === 'unsupported_audio') return { title: 'The server cannot read this recording', text: 'Try another browser, or type the message.' }
  return { title: 'The recording was not turned into text', text: e instanceof ApiError && e.status ? said(e) : 'The server did not answer.', again: true }
}

const FORMATS = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']

export function useVoice({ status, api, onText }: { status: VoiceStatus | undefined; api: Api; /** The words, for the message box. */ onText: (words: string) => void }) {
  const [state, setState] = useState<VoiceState>({ phase: 'idle' })
  const way = voiceWay(status)
  /** Releases what the running recording holds (the microphone, the level meter, the timer, a request); it says nothing. */
  const release = useRef<(() => void) | null>(null)
  /** Ends the recording and uses it. */
  const finish = useRef<(() => void) | null>(null)
  const kept = useRef<Blob | null>(null)
  const say = useRef(onText)
  say.current = onText

  const letGo = () => { release.current?.(); release.current = null; finish.current = null }
  const fail = (problem: VoiceProblem) => { letGo(); setState({ phase: 'problem', problem }) }
  const heard = (text: string) => {
    letGo()
    if (!text.trim()) { kept.current = null; setState({ phase: 'problem', problem: EMPTY }); return }
    kept.current = null
    setState({ phase: 'idle' })
    say.current(text)
  }
  const cancel = () => { letGo(); kept.current = null; setState({ phase: 'idle' }) }

  const transcribe = async (audio: Blob) => {
    kept.current = audio
    const ac = new AbortController()
    release.current = () => ac.abort()
    setState({ phase: 'writing' })
    try {
      const r = await api.transcribe(audio, ac.signal)
      if (!ac.signal.aborted) heard(r.text)
    } catch (e) { if (!ac.signal.aborted && !isAbort(e)) fail(sendProblem(e)) }
  }

  const record = async (max: number) => {
    let gone = false
    release.current = () => { gone = true }
    setState({ phase: 'asking' })
    let stream: MediaStream
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }) } catch (e) { if (!gone) fail(micProblem(e)); return }
    const off = () => { for (const t of stream.getTracks()) t.stop() }
    if (gone) { off(); return } // cancelled while the browser asked
    let recorder: MediaRecorder, ctx: AudioContext
    try {
      const type = FORMATS.find((f) => MediaRecorder.isTypeSupported(f))
      recorder = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), audioBitsPerSecond: 48_000 })
      ctx = new AudioContext()
    } catch (e) { off(); fail(micProblem(e)); return }
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 1024
    ctx.createMediaStreamSource(stream).connect(analyser)
    const wave = new Float32Array(analyser.fftSize)
    const chunks: Blob[] = []
    const startedAt = performance.now()
    let levels: number[] = []
    const timer = setInterval(() => {
      const seconds = (performance.now() - startedAt) / 1000
      if (seconds >= max) { finish.current?.(); return }
      analyser.getFloatTimeDomainData(wave)
      const rms = Math.sqrt(wave.reduce((n, x) => n + x * x, 0) / wave.length)
      levels = [...levels, Math.min(1, rms * 5)].slice(-LEVELS)
      setState({ phase: 'recording', seconds, levels })
    }, TICK_MS)
    const stop = () => { clearInterval(timer); off(); void ctx.close().catch(() => { /* closed already */ }) }
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
    recorder.onerror = () => { recorder.onstop = null; fail(micProblem(null)) }
    // The microphone was unplugged, or the browser took it back: what was said so far counts.
    stream.getAudioTracks()[0]?.addEventListener('ended', () => finish.current?.())
    release.current = () => { recorder.onstop = null; if (recorder.state !== 'inactive') recorder.stop(); stop() }
    finish.current = () => {
      finish.current = null
      const seconds = (performance.now() - startedAt) / 1000
      if (seconds < MIN_SECONDS) { cancel(); return }
      recorder.onstop = () => { stop(); release.current = null; void transcribe(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' })) }
      setState({ phase: 'writing' })
      if (recorder.state !== 'inactive') recorder.stop()
    }
    recorder.start(1000)
    setState({ phase: 'recording', seconds: 0, levels })
  }

  const listen = (max: number) => {
    const r = new (browserSpeech()!)()
    r.lang = navigator.language
    r.continuous = true
    r.interimResults = true
    let words = '', wrong: VoiceProblem | null = null
    const startedAt = performance.now()
    const show = () => setState({ phase: 'recording', seconds: (performance.now() - startedAt) / 1000, levels: [], words })
    const timer = setInterval(() => { if ((performance.now() - startedAt) / 1000 >= max) finish.current?.(); else show() }, 250)
    r.onresult = (e) => { words = Array.from(e.results, (x) => x[0]?.transcript.trim() ?? '').filter(Boolean).join(' '); show() }
    r.onerror = (e) => { wrong = e.error === 'not-allowed' ? DENIED : e.error === 'audio-capture' ? NO_MIC : e.error === 'no-speech' ? EMPTY : NETWORK }
    // It also ends by itself after a silence: what was said counts, whatever went wrong after it.
    r.onend = () => { clearInterval(timer); release.current = null; if (wrong && !words) fail(wrong); else heard(words) }
    release.current = () => { clearInterval(timer); r.onend = null; r.onerror = null; r.onresult = null; r.abort() }
    finish.current = () => { finish.current = null; clearInterval(timer); setState({ phase: 'writing' }); r.stop() }
    try { r.start(); show() } catch { fail(micProblem(null)) }
  }

  const start = () => {
    if (state.phase !== 'idle' && state.phase !== 'problem' && state.phase !== 'notice') return
    letGo()
    kept.current = null
    if (way.kind === 'server') void record(way.maxSeconds)
    else if (way.kind === 'browser') { if (storage.get(NOTICE_KEY, false)) listen(way.maxSeconds); else setState({ phase: 'notice' }) }
  }
  const acceptNotice = () => { storage.set(NOTICE_KEY, true); if (way.kind === 'browser') listen(way.maxSeconds) }

  // Nothing records behind the person's back: another page, a closed or hidden message box.
  const path = useLocation().pathname
  const first = useRef(path)
  useEffect(() => { if (first.current !== path) { first.current = path; cancel() } }, [path]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    window.addEventListener('pagehide', letGo)
    return () => { window.removeEventListener('pagehide', letGo); letGo() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- letGo reads refs only

  const active = state.phase !== 'idle'
  // Esc cancels the recording first; it reaches the window or the running answer only when nothing records.
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); cancel() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [active]) // eslint-disable-line react-hooks/exhaustive-deps

  return { state, way, active, start, cancel, acceptNotice, done: () => finish.current?.(), again: () => { if (kept.current) void transcribe(kept.current) } }
}
export type Voice = ReturnType<typeof useVoice>
