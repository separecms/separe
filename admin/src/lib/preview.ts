// GROQ-lite projections built from a type's preview.select, with fallbacks.
import type { PreviewSelect, TypeDef } from './types'
import { featuredImageField, isObj } from './schema'
import { bylineSubtitleExpr } from './byline'

/** Field names that hold a document's title when its type names none (preview.select.title). */
export const TITLE_FIELDS = ['title', 'name', 'label', 'heading', 'siteName', 'headline']

export function previewExprs(type?: TypeDef) {
  const sel: PreviewSelect = type?.preview?.select ?? {}
  const fields = type?.fields ?? []
  const has = (n: string) => fields.some((f) => f.name === n)
  let title = sel.title
  if (!title) {
    const tf = TITLE_FIELDS.find(has) ?? fields.find((f) => f.type === 'string')?.name
    title = tf ? `separe::locale(${tf}, $lang)` : '_id'
  }
  // 0.43 (TES-413): the featured image is the document's media unless preview.select.media says otherwise.
  const media = sel.media || featuredImageField(type)?.name || fields.find((f) => f.type === 'image')?.name
  // TES-569: a second line that names a byline field reads "Ada Lovelace and 2 others".
  const subtitle = sel.subtitle && fields.some((f) => f.name === sel.subtitle && f.type === 'byline') ? bylineSubtitleExpr(sel.subtitle) : sel.subtitle
  return { title, subtitle, media }
}
export function previewProjection(type: TypeDef | undefined, extra = '') {
  const e = previewExprs(type)
  const parts = ['_id', '_type', '_updatedAt', '_createdAt', `"title": ${e.title}`]
  if (e.subtitle) parts.push(`"subtitle": ${e.subtitle}`)
  if (e.media) parts.push(`"media": ${e.media}`)
  if (extra) parts.push(extra)
  return `{${parts.join(', ')}}`
}
export const SAFE_PROJECTION = '{_id, _type, _updatedAt, _createdAt, "title": coalesce(separe::locale(title, $lang), separe::locale(name, $lang), _id)}'

export function titleSelectExpr(types: TypeDef[]) {
  const arms = types.map((t) => `_type == ${JSON.stringify(t.name)} => (${previewExprs(t).title})`)
  return arms.length ? `select(${arms.join(', ')}, _id)` : '_id'
}
export function mediaSelectExpr(types: TypeDef[]) {
  const arms = types.map((t) => [t, previewExprs(t).media] as const).filter(([, m]) => m).map(([t, m]) => `_type == ${JSON.stringify(t.name)} => (${m})`)
  return arms.length ? `select(${arms.join(', ')}, null)` : 'null'
}

export function display(v: unknown, locale?: string): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) {
    if (v.some((b) => b?._type === 'block')) return v.filter((b) => b?._type === 'block').map((b) => (b.children ?? []).map((s: any) => s.text).join('')).join(' ')
    return v.map((x) => display(x, locale)).filter(Boolean).join(', ')
  }
  if (isObj(v)) {
    if (v._type === 'slug') return v.current ?? ''
    if (locale && v[locale] !== undefined) return display(v[locale], locale)
    const first = Object.values(v).find((x) => typeof x === 'string')
    return (first as string) ?? ''
  }
  return ''
}
export function mediaRef(v: unknown): { ref?: string; url?: string } | null {
  if (!v) return null
  if (typeof v === 'string') return /^(private-)?image-/.test(v) ? { ref: v } : { url: v } // TES-452: private refs too
  if (isObj(v) && v.asset?._ref) return { ref: v.asset._ref }
  if (isObj(v) && typeof v.url === 'string') return { url: v.url }
  return null
}
