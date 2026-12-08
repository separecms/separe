// TES-517 C13: a selection of a dataset export. The archive (src/dataops/archive.ts) is the only document archive;
// `types`, `ids` and a GROQ-lite `query` narrow it to some documents, which then carry only the media they use.
//   ids         document ids (published ids; both versions come along) and asset ids
//   query       a GROQ-lite query, run as the caller on the raw perspective; every _id in its result is selected
//   references  "direct" adds the documents the selected ones reference (one level)
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import { collectRefs } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { baseId, isAssetDoc } from './core.ts'

export type References = 'none' | 'direct'
/** A resolved selection: explicit ids are checked (404 when one is not in the export), query ids are not. */
export interface Selection { ids: string[]; strict: Set<string>; references: References }

const list = (v: unknown, name: string): string[] | undefined => {
  if (v === undefined || v === null || v === '') return undefined
  const arr = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : null
  if (!arr || arr.some((x) => typeof x !== 'string')) throw badRequest(`${name} must be a list of ids (an array, or comma-separated)`)
  const out = (arr as string[]).map((x) => x.trim()).filter(Boolean)
  return out.length ? out : undefined
}

/** True when the input names a selection (ids or query). */
export const hasSelection = (input: { ids?: unknown; query?: unknown }) => !!list(input.ids, 'ids') || (typeof input.query === 'string' && !!input.query.trim())

/**
 * The selection of an export request (query string or JSON body), or undefined for the whole dataset. The query runs
 * as the caller (ctx), so it finds only what they may read.
 */
export function resolveSelection(app: App, ctx: Ctx, input: { ids?: unknown; query?: unknown; references?: unknown }): Selection | undefined {
  const ids = list(input.ids, 'ids')
  const query = typeof input.query === 'string' && input.query.trim() ? input.query.trim() : undefined
  if (input.query !== undefined && input.query !== null && input.query !== '' && typeof input.query !== 'string') throw badRequest('query must be a GROQ-lite query string')
  const references = (input.references ?? 'none') as References
  if (references !== 'none' && references !== 'direct') throw badRequest('references must be "none" or "direct"')
  if (!ids && !query) {
    if (input.references !== undefined && references === 'direct') throw badRequest('references needs a selection: pass ids or query')
    return undefined
  }
  const strict = new Set((ids ?? []).map(baseId))
  const found = new Set(strict)
  if (query) {
    // A query that does not parse answers 400 query_parse_error, as on the query route.
    const result: unknown = app.content.query(ctx, query, {}, 'raw').result
    const items = Array.isArray(result) ? result : result === null || result === undefined ? [] : [result]
    for (const x of items) {
      const id = typeof x === 'string' ? x : isObj(x) && typeof x._id === 'string' ? x._id : null
      if (id) found.add(baseId(id))
    }
  }
  return { ids: [...found], strict, references }
}

/**
 * The documents of a selection, from the documents an export would hold anyway (already filtered by the caller's
 * access, drafts and types): both versions of each selected document, with `references: "direct"` the documents they
 * reference, and only the asset documents they use or that were selected by id.
 */
export function selectDocs(docs: Doc[], sel: Selection): Doc[] {
  const byBase = new Map<string, Doc[]>()
  for (const d of docs) {
    const b = baseId(d._id)
    const l = byBase.get(b)
    if (l) l.push(d); else byBase.set(b, [d])
  }
  const missing = [...sel.strict].filter((id) => !byBase.has(id))
  if (missing.length) {
    throw new SepareError(404, 'not_found', `Not in this export: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ` and ${missing.length - 10} more` : ''}`, {
      details: { ids: missing.slice(0, 50) },
      hint: 'Pass ids of documents or assets in this dataset that you may read (the published id, without "drafts."), and check the types and drafts options',
    })
  }
  const keep = new Set<string>()
  const assets = new Set<string>()
  const take = (b: string) => {
    const l = byBase.get(b)
    if (!l) return false
    if (l.some(isAssetDoc)) assets.add(b)
    else keep.add(b)
    return true
  }
  for (const b of sel.ids) take(b)
  if (sel.references === 'direct') {
    for (const b of [...keep]) for (const d of byBase.get(b)!) for (const r of collectRefs(d)) take(baseId(r.id))
  }
  for (const b of keep) for (const d of byBase.get(b)!) for (const r of collectRefs(d)) if (byBase.get(r.id)?.some(isAssetDoc)) assets.add(r.id)
  return docs.filter((d) => keep.has(baseId(d._id)) || (isAssetDoc(d) && assets.has(d._id)))
}
