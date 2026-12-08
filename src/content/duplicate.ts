// TES-017: the `duplicate` action. A copy of a document becomes a new draft whose slug fields get a unique value
// (`hello-world` → `hello-world-copy` → `hello-world-copy-2` …) instead of being dropped or clashing.
import { isObj, clone, type Obj } from '../lib/json.ts'
import type { SchemaIndex } from '../schema/builtins.ts'

/** Top-level system fields a copy keeps: the sites and the language of the document (WS-C). */
const KEPT_SYSTEM = new Set(['_sites', '_lang', '_visibility', '_template', '_templateDescription']) // TES-455: a copy of a private document is private; TES-482: of a template a template

/**
 * Field values of `source` for a new document: every user field plus `_sites` and `_lang`. The copy is not part of
 * the source's translation group (`_translationOf` is dropped): a second document in the same language would clash.
 */
export function duplicateAttributes(source: Obj): Obj {
  const out: Obj = {}
  for (const [k, v] of Object.entries(source)) if (!k.startsWith('_') || KEPT_SYSTEM.has(k)) out[k] = clone(v)
  return out
}

const COPY_SUFFIX = /-copy(?:-\d+)?$/

/** `base-copy`, `base-copy-2`, `base-copy-3` … : the first candidate not in `taken`, within `max` characters. */
export function uniqueSlug(current: string, taken: Set<string>, max = 96): string {
  const base = current.replace(COPY_SUFFIX, '') || current
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '-copy' : `-copy-${n}`
    const head = base.slice(0, Math.max(1, max - suffix.length)).replace(/-+$/, '')
    const candidate = head + suffix
    if (!taken.has(candidate)) return candidate
  }
}

/**
 * Give every top-level slug field of `doc` a value no other document of its type uses. `docs` are all documents to
 * compare with (drafts and published versions, plus documents created earlier in the same request). Localized slugs
 * are made unique per locale. Slugs that are already unique are kept (e.g. one generated from a new title).
 */
export function uniquifySlugs(doc: Obj, schema: SchemaIndex, docs: Iterable<Obj>): string[] {
  const type = schema.get(String(doc._type))
  const fields = (type?.fields ?? []).filter((f) => f.type === 'slug')
  if (!fields.length) return []
  const changed: string[] = []
  const sameType = [...docs].filter((d) => d._type === doc._type && d._id !== doc._id)
  const takenOf = (field: string, locale: string | null): Set<string> => {
    const out = new Set<string>()
    for (const d of sameType) {
      const v = locale === null ? d[field] : isObj(d[field]) ? (d[field] as Obj)[locale] : undefined
      if (isObj(v) && typeof v.current === 'string') out.add(v.current)
    }
    return out
  }
  for (const f of fields) {
    const max = (f.options?.maxLength as number | undefined) ?? 96
    const v = doc[f.name]
    if (!isObj(v)) continue
    if (f.localized) {
      for (const [loc, lv] of Object.entries(v)) {
        if (!isObj(lv) || typeof lv.current !== 'string' || !lv.current) continue
        const taken = takenOf(f.name, loc)
        if (taken.has(lv.current)) { lv.current = uniqueSlug(lv.current, taken, max); changed.push(`${f.name}.${loc}`) }
      }
    } else if (typeof v.current === 'string' && v.current) {
      const taken = takenOf(f.name, null)
      if (taken.has(v.current)) { v.current = uniqueSlug(v.current, taken, max); changed.push(f.name) }
    }
  }
  return changed
}
