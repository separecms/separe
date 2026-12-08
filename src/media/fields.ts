// WS-P (TES-225): the editable metadata of asset documents, normalized the same way for the HTTP API, MCP tools and
// plain mutations on asset ids (ContentService calls normalizeAssetFields for asset documents).
import { SepareError } from '../lib/errors.ts'
import { LOCALE_ID } from '../lib/names.ts'
import type { Obj } from '../lib/json.ts'

/** TES-546: the shape of a media folder id (newId('fld')). */
export const FOLDER_ID = /^fld_[0-9a-z]{1,40}$/

/** Editable fields and their limits. altTextI18n holds alt text in the project's other locales ({ de: "…" }). */
const ASSET_FIELD_LIMITS = { title: 300, altText: 1000, description: 5000, creditLine: 500, license: 300, tag: 64, tags: 50, prompt: 4000 } as const

const bad = (field: string, message: string) => new SepareError(400, 'invalid_asset_field', `${field}: ${message}`, {
  details: { field }, hint: 'Editable asset fields: title, altText, altTextI18n ({ "<locale>": "…" }), description, tags (strings), creditLine, source ({ name, url, id, prompt, model }), license, and for images hotspot ({ x, y, width, height }) and crop ({ top, bottom, left, right }), fractions 0–1',
})

function str(field: string, v: unknown, max: number): string {
  if (v == null) return ''
  if (typeof v !== 'string') throw bad(field, 'must be a string')
  const s = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim()
  if (s.length > max) throw bad(field, `at most ${max} characters`)
  return s
}

/** Validate and clean the editable fields present in `input` (others are returned unchanged). */
export function normalizeAssetFields(input: Obj): Obj {
  const out: Obj = { ...input }
  for (const k of ['title', 'altText', 'description', 'creditLine', 'license'] as const) if (k in out) out[k] = str(k, out[k], ASSET_FIELD_LIMITS[k])
  if ('tags' in out) {
    const tags = out.tags == null ? [] : out.tags
    if (!Array.isArray(tags)) throw bad('tags', 'must be an array of strings')
    const clean: string[] = []
    for (const t of tags) {
      const s = str('tags', t, ASSET_FIELD_LIMITS.tag)
      if (s && !clean.some((c) => c.toLowerCase() === s.toLowerCase())) clean.push(s)
    }
    if (clean.length > ASSET_FIELD_LIMITS.tags) throw bad('tags', `at most ${ASSET_FIELD_LIMITS.tags} tags`)
    out.tags = clean
  }
  if ('altTextI18n' in out) {
    const v = out.altTextI18n ?? {}
    if (typeof v !== 'object' || Array.isArray(v)) throw bad('altTextI18n', 'must be an object of locale → text')
    const clean: Obj = {}
    for (const [locale, text] of Object.entries(v as Obj)) {
      if (!LOCALE_ID.test(locale)) throw bad('altTextI18n', `invalid locale "${locale}"`)
      const s = str(`altTextI18n.${locale}`, text, ASSET_FIELD_LIMITS.altText)
      if (s) clean[locale] = s
    }
    out.altTextI18n = clean
  }
  if ('source' in out) {
    const v = out.source
    if (v == null || v === '') out.source = null
    else {
      if (typeof v !== 'object' || Array.isArray(v)) throw bad('source', 'must be an object { name, url, id }')
      const s = v as Obj
      const url = str('source.url', s.url, 2000)
      if (url && !/^https?:\/\//i.test(url)) throw bad('source.url', 'must be an http(s) URL')
      const clean: Obj = {}
      const name = str('source.name', s.name, 200), id = str('source.id', s.id, 200)
      // 0.18 (H): AI-generated assets also record the prompt and the model (plugins/ai-assets).
      const prompt = str('source.prompt', s.prompt, ASSET_FIELD_LIMITS.prompt), model = str('source.model', s.model, 200)
      if (name) clean.name = name
      if (url) clean.url = url
      if (id) clean.id = id
      if (prompt) clean.prompt = prompt
      if (model) clean.model = model
      out.source = Object.keys(clean).length ? clean : null
    }
  }
  // TES-230: default hotspot and crop of an image (fractions of the image, like an image field's own values).
  if ('hotspot' in out) out.hotspot = out.hotspot == null ? null : hotspot(out.hotspot)
  if ('crop' in out) out.crop = out.crop == null ? null : crop(out.crop)
  // TES-546: the folder id (src/media/folders.ts checks that it exists when assets are moved); empty = the top level.
  if ('folder' in out) {
    if (out.folder == null || out.folder === '') delete out.folder
    else if (typeof out.folder !== 'string' || !FOLDER_ID.test(out.folder)) throw bad('folder', 'must be a folder id (fld_…); move assets with the bulk update (POST /assets/<dataset>/bulk { action: "update", ids, folder }) or update_assets { ids, folder }')
  }
  return out
}

const frac = (field: string, v: unknown, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad(field, `must be a number from ${min} to ${max}`)
  return Math.round(v * 10000) / 10000
}

/** `{ x, y, width, height }`: the focal point (centre) and the size of the area to keep visible. */
export function hotspot(v: unknown): Obj {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('hotspot', 'must be an object { x, y, width, height }')
  const h = v as Obj
  return { x: frac('hotspot.x', h.x, 0, 1), y: frac('hotspot.y', h.y, 0, 1), width: frac('hotspot.width', h.width ?? 1, 0.0001, 1), height: frac('hotspot.height', h.height ?? 1, 0.0001, 1) }
}

/** `{ top, bottom, left, right }`: how much to cut from each side; the remaining area must not be empty. */
export function crop(v: unknown): Obj {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('crop', 'must be an object { top, bottom, left, right }')
  const c = v as Obj
  const out = { top: frac('crop.top', c.top ?? 0, 0, 1), bottom: frac('crop.bottom', c.bottom ?? 0, 0, 1), left: frac('crop.left', c.left ?? 0, 0, 1), right: frac('crop.right', c.right ?? 0, 0, 1) }
  if (out.top + out.bottom >= 1 || out.left + out.right >= 1) throw bad('crop', 'top + bottom and left + right must each be less than 1')
  return out
}
