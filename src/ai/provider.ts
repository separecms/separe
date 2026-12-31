// LLM providers for agent actions. Plain fetch, no SDK dependency.
// Every provider returns JSON that matches the request's JSON Schema (structured outputs); the caller still
// validates the result with the schema engine before anything is written.
import { SepareError } from '../lib/errors.ts'
import { fetchWithRetry, retryAfterMs } from '../lib/http-retry.ts'
import { headerCredentials, hideCredentials } from '../lib/redact.ts'
import { PROVIDER_ERROR_CODES, ProviderError, aiPlace, noteAttempts, providerAnswerError, providerConnectionError, type Attempt } from './provider-errors.ts'

export interface LlmImage { mediaType: string; data: string }
export interface LlmRequest {
  system: string
  input: string
  /** JSON Schema of the expected output (objects must set additionalProperties: false) */
  jsonSchema: object
  images?: LlmImage[]
  maxTokens?: number
  /** TES-551: facts about the compiled prompt for the AI log (its prefix version, instructions left out); never sent. */
  logDetails?: Record<string, unknown>
}
/**
 * 0.22 (TES-336): `costUsd` when the provider reports it (OpenRouter) or a price is configured for the model.
 * 0.37 (TES-373): `cachedInputTokens`, the part of `inputTokens` served from the provider's prompt cache (chat only).
 */
export interface LlmUsage { inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; costUsd?: number }
/** `provider`: which provider answered (a fallback chain may answer with another one than its first). */
interface LlmResult { output: unknown; usage?: LlmUsage; model?: string; provider?: string; fallbackFrom?: { provider: string; model: string; code: string; message: string }[] }
export interface LlmProvider {
  readonly name: string
  readonly model: string
  /** 0.22: can this provider take images? true, false, or null when unknown (an env provider, an unmarked model). */
  readonly canSeeImages?: boolean | null
  /** TES-770: can its chat read a PDF file natively (Anthropic, OpenAI, OpenRouter)? */
  readonly canReadPdf?: boolean
  /** TES-457: can this provider turn speech into text (an OpenAI-compatible /audio/transcriptions endpoint)? */
  readonly canTranscribe?: boolean
  /** TES-457: the model it transcribes with (whisper-1, …), which differs from `model` on a chat chain. */
  readonly transcriptionModel?: string | null
  complete(req: LlmRequest): Promise<LlmResult>
  /** TES-457: speech to text. Only providers with canTranscribe offer it; errors are SepareErrors like `complete`. */
  transcribe?(req: TranscribeRequest): Promise<TranscribeResult>
  /**
   * 0.37 (TES-373): multi-turn chat with tool calling, streamed. Yields `text` deltas and complete `tool_call`s as they
   * arrive and ends with one `done` event (the assembled assistant message, stop reason, usage). Errors are thrown as
   * SepareError like `complete`. Providers without chat leave it undefined.
   */
  chat?(req: ChatRequest): AsyncIterable<ChatEvent>
}

// ------------------------------------------------------------------------------------------------ transcription (TES-457)
/** One audio file (or one part of a longer one) to transcribe. */
export interface TranscribeRequest {
  bytes: Uint8Array
  mimeType: string
  filename: string
  /** ISO-639-1 language of the speech ("en", "de"); omitted: the model detects it. */
  language?: string
  /** Words the model should spell right (names, product terms); the provider's `prompt`. */
  prompt?: string
  /** Seconds of audio in this request as the file's header says, to price models that report no duration. */
  durationHint?: number
  signal?: AbortSignal
}
export interface TranscriptSegment { start: number; end: number; text: string }
export interface TranscribeResult {
  text: string
  /** The language the provider reports (a name like "english" or a code), as it reports it. */
  language?: string
  /** Seconds of audio the provider heard. */
  duration?: number
  segments: TranscriptSegment[]
  model: string
  provider: string
  usage?: LlmUsage
}

/**
 * OpenAI's list prices in USD per minute of audio (openai.com/api/pricing), for the AI log, budgets and estimates.
 * The gpt-4o transcribe models bill tokens (TRANSCRIPTION_TOKEN_PRICES); their per-minute figure is OpenAI's estimate.
 */
export const TRANSCRIPTION_PRICES: Record<string, number> = { 'whisper-1': 0.006, 'gpt-4o-transcribe': 0.006, 'gpt-4o-mini-transcribe': 0.003 }
/** USD per million tokens (audio input, text input, output) of the models that report token usage. */
export const TRANSCRIPTION_TOKEN_PRICES: Record<string, { audioIn: number; textIn: number; out: number }> = {
  'gpt-4o-transcribe': { audioIn: 6, textIn: 2.5, out: 10 }, 'gpt-4o-mini-transcribe': { audioIn: 3, textIn: 1.25, out: 5 },
}
/**
 * What a model with no price of its own is counted at (USD per minute): whisper-1's list price. A transcription is
 * never free in the AI log and the budget: a self-hosted model is counted at this estimate too (the safe side).
 */
export const DEFAULT_TRANSCRIPTION_PER_MINUTE = 0.006

const round6 = (n: number) => Math.round(n * 1e6) / 1e6
const modelId = (m: string) => m.replace(/^.*\//, '')
/** The per-minute price of a transcription model (its own, else the default estimate). */
export const transcriptionPerMinute = (model: string | null | undefined): { usd: number; estimated: boolean } => {
  const own = model ? TRANSCRIPTION_PRICES[modelId(model)] : undefined
  return own !== undefined ? { usd: own, estimated: false } : { usd: DEFAULT_TRANSCRIPTION_PER_MINUTE, estimated: true }
}

/**
 * The cost of one transcription request: by tokens when the provider reports token usage and the model has token
 * prices; else by minutes (the reported duration, else the header's); else undefined (the governed layer estimates).
 */
export function transcriptionCost(model: string, usage: { input_tokens?: unknown; output_tokens?: unknown; input_token_details?: { audio_tokens?: unknown; text_tokens?: unknown } } | null | undefined, seconds: number | undefined): number | undefined {
  const tp = TRANSCRIPTION_TOKEN_PRICES[modelId(model)]
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
  if (tp && usage && n(usage.input_tokens) !== null) {
    const audio = n(usage.input_token_details?.audio_tokens), text = n(usage.input_token_details?.text_tokens)
    const input = n(usage.input_tokens)!
    const audioTokens = audio ?? (text !== null ? Math.max(0, input - text) : input)
    const textTokens = text ?? Math.max(0, input - audioTokens)
    return round6((audioTokens * tp.audioIn + textTokens * tp.textIn + (n(usage.output_tokens) ?? 0) * tp.out) / 1e6)
  }
  const perMinute = TRANSCRIPTION_PRICES[modelId(model)]
  if (perMinute !== undefined && seconds !== undefined && seconds > 0) return round6(perMinute * (seconds / 60))
  return undefined
}

/** The hint every "cannot transcribe" answer carries. */
export const TRANSCRIPTION_HINT = 'Transcription needs an OpenAI, OpenRouter or OpenAI-compatible connection with /audio/transcriptions (Whisper); Anthropic cannot transcribe. An instance admin adds one in Server admin › AI and picks it under Use for › Transcription (for example OpenAI whisper-1)'

export function transcriptionUnavailable(models: { provider: string; model: string }[]): SepareError {
  return new SepareError(409, 'transcription_unavailable', 'None of the models this project uses can transcribe audio', { details: { models }, hint: TRANSCRIPTION_HINT })
}

// ------------------------------------------------------------------------------------------------ chat (0.37, TES-373)
/** A tool the model may call: JSON Schema parameters (an object schema). */
export interface ChatTool { name: string; description: string; parameters: object }
export interface ChatToolCall { id: string; name: string; arguments: Record<string, unknown>; /** set when the arguments were not valid JSON */ invalidArguments?: string
  /** TES-932: the output limit cut the message at this call (src/ai/runtime/turn-end.ts): its arguments may be incomplete, so it never runs. */ cut?: true }
/**
 * TES-551: a cache hint. On a message: the prefix up to and including it is worth caching (the end of the history, the
 * newest tool result). Adapters map it to what their provider supports (Anthropic cache_control breakpoints; OpenAI and
 * OpenAI-compatible providers cache prefixes on their own) and ignore it otherwise.
 */
interface CacheHint { cache?: boolean }
/** The assistant's turn. `native` keeps the provider's own content blocks (Anthropic thinking blocks), replayed as is to the same provider. */
export interface ChatAssistantMessage extends CacheHint { role: 'assistant'; content: string; toolCalls?: ChatToolCall[]; native?: { provider: string; model: string; blocks: unknown[] } }
/**
 * TES-770: a file the person attached to their message in the assistant (base64): an image the model looks at, or a
 * PDF it reads natively. Text files go into the message as data instead (src/ai/assistant/attachments.ts).
 */
export interface ChatAttachment { kind: 'image' | 'pdf'; mediaType: string; data: string; name: string }
export type ChatMessage =
  | ({ role: 'user'; content: string; attachments?: ChatAttachment[] } & CacheHint)
  | ChatAssistantMessage
  | ({ role: 'tool'; toolCallId: string; name: string; content: string; isError?: boolean } & CacheHint)
/**
 * TES-551: one part of the system prompt (src/ai/compiler.ts segments). `stable`: the same for every request of this
 * project and agent version (cache it); `session`: the same for one person; `none`: do not mark it.
 */
export interface SystemSegment { id?: string; text: string; cache?: 'stable' | 'session' | 'none' }
export interface ChatRequest {
  /** TES-551: the system prompt as segments, stable ones first. */
  system: SystemSegment[]
  messages: ChatMessage[]
  tools?: ChatTool[]
  /** Output tokens per call, reasoning included (default 4096). */
  maxTokens?: number
  signal?: AbortSignal
  /** TES-551: groups requests that share a prefix (the project id): OpenAI's prompt_cache_key. */
  cacheKey?: string
  /** TES-777: the reasoning effort of this request (the assistant's persona; low after a cut). Anthropic takes it, and OpenRouter for a model that reasons (TES-932); other providers ignore it. */
  effort?: 'low' | 'medium' | 'high'
}
/** The system prompt as one string (providers without segments, the AI log). */
export const systemString = (system: SystemSegment[]) => system.map((s) => s.text).filter(Boolean).join('\n\n')
export type ChatStopReason = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'other'
export interface ChatResult {
  stopReason: ChatStopReason
  message: ChatAssistantMessage
  usage: LlmUsage
  model: string
  provider: string
  /** The provider's own stop reason and usage object, for the AI call log. */
  raw: { stopReason: string | null; usage: unknown }
  fallbackFrom?: { provider: string; model: string; code: string; message: string }[]
}
export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; call: ChatToolCall }
  | { type: 'done'; result: ChatResult }

/** Reads a `text/event-stream` body: yields `{ event, data }` per message (data lines joined). */
export async function* readSse(res: Response, signal?: AbortSignal): AsyncGenerator<{ event: string; data: string }> {
  if (!res.body) return
  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let event = '', data: string[] = []
  try {
    for (;;) {
      if (signal?.aborted) throw new SepareError(499, 'client_closed', 'The request was cancelled')
      const { value, done } = await reader.read().catch((e: unknown) => {
        if (signal?.aborted) throw new SepareError(499, 'client_closed', 'The request was cancelled')
        throw providerConnectionError(e)
      })
      if (done) break
      buf += dec.decode(value, { stream: true })
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '')
        buf = buf.slice(nl + 1)
        if (line === '') {
          if (data.length) yield { event: event || 'message', data: data.join('\n') }
          event = ''; data = []
          continue
        }
        if (line.startsWith(':')) continue
        const i = line.indexOf(':')
        const field = i < 0 ? line : line.slice(0, i)
        const val = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '')
        if (field === 'event') event = val
        else if (field === 'data') data.push(val)
      }
    }
    if (data.length) yield { event: event || 'message', data: data.join('\n') }
  } finally {
    try { await reader.cancel() } catch { /* already closed */ }
  }
}

/** A tool call's arguments from the JSON the model streamed; text that is no JSON object is kept as `invalidArguments`. */
function callArgs(raw: string): Pick<ChatToolCall, 'arguments' | 'invalidArguments'> {
  if (!raw.trim()) return { arguments: {} }
  try {
    const v = JSON.parse(raw)
    if (v && typeof v === 'object' && !Array.isArray(v)) return { arguments: v }
  } catch { /* cut off or not JSON */ }
  return { arguments: {}, invalidArguments: raw.slice(0, 2000) }
}
/** A stream that ended without the answer it promised. */
const brokenStream = (why: string) => new ProviderError('agent_provider_error', { answer: why, message: 'The AI provider broke off before the answer was complete' })

/** 0.21 (WS-W): the next step when no LLM is configured. */
export const LLM_HINT = 'An instance admin sets up the server\'s LLM in Server admin › AI (PATCH /v1/instance/ai; MCP update_settings { scope: "instance", section: "ai" }), or an administrator of the organization adds a connection in Organization settings › AI'

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>

export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5'
/** Models that accept the server-side refusal fallback (`fallbacks: "default"`). */
const FALLBACK_MODELS = new Set(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-5', 'claude-fable-5-1'])

interface AnthropicOptions {
  apiKey: string
  model?: string
  baseUrl?: string
  /** low | medium | high | xhigh | max (default medium: field-sized writing tasks) */
  effort?: string
  /** Server-side refusal fallback; on by default for models that support it on the Claude API. */
  fallbacks?: boolean
  fetch?: FetchLike
  timeoutMs?: number
  maxRetries?: number
}

/** Claude via the Messages API with structured outputs (output_config.format). */
export class AnthropicProvider implements LlmProvider {
  readonly name = 'anthropic'
  readonly model: string
  /** TES-770: Claude models read PDFs (document blocks). */
  readonly canReadPdf = true
  #o: AnthropicOptions
  constructor(o: AnthropicOptions) {
    this.#o = o
    this.model = o.model || DEFAULT_ANTHROPIC_MODEL
  }

  async complete(req: LlmRequest): Promise<LlmResult> {
    const base = (this.#o.baseUrl || 'https://api.anthropic.com').replace(/\/$/, '')
    const fallbacks = (this.#o.fallbacks ?? true) && FALLBACK_MODELS.has(this.model) && base === 'https://api.anthropic.com'
    const content: unknown[] = (req.images ?? []).map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mediaType, data: im.data } }))
    content.push({ type: 'text', text: req.input })
    const body: Record<string, unknown> = {
      model: this.model,
      max_tokens: req.maxTokens ?? 16000,
      system: req.system,
      messages: [{ role: 'user', content }],
      output_config: { effort: this.#o.effort || 'medium', format: { type: 'json_schema', schema: req.jsonSchema } },
    }
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-api-key': this.#o.apiKey, 'anthropic-version': '2026-10-21' }
    if (fallbacks) { body.fallbacks = 'default'; headers['anthropic-beta'] = 'server-side-fallback-2026-07-01' }
    const res = await send(this.#o.fetch ?? fetch, `${base}/v1/messages`, { method: 'POST', headers, body: JSON.stringify(body) }, this.#o)
    const json = await readJson(res)
    if (json.stop_reason === 'refusal') {
      throw new SepareError(422, 'agent_refused', 'The model declined this request', { details: json.stop_details ?? null, hint: 'Rephrase the instruction or edit the content manually' })
    }
    if (json.stop_reason === 'max_tokens') throw new SepareError(502, 'agent_output_truncated', 'The model output was cut off (max_tokens)', { hint: 'Ask for fewer fields at once' })
    const text = (json.content ?? []).filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('')
    return { output: parseJsonLoose(text), usage: { inputTokens: json.usage?.input_tokens, outputTokens: json.usage?.output_tokens }, model: json.model ?? this.model }
  }

  /** 0.37 (TES-373): Messages API with tools, streamed (SSE). Thinking blocks are kept in `native` and replayed unchanged. */
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    const base = (this.#o.baseUrl || 'https://api.anthropic.com').replace(/\/$/, '')
    const fallbacks = (this.#o.fallbacks ?? true) && FALLBACK_MODELS.has(this.model) && base === 'https://api.anthropic.com'
    const body = anthropicChatBody(req, { model: this.model, effort: req.effort ?? this.#o.effort, fallbacks })
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-api-key': this.#o.apiKey, 'anthropic-version': '2026-10-21', accept: 'text/event-stream' }
    if (fallbacks) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01'
    const res = await send(this.#o.fetch ?? fetch, `${base}/v1/messages`, { method: 'POST', headers, body: JSON.stringify(body), signal: req.signal }, this.#o)
    const blocks: any[] = []
    const partial = new Map<number, string>()
    let model = this.model, stop: string | null = null
    const usage: Record<string, number> = {}
    let stopDetails: unknown = null
    for await (const ev of readSse(res, req.signal)) {
      let j: any
      try { j = JSON.parse(ev.data) } catch { continue }
      switch (j.type) {
        case 'message_start':
          model = j.message?.model ?? model
          Object.assign(usage, j.message?.usage ?? {})
          break
        case 'content_block_start': {
          const b = { ...(j.content_block ?? {}) }
          if (b.type === 'tool_use') { b.input = {}; partial.set(j.index, '') }
          if (b.type === 'text') b.text = b.text ?? ''
          if (b.type === 'thinking') { b.thinking = b.thinking ?? ''; b.signature = b.signature ?? '' }
          blocks[j.index] = b
          break
        }
        case 'content_block_delta': {
          const b = blocks[j.index], d = j.delta ?? {}
          if (!b) break
          if (d.type === 'text_delta') { b.text += d.text; if (d.text) yield { type: 'text', text: d.text } }
          else if (d.type === 'input_json_delta') partial.set(j.index, (partial.get(j.index) ?? '') + (d.partial_json ?? ''))
          else if (d.type === 'thinking_delta') b.thinking += d.thinking ?? ''
          else if (d.type === 'signature_delta') b.signature = (b.signature ?? '') + (d.signature ?? '')
          break
        }
        case 'content_block_stop': {
          const b = blocks[j.index]
          if (b?.type === 'tool_use') {
            const args = callArgs(partial.get(j.index) ?? '')
            b.input = args.arguments
            yield { type: 'tool_call', call: { id: String(b.id), name: String(b.name), ...args } }
          }
          break
        }
        case 'message_delta':
          if (j.delta?.stop_reason) stop = j.delta.stop_reason
          if (j.delta?.stop_details) stopDetails = j.delta.stop_details
          for (const [k, v] of Object.entries(j.usage ?? {})) if (typeof v === 'number') usage[k] = v
          break
        case 'error':
          throw providerAnswerError(null, { error: j.error })
      }
    }
    if (!stop) throw brokenStream('the stream ended before the message was complete')
    const kept = blocks.filter(Boolean)
    const text = kept.filter((b) => b.type === 'text').map((b) => b.text).join('')
    // TES-932: arguments that did not parse stay marked in the final message too: both loops decide from it.
    const toolCalls: ChatToolCall[] = blocks.flatMap((b, index) => (b?.type === 'tool_use' ? [{ id: String(b.id), name: String(b.name), ...callArgs(partial.get(index) ?? '') }] : []))
    const cached = (usage.cache_read_input_tokens ?? 0)
    const result: ChatResult = {
      stopReason: stop === 'end_turn' || stop === 'stop_sequence' ? 'end' : stop === 'tool_use' ? 'tool_use' : stop === 'max_tokens' || stop === 'model_context_window_exceeded' ? 'max_tokens' : stop === 'refusal' ? 'refusal' : 'other',
      message: { role: 'assistant', content: text, ...(toolCalls.length ? { toolCalls } : {}), native: { provider: 'anthropic', model, blocks: kept } },
      usage: { inputTokens: (usage.input_tokens ?? 0) + cached + (usage.cache_creation_input_tokens ?? 0), outputTokens: usage.output_tokens ?? 0, cachedInputTokens: cached },
      model, provider: this.name, raw: { stopReason: stop, usage: stopDetails ? { ...usage, stop_details: stopDetails } : usage },
    }
    yield { type: 'done', result }
  }
}

/** Anthropic allows four cache breakpoints per request: one ends the system prompt, the rest go to the newest marked messages. */
const ANTHROPIC_BREAKPOINTS = 4

/**
 * TES-551: the Anthropic adapter. The system segments become text blocks with a cache_control breakpoint after the last
 * stable one (the tools before it are cached with it); messages marked `cache` get a breakpoint on their last block
 * (the end of the history, the newest tool result), at most three. Below the model's minimum length nothing is cached,
 * so small prompts need nothing else.
 */
export function anthropicChatBody(req: ChatRequest, o: { model: string; effort?: string; fallbacks?: boolean }): Record<string, unknown> {
  const parts = req.system.filter((x) => x.text)
  const system = parts.map((x) => ({ type: 'text', text: x.text } as Record<string, unknown>))
  const lastStable = parts.map((x) => x.cache ?? 'stable').lastIndexOf('stable')
  if (lastStable >= 0) system[lastStable].cache_control = { type: 'ephemeral' }
  const body: Record<string, unknown> = {
    model: o.model,
    max_tokens: req.maxTokens ?? 4096,
    system,
    messages: toAnthropicMessages(req.messages, o.model, ANTHROPIC_BREAKPOINTS - (lastStable >= 0 ? 1 : 0)),
    output_config: { effort: o.effort || 'medium' },
    stream: true,
  }
  if (req.tools?.length) body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }))
  if (o.fallbacks) body.fallbacks = 'default'
  return body
}

/** Chat messages in the Messages API shape: tool results go back as one user message; native blocks are replayed as is. */
function toAnthropicMessages(messages: ChatMessage[], model: string, breakpoints: number): unknown[] {
  const out: { role: string; content: Record<string, unknown>[] }[] = []
  const marks: Record<string, unknown>[] = []
  const push = (role: string, block: Record<string, unknown>) => {
    const last = out[out.length - 1]
    if (last && last.role === role) last.content.push(block)
    else out.push({ role, content: [block] })
    return block
  }
  for (const m of messages) {
    let lastBlock: Record<string, unknown> | null = null
    if (m.role === 'user') {
      // TES-770: attachments before the text, as Anthropic recommends (images, and PDFs as document blocks).
      for (const a of m.attachments ?? []) push('user', a.kind === 'pdf' ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: a.data }, title: a.name } : { type: 'image', source: { type: 'base64', media_type: a.mediaType, data: a.data } })
      lastBlock = push('user', { type: 'text', text: m.content || ' ' })
    }
    else if (m.role === 'tool') lastBlock = push('user', { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content, ...(m.isError ? { is_error: true } : {}) })
    else if (m.native?.provider === 'anthropic' && Array.isArray(m.native.blocks) && m.native.blocks.length) {
      // Thinking blocks are bound to the model that wrote them; another model gets the plain text and tool calls.
      const blocks = m.native.model === model ? m.native.blocks : m.native.blocks.filter((b: any) => b?.type === 'text' || b?.type === 'tool_use')
      for (const b of blocks) lastBlock = push('assistant', { ...(b as Record<string, unknown>) })
    } else {
      if (m.content) lastBlock = push('assistant', { type: 'text', text: m.content })
      for (const c of m.toolCalls ?? []) lastBlock = push('assistant', { type: 'tool_use', id: c.id, name: c.name, input: c.arguments })
    }
    if (m.cache && lastBlock && lastBlock.type !== 'thinking' && lastBlock.type !== 'redacted_thinking') marks.push(lastBlock)
  }
  for (const b of marks.slice(-Math.max(0, breakpoints))) b.cache_control = { type: 'ephemeral' }
  return out
}

interface OpenAiCompatibleOptions {
  baseUrl: string
  apiKey?: string
  model: string
  /** 0.22: the provider kind it reports (openai, openrouter, openai-compatible). */
  name?: string
  /** 0.22: extra request headers (OpenRouter attribution, a gateway's own headers). */
  headers?: Record<string, string>
  /** 0.22: OpenAI's current models take max_completion_tokens and refuse max_tokens; other endpoints take max_tokens. */
  maxTokensParam?: 'max_tokens' | 'max_completion_tokens'
  /**
   * TES-457: the model /audio/transcriptions is called with; null or unset: the endpoint cannot transcribe (a
   * chat-only server). Server admin › AI › Use for › Transcription names it; an OpenAI or OpenRouter connection otherwise uses whisper-1.
   */
  transcriptionModel?: string | null
  /**
   * TES-943: the JSON schema also goes into the system prompt (`prompt`: Ollama advises it), or only there (`prompt_only`:
   * a model in Ollama's cloud, which does not enforce a schema). Unset: `response_format` alone.
   */
  schema?: 'prompt' | 'prompt_only'
  /** TES-932: the reasoning efforts the model takes, asked when a chat request names one (OpenRouter). Unset: an effort is not sent. */
  efforts?: () => Promise<string[]>
  fetch?: FetchLike
  timeoutMs?: number
  maxRetries?: number
}

/** Any OpenAI-compatible /chat/completions endpoint (OpenAI, OpenRouter, vLLM, Ollama, LM Studio, gateways…). */
export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name: string
  readonly model: string
  #o: OpenAiCompatibleOptions
  constructor(o: OpenAiCompatibleOptions) {
    this.#o = o
    this.model = o.model
    this.name = o.name ?? 'openai-compatible'
  }

  get canTranscribe(): boolean { return !!this.#o.transcriptionModel }
  get transcriptionModel(): string | null { return this.#o.transcriptionModel ?? null }
  /** TES-770: OpenAI and OpenRouter take a PDF as a file part; other OpenAI-compatible servers are not known to. */
  get canReadPdf(): boolean { return this.name === 'openai' || this.name === 'openrouter' }

  /**
   * TES-457: POST /audio/transcriptions (multipart). Whisper models and most OpenAI-compatible servers answer
   * verbose_json with timed segments; OpenAI's gpt-4o transcribe models only take json (text without segments),
   * and so do most of the other models OpenRouter offers. OpenRouter says what the call cost and how long the audio was.
   */
  async transcribe(req: TranscribeRequest): Promise<TranscribeResult> {
    const model = this.#o.transcriptionModel
    if (!model) throw transcriptionUnavailable([{ provider: this.name, model: this.model }])
    const verbose = this.name === 'openrouter' ? /whisper/i.test(model) : !/(^|\/)gpt-[^/]*transcribe/i.test(model)
    const form = new FormData()
    form.set('file', new Blob([req.bytes as BlobPart], { type: req.mimeType }), req.filename)
    form.set('model', model)
    form.set('response_format', verbose ? 'verbose_json' : 'json')
    if (verbose) form.append('timestamp_granularities[]', 'segment')
    if (req.language) form.set('language', req.language)
    if (req.prompt) form.set('prompt', req.prompt)
    const headers: Record<string, string> = {}
    if (this.#o.apiKey) headers.authorization = `Bearer ${this.#o.apiKey}`
    for (const [k, v] of Object.entries(this.#o.headers ?? {})) headers[k.toLowerCase()] = v
    const res = await send(this.#o.fetch ?? fetch, `${this.#o.baseUrl.replace(/\/$/, '')}/audio/transcriptions`, { method: 'POST', headers, body: form, signal: req.signal }, { ...this.#o, timeoutMs: Math.max(this.#o.timeoutMs ?? 0, 300_000) })
    const json = await readJson(res)
    if (json?.error) throw providerAnswerError(null, json)
    if (typeof json?.text !== 'string') throw new ProviderError('agent_provider_error', { answer: 'The transcription endpoint did not answer with { text }: check the transcription model', message: 'The AI provider did not return a transcript' })
    const segments: TranscriptSegment[] = Array.isArray(json.segments) ? json.segments
      .filter((s: any) => s && typeof s.text === 'string' && Number.isFinite(Number(s.start)) && Number.isFinite(Number(s.end)))
      .map((s: any) => ({ start: Number(s.start), end: Math.max(Number(s.start), Number(s.end)), text: s.text.trim() })) : []
    const duration = Number.isFinite(Number(json.duration)) ? Number(json.duration) : (json.usage?.type === 'duration' || typeof json.usage?.seconds === 'number') && Number.isFinite(Number(json.usage.seconds)) ? Number(json.usage.seconds) : undefined
    const usage: LlmUsage = {}
    if (typeof json.usage?.input_tokens === 'number') usage.inputTokens = json.usage.input_tokens
    if (typeof json.usage?.output_tokens === 'number') usage.outputTokens = json.usage.output_tokens
    const cost = typeof json.usage?.cost === 'number' && Number.isFinite(json.usage.cost) ? json.usage.cost : transcriptionCost(model, json.usage, duration ?? req.durationHint)
    if (cost !== undefined) usage.costUsd = cost
    return { text: json.text.trim(), language: typeof json.language === 'string' ? json.language : undefined, duration, segments, model, provider: this.name, usage }
  }

  async complete(req: LlmRequest): Promise<LlmResult> {
    const content: unknown[] = [{ type: 'text', text: req.input }]
    for (const im of req.images ?? []) content.push({ type: 'image_url', image_url: { url: `data:${im.mediaType};base64,${im.data}` } })
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (this.#o.apiKey) headers.authorization = `Bearer ${this.#o.apiKey}`
    for (const [k, v] of Object.entries(this.#o.headers ?? {})) headers[k.toLowerCase()] = v
    const system = this.#o.schema ? `${req.system}\n\nAnswer with one JSON object that matches this JSON Schema, and with nothing else:\n${JSON.stringify(req.jsonSchema)}` : req.system
    const body = {
      model: this.model,
      [this.#o.maxTokensParam ?? 'max_tokens']: req.maxTokens ?? 8000,
      messages: [{ role: 'system', content: system }, { role: 'user', content }],
      ...(this.#o.schema === 'prompt_only' ? {} : { response_format: { type: 'json_schema', json_schema: { name: 'separe_output', schema: req.jsonSchema, strict: true } } }),
    }
    const res = await send(this.#o.fetch ?? fetch, `${this.#o.baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body) }, this.#o)
    const json = await readJson(res)
    if (json?.error && !json.choices) throw providerAnswerError(null, json)
    const msg = json.choices?.[0]?.message
    if (msg?.refusal) throw new SepareError(422, 'agent_refused', 'The model declined this request', { details: msg.refusal })
    if (json.choices?.[0]?.finish_reason === 'length') throw new SepareError(502, 'agent_output_truncated', 'The model output was cut off')
    // OpenRouter reports what the call cost (usage.cost, in USD credits) on every response.
    const cost = typeof json.usage?.cost === 'number' && Number.isFinite(json.usage.cost) ? { costUsd: json.usage.cost } : {}
    return { output: parseJsonLoose(String(msg?.content ?? '')), usage: { inputTokens: json.usage?.prompt_tokens, outputTokens: json.usage?.completion_tokens, ...cost }, model: json.model ?? this.model, provider: this.name }
  }

  /** 0.37 (TES-373): /chat/completions with tools and `stream: true` (usage in the last chunk; OpenRouter adds `usage.cost`). */
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'text/event-stream' }
    if (this.#o.apiKey) headers.authorization = `Bearer ${this.#o.apiKey}`
    for (const [k, v] of Object.entries(this.#o.headers ?? {})) headers[k.toLowerCase()] = v
    const effort = req.effort && this.#o.efforts && (await this.#o.efforts()).includes(req.effort) ? req.effort : undefined
    const body = openAiChatBody(req, { model: this.model, name: this.name, maxTokensParam: this.#o.maxTokensParam, effort })
    const res = await send(this.#o.fetch ?? fetch, `${this.#o.baseUrl.replace(/\/$/, '')}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body), signal: req.signal }, this.#o)
    let text = '', refusal = '', finish: string | null = null, model = this.model, rawUsage: any = null
    const calls = new Map<number, { id: string; name: string; args: string }>()
    for await (const ev of readSse(res, req.signal)) {
      if (ev.data === '[DONE]') break
      let j: any
      try { j = JSON.parse(ev.data) } catch { continue }
      if (j.error) throw providerAnswerError(null, { error: j.error })
      if (j.model) model = j.model
      if (j.usage) rawUsage = j.usage
      const ch = j.choices?.[0]
      if (!ch) continue
      const d = ch.delta ?? {}
      if (typeof d.content === 'string' && d.content) { text += d.content; yield { type: 'text', text: d.content } }
      if (typeof d.refusal === 'string') refusal += d.refusal
      for (const tc of d.tool_calls ?? []) {
        const i = typeof tc.index === 'number' ? tc.index : calls.size
        const c = calls.get(i) ?? { id: '', name: '', args: '' }
        if (tc.id) c.id = tc.id
        if (tc.function?.name) c.name += tc.function.name
        if (tc.function?.arguments) c.args += tc.function.arguments
        calls.set(i, c)
      }
      if (ch.finish_reason) finish = ch.finish_reason
    }
    if (!finish && !calls.size && !text && !refusal) throw brokenStream('the stream ended without an answer')
    const toolCalls: ChatToolCall[] = []
    for (const [i, c] of [...calls.entries()].sort((a, b) => a[0] - b[0])) {
      const call: ChatToolCall = { id: c.id || `call_${i}`, name: c.name, ...callArgs(c.args) }
      toolCalls.push(call)
      yield { type: 'tool_call', call }
    }
    const cost = typeof rawUsage?.cost === 'number' && Number.isFinite(rawUsage.cost) ? { costUsd: rawUsage.cost } : {}
    const cached = rawUsage?.prompt_tokens_details?.cached_tokens
    const stopReason: ChatStopReason = refusal || finish === 'content_filter' ? 'refusal' : finish === 'length' ? 'max_tokens' : toolCalls.length ? 'tool_use' : finish === 'stop' || finish === null ? 'end' : 'other'
    yield { type: 'done', result: {
      stopReason, model, provider: this.name,
      message: { role: 'assistant', content: text || (refusal && !text ? refusal : ''), ...(toolCalls.length ? { toolCalls } : {}) },
      usage: { inputTokens: rawUsage?.prompt_tokens ?? 0, outputTokens: rawUsage?.completion_tokens ?? 0, ...(typeof cached === 'number' ? { cachedInputTokens: cached } : {}), ...cost },
      raw: { stopReason: finish, usage: rawUsage },
    } }
  }
}

/**
 * TES-551: the OpenAI-compatible adapter (OpenAI, OpenRouter, vLLM, Ollama, LM Studio, gateways). The system segments
 * are joined into one system message; these providers cache a stable prefix on their own (OpenAI from 1,024 tokens,
 * Gemini through OpenRouter implicitly, local servers by prefix reuse), so message hints are dropped. OpenAI itself gets
 * `prompt_cache_key` (the project id): it routes and accounts requests with the same prefix together. Other endpoints
 * do not get it, because strict servers refuse unknown parameters.
 */
export function openAiChatBody(req: ChatRequest, o: { model: string; name: string; maxTokensParam?: 'max_tokens' | 'max_completion_tokens'; effort?: string }): Record<string, unknown> {
  const messages: unknown[] = [{ role: 'system', content: systemString(req.system) }]
  for (const m of req.messages) {
    if (m.role === 'user') {
      // TES-770: images as image_url parts; a PDF as a file part (OpenAI and OpenRouter read it).
      const parts = (m.attachments ?? []).map((a) => (a.kind === 'pdf' ? { type: 'file', file: { filename: a.name, file_data: `data:application/pdf;base64,${a.data}` } } : { type: 'image_url', image_url: { url: `data:${a.mediaType};base64,${a.data}` } }))
      messages.push({ role: 'user', content: parts.length ? [{ type: 'text', text: m.content || ' ' }, ...parts] : m.content })
    } else if (m.role === 'tool') messages.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content })
    else messages.push({ role: 'assistant', content: m.content || (m.toolCalls?.length ? null : ''),
      ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) } : {}) })
  }
  const body: Record<string, unknown> = {
    model: o.model,
    [o.maxTokensParam ?? 'max_tokens']: req.maxTokens ?? 4096,
    messages, stream: true, stream_options: { include_usage: true },
  }
  if (req.tools?.length) body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }))
  if (o.name === 'openai' && req.cacheKey) body.prompt_cache_key = req.cacheKey
  if (o.effort) body.reasoning = { effort: o.effort } // OpenRouter's own parameter, for every model behind it (TES-932)
  return body
}

/**
 * TES-770: the model cannot read what was attached: images (422 llm_vision_unavailable, as for AI actions). TES-815: a
 * PDF goes to a model that does not read PDF files as its text, so `pdf` is only refused when the file has no text
 * Separe can read (422 llm_pdf_unavailable: a scan, or fonts without a Unicode map). The hint says what to do instead.
 */
export function attachmentsUnreadable(kind: 'image' | 'pdf'): SepareError {
  return kind === 'image'
    ? new SepareError(422, 'llm_vision_unavailable', 'This model does not read images', { hint: 'Pick a model that does in AI settings (Server admin › AI: turn on "Accepts images" for it, or add one as a fallback), or describe the image in words' })
    : new SepareError(422, 'llm_pdf_unavailable', 'This model does not read PDF files, and this PDF has no text Separe can read (a scan or an image)', { hint: 'Paste the text you need into the message, or pick a model that reads PDF files in Server admin › AI (Anthropic, OpenAI or OpenRouter, with "Accepts images" on)' })
}

/**
 * TES-770, TES-815: what a provider (a chain, a governed wrapper or a single model) reads in a chat, the one place the
 * assistant, its status and its MCP path ask: images when it sees them; a PDF as the file itself (`native`: Anthropic
 * document blocks, OpenAI and OpenRouter file parts, on a model not marked text-only) or else as its extracted text.
 */
export function attachmentSupport(p: Pick<LlmProvider, 'canSeeImages' | 'canReadPdf'>): { images: boolean; pdf: 'native' | 'text' } {
  return { images: p.canSeeImages !== false, pdf: p.canSeeImages !== false && p.canReadPdf === true ? 'native' : 'text' }
}

// ------------------------------------------------------------------------------------------------ fallback chain (0.22)
export interface ChainEntry {
  provider: LlmProvider
  /** true / false, or null when unknown (tried for images only after the entries known to see them). */
  vision: boolean | null
  /** USD per million tokens, for cost reporting when the provider does not report the cost itself. */
  price: { input: number; output: number } | null
}

/** Errors that mean "this provider cannot answer now", so the next entry is tried. A refusal is not one of them. */
const FALLBACK_CODES = new Set<string>([...PROVIDER_ERROR_CODES, 'agent_output_invalid', 'agent_output_truncated', 'invalid_llm_settings'])

function costOf(usage: LlmUsage | undefined, price: { input: number; output: number } | null): number | undefined {
  if (typeof usage?.costUsd === 'number') return usage.costUsd
  if (!price || !usage) return undefined
  return Math.round(((usage.inputTokens ?? 0) * price.input + (usage.outputTokens ?? 0) * price.output) / 1e6 * 1e6) / 1e6
}

/**
 * Server admin › AI's main model and its ordered fallbacks. A request goes to the first entry; when it fails with a provider
 * error (unreachable, 5xx, rate limit, a rejected key, unusable output) the next one is tried. Requests with images go
 * only to entries that can see them: first those marked or detected as vision-capable, then unknown ones, never those
 * marked as text-only; when none is left the call fails with `422 llm_vision_unavailable`.
 */
export class ChainProvider implements LlmProvider {
  readonly name: string
  readonly model: string
  readonly entries: ChainEntry[]
  /** TES-864: the organization whose connection (and money) this is; null for the server's. */
  readonly organizationId: string | null
  constructor(entries: ChainEntry[], organizationId: string | null = null) {
    this.organizationId = organizationId
    if (!entries.length) throw new Error('ChainProvider needs at least one entry')
    this.entries = entries
    this.name = entries[0].provider.name
    this.model = entries[0].provider.model
  }
  get canSeeImages(): boolean | null {
    if (this.entries.some((e) => e.vision === true)) return true
    return this.entries.some((e) => e.vision === null) ? null : false
  }
  /** The entries an image request may go to, in the order they are tried. */
  visionOrder(): ChainEntry[] {
    return [...this.entries.filter((e) => e.vision === true), ...this.entries.filter((e) => e.vision === null)]
  }
  /** TES-770: some entry reads PDFs natively (and is not marked text-only). */
  get canReadPdf(): boolean { return this.entries.some((e) => e.vision !== false && e.provider.canReadPdf === true) }

  async complete(req: LlmRequest): Promise<LlmResult> {
    const candidates = req.images?.length ? this.visionOrder() : this.entries
    if (!candidates.length) {
      throw new SepareError(422, 'llm_vision_unavailable', `None of the models set up in ${aiPlace(this.organizationId)} accepts images`, {
        details: { models: this.entries.map((e) => ({ provider: e.provider.name, model: e.provider.model, vision: e.vision })) },
        hint: `In ${aiPlace(this.organizationId)}, turn on "Accepts images" for a model that can see images, or add one as a fallback (Claude models, gpt-5.5, an OpenRouter model with image input)`,
      })
    }
    const attempts: Attempt[] = []
    for (let i = 0; i < candidates.length; i++) {
      const e = candidates[i]
      try {
        const r = await e.provider.complete(req)
        const costUsd = costOf(r.usage, e.price)
        return { ...r, provider: r.provider ?? e.provider.name, model: r.model ?? e.provider.model, usage: { ...(r.usage ?? {}), ...(costUsd !== undefined ? { costUsd } : {}) }, ...(attempts.length ? { fallbackFrom: attempts } : {}) }
      } catch (err) {
        const se = err as SepareError
        if (!FALLBACK_CODES.has(se?.code) || i === candidates.length - 1) throw noteAttempts(err, attempts, this.organizationId)
        attempts.push({ provider: e.provider.name, model: e.provider.model, code: se.code, message: se.message })
      }
    }
    throw new Error('unreachable')
  }

  /**
   * 0.37 (TES-373): chat with fallback before the first streamed token. TES-770: a conversation with an attachment goes
   * only to the entries that can read it (images: as for complete; PDFs: entries that read them natively).
   */
  chat(req: ChatRequest): AsyncIterable<ChatEvent> {
    const atts = req.messages.flatMap((m) => (m.role === 'user' ? m.attachments ?? [] : []))
    if (!atts.length) return chainChat(this.entries, req, this.organizationId)
    let entries = atts.some((a) => a.kind === 'image') ? this.visionOrder() : this.entries
    if (atts.some((a) => a.kind === 'pdf')) entries = entries.filter((e) => e.vision !== false && e.provider.canReadPdf === true)
    if (!entries.length) throw attachmentsUnreadable(atts.some((a) => a.kind === 'pdf') ? 'pdf' : 'image')
    return chainChat(entries, req, this.organizationId)
  }

  /** TES-457: entries that can transcribe, in order. */
  transcribeOrder(): ChainEntry[] { return this.entries.filter((e) => e.provider.canTranscribe === true && typeof e.provider.transcribe === 'function') }
  get canTranscribe(): boolean { return this.transcribeOrder().length > 0 }
  get transcriptionModel(): string | null { return this.transcribeOrder()[0]?.provider.transcriptionModel ?? null }

  /** TES-457: speech to text with the chain's fallback rules, over the entries that can transcribe. */
  async transcribe(req: TranscribeRequest): Promise<TranscribeResult> {
    const candidates = this.transcribeOrder()
    if (!candidates.length) throw transcriptionUnavailable(this.entries.map((e) => ({ provider: e.provider.name, model: e.provider.model })))
    const attempts: Attempt[] = []
    for (let i = 0; i < candidates.length; i++) {
      try {
        return await candidates[i].provider.transcribe!(req)
      } catch (err) {
        const se = err as SepareError
        if (!FALLBACK_CODES.has(se?.code) || i === candidates.length - 1) throw noteAttempts(err, attempts, this.organizationId)
        attempts.push({ provider: candidates[i].provider.name, model: candidates[i].provider.model, code: se.code, message: se.message })
      }
    }
    throw new Error('unreachable')
  }
}


/**
 * 0.37 (TES-373): chat through the chain. An entry that fails before it streamed anything (provider error, no chat
 * support) hands over to the next one; once text or a tool call was streamed, an error ends the turn.
 */
async function* chainChat(entries: ChainEntry[], req: ChatRequest, organizationId: string | null): AsyncGenerator<ChatEvent> {
  const candidates = entries.filter((e) => typeof e.provider.chat === 'function')
  if (!candidates.length) throw new SepareError(422, 'llm_chat_unavailable', `None of the models set up in ${aiPlace(organizationId)} supports chat`, { hint: `Add an Anthropic, OpenAI, OpenRouter or OpenAI-compatible model in ${aiPlace(organizationId)}` })
  const attempts: Attempt[] = []
  for (let i = 0; i < candidates.length; i++) {
    const e = candidates[i]
    let started = false
    try {
      for await (const ev of e.provider.chat!(req)) {
        if (ev.type === 'done') {
          const costUsd = costOf(ev.result.usage, e.price)
          yield { type: 'done', result: { ...ev.result, usage: { ...ev.result.usage, ...(costUsd !== undefined ? { costUsd } : {}) }, ...(attempts.length ? { fallbackFrom: attempts } : {}) } }
        } else { started = true; yield ev }
      }
      return
    } catch (err) {
      const se = err as SepareError
      if (started || !FALLBACK_CODES.has(se?.code) || i === candidates.length - 1) throw noteAttempts(err, attempts, organizationId)
      attempts.push({ provider: e.provider.name, model: e.provider.model, code: se.code, message: se.message })
    }
  }
}

/** POST with timeout and retries on 408/409/429/5xx and network errors (honours retry-after, capped at 20 s). */
async function send(f: FetchLike, url: string, init: RequestInit, o: { timeoutMs?: number; maxRetries?: number }): Promise<Response> {
  const hide = (s: string) => hideCredentials(s, headerCredentials(init.headers as Record<string, string>))
  let res: Response
  try {
    res = await fetchWithRetry(f, url, init, {
      retries: o.maxRetries ?? 2, timeoutMs: o.timeoutMs ?? 120_000,
      retryStatus: (status) => RETRY_STATUS.has(status),
      delayMs: (attempt, r) => (r && retryAfterMs(r, 20_000)) ?? backoff(attempt),
    })
  } catch (e) {
    if (init.signal?.aborted) throw new SepareError(499, 'client_closed', 'The request was cancelled')
    throw providerConnectionError(e, hide)
  }
  if (res.ok) return res
  const text = hide(await res.text().catch(() => ''))
  let body: unknown = text
  try { body = JSON.parse(text) } catch { /* a proxy's page or plain text: only its status counts */ body = /^\s*</.test(text) ? null : text }
  throw providerAnswerError(res.status, body)
}
/** The JSON of a successful answer; a connection that breaks off and a page that is not JSON are provider errors. */
async function readJson(res: Response): Promise<any> {
  try { return await res.json() } catch (e) { throw providerConnectionError(e) }
}
const RETRY_STATUS = new Set([408, 409, 429, 500, 502, 503, 504, 529])
const backoff = (attempt: number) => Math.min(500 * 2 ** attempt + Math.random() * 250, 8000)

/** Parse model output as JSON, tolerating a Markdown code fence around it. */
export function parseJsonLoose(text: string): unknown {
  const t = text.trim()
  try { return JSON.parse(t) } catch { /* fall through */ }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(t)
  if (fenced) { try { return JSON.parse(fenced[1]) } catch { /* fall through */ } }
  const start = t.indexOf('{'), end = t.lastIndexOf('}')
  if (start >= 0 && end > start) { try { return JSON.parse(t.slice(start, end + 1)) } catch { /* fall through */ } }
  throw new SepareError(502, 'agent_output_invalid', 'The model did not return valid JSON', { details: t.slice(0, 300) })
}

