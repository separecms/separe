// Meta-validation of the `tree` option of document types (called from src/schema/meta.ts).
import type { TypeDef } from '../schema/types.ts'
import { TREE_FIELD_NAMES } from './expand.ts'
import { isObj } from '../lib/json.ts'

interface TreeIssue { path: string; message: string }

/** Checks the `tree` option and that the type's own fields do not reuse the built-in names (parent, order). */
export function checkTreeType(t: TypeDef, path: string): TreeIssue[] {
  const issues: TreeIssue[] = []
  const o = t.tree as unknown
  const p = `${path}.tree`
  if (!isObj(o)) return [{ path: p, message: 'tree must be an object: { "maxDepth"?: 4, "orderable"?: true }' }]
  if (t.type !== 'document') issues.push({ path: p, message: 'Only document types can be trees' })
  if (t.taxonomy !== undefined) issues.push({ path: p, message: 'A taxonomy already has a term tree: use taxonomy: { "hierarchical": true } instead of tree' })
  for (const k of Object.keys(o)) if (k !== 'maxDepth' && k !== 'orderable') issues.push({ path: `${p}.${k}`, message: `Unknown tree option "${k}" (maxDepth, orderable)` })
  if (o.maxDepth !== undefined && (!Number.isInteger(o.maxDepth) || (o.maxDepth as number) < 1 || (o.maxDepth as number) > 20)) {
    issues.push({ path: `${p}.maxDepth`, message: 'maxDepth must be an integer from 1 to 20' })
  }
  if (o.orderable !== undefined && typeof o.orderable !== 'boolean') issues.push({ path: `${p}.orderable`, message: 'orderable must be true or false' })
  if (t.singleton) issues.push({ path: `${path}.singleton`, message: 'A tree holds many pages and cannot be a singleton' })
  ;(Array.isArray(t.fields) ? t.fields : []).forEach((f, i) => {
    if (isObj(f) && (TREE_FIELD_NAMES as readonly string[]).includes(String(f.name))) {
      issues.push({ path: `${path}.fields[${i}].name`, message: `"${f.name}" is built into every tree page (parent: a reference to the same type, order: a number); remove your field. Stored values keep working when they have the same shape` })
    }
  })
  return issues
}
