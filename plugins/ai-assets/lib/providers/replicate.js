// Replicate (any text-to-image model with prompt / aspect_ratio / num_outputs inputs, e.g. FLUX).
// Verified against https://replicate.com/docs/reference/http on 2026-11-10:
// - POST https://api.replicate.com/v1/models/{owner}/{name}/predictions, Authorization: Bearer, `Prefer: wait=60`
//   (up to 60 s; after that the prediction comes back "starting"/"processing" and is polled at urls.get).
// - Body { input: {...} }. Output files are HTTPS URLs on replicate.delivery (and subdomains); fetching them needs the
//   Authorization header. They are deleted after an hour, so results are downloaded immediately.
// The model's own input names are not part of the HTTP reference: prompt, aspect_ratio, num_outputs and output_format
// are what FLUX models take; check your model's API tab when you pick another one.
import { styledPrompt } from '../presets.js'
import { fail } from '../core.js'

const API = 'https://api.replicate.com/v1'
const OUTPUT_HOSTS = ['replicate.delivery', '*.replicate.delivery']
const MODEL = /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,99}$/i
const modelOf = (o) => String(o.replicateModel || 'black-forest-labs/flux-schnell')
const KB = 1024
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Output URLs of a finished prediction (a string, an array of strings, or { url }). */
export function replicateUrls(output) {
  const list = Array.isArray(output) ? output : output ? [output] : []
  return list.map((x) => (typeof x === 'string' ? x : x?.url)).filter((x) => typeof x === 'string')
}

export default {
  id: 'replicate',
  title: 'Replicate',
  secret: 'replicateApiToken',
  docs: 'https://replicate.com/docs/reference/http',
  configured: (o) => typeof o.replicateApiToken === 'string' && o.replicateApiToken.length > 0,
  hosts: () => ['api.replicate.com', ...OUTPUT_HOSTS],
  model: modelOf,
  capabilities: () => ({ generate: true, negativePrompt: false, nativeStyles: false, maxN: 4, aspectRatios: ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'], edit: [] }),

  async generate(req, env) {
    const o = env.options
    const model = modelOf(o)
    if (!MODEL.test(model)) throw fail(422, 'ai_assets_invalid_request', `Replicate model "${model}" must look like owner/name`)
    const auth = { authorization: `Bearer ${o.replicateApiToken}` }
    const body = { input: { prompt: styledPrompt(req.prompt, req.style), aspect_ratio: req.aspectRatio, num_outputs: req.n, output_format: 'png' } }
    let { json } = await env.request(`${API}/models/${model}/predictions`, {
      method: 'POST', headers: { ...auth, 'content-type': 'application/json', prefer: 'wait=60' }, body: JSON.stringify(body), maxBytes: 256 * KB, hosts: ['api.replicate.com'],
    })
    // Still running after the wait: poll urls.get (an api.replicate.com URL) for up to two more minutes.
    const deadline = Date.now() + 120_000
    while (json && ['starting', 'processing'].includes(json.status) && Date.now() < deadline) {
      await sleep(env.pollMs ?? 2000)
      const get = json.urls?.get
      if (typeof get !== 'string') break
      ;({ json } = await env.request(get, { headers: auth, maxBytes: 256 * KB, hosts: ['api.replicate.com'] }))
    }
    if (json?.status === 'failed' || json?.status === 'canceled') {
      const msg = String(json.error ?? 'the prediction failed')
      throw fail(/nsfw|safety|policy/i.test(msg) ? 422 : 502, /nsfw|safety|policy/i.test(msg) ? 'ai_assets_rejected' : 'ai_assets_provider_error', `Replicate: ${msg.slice(0, 200)}`)
    }
    if (json?.status !== 'succeeded') throw fail(504, 'ai_assets_provider_timeout', 'Replicate did not finish in time', { hint: 'Try a faster model or fewer images' })
    const urls = replicateUrls(json.output).slice(0, req.n)
    if (!urls.length) throw fail(502, 'ai_assets_bad_response', 'Replicate returned no images')
    // Output URLs come from the provider: only replicate.delivery hosts are fetched (checked in env.request).
    const images = []
    for (const url of urls) {
      const r = await env.request(url, { headers: auth, expect: 'image', maxBytes: env.maxBytes, hosts: OUTPUT_HOSTS })
      images.push({ bytes: r.bytes, mimeType: imageMime(r.bytes) })
    }
    return { images, model, costUsd: null, styleApplied: req.style && req.style !== 'none' ? 'prompt' : 'none' }
  },
}

function imageMime(b) {
  if (b[0] === 0x89) return 'image/png'
  if (b[0] === 0xff) return 'image/jpeg'
  return 'image/webp'
}
