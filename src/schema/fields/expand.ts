// The schema the content pipeline uses (0.17): stored types as written, plus the built-in term fields of taxonomies
// (document types with `taxonomy`) and the term markers on references to them (src/taxonomy/expand.ts). There are no
// sugar field types any more: every field type is stored as written.
import './types/index.ts'
import { expandSchema as expandTaxonomies, type ExpandOptions } from '../../taxonomy/expand.ts'
import type { SchemaDefinition } from '../types.ts'

export function expandSchema(def: SchemaDefinition, opts: ExpandOptions = {}): SchemaDefinition {
  if (!def?.types) return def
  return expandTaxonomies(def, opts)
}
