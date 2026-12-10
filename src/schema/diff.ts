// Classifies schema changes as safe or breaking (internal/ARCHITECTURE.md §5.3).
// TES-758: the comparison of one type and its fields is ./diff-type.ts (Studio-safe), so the type builder counts its
// unsaved changes the way the save review lists them; this file adds the schema-wide part and the expansion.
import type { SchemaDefinition } from './types.ts'
import { expandSchema } from './fields/index.ts' // WS-H: taxonomy term fields
import { featuredImageField } from './featured.ts' // 0.43 (TES-413)
import { correctionsField } from './corrections.ts' // TES-567
import { diffType, type SchemaChange } from './diff-type.ts'

export type { SchemaChange }

export function diffSchemas(prev: SchemaDefinition, next: SchemaDefinition): SchemaChange[] {
  const changes: SchemaChange[] = []
  // WS-H: compare the expanded schemas so built-in term fields and terms→reference fields diff like any other field.
  const prevKinds = new Map(prev.types.map((t) => [t.name, t]))
  const nextKinds = new Map(next.types.map((t) => [t.name, t]))
  prev = expandSchema(prev)
  next = expandSchema(next)
  const prevTypes = new Map(prev.types.map((t) => [t.name, t]))
  const nextTypes = new Map(next.types.map((t) => [t.name, t]))
  for (const [name] of prevTypes) if (!nextTypes.has(name)) changes.push({ kind: 'type_removed', path: name, breaking: true })
  for (const [name, t] of nextTypes) {
    const old = prevTypes.get(name)
    if (!old) { changes.push({ kind: 'type_added', path: name, breaking: false }); continue }
    diffType(old, t, changes, { as: { old: prevKinds.get(name)!, next: nextKinds.get(name)! }, featuredImageField, correctionsField })
  }
  return changes
}
