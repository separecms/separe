// TES-573: image points (shoppable hotspots). `options.points` on an `image` field lets editors mark places on the
// picture, each linked to a document (a product, a page) or a URL, with an optional label:
//
//   options.points: true                                   points to any document type or URL
//   options.points: { to: [{ type: "product" }], links: false, max: 8, weak: true }
//
// A point is `{ _type: "imagePoint", _key, x, y, ref?: { _type: "reference", _ref }, href?, label? }`. `x` and `y` are
// fractions (0–1) of the original image, before crop and hotspot; a site maps them through the crop it renders
// (separe/image `imagePoints`). Pure: shared by the server, the Studio and the agent actions.

export interface ImagePointsOptions {
  /** Document types a point may reference; empty: any document type of the schema. */
  to: { type: string }[]
  /** Points may link to a URL (`href`) instead of a document. Default true. */
  links: boolean
  /** The most points one image may have; undefined: no limit. */
  max?: number
  /** References are weak (they do not block deleting the target). Default false. */
  weak: boolean
}

export interface ImagePointValue {
  _type?: 'imagePoint'
  _key?: string
  x: number
  y: number
  ref?: { _type: 'reference'; _ref: string; _weak?: boolean }
  href?: string
  label?: string | Record<string, string>
}

export const IMAGE_POINT_KEYS = new Set(['_type', '_key', 'x', 'y', 'ref', 'href', 'label'])
export const IMAGE_POINTS_OPTION_KEYS = new Set(['to', 'links', 'max', 'weak'])

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The image field's points settings (`options.points` or the field-level `points`), or null when points are off. */
export function imagePointsOptions(field: { options?: Record<string, unknown> } | null | undefined): ImagePointsOptions | null {
  const raw = (field as Record<string, unknown> | null | undefined)?.points ?? field?.options?.points
  if (raw === true) return { to: [], links: true, weak: false }
  if (!isRec(raw)) return null
  const to = Array.isArray(raw.to) ? raw.to.filter((t): t is { type: string } => isRec(t) && typeof t.type === 'string') : []
  const max = typeof raw.max === 'number' && Number.isInteger(raw.max) && raw.max > 0 ? raw.max : undefined
  return { to, links: raw.links !== false, ...(max ? { max } : {}), weak: raw.weak === true }
}

/** A coordinate as stored: clamped to 0–1, four decimals (a tenth of a pixel on a 1,000 px image). */
export const pointCoord = (n: number): number => Math.round(Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0.5)) * 10000) / 10000

/** The label of a point in a language: a plain string, else the language's text, else the first one; '' when none. */
export function imagePointLabel(point: { label?: unknown } | null | undefined, lang?: string): string {
  const l = point?.label
  if (typeof l === 'string') return l
  if (!isRec(l)) return ''
  const own = lang ? l[lang] : undefined
  if (typeof own === 'string' && own) return own
  const first = Object.values(l).find((v) => typeof v === 'string' && v)
  return typeof first === 'string' ? first : ''
}
