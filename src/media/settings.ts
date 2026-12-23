// QQ: project media settings (settings.media), one validator and one reader for every path (PATCH /v1/projects/:pid,
// MCP update_settings, archive import, snapshot restore). Settings › Media in the Studio edits them.
//
//   metadata            'strip' (default) | 'keepCredit' | 'keep'   what stays in uploaded originals (src/media/strip.ts)
//   creditFromMetadata  true (default)        fill empty credit line, license and description from the file's tags
//   maxImageMb, maxFileMb                     per-project upload limits, capped by SEPARE_MAX_IMAGE_MB / SEPARE_MAX_FILE_MB
//   altText             'optional' | 'warn' (default) | 'required'   missing alt text on image fields
//   inlinePdf           false (default)       PDFs open inline when linked from other sites
//   delivery            { optimize: true, maxDimension: 2560, quality: 80 }   plain image URLs serve an optimized rendition
//   upload              { resize: true, maxDimension: 4096 }   large raster uploads are stored downscaled
//   presets             { card: "w=800&h=450&fit=crop" }       TES-543: named transforms, ?preset=card (src/media/presets.ts)
//   transforms          { mode: "any" | "presets", widths }    TES-543: "presets" = public requests may use presets only
//   warm                { enabled: true, maxWidth: 3840, qualities: [], aspectRatios: [] }   TES-707: make the sizes websites
//                                                         ask for ahead of the first visitor (qualities: other `q` values
//                                                         the site uses; aspectRatios: "16:9" shapes it asks for with w and h)
//   aiTags              { onUpload: "off", max: 8, perDay: 200 }   TES-549: AI tags for new images: "suggest" waits for an
//                                                         editor, "apply" adds them (src/media/ai-tags.ts); perDay 0: no limit
//
import type { Visibility } from '../forms/types.ts'
import { SepareError } from '../lib/errors.ts'
import { normalizePresets, normalizeTransforms, type TransformSettings } from './presets.ts' // TES-543

export type MetadataMode = 'strip' | 'keepCredit' | 'keep'
export type AltTextPolicy = 'optional' | 'warn' | 'required'
export interface DeliverySettings { optimize: boolean; maxDimension: number; quality: number }
interface UploadSettings { resize: boolean; maxDimension: number }
/** TES-707: sizes made ahead of the first visitor (src/media/warm.ts). */
export interface WarmSettings {
  enabled: boolean; maxWidth: number
  /** Other quality values (1-100) the site's images use besides the default 75, e.g. Next.js `images.qualities`. */
  qualities: number[]
  /** Shapes the site asks for with width and height (`"16:9"`): the ladder is made again in each, cut around the hotspot. */
  aspectRatios: string[]
}
/** TES-549: AI tags (src/media/ai-tags.ts). */
export interface AiTagSettings { onUpload: 'off' | 'suggest' | 'apply'; max: number; perDay: number }
export interface MediaSettings {
  metadata?: MetadataMode; creditFromMetadata?: boolean; maxImageMb?: number; maxFileMb?: number; altText?: AltTextPolicy; inlinePdf?: boolean
  /** TES-982: the state of files uploaded outside private folders (default public). */
  newFiles?: Visibility
  delivery?: Partial<DeliverySettings>; upload?: Partial<UploadSettings>
  /** TES-543: named transforms (name → Sanity image parameters as a query string). */
  presets?: Record<string, string>
  /** TES-543: which parameters public requests may use. */
  transforms?: Partial<TransformSettings>
  /** TES-707: make image sizes on upload and publish, before the first visitor asks. */
  warm?: Partial<WarmSettings>
  /** TES-549: AI tags for images; `max` also counts for the tags a person or agent asks for. */
  aiTags?: Partial<AiTagSettings>
}

const METADATA_MODES: readonly MetadataMode[] = ['strip', 'keepCredit', 'keep']
const ALT_TEXT_POLICIES: readonly AltTextPolicy[] = ['optional', 'warn', 'required']
export const DELIVERY_DEFAULTS: DeliverySettings = Object.freeze({ optimize: true, maxDimension: 2560, quality: 80 })
export const UPLOAD_DEFAULTS: UploadSettings = Object.freeze({ resize: true, maxDimension: 4096 })
export const WARM_DEFAULTS: WarmSettings = Object.freeze({ enabled: true, maxWidth: 3840, qualities: [], aspectRatios: [] })
export const AI_TAG_DEFAULTS: AiTagSettings = Object.freeze({ onUpload: 'off', max: 8, perDay: 200 })
const AI_TAG_MODES: readonly AiTagSettings['onUpload'][] = ['off', 'suggest', 'apply']
/** TES-707: at most this many extra qualities and aspect ratios (each one multiplies the sizes made of every image). */
export const WARM_MAX_EXTRA = 4
const ASPECT_RATIO = /^([1-9]\d{0,4}):([1-9]\d{0,4})$/
/** Allowed ranges (inclusive). */
const MEDIA_LIMITS = {
  delivery: { maxDimension: [256, 8192], quality: [1, 100] }, upload: { maxDimension: [1024, 10000] }, warm: { maxWidth: [256, 5000] }, aiTags: { max: [1, 15], perDay: [0, 100000] }, maxImageMb: [1, 10000], maxFileMb: [1, 100000],
} as const

type Maybe = MediaSettings | undefined | null
const defined = <T extends object>(o: T | undefined | null): Partial<T> => Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined && v !== null)) as Partial<T>

export const metadataMode = (m: Maybe): MetadataMode => m?.metadata ?? 'strip'
export const creditFromMetadata = (m: Maybe): boolean => m?.creditFromMetadata !== false
export const altTextPolicy = (m: Maybe): AltTextPolicy => m?.altText ?? 'warn'
export const newFileVisibility = (m: Maybe): Visibility => m?.newFiles ?? 'public' // TES-982
export const deliverySettings = (m: Maybe): DeliverySettings => ({ ...DELIVERY_DEFAULTS, ...defined(m?.delivery) })
export const uploadSettings = (m: Maybe): UploadSettings => ({ ...UPLOAD_DEFAULTS, ...defined(m?.upload) })
export const warmSettings = (m: Maybe): WarmSettings => ({ ...WARM_DEFAULTS, ...defined(m?.warm) })
export const aiTagSettings = (m: Maybe): AiTagSettings => ({ ...AI_TAG_DEFAULTS, ...defined(m?.aiTags) })
/** The `resize` option of ingest(): the long-edge limit, or false when resizing is off. */
function uploadResize(m: Maybe): { maxDimension: number } | false {
  const u = uploadSettings(m)
  return u.resize ? { maxDimension: u.maxDimension } : false
}
/** ingest() options that come from the project's settings (every upload path uses the same ones). */
export function ingestSettings(m: Maybe) {
  return { metadata: metadataMode(m), creditFromMetadata: creditFromMetadata(m), resize: uploadResize(m) }
}

/**
 * The upload limit of a project in bytes: settings.media.maxImageMb / maxFileMb, never above the instance limit.
 * `hint` names the setting that decides, for the 413 too_large error.
 */
export function uploadLimit(m: Maybe, kind: 'image' | 'file', instanceBytes: number): { bytes: number; hint: string } {
  const key = kind === 'image' ? 'maxImageMb' : 'maxFileMb'
  const env = kind === 'image' ? 'SEPARE_MAX_IMAGE_MB' : 'SEPARE_MAX_FILE_MB'
  const mb = m?.[key]
  const instanceMb = Math.round(instanceBytes / 1048576)
  if (typeof mb === 'number' && mb * 1048576 < instanceBytes) {
    return { bytes: mb * 1048576, hint: `This project accepts ${kind}s up to ${mb} MB (settings.media.${key}; the server allows up to ${instanceMb} MB with ${env}). Make the file smaller or raise the limit in Settings › Media › Advanced.` }
  }
  return { bytes: instanceBytes, hint: `The server accepts ${kind}s up to ${instanceMb} MB (${env}). Make the file smaller, or ask the server admin to raise ${env}.` }
}

const HINT = 'settings.media: { metadata: "strip" | "keepCredit" | "keep", creditFromMetadata: boolean, maxImageMb, maxFileMb: whole MB (capped by the server limits), ' +
  'altText: "optional" | "warn" | "required", inlinePdf: boolean, newFiles: "public" | "private", delivery: { optimize: boolean, maxDimension: 256-8192, quality: 1-100 }, upload: { resize: boolean, maxDimension: 1024-10000 }, ' +
  'presets: { "<name>": "w=800&h=450&fit=crop" }, transforms: { mode: "any" | "presets", widths: [1-5000] }, warm: { enabled: boolean, maxWidth: 256-5000, qualities: [1-100] (at most 4), aspectRatios: ["16:9"] (at most 4) }, aiTags: { onUpload: "off" | "suggest" | "apply", max: 1-15, perDay: 0-100000 (0 = no limit) } }. ' +
  'See docs/reference/configuration.md#media-settings'
const invalid = (path: string, message: string, details: Record<string, unknown> = {}) =>
  new SepareError(400, 'invalid_media_settings', message, { details: { setting: `settings.media.${path}`, ...details }, hint: HINT })

const KEYS = ['metadata', 'creditFromMetadata', 'maxImageMb', 'maxFileMb', 'altText', 'inlinePdf', 'newFiles', 'delivery', 'upload', 'presets', 'transforms', 'warm', 'aiTags']

function int(path: string, x: unknown, [min, max]: readonly [number, number]) {
  if (typeof x !== 'number' || !Number.isInteger(x) || x < min || x > max) throw invalid(path, `settings.media.${path} must be a whole number from ${min} to ${max}`, { value: x, min, max })
}
function bool(path: string, x: unknown) {
  if (typeof x !== 'boolean') throw invalid(path, `settings.media.${path} must be true or false`, { value: x })
}

function group(key: 'delivery' | 'upload' | 'warm' | 'aiTags', v: unknown): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw invalid(key, `settings.media.${key} must be an object`)
  const flag = key === 'delivery' ? 'optimize' : key === 'warm' ? 'enabled' : key === 'aiTags' ? 'onUpload' : 'resize'
  const ranges: Record<string, readonly [number, number]> = MEDIA_LIMITS[key]
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v)) {
    if (x === null || x === undefined) continue
    if (key === 'warm' && (k === 'qualities' || k === 'aspectRatios')) { out[k] = warmList(k, x); continue }
    if (k === 'onUpload') { if (!AI_TAG_MODES.includes(x as AiTagSettings['onUpload'])) throw invalid('aiTags.onUpload', `settings.media.aiTags.onUpload must be one of ${AI_TAG_MODES.join(', ')}`, { value: x, allowed: AI_TAG_MODES }) }
    else if (k === flag) bool(`${key}.${k}`, x)
    else if (ranges[k]) int(`${key}.${k}`, x, ranges[k])
    else throw invalid(`${key}.${k}`, `Unknown setting settings.media.${key}.${k}`, { allowed: [flag, ...Object.keys(ranges), ...(key === 'warm' ? ['qualities', 'aspectRatios'] : [])] })
    out[k] = x
  }
  return out
}

/** TES-707: settings.media.warm.qualities (whole numbers 1-100) or aspectRatios ("16:9"), unique, at most WARM_MAX_EXTRA. */
function warmList(k: 'qualities' | 'aspectRatios', x: unknown): number[] | string[] {
  const path = `warm.${k}`
  if (!Array.isArray(x)) throw invalid(path, `settings.media.${path} must be a list`, { value: x })
  if (x.length > WARM_MAX_EXTRA) throw invalid(path, `settings.media.${path} takes at most ${WARM_MAX_EXTRA} values: each one adds a full set of sizes to every image`, { count: x.length, max: WARM_MAX_EXTRA })
  if (k === 'qualities') {
    for (const q of x) int(path, q, [1, 100])
    return [...new Set(x as number[])]
  }
  for (const r of x) {
    if (typeof r !== 'string' || !ASPECT_RATIO.test(r.trim())) throw invalid(path, `settings.media.${path} takes ratios such as "16:9" or "1200:630" (width:height, whole numbers), got ${JSON.stringify(r)}`, { value: r })
  }
  return [...new Set((x as string[]).map((r) => r.trim()))]
}

/**
 * Validates settings.media (400 invalid_media_settings with a hint) and returns the value to store. `v` is the merged
 * value.
 */
export function normalizeMediaSettings(v: unknown): MediaSettings | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'object' || Array.isArray(v)) throw invalid('', 'settings.media must be an object')
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!KEYS.includes(k)) throw invalid(k, `Unknown setting settings.media.${k}`, { allowed: KEYS })
    if (x === null || x === undefined) continue
    switch (k) {
      case 'metadata': if (!METADATA_MODES.includes(x as MetadataMode)) throw invalid(k, `settings.media.metadata must be one of ${METADATA_MODES.join(', ')}`, { value: x, allowed: METADATA_MODES }); break
      case 'altText': if (!ALT_TEXT_POLICIES.includes(x as AltTextPolicy)) throw invalid(k, `settings.media.altText must be one of ${ALT_TEXT_POLICIES.join(', ')}`, { value: x, allowed: ALT_TEXT_POLICIES }); break
      case 'newFiles': if (x !== 'public' && x !== 'private') throw invalid(k, 'settings.media.newFiles must be "public" or "private"', { value: x, allowed: ['public', 'private'] }); break
      case 'maxImageMb': case 'maxFileMb': int(k, x, MEDIA_LIMITS[k]); break
      case 'delivery': case 'upload': case 'warm': case 'aiTags': out[k] = group(k, x); continue
      case 'presets': out[k] = normalizePresets(x); continue // TES-543
      case 'transforms': out[k] = normalizeTransforms(x); continue
      default: bool(k, x)
    }
    out[k] = x
  }
  return out as MediaSettings
}
