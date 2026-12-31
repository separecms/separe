// 0.21 (WS-W) / 0.22 (TES-336): the server's LLM, configured in Server admin › AI and built like Server admin › Email
// (src/email/instance.ts). It runs the core AI actions (agent actions, AI automation steps, AI translation) and plugins
// that use ctx.llm (such as SEO insights). Stored in the admin database (the setting `instance.llm`):
// Server admin › AI is its only source (TES-517: no environment variables). Without a stored setting AI features are off.
//
// 0.22 settings: `providers` (connections: Anthropic, OpenAI, OpenRouter, Ollama, Ollama Cloud or a custom OpenAI-compatible endpoint, each
// with its key and, for custom endpoints, extra headers; secrets sealed with SEPARE_SECRET_KEY) and `models`, an
// ordered list of provider + model: the first is the main model, the rest are fallbacks tried in order when a provider
// fails. Each model says whether it accepts images (detected for Anthropic and OpenRouter, a switch otherwise) and may
// carry a price per million tokens for cost reporting (OpenRouter reports the cost itself). Keys and header values go
// in `secrets`, per connection id. These lists are the only shape the API accepts.
//
// TES-520: `purposes` holds an optional chain per purpose next to the default chain: { assistant?: [...], translation?: [...] }
// with the entry shape of `models`. A purpose without a chain uses the default chain; everything that is not a purpose
// (agent actions, automation AI steps, plugins' ctx.llm) always does. AI_PURPOSES is the one list: a new purpose is a
// name there, its label in PURPOSE_INFO and the AI feature that uses it (FEATURE_PURPOSE in src/ai/access.ts).
//
// Saving applies at once (no restart): AgentService.provider asks currentProvider() on every use; other processes on
// the same database pick the change up within a few seconds. Test connection makes one tiny call per model.
//
// TES-864: an organization has the same settings for itself (Organization settings › AI): one more row of the settings store
// (`organization.llm:<id>`, removed with the organization) with the same shape, sealing, validation and chains. Every
// function here takes that organization's id as its last argument; null is the server. Which of the two a project uses is
// decided in one place, src/ai/connection.ts. An organization's endpoints follow the outbound rule of everything an
// organization enters (public addresses, unless SEPARE_ALLOW_PRIVATE_NETWORK allows more): only the server's own
// connections may name a model server on the private network.
import { isIP } from 'node:net'
import { lookup } from 'node:dns/promises'
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { allowPrivateNetwork, assertPublicUrl, guardedFetch, isLinkLocalAddress, type OutboundPolicy } from '../lib/outbound.ts'
import { isObj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { decryptSecret, isEncrypted } from '../lib/secrets.ts'
import { sealSecrets, secretState, type StoredSecrets } from '../lib/secrets.ts'
import { AnthropicProvider, ChainProvider, DEFAULT_ANTHROPIC_MODEL, OpenAiCompatibleProvider, transcriptionUnavailable, type ChainEntry, type LlmProvider } from './provider.ts'
import { callErrorLog, ORGANIZATION_AI, providerFacts, SERVER_AI } from './provider-errors.ts'
import { storedBudget, validateBudget, type AiBudget } from './settings.ts'
import { listModels, openRouterEfforts, type ListTarget, type ModelList } from './models.ts'
import { isOllamaKind, ollamaBaseUrl, ollamaChecks, ollamaHint, ollamaVision, runsInCloud, type ModelCheck } from './ollama.ts'

export const META_KEY = 'instance.llm'
/** TES-864: whose settings: an organization's id, or null for the server's. */
export type LlmOwner = string | null
/** TES-864: the settings store's key of an organization's AI settings (src/organizations/store.ts removes it with the organization). */
export const organizationLlmKey = (organizationId: string) => `organization.llm:${organizationId}`
const keyOf = (org: LlmOwner) => (org ? organizationLlmKey(org) : META_KEY)
/** Where a person changes them, for messages. */
const placeOf = (org: LlmOwner) => (org ? ORGANIZATION_AI : SERVER_AI)
const LLM_KINDS = ['anthropic', 'openai', 'openrouter', 'ollama', 'ollama-cloud', 'openai-compatible'] as const
export type LlmKind = (typeof LLM_KINDS)[number]
const LLM_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
const MAX_PROVIDERS = 8
const MAX_MODELS = 10
const MAX_HEADERS = 20

/** TES-520: what a model chain can be chosen for besides the default chain. */
export const AI_PURPOSES = ['assistant', 'translation', 'transcription'] as const
export type AiPurpose = (typeof AI_PURPOSES)[number]
export const PURPOSE_INFO: Record<AiPurpose, { label: string; description: string }> = {
  assistant: { label: 'Assistant', description: 'The AI assistant in the Studio (chat)' },
  translation: { label: 'Translation', description: 'Translation jobs that use the AI provider' },
  // TES-457: speech to text (/audio/transcriptions). Without a chain of its own, OpenAI and OpenRouter connections use whisper-1.
  transcription: { label: 'Transcription', description: 'Transcripts of audio and video, and speaking to the assistant (OpenAI, OpenRouter or OpenAI-compatible /audio/transcriptions, e.g. whisper-1)' },
}
const isPurpose = (v: string): v is AiPurpose => (AI_PURPOSES as readonly string[]).includes(v)

interface ProviderInfo {
  label: string
  needsKey: boolean
  needsBaseUrl: boolean
  needsModel: boolean
  defaultModel: string | null
  defaultBaseUrl: string | null
  description: string
  /** How "accepts images" is known: all (every model), listed (the model list says), manual (a switch), null (none). */
  vision: 'all' | 'listed' | 'manual' | null
  /** Does the provider report the cost of each call? */
  reportsCost: boolean
  /** Which optional fields the form shows. */
  fields: string[]
}

export const PROVIDER_INFO: Record<LlmKind, ProviderInfo> = {
  anthropic: { label: 'Anthropic (Claude)', needsKey: true, needsBaseUrl: false, needsModel: false, defaultModel: DEFAULT_ANTHROPIC_MODEL, defaultBaseUrl: 'https://api.anthropic.com', description: 'Claude through the Messages API, with structured outputs. Every Claude model accepts images', vision: 'all', reportsCost: false, fields: ['apiKey', 'baseUrl', 'effort'] },
  openai: { label: 'OpenAI', needsKey: true, needsBaseUrl: false, needsModel: true, defaultModel: null, defaultBaseUrl: 'https://api.openai.com/v1', description: 'GPT models through the Chat Completions API, with JSON schema output', vision: 'manual', reportsCost: false, fields: ['apiKey', 'baseUrl'] },
  openrouter: { label: 'OpenRouter', needsKey: true, needsBaseUrl: false, needsModel: true, defaultModel: null, defaultBaseUrl: 'https://openrouter.ai/api/v1', description: 'Hundreds of models (Claude, GPT, Gemini, Llama…) with one key. Image input and prices come from the model list; every answer reports its cost', vision: 'listed', reportsCost: true, fields: ['apiKey', 'baseUrl'] },
  // TES-943: the OpenAI-compatible adapter with the address filled in; src/ai/ollama.ts knows the rest.
  ollama: { label: 'Ollama', needsKey: false, needsBaseUrl: false, needsModel: true, defaultModel: null, defaultBaseUrl: 'http://localhost:11434/v1', description: 'Models on your own computer or server. No key and no cost per call', vision: 'listed', reportsCost: false, fields: ['apiKey', 'baseUrl'] },
  'ollama-cloud': { label: 'Ollama Cloud', needsKey: true, needsBaseUrl: false, needsModel: true, defaultModel: null, defaultBaseUrl: 'https://ollama.com/v1', description: 'Large open models that run at Ollama, with one key from ollama.com', vision: 'listed', reportsCost: false, fields: ['apiKey'] },
  'openai-compatible': { label: 'Custom (OpenAI-compatible)', needsKey: false, needsBaseUrl: true, needsModel: true, defaultModel: null, defaultBaseUrl: null, description: 'Any /chat/completions endpoint with JSON schema output: LM Studio, vLLM, a gateway. The key is optional; extra headers are sealed like keys', vision: 'manual', reportsCost: false, fields: ['apiKey', 'baseUrl', 'headers'] },
}

/** A provider connection: where to send requests and how to authenticate. */
export interface LlmConnection {
  /** Stable id ([a-z][a-z0-9-]*), referenced by models. */
  id: string
  kind: LlmKind
  label: string | null
  /** Empty: the kind's default (Anthropic, OpenAI, OpenRouter); required for custom endpoints. */
  baseUrl: string | null
  /** Anthropic only: low | medium | high | xhigh | max (default medium). */
  effort: string | null
  /** Custom endpoints: names of extra headers; the values are sealed secrets. */
  headers: string[]
}
/** One entry of the model list: the first is the main model, the rest are fallbacks in order. */
export interface LlmModelEntry {
  provider: string
  /** Empty: the provider's default (Anthropic: claude-sonnet-5-5). */
  model: string | null
  /** Accepts images: true / false set by hand, null = as the provider says (Anthropic: yes; OpenRouter: the model list). */
  vision: boolean | null
  /** What the provider's model list said (OpenRouter, Ollama) when this was saved (null: not known). */
  visionDetected: boolean | null
  /** USD per million tokens, for cost reporting (null: the provider's own report, or unknown). */
  priceInput: number | null
  priceOutput: number | null
}
export interface InstanceLlmSettings {
  providers: LlmConnection[]
  models: LlmModelEntry[]
  /** TES-520: a chain per purpose (same entries as `models`); a purpose left out uses `models`. */
  purposes: LlmPurposes
  /** TES-864: an organization's spending cap on its own connection (null: none; the server's settings have none). Enforced in src/ai/budget.ts. */
  budget: AiBudget | null
}
export type LlmPurposes = Partial<Record<AiPurpose, LlmModelEntry[]>>
export interface StoredInstanceLlm { settings: InstanceLlmSettings; secrets: StoredSecrets; updatedAt: string; updatedBy: string | null }
/** Secrets in clear, per connection (only in memory). */
type PlainSecrets = Record<string, { apiKey?: string; headers: Record<string, string> }>

const defaultLlmSettings = (): InstanceLlmSettings => ({ providers: [], models: [], purposes: {}, budget: null })

const secretKey = (conn: string, what: 'apiKey' | `header.${string}`) => `${conn}.${what}`

/** Every model entry of the settings: the default chain and the purpose chains. */
const allModels = (s: Pick<InstanceLlmSettings, 'models' | 'purposes'>): LlmModelEntry[] => [...s.models, ...AI_PURPOSES.flatMap((p) => s.purposes[p] ?? [])]
/** The purposes with only the entries whose connection exists (a purpose left without entries is dropped). */
function connectedPurposes(purposes: LlmPurposes, providers: LlmConnection[]): LlmPurposes {
  const out: LlmPurposes = {}
  for (const p of AI_PURPOSES) {
    const kept = (purposes[p] ?? []).filter((m) => providers.some((c) => c.id === m.provider)).map((m) => ({ ...m }))
    if (kept.length) out[p] = kept
  }
  return out
}

const emptyConnection = (id: string, kind: LlmKind): LlmConnection => ({ id, kind, label: null, baseUrl: null, effort: null, headers: [] })
const emptyModel = (provider: string, model: string | null = null): LlmModelEntry => ({ provider, model, vision: null, visionDetected: null, priceInput: null, priceOutput: null })

/** A stored row as settings (a row without the lists reads as no LLM). */
function normalizeStored(v: unknown): { settings: InstanceLlmSettings; secrets: StoredSecrets } {
  const raw = isObj(v) && isObj(v.settings) ? v.settings : {}
  if (!Array.isArray(raw.providers) || !Array.isArray(raw.models)) return { settings: defaultLlmSettings(), secrets: {} }
  const secrets: StoredSecrets = isObj(v) && isObj(v.secrets) ? { ...(v.secrets as StoredSecrets) } : {}
  // TES-967: a connection stored with OpenRouter's site URL and app name reads without them.
  const providers = (raw.providers as unknown[]).filter(isObj).map(({ referer: _r, title: _t, ...c }) => ({ ...emptyConnection(String(c.id), c.kind as LlmKind), ...c, headers: Array.isArray(c.headers) ? c.headers.map(String) : [] }) as LlmConnection)
  const models = (raw.models as unknown[]).filter(isObj).map((m) => ({ ...emptyModel(String(m.provider)), ...m }) as LlmModelEntry)
  const purposes: LlmPurposes = {}
  if (isObj(raw.purposes)) for (const p of AI_PURPOSES) {
    const list = raw.purposes[p]
    if (Array.isArray(list) && list.length) purposes[p] = (list as unknown[]).filter(isObj).map((m) => ({ ...emptyModel(String(m.provider)), ...m }) as LlmModelEntry)
  }
  return { settings: { providers, models, purposes: connectedPurposes(purposes, providers), budget: storedBudget(raw) }, secrets }
}

// ------------------------------------------------------------------------------------------------ storage
export function readStoredLlm(app: App, org: LlmOwner = null): StoredInstanceLlm | null {
  return storedLlmFrom(app.admin.settings.get(keyOf(org)))
}
/** The stored value as settings (the doctor reads it without an App: settingFromRows). */
export function storedLlmFrom(value: unknown): StoredInstanceLlm | null {
  if (!isObj(value)) return null
  try {
    const v = value as Partial<StoredInstanceLlm>
    const { settings, secrets } = normalizeStored(v)
    return { settings, secrets, updatedAt: String(v.updatedAt ?? ''), updatedBy: v.updatedBy ?? null }
  } catch { return null }
}
function writeStoredLlm(app: App, v: StoredInstanceLlm | null, org: LlmOwner) {
  const s = v?.settings
  app.admin.settings.set(keyOf(org), v && s ? { version: 2, settings: { providers: s.providers, models: s.models, purposes: s.purposes, ...(s.budget ? { budget: s.budget } : {}) }, secrets: v.secrets, updatedAt: v.updatedAt, updatedBy: v.updatedBy } : null)
}

interface Runtime {
  applied: string | null | undefined; provider: LlmProvider | null; problem: { code: string; message: string; hint: string } | null
  /** 0.37 (TES-372): the stored settings the provider was built from, and the project chains built from them (by model keys). */
  stored?: StoredInstanceLlm | null
  subsets?: Map<string, ChainProvider | null>
}
/** One per owner: the server (null) and each organization that was asked for. */
const runtimes = new WeakMap<App, Map<LlmOwner, Runtime>>()
function runtimeOf(app: App, org: LlmOwner): Runtime {
  let all = runtimes.get(app)
  if (!all) runtimes.set(app, (all = new Map()))
  let rt = all.get(org)
  if (!rt) all.set(org, (rt = { applied: undefined, provider: null, problem: null }))
  return rt
}

/** Private and loopback addresses are fine for a model server; link-local ones (cloud metadata) never are. */
const LLM_NETWORK = { allowPrivate: true, denyLinkLocal: true }
const LLM_REDIRECTS = 3
const PUBLIC_ONLY = 'An organization\'s connection reaches public addresses only. An instance admin can add a model server on the private network in Server admin › AI, or allow private addresses with SEPARE_ALLOW_PRIVATE_NETWORK=1'

/**
 * Fetch for admin-typed endpoints (TES-668): private addresses are fine (Ollama on localhost, a gateway on the private
 * network), link-local ones (cloud metadata) are refused in every form (IPv4-mapped, NAT64, 6to4), also when a host
 * name resolves to one. The check runs at connect time (guardedFetch), so the address that was checked is the address
 * the socket connects to. A redirect is followed only within the same origin, and every hop is checked the same way;
 * a redirect elsewhere is returned as the response it is, so the key never travels to another host.
 */
export const llmFetch = (input: string | URL, init: RequestInit = {}): Promise<Response> => fetchWithin(LLM_NETWORK, input, init)
/** The fetch of an owner's endpoints: llmFetch for the server's; an organization's only reach public addresses, unless the server allows its private network. */
const fetchOf = (app: App, org: LlmOwner): typeof llmFetch => (org ? (input, init = {}) => fetchWithin(allowPrivateNetwork(app.config.publicUrl) ? LLM_NETWORK : {}, input, init) : llmFetch)

async function fetchWithin(network: OutboundPolicy, input: string | URL, init: RequestInit): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase()
  const replayable = init.body === undefined || init.body === null || typeof init.body === 'string' || init.body instanceof Uint8Array
  let url = String(input)
  for (let hop = 0; ; hop++) {
    let res: Response
    try { res = await guardedFetch(url, init, network) } catch (e) {
      if (e instanceof SepareError && e.code === 'private_address') throw new SepareError(422, 'invalid_llm_settings', e.message, { details: { field: 'baseUrl' }, hint: network.allowPrivate ? 'Use the address of the model server' : PUBLIC_ONLY })
      throw e
    }
    const location = res.headers.get('location')
    const follows = method === 'GET' || method === 'HEAD' ? res.status >= 300 && res.status < 400 : (res.status === 307 || res.status === 308) && replayable
    if (!location || !follows || hop >= LLM_REDIRECTS) return res
    let next: URL
    try { next = new URL(location, url) } catch { return res }
    if (next.origin !== new URL(url).origin) return res
    await res.body?.cancel()
    url = next.toString()
  }
}

async function assertAllowedHost(app: App, org: LlmOwner, url: string, field: string) {
  if (org && !allowPrivateNetwork(app.config.publicUrl)) {
    try { await assertPublicUrl(url) } catch (e) { throw invalid(field, (e as Error).message, PUBLIC_ONLY) }
  }
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '')
  if (isIP(host)) return // literal addresses are checked when validating
  let addresses: string[] = []
  try { addresses = (await lookup(host, { all: true })).map((a) => a.address) } catch { return } // unresolvable: the test call says so
  const bad = addresses.find((a) => isLinkLocalAddress(a))
  if (bad) throw invalid(field, `${host} resolves to ${bad}, a link-local address (cloud metadata)`, 'Use the address of the model server')
}

// ------------------------------------------------------------------------------------------------ building providers
const baseUrlOf = (c: LlmConnection) => (c.baseUrl ?? PROVIDER_INFO[c.kind].defaultBaseUrl ?? '').replace(/\/$/, '')

/** Request headers of a connection besides the key (a custom endpoint's extra headers). */
function connectionHeaders(c: LlmConnection, plain: PlainSecrets[string] | undefined): Record<string, string> {
  const h: Record<string, string> = {}
  if (c.kind === 'openai-compatible') for (const name of c.headers) { const v = plain?.headers[name]; if (v !== undefined) h[name] = v }
  return h
}

/** Where a model list or a check goes for this connection. */
export const listTarget = (c: LlmConnection, plain: PlainSecrets[string] | undefined): ListTarget => ({ kind: c.kind, baseUrl: baseUrlOf(c), apiKey: plain?.apiKey, headers: connectionHeaders(c, plain) })

/** Options of the providers a chain is built from. `transcription`: the chain of Use for › Transcription (TES-457). */
interface BuildOptions { timeoutMs?: number; maxRetries?: number; transcription?: boolean; /** TES-864: whose chain it is, with the fetch of its endpoints. */ org?: LlmOwner; fetch?: typeof llmFetch }

/**
 * TES-457: the model a connection transcribes with. A Transcription chain's entry: its model as set. Any other chain:
 * OpenAI (and OpenAI itself behind the custom kind) uses whisper-1 and OpenRouter the same model under its name there, a
 * custom endpoint only a model whose name says it transcribes; Anthropic cannot.
 */
export function transcriptionModelOf(c: LlmConnection, model: string | null, forTranscription: boolean): string | null {
  if (c.kind === 'anthropic') return null
  if (forTranscription) return model
  if (model && /whisper|transcri/i.test(model)) return model
  if (c.kind === 'openrouter') return 'openai/whisper-1'
  return c.kind === 'openai' || isOpenAiHost(baseUrlOf(c)) ? 'whisper-1' : null
}

function buildOne(c: LlmConnection, model: string | null, plain: PlainSecrets[string] | undefined, b: BuildOptions): LlmProvider {
  const { transcription, org: _org, fetch = llmFetch, ...o } = b
  if (c.kind === 'anthropic') return new AnthropicProvider({ apiKey: plain?.apiKey ?? '', model: model ?? undefined, baseUrl: c.baseUrl ?? undefined, effort: c.effort ?? undefined, fetch, ...o })
  const ollama = isOllamaKind(c.kind)
  // TES-943: the first call to a local Ollama loads the model, which can take longer than another provider's answer.
  if (c.kind === 'ollama' && !runsInCloud(c.kind, model)) o.timeoutMs = Math.max(o.timeoutMs ?? 0, 120_000)
  const p = new OpenAiCompatibleProvider({
    ...(ollama ? { schema: runsInCloud(c.kind, model) ? 'prompt_only' as const : 'prompt' as const } : {}),
    name: c.kind, baseUrl: baseUrlOf(c), apiKey: plain?.apiKey, model: model!, headers: connectionHeaders(c, plain),
    maxTokensParam: c.kind === 'openai' || isOpenAiHost(baseUrlOf(c)) ? 'max_completion_tokens' : 'max_tokens', fetch,
    transcriptionModel: transcriptionModelOf(c, model, !!transcription), ...o,
    ...(c.kind === 'openrouter' && model ? { efforts: () => openRouterEfforts(baseUrlOf(c), model, fetch) } : {}),
  })
  if (ollama) OLLAMA.set(p, { target: listTarget(c, plain), fetch })
  return p
}
/** TES-943: where a provider built for Ollama lives, for what Test connection asks besides the OpenAI-compatible API. */
const OLLAMA = new WeakMap<LlmProvider, { target: ListTarget; fetch: typeof llmFetch }>()

/** OpenAI itself behind the custom kind: its current models refuse max_tokens. */
const isOpenAiHost = (u: string) => { try { return new URL(u).hostname === 'api.openai.com' } catch { return false } }

/** Accepts images: as set by hand, else as the provider says, else unknown. */
function visionOf(c: LlmConnection | undefined, m: LlmModelEntry): { vision: boolean | null; source: 'manual' | 'provider' | 'unknown' } {
  if (m.vision !== null && m.vision !== undefined) return { vision: m.vision, source: 'manual' }
  if (c?.kind === 'anthropic') return { vision: true, source: 'provider' }
  if (c && PROVIDER_INFO[c.kind].vision === 'listed' && m.visionDetected !== null && m.visionDetected !== undefined) return { vision: m.visionDetected, source: 'provider' }
  return { vision: null, source: 'unknown' }
}
const hasPrice = (m: LlmModelEntry) => m.priceInput !== null || m.priceOutput !== null
/** TES-943: a model on the own Ollama server costs nothing per call, unless somebody gave it a price. */
const isFree = (c: LlmConnection | undefined, m: LlmModelEntry) => c?.kind === 'ollama' && !runsInCloud(c.kind, m.model) && !hasPrice(m)
const priceOf = (c: LlmConnection, m: LlmModelEntry) => hasPrice(m) || isFree(c, m) ? { input: m.priceInput ?? 0, output: m.priceOutput ?? 0 } : null

/** What is missing for the settings to work (field paths; empty = complete). */
export function missingFor(s: InstanceLlmSettings, plain: PlainSecrets): string[] {
  const out: string[] = []
  if (s.providers.length && !s.models.length) out.push('models')
  s.providers.forEach((c, i) => {
    const info = PROVIDER_INFO[c.kind]
    if (info.needsKey && !plain[c.id]?.apiKey) out.push(`providers[${i}].apiKey`)
    if (info.needsBaseUrl && !c.baseUrl) out.push(`providers[${i}].baseUrl`)
    for (const name of c.headers) if (plain[c.id]?.headers[name] === undefined) out.push(`providers[${i}].headers.${name}`)
  })
  s.models.forEach((m, i) => {
    const c = s.providers.find((x) => x.id === m.provider)
    if (c && PROVIDER_INFO[c.kind].needsModel && !m.model) out.push(`models[${i}].model`)
  })
  for (const p of AI_PURPOSES) (s.purposes[p] ?? []).forEach((m, i) => {
    const c = s.providers.find((x) => x.id === m.provider)
    if (c && PROVIDER_INFO[c.kind].needsModel && !m.model) out.push(`purposes.${p}[${i}].model`)
  })
  return out
}

/** The providers' labels for a field path, for messages ("OpenRouter API key"). */
function describeMissing(s: InstanceLlmSettings, path: string): string {
  const m = /^providers\[(\d+)\]\.(\w+)(?:\.(.+))?$/.exec(path)
  if (m) { const c = s.providers[Number(m[1])]; const what = m[2] === 'apiKey' ? 'API key' : m[2] === 'baseUrl' ? 'base URL' : `value of header ${m[3]}`; return `${c.label ?? PROVIDER_INFO[c.kind].label} ${what}` }
  const n = /^models\[(\d+)\]\.model$/.exec(path)
  if (n) return Number(n[1]) === 0 ? 'the main model' : `the model of fallback ${n[1]}`
  const u = /^purposes\.(\w+)\[(\d+)\]\.model$/.exec(path)
  if (u) return `the model of ${isPurpose(u[1]) ? PURPOSE_INFO[u[1]].label.toLowerCase() : u[1]} entry ${Number(u[2]) + 1}`
  return path === 'models' ? 'a model' : path
}

/** The provider (a fallback chain) the settings describe, null for none. Throws `422 invalid_llm_settings` when incomplete. */
function buildProvider(s: InstanceLlmSettings, plain: PlainSecrets, o: BuildOptions = {}): ChainProvider | null {
  const missing = missingFor(s, plain)
  if (missing.length) {
    throw new SepareError(422, 'invalid_llm_settings', `The AI settings are incomplete: ${missing.map((p) => describeMissing(s, p)).join(', ')}`, { details: { field: missing[0], missing }, hint: `Set ${missing.map((p) => describeMissing(s, p)).join(', ')} in ${placeOf(o.org ?? null)}` })
  }
  if (!s.models.length) return null
  const entries: ChainEntry[] = s.models.map((m) => {
    const c = s.providers.find((x) => x.id === m.provider)!
    return { provider: buildOne(c, m.model, plain[c.id], o), vision: visionOf(c, m).vision, price: priceOf(c, m) }
  })
  const chain = new ChainProvider(entries, o.org ?? null)
  CHAIN_KEYS.set(chain, s.models.map((m) => modelKeyOf(s, m)))
  return chain
}

/** 0.37 (TES-372): the model key ("<connection id>/<model>") of each entry of a chain built from Server admin › AI (the AI log names the connection that answered). */
const CHAIN_KEYS = new WeakMap<LlmProvider, string[]>()
export const chainModelKeys = (p: LlmProvider): string[] | null => CHAIN_KEYS.get(p) ?? null

/** Stored secrets in clear, per connection. */
export function plainSecrets(s: InstanceLlmSettings, stored: StoredSecrets, org: LlmOwner = null): PlainSecrets {
  const out: PlainSecrets = {}
  for (const c of s.providers) {
    const one = { headers: {} as Record<string, string> } as PlainSecrets[string]
    const k = reveal(stored[secretKey(c.id, 'apiKey')]?.value, `${c.id}.apiKey`, org)
    if (k !== undefined) one.apiKey = k
    for (const name of c.headers) { const v = reveal(stored[secretKey(c.id, `header.${name}`)]?.value, `${c.id}.header.${name}`, org); if (v !== undefined) one.headers[name] = v }
    out[c.id] = one
  }
  return out
}
function reveal(v: string | undefined, field: string, org: LlmOwner): string | undefined {
  if (!v) return undefined
  if (!isEncrypted(v)) return v
  try { return decryptSecret(v) } catch {
    throw new SepareError(422, 'invalid_llm_settings', `The stored secret ${field} cannot be decrypted (was SEPARE_SECRET_KEY changed or removed?)`, { details: { field }, hint: `Enter the key again in ${placeOf(org)}` })
  }
}

/**
 * The server's (or an organization's) LLM right now: the stored setting (rebuilt when it changes), else null. Cheap: the stored row comes from the settings store's cache, which sees a change by any process.
 */
export function currentProvider(app: App, org: LlmOwner = null): LlmProvider | null {
  const rt = runtimeOf(app, org)
  const raw = app.admin.settings.get<{ updatedAt?: string }>(keyOf(org))
  const version = raw ? String(raw.updatedAt ?? '') : null
  if (version !== rt.applied) {
    const stored = storedLlmFrom(raw)
    rt.applied = version
    rt.problem = null
    rt.stored = stored
    rt.subsets = new Map()
    try { rt.provider = stored ? buildProvider(stored.settings, plainSecrets(stored.settings, stored.secrets, org), { org, fetch: fetchOf(app, org) }) : null } catch (e) {
      const err = e as SepareError
      rt.provider = null
      rt.problem = { code: err.code ?? 'invalid_llm_settings', message: err.message, hint: err.hint ?? `Check ${placeOf(org)}` }
    }
  }
  return rt.provider
}
/** TES-864: does the organization have a connection of its own (models set up, working or not)? */
export const organizationHasLlm = (app: App, organizationId: string): boolean => !!readStoredLlm(app, organizationId)?.settings.models.length

// ------------------------------------------------------------------------------------------------ project chains (0.37)
/** 0.37 (TES-372): the key a project uses to pick a model of Server admin › AI: "<connection id>/<model>". */
export function modelKeyOf(s: Pick<InstanceLlmSettings, 'providers'>, m: LlmModelEntry): string {
  const c = s.providers.find((x) => x.id === m.provider)
  return `${m.provider}/${m.model ?? (c ? PROVIDER_INFO[c.kind].defaultModel : null) ?? ''}`
}

/** The models of Server admin › AI a project may pick. */
export function instanceModelKeys(app: App, org: LlmOwner = null): { key: string; providerId: string; provider: LlmKind | null; model: string | null; vision: boolean | null; role: 'main' | 'fallback' }[] {
  const stored = readStoredLlm(app, org)
  if (!stored) return []
  const s = stored.settings
  return s.models.map((m, i) => {
    const c = s.providers.find((x) => x.id === m.provider)
    return { key: modelKeyOf(s, m), providerId: m.provider, provider: c?.kind ?? null, model: m.model ?? (c ? PROVIDER_INFO[c.kind].defaultModel : null), vision: visionOf(c, m).vision, role: i === 0 ? 'main' as const : 'fallback' as const }
  })
}

/** 0.38 (TES-383): the connections of Server admin › AI a project's models may name. */
export function instanceConnections(app: App): { id: string; kind: LlmKind; label: string; reportsCost: boolean; vision: ProviderInfo['vision'] }[] {
  return (readStoredLlm(app)?.settings.providers ?? []).map((c) => ({ id: c.id, kind: c.kind, label: c.label ?? PROVIDER_INFO[c.kind].label, reportsCost: PROVIDER_INFO[c.kind].reportsCost, vision: PROVIDER_INFO[c.kind].vision }))
}

/** A project's model entry (src/ai/settings.ts ProjectAiModel): a connection id and any model it serves. */
export type ProjectModelEntry = Omit<LlmModelEntry, 'model'> & { model: string }

/** Build a chain from project entries with the stored connections and their secrets; entries whose connection is gone are skipped. */
function buildProjectChain(stored: StoredInstanceLlm, entries: LlmModelEntry[], o: BuildOptions = {}): ChainProvider | null {
  const s = stored.settings
  const models = entries.filter((m) => s.providers.some((c) => c.id === m.provider)).map((m) => ({ ...emptyModel(m.provider, m.model), vision: m.vision ?? null, visionDetected: m.visionDetected ?? null, priceInput: m.priceInput ?? null, priceOutput: m.priceOutput ?? null }))
  if (!models.length) return null
  const providers = s.providers.filter((c) => models.some((m) => m.provider === c.id))
  return buildProvider({ ...s, providers, models, purposes: {} }, plainSecrets(s, stored.secrets, o.org ?? null), o)
}

/** A chain of entries over the stored connections, cached per entry set and rebuilt when Server admin › AI changes. Call currentProvider first. */
function cachedChain(app: App, entries: LlmModelEntry[], transcription: boolean, org: LlmOwner): ChainProvider | null {
  const rt = runtimeOf(app, org)
  const stored = rt.stored
  if (!stored) return null
  rt.subsets ??= new Map()
  const cacheKey = JSON.stringify([transcription, ...entries.map((m) => [m.provider, m.model, m.vision, m.visionDetected, m.priceInput, m.priceOutput])])
  if (rt.subsets.has(cacheKey)) return rt.subsets.get(cacheKey)!
  let chain: ChainProvider | null = null
  try { chain = buildProjectChain(stored, entries, { transcription, org, fetch: fetchOf(app, org) }) } catch { chain = null }
  rt.subsets.set(cacheKey, chain)
  return chain
}

/**
 * TES-520: the instance's chain for a purpose: the purpose's own chain when Server admin › AI › Use for sets one, else the
 * default chain (also for no purpose, and when none of the purpose's connections is left). Null without an LLM.
 */
export function providerForPurpose(app: App, purpose?: AiPurpose | null, org: LlmOwner = null): LlmProvider | null {
  const main = currentProvider(app, org)
  const entries = purpose ? runtimeOf(app, org).stored?.settings.purposes[purpose] : undefined
  if (!main || !entries?.length) return main
  return cachedChain(app, entries, purpose === 'transcription', org) ?? main
}

/**
 * 0.37 (TES-372) / 0.38 (TES-383): a project's chain: its own model entries (any model of a connection of Server admin › AI,
 * in its order), or the instance chain for null. Cached per model set like currentProvider and rebuilt when Server admin › AI
 * changes. Entries whose connection is gone are skipped; null when none is left (or no LLM is configured).
 */
export function providerForProjectModels(app: App, entries: ProjectModelEntry[] | null, org: LlmOwner = null): LlmProvider | null {
  const main = currentProvider(app, org)
  if (!entries) return main
  return cachedChain(app, entries, false, org)
}

/** Each entry of a project's set as the views show it: the connection's kind, whether it accepts images, a missing connection. */
export function describeProjectModels(app: App, entries: ProjectModelEntry[]) {
  const s = readStoredLlm(app)?.settings
  return entries.map((m, i) => {
    const c = s?.providers.find((x) => x.id === m.provider)
    const v = visionOf(c, { ...emptyModel(m.provider, m.model), vision: m.vision ?? null, visionDetected: m.visionDetected ?? null, priceInput: m.priceInput ?? null, priceOutput: m.priceOutput ?? null })
    return { key: `${m.provider}/${m.model}`, providerId: m.provider, provider: c?.kind ?? null, model: m.model, vision: v.vision, visionSource: v.source, role: i === 0 ? 'main' as const : 'fallback' as const, missing: !c }
  })
}

/** Entries of a provider whose list says so (OpenRouter, Ollama): whether each model accepts images, from the catalog (best effort; failures leave it unknown). */
export async function detectProjectVision(app: App, entries: ProjectModelEntry[]): Promise<void> {
  const stored = readStoredLlm(app)
  if (!stored || !entries.some((m) => { const c = stored.settings.providers.find((x) => x.id === m.provider); return c && PROVIDER_INFO[c.kind].vision === 'listed' })) return
  let plain: PlainSecrets
  try { plain = plainSecrets(stored.settings, stored.secrets) } catch { return }
  const models = entries.map((m) => ({ ...emptyModel(m.provider, m.model), visionDetected: m.visionDetected ?? null }))
  await detectVision({ ...stored.settings, models, purposes: {} }, plain, llmFetch)
  models.forEach((m, i) => { entries[i].visionDetected = m.visionDetected })
}

/**
 * 0.38 (TES-383): POST /v1/projects/:pid/ai/test: one tiny call per model of a project's set (saved or a draft), or of the
 * instance chain for null. Like the instance test: the main model failing is `422 llm_test_failed`; failing fallbacks
 * are reported in the results.
 */
export async function testProjectModels(app: App, entries: ProjectModelEntry[] | null): Promise<LlmTestResult> {
  if (!entries) return testCurrentLlm(app)
  const stored = readStoredLlm(app)
  const kept = entries.filter((m) => stored?.settings.providers.some((c) => c.id === m.provider))
  if (!stored || !kept.length) {
    throw new SepareError(409, 'llm_not_configured', 'None of the project\'s models has a connection in Server admin › AI', { details: { models: entries.map((m) => `${m.provider}/${m.model}`) },
      hint: `Name a connection of Server admin › AI (${instanceConnections(app).map((c) => c.id).join(', ') || 'none yet: add a provider first'}) in each model, or use the instance default (models: null)` })
  }
  const chain = buildProjectChain(stored, kept, { timeoutMs: 30_000, maxRetries: 0 })!
  return assertTestPassed(await testChain(chain, kept.map((m) => m.provider)), { mainOnly: true })
}

/** Short status for plugin pages and the AI page: is there an LLM, which, and where it comes from. */
export function llmStatus(app: App, org: LlmOwner = null) {
  const p = currentProvider(app, org)
  return {
    available: !!p, provider: p?.name ?? null, model: p?.model ?? null,
    source: (readStoredLlm(app, org) ? 'stored' : 'default') as 'stored' | 'default',
    fallbacks: p instanceof ChainProvider ? p.entries.length - 1 : 0,
    canSeeImages: p ? p.canSeeImages ?? null : null,
    problem: runtimeOf(app, org).problem,
    configurePath: org ? `/organizations/${org}/settings/ai` : '/instance/ai',
  }
}

// ------------------------------------------------------------------------------------------------ validation
const invalid = (field: string, message: string, hint?: string) =>
  new SepareError(422, 'invalid_llm_settings', `${field}: ${message}`, { details: { field }, hint: hint ?? 'GET /v1/instance/ai shows the current settings; docs/guides/ai.md explains each field' })
/** A literal link-local address in any form (src/lib/outbound.ts), or the well-known name of a metadata service. */
const isMetadataHost = (h: string) => h === 'metadata.google.internal' || (isIP(h) !== 0 && isLinkLocalAddress(h))

const ID_RE = /^[a-z][a-z0-9-]{0,39}$/
const HEADER_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/
/** Headers the server sets itself, or that would break the request. */
const RESERVED_HEADERS = new Set(['host', 'content-length', 'content-type', 'connection', 'transfer-encoding', 'te', 'upgrade', 'keep-alive', 'proxy-authorization', 'expect'])

function str(field: string, v: unknown, max: number): string | null {
  if (v === null || v === undefined || v === '') return null
  if (typeof v !== 'string') throw invalid(field, 'must be a string')
  if (/[\r\n]/.test(v) || v.length > max) throw invalid(field, `must be one line of at most ${max} characters`)
  return v.trim() || null
}
function url(field: string, v: unknown, example: string): string | null {
  const u = str(field, v, 500)
  if (!u) return null
  let parsed: URL
  try { parsed = new URL(u) } catch { throw invalid(field, 'must be a URL', example) }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw invalid(field, 'must be http(s)')
  if (parsed.username || parsed.password) throw invalid(field, 'must not contain credentials', 'Put the key in secrets: { "<provider id>": { "apiKey": "<key>" } }')
  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  if (isMetadataHost(host)) throw invalid(field, 'is a link-local address (cloud metadata)')
  return u.replace(/\/$/, '')
}
function modelId(field: string, v: unknown): string | null {
  const m = str(field, v, 200)
  if (m && !/^[\w.:/@+-]+$/.test(m)) throw invalid(field, 'must be a model id', 'e.g. claude-sonnet-5-5, gpt-5.5, anthropic/claude-sonnet-5-5 (OpenRouter) or llama3.3:70b')
  return m
}
function effortOf(field: string, v: unknown): string | null {
  const e = str(field, v, 10)
  if (e && !(LLM_EFFORTS as readonly string[]).includes(e)) throw invalid(field, `must be one of ${LLM_EFFORTS.join(', ')}`)
  return e
}
function price(field: string, v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'string' ? Number(v) : v
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100_000) throw invalid(field, 'must be a price in USD per million tokens (0 to 100000)', 'e.g. 3 for $3 per million input tokens')
  return Math.round(n * 1e6) / 1e6
}
function keyValue(field: string, v: unknown): string | null {
  if (v === null || v === '') return null
  if (typeof v !== 'string' || /[\r\n\0]/.test(v) || v.length > 8192) throw invalid(field, 'must be one line of at most 8192 characters')
  // As for email credentials (src/email/provider-settings.ts): an organization's administrators are not the server's
  // operator, and a variable they name would go out as a key to an endpoint of their choice. The server has none either.
  if (/^\s*env:/.test(v)) throw invalid(field, 'environment references (env:NAME) are not accepted for AI keys and header values', 'Paste the value itself: it is stored encrypted with SEPARE_SECRET_KEY and never shown again')
  return v.trim()
}

const BASE_EXAMPLE: Record<LlmKind, string> = {
  anthropic: 'Leave it empty for https://api.anthropic.com, or a gateway in front of the Claude API',
  openai: 'Leave it empty for https://api.openai.com/v1',
  openrouter: 'Leave it empty for https://openrouter.ai/api/v1',
  ollama: 'Leave it empty for http://localhost:11434/v1; from Docker it is http://host.docker.internal:11434/v1',
  'ollama-cloud': 'Leave it empty for https://ollama.com/v1',
  'openai-compatible': 'e.g. http://localhost:1234/v1 (LM Studio), http://localhost:8000/v1 (vLLM) or https://gateway.example.com/v1',
}

/** One connection from a request body (validated; unknown fields refused). */
function validateConnection(raw: unknown, at: string, fallbackId: string): LlmConnection {
  if (!isObj(raw)) throw invalid(at, 'must be an object', 'e.g. { "id": "openrouter", "kind": "openrouter" }')
  const known = ['id', 'kind', 'label', 'baseUrl', 'effort', 'headers']
  // TES-967
  for (const k of ['referer', 'title']) if (k in raw) throw invalid(`${at}.${k}`, 'is not a provider field', `Leave ${k} out: Separe sends OpenRouter no site URL or app name. Provider fields: ${known.join(', ')}`)
  for (const k of Object.keys(raw)) if (!known.includes(k)) throw invalid(`${at}.${k}`, 'is not a provider field', `Provider fields: ${known.join(', ')}. Keys and header values go in secrets`)
  if (!(LLM_KINDS as readonly string[]).includes(raw.kind as string)) throw invalid(`${at}.kind`, `must be one of ${LLM_KINDS.join(', ')}`)
  const kind = raw.kind as LlmKind
  const id = raw.id === undefined || raw.id === null || raw.id === '' ? fallbackId : String(raw.id)
  if (!ID_RE.test(id)) throw invalid(`${at}.id`, 'must be lowercase letters, digits and dashes, starting with a letter (at most 40)', 'e.g. "openrouter" or "local"')
  const c: LlmConnection = { ...emptyConnection(id, kind), label: str(`${at}.label`, raw.label, 80), baseUrl: url(`${at}.baseUrl`, raw.baseUrl, BASE_EXAMPLE[kind]) }
  if (isOllamaKind(kind) && c.baseUrl) c.baseUrl = ollamaBaseUrl(c.baseUrl)
  if (raw.effort !== undefined && raw.effort !== null) {
    if (kind !== 'anthropic') throw invalid(`${at}.effort`, 'is for Anthropic only')
    c.effort = effortOf(`${at}.effort`, raw.effort)
  }
  if (raw.headers !== undefined && raw.headers !== null) {
    if (!Array.isArray(raw.headers)) throw invalid(`${at}.headers`, 'must be a list of header names', 'e.g. ["X-Api-Key"]; the values go in secrets')
    if (raw.headers.length && kind !== 'openai-compatible') throw invalid(`${at}.headers`, 'extra headers are for custom OpenAI-compatible endpoints only')
    if (raw.headers.length > MAX_HEADERS) throw invalid(`${at}.headers`, `at most ${MAX_HEADERS} headers`)
    const seen = new Set<string>()
    for (const [j, h] of raw.headers.entries()) {
      const name = typeof h === 'string' ? h : isObj(h) && typeof h.name === 'string' ? h.name : ''
      if (!HEADER_RE.test(name)) throw invalid(`${at}.headers[${j}]`, 'must be a header name (letters, digits, dashes)', 'e.g. X-Api-Key or cf-aig-authorization')
      if (RESERVED_HEADERS.has(name.toLowerCase())) throw invalid(`${at}.headers[${j}]`, `${name} is set by the server and cannot be changed`)
      if (seen.has(name.toLowerCase())) throw invalid(`${at}.headers[${j}]`, `${name} is listed twice`)
      seen.add(name.toLowerCase())
      c.headers.push(name)
    }
  }
  return c
}

function validateModel(raw: unknown, at: string, providers: LlmConnection[]): LlmModelEntry {
  if (typeof raw === 'string') raw = { model: raw }
  if (!isObj(raw)) throw invalid(at, 'must be an object', 'e.g. { "provider": "openrouter", "model": "anthropic/claude-sonnet-5-5" }')
  const known = ['provider', 'model', 'vision', 'priceInput', 'priceOutput']
  for (const k of Object.keys(raw)) if (!known.includes(k)) throw invalid(`${at}.${k}`, 'is not a model field', `Model fields: ${known.join(', ')}`)
  const provider = raw.provider === undefined || raw.provider === null || raw.provider === '' ? (providers.length === 1 ? providers[0].id : '') : String(raw.provider)
  if (!providers.some((c) => c.id === provider)) throw invalid(`${at}.provider`, provider ? `"${provider}" is not one of the providers (${providers.map((c) => c.id).join(', ') || 'none'})` : 'is required when there is more than one provider', 'Each model names the id of a provider in providers')
  if (raw.vision !== undefined && raw.vision !== null && typeof raw.vision !== 'boolean') throw invalid(`${at}.vision`, 'must be true, false or null (as the provider says)')
  return { ...emptyModel(provider, modelId(`${at}.model`, raw.model)), vision: (raw.vision as boolean | null | undefined) ?? null, priceInput: price(`${at}.priceInput`, raw.priceInput), priceOutput: price(`${at}.priceOutput`, raw.priceOutput) }
}

/** Secrets given in a request: per connection id, a key and header values (null removes, absent keeps). */
export type GivenSecrets = Record<string, { apiKey?: string | null; headers?: Record<string, string | null> }>

/** The shape of a change, for hints. */
const SETTINGS_EXAMPLE = '{ "providers": [{ "id": "anthropic", "kind": "anthropic" }], "models": [{ "provider": "anthropic", "model": "claude-sonnet-5-5" }], "secrets": { "anthropic": { "apiKey": "<key>" } } }'
const SETTINGS_KEYS = ['providers', 'models', 'purposes', 'secrets', 'budget']

/**
 * Apply a PATCH body to the current settings: `providers` and/or `models` replace those lists, `purposes` merges per
 * purpose, `secrets` is `{ <provider id>: { apiKey, headers: { name: value } } }`.
 */
function applyLlmPatch(current: InstanceLlmSettings, body: Record<string, unknown>, org: LlmOwner): { settings: InstanceLlmSettings; given: GivenSecrets; fields: string[] } {
  if ('budget' in body && !org) throw invalid('budget', 'is set per project on the server\'s connection', 'PATCH /v1/projects/<project>/ai { "budget": { "limitUsd": <USD>, "period": "month" } } caps a project; an organization caps its own connection')
  const budget = 'budget' in body ? validateBudget(body.budget, invalid) : current.budget
  for (const k of Object.keys(body)) if (!SETTINGS_KEYS.includes(k)) throw invalid(k, 'is not an AI setting', `Settings: ${SETTINGS_KEYS.join(', ')} (and dryRun, verify). A connection goes in providers, its model in models and its key in secrets, e.g. ${SETTINGS_EXAMPLE}`)
  let providers = current.providers.map((c) => ({ ...c, headers: [...c.headers] }))
  let models = current.models.map((m) => ({ ...m }))
  let purposes = connectedPurposes(current.purposes, providers)
  const given: GivenSecrets = {}

  if (body.providers !== undefined) {
    if (!Array.isArray(body.providers)) throw invalid('providers', 'must be a list', 'e.g. [{ "id": "openrouter", "kind": "openrouter" }]')
    if (body.providers.length > MAX_PROVIDERS) throw invalid('providers', `at most ${MAX_PROVIDERS} providers`)
    const used = new Set<string>()
    providers = body.providers.map((raw, i) => {
      const kind = isObj(raw) ? String(raw.kind ?? '') : ''
      let auto = kind === 'openai-compatible' ? 'custom' : ID_RE.test(kind) ? kind : `provider-${i + 1}`
      for (let n = 2; used.has(auto); n++) auto = `${kind === 'openai-compatible' ? 'custom' : kind}-${n}`
      const c = validateConnection(raw, `providers[${i}]`, auto)
      if (used.has(c.id)) throw invalid(`providers[${i}].id`, `"${c.id}" is used twice`)
      used.add(c.id)
      return c
    })
    if (body.models === undefined) models = models.filter((m) => providers.some((c) => c.id === m.provider))
    purposes = connectedPurposes(purposes, providers) // a purpose keeps the entries whose connection stays
  }
  if (body.models !== undefined) {
    if (!Array.isArray(body.models)) throw invalid('models', 'must be a list: the main model first, then the fallbacks in order')
    if (body.models.length > MAX_MODELS) throw invalid('models', `at most ${MAX_MODELS} models (the main model and ${MAX_MODELS - 1} fallbacks)`)
    const prev = new Map(current.models.map((m) => [`${m.provider}\u0000${m.model}`, m]))
    models = body.models.map((raw, i) => {
      const m = validateModel(raw, `models[${i}]`, providers)
      const before = prev.get(`${m.provider}\u0000${m.model}`)
      if (before && current.providers.find((c) => c.id === m.provider)?.kind === providers.find((c) => c.id === m.provider)?.kind) m.visionDetected = before.visionDetected
      return m
    })
    const pairs = new Set<string>()
    models.forEach((m, i) => {
      const k = `${m.provider}\u0000${m.model ?? ''}`
      if (pairs.has(k)) throw invalid(`models[${i}]`, `${m.provider} ${m.model ?? '(default model)'} is listed twice`)
      pairs.add(k)
    })
  }

  // TES-520: `purposes` merges per purpose: a list replaces that purpose's chain, null clears it (back to the default chain).
  if (body.purposes !== undefined) {
    const hint = `Purposes: ${AI_PURPOSES.join(', ')}. Send { "purposes": { "translation": [{ "provider": "<connection id>", "model": "<model id>" }] } } for a chain of its own, or { "purposes": { "translation": null } } for the default chain`
    if (body.purposes === null) purposes = {}
    else if (!isObj(body.purposes)) throw invalid('purposes', 'must be an object of purpose: model list (or null)', hint)
    else for (const [name, v] of Object.entries(body.purposes)) {
      const at = `purposes.${name}`
      if (!isPurpose(name)) throw invalid(at, `"${name}" is not a purpose`, hint)
      if (v === null) { delete purposes[name]; continue }
      if (!Array.isArray(v) || !v.length) throw invalid(at, 'must be null (the default chain) or a non-empty list: the main model first, then the fallbacks in order', hint)
      if (v.length > MAX_MODELS) throw invalid(at, `at most ${MAX_MODELS} models (the main model and ${MAX_MODELS - 1} fallbacks)`)
      const prev = new Map(allModels(current).map((m) => [`${m.provider}\u0000${m.model}`, m]))
      const pairs = new Set<string>()
      purposes[name] = v.map((raw, i) => {
        const m = validateModel(raw, `${at}[${i}]`, providers)
        const k = `${m.provider}\u0000${m.model ?? ''}`
        if (pairs.has(k)) throw invalid(`${at}[${i}]`, `${m.provider} ${m.model ?? '(default model)'} is listed twice`)
        pairs.add(k)
        const before = prev.get(`${m.provider}\u0000${m.model}`)
        if (before && current.providers.find((c) => c.id === m.provider)?.kind === providers.find((c) => c.id === m.provider)?.kind) m.visionDetected = before.visionDetected
        return m
      })
    }
  }

  // Secrets: `secrets: { <provider id>: { apiKey, headers } }`.
  if (body.secrets !== undefined) {
    if (!isObj(body.secrets)) throw invalid('secrets', 'must be { <provider id>: { apiKey, headers: { <name>: <value> } } }')
    for (const [id, v] of Object.entries(body.secrets)) {
      const c = providers.find((x) => x.id === id)
      if (!c) throw invalid(`secrets.${id}`, `"${id}" is not one of the providers (${providers.map((x) => x.id).join(', ') || 'none'})`, `Secrets are per provider id: { "<provider id>": { "apiKey": "<key>", "headers": { "<name>": "<value>" } } }, e.g. ${SETTINGS_EXAMPLE}`)
      if (!isObj(v)) throw invalid(`secrets.${id}`, 'must be { apiKey, headers }')
      for (const k of Object.keys(v)) if (k !== 'apiKey' && k !== 'headers') throw invalid(`secrets.${id}.${k}`, 'is not a secret', 'Secrets: apiKey, headers')
      const g: GivenSecrets[string] = { ...(given[id] ?? {}) }
      if (v.apiKey !== undefined) g.apiKey = keyValue(`secrets.${id}.apiKey`, v.apiKey)
      if (v.headers !== undefined) {
        if (!isObj(v.headers)) throw invalid(`secrets.${id}.headers`, 'must be { <header name>: <value> }')
        g.headers = {}
        for (const [name, hv] of Object.entries(v.headers)) {
          const listed = c.headers.find((x) => x.toLowerCase() === name.toLowerCase())
          if (!listed) throw invalid(`secrets.${id}.headers.${name}`, `${name} is not one of ${c.label ?? id}'s headers`, 'List the header name in providers[].headers first')
          g.headers[listed] = keyValue(`secrets.${id}.headers.${name}`, hv)
        }
      }
      given[id] = g
    }
  }
  return { settings: { providers, models, purposes, budget }, given, fields: Object.keys(body).filter((k) => k !== 'secrets') }
}

/**
 * The secrets the new settings use: given ones, else the stored ones of the same connection, but only while its kind and
 * base URL stay the same (a key goes only to the endpoint it was saved for). Returns them in clear and the changes to seal.
 */
function resolveSecrets(prev: InstanceLlmSettings | null, stored: StoredSecrets, next: InstanceLlmSettings, given: GivenSecrets): { plain: PlainSecrets; changes: Record<string, string | null> } {
  const prevPlain = prev ? safePlain(prev, stored) : {}
  const plain: PlainSecrets = {}
  const changes: Record<string, string | null> = {}
  for (const c of next.providers) {
    const before = prev?.providers.find((x) => x.id === c.id)
    const same = !!before && before.kind === c.kind && baseUrlOf(before) === baseUrlOf(c)
    const g = given[c.id] ?? {}
    const one: PlainSecrets[string] = { headers: {} }
    if (typeof g.apiKey === 'string') { one.apiKey = g.apiKey; changes[secretKey(c.id, 'apiKey')] = g.apiKey }
    else if (g.apiKey === undefined && same && prevPlain[c.id]?.apiKey !== undefined) one.apiKey = prevPlain[c.id].apiKey
    for (const name of c.headers) {
      const gv = g.headers?.[name]
      if (typeof gv === 'string') { one.headers[name] = gv; changes[secretKey(c.id, `header.${name}`)] = gv }
      else if (gv === undefined && same && prevPlain[c.id]?.headers[name] !== undefined) one.headers[name] = prevPlain[c.id].headers[name]
    }
    plain[c.id] = one
  }
  // Remove every stored secret the new settings no longer use.
  for (const k of Object.keys(stored)) {
    const [id, ...rest] = k.split('.')
    const what = rest.join('.')
    const p = plain[id]
    const keep = !!p && (what === 'apiKey' ? p.apiKey !== undefined : what.startsWith('header.') && p.headers[what.slice(7)] !== undefined)
    if (!keep) changes[k] = null
  }
  return { plain, changes }
}
function safePlain(s: InstanceLlmSettings, stored: StoredSecrets): PlainSecrets {
  try { return plainSecrets(s, stored) } catch { return {} } // undecryptable: as if not set
}

/** OpenRouter and Ollama: whether each model accepts images, from what the provider says (best effort, cached; failures leave it unknown). */
async function detectVision(s: InstanceLlmSettings, plain: PlainSecrets, fetch: typeof llmFetch): Promise<void> {
  const lists = new Map<string, Promise<ModelList | null>>()
  for (const m of allModels(s)) {
    const c = s.providers.find((x) => x.id === m.provider)
    if (!c || PROVIDER_INFO[c.kind].vision !== 'listed' || !m.model) continue
    if (isOllamaKind(c.kind)) { m.visionDetected = (await ollamaVision(fetch, listTarget(c, plain[c.id]), m.model, 5000)) ?? m.visionDetected; continue }
    if (!lists.has(c.id)) lists.set(c.id, listModels(listTarget(c, plain[c.id]), { fetch, timeoutMs: 5000 }).catch(() => null))
    const list = await lists.get(c.id)!
    const found = list?.models.find((x) => x.id === m.model)
    if (found) m.visionDetected = found.vision
  }
}

// ------------------------------------------------------------------------------------------------ test connection
export interface LlmEntryTest {
  index: number
  role: 'main' | 'fallback'
  providerId: string | null
  provider: string
  model: string
  ok: boolean
  ms: number
  /** The model's short answer. */
  answer?: string
  usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number } | null
  /** TES-943: Ollama only: structured output, tools and context in plain words, with the setting to change. */
  checks?: ModelCheck[]
  error?: { code: string; message: string; hint: string | null; response: unknown }
}
/** The test of one chain. */
export interface LlmChainTest {
  ok: boolean
  /** The main model's result. */
  provider: string
  model: string
  ms: number
  usage: { inputTokens?: number; outputTokens?: number; costUsd?: number } | null
  summary: string
  /** 0.22: one entry per model, the main model first. */
  results: LlmEntryTest[]
}
/** The default chain's test, and (TES-520) the test of each purpose that has a chain of its own; `ok` covers all of them. */
export interface LlmTestResult extends LlmChainTest {
  purposes?: Partial<Record<AiPurpose, LlmChainTest>>
}

const TEST_HINTS: Record<string, string> = {
  agent_provider_auth: 'Check the API key (and, for a gateway, that it accepts this key and the extra headers)',
  agent_provider_unreachable: 'Check the base URL and that this server can make outbound HTTPS requests',
  agent_provider_rate_limited: 'The provider is rate limiting; try again in a minute',
  agent_provider_no_credit: 'Add credit or raise the spending limit in the provider\'s console, then test again',
  agent_provider_model_unknown: 'Choose a model of the provider\'s list, and check the base URL (OpenAI-compatible endpoints end in /v1)',
  agent_provider_timeout: 'The provider took too long; test again, or choose a faster model',
  agent_provider_error: 'Check the model id and the base URL (OpenAI-compatible endpoints end in /v1)',
  agent_output_invalid: 'The endpoint answered, but not with JSON: it may not support JSON schema output (response_format)',
}

/** TES-457: one second of 16 kHz mono silence as a WAV file: what the transcription test sends. */
function silentWav(seconds = 1, rate = 16_000): Uint8Array {
  const data = seconds * rate * 2
  const b = Buffer.alloc(44 + data)
  b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
  b.write('data', 36); b.writeUInt32LE(data, 40)
  return new Uint8Array(b)
}

/** A failed test call for the instance admin who asked: the cause, what to check and one line of the provider's answer. */
function testError(e: unknown): { code: string; message: string; hint: string | null; response: unknown } {
  const { errorCode, errorMessage } = callErrorLog(e)
  const err = e as SepareError
  return { code: errorCode, message: errorMessage, hint: TEST_HINTS[errorCode] ?? err.hint ?? null, response: providerFacts(e).answer ?? err.details ?? null }
}

/** testError with the words for Ollama, when that is what failed (TES-943). */
function testErrorOf(p: LlmProvider, e: unknown) {
  const t = OLLAMA.get(p)
  const out = testError(e)
  return { ...out, hint: (t && ollamaHint(t.target.kind, p.model, e)) ?? out.hint }
}

async function testOne(p: LlmProvider, index: number, providerId: string | null, purpose: AiPurpose | null = null): Promise<LlmEntryTest> {
  const started = Date.now()
  const base = { index, role: index === 0 ? 'main' as const : 'fallback' as const, providerId, provider: p.name }
  if (purpose === 'transcription') {
    // TES-457: a model of the Transcription chain is checked with a second of silence (the endpoint answers { text }).
    try {
      if (!p.canTranscribe || !p.transcribe) throw transcriptionUnavailable([{ provider: p.name, model: p.model }])
      const r = await p.transcribe({ bytes: silentWav(), mimeType: 'audio/wav', filename: 'separe-test.wav' })
      return { ...base, provider: r.provider, model: r.model, ok: true, ms: Date.now() - started, answer: r.text ? `Transcribed: ${r.text.slice(0, 160)}` : 'Transcribed (silence)', usage: r.usage ?? null }
    } catch (e) {
      return { ...base, model: p.model, ok: false, ms: Date.now() - started, error: testErrorOf(p, e) }
    }
  }
  const ollama = OLLAMA.get(p)
  const checks = async (structured: ModelCheck) => (ollama ? { checks: [structured, ...await ollamaChecks(p, ollama.fetch, ollama.target)] } : {})
  try {
    const r = await p.complete({
      system: 'You are a connection check. Fill "answer" with a short greeting (at most eight words) that names the model you are.',
      input: 'Hello! Which model are you?',
      // Room for reasoning models, which think before they answer (a cut-off reply still proves the key and the model work).
      jsonSchema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false }, maxTokens: ollama ? 4096 : 1024,
    })
    const out = r.output as { answer?: unknown }
    const shaped = isObj(out) && typeof out.answer === 'string'
    const answer = shaped ? out.answer : JSON.stringify(r.output)
    return { ...base, provider: r.provider ?? p.name, model: r.model ?? p.model, ok: true, ms: Date.now() - started, answer: String(answer).slice(0, 200), usage: r.usage ?? null, ...await checks(shaped
      ? { id: 'structured', status: 'ok', message: 'Returns structured output: AI actions and translation can use it' }
      : { id: 'structured', status: 'warn', message: 'Answers with JSON, but not in the shape Separe asked for: AI actions may fail', fix: 'Choose a newer or larger model' }) }
  } catch (e) {
    const err = e as SepareError
    // The provider accepted the key and the model answered, only past the test's token limit: the connection works.
    if (err.code === 'agent_output_truncated') return { ...base, model: p.model, ok: true, ms: Date.now() - started, answer: 'Answered (the reply was longer than the test allows; a reasoning model thinks first)', usage: null, ...await checks({ id: 'structured', status: 'unknown', message: 'Structured output could not be checked: the model was still thinking when the test ended' }) }
    return { ...base, model: p.model, ok: false, ms: Date.now() - started, error: testErrorOf(p, e) }
  }
}

/** One tiny structured call per model (in parallel). */
async function testChain(p: LlmProvider, ids: (string | null)[] = [], purpose: AiPurpose | null = null): Promise<LlmChainTest> {
  const members = p instanceof ChainProvider ? p.entries.map((e) => e.provider) : [p]
  const results = await Promise.all(members.map((m, i) => testOne(m, i, ids[i] ?? null, purpose)))
  const main = results[0]
  const failed = results.filter((r) => !r.ok)
  const summary = [main.ok ? `${main.model} answered in ${main.ms} ms.` : `${main.model} failed: ${main.error!.message}.`,
    results.length > 1 ? `${results.length - 1 - failed.filter((r) => r.index > 0).length} of ${results.length - 1} fallback${results.length > 2 ? 's' : ''} answered.` : ''].filter(Boolean).join(' ')
  return { ok: !failed.length, provider: main.provider, model: main.model, ms: main.ms, usage: main.usage ?? null, summary, results }
}

/** The default chain's test with the tests of the purpose chains (in parallel) folded in. */
async function withPurposeTests(main: LlmChainTest, chains: Partial<Record<AiPurpose, { provider: LlmProvider; ids: string[] }>>): Promise<LlmTestResult> {
  const names = AI_PURPOSES.filter((p) => chains[p])
  if (!names.length) return main
  const tests = await Promise.all(names.map((p) => testChain(chains[p]!.provider, chains[p]!.ids, p)))
  const purposes: Partial<Record<AiPurpose, LlmChainTest>> = {}
  names.forEach((p, i) => { purposes[p] = tests[i] })
  return { ...main, ok: main.ok && tests.every((t) => t.ok), summary: [main.summary, ...names.map((p, i) => `${PURPOSE_INFO[p].label}: ${tests[i].summary}`)].join(' '), purposes }
}

/** Throws `422 llm_test_failed` (the first failure's answer and hint, every result in details) unless every model answered. */
function assertTestPassed<T extends LlmTestResult>(t: T, o: { mainOnly?: boolean } = {}): T {
  const chains: { purpose: AiPurpose | null; results: LlmEntryTest[] }[] = [{ purpose: null, results: t.results }, ...AI_PURPOSES.filter((p) => t.purposes?.[p]).map((p) => ({ purpose: p, results: t.purposes![p]!.results }))]
  for (const chain of chains) {
    // mainOnly: only a chain's first model failing is an error; failing fallbacks are reported in the results.
    const first = chain.results.find((r) => !r.ok && (!o.mainOnly || r.index === 0))
    if (!first) continue
    const where = [chain.purpose ? PURPOSE_INFO[chain.purpose].label.toLowerCase() : null, first.index === 0 ? null : `fallback ${first.index}: ${first.provider} ${first.model}`].filter(Boolean).join(', ')
    throw new SepareError(422, 'llm_test_failed', `The test call failed${where ? ` (${where})` : ''}: ${first.error!.message}`, {
      details: { code: first.error!.code, response: first.error!.response, results: t.results, ...(chain.purpose ? { purpose: chain.purpose } : {}), ...(t.purposes ? { purposes: t.purposes } : {}) },
      hint: first.error!.hint ?? 'Check the provider, model, base URL and key',
    })
  }
  return t
}

// ------------------------------------------------------------------------------------------------ the API
const stateOf = secretState

/** GET /v1/instance/ai and /v1/organizations/:oid/ai. Keys and header values are never returned: only whether they are set and their last four characters. */
export function instanceLlmView(app: App, org: LlmOwner = null) {
  const stored = readStoredLlm(app, org)
  const status = llmStatus(app, org)
  const settings = stored?.settings ?? defaultLlmSettings()
  const secrets = stored?.secrets ?? {}
  const chainOf = (models: LlmModelEntry[]) => models.map((m, i) => {
      const c = settings.providers.find((x) => x.id === m.provider)
      const v = visionOf(c, m)
      const cost = c?.kind === 'openrouter' ? 'provider' as const : hasPrice(m) ? 'price' as const : isFree(c, m) ? 'free' as const : null
      return { index: i, role: i === 0 ? 'main' as const : 'fallback' as const, providerId: m.provider, provider: c?.kind ?? null, model: m.model ?? (c ? PROVIDER_INFO[c.kind].defaultModel : null), vision: v.vision, visionSource: v.source, cost }
    })
  const chain = chainOf(settings.models)
  // TES-520: what each purpose uses: its own chain (source "purpose") or the default chain.
  const purposes = Object.fromEntries(AI_PURPOSES.map((p) => {
    const own = settings.purposes[p]?.length ? settings.purposes[p]! : null
    return [p, { source: own ? 'purpose' as const : 'default' as const, chain: own ? chainOf(own) : chain }]
  }))
  return {
    source: status.source,
    settings: org ? settings : { ...settings, budget: undefined }, // the server's connection has no cap of its own (budgets are per project)
    secrets: {
      providers: Object.fromEntries(settings.providers.map((c) => [c.id, {
        apiKey: stateOf(secrets, secretKey(c.id, 'apiKey')),
        headers: Object.fromEntries(c.headers.map((h) => [h, stateOf(secrets, secretKey(c.id, `header.${h}`))])),
      }])),
    },
    effective: { available: status.available, provider: status.provider, model: status.model, fallbacks: status.fallbacks, canSeeImages: status.canSeeImages, chain, purposes },
    problem: status.problem,
    providers: LLM_KINDS.map((id) => ({ id, ...PROVIDER_INFO[id] })),
    efforts: LLM_EFFORTS,
    /** TES-520: the purposes a chain can be chosen for (settings.purposes). */
    purposes: AI_PURPOSES.map((id) => ({ id, ...PURPOSE_INFO[id] })),
    limits: { providers: MAX_PROVIDERS, models: MAX_MODELS, headers: MAX_HEADERS },
    updatedAt: stored?.updatedAt ?? null,
    updatedBy: stored?.updatedBy ?? null,
  }
}

/** Validate, optionally test, and (unless dryRun) store and apply a change. */
export async function putInstanceLlm(app: App, body: Record<string, unknown>, o: { dryRun: boolean; verify: boolean; by: string | null }, org: LlmOwner = null) {
  const stored = readStoredLlm(app, org)
  const build = { timeoutMs: 30_000, maxRetries: 0, org, fetch: fetchOf(app, org) }
  const prev = stored?.settings ?? defaultLlmSettings()
  const { settings, given, fields } = applyLlmPatch(prev, body, org)
  const { plain, changes } = resolveSecrets(stored ? prev : null, stored?.secrets ?? {}, settings, given)
  const provider = buildProvider(settings, plain, build)
  for (const [i, c] of settings.providers.entries()) if (c.baseUrl || c.kind === 'ollama') await assertAllowedHost(app, org, baseUrlOf(c), `providers[${i}].baseUrl`)
  // Seal before testing, so a missing SEPARE_SECRET_KEY fails fast (and nothing is stored on a dry run).
  const sealed = o.dryRun ? null : sealSecrets(stored?.secrets ?? {}, changes, nowIso())
  await detectVision(settings, plain, build.fetch)
  let verify: LlmTestResult | null = null
  if (o.verify && provider) {
    const chains: Partial<Record<AiPurpose, { provider: LlmProvider; ids: string[] }>> = {}
    for (const p of AI_PURPOSES) {
      const own = settings.purposes[p]
      if (own?.length) chains[p] = { provider: buildProvider({ ...settings, models: own, purposes: {} }, plain, { ...build, transcription: p === 'transcription' })!, ids: own.map((m) => m.provider) }
    }
    verify = assertTestPassed(await withPurposeTests(await testChain(provider, settings.models.map((m) => m.provider)), chains))
  }
  if (sealed) {
    let updatedAt = nowIso()
    if (stored?.updatedAt && updatedAt <= stored.updatedAt) updatedAt = new Date(Date.parse(stored.updatedAt) + 1).toISOString()
    writeStoredLlm(app, { settings, secrets: settings.providers.length ? sealed : {}, updatedAt, updatedBy: o.by }, org)
  }
  const keyChanges = Object.entries(changes)
  const mainKey = settings.models[0] ? secretKey(settings.models[0].provider, 'apiKey') : null
  return {
    settings, fields, verify, saved: !!sealed,
    key: mainKey && typeof changes[mainKey] === 'string' ? 'set' : keyChanges.some(([k, v]) => k.endsWith('.apiKey') && v === null) ? 'removed' : 'kept',
    /** Which secrets changed (names only), for the audit log. */
    secretsChanged: keyChanges.map(([k, v]) => `${k}:${v === null ? 'removed' : 'set'}`),
  }
}

/** POST /v1/instance/ai/test: test the LLM in effect: one tiny call per model. */
export async function testCurrentLlm(app: App, org: LlmOwner = null): Promise<LlmTestResult> {
  const p = currentProvider(app, org)
  if (!p) {
    const problem = llmStatus(app, org).problem
    throw new SepareError(409, 'llm_not_configured', problem?.message ?? (org ? 'This organization has no AI connection' : 'This server has no LLM configured'), { hint: problem?.hint ?? (org ? 'An administrator of the organization adds one in Organization settings › AI' : 'Choose a provider in Server admin › AI (PATCH /v1/instance/ai; MCP update_settings { scope: "instance", section: "ai" })') })
  }
  const settings = readStoredLlm(app, org)?.settings ?? defaultLlmSettings()
  // TES-520: the purposes with a chain of their own are tested too (results in `purposes`).
  const chains: Partial<Record<AiPurpose, { provider: LlmProvider; ids: string[] }>> = {}
  for (const purpose of AI_PURPOSES) {
    const own = settings.purposes[purpose]?.length ? providerForPurpose(app, purpose, org) : null
    if (own && own !== p) chains[purpose] = { provider: own, ids: settings.purposes[purpose]!.map((m) => m.provider) }
  }
  const t = await withPurposeTests(await testChain(p, settings.models.map((m) => m.provider)), chains)
  // A chain's main model failing is an error; failing fallbacks are reported in the results (ok: false).
  return assertTestPassed(t, { mainOnly: true })
}

/**
 * POST /v1/instance/ai/models: a provider's model list, for the model picker and as a free check of the key. Body:
 * `{ provider: "<id>" }` (a saved provider) or `{ provider: { kind, baseUrl, … }, secrets: { apiKey, headers } }` (the
 * form before saving; secrets left out are taken from the saved provider with the same id, kind and base URL).
 */
export async function listInstanceModels(app: App, body: Record<string, unknown>, org: LlmOwner = null) {
  const stored = readStoredLlm(app, org)
  let conn: LlmConnection
  let given: GivenSecrets[string] = {}
  if (typeof body.provider === 'string') {
    const c = stored?.settings.providers.find((x) => x.id === body.provider)
    if (!c) throw new SepareError(404, 'not_found', `No saved provider "${body.provider}"`, { hint: `Saved providers: ${stored?.settings.providers.map((x) => x.id).join(', ') || 'none'}. Or send the provider's fields to list models before saving` })
    conn = c
  } else {
    conn = validateConnection(body.provider, 'provider', isObj(body.provider) && typeof body.provider.kind === 'string' && body.provider.kind !== 'openai-compatible' ? body.provider.kind : 'custom')
    if (body.secrets !== undefined) {
      if (!isObj(body.secrets)) throw invalid('secrets', 'must be { apiKey, headers: { <name>: <value> } }')
      if (body.secrets.apiKey !== undefined) given.apiKey = keyValue('secrets.apiKey', body.secrets.apiKey)
      if (body.secrets.headers !== undefined) {
        if (!isObj(body.secrets.headers)) throw invalid('secrets.headers', 'must be { <header name>: <value> }')
        given.headers = Object.fromEntries(Object.entries(body.secrets.headers).map(([k, v]) => [k, keyValue(`secrets.headers.${k}`, v)]))
      }
    }
    if (conn.kind === 'openai-compatible' && !conn.baseUrl) throw invalid('provider.baseUrl', 'is required for a custom endpoint', BASE_EXAMPLE['openai-compatible'])
  }
  const draft: InstanceLlmSettings = { providers: [conn], models: [], purposes: {}, budget: null }
  const { plain } = resolveSecrets(stored?.settings ?? null, stored?.secrets ?? {}, draft, { [conn.id]: given })
  if (PROVIDER_INFO[conn.kind].needsKey && !plain[conn.id]?.apiKey) throw invalid('apiKey', `${PROVIDER_INFO[conn.kind].label} needs an API key to list its models`, 'Enter the key first')
  if (conn.baseUrl || conn.kind === 'ollama') await assertAllowedHost(app, org, baseUrlOf(conn), 'baseUrl')
  const list = await listModels(listTarget(conn, plain[conn.id]), { fetch: fetchOf(app, org), fresh: body.fresh === true })
  return { provider: conn.kind, providerId: conn.id, baseUrl: baseUrlOf(conn), keyChecked: list.keyChecked, ms: list.ms, count: list.models.length, models: list.models, ...(list.note ? { note: list.note } : {}) }
}

/** DELETE /v1/instance/ai: back to no LLM. */
export function resetInstanceLlm(app: App, org: LlmOwner = null) {
  writeStoredLlm(app, null, org)
}

/** Doctor (TES-339): the saved setting as a one-line description with the secrets masked. */
export function describeStoredLlm(s: StoredInstanceLlm): { summary: string; details: Record<string, unknown> } {
  const name = (c: LlmConnection | undefined) => c ? c.label ?? PROVIDER_INFO[c.kind].label : '?'
  const models = s.settings.models.map((m) => {
    const c = s.settings.providers.find((x) => x.id === m.provider)
    return { provider: c?.kind ?? null, providerId: m.provider, model: m.model ?? (c ? PROVIDER_INFO[c.kind].defaultModel : null), vision: visionOf(c, m).vision }
  })
  const providers = s.settings.providers.map((c) => ({
    id: c.id, kind: c.kind, baseUrl: baseUrlOf(c),
    apiKey: s.secrets[secretKey(c.id, 'apiKey')] ? (s.secrets[secretKey(c.id, 'apiKey')].hint ?? 'set') : null,
    headers: c.headers.map((h) => `${h}: ${s.secrets[secretKey(c.id, `header.${h}`)] ? s.secrets[secretKey(c.id, `header.${h}`)].hint ?? 'set' : 'missing'}`),
  }))
  const main = s.settings.models[0]
  const mainConn = main ? s.settings.providers.find((x) => x.id === main.provider) : undefined
  const fb = models.length - 1
  const summary = main ? `Server admin › AI: ${name(mainConn)}, ${models[0].model}${fb > 0 ? ` + ${fb} fallback${fb > 1 ? 's' : ''}` : ''}` : 'Server admin › AI: no model'
  const purposes = Object.fromEntries(AI_PURPOSES.filter((p) => s.settings.purposes[p]?.length).map((p) => [p, s.settings.purposes[p]!.map((m) => `${m.provider}/${m.model ?? 'default'}`)]))
  return { summary, details: { source: 'stored', providers, models, ...(Object.keys(purposes).length ? { purposes } : {}), updatedAt: s.updatedAt } }
}
