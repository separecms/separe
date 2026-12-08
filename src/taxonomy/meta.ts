// Meta-validation of the `taxonomy` option of document types (called from src/schema/meta.ts).
import type { TypeDef } from '../schema/types.ts'
import { TERM_FIELD_NAMES } from './expand.ts'
import { isObj } from '../lib/json.ts'

interface TaxIssue { path: string; message: string }

/** Checks the `taxonomy` option of a document type and that its own fields do not reuse the built-in term field names. */
export function checkTaxonomyType(t: TypeDef, path: string): TaxIssue[] {
  const issues: TaxIssue[] = []
  const o = t.taxonomy as unknown
  const p = `${path}.taxonomy`
  if (!isObj(o)) return [{ path: p, message: 'taxonomy must be an object: { "hierarchical"?: true, "maxDepth"?: 3 }' }]
  if (t.type !== 'document') issues.push({ path: p, message: 'Only document types can be taxonomies' })
  for (const k of Object.keys(o)) if (k !== 'hierarchical' && k !== 'maxDepth') issues.push({ path: `${p}.${k}`, message: `Unknown taxonomy option "${k}" (hierarchical, maxDepth)` })
  if (o.hierarchical !== undefined && typeof o.hierarchical !== 'boolean') issues.push({ path: `${p}.hierarchical`, message: 'hierarchical must be true or false' })
  if (o.maxDepth !== undefined) {
    if (!Number.isInteger(o.maxDepth) || (o.maxDepth as number) < 1 || (o.maxDepth as number) > 20) issues.push({ path: `${p}.maxDepth`, message: 'maxDepth must be an integer from 1 to 20' })
    else if (!o.hierarchical) issues.push({ path: `${p}.maxDepth`, message: 'maxDepth only applies to hierarchical taxonomies; set "hierarchical": true' })
  }
  if (t.singleton) issues.push({ path: `${path}.singleton`, message: 'A taxonomy holds many terms and cannot be a singleton' })
  ;(Array.isArray(t.fields) ? t.fields : []).forEach((f, i) => {
    if (isObj(f) && (TERM_FIELD_NAMES as readonly string[]).includes(String(f.name))) {
      issues.push({ path: `${path}.fields[${i}].name`, message: `"${f.name}" is built into every term (${TERM_FIELD_NAMES.filter((n) => n !== 'mergedInto').join(', ')}); pick another name for the extra field` })
    }
  })
  return issues
}
