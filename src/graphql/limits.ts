// The GraphQL API: what an operation may ask for, checked on its text before the library validates it and before
// anything is read. The cost (from page sizes) is counted while the operation becomes a query (src/graphql/compile.ts).
import type { DocumentNode, FragmentDefinitionNode, SelectionSetNode } from 'graphql'
import { SepareError } from '../lib/errors.ts'

export const GRAPHQL_LIMITS = {
  /** Characters of the document. */
  document: 20_000,
  /** Levels of fields; an introspection query may go to twice that. */
  depth: 12,
  /** Fields and fragment spreads, each fragment counted every time it is used. */
  fields: 1_000,
  aliases: 50,
  /** Fields times the items of the lists they are in. */
  cost: 100_000,
}

export const tooComplex = (limit: keyof typeof GRAPHQL_LIMITS | 'introspection', message: string, hint: string, max?: number) =>
  new SepareError(400, 'graphql_too_complex', message, { details: { limit, max: max ?? GRAPHQL_LIMITS[limit as 'cost'] }, hint })

export function checkDocumentSize(source: string): void {
  if (source.length > GRAPHQL_LIMITS.document) throw tooComplex('document', `The GraphQL document has ${source.length.toLocaleString('en-US')} characters; the limit is ${GRAPHQL_LIMITS.document.toLocaleString('en-US')}`, 'Send the operation you run and its fragments only, and split a large page into several requests')
}

/** Counts every operation of the document, and the fragments no operation uses (they are validated too). Returns whether it reads the schema (`__schema`, `__type`). */
export function checkDocument(doc: DocumentNode): { introspects: boolean } {
  const fragments = new Map<string, FragmentDefinitionNode>()
  for (const d of doc.definitions) if (d.kind === 'FragmentDefinition') fragments.set(d.name.value, d)
  let fields = 0, aliases = 0, schemas = 0, types = 0
  const open = new Set<string>(), counted = new Set<FragmentDefinitionNode>()
  const walk = (set: SelectionSetNode, depth: number, max: number) => {
    if (depth > max) throw tooComplex('depth', `The operation is more than ${max} levels deep`, 'Read the deeper documents with a second request by id', max)
    for (const s of set.selections) {
      if (++fields > GRAPHQL_LIMITS.fields) throw tooComplex('fields', `The operation has more than ${GRAPHQL_LIMITS.fields.toLocaleString('en-US')} fields, counting a fragment every time it is used`, 'Ask for the fields the page shows, and split a large page into several requests')
      if (s.kind === 'Field') {
        if (s.alias && s.alias.value !== s.name.value && ++aliases > GRAPHQL_LIMITS.aliases) throw tooComplex('aliases', `The operation has more than ${GRAPHQL_LIMITS.aliases} aliases`, 'Read many documents with one list and a filter ("in") instead of one alias each')
        const meta = s.name.value === '__schema' || s.name.value === '__type'
        if ((s.name.value === '__schema' && ++schemas > 1) || (s.name.value === '__type' && ++types > 10)) throw tooComplex('introspection', 'The operation reads the schema too many times', 'Ask for __schema once and for __type at most 10 times, or download the schema (GET …/schema)', s.name.value === '__schema' ? 1 : 10)
        if (s.selectionSet) walk(s.selectionSet, depth + 1, meta ? GRAPHQL_LIMITS.depth * 2 : max)
      } else if (s.kind === 'InlineFragment') walk(s.selectionSet, depth, max)
      else {
        const f = fragments.get(s.name.value)
        if (f) spread(f, depth, max) // the validation reports an unknown fragment, and a circle
      }
    }
  }
  const spread = (f: FragmentDefinitionNode, depth: number, max: number) => {
    counted.add(f)
    if (open.has(f.name.value)) return
    open.add(f.name.value)
    walk(f.selectionSet, depth, max)
    open.delete(f.name.value)
  }
  for (const d of doc.definitions) if (d.kind === 'OperationDefinition') walk(d.selectionSet, 1, GRAPHQL_LIMITS.depth)
  for (const d of doc.definitions) if (d.kind === 'FragmentDefinition' && !counted.has(d)) spread(d, 1, GRAPHQL_LIMITS.depth)
  return { introspects: schemas + types > 0 }
}
