// 0.37 (K1, TES-375): deleting a page of a tree type that still has child pages would orphan them. The write pipeline
// (src/content/service.ts) refuses it with 409 page_has_children unless the children go in the same request;
// src/tree/service.ts remove() re-parents them first on request.
import type { Doc } from '../query/index.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { parentOf } from '../taxonomy/hierarchy.ts'
import { baseOf } from '../lib/names.ts'


/**
 * Pages that disappear entirely in this write (no draft and no published version left) and still have child pages
 * that stay. `before` reads the stored state, `exists` the state after the write, `ofType` the documents of a type
 * after the write.
 */
export function treeBlockers(schema: SchemaIndex, deletes: string[], before: (id: string) => Doc | undefined, exists: (id: string) => boolean,
  ofType: (type: string) => Iterable<Doc>): { id: string; type: string; children: string[] }[] {
  const gone = new Map<string, string>()
  for (const id of deletes) {
    const base = baseOf(id)
    const type = (before(id) ?? before(base) ?? before(`drafts.${base}`))?._type
    if (!type || !schema.get(type)?.tree || exists(base) || exists(`drafts.${base}`)) continue
    gone.set(base, type)
  }
  if (!gone.size) return []
  const out = new Map<string, Set<string>>()
  for (const type of new Set(gone.values())) {
    for (const d of ofType(type)) {
      const p = parentOf(d)
      const child = baseOf(d._id)
      if (!p || !gone.has(p) || gone.has(child)) continue
      let s = out.get(p)
      if (!s) out.set(p, (s = new Set()))
      s.add(child)
    }
  }
  return [...out].map(([id, s]) => ({ id, type: gone.get(id)!, children: [...s] }))
}
