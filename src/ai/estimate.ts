// TES-589: a cost estimate before AI work runs, from the price of the model the project would use (Server admin › AI:
// the price per million tokens of the main model, which OpenRouter's catalog fills in and other providers take by hand)
// and the size of the input. Used by the dry runs of automation AI steps (src/automations/steps/ai.ts) and by the dry
// run of a translation job (src/i18n/translation/service.ts), which counts the characters it would send.
//
// Tokens are estimated at four characters each (the usual rule for English and most European languages; code, Asian
// scripts and JSON run denser, so the estimate is on the low side for them) and an image at 1,500 tokens (a picture
// scaled to 1024 px). `usd` is the expected cost; `maxUsd` the cost if the model writes its maximum answer (and, for an
// agent action, retries once after a validation error). Without a known price both are null and `priced` is false.
import type { App } from '../server/context.ts'
import type { AiPurpose } from './instance.ts'
import { ChainProvider } from './provider.ts'
import { providerFor } from './access.ts'

export const CHARS_PER_TOKEN = 4
export const IMAGE_TOKENS = 1500

export interface AiEstimate {
  /** The model the work would go to first (the main model of the chain). */
  model: string | null
  inputTokens: number
  outputTokens: number
  /** Expected cost in USD; null without a known price. */
  usd: number | null
  /** The cost with the largest answer (and retries); null without a known price. */
  maxUsd: number | null
  /** Whether the model has a price (Server admin › AI). */
  priced: boolean
  /** How the numbers were made, for people reading the run. */
  basis: string
}

/** USD per million tokens of the model a project's `purpose` (or default) chain would use first, and its name. */
export function modelPrice(app: App, projectId: string, purpose?: AiPurpose | null): { model: string | null; price: { input: number; output: number } | null } {
  let p
  try { p = providerFor(app, projectId, purpose ?? null) } catch { p = null }
  if (!p) return { model: null, price: null }
  if (p instanceof ChainProvider) return { model: p.entries[0].provider.model, price: p.entries[0].price }
  // A provider set in code (tests, an embedding host) may carry its own price.
  const own = (p as { price?: { input: number; output: number } | null }).price
  return { model: p.model, price: own && Number.isFinite(own.input) && Number.isFinite(own.output) ? own : null }
}

export const tokensOf = (chars: number) => Math.ceil(Math.max(0, chars) / CHARS_PER_TOKEN)
const usdOf = (price: { input: number; output: number }, input: number, output: number) => Math.round(((input * price.input + output * price.output) / 1e6) * 1e6) / 1e6

/**
 * The estimate for one model call (or `calls` of the same size): input characters, images, the expected answer
 * (tokens) and its maximum.
 */
export function estimateCost(app: App, projectId: string, o: { inputChars: number; images?: number; outputTokens: number; maxOutputTokens?: number; calls?: number; purpose?: AiPurpose | null; basis: string }): AiEstimate {
  const { model, price } = modelPrice(app, projectId, o.purpose)
  const calls = Math.max(1, o.calls ?? 1)
  const inputTokens = (tokensOf(o.inputChars) + (o.images ?? 0) * IMAGE_TOKENS) * calls
  const outputTokens = Math.max(0, Math.round(o.outputTokens)) * calls
  const maxOut = Math.max(outputTokens, Math.round(o.maxOutputTokens ?? o.outputTokens) * calls)
  return {
    model, inputTokens, outputTokens,
    usd: price ? usdOf(price, inputTokens, outputTokens) : null,
    maxUsd: price ? usdOf(price, inputTokens, maxOut) : null,
    priced: !!price, basis: o.basis,
  }
}

/** Several estimates as one (a dry run's total). */
export function sumEstimates(list: AiEstimate[]): { usd: number | null; maxUsd: number | null; inputTokens: number; outputTokens: number; priced: boolean; steps: number } {
  const priced = list.length > 0 && list.every((e) => e.priced)
  const add = (k: 'usd' | 'maxUsd') => (priced ? Math.round(list.reduce((n, e) => n + (e[k] ?? 0), 0) * 1e6) / 1e6 : null)
  return { usd: add('usd'), maxUsd: add('maxUsd'), inputTokens: list.reduce((n, e) => n + e.inputTokens, 0), outputTokens: list.reduce((n, e) => n + e.outputTokens, 0), priced, steps: list.length }
}

/** The visible text of a value: strings, Portable Text spans, nested objects (keys starting with "_" and marks skipped). */
export function plainText(v: unknown, depth = 0): string {
  if (depth > 30 || v === null || v === undefined) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return ''
  if (Array.isArray(v)) return v.map((x) => plainText(x, depth + 1)).filter(Boolean).join('\n')
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (o._type === 'reference' || o._type === 'image' || o._type === 'file' || o._type === 'slug' && typeof o.current === 'string') return ''
    return Object.entries(o).filter(([k]) => !k.startsWith('_') && !SKIP.has(k)).map(([, x]) => plainText(x, depth + 1)).filter(Boolean).join('\n')
  }
  return ''
}
const SKIP = new Set(['markDefs', 'marks', 'style', 'listItem', 'level', 'asset', 'crop', 'hotspot', 'href'])
