// Google Gemini native image generation ("Nano Banana") through the Gemini API's Interactions endpoint.
// Verified against https://ai.google.dev/gemini-api/docs/image-generation, /docs/interactions, /docs/imagen and
// /docs/image-understanding on 2026-11-10:
// - Imagen is shut down in the Gemini API ("Use Nano Banana for image generation"), so there is no Imagen adapter.
// - POST https://generativelanguage.googleapis.com/v1beta/interactions, header x-goog-api-key (Api-Revision in examples),
//   { model, input: [{ type: 'text' } | { type: 'image', data, mime_type }], response_format: { type: 'image', mime_type, aspect_ratio } }.
// - The generated image is `output_image.data` (the last image block) or steps[].content[] with type "image".
// - Structured text: response_format { type: 'text', mime_type: 'application/json', schema }, answer in `output_text`.
// - No negative prompt. Documented aspect ratios include 1:1, 16:9 and 5:4 (others are passed as given). No prices are
//   published on those pages: set costPerImageUsd to record a cost.
import { ASPECT_RATIOS, styledPrompt } from '../presets.js'
import { decodeImage } from '../http.js'
import { fail } from '../core.js'

const URL_ = 'https://generativelanguage.googleapis.com/v1beta/interactions'
const KB = 1024
const modelOf = (o) => String(o.geminiModel || 'gemini-nano-banana-2.1')
const headers = (o) => ({ 'x-goog-api-key': String(o.geminiApiKey), 'content-type': 'application/json', 'api-revision': '2026-05-20' })

/** Every image block in an interaction, in order (steps first, then the output_image convenience field). */
export function geminiImages(json) {
  const out = []
  for (const step of json?.steps ?? []) for (const c of step?.content ?? []) if (c?.type === 'image' && c.data) out.push(c.data)
  if (!out.length && json?.output_image?.data) out.push(json.output_image.data)
  return out
}

async function one(env, input, aspectRatio) {
  const o = env.options
  const body = { model: modelOf(o), input, response_format: { type: 'image', mime_type: 'image/png', ...(aspectRatio ? { aspect_ratio: aspectRatio } : {}) } }
  const { json } = await env.request(URL_, { method: 'POST', headers: headers(o), body: JSON.stringify(body), maxBytes: Math.ceil(env.maxBytes * 1.4) + 64 * KB })
  const imgs = geminiImages(json)
  if (!imgs.length) throw fail(422, 'ai_assets_rejected', 'Gemini returned no image (it may have declined the prompt)', { hint: 'Rephrase the prompt' })
  return decodeImage(imgs[imgs.length - 1], env.maxBytes, 'Gemini')
}

export default {
  id: 'gemini',
  title: 'Google Gemini (Nano Banana)',
  secret: 'geminiApiKey',
  docs: 'https://ai.google.dev/gemini-api/docs/image-generation',
  configured: (o) => typeof o.geminiApiKey === 'string' && o.geminiApiKey.length > 0,
  hosts: () => ['generativelanguage.googleapis.com'],
  model: modelOf,
  capabilities: () => ({ generate: true, negativePrompt: false, nativeStyles: false, maxN: 4, aspectRatios: ASPECT_RATIOS, edit: ['variation'] }),

  async generate(req, env) {
    const prompt = styledPrompt(req.prompt, req.style)
    // One image per interaction; candidates run in parallel.
    const images = await Promise.all(Array.from({ length: req.n }, () => one(env, [{ type: 'text', text: prompt }], req.aspectRatio)))
    return { images, model: modelOf(env.options), costUsd: null, styleApplied: req.style && req.style !== 'none' ? 'prompt' : 'none' }
  },

  async edit(req, env) {
    if (req.operation !== 'variation') throw fail(422, 'ai_assets_unsupported', `Gemini cannot do "${req.operation}" here`, { hint: 'Use Stability AI for background removal and extending' })
    const text = req.prompt || 'Create a variation of this image: keep the subject, composition and style, change small details.'
    const image = await one(env, [{ type: 'text', text }, { type: 'image', data: Buffer.from(req.image.bytes).toString('base64'), mime_type: req.image.mimeType }], req.aspectRatio)
    return { images: [image], model: modelOf(env.options), costUsd: null }
  },
}
