// Style presets, aspect ratios and price tables. Pure data and functions, shared by the server, the Studio and tests.

/** Aspect ratios the Studio offers. Providers map them to their nearest supported size. */
export const ASPECT_RATIOS = ['1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16']

export const ratioValue = (r) => { const [w, h] = String(r).split(':').map(Number); return w > 0 && h > 0 ? w / h : 1 }

/** The entry of `list` closest to `ratio` (by log distance, so 2:1 and 1:2 are equally far from 1:1). */
export function nearestRatio(ratio, list) {
  const v = Math.log(ratioValue(ratio))
  return list.reduce((best, r) => (Math.abs(Math.log(ratioValue(r)) - v) < Math.abs(Math.log(ratioValue(best)) - v) ? r : best), list[0])
}

/**
 * Style presets. `stability` is the native style_preset where Stability has one; every other provider (and presets
 * without a native match) gets `prompt` appended to the prompt.
 */
export const STYLE_PRESETS = [
  { id: 'none', title: 'No style', prompt: '' },
  { id: 'photographic', title: 'Photo', stability: 'photographic', prompt: 'Photorealistic photograph, natural light, sharp focus, realistic detail.' },
  { id: 'cinematic', title: 'Cinematic', stability: 'cinematic', prompt: 'Cinematic still, dramatic lighting, shallow depth of field, film colour grading.' },
  { id: 'digital-art', title: 'Digital art', stability: 'digital-art', prompt: 'Polished digital art, vivid colours, clean detail.' },
  { id: 'illustration', title: 'Illustration', prompt: 'Editorial illustration, flat shapes, limited colour palette, clean lines.' },
  { id: '3d-render', title: '3D render', stability: '3d-model', prompt: '3D render, soft studio lighting, smooth materials.' },
  { id: 'anime', title: 'Anime', stability: 'anime', prompt: 'Anime style, cel shading, expressive line art.' },
  { id: 'watercolor', title: 'Watercolour', prompt: 'Watercolour painting on textured paper, soft washes, visible brush strokes.' },
  { id: 'line-art', title: 'Line art', stability: 'line-art', prompt: 'Minimal black line art on a white background.' },
  { id: 'isometric', title: 'Isometric', stability: 'isometric', prompt: 'Isometric view, clean geometry, soft shadows.' },
  { id: 'pixel-art', title: 'Pixel art', stability: 'pixel-art', prompt: 'Pixel art, limited palette, crisp pixels.' },
]
export const STYLE_IDS = STYLE_PRESETS.map((s) => s.id)
export const styleOf = (id) => STYLE_PRESETS.find((s) => s.id === id) ?? STYLE_PRESETS[0]

/** The prompt sent to a provider that has no native style for `style` (no-op for "none"). */
export function styledPrompt(prompt, style, { native = false } = {}) {
  const s = styleOf(style)
  if (!s.prompt || native) return prompt
  return `${prompt}\n\nStyle: ${s.prompt}`
}

// ------------------------------------------------------------------------------------------------ prices
// Checked against the providers' docs on 2026-11-10. Costs are estimates for the audit log and the usage view; the
// provider's invoice is authoritative. `costPerImageUsd` in the plugin options overrides them.

/** OpenAI GPT Image: USD per output image by model, quality and size class (square, portrait, landscape). */
export const OPENAI_PRICES = {
  'gpt-image-2': { low: [0.006, 0.005, 0.005], medium: [0.053, 0.041, 0.041], high: [0.211, 0.165, 0.165] },
  'gpt-image-1.5': { low: [0.009, 0.013, 0.013], medium: [0.034, 0.05, 0.05], high: [0.133, 0.2, 0.2] },
  'gpt-image-1-mini': { low: [0.005, 0.006, 0.006], medium: [0.011, 0.015, 0.015], high: [0.036, 0.052, 0.052] },
  'gpt-image-1': { low: [0.011, 0.016, 0.016], medium: [0.042, 0.063, 0.063], high: [0.167, 0.25, 0.25] },
}

export function openAiCost(model, quality, size, n) {
  const table = OPENAI_PRICES[model]
  const q = table?.[quality === 'auto' ? 'medium' : quality]
  if (!q) return null
  const [w, h] = String(size).split('x').map(Number)
  const i = !w || !h || w === h ? 0 : h > w ? 1 : 2
  return round(q[i] * n)
}

/** Stability AI: credits per call ($0.01 per credit). */
export const STABILITY_CREDITS = { core: 3, ultra: 8, 'sd3.5-large': 6.5, 'sd3.5-large-turbo': 4, 'sd3.5-medium': 3.5, 'remove-background': 5, outpaint: 4 }
export const stabilityCost = (what, n = 1) => (STABILITY_CREDITS[what] === undefined ? null : round(STABILITY_CREDITS[what] * 0.01 * n))

export const round = (v) => Math.round(v * 10000) / 10000
