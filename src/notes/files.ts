// TES-586 (security review of notes as pages): the private files of notes outside the live store, found by real
// references only. A file id typed as text in a note (`see private-image-…`) is no reference: matching ids in the
// stored JSON text would let any writer claim another person's file. Used by ContentService.noteOnlyAssets (who reads
// a file the history of a note holds), the GDPR erase (src/notes/erase.ts) and the Trash's purge (src/content/trash.ts).
import type { App } from '../server/context.ts'
import type { Dataset, Project } from '../store/types.ts'
import type { Ctx } from '../content/types.ts'
import { stmt } from '../store/sqlite/db.ts'
import { builtinFileSources, type SourceFile } from '../files/registry.ts'
import { systemAccess } from '../dataops/core.ts'

type Db = Parameters<typeof stmt>[0]

/** The private file ids a stored value references: `_ref` of a reference or an asset, never text. */
export function privateRefs(v: unknown, out: Set<string> = new Set(), depth = 0): Set<string> {
  if (depth > 40 || v === null || typeof v !== 'object') return out
  if (Array.isArray(v)) { for (const x of v) privateRefs(x, out, depth + 1); return out }
  const o = v as Record<string, unknown>
  if (typeof o._ref === 'string' && o._ref.startsWith('private-')) out.add(o._ref)
  for (const k in o) if (k !== '_ref') privateRefs(o[k], out, depth + 1)
  return out
}

/** The private files the revisions of these documents reference, by document id (indexed: dataset and document). */
export function revisionFiles(db: Db, datasetId: string, ids: string[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400)
    if (!chunk.length) continue
    const rows = stmt(db, `SELECT document_id, snapshot FROM revisions WHERE dataset_id = ? AND document_id IN (${chunk.map(() => '?').join(',')}) AND snapshot LIKE ?`)
      .all(datasetId, ...chunk, '%private-%') as { document_id: string; snapshot: string | null }[]
    for (const r of rows) {
      let doc: unknown
      try { doc = JSON.parse(String(r.snapshot ?? 'null')) } catch { continue }
      const files = privateRefs(doc)
      if (!files.size) continue
      const set = out.get(r.document_id) ?? new Set<string>()
      for (const f of files) set.add(f)
      out.set(r.document_id, set)
    }
  }
  return out
}

/**
 * Delete these private files where nothing holds them any more (the private documents' file source deletes only files
 * in state "unused": no document, no earlier version, no Trash, no waiting change). Runs as the server.
 */
export function dropUnusedPrivateFiles(app: App, project: Project, ds: Dataset, ids: Iterable<string>): void {
  const files = [...new Set(ids)].filter((id) => id.startsWith('private-') && app.store.load(ds).get(id)?.private === true)
  const source = builtinFileSources().find((s) => s.id === 'private')
  if (!files.length || !source?.delete) return
  const ctx: Ctx = { project, ds, access: systemAccess(project.id, 'system:note-files') }
  Promise.resolve(source.delete(app, ctx, files.map((id) => ({ id }) as SourceFile), { dryRun: false }))
    .catch((e: Error) => console.error('[separe] removing unused note files failed:', e.message))
}

/** The private files the earlier versions of a dataset's notes (live and in the Trash) reference. */
export function notesHistoryFiles(app: App, ds: Dataset): Set<string> {
  const ids = [...app.content.view(ds, 'raw').byType('separe.note')].map((d) => d._id)
  try { for (const r of app.store.trashList(ds, { types: ['separe.note'], limit: 10_000, offset: 0 }).rows) ids.push(r.id) } catch { /* a store without the Trash */ }
  const out = new Set<string>()
  try { for (const set of revisionFiles(app.admin.db, ds.id, ids).values()) for (const f of set) out.add(f) } catch { /* a store without revisions */ }
  return out
}
