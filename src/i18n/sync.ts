// WS-K 0.5 (TES-247): translation sync for document-level i18n. On a type with `translationSync: true`, fields whose
// translate mode is `copy` (src/schema/i18n.ts translateMode) mirror the source document in every translation:
//   - saving the source's draft updates the drafts its translations already have (no new drafts are created);
//   - publishing the source updates the published translations and their drafts;
//   - saving a translation re-applies the source's values (draft: the source draft, else published; published: the
//     source's published version), so a linked field cannot drift.
// A translation opts out per field with `_syncUnlinked: ["price"]` (the Studio's "Unlink"). Pure: the content service
// passes lookups over the write's working state and upserts what this returns.
// TES-347: images keep their asset, hotspot and crop, but not the field's own `alt`: an override is written in the
// source's language, so a translation's image inherits the asset's alt text in its own language (separe::imageAlt).
// TES-528 (TES-519): on a site-scoped type the sites (`_sites`) follow too, so a translation is on the same sites as its
// source; a translation cannot unlink them.
import type { Doc } from '../query/index.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import type { TypeDef } from '../schema/types.ts'
import { isSiteScoped, translateMode } from '../schema/i18n.ts'
import { primaryFields } from '../schema/primary.ts' // 0.44 (TES-424)
import { baseOf, isDraftId } from '../lib/names.ts'

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v))

/** Top-level fields kept in sync on a type (empty when the type does not use translation sync). */
export function syncedFields(type: TypeDef | undefined, schema: SchemaIndex): string[] {
  if (!type || type.i18n !== 'document' || type.translationSync !== true) return []
  const followers = new Set(Object.values(syncPairs(type))) // a primary item follows its array (no own link)
  return type.fields.filter((f) => translateMode(f, schema) === 'copy' && !followers.has(f.name)).map((f) => f.name)
}

/**
 * TES-769: the top-level fields among `paths` that a translation cannot keep: they follow its source (linked, not in
 * `_syncUnlinked`), so a write to them is replaced by the source's value. Empty for a document that is not a translation.
 */
export function linkedFieldsOf(doc: Doc | undefined, type: TypeDef | undefined, schema: SchemaIndex, paths: string[]): string[] {
  if (!doc || typeof doc._translationOf !== 'string' || baseOf(doc._id) === doc._translationOf) return []
  const synced = syncedFields(type, schema)
  const pairs = syncPairs(type)
  const linked = new Set([...synced, ...synced.map((f) => pairs[f]).filter(Boolean)])
  const unlinked = new Set(Array.isArray(doc._syncUnlinked) ? doc._syncUnlinked as string[] : [])
  const top = [...new Set(paths.map((p) => p.split(/[.[]/)[0]))]
  return top.filter((f) => linked.has(f) && !unlinked.has(f))
}

/** 0.44 (TES-424): array → its primary item's built-in field, which is synced (and unlinked) together with the array. */
export function syncPairs(type: TypeDef | undefined): Record<string, string> {
  return Object.fromEntries(primaryFields(type).map((p) => [p.array, p.field]))
}

const isImage = (o: Record<string, unknown>) => {
  const a = o.asset
  return !!a && typeof a === 'object' && typeof (a as Record<string, unknown>)._ref === 'string' && /^(private-)?image-/.test((a as Record<string, unknown>)._ref as string)
}

/** TES-347: a copy of a synced value without the field-level `alt` of the images in it (fields, arrays, Portable Text). */
export function syncValue(v: unknown, depth = 0): unknown {
  if (!v || typeof v !== 'object' || depth > 24) return clone(v)
  if (Array.isArray(v)) return v.map((x) => syncValue(x, depth + 1))
  const o = v as Record<string, unknown>
  if (isImage(o)) { const { alt: _alt, ...rest } = o; return clone(rest) }
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, syncValue(x, depth + 1)]))
}

/**
 * Copy the linked fields of `source` into `target` in place; true when something changed. `sites`: the type is
 * site-scoped, so `_sites` is copied as well (TES-528).
 */
export function applySync(target: Doc, source: Doc, fields: string[], pairs: Record<string, string> = {}, sites = false): boolean {
  const unlinked = new Set(Array.isArray(target._syncUnlinked) ? target._syncUnlinked as string[] : [])
  let changed = false
  if (sites && !same(target._sites, source._sites)) {
    if (Array.isArray(source._sites)) target._sites = [...source._sites as string[]]
    else delete target._sites
    changed = true
  }
  for (const f of fields) {
    if (unlinked.has(f)) continue
    for (const k of pairs[f] ? [f, pairs[f]] : [f]) {
      const value = syncValue(source[k])
      if (same(target[k], value)) continue
      if (value === undefined) delete target[k]
      else target[k] = value
      changed = true
    }
  }
  return changed
}

interface SyncInput {
  schema: SchemaIndex
  /** Documents written by this request (after normalization); translations among them are updated in place. */
  upserts: Doc[]
  /** Current state of a document (the write's working set over the store). */
  get(id: string): Doc | undefined
  /** Current documents of a type (working set over the store, deletions removed). */
  ofType(type: string): Iterable<Doc>
}

/** Apply translation sync for one write. Returns translations that changed and are not in `upserts` yet (copies). */
export function syncTranslations(input: SyncInput): Doc[] {
  const extra = new Map<string, Doc>()
  const written = new Set(input.upserts.map((d) => d._id))
  const fieldsOf = new Map<string, string[]>()
  const pairsOf = new Map<string, Record<string, string>>()
  const fields = (type: string) => {
    let f = fieldsOf.get(type)
    if (!f) { fieldsOf.set(type, (f = syncedFields(input.schema.get(type), input.schema))); pairsOf.set(type, syncPairs(input.schema.get(type))) }
    return f
  }
  const pairs = (type: string) => pairsOf.get(type) ?? {}
  const sites = (type: string) => isSiteScoped(input.schema.get(type))
  // 1. Translations written in this request follow their source.
  for (const d of input.upserts) {
    const f = fields(d._type)
    if (!f.length || typeof d._translationOf !== 'string') continue
    const src = d._translationOf
    const source = isDraftId(d._id) ? input.get(`drafts.${src}`) ?? input.get(src) : input.get(src)
    if (source && source._type === d._type) applySync(d, source, f, pairs(d._type), sites(d._type))
  }
  // 2. A written source pushes its values to the translations' matching versions.
  for (const s of input.upserts) {
    const f = fields(s._type)
    if (!f.length || typeof s._translationOf === 'string') continue
    const group = baseOf(s._id)
    const draft = isDraftId(s._id)
    for (const t of input.ofType(s._type)) {
      if (t._translationOf !== group || baseOf(t._id) === group) continue
      // Source draft → translation drafts only; source published → published translations and their drafts.
      if (draft && !isDraftId(t._id)) continue
      if (!draft && isDraftId(t._id) && input.get(`drafts.${group}`)) {
        // A translation draft follows the source draft while there is one (handled when that draft is written).
        continue
      }
      if (written.has(t._id)) {
        const d = input.upserts.find((x) => x._id === t._id)!
        applySync(d, s, f, pairs(s._type), sites(s._type))
        continue
      }
      const copy = extra.get(t._id) ?? clone(t)
      if (applySync(copy, s, f, pairs(s._type), sites(s._type))) extra.set(t._id, copy)
    }
  }
  return [...extra.values()]
}
