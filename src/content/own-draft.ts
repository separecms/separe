// TES-956: who may not publish deletes one thing: a draft they created themselves that was never published. The server
// answers from its own records, never from what a request or a document says:
//
//   who       a person signed in to the Studio (not an agent, a token or a "see as" session) who may edit the type
//   creator   the first write of the document in the write log is theirs, without an agent, at its `_createdAt`. The log
//             is never pruned and edits do not merge in it, as they do in the history
//   never     no write of the log touched a published version since then, and the history holds none
//   free      no open release holds a version of it and no schedule waits for it: deleting it would change those too
//
// Records that are missing or too long to read mean no. The write pipeline still checks the type scope, private types,
// restricted and locked documents, references and frozen datasets, as for any delete.
import type { ContentService } from './service.ts'
import { baseOf, draftOf, type Ctx } from './types.ts'
import { can } from '../auth/permissions.ts'
import { isPerson } from '../ai/provenance.ts'

/**
 * `_createdAt` is set when a write begins, the log's time when it commits: the creation is the first write at or after
 * `_createdAt`, and soon after it. What came before belongs to an earlier document with the same id.
 */
const SAME_WRITE_MS = 5_000
const MAX_HISTORY = 1000

export function mayDeleteOwnDraft(svc: ContentService, ctx: Ctx, documentId: string): boolean {
  const id = baseOf(documentId)
  const { access, ds } = ctx
  if (!isPerson(access)) return false
  const raw = svc.store.load(ds)
  const draft = raw.get(draftOf(id))
  if (!draft || raw.has(id) || !svc.canRead(ctx, draft) || !can(access, 'content:write', ds.name, draft._type)) return false
  if (svc.releases?.holds(ds, id)) return false
  const created = Date.parse(String(draft._createdAt ?? ''))
  if (!Number.isFinite(created)) return false
  const log = svc.store.writesTo(ds, [id], new Date(created).toISOString())?.get(id)
  const first = log?.[0]
  if (!first || log.some((w) => w.createdAt === first.createdAt && (w.author !== access.author || w.agent)) || Date.parse(first.createdAt) > created + SAME_WRITE_MS) return false
  if (log.some((w) => w.published.has(id))) return false
  const history = svc.store.history(ds, id, MAX_HISTORY)
  return history.length < MAX_HISTORY && !history.some((r) => r.version === 'published')
}
