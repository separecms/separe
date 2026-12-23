// TES-533: bulk actions on selected documents (server: src/content/bulk.ts, POST /p/:pid/v1/data/bulk/:dataset).
// One request checks or runs one action on many documents and answers per document; the Studio sends the dry run
// first, then runs the documents that passed in small batches so it can show progress and stop.
import { api, rememberOwnTransaction } from './api'
import type { FieldDef, TypeDef } from './types'

export type BulkAction = 'publish' | 'unpublish' | 'trash' | 'addToRelease' | 'setField' | 'runAction'
export interface BulkOutcome {
  id: string; type: string | null; title: string; status: 'ok' | 'skipped'
  code?: string; message?: string; hint?: string; details?: unknown; transactionId?: string
  /** TES-688 (publish): already published, of a type with a corrections log: it can take a note for readers. */
  correctionLog?: true
  /** TES-688 (publish with a note): the note is (dry run: would be) added with the publish. */
  correction?: true
}
export interface BulkResult {
  action: BulkAction; dryRun: boolean; total: number; ok: number; skipped: number; reasons: Record<string, number>; results: BulkOutcome[]
  release?: { id: string | null; title: string; state: string; created: boolean }
  field?: { name: string; path: string; type: string; value: unknown }
  savedAction?: { id: string; title: string; type: string }
  correction?: { kind: string; text: string; documents: number }
}
export interface BulkBody { ids: string[]; action: BulkAction; params?: Record<string, unknown>; dryRun?: boolean }

/** The server's limits: documents per request, and per request that runs an AI action. */
export const MAX_BULK = 500

export const bulkApi = (pid: string, ds: string) => ({
  run: (body: BulkBody) => api<BulkResult>(`/p/${pid}/v1/data/bulk/${encodeURIComponent(ds)}`, { method: 'POST', body }).then((r) => {
    for (const x of r.results) rememberOwnTransaction(x.transactionId) // live events of these writes only refresh lists
    return r
  }),
})

/** Readable names of the skip reasons (the codes are the server's). */
export const SKIP_REASONS: Record<string, string> = {
  not_found: 'Not found',
  type_not_allowed: 'Not allowed for your role',
  already_published: 'Already published',
  not_published: 'Not published',
  already_in_release: 'Already in the release',
  unchanged: 'Nothing to change',
  unknown_field: 'Type has no such field',
  field_not_settable: 'Field cannot be set in bulk',
  validation_failed: 'Validation errors',
  reference_integrity: 'Referenced by published documents',
  page_has_children: 'Page has sub-pages',
  translation_integrity: 'Has translations',
  ai_action_wrong_type: 'Action is for another type',
  path_conflict: 'URL already taken',
  revision_mismatch: 'Changed meanwhile',
  review_required: 'Needs a review first',
  stopped: 'Not run (stopped)',
  document_out_of_scope: 'Outside what you can change', // TES-583
  field_not_writable: 'A field you cannot change',
  publish_out_of_scope: 'Has changes you cannot publish',
}
export const reasonLabel = (code: string | undefined) => (code && SKIP_REASONS[code]) || (code ? code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : 'Skipped')

/** Field types "Set a field" writes (the server's SETTABLE_FIELD_TYPES; taxonomy terms pick from a tree, so not here). */
const SETTABLE = new Set(['string', 'text', 'number', 'boolean', 'date', 'datetime', 'url', 'email', 'reference', 'user', 'byline'])
export const settableFields = (t: TypeDef): FieldDef[] =>
  t.fields.filter((f) => SETTABLE.has(f.type) && f.readOnly !== true && f.hidden !== true && !(f as { taxonomy?: unknown }).taxonomy && !f.name.startsWith('_'))

/** Fields every type of the selection has (by name and field type), for "Set a field" on a list of several types. */
export function commonSettable(types: TypeDef[]): FieldDef[] {
  if (!types.length) return []
  const [first, ...rest] = types
  return settableFields(first).filter((f) => rest.every((t) => settableFields(t).some((g) => g.name === f.name && g.type === f.type)))
}
