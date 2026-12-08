// Modular page builder (WS-G, internal/ARCHITECTURE.md §18.1): Sanity's array of named object types, plus section
// previews and presets on array members and per-item visibility (`_hidden`, `_visibleFrom`, `_visibleUntil`).
// 0.17: a layout variant is an ordinary field the member declares (a string with options.list, e.g. `variant`); its list
// items may carry `image` and `description` for the Studio's visual picker. Nothing is injected.
// Everything here is pure and shared by meta-validation, document validation, normalization, diff, typegen
// and the agent digest, so the rules live in one place.
import type { FieldDef, MemberDef, MemberPreset, MemberPreview, SchemaDefinition, TypeDef } from './types.ts'
import { stableStringify } from '../lib/json.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { parseDate } from './fields/shared/values.ts' // TES-613

/** System keys an array item may carry to control its visibility. */
export const VISIBILITY_KEYS = ['_hidden', '_visibleFrom', '_visibleUntil'] as const
const PREVIEW_KEYS = new Set(['image', 'description', 'category', 'select'])
const PRESET_KEYS = new Set(['title', 'value', 'description', 'image'])

/** The schema's types, by name or as a list (for members that reference a named object type). */
export type TypeLookup = ReadonlyMap<string, TypeDef> | readonly TypeDef[] | undefined

const findType = (types: TypeLookup, name: string): TypeDef | undefined =>
  !types ? undefined : Array.isArray(types) ? (types as TypeDef[]).find((t) => t?.name === name) : (types as ReadonlyMap<string, TypeDef>).get(name)

/**
 * 2026-11-22: a member that references a named object type (`{ type: 'pricingTable' }`) inherits the type's own
 * page-builder presentation: `preview.image`, `preview.description`, `preview.category` and `presets`. This is how a
 * plugin's `schemaTypes` (or a project's reusable object type) brings its picker thumbnail, category and presets to
 * every field that lists it. The member's own keys win, key by key for the preview and as a whole for presets.
 */
export function effectiveMember(m: MemberDef, types: TypeLookup): MemberDef {
  if (!isObj(m) || m.type === 'object') return m
  const t = findType(types, m.type)
  if (!t || t.type !== 'object') return m
  const tp = isObj(t.preview) ? t.preview as MemberPreview : undefined
  const picked: MemberPreview = {}
  for (const k of ['image', 'description', 'category'] as const) if (typeof tp?.[k] === 'string') picked[k] = tp[k]
  const preview = Object.keys(picked).length ? { ...picked, ...(isObj(m.preview) ? m.preview : {}) } : m.preview
  const presets = m.presets ?? (Array.isArray(t.presets) && t.presets.length ? t.presets : undefined)
  if (preview === m.preview && presets === m.presets) return m
  return { ...m, ...(preview ? { preview } : {}), ...(presets ? { presets } : {}) }
}

/** A `variant` string field with an `options.list`: the section's layout switcher (as in the Studio's page builder). */
const hasVariantField = (fields: FieldDef[] | undefined) =>
  Array.isArray(fields) && fields.some((x) => x?.name === 'variant' && x.type === 'string' && Array.isArray(x.options?.list) && x.options.list.length > 0)

const presentational = (m: MemberDef, types?: TypeLookup) => !!(m.preview?.image || m.preview?.category || m.preview?.description || (m.presets?.length ?? 0) > 0
  || hasVariantField(m.fields ?? (m.type !== 'object' ? (t => (t?.type === 'object' ? t.fields : undefined))(findType(types, m.type)) : undefined)))

/**
 * An array field is a "page builder" when a member uses previews, presets or layout variants (its own, or those of the
 * named object type it references, when `types` is given), or `options.visibility` is set. The Studio's rule
 * (admin/src/components/pagebuilder/inherit.ts usesPresentation) is the same.
 */
export function isPageBuilderArray(f: Pick<FieldDef, 'type' | 'of' | 'options'>, types?: TypeLookup): boolean {
  if (f.type !== 'array') return false
  if (f.options?.visibility === false) return false
  if (f.options?.visibility === true) return true
  return (f.of ?? []).some((m) => isObj(m) && (presentational(m, types) || (!!types && presentational(effectiveMember(m, types), types))))
}

// ---------------------------------------------------------------- visibility

export type VisibilityState = 'visible' | 'hidden' | 'scheduled' | 'expired'

const time = (v: unknown): number | undefined => {
  if (typeof v !== 'string' || !v) return undefined
  const t = Date.parse(v)
  return Number.isNaN(t) ? undefined : t
}

/** Visibility of one array item at `now` (ms or ISO string). Primitives and items without keys are visible. */
export function visibilityState(item: unknown, now: number | string = Date.now()): VisibilityState {
  if (!isObj(item)) return 'visible'
  if (item._hidden === true) return 'hidden'
  const at = typeof now === 'number' ? now : Date.parse(now)
  const from = time(item._visibleFrom)
  const until = time(item._visibleUntil)
  if (from !== undefined && at < from) return 'scheduled'
  if (until !== undefined && at >= until) return 'expired'
  return 'visible'
}

/** Items that are not hidden and inside their visibility window. Backs GROQ `separe::visible(array)`. */
export function visibleItems<T>(items: T[], now: number | string = Date.now()): T[] {
  return items.filter((it) => visibilityState(it, now) === 'visible')
}

/** Write-time normalization of an array item: coerce the visibility keys. Mutates `item`. */
export function normalizeItem(item: Obj) {
  if ('_hidden' in item) {
    const h = item._hidden
    if (h === true || h === 'true' || h === 1) item._hidden = true
    else if (h === false || h === null || h === 'false' || h === 0 || h === undefined) delete item._hidden
  }
  for (const k of ['_visibleFrom', '_visibleUntil'] as const) {
    if (!(k in item)) continue
    const v = item[k]
    if (v === null || v === '' || v === undefined) delete item[k]
    else if (typeof v === 'string' && !Number.isNaN(parseDate(v))) item[k] = new Date(parseDate(v)).toISOString() // TES-613: an impossible day stays and fails validation
  }
}

// ---------------------------------------------------------------- meta-validation

interface PageBuilderMetaIssue { path: string; message: string }

const isImageRef = (s: string) => /^https?:\/\//.test(s) || s.startsWith('/') || /^image-[a-f0-9]{40}-\d+x\d+-[a-z0-9]+$/.test(s) || s.startsWith('data:image/')

function checkImage(v: unknown, path: string, issues: PageBuilderMetaIssue[]) {
  if (v === undefined) return
  if (typeof v !== 'string' || !isImageRef(v)) issues.push({ path, message: 'Preview image must be an http(s) URL, a path like "/images/…", or an image asset id' })
}

/** Checks preview and presets on one array member. `fields` are the member's resolved fields (inline or from the named object type). */
export function checkMemberMeta(m: MemberDef, path: string, fields: FieldDef[] | undefined, objectLike: boolean): PageBuilderMetaIssue[] {
  const issues: PageBuilderMetaIssue[] = []
  if (m.preview !== undefined) {
    if (!isObj(m.preview)) issues.push({ path: `${path}.preview`, message: 'preview must be an object { image?, description?, category? }' })
    else {
      for (const k of Object.keys(m.preview)) if (!PREVIEW_KEYS.has(k)) issues.push({ path: `${path}.preview.${k}`, message: `Unknown preview key "${k}" (allowed: image, description, category)` })
      checkImage(m.preview.image, `${path}.preview.image`, issues)
      for (const k of ['description', 'category'] as const) {
        if (m.preview[k] !== undefined && typeof m.preview[k] !== 'string') issues.push({ path: `${path}.preview.${k}`, message: `preview.${k} must be a string` })
      }
    }
  }
  if ((m as { variants?: unknown }).variants !== undefined) {
    issues.push({ path: `${path}.variants`, message: 'variants were replaced by an ordinary field: { "name": "variant", "type": "string", "options": { "list": [{ "value": "centered", "title": "Centered", "image": "…" }], "layout": "radio" } }' })
  }
  if (m.presets !== undefined) {
    if (!objectLike) issues.push({ path: `${path}.presets`, message: 'Only object members (inline objects or object types) can have presets' })
    if (!Array.isArray(m.presets)) issues.push({ path: `${path}.presets`, message: 'presets must be an array of { title, value }' })
    else {
      const known = new Set((fields ?? []).map((f) => f.name))
      m.presets.forEach((p, i) => {
        const pp = `${path}.presets[${i}]`
        if (!isObj(p)) return issues.push({ path: pp, message: 'Preset must be an object { title, value }' })
        for (const k of Object.keys(p)) if (!PRESET_KEYS.has(k)) issues.push({ path: `${pp}.${k}`, message: `Unknown preset key "${k}"` })
        if (typeof p.title !== 'string' || !p.title.trim()) issues.push({ path: `${pp}.title`, message: 'Preset needs a title' })
        if (!isObj(p.value)) return issues.push({ path: `${pp}.value`, message: 'Preset value must be an object with the pre-filled fields' })
        for (const k of Object.keys(p.value)) {
          if (k === '_type' || k === '_key') issues.push({ path: `${pp}.value.${k}`, message: `Presets must not set ${k}; it is filled in on insert` })
          else if (fields && !k.startsWith('_') && !known.has(k)) issues.push({ path: `${pp}.value.${k}`, message: `"${k}" is not a field of this member` })
        }
        checkImage(p.image, `${pp}.image`, issues)
      })
    }
  }
  return issues
}

/**
 * 2026-11-22: page-builder presentation on a named type (`preview.image`, `preview.description`, `preview.category`,
 * `presets`), inherited by every member that references it. Presets belong to object types only.
 */
export function checkTypeMeta(t: TypeDef, path: string): PageBuilderMetaIssue[] {
  // Document types keep their preview as before (only `select` is read); presets would never be offered there.
  if (t.type !== 'object') return t.presets === undefined ? [] : [{ path: `${path}.presets`, message: 'Only object types can have presets (a member that lists the type inherits them)' }]
  const own = { preview: t.preview, presets: t.presets } as MemberDef
  if (own.preview === undefined && own.presets === undefined) return []
  return checkMemberMeta(own, path, t.fields, true)
}

// ---------------------------------------------------------------- diff

interface PageBuilderChange { kind: string; path: string; breaking: boolean }

/** Previews and presets are presentation metadata: never breaking. */
export function diffMemberMeta(old: MemberDef, m: MemberDef, path: string): PageBuilderChange[] {
  // TES-299: stable (key-order independent), so `schema pull` then `schema diff` reports nothing.
  const meta = (x: MemberDef) => stableStringify([x.preview ?? null, x.presets ?? null])
  return meta(old) !== meta(m) ? [{ kind: 'presentation_changed', path, breaking: false }] : []
}

// ---------------------------------------------------------------- typegen / digest

/** Extra TypeScript members for an object array item of a page builder (the visibility keys). */
export function itemTypeExtras(arrayField: Pick<FieldDef, 'type' | 'of' | 'options'>, types?: TypeLookup): string {
  return isPageBuilderArray(arrayField, types) ? '; _hidden?: boolean; _visibleFrom?: string; _visibleUntil?: string' : ''
}

interface BuilderArray { owner: string; path: string; field: FieldDef }

function collectBuilderArrays(schema: SchemaDefinition): BuilderArray[] {
  const out: BuilderArray[] = []
  const walk = (owner: string, fields: FieldDef[] | undefined, prefix: string, depth: number) => {
    if (!fields || depth > 6) return
    for (const f of fields) {
      const p = prefix ? `${prefix}.${f.name}` : f.name
      if (isPageBuilderArray(f, schema.types)) out.push({ owner, path: p, field: f })
      walk(owner, f.fields, p, depth + 1)
      for (const m of f.of ?? []) walk(owner, m.fields, `${p}[]`, depth + 1)
    }
  }
  for (const t of schema.types as TypeDef[]) walk(t.name, t.fields, '', 0)
  return out
}

/** One-line rule for MCP instructions when the schema has page-builder arrays (empty string otherwise). */
export function pageBuilderRule(schema: SchemaDefinition): string {
  if (!collectBuilderArrays(schema).length) return ''
  return 'Page builder arrays: items may set "_hidden": true (disabled; errors inside become warnings) and "_visibleFrom"/"_visibleUntil" (ISO datetimes). Sites read them with separe::visible(array).'
}

/** The "Page builder" section of llms.txt: the sections, presets, and the visibility contract. */
export function pageBuilderLlms(schema: SchemaDefinition): string {
  const arrays = collectBuilderArrays(schema)
  if (!arrays.length) return ''
  const lines: string[] = ['## Page builder']
  for (const a of arrays) {
    lines.push(`${a.owner}.${a.path} (sections):`)
    for (const own of a.field.of ?? []) {
      const m = effectiveMember(own, schema.types)
      const name = m.name ?? m.type
      const t = m.type !== 'object' ? schema.types.find((x) => x.name === m.type) : undefined
      const desc = m.preview?.description ?? m.description
      const cat = m.preview?.category ? ` [${m.preview.category}]` : ''
      const title = m.title ?? t?.title
      const from = (t as { plugin?: string } | undefined)?.plugin ? ` (plugin ${(t as { plugin?: string }).plugin})` : ''
      lines.push(`- ${name}${title ? ` "${title}"` : ''}${cat}${from}${desc ?? t?.description ? `: ${desc ?? t?.description}` : ''}`)
      for (const p of (m.presets ?? []) as MemberPreset[]) lines.push(`  - preset "${p.title}": ${JSON.stringify(p.value).slice(0, 200)}`)
    }
  }
  lines.push(
    'Visibility: "_hidden": true disables an item without deleting it (validation errors inside it are downgraded to warnings, so it never blocks publishing).',
    '"_visibleFrom" / "_visibleUntil" (ISO datetimes) schedule an item. Windows are evaluated at query time: read arrays with',
    '  *[_type == "page" && slug.current == $slug][0]{ "sections": separe::visible(sections)[]{ ... } }',
    'separe::visible(array, at?) keeps items that are not hidden and inside their window at now() (or at the optional ISO datetime `at`).',
    'Cached/ISR pages must revalidate periodically for scheduled windows to take effect; no webhook fires when a window opens.',
  )
  return lines.join('\n')
}
