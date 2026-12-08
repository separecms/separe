// Stability AI REST v2beta. Verified against https://docs.stability.ai/api-reference (and its llms.txt) on 2026-11-10:
// - POST https://api.stability.ai/v2beta/stable-image/generate/{core|ultra|sd3}, multipart/form-data, Authorization:
//   Bearer, Accept: application/json → { image (base64), finish_reason SUCCESS|CONTENT_FILTERED, seed }.
// - Fields: prompt, negative_prompt, aspect_ratio (21:9 16:9 3:2 5:4 1:1 4:5 2:3 9:16 9:21), style_preset, output_format,
//   seed; sd3 also `model` (sd3.5-large | sd3.5-large-turbo | sd3.5-medium). Ultra takes an `image` + `strength` too.
// - Edit: /v2beta/stable-image/edit/remove-background (image, output_format png|webp) and /edit/outpaint (image,
//   left/right/up/down 0–2000, prompt, output_format).
// - Credits: core 3, ultra 8, sd3.5-large 6.5, large-turbo 4, medium 3.5, remove-background 5, outpaint 4; 1 credit = $0.01.
//   Failed generations are not charged. One image per call.
import { nearestRatio, stabilityCost, styleOf, styledPrompt } from '../presets.js'
import { decodeImage, multipart } from '../http.js'
import { fail } from '../core.js'
import { outpaintPadding, editInput } from '../image.js'

const BASE = 'https://api.stability.ai/v2beta/stable-image'
const RATIOS = ['21:9', '16:9', '3:2', '5:4', '1:1', '4:5', '2:3', '9:16', '9:21']
const SD3 = ['sd3.5-large', 'sd3.5-large-turbo', 'sd3.5-medium']
const KB = 1024
const modelOf = (o) => String(o.stabilityModel || 'core')

async function call(env, path, fields) {
  const o = env.options
  const mp = multipart(fields)
  const { json } = await env.request(`${BASE}/${path}`, {
    method: 'POST', headers: { authorization: `Bearer ${o.stabilityApiKey}`, accept: 'application/json', 'content-type': mp.contentType }, body: mp.body,
    maxBytes: Math.ceil(env.maxBytes * 1.4) + 64 * KB,
  })
  if (json?.finish_reason === 'CONTENT_FILTERED') throw fail(422, 'ai_assets_rejected', 'Stability AI filtered the result (content policy)', { hint: 'Rephrase the prompt' })
  return decodeImage(json?.image, env.maxBytes, 'Stability AI')
}

export default {
  id: 'stability',
  title: 'Stability AI',
  secret: 'stabilityApiKey',
  docs: 'https://docs.stability.ai/api-reference',
  configured: (o) => typeof o.stabilityApiKey === 'string' && o.stabilityApiKey.length > 0,
  hosts: () => ['api.stability.ai'],
  model: modelOf,
  capabilities: () => ({ generate: true, negativePrompt: true, nativeStyles: true, maxN: 4, aspectRatios: ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'], edit: ['variation', 'remove-background', 'extend'] }),

  async generate(req, env) {
    const model = modelOf(env.options)
    const sd3 = SD3.includes(model)
    const path = sd3 ? 'generate/sd3' : model === 'ultra' ? 'generate/ultra' : 'generate/core'
    const native = styleOf(req.style).stability
    const fields = {
      prompt: styledPrompt(req.prompt, req.style, { native: !!native }),
      negative_prompt: req.negativePrompt || undefined,
      aspect_ratio: nearestRatio(req.aspectRatio, RATIOS),
      style_preset: native,
      output_format: 'png',
      ...(sd3 ? { model } : {}),
    }
    const images = await Promise.all(Array.from({ length: req.n }, () => call(env, path, fields)))
    return {
      images, model: sd3 ? model : `stable-image-${model}`, costUsd: stabilityCost(sd3 ? model : model === 'ultra' ? 'ultra' : 'core', images.length),
      negativePromptApplied: !!req.negativePrompt, styleApplied: native ? 'native' : req.style && req.style !== 'none' ? 'prompt' : 'none', aspectRatio: fields.aspect_ratio,
    }
  },

  async edit(req, env) {
    const image = { bytes: req.image.bytes, filename: 'image.png', type: req.image.mimeType }
    if (req.operation === 'remove-background') {
      const out = await call(env, 'edit/remove-background', { image, output_format: 'png' })
      return { images: [out], model: 'stable-image-remove-background', costUsd: stabilityCost('remove-background') }
    }
    if (req.operation === 'extend') {
      if (!req.aspectRatio) throw fail(400, 'bad_request', 'extend needs an aspectRatio')
      let input = req.image
      let pad = outpaintPadding(input.width, input.height, req.aspectRatio)
      if (!pad.changed) throw fail(422, 'ai_assets_nothing_to_do', `The image already has the aspect ratio ${req.aspectRatio}`)
      if (pad.scale < 1) { input = await editInput(req.image.bytes, Math.floor(Math.max(input.width, input.height) * pad.scale)); pad = outpaintPadding(input.width, input.height, req.aspectRatio) }
      const out = await call(env, 'edit/outpaint', { image: { bytes: input.bytes, filename: 'image.png', type: 'image/png' }, left: pad.left, right: pad.right, up: pad.up, down: pad.down, prompt: req.prompt || undefined, output_format: 'png' })
      return { images: [out], model: 'stable-image-outpaint', costUsd: stabilityCost('outpaint') }
    }
    if (req.operation === 'variation') {
      const out = await call(env, 'generate/ultra', { image, strength: 0.55, prompt: req.prompt || 'A variation of this image with the same subject, composition and style', output_format: 'png' })
      return { images: [out], model: 'stable-image-ultra', costUsd: stabilityCost('ultra') }
    }
    throw fail(422, 'ai_assets_unsupported', `Unknown edit operation "${req.operation}"`)
  },
}
