// Image provider adapters behind one small interface.
//
// interface ImageProvider {
//   id, title, secret (the option holding its key), docs
//   configured(options): boolean
//   hosts(options): string[]                     — the only hosts this adapter may contact ("*.x" wildcards)
//   model(options): string
//   capabilities(options): { generate, negativePrompt, nativeStyles, maxN, aspectRatios, edit: string[] }
//   generate({ prompt, negativePrompt, style, aspectRatio, n }, env) → { images: [{ bytes, mimeType }], model, costUsd, usage?, … }
//   edit?({ operation, image: { bytes, mimeType, width, height }, prompt?, aspectRatio? }, env) → same shape
// }
//
// Describing images (alt text, tags, focal points) is the server's LLM's job (core AI actions), not an image provider's.
//
// `env.request(url, init)` is the only way an adapter talks to the network: it pins the adapter's hosts, the size cap
// and the key scrubbing (see ../http.js).
import openai from './openai.js'
import gemini from './gemini.js'
import stability from './stability.js'
import replicate from './replicate.js'
import mock, { mockAllowed } from './mock.js'
import { providerRequest } from '../http.js'
import { fail } from '../core.js'

export const PROVIDERS = { openai, gemini, stability, replicate, mock }
export const PROVIDER_IDS = Object.keys(PROVIDERS)
export { mockAllowed }

/** All secret option values (for scrubbing provider error messages). */
export const secretsOf = (options) => Object.values(PROVIDERS).map((p) => p.secret && options[p.secret]).filter(Boolean)

/** The provider selected in the options, or null when it is unknown, has no key, or is the mock outside tests. */
export function selectedProvider(options) {
  const p = PROVIDERS[options.provider]
  if (!p) return null
  if (p.id === 'mock' && !mockAllowed()) return null
  return p.configured(options) ? p : null
}

/** Why the plugin cannot generate yet (null when it can). */
export function configProblem(options) {
  const p = PROVIDERS[options.provider]
  if (!p) return { code: 'ai_assets_not_configured', message: 'Pick an image provider', hint: 'Settings › Modules & plugins › AI Assets: choose a provider and paste its API key' }
  if (p.id === 'mock' && !mockAllowed()) return { code: 'ai_assets_not_configured', message: 'The mock provider is only available in tests and demos', hint: 'Set NODE_ENV=test or SEPARE_AI_ASSETS_MOCK=1, or choose a real provider' }
  if (!p.configured(options)) return { code: 'ai_assets_not_configured', message: `${p.title} needs an API key`, hint: `Settings › Modules & plugins › AI Assets: set "${p.secret}"` }
  return null
}

/** The env an adapter runs with: options, the result size cap and a request function bound to its hosts (over ctx.fetch). */
export function providerEnv(p, options, { maxBytes, fetch }) {
  const secrets = secretsOf(options)
  return {
    options, maxBytes,
    request: (url, init = {}) => providerRequest(url, { ...init, allowedHosts: init.hosts ?? p.hosts(options), httpOrigins: init.hosts ? [] : p.httpOrigins?.(options) ?? [], secrets, provider: p.title, expect: init.expect ?? 'json', maxBytes: init.maxBytes ?? maxBytes, fetch }),
  }
}

export function requireProvider(options) {
  const problem = configProblem(options)
  if (problem) throw fail(409, problem.code, problem.message, { hint: problem.hint })
  return PROVIDERS[options.provider]
}
