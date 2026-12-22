// TES-943: what Separe knows about Ollama, local (kind `ollama`) and Ollama Cloud (kind `ollama-cloud`). Both speak the
// OpenAI-compatible API (src/ai/provider.ts OpenAiCompatibleProvider); this file adds what that API does not say, from
// Ollama's own one next to it (docs.ollama.com/api):
//
//   GET  /api/tags     the models (a local server: the downloaded ones; the cloud: every cloud model, without a key)
//   POST /api/show     what a model can do (completion, tools, vision, embedding, …), its largest context and its num_ctx
//   GET  /api/ps       local: the context a loaded model runs with
//   GET  /api/balance  cloud: proves the key for free and says whether credit is left
//
// Three facts shape it. A local model starts with a small context (4k below 24 GiB of video memory) that the
// OpenAI-compatible API cannot change, and a longer prompt is cut off without an error. The cloud does not enforce a
// JSON schema, so the schema also goes into the prompt. And the lists name models that cannot chat (decision, embedding).
import type { SepareError } from '../lib/errors.ts'
import { getJson, noteContextLength, type ListedModel, type ListTarget } from './models.ts'
import { ProviderError, providerFacts } from './provider-errors.ts'
import type { LlmProvider } from './provider.ts'

export const isOllamaKind = (kind: string | null | undefined): kind is 'ollama' | 'ollama-cloud' => kind === 'ollama' || kind === 'ollama-cloud'
/** A model that runs in Ollama's cloud: every model of the cloud kind, and `name:cloud` through a signed-in local server. */
export const runsInCloud = (kind: string, model: string | null) => kind === 'ollama-cloud' || /[:-]cloud$/.test(model ?? '')

/** Tokens of context the assistant and agent runs need (docs.ollama.com/context-length asks for the same). */
export const OLLAMA_CONTEXT = 64_000
/** Decision models answer yes/no questions and scores, and refuse /chat/completions (docs.ollama.com/capabilities/decision). */
const DECISION_MODEL = /^(?:.*\/)?(?:clef|clef-flash|nimble|tev1)(?::.*)?$/i
/** How many models one listing asks about, and how many at once. */
const MAX_SHOWN = 80, SHOW_AT_ONCE = 8

type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>
const rootOf = (t: ListTarget) => t.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '')
const headersOf = (t: ListTarget): Record<string, string> => ({ accept: 'application/json', ...(t.headers ?? {}), ...(t.apiKey ? { authorization: `Bearer ${t.apiKey}` } : {}) })
const positive = (v: unknown): number | null => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null }

/** The address of an Ollama server as people type it (http://localhost:11434, …/api) as its OpenAI-compatible one (…/v1). */
export function ollamaBaseUrl(url: string): string {
  const u = url.replace(/\/+$/, '')
  return new URL(u).pathname === '/' ? `${u}/v1` : u.replace(/\/api$/, '/v1')
}

interface Shown { capabilities: string[] | null; maxContext: number | null; numCtx: number | null }
/** What the server says about one model; null when it does not answer. */
async function show(f: FetchLike, t: ListTarget, model: string, timeoutMs: number): Promise<Shown | null> {
  try {
    const { status, json } = await getJson(f, `${rootOf(t)}/api/show`, { ...headersOf(t), 'content-type': 'application/json' }, timeoutMs, { model })
    if (status !== 200 || !json) return null
    const info = Object.entries((json.model_info ?? {}) as Record<string, unknown>).find(([k]) => k.endsWith('.context_length'))
    return {
      capabilities: Array.isArray(json.capabilities) ? json.capabilities.map(String) : null,
      maxContext: positive(info?.[1]), numCtx: positive(/^\s*num_ctx\s+(\d+)/m.exec(String(json.parameters ?? ''))?.[1]),
    }
  } catch { return null }
}
/** The context each loaded model of a local server runs with, by name. */
async function running(f: FetchLike, t: ListTarget, timeoutMs: number): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  try {
    const { json } = await getJson(f, `${rootOf(t)}/api/ps`, headersOf(t), timeoutMs)
    for (const m of Array.isArray(json?.models) ? json.models : []) { const n = positive(m?.context_length); if (n) for (const name of [m.name, m.model]) if (typeof name === 'string') out.set(name, n) }
  } catch { /* an older server, or one behind a proxy that hides it */ }
  return out
}
/** "llama3.1" is "llama3.1:latest". */
const runningOf = (ps: Map<string, number>, model: string) => ps.get(model) ?? ps.get(`${model}:latest`) ?? null
/** The context a model runs with: the cloud gives its largest; a local one its num_ctx, else what it was loaded with. */
const contextOf = (kind: string, model: string, s: Shown | null, ps: Map<string, number>) => (runsInCloud(kind, model) ? s?.maxContext ?? null : s?.numCtx ?? runningOf(ps, model))

const canChat = (id: string, s: Shown | null) => !DECISION_MODEL.test(id) && (!s?.capabilities || s.capabilities.includes('completion'))
const has = (s: Shown | null, what: string): boolean | null => (s?.capabilities ? s.capabilities.includes(what) : null)

export interface OllamaList { models: ListedModel[]; note: string | null }
/** The models of `GET /api/tags` that can chat, with what each can do. `tags`: that answer's `models`. */
export async function describeOllamaModels(f: FetchLike, t: ListTarget, tags: unknown[], timeoutMs: number): Promise<OllamaList> {
  const ids = [...new Set(tags.map((m: any) => m?.model ?? m?.name).filter((x): x is string => typeof x === 'string' && !!x))]
  const shown = new Map<string, Shown | null>()
  const asked = ids.slice(0, MAX_SHOWN)
  for (let i = 0; i < asked.length; i += SHOW_AT_ONCE) await Promise.all(asked.slice(i, i + SHOW_AT_ONCE).map(async (id) => { shown.set(id, await show(f, t, id, timeoutMs)) }))
  const ps = t.kind === 'ollama' ? await running(f, t, timeoutMs) : new Map<string, number>()
  const models = ids.filter((id) => canChat(id, shown.get(id) ?? null)).map((id): ListedModel => {
    const s = shown.get(id) ?? null
    return { id, name: null, vision: has(s, 'vision'), tools: has(s, 'tools'), priceInput: null, priceOutput: null, contextLength: contextOf(t.kind, id, s, ps), structuredOutputs: null }
  })
  const left = ids.length - models.length
  return { models, note: left ? `${left} ${left === 1 ? 'model that cannot chat is' : 'models that cannot chat are'} left out (embedding and decision models)` : null }
}

/** The key check of Ollama Cloud (its model list needs no key): the HTTP answer, and whether the account has credit left. */
export async function ollamaCloudAccount(f: FetchLike, t: ListTarget, timeoutMs: number): Promise<{ status: number; json: any; text: string; noCredit: boolean }> {
  const r = await getJson(f, `${rootOf(t)}/api/balance`, headersOf(t), timeoutMs)
  const usd = (v: any) => (typeof v?.balance_usd === 'number' ? v.balance_usd : null)
  const included = usd(r.json?.included), purchased = usd(r.json?.purchased)
  return { ...r, noCredit: r.status === 200 && included !== null && included <= 0 && (purchased ?? 0) <= 0 }
}

/** Does the model take images? null when the server does not say. */
export const ollamaVision = async (f: FetchLike, t: ListTarget, model: string, timeoutMs: number): Promise<boolean | null> => has(await show(f, t, model, timeoutMs), 'vision')

// ------------------------------------------------------------------------------------------------ test connection
/** One thing the test found out about a model, in plain words; `fix` is the exact setting to change. */
export interface ModelCheck { id: 'structured' | 'tools' | 'context'; status: 'ok' | 'warn' | 'unknown'; message: string; fix?: string }

/** After the test call answered: does the model call tools, and is its context large enough? */
export async function ollamaChecks(p: LlmProvider, f: FetchLike, t: ListTarget): Promise<ModelCheck[]> {
  const tools = await toolCheck(p)
  // The model is loaded now, so /api/ps knows the context it runs with.
  const [s, ps] = await Promise.all([show(f, t, p.model, 5000), runsInCloud(t.kind, p.model) ? new Map<string, number>() : running(f, t, 5000)])
  return [tools, contextCheck(t.kind, p.model, runsInCloud(t.kind, p.model) ? s?.maxContext ?? null : runningOf(ps, p.model) ?? s?.numCtx ?? null, s?.maxContext ?? null)]
}

const NO_TOOLS_FIX = 'AI actions and translation work without tools. For the assistant and agents choose a model with the "tools" label on ollama.com/search'
async function toolCheck(p: LlmProvider): Promise<ModelCheck> {
  try {
    for await (const ev of p.chat!({
      system: [{ text: 'You are a connection check. Do what the person asks by calling the tool.' }],
      messages: [{ role: 'user', content: 'Call the tool report_ready with ready set to true.' }],
      tools: [{ name: 'report_ready', description: 'Report that the connection is ready', parameters: { type: 'object', properties: { ready: { type: 'boolean' } }, required: ['ready'], additionalProperties: false } }],
      maxTokens: 4096,
    })) {
      if (ev.type !== 'done') continue
      if (ev.result.message.toolCalls?.some((c) => c.name === 'report_ready' && !c.invalidArguments)) return { id: 'tools', status: 'ok', message: 'Calls tools: the assistant and agents can use it' }
      if (ev.result.stopReason === 'max_tokens') return { id: 'tools', status: 'unknown', message: 'Tools could not be checked: the model was still thinking when the test ended' }
    }
    return { id: 'tools', status: 'warn', message: 'Does not call tools: the assistant and agents can only talk with it, not work', fix: NO_TOOLS_FIX }
  } catch (e) {
    if (providerFacts(e).status === 400) return { id: 'tools', status: 'warn', message: 'Does not support tools: the assistant and agents cannot use it', fix: NO_TOOLS_FIX }
    return { id: 'tools', status: 'unknown', message: `Tools could not be checked: ${e instanceof ProviderError ? e.forAdmin().message : (e as Error).message}` }
  }
}

const n = (x: number) => x.toLocaleString('en')
/** Exported for its test: the words for a context of `now` tokens on a model that could have `max`. */
export function contextCheck(kind: string, model: string, now: number | null, max: number | null): ModelCheck {
  const cloud = runsInCloud(kind, model)
  if (now) noteContextLength(model, now)
  if (now && now >= OLLAMA_CONTEXT) return { id: 'context', status: 'ok', message: `Context of ${n(now)} tokens: enough for the assistant and agents` }
  if (max && max < OLLAMA_CONTEXT) return { id: 'context', status: 'warn', message: `This model takes at most ${n(max)} tokens of context: too few for the assistant and agents, which need ${n(OLLAMA_CONTEXT)}`, fix: 'Use it for AI actions and translation, and choose a model with a larger context for the assistant' }
  if (cloud) return { id: 'context', status: 'unknown', message: 'Ollama did not say how much context this model has. Cloud models run with their largest' }
  const as = `${model.replace(/^.*\//, '').replace(/[^\w.-]+/g, '-')}-64k`
  const fix = `Set Context length to 64k in the Ollama app's settings, or start the server with OLLAMA_CONTEXT_LENGTH=${OLLAMA_CONTEXT} ollama serve. For this model only: a Modelfile with the lines "FROM ${model}" and "PARAMETER num_ctx ${OLLAMA_CONTEXT}", then ollama create ${as} -f Modelfile, and choose ${as} here. A larger context needs more memory`
  if (now) return { id: 'context', status: 'warn', message: `Runs with a context of ${n(now)} tokens. The assistant and agents need ${n(OLLAMA_CONTEXT)}: Ollama cuts a longer prompt off without an error`, fix }
  return { id: 'context', status: 'unknown', message: `The context could not be read. Check the CONTEXT column of ollama ps: the assistant and agents need ${n(OLLAMA_CONTEXT)} tokens`, fix }
}

/** Nothing answers at the address of a local Ollama. */
export const OLLAMA_UNREACHABLE = 'Start Ollama and check the address. When Separe runs in Docker, localhost is the container: use http://host.docker.internal:11434/v1, and let Ollama listen on more than loopback (OLLAMA_HOST=0.0.0.0)'
/** What to do about a failed call to Ollama, or null for the general hint of its code. */
export function ollamaHint(kind: string, model: string, e: unknown): string | null {
  const code = (e as SepareError | null)?.code
  const cloud = kind === 'ollama-cloud'
  if (code === 'agent_provider_error' && providerFacts(e).status === 400) return 'Ollama refused to chat with this model. Decision models (clef, nimble) and embedding models cannot chat: choose another model from the list'
  if (code === 'agent_provider_no_credit') return 'The key is right, but the Ollama account has no credit for this model. Add credit or a plan on ollama.com/settings, then test again'
  if (code === 'agent_provider_auth') return cloud ? 'Create a key on ollama.com/settings/keys and enter it here' : runsInCloud(kind, model) ? 'A cloud model through your own Ollama needs a sign-in: run ollama signin on that computer' : null
  if (code === 'agent_provider_model_unknown') return cloud ? 'Choose a model from the list. Cloud names have no ":cloud" at the end here' : `Download the model first: ollama pull ${model}. Or choose one from the list`
  if (code === 'agent_output_invalid') return 'The model answered, but not with the JSON Separe asked for, so AI actions would fail. Choose a newer or larger model'
  if (cloud) return null
  if (code === 'agent_provider_unreachable') return OLLAMA_UNREACHABLE
  if (code === 'agent_provider_timeout') return 'The first call loads the model into memory, which can take minutes. Test again, or choose a smaller model'
  return null
}
