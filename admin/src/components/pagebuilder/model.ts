// WS-G page builder: pure helpers shared by the section picker and the item cards.
// Mirrors src/schema/pagebuilder.ts on the server (keep the rules in sync).
import type { FieldDef, MemberDef, MemberPreset, MemberVariant, SchemaDef } from '@/lib/types'
import { assetUrl, clone, sentenceCase, isObj, kindOf, memberTitle, memberTypeName, newMemberValue, resolveFields, studioAssetUrl, withQuery } from '@/lib/schema'
import { newKey } from '@/lib/pt'
import { VARIANT_FIELD, currentVariant as variantOf, effectiveMember, memberVariants as variantsOf, usesPresentation } from './inherit'

// 0.17: a section's layout variant is its own string field named `variant` with an `options.list` (nothing is injected).
// 2026-11-22: a member that lists a named object type (a plugin's section) inherits its picker metadata (inherit.ts).
export { VARIANT_FIELD, effectiveMember }

export const memberVariants = (m?: MemberDef, schema?: SchemaDef): MemberVariant[] => variantsOf(m, schema)
export const hasVariants = (m?: MemberDef, schema?: SchemaDef) => memberVariants(m, schema).length > 0
export const variantTitle = (v: MemberVariant) => v.title || sentenceCase(v.value)
/** The item's variant: its own value, else the field's initial value, else the first one. */
export const currentVariant = (m: MemberDef | undefined, item: any, schema?: SchemaDef) => variantOf(m, item, schema)

/** Page-builder arrays get visibility controls (eye, schedule). Opt in/out with `options.visibility`. */
export function isPageBuilderArray(field: Pick<FieldDef, 'type' | 'of' | 'options'>, schema?: SchemaDef): boolean {
  if (field.options?.visibility === false) return false
  if (field.options?.visibility === true) return true
  return (field.of ?? []).some((m) => usesPresentation(m, schema))
}
/** "Add item" opens the visual picker when any member has presentation metadata or there are many members. */
export const wantsPicker = (members: MemberDef[], schema?: SchemaDef) => members.length > 6 || members.some((m) => usesPresentation(m, schema))

// ---------------------------------------------------------------- preview images

/**
 * Resolve a preview image reference (URL, `/images/...` path or image asset id) to an <img> src.
 * Separe image paths get a resize transform so the picker never downloads full-size PNGs.
 */
export function previewSrc(image: string | undefined, pid: string, ds: string, width = 640): string | undefined {
  if (!image) return undefined
  let url = image
  if (/^image-[a-f0-9]{40}-\d+x\d+-[a-z0-9]+$/.test(image)) url = assetUrl(image, pid, ds)
  if (!url) return undefined
  url = studioAssetUrl(url) // TES-543: from the CMS origin, never with free parameters on the media host
  const ours = url.startsWith('/images/') || (typeof location !== 'undefined' && url.startsWith(`${location.origin}/images/`))
  if (ours && !/\.svg($|\?)/.test(url) && !/[?&](w|h|fit)=/.test(url)) return withQuery(url, `w=${width}&h=${Math.round(width / 1.6)}&fit=crop&auto=format`)
  return url
}

// ---------------------------------------------------------------- visibility

export type VisibilityState = 'visible' | 'hidden' | 'scheduled' | 'live' | 'expired'

/** Like the server's visibilityState, plus "live" for items that have a window and are inside it. */
export function visibilityOf(item: any, now = Date.now()): VisibilityState {
  if (!isObj(item)) return 'visible'
  if (item._hidden === true) return 'hidden'
  const from = item._visibleFrom ? Date.parse(item._visibleFrom) : NaN
  const until = item._visibleUntil ? Date.parse(item._visibleUntil) : NaN
  if (!Number.isNaN(from) && now < from) return 'scheduled'
  if (!Number.isNaN(until) && now >= until) return 'expired'
  if (!Number.isNaN(from) || !Number.isNaN(until)) return 'live'
  return 'visible'
}

/** Set or clear visibility keys immutably (undefined removes the key). */
export function withVisibility(item: any, patch: { _hidden?: boolean; _visibleFrom?: string; _visibleUntil?: string }) {
  const next = { ...item }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === false || v === '') delete next[k]
    else next[k] = v
  }
  return next
}

// ---------------------------------------------------------------- inserting

/** Every object nested in arrays gets a fresh _key (duplicate / paste / presets). */
export function reKeyDeep(v: any): any {
  if (Array.isArray(v)) return v.map((x) => (isObj(x) ? { ...reKeyDeep(x), _key: newKey() } : reKeyDeep(x)))
  if (isObj(v)) { const o: Record<string, any> = {}; for (const [k, x] of Object.entries(v)) o[k] = reKeyDeep(x); return o }
  return v
}

export interface PickChoice { member: MemberDef; variant?: MemberVariant; preset?: MemberPreset }

/** A new array item for a picker choice: blank, with a variant, or pre-filled from a preset. */
export function newItemFor(choice: PickChoice, schema: SchemaDef | undefined): Record<string, any> {
  const base = newMemberValue(choice.member, schema, newKey())
  const preset = choice.preset ? reKeyDeep(clone(choice.preset.value)) : {}
  const variant = choice.variant?.value ?? preset[VARIANT_FIELD] ?? currentVariant(choice.member, {}, schema)?.value
  return { ...preset, ...base, ...(variant ? { [VARIANT_FIELD]: variant } : {}) }
}

// ---------------------------------------------------------------- picker entries

export interface PickerEntry {
  id: string
  member: MemberDef
  title: string
  description: string
  category: string
  image?: string
  variants: MemberVariant[]
  presets: MemberPreset[]
  /** Lower-cased text the search matches against. */
  haystack: string
}

export const OTHER_CATEGORY = 'Other'

export function pickerEntries(members: MemberDef[], schema: SchemaDef | undefined): PickerEntry[] {
  return members.map((own, i) => {
    const m = effectiveMember(own, schema)
    const title = memberTitle(m, schema)
    const description = m.preview?.description || m.description || namedTypeDescription(m, schema) || autoDescription(m, schema)
    const variants = memberVariants(m, schema)
    const presets = m.presets ?? []
    const category = m.preview?.category?.trim() || OTHER_CATEGORY
    return {
      id: `${memberTypeName(m)}-${i}`, member: m, title, description, category,
      image: m.preview?.image ?? variants.find((v) => v.image)?.image,
      variants, presets,
      haystack: [title, memberTypeName(m), description, category, ...variants.flatMap((v) => [v.value, v.title, v.description]), ...presets.flatMap((p) => [p.title, p.description])]
        .filter(Boolean).join(' ').toLowerCase(),
    }
  })
}

const namedTypeDescription = (m: MemberDef, schema: SchemaDef | undefined) => (m.type !== 'object' ? schema?.types?.find((t) => t.name === m.type)?.description : undefined)

function autoDescription(m: MemberDef, schema: SchemaDef | undefined) {
  const k = kindOf(m, schema)
  if (k === 'reference') return `Link to ${(m.to ?? []).map((t) => t.type).join(', ')}`
  if (k === 'image') return 'An image'
  const fields = resolveFields(m, schema)
  return fields.length ? fields.slice(0, 4).map((f) => f.title ?? sentenceCase(f.name)).join(', ') : ''
}

/** Categories in first-seen order; "Other" last. */
export function categoriesOf(entries: PickerEntry[]): string[] {
  const seen: string[] = []
  for (const e of entries) if (!seen.includes(e.category)) seen.push(e.category)
  return [...seen.filter((c) => c !== OTHER_CATEGORY), ...(seen.includes(OTHER_CATEGORY) ? [OTHER_CATEGORY] : [])]
}

// ---------------------------------------------------------------- clipboard

let memoryClipboard = ''

/** Copy items as plain JSON (works across documents and tabs; the in-memory copy covers insecure origins). */
export async function copyItems(items: any[]): Promise<void> {
  const text = JSON.stringify(items.length === 1 ? items[0] : items, null, 2)
  memoryClipboard = text
  try { await navigator.clipboard.writeText(text) } catch { /* in-memory fallback */ }
}

export async function readClipboard(): Promise<string> {
  try { const t = await navigator.clipboard.readText(); if (t) return t } catch { /* permission denied or unavailable */ }
  return memoryClipboard
}
export const rememberClipboard = (text: string) => { memoryClipboard = text }

/** Parse clipboard text into items allowed by `members`. Returns the accepted items and the rejected _types. */
export function parseItems(text: string, members: MemberDef[], schema: SchemaDef | undefined): { items: any[]; rejected: string[]; error?: string } {
  let data: unknown
  try { data = JSON.parse(text) } catch { return { items: [], rejected: [], error: 'The clipboard does not contain JSON.' } }
  const list = Array.isArray(data) ? data : [data]
  const items: any[] = []
  const rejected: string[] = []
  for (const el of list) {
    if (!isObj(el)) { rejected.push(typeof el); continue }
    const t = String(el._type ?? '')
    const ok = members.some((m) => memberTypeName(m) === t || (t === 'reference' && kindOf(m, schema) === 'reference') || ((t === 'image' || t === 'file') && kindOf(m, schema) === t))
    if (ok) items.push({ ...reKeyDeep(el), _key: newKey() })
    else rejected.push(t || 'object without _type')
  }
  return { items, rejected }
}
