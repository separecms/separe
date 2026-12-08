// OpenAI Images (GPT Image models) and any OpenAI-compatible gateway with the same endpoints.
// Verified against https://developers.openai.com/api/reference/resources/images and the image-generation and
// structured-outputs guides on 2026-11-10:
// - POST /v1/images/generations { model, prompt, n 1–10, size, quality low|medium|high|auto, output_format } → data[].b64_json
//   (GPT Image models always return base64; no negative prompt; gpt-image-1 was shut down on 2026-10-23).
// - POST /v1/images/edits (JSON) { model, images: [{ image_url: <data URL> }], prompt, n, size } → data[].b64_json.
//   /v1/images/variations is retired; a variation is an edit with a prompt.
import { ASPECT_RATIOS, openAiCost, styledPrompt } from '../presets.js'
import { decodeImage } from '../http.js'
import { fail } from '../core.js'

const DEFAULT_BASE = 'https://api.openai.com/v1'
const KB = 1024

const base = (o) => String(o.openaiBaseUrl || DEFAULT_BASE).replace(/\/+$/, '')
const modelOf = (o) => String(o.openaiModel || 'gpt-image-2')

/** The `size` for a model and aspect ratio. gpt-image-2 models take custom sizes (multiples of 16, up to 3:1). */
export function openAiSize(model, ratio) {
  const custom = /^gpt-image-2/.test(model)
  const exact = { '1:1': '1024x1024', '3:2': '1536x1024', '2:3': '1024x1536', '4:3': '1408x1056', '3:4': '1056x1408', '16:9': '1792x1008', '9:16': '1008x1792' }
  if (custom && exact[ratio]) return exact[ratio]
  const [w, h] = String(ratio).split(':').map(Number)
  return !w || !h || w === h ? '1024x1024' : w > h ? '1536x1024' : '1024x1536'
}

const auth = (o) => ({ authorization: `Bearer ${o.openaiApiKey}`, 'content-type': 'application/json' })

export default {
  id: 'openai',
  title: 'OpenAI Images',
  secret: 'openaiApiKey',
  docs: 'https://developers.openai.com/api/reference/resources/images',
  configured: (o) => typeof o.openaiApiKey === 'string' && o.openaiApiKey.length > 0,
  hosts: (o) => [new URL(base(o)).hostname],
  /** An admin-set gateway may be plain http (a server on the operator's network); the outbound policy decides the rest. */
  httpOrigins: (o) => (o.openaiBaseUrl ? [new URL(base(o)).origin] : []),
  model: modelOf,
  capabilities: () => ({ generate: true, negativePrompt: false, nativeStyles: false, maxN: 4, aspectRatios: ASPECT_RATIOS, edit: ['variation'] }),

  async generate(req, env) {
    const o = env.options
    const model = modelOf(o), size = openAiSize(model, req.aspectRatio), quality = o.quality || 'medium'
    const body = { model, prompt: styledPrompt(req.prompt, req.style), n: req.n, size, quality, output_format: 'png' }
    const { json } = await env.request(`${base(o)}/images/generations`, {
      method: 'POST', headers: auth(o), body: JSON.stringify(body), maxBytes: Math.ceil(env.maxBytes * 1.4) * req.n + 64 * KB,
    })
    const images = (json?.data ?? []).map((d) => decodeImage(d?.b64_json, env.maxBytes, 'OpenAI'))
    if (!images.length) throw fail(502, 'ai_assets_bad_response', 'OpenAI returned no images')
    return { images, model, size, costUsd: openAiCost(model, quality, size, images.length), usage: usageOf(json?.usage), styleApplied: req.style && req.style !== 'none' ? 'prompt' : 'none' }
  },

  async edit(req, env) {
    if (req.operation !== 'variation') throw fail(422, 'ai_assets_unsupported', `OpenAI cannot do "${req.operation}"`, { hint: 'Use Stability AI for background removal and extending' })
    const o = env.options
    const model = modelOf(o), size = openAiSize(model, req.aspectRatio ?? '1:1'), quality = o.quality || 'medium'
    const body = {
      model, n: 1, size, quality, output_format: 'png',
      prompt: req.prompt || 'Create a variation of this image: keep the subject, composition and style, change small details.',
      images: [{ image_url: `data:${req.image.mimeType};base64,${Buffer.from(req.image.bytes).toString('base64')}` }],
    }
    const { json } = await env.request(`${base(o)}/images/edits`, { method: 'POST', headers: auth(o), body: JSON.stringify(body), maxBytes: Math.ceil(env.maxBytes * 1.4) + 64 * KB })
    const images = (json?.data ?? []).map((d) => decodeImage(d?.b64_json, env.maxBytes, 'OpenAI'))
    if (!images.length) throw fail(502, 'ai_assets_bad_response', 'OpenAI returned no image')
    return { images, model, size, costUsd: openAiCost(model, quality, size, images.length), usage: usageOf(json?.usage) }
  },
}

function usageOf(u) {
  if (!u || typeof u !== 'object') return undefined
  return { inputTokens: u.input_tokens, outputTokens: u.output_tokens }
}
