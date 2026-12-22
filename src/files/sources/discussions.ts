// TES-585: discussion attachments as a file source (TES-587 registry: src/files/registry.ts). The files of the posts of
// project discussions live in the comment attachment store with no dataset (src/workspace/attachments.ts,
// discussionScope). Discussions are project-wide, so they are listed once, under the project's default dataset, to a
// caller who may read discussions by the API's rule (src/discussions/access.ts; and while the module is on). Pending uploads (never sent) and files of posts or
// discussions in the Trash are listed too. Deleting removes the file from its post (a post that keeps neither text nor
// files says so), or drops a pending upload; the blob goes when no other attachment of the project uses it. The blobs
// share private/<project>/comments/ with comment files (content-addressed): the comments source groups that prefix in
// the orphans report, and both keep every file a row still names.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/types.ts'
import { registerFileSource, type FileSource, type SourceFile, type FileState, type DeleteOutcome } from '../registry.ts'
import { stmt } from '../../store/sqlite/db.ts'
import { attachmentBlobKey, commentAttachments, type AttachmentRow } from '../../workspace/attachments.ts'
import { blobLocalPath } from '../../media/media.ts'
import { readsDiscussions } from '../../discussions/access.ts'
import { moduleEnabled } from '../../modules.ts'
import { DISCUSSION_TYPE } from '../../discussions/type.ts'
import { deleteAttachmentFiles } from './comments.ts'

interface Joined extends AttachmentRow {
  c_document_id: string | null; c_document_type: string | null; c_deleted_at: string | null; c_purged_at: string | null
  d_title: string | null; d_deleted_at: string | null; d_thread_id: string | null
}
const n = (v: unknown) => Number(v ?? 0)

const SELECT = `SELECT a.*, c.document_id AS c_document_id, c.document_type AS c_document_type, c.deleted_at AS c_deleted_at, c.purged_at AS c_purged_at,
  d.title AS d_title, d.deleted_at AS d_deleted_at, d.thread_id AS d_thread_id
  FROM comment_attachments a LEFT JOIN comments c ON c.id = a.comment_id LEFT JOIN discussions d ON d.id = c.document_id`

/**
 * Discussions show under the project's default dataset only (they have none), to callers who may read them. A signed
 * URL from a list answer is opened as the system (src/files/service.ts locateSigned): the signature stands for the
 * reader it was issued to (0.121: such links answered 404).
 */
const isSystem = (ctx: Ctx) => ctx.access.principal.kind === 'anonymous' && ctx.access.author === 'system:files'
const here = (app: App, ctx: Ctx) => ctx.ds.name === ctx.project.settings.defaultDataset && moduleEnabled(app, 'workspace.discussions', ctx.project.id) && (readsDiscussions(ctx.access) || isSystem(ctx)) // the discussion API's rule

function view(r: Joined): SourceFile | undefined {
  const base: Omit<SourceFile, 'state' | 'usedIn'> = {
    id: r.id, name: r.name, mimeType: r.mime, size: n(r.size), createdAt: r.created_at, private: true,
    uploadedBy: r.uploaded_by.startsWith('tok_') ? { kind: 'token', id: r.uploaded_by } : { kind: 'user', id: r.uploaded_by },
    ...(r.width ? { width: n(r.width), height: n(r.height) } : {}), ...(r.pages ? { pages: n(r.pages) } : {}),
  }
  if (!r.comment_id) return { ...base, state: 'pending', usedIn: [] }
  if (r.c_document_type !== DISCUSSION_TYPE || !r.c_document_id || r.c_purged_at || r.d_title === null) return undefined
  const state: FileState = r.c_deleted_at || r.d_deleted_at ? 'trashed' : 'live'
  return {
    ...base, state,
    usedIn: [{ kind: 'discussion', id: r.c_document_id, commentId: r.comment_id, label: r.d_title, ...(state === 'trashed' ? { trashed: true } : {}) }],
  }
}

export const discussionsFileSource: FileSource = {
  id: 'discussions',
  label: 'Discussion attachments',
  description: 'Files attached to posts of the project discussions (screenshots, PDFs, office documents), including uploads that were never sent and files of posts or discussions in the Trash.',
  deleteRule: 'The file is removed from its post (the post stays); an upload that was never sent is dropped.',

  list(app, ctx) {
    if (!here(app, ctx)) return []
    const rows = stmt(app.admin.db, `${SELECT} WHERE a.project_id = ? AND a.dataset_id IS NULL ORDER BY a.created_at DESC, a.id`).all(ctx.project.id) as unknown as Joined[]
    const out: SourceFile[] = []
    for (const r of rows) { const v = view(r); if (v) out.push(v) }
    return out
  },

  get(app, ctx, id) {
    if (!here(app, ctx) || !/^catt_[A-Za-z0-9_-]{1,60}$/.test(id)) return undefined
    const r = stmt(app.admin.db, `${SELECT} WHERE a.id = ? AND a.project_id = ? AND a.dataset_id IS NULL`).get(id, ctx.project.id) as unknown as Joined | undefined
    return r ? view(r) : undefined
  },

  async open(app, ctx, file) {
    const r = commentAttachments(app).row(file.id)
    if (!r || r.dataset_id !== null || r.project_id !== ctx.project.id) return null
    const path = await blobLocalPath(app.privateBlobs, attachmentBlobKey(ctx.project.id, r.file))
    return path ? { path } : null
  },

  async delete(app, ctx, files, o): Promise<DeleteOutcome> {
    const out: DeleteOutcome = { deleted: [], skipped: [] }
    if (!files.length) return out
    if (o.dryRun) return { deleted: files.map((f) => f.id), skipped: [] }
    return deleteAttachmentFiles(app, ctx, files, (r) => r.dataset_id === null && r.project_id === ctx.project.id)
  },

  storage(app, organizationId) {
    return app.identity.orgs.commentFileRows(organizationId, 'discussions').map((r) => ({ projectId: r.projectId, key: r.file, size: r.size }))
  },

  references(app, projectId) {
    const rows = stmt(app.admin.db, 'SELECT DISTINCT file FROM comment_attachments WHERE project_id = ? AND dataset_id IS NULL').all(projectId) as { file: string }[]
    return new Set(rows.map((r) => attachmentBlobKey(projectId, r.file)))
  },
}

registerFileSource(discussionsFileSource)
