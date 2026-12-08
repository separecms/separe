// TES-482 (N2): the values of a document's rollups and formulas, computed over the reader's own view (the same view the
// reader's queries run on, so a rollup counts only documents the reader may read). Used by get_document { format: "text" } and the preview
// of the type builder; views and websites run the same `groq` inside their own queries.
import type { TypeDef } from './types.ts'
import type { DatasetView, Doc } from '../query/evaluate.ts'
import { evaluateIn } from '../query/evaluate.ts'
import { prepareQuery, queryBudget } from '../query/index.ts'
import { computedFields } from './computed.ts'

/**
 * `{ name: value }` of each computed field of the type that compiled (null when the expression reads nothing or fails
 * on this document). `names` narrows the fields; `timeZone` is the project's (now() in formulas, 0.93).
 */
export function computedValues(view: DatasetView, type: TypeDef, doc: Doc, names?: readonly string[], timeZone?: string | null): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const limit = queryBudget()
  for (const f of computedFields(type)) {
    if (names && !names.includes(f.name)) continue
    out[f.name] = computedValue(view, f.groq, doc, limit, timeZone)
  }
  return out
}

/** One compiled expression on one document (null when there is none, or it fails). */
export function computedValue(view: DatasetView, groq: unknown, doc: Doc, limit = queryBudget(), timeZone?: string | null): unknown {
  if (typeof groq !== 'string') return null
  try {
    const v = evaluateIn(prepareQuery(groq).ast, { data: view, params: {}, now: new Date().toISOString(), timeZone, budget: limit > 0 ? { left: limit, limit } : undefined }, doc)
    return v === undefined ? null : v
  } catch { return null }
}
