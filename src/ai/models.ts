// 0.22 (TES-336): the model list of an LLM provider, for the model picker in Server admin › AI, the provider check (a free
// call that proves the key works) and the vision and price detection of OpenRouter models. Plain fetch, no SDK.
//
//   anthropic          GET {base}/v1/models (x-api-key)             ids and names; every Claude model accepts images
//   openai             GET {base}/models (Bearer)                   ids only: vision and prices are set by hand
//   openrouter         GET {base}/key (Bearer) + GET {base}/models  ids, names, image input, prices per token, context
//   openai-compatible  GET {base}/models (Bearer, extra headers)    ids only (LM Studio, vLLM, gateways)
//   ollama, ollama-cloud  GET /api/tags, POST /api/show per model  ids, tools, images, context (src/ai/ollama.ts)
import { createHash } from 'node:crypto'
import { SepareError } from '../lib/errors.ts'
import { headerCredentials, hideCredentials } from '../lib/redact.ts'
import { describeOllamaModels, isOllamaKind, ollamaCloudAccount, OLLAMA_UNREACHABLE } from './ollama.ts'

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>

export interface ListedModel {
  id: string
  name: string | null
  /** true / false when the provider says so, null when it does not. */
  vision: boolean | null
  /** USD per million tokens, when the provider publishes it. */
  priceInput: number | null
  priceOutput: number | null
  contextLength: number | null
  /** Does the model take JSON schema output (response_format)? null when unknown. */
  structuredOutputs: boolean | null
  /** Does the model call tools (the assistant and agents need it)? null when unknown. */
  tools: boolean | null
  /** TES-932: the reasoning efforts a request may ask for (OpenRouter), only for a model that reasons without being asked to. */
  efforts?: string[]
}
/** `note`: something about the list or the account a person should know (TES-943). */
export interface ModelList { models: ListedModel[]; keyChecked: boolean; ms: number; note?: string | null }

/** What a listing needs: the kind, the endpoint, the key and the headers (values in clear, never logged). */
export interface ListTarget { kind: string; baseUrl: string; apiKey?: string; headers?: Record<string, string> }

const ANTHROPIC_MODELS_VERSION = '2023-06-01'
const CACHE_MS = 10 * 60_000
/** A local Ollama lists what was just downloaded. */
const LOCAL_CACHE_MS = 15_000
const cache = new Map<string, { at: number; list: ModelList }>()

const fail = (status: number, message: string, response: unknown, hint: string) =>
  new SepareError(422, 'llm_models_unavailable', message, { details: { status, response }, hint })

/** A GET, or a POST of `body`, read as JSON (null when it is none). An error never repeats the key or a header value. */
export async function getJson(f: FetchLike, url: string, headers: Record<string, string>, timeoutMs: number, body?: unknown, unreachableHint?: string | null): Promise<{ status: number; json: any; text: string }> {
  let res: Response
  try { res = await f(url, { headers, signal: AbortSignal.timeout(timeoutMs), ...(body !== undefined ? { method: 'POST', body: JSON.stringify(body) } : {}) }) } catch (e) {
    if (e instanceof SepareError) throw e // a refused address; a socket error has a code too (ECONNREFUSED), and no message when both ::1 and 127.0.0.1 refuse
    const x = e as { message?: string; code?: string; cause?: { code?: string } }
    throw fail(0, `${new URL(url).host} is not reachable: ${hideCredentials(x.message || x.code || x.cause?.code || 'no answer', headerCredentials(headers))}`, null, unreachableHint ?? 'Check the base URL and that this server can reach it')
  }
  let text: string
  try { text = await res.text() } catch (e) {
    // The answer started but stopped (a timeout or a dropped connection while the body was read): the same error as no answer.
    throw fail(0, `${new URL(url).host} did not finish its answer: ${(e as Error).message}`, null, 'Try again in a minute; if it keeps failing, check the base URL and that this server can reach it')
  }
  if (!res.ok) text = hideCredentials(text, headerCredentials(headers)) // some servers repeat the key they refuse
  let json: any = null
  try { json = JSON.parse(text) } catch { /* not JSON */ }
  return { status: res.status, json, text }
}

const perMillion = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1e6) / 1e6 : null
}

function rejected(kind: string, status: number, json: any, text: string): SepareError {
  const detail = json?.error?.message ?? json?.message ?? text.slice(0, 300)
  if (status === 401 || status === 403) return fail(status, 'The provider rejected the API key', detail, 'Check the API key (and, for a gateway, the extra headers it expects)')
  if (status === 404) return fail(status, `This endpoint offers no model list (HTTP 404)`, detail, kind === 'openai-compatible' ? 'Type the model id by hand; Test connection still checks it. Base URLs of OpenAI-compatible endpoints usually end in /v1' : 'Check the base URL')
  return fail(status, `The provider answered HTTP ${status} to the model list`, detail, 'Check the base URL and the key, then try again')
}

/**
 * TES-551 (M3): the context window a provider's model list gave for this model id (OpenRouter publishes
 * context_length), from the lists this process fetched; null when no list named it. The context budget of the
 * assistant and agent runs reads it first (src/ai/runtime/context.ts).
 */
export function listedContextLength(model: string): number | null {
  const seen = observed.get(model)
  if (seen) return seen
  for (const { list } of cache.values()) {
    const m = list.models.find((x) => x.id === model)
    if (m?.contextLength && m.contextLength > 0) return m.contextLength
  }
  return null
}

/** TES-943: the context a connection test saw a local model run with (it is a setting of that server, not of the model). */
const observed = new Map<string, number>()
export const noteContextLength = (model: string, tokens: number) => { observed.set(model, tokens) }

/**
 * OpenRouter's `reasoning` of a model: `supported_efforts` (null: every level; left out: none to choose) and whether it
 * reasons by default. An effort on a model that does not would switch reasoning on, so those have none here.
 */
function effortsOf(r: any): { efforts?: string[] } {
  if (!r || typeof r !== 'object' || !(r.mandatory === true || r.default_enabled === true) || r.default_effort === 'none') return {}
  if (r.supported_efforts === null) return { efforts: ['max', 'xhigh', 'high', 'medium', 'low', 'minimal'] }
  const list = Array.isArray(r.supported_efforts) ? r.supported_efforts.filter((e: unknown): e is string => typeof e === 'string' && e !== 'none') : []
  return list.length ? { efforts: list } : {}
}
/** TES-932: the efforts of one model on OpenRouter, from its public list (cached; asked without the key). A variant such as `:nitro` has those of its model. Nothing when the list cannot be read. */
export async function openRouterEfforts(baseUrl: string, model: string, f?: FetchLike): Promise<string[]> {
  try {
    const { models } = await listModels({ kind: 'openrouter', baseUrl }, { fetch: f, timeoutMs: 3000 })
    return (models.find((m) => m.id === model) ?? models.find((m) => m.id === model.replace(/:[^/:]+$/, '')))?.efforts ?? []
  } catch { return [] }
}

/** The provider's models (cached for ten minutes per endpoint and key). Throws `422 llm_models_unavailable`. */
export async function listModels(t: ListTarget, o: { fetch?: FetchLike; timeoutMs?: number; fresh?: boolean } = {}): Promise<ModelList> {
  const f = o.fetch ?? fetch
  const timeoutMs = o.timeoutMs ?? 10_000
  const base = t.baseUrl.replace(/\/$/, '')
  const key = createHash('sha256').update(JSON.stringify([t.kind, base, t.apiKey ?? '', t.headers ?? {}])).digest('hex')
  const hit = cache.get(key)
  if (!o.fresh && hit && Date.now() - hit.at < (t.kind === 'ollama' ? LOCAL_CACHE_MS : CACHE_MS)) return hit.list
  const started = Date.now()
  let models: ListedModel[] = []
  let keyChecked = false
  let note: string | null = null
  const bare = (id: string, name: string | null = null): ListedModel => ({ id, name, vision: null, priceInput: null, priceOutput: null, contextLength: null, structuredOutputs: null, tools: null })

  if (t.kind === 'anthropic') {
    const r = await getJson(f, `${base}/v1/models?limit=1000`, { 'x-api-key': t.apiKey ?? '', 'anthropic-version': ANTHROPIC_MODELS_VERSION }, timeoutMs)
    if (r.status !== 200) throw rejected(t.kind, r.status, r.json, r.text)
    keyChecked = true
    models = (Array.isArray(r.json?.data) ? r.json.data : []).filter((m: any) => typeof m?.id === 'string')
      .map((m: any) => ({ ...bare(m.id, typeof m.display_name === 'string' ? m.display_name : null), vision: true, structuredOutputs: true, tools: true }))
  } else if (isOllamaKind(t.kind)) {
    let noCredit = false
    if (t.kind === 'ollama-cloud') {
      const k = await ollamaCloudAccount(f, t, timeoutMs)
      if (k.status === 401 || k.status === 403) throw rejected(t.kind, k.status, k.json, k.text)
      keyChecked = k.status === 200
      noCredit = k.noCredit
    }
    const r = await getJson(f, `${base.replace(/\/v1$/, '')}/api/tags`, { accept: 'application/json', ...(t.apiKey ? { authorization: `Bearer ${t.apiKey}` } : {}) }, timeoutMs, undefined, t.kind === 'ollama' ? OLLAMA_UNREACHABLE : null)
    if (r.status !== 200) throw rejected(t.kind, r.status, r.json, r.text)
    const listed = await describeOllamaModels(f, t, Array.isArray(r.json?.models) ? r.json.models : [], timeoutMs)
    models = listed.models
    note = [noCredit ? 'The account has no credit left, so models that need credit will not answer: add some on ollama.com/settings' : null,
      !models.length && t.kind === 'ollama' ? 'No chat model is downloaded yet: run ollama pull with a model name from ollama.com/search?c=tools' : null, listed.note].filter(Boolean).join('. ') || null
  } else {
    const headers: Record<string, string> = { accept: 'application/json', ...(t.headers ?? {}) }
    if (t.apiKey) headers.authorization = `Bearer ${t.apiKey}`
    if (t.kind === 'openrouter' && t.apiKey) {
      // The model list is public on OpenRouter; /key proves the key works (it costs nothing).
      const k = await getJson(f, `${base}/key`, headers, timeoutMs)
      if (k.status !== 200) throw rejected(t.kind, k.status, k.json, k.text)
      keyChecked = true
    }
    // OpenRouter: the public list, without the key. Asked with a key, it is filtered for that account and can take
    // half a minute to come back; the key is already proven by /key above.
    const listHeaders = t.kind === 'openrouter' ? Object.fromEntries(Object.entries(headers).filter(([k]) => k !== 'authorization')) : headers
    const r = await getJson(f, `${base}/models`, listHeaders, timeoutMs)
    if (r.status !== 200) throw rejected(t.kind, r.status, r.json, r.text)
    if (t.kind !== 'openrouter') keyChecked = !!t.apiKey
    const data = Array.isArray(r.json?.data) ? r.json.data : Array.isArray(r.json?.models) ? r.json.models : []
    models = data.filter((m: any) => typeof m?.id === 'string').map((m: any): ListedModel => {
      if (t.kind !== 'openrouter') return bare(m.id, typeof m.name === 'string' ? m.name : null)
      const inputs: unknown = m.architecture?.input_modalities
      const params: unknown = m.supported_parameters
      return {
        id: m.id, name: typeof m.name === 'string' ? m.name : null,
        vision: Array.isArray(inputs) ? inputs.includes('image') : null,
        priceInput: perMillion(m.pricing?.prompt), priceOutput: perMillion(m.pricing?.completion),
        contextLength: Number.isFinite(m.context_length) ? Number(m.context_length) : null,
        structuredOutputs: Array.isArray(params) ? params.includes('structured_outputs') || params.includes('response_format') : null,
        tools: Array.isArray(params) ? params.includes('tools') : null,
        ...effortsOf(m.reasoning),
      }
    })
  }
  models.sort((a, b) => a.id.localeCompare(b.id))
  const list: ModelList = { models, keyChecked, ms: Date.now() - started, ...(note ? { note } : {}) }
  cache.set(key, { at: Date.now(), list })
  if (cache.size > 50) cache.delete(cache.keys().next().value!)
  return list
}

/** Tests: forget cached lists. */
export function clearModelCache() { cache.clear(); observed.clear() }
