// TES-543: named image transform presets (settings.media.presets) and the "presets only" policy for public requests
// (settings.media.transforms). A preset is a named list of Sanity image parameters, asked for with `?preset=<name>`:
//
//   settings.media.presets     { "card": "w=800&h=450&fit=crop&auto=format", "thumb": "w=200&h=200&fit=crop" }
//   settings.media.transforms  { "mode": "any" (default) | "presets", "widths": [16, 32, … 3840] }
//
// mode "any": every request may send any parameter (Sanity-compatible), and parameters next to `preset` override it.
// mode "presets": requests without read access to the project (anonymous visitors, the media host, signed URLs) may
// ask only for a preset, plus `w` from `widths` (rounded up to the next one) so next/image srcsets keep working. Signed
// URLs count as public: the signature covers the asset, not the parameters. The Studio (session cookie) and tokens
// with content:read on the dataset keep free parameters. The plain URL, ?original=1 and ?dl serve as before.
import { SepareError } from '../lib/errors.ts'
import { IMAGE_PARAMS, badParam, parseTransform } from './media.ts'
import type { MediaSettings } from './settings.ts'
import { IMAGE_WIDTHS } from '../../sdk/image.js' // TES-707: the width ladder, shared with the SDK

export type TransformMode = 'any' | 'presets'
export interface TransformSettings { mode: TransformMode; widths: number[] }

/**
 * The width ladder (TES-707: IMAGE_WIDTHS of separe/image, next/image's default deviceSizes and imageSizes), so the
 * loader's widths are allowed without configuration.
 */
export const DEFAULT_PRESET_WIDTHS: readonly number[] = IMAGE_WIDTHS
const MAX_PRESETS = 50
const MAX_WIDTHS = 64
export const PRESET_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/
/** Parameters that are never part of a preset (not transforms, or another preset). */
const NOT_IN_PRESET = new Set(['preset', 'exp', 'sig', 'original', 'dl'])
const TRANSFORM_KEYS = new Set<string>(IMAGE_PARAMS)

const HINT = 'settings.media.presets: { "<name>": "<Sanity image parameters>" }, e.g. { "card": "w=800&h=450&fit=crop&auto=format" } (names: a-z, 0-9, - and _, up to 40 characters; null removes one). ' +
  'settings.media.transforms: { mode: "any" | "presets", widths: [whole numbers 1-5000] }. See docs/guides/images-and-media/images.md#named-presets'
const invalid = (path: string, message: string, details: Record<string, unknown> = {}) =>
  new SepareError(400, 'invalid_media_settings', message, { details: { setting: `settings.media.${path}`, ...details }, hint: HINT })

/** A preset value (query string, with or without "?", or an object of parameters) → its canonical query string. */
function presetQuery(name: string, v: unknown): string {
  let q: URLSearchParams
  if (typeof v === 'string') q = new URLSearchParams(v.trim().replace(/^\?/, ''))
  else if (v && typeof v === 'object' && !Array.isArray(v)) q = new URLSearchParams(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, String(x)]))
  else throw invalid(`presets.${name}`, `settings.media.presets.${name} must be image parameters such as "w=800&h=450&fit=crop"`, { value: v })
  const keys = [...q.keys()]
  if (!keys.length) throw invalid(`presets.${name}`, `settings.media.presets.${name} has no image parameters`, { value: v })
  const bad = keys.filter((k) => NOT_IN_PRESET.has(k) || !TRANSFORM_KEYS.has(k))
  if (bad.length) throw invalid(`presets.${name}`, `settings.media.presets.${name}: ${bad.join(', ')} ${bad.length === 1 ? 'is' : 'are'} not an image parameter`, { params: bad, allowed: IMAGE_PARAMS })
  try { parseTransform(q, '') } catch (e) {
    if (e instanceof SepareError) throw invalid(`presets.${name}`, `settings.media.presets.${name}: ${e.message}`, { ...(e.details as Record<string, unknown> | undefined) })
    throw e
  }
  return q.toString().replace(/%2C/gi, ',')
}

/** Validates settings.media.presets (the merged value) and returns the value to store. */
export function normalizePresets(v: unknown): Record<string, string> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw invalid('presets', 'settings.media.presets must be an object of named presets')
  const out: Record<string, string> = {}
  for (const [name, x] of Object.entries(v as Record<string, unknown>)) {
    if (x === null || x === undefined) continue
    if (!PRESET_NAME.test(name)) throw invalid(`presets.${name}`, `"${name}" is not a valid preset name`, { name })
    out[name] = presetQuery(name, x)
  }
  if (Object.keys(out).length > MAX_PRESETS) throw invalid('presets', `At most ${MAX_PRESETS} presets`, { count: Object.keys(out).length })
  return out
}

/** Validates settings.media.transforms and returns the value to store. */
export function normalizeTransforms(v: unknown): Partial<TransformSettings> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw invalid('transforms', 'settings.media.transforms must be an object')
  const out: Partial<TransformSettings> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (x === null || x === undefined) continue
    if (k === 'mode') {
      if (x !== 'any' && x !== 'presets') throw invalid('transforms.mode', 'settings.media.transforms.mode must be "any" or "presets"', { value: x, allowed: ['any', 'presets'] })
      out.mode = x
    } else if (k === 'widths') {
      if (!Array.isArray(x) || !x.length || x.length > MAX_WIDTHS || !x.every((n) => Number.isInteger(n) && n >= 1 && n <= 5000)) {
        throw invalid('transforms.widths', `settings.media.transforms.widths must be 1 to ${MAX_WIDTHS} whole numbers from 1 to 5000`, { value: x })
      }
      out.widths = [...new Set(x as number[])].sort((a, b) => a - b)
    } else throw invalid(`transforms.${k}`, `Unknown setting settings.media.transforms.${k}`, { allowed: ['mode', 'widths'] })
  }
  return out
}

type Maybe = MediaSettings | undefined | null
export const imagePresets = (m: Maybe): Record<string, string> => (m?.presets && typeof m.presets === 'object' ? m.presets : {})
export const transformSettings = (m: Maybe): TransformSettings => ({ mode: m?.transforms?.mode ?? 'any', widths: m?.transforms?.widths?.length ? m.transforms.widths : [...DEFAULT_PRESET_WIDTHS] })

/** The smallest allowed width at least `w` (the largest when `w` is above them all). */
export function snapWidth(w: number, widths: readonly number[]): number {
  return widths.find((x) => x >= w) ?? widths[widths.length - 1]
}

/** `w` replaces the preset's width; when the preset sets both `w` and `h`, `h` keeps the ratio (as separeImageLoader does). */
function setWidth(out: URLSearchParams, w: number) {
  const pw = Number(out.get('w') ?? out.get('width')), ph = Number(out.get('h') ?? out.get('height'))
  out.delete('width')
  if (pw > 0 && ph > 0) { out.delete('height'); out.set('h', String(Math.max(1, Math.round((ph / pw) * w)))) }
  out.set('w', String(w))
}

const presetsOnly = (presets: Record<string, string>, params: string[]) => new SepareError(403, 'image_presets_only', `This project serves public images only through named presets; ${params.join(', ')} ${params.length === 1 ? 'is' : 'are'} not allowed here`, {
  details: { params, presets: Object.keys(presets) },
  hint: Object.keys(presets).length
    ? `Use ?preset=<name> (${Object.keys(presets).join(', ')}), optionally with w for responsive widths. Signed-in Studio users and tokens with content:read keep every parameter; an admin can allow them for everyone with settings.media.transforms.mode "any" (Settings › Media › Image presets)`
    : 'The project has no presets yet: an admin adds them in Settings › Media › Image presets (settings.media.presets), or allows every parameter with settings.media.transforms.mode "any"',
})

/**
 * TES-543: the image parameters a request stands for. Without `preset` they are the request's own (refused with
 * 403 image_presets_only when the project serves presets only and `free` is false). With `preset` they are the
 * preset's; `free` requests may override any of them, others only `w` (rounded up to settings.media.transforms.widths).
 * An unknown preset is 400 unknown_image_preset.
 */
export function resolveImageQuery(q: URLSearchParams, m: Maybe, opts: { free: boolean | (() => boolean) }): URLSearchParams {
  const name = q.get('preset')
  const presets = imagePresets(m)
  const t = transformSettings(m)
  // `free` may be a function: the access check runs only in a presets-only project (not for every Studio thumbnail).
  const free = t.mode === 'any' || (typeof opts.free === 'function' ? opts.free() : opts.free)
  const asked = [...new Set([...q.keys()].filter((k) => TRANSFORM_KEYS.has(k)))]
  if (name === null) {
    if (!free && asked.length) throw presetsOnly(presets, asked)
    return q
  }
  const def = Object.hasOwn(presets, name) ? presets[name] : undefined
  if (def === undefined) {
    const names = Object.keys(presets)
    throw new SepareError(400, 'unknown_image_preset', `No image preset named "${name}"`, {
      details: { preset: name, presets: names },
      hint: names.length ? `Presets of this project: ${names.join(', ')} (settings.media.presets)` : 'The project has no presets yet: add them in Settings › Media › Image presets (settings.media.presets)',
    })
  }
  const out = new URLSearchParams(def)
  if (free) {
    for (const k of asked) {
      if (k === 'w' || k === 'width') {
        const w = Number(q.get(k))
        if (!(w > 0) || !Number.isFinite(w)) throw badParam(k, q.get(k)!, `${k} must be a number, got "${q.get(k)}"`)
        if (!asked.includes('h') && !asked.includes('height')) { setWidth(out, Math.round(w)); continue }
      }
      out.set(k === 'width' ? 'w' : k === 'height' ? 'h' : k, q.get(k)!)
      if (k === 'width') out.delete('width')
      if (k === 'height') out.delete('height')
    }
    return out
  }
  const extra = asked.filter((k) => k !== 'w' && k !== 'width')
  if (extra.length) throw presetsOnly(presets, extra)
  const raw = q.get('w') ?? q.get('width')
  if (raw !== null) {
    const w = Number(raw)
    if (!(w > 0) || !Number.isFinite(w)) throw badParam('w', raw, `w must be a number, got "${raw}"`)
    setWidth(out, snapWidth(Math.round(w), t.widths))
  }
  return out
}

/** Absolute URLs of the project's presets for one image URL (the asset detail, get_asset). */
export function presetUrls(url: string, m: Maybe): Record<string, string> {
  return Object.fromEntries(Object.keys(imagePresets(m)).map((n) => [n, `${url}?preset=${encodeURIComponent(n)}`]))
}
