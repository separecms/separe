// The mock provider: deterministic images and descriptions, no network, no cost. Only available when NODE_ENV=test or
// SEPARE_AI_ASSETS_MOCK=1 (tests, demos, Studio screenshots). Prompts containing [[fail:policy]], [[fail:auth]] or
// [[fail:slow]] simulate provider failures so error states can be exercised.
import { ASPECT_RATIOS } from '../presets.js'
import { fail, sharp } from '../core.js'
import { mockImage, probe } from '../image.js'

export const mockAllowed = (env = process.env) => env.NODE_ENV === 'test' || env.SEPARE_AI_ASSETS_MOCK === '1'

function failures(prompt) {
  if (/\[\[fail:policy\]\]/.test(prompt)) throw fail(422, 'ai_assets_rejected', 'Mock refused the prompt (content policy)', { hint: 'Rephrase the prompt' })
  if (/\[\[fail:auth\]\]/.test(prompt)) throw fail(502, 'ai_assets_provider_auth', 'Mock rejected the API key (HTTP 401)', { hint: 'Check the key under Settings › Modules & plugins › AI Assets' })
}

export default {
  id: 'mock',
  title: 'Mock (tests and demos)',
  secret: null,
  docs: null,
  configured: () => mockAllowed(),
  hosts: () => [],
  model: () => 'mock-image-1',
  capabilities: () => ({ generate: true, negativePrompt: true, nativeStyles: true, maxN: 4, aspectRatios: ASPECT_RATIOS, edit: ['variation', 'remove-background', 'extend'] }),

  async generate(req) {
    failures(req.prompt)
    if (/\[\[fail:slow\]\]/.test(req.prompt)) await new Promise((r) => setTimeout(r, 1500))
    const images = []
    for (let i = 0; i < req.n; i++) images.push(await mockImage(`${req.prompt}|${req.style}|${i}`, req.aspectRatio))
    return { images: images.map(({ bytes, mimeType }) => ({ bytes, mimeType })), model: 'mock-image-1', costUsd: 0, negativePromptApplied: !!req.negativePrompt, styleApplied: req.style && req.style !== 'none' ? 'native' : 'none' }
  },

  async edit(req) {
    failures(req.prompt ?? '')
    const input = Buffer.from(req.image.bytes)
    let out
    if (req.operation === 'remove-background') out = await sharp(input).ensureAlpha().png().toBuffer()
    else if (req.operation === 'extend') {
      const { width, height } = await probe(input)
      const [rw, rh] = String(req.aspectRatio ?? '1:1').split(':').map(Number)
      const W = Math.max(width, Math.round(height * rw / rh)), H = Math.max(height, Math.round(width * rh / rw))
      out = await sharp(input).extend({ left: Math.floor((W - width) / 2), right: Math.ceil((W - width) / 2), top: Math.floor((H - height) / 2), bottom: Math.ceil((H - height) / 2), extendWith: 'mirror' }).png().toBuffer()
    } else out = await sharp(input).modulate({ hue: 90 }).png().toBuffer()
    return { images: [{ bytes: new Uint8Array(out), mimeType: 'image/png' }], model: 'mock-image-1', costUsd: 0 }
  },
}
