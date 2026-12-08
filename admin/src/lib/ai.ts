// 0.21 (WS-W) / 0.22 (TES-336): Server admin › AI, the server's LLM (server: src/ai/instance.ts, routes: src/server/routes/ai.ts).
import { useQuery } from '@tanstack/react-query'
import { api } from './api'

export type LlmKind = 'anthropic' | 'openai' | 'openrouter' | 'openai-compatible'
export interface LlmConnection { id: string; kind: LlmKind; label: string | null; baseUrl: string | null; effort: string | null; referer: string | null; title: string | null; headers: string[] }
export interface LlmModelEntry { provider: string; model: string | null; vision: boolean | null; visionDetected?: boolean | null; priceInput: number | null; priceOutput: number | null }
export interface InstanceLlmSettings { providers: LlmConnection[]; models: LlmModelEntry[]; purposes: Record<string, LlmModelEntry[]> }
/** TES-520: a purpose a model chain can be chosen for (Server admin › AI › Use for). */
export interface AiPurposeInfo { id: string; label: string; description: string }
export interface LlmEntryTest {
  index: number; role: 'main' | 'fallback'; providerId: string | null; provider: string; model: string; ok: boolean; ms: number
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
export interface ChainEntryView { index: number; role: 'main' | 'fallback'; providerId: string | null; provider: string | null; model: string | null; vision: boolean | null; visionSource: 'manual' | 'provider' | 'unknown'; cost: 'provider' | 'price' | null }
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
  dryRun?: boolean
  verify?: LlmTestResult | null
}
export interface ListedModel { id: string; name: string | null; vision: boolean | null; priceInput: number | null; priceOutput: number | null; contextLength: number | null; structuredOutputs: boolean | null }
export interface ModelListResult { provider: LlmKind; providerId: string; baseUrl: string; keyChecked: boolean; ms: number; count: number; models: ListedModel[] }

export const instanceAiKey = ['instance-ai'] as const
export const instanceAiApi = {
  get: () => api<InstanceAiView>('/v1/instance/ai'),
  put: (body: Record<string, unknown>) => api<InstanceAiView>('/v1/instance/ai', { method: 'PATCH', body }),
  reset: () => api<InstanceAiView>('/v1/instance/ai', { method: 'DELETE' }),
  test: () => api<LlmTestResult>('/v1/instance/ai/test', { method: 'POST' }),
  models: (body: Record<string, unknown>) => api<ModelListResult>('/v1/instance/ai/models', { method: 'POST', body }),
}
export const useInstanceAi = () => useQuery({ queryKey: instanceAiKey, queryFn: instanceAiApi.get, staleTime: 10_000 })

export const KIND_LABEL: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', openrouter: 'OpenRouter', 'openai-compatible': 'Custom (OpenAI-compatible)', none: 'None' }
