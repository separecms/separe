// 0.21 (WS-W) / 0.22 (TES-336): Server admin › AI, the server's LLM (server: src/ai/instance.ts, routes: src/server/routes/ai.ts).
import { api } from './api'
import type { AiBudget, BudgetState } from './ai-governance'

export type LlmKind = 'anthropic' | 'openai' | 'openrouter' | 'ollama' | 'ollama-cloud' | 'openai-compatible'
export interface LlmConnection { id: string; kind: LlmKind; label: string | null; baseUrl: string | null; effort: string | null; referer: string | null; title: string | null; headers: string[] }
export interface LlmModelEntry { provider: string; model: string | null; vision: boolean | null; visionDetected?: boolean | null; priceInput: number | null; priceOutput: number | null }
export interface InstanceLlmSettings { providers: LlmConnection[]; models: LlmModelEntry[]; purposes: Record<string, LlmModelEntry[]>; /** TES-864: the spending cap (an organization's connection only). */ budget?: AiBudget | null }
/** TES-520: a purpose a model chain can be chosen for (Server admin › AI › Use for). */
export interface AiPurposeInfo { id: string; label: string; description: string }
export interface LlmEntryTest {
  index: number; role: 'main' | 'fallback'; providerId: string | null; provider: string; model: string; ok: boolean; ms: number
  /** TES-943: Ollama: structured output, tools and context in plain words; `fix` is the setting to change. */
  checks?: { id: 'structured' | 'tools' | 'context'; status: 'ok' | 'warn' | 'unknown'; message: string; fix?: string }[]
  answer?: string; usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number } | null
  error?: { code: string; message: string; hint: string | null; response: unknown }
}
export interface LlmChainTest { ok: boolean; provider: string; model: string; ms: number; usage: { inputTokens?: number; outputTokens?: number; costUsd?: number } | null; summary: string; results: LlmEntryTest[] }
/** The default chain's test; `purposes` holds the test of each purpose with a chain of its own (TES-520). */
export interface LlmTestResult extends LlmChainTest { purposes?: Record<string, LlmChainTest> }
export interface SecretState { set: boolean; hint: string | null; updatedAt: string | null }
export interface ProviderKindInfo {
  id: LlmKind; label: string; needsKey: boolean; needsBaseUrl: boolean; needsModel: boolean; defaultModel: string | null; defaultBaseUrl: string | null
  description: string; vision: 'all' | 'listed' | 'manual' | null; reportsCost: boolean; fields: string[]
}
export interface ChainEntryView { index: number; role: 'main' | 'fallback'; providerId: string | null; provider: string | null; model: string | null; vision: boolean | null; visionSource: 'manual' | 'provider' | 'unknown'; cost: 'provider' | 'price' | 'free' | null }
export interface InstanceAiView {
  source: 'stored' | 'default'
  settings: InstanceLlmSettings
  secrets: { providers: Record<string, { apiKey: SecretState; headers: Record<string, SecretState> }> }
  effective: { available: boolean; provider: string | null; model: string | null; fallbacks: number; canSeeImages: boolean | null; chain: ChainEntryView[]; purposes: Record<string, { source: 'purpose' | 'default'; chain: ChainEntryView[] }> }
  problem: { code: string; message: string; hint: string } | null
  providers: ProviderKindInfo[]
  efforts: string[]
  purposes: AiPurposeInfo[]
  limits: { providers: number; models: number; headers: number }
  updatedAt: string | null
  updatedBy: string | null
  /** TES-864: an organization's view: its projects and whose connection each uses now. */
  /** TES-864: an organization's view: whether its base URLs may be private addresses (the server's always may). */
  privateAddresses?: boolean
  projects?: { id: string; name: string; connection: ConnectionChoice; source: ConnectionSource }[]
  dryRun?: boolean
  verify?: LlmTestResult | null
  /** TES-864: an organization's view: what its connection spent in the cap's period. */
  usage?: BudgetState
}
export interface ListedModel { id: string; name: string | null; vision: boolean | null; priceInput: number | null; priceOutput: number | null; contextLength: number | null; structuredOutputs: boolean | null; tools?: boolean | null }
export interface ModelListResult { provider: LlmKind; providerId: string; baseUrl: string; keyChecked: boolean; ms: number; count: number; models: ListedModel[]; note?: string }

/** The connections of the server, or (TES-864) of an organization: the same routes on two levels. */
export const llmKey = (oid?: string) => (oid ? ['organization-ai', oid] as const : ['instance-ai'] as const)
export const llmApi = (oid?: string) => {
  const base = oid ? `/v1/organizations/${encodeURIComponent(oid)}/ai` : '/v1/instance/ai'
  return {
    get: () => api<InstanceAiView>(base),
    put: (body: Record<string, unknown>) => api<InstanceAiView>(base, { method: 'PATCH', body }),
    reset: () => api<InstanceAiView>(base, { method: 'DELETE' }),
    test: () => api<LlmTestResult>(`${base}/test`, { method: 'POST' }),
    models: (body: Record<string, unknown>) => api<ModelListResult>(`${base}/models`, { method: 'POST', body }),
  }
}
export const instanceAiApi = llmApi()

/** TES-864: a project's choice of connection, and whose connection answers now (src/ai/connection.ts). */
export type ConnectionChoice = 'auto' | 'organization' | 'instance'
export type ConnectionSource = 'project' | 'organization' | 'instance'
export const CONNECTION_SOURCE_LABEL: Record<ConnectionSource, string> = { project: 'Its own models', organization: 'The organization’s connection', instance: 'The server’s connection' }

export const KIND_LABEL: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', openrouter: 'OpenRouter', ollama: 'Ollama', 'ollama-cloud': 'Ollama Cloud', 'openai-compatible': 'Custom (OpenAI-compatible)', none: 'None' }
