// TES-010: field-level diff between the published document and a release version (Studio release detail, agents).
import { isObj, stableStringify } from '../lib/json.ts'

export interface FieldChange { path: string; op: 'added' | 'removed' | 'changed'; before?: unknown; after?: unknown }

const SYSTEM = new Set(['_id', '_rev', '_createdAt', '_updatedAt', '_originalId', '_type'])
const same = (a: unknown, b: unknown) => a === b || stableStringify(a) === stableStringify(b)
const keyed = (v: unknown[]) => v.length > 0 && v.every((x) => isObj(x) && typeof x._key === 'string')

/** Changes from `before` to `after`, as patch-style paths (`title`, `body[_key=="a1"].children`, `tags[2]`). */
export function diffDocuments(before: unknown, after: unknown, max = 200): FieldChange[] {
  const out: FieldChange[] = []
  const walk = (a: unknown, b: unknown, path: string, depth: number) => {
    if (out.length >= max || same(a, b)) return
    if (a === undefined) { out.push({ path, op: 'added', after: b }); return }
    if (b === undefined) { out.push({ path, op: 'removed', before: a }); return }
    if (depth < 6 && isObj(a) && isObj(b)) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (!path && SYSTEM.has(k)) continue
        walk(a[k], b[k], path ? `${path}.${k}` : k, depth + 1)
      }
      return
    }
    if (depth < 6 && Array.isArray(a) && Array.isArray(b) && keyed(a) && keyed(b)) {
      const byKey = (l: unknown[]) => new Map(l.map((x) => [(x as { _key: string })._key, x]))
      const am = byKey(a), bm = byKey(b)
      const order = [...a, ...b].map((x) => (x as { _key: string })._key)
      if (same([...am.keys()].filter((k) => bm.has(k)), [...bm.keys()].filter((k) => am.has(k)))) {
        for (const k of new Set(order)) walk(am.get(k), bm.get(k), `${path}[_key=="${k}"]`, depth + 1)
        return
      }
    }
    out.push({ path, op: 'changed', before: a, after: b })
  }
  walk(before ?? {}, after ?? {}, '', 0)
  return out
}
