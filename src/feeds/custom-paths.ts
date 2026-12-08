// 0.100 (TES-656): the field paths of custom feeds (docs/guides/custom-feeds.md#field-paths). Pure, types and lib/json
// only: the schema's meta-validation (src/schema/meta.ts) loads it.
//
//   title                a field (a localized field gives the feed's language)
//   price.amount         a field of an object, an image's own fields (`mainImage.alt`), a geopoint's lat/lng, slug.current
//   gallery[]            each member of an array (repeated XML elements, a JSON array, one CSV cell joined by `|`)
//   gallery[].caption    a field of each member
//   author               a reference: the referenced document's title
//   author->name         a field of the referenced document; `categories[]->slug.current` of each one
//   _id _type _url _published _updated _lang _createdAt _updatedAt
//                        built-ins of the item; after `->` the referenced document's _id, _type, _url, _createdAt, _updatedAt
//   _authors             TES-569: the item's authors by name, lead author first (several values; authorsOf)
// An image or file gives its absolute public URL, Portable Text its plain text (or HTML with `html: true`).
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'

/** The item's own built-ins. */
export const BUILTINS: Record<string, string> = {
  _id: 'The document id',
  _type: 'The document type',
  _url: 'The document\'s website URL (absolute; empty without a permalink)',
  _published: 'The published date (RFC 3339)',
  _updated: 'The last change (RFC 3339)',
  _lang: 'The language of the feed',
  _createdAt: 'When the document was created',
  _updatedAt: 'When the document was last saved',
  _authors: 'The authors\' names, lead author first (the byline\'s role "author", else the author field; several values)', // TES-569
}
/** The built-ins of a referenced document (after `->`). */
export const REF_BUILTINS = ['_id', '_type', '_url', '_createdAt', '_updatedAt']

export const MAX_PATH = 200
const MAX_STEPS = 8

export interface PathStep { name: string; array: boolean; deref: boolean }
/** What a path gives: one value or several (`[]`), and of which kind. */
export type PathKind = 'value' | 'number' | 'boolean' | 'image' | 'file' | 'blocks' | 'reference' | 'object' | 'builtin'
export interface PathInfo { kind: PathKind; multi: boolean }
export type PathCheck = ({ ok: true } & PathInfo) | { ok: false; message: string }

type Def = Pick<FieldDef, 'name' | 'type' | 'fields' | 'of' | 'to' | 'localized'> | MemberDef
type TypeOf = (name: string) => TypeDef | undefined

const STEP = /^(\.|->)?([A-Za-z_][A-Za-z0-9_]*)(\[\])?/

/** The steps of a path, or why it does not parse. */
export function parsePath(path: string): { steps: PathStep[] } | { error: string } {
  if (typeof path !== 'string' || !path.trim()) return { error: 'path is empty' }
  if (path.length > MAX_PATH) return { error: `path is longer than ${MAX_PATH} characters` }
  const steps: PathStep[] = []
  let rest = path.trim()
  while (rest) {
    const m = STEP.exec(rest)
    if (!m || (steps.length === 0) !== !m[1]) {
      return { error: `"${path}" is not a field path: write field names joined by "." (price.amount), "->" after a reference (author->name) and "[]" after a list (gallery[])` }
    }
    steps.push({ name: m[2], array: !!m[3], deref: m[1] === '->' })
    rest = rest.slice(m[0].length)
  }
  if (steps.length > MAX_STEPS) return { error: `"${path}" has more than ${MAX_STEPS} steps` }
  return { steps }
}

const isBlocks = (d: Def) => d.type === 'array' && (d.of ?? []).some((m) => m.type === 'block')
const NUMBER = new Set(['number', 'range'])
const PSEUDO: Record<string, FieldDef[]> = {
  geopoint: ['lat', 'lng', 'alt'].map((name) => ({ name, type: 'number' })),
  slug: [{ name: 'current', type: 'string' }],
}

/** The fields of a value of this definition (`.x` reads them), or null when it has none. */
function subfields(d: Def, typeOf: TypeOf): FieldDef[] | null {
  if (d.type === 'object') return (d.fields ?? []).filter(Boolean)
  if (d.type === 'image' || d.type === 'file') {
    const own = (d.fields ?? []).filter(Boolean)
    return d.type === 'image' && !own.some((f) => f.name === 'alt') ? [...own, { name: 'alt', type: 'string' }] : own
  }
  if (PSEUDO[d.type]) return PSEUDO[d.type]
  const named = typeOf(d.type)
  if (named?.type === 'object') return (named.fields ?? []).filter(Boolean)
  return null
}

/** The document types a reference (or reference member) points at. */
const targetsOf = (d: Def): string[] => (d.type === 'reference' ? ((d as { to?: { type: string }[] }).to ?? []).map((x) => x.type) : [])

function kindOf(d: Def, typeOf: TypeOf): PathKind {
  if (d.type === 'reference') return 'reference'
  if (d.type === 'image') return 'image'
  if (d.type === 'file') return 'file'
  if (isBlocks(d)) return 'blocks'
  if (NUMBER.has(d.type)) return 'number'
  if (d.type === 'boolean') return 'boolean'
  if (d.type === 'slug') return 'value'
  if (d.type === 'object' || typeOf(d.type)?.type === 'object' || d.type === 'geopoint') return 'object'
  return 'value'
}

const isPrivate = (t: TypeDef | undefined) => t?.visibility === 'private' && t.perDocumentVisibility !== true
const list = (names: string[]) => (names.length > 40 ? `${names.slice(0, 40).join(', ')}, …` : names.join(', ')) || 'none'

/**
 * Check a path against the schema from the document type `root`: the fields exist, `[]` follows lists only, `->`
 * references only. The message names what is valid at the step that fails.
 */
export function checkPath(path: string, root: TypeDef, typeOf: TypeOf): PathCheck {
  const parsed = parsePath(path)
  if ('error' in parsed) return { ok: false, message: parsed.error }
  const { steps } = parsed
  let defs: Def[] = []
  let owner = root.name
  let multi = false
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]
    const last = i === steps.length - 1
    let fields: FieldDef[]
    if (i === 0) fields = (root.fields ?? []).filter(Boolean)
    else if (s.deref) {
      const targets = [...new Set(defs.flatMap(targetsOf))]
      if (!targets.length) return { ok: false, message: `"${steps[i - 1].name}" is not a reference, so "->" cannot follow it (in "${path}")` }
      const types = targets.map(typeOf).filter((t): t is TypeDef => !!t)
      if (types.length && types.every(isPrivate)) return { ok: false, message: `"${steps[i - 1].name}" points at a private type (${targets.join(', ')}): its documents never appear in a feed` }
      if (s.name.startsWith('_')) {
        if (!REF_BUILTINS.includes(s.name)) return { ok: false, message: `"${s.name}" is not a built-in of a referenced document. Built-ins after "->": ${REF_BUILTINS.join(', ')}` }
        if (!last || s.array) return { ok: false, message: `${s.name} ends a path (in "${path}")` }
        return { ok: true, kind: 'builtin', multi }
      }
      fields = types.flatMap((t) => (t.fields ?? []).filter(Boolean))
      owner = targets.join(' or ')
    } else {
      const subs = defs.map((d) => subfields(d, typeOf)).filter((x): x is FieldDef[] => !!x)
      if (!subs.length) {
        const prev = steps[i - 1].name
        const hint = defs.some((d) => d.type === 'reference') ? ` It is a reference: write ${prev}->${s.name}` : ''
        return { ok: false, message: `"${prev}" has no fields, so ".${s.name}" cannot follow it (in "${path}").${hint}` }
      }
      fields = subs.flat()
      owner = steps[i - 1].name
    }
    if (i === 0 && s.name.startsWith('_')) {
      if (!(s.name in BUILTINS)) return { ok: false, message: `"${s.name}" is not a built-in. Built-ins: ${Object.keys(BUILTINS).join(', ')}` }
      if (!last || s.array) return { ok: false, message: `${s.name} ends a path (in "${path}")` }
      return { ok: true, kind: 'builtin', multi: s.name === '_authors' }
    }
    const f = fields.find((x) => x.name === s.name)
    if (!f) {
      const names = [...new Set(fields.map((x) => x.name))]
      return { ok: false, message: `"${s.name}" is not a field of ${owner}. Fields: ${list(names)}${i === 0 ? `; built-ins: ${Object.keys(BUILTINS).join(', ')}` : ''}` }
    }
    if (f.type === 'array' && !isBlocks(f)) {
      if (!s.array) return { ok: false, message: `"${s.name}" is a list: write ${s.name}[] to read each member (in "${path}")` }
      multi = true
      defs = (f.of ?? []).filter(Boolean)
      if (!defs.length) return { ok: false, message: `"${s.name}" has no member types` }
    } else {
      if (s.array) return { ok: false, message: isBlocks(f) ? `"${s.name}" is Portable Text: write ${s.name} (its plain text, or its HTML with html: true)` : `"${s.name}" is not a list: remove the []` }
      if (isBlocks(f) && !last) return { ok: false, message: `"${s.name}" is Portable Text and has no fields` }
      defs = [f]
    }
  }
  const kinds = [...new Set(defs.map((d) => kindOf(d, typeOf)))]
  return { ok: true, kind: kinds.length === 1 ? kinds[0] : 'value', multi }
}

export interface PathSuggestion { path: string; label: string; kind: PathKind; multi: boolean }

/** Paths a picker offers for a type: its fields (one level into objects and references) and the built-ins. */
export function pathSuggestions(root: TypeDef, typeOf: TypeOf, max = 300): PathSuggestion[] {
  const out: PathSuggestion[] = []
  const add = (path: string, label: string) => {
    if (out.length >= max || out.some((x) => x.path === path)) return
    const c = checkPath(path, root, typeOf)
    if (c.ok) out.push({ path, label, kind: c.kind, multi: c.multi })
  }
  const title = (f: { name: string; title?: string }) => f.title || f.name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase())
  const walk = (fields: FieldDef[], prefix: string, label: string, depth: number) => {
    for (const f of fields.filter(Boolean)) {
      const own = `${prefix}${f.name}`
      const lab = `${label}${title(f)}`
      if (f.type === 'array' && !isBlocks(f)) {
        const members = (f.of ?? []).filter(Boolean)
        add(`${own}[]`, lab)
        for (const m of members) {
          if (m.type === 'reference' && depth === 0) add(`${own}[]->_url`, `${lab} › URL`)
          const subs = depth < 1 ? subfields(m, typeOf) : null
          if (subs) for (const sf of subs) if (sf.type !== 'array' && !subfields(sf, typeOf)) add(`${own}[].${sf.name}`, `${lab} › ${title(sf)}`)
        }
        continue
      }
      add(own, lab)
      if (f.type === 'reference' && depth === 0) {
        add(`${own}->_url`, `${lab} › URL`)
        for (const t of targetsOf(f).map(typeOf)) for (const tf of (t?.fields ?? []).filter(Boolean)) if (tf.type !== 'array' && !subfields(tf, typeOf) && tf.type !== 'reference') add(`${own}->${tf.name}`, `${lab} › ${title(tf)}`)
      }
      const subs = f.type === 'image' || f.type === 'file' || f.type === 'slug' ? null : subfields(f, typeOf)
      if (subs && depth < 2) walk(subs, `${own}.`, `${lab} › `, depth + 1)
      else if (f.type === 'image') add(`${own}.alt`, `${lab} › Alt text`)
    }
  }
  walk(root.fields ?? [], '', '', 0)
  for (const [k, v] of Object.entries(BUILTINS)) add(k, v)
  return out
}
