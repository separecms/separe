// TES-587: comment attachments as a file source (src/workspace/attachments.ts holds the files; src/files/registry.ts the
// source contract). Files of comments the caller's role could read: the comment's document must be readable (type
// scope, private content); pending uploads (never sent) and files of comments in the Trash are listed too, since a
// files:manage holder looks after them. Deleting removes the file from its comment (a comment that keeps neither text
// nor files says so), or drops a pending upload; the blob goes when no other attachment of the project uses it.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/types.ts'
import { registerFileSource, type FileSource, type SourceFile, type FileState, type DeleteOutcome } from '../registry.ts'
import { stmt, tx } from '../../store/sqlite/db.ts'
import { attachmentBlobKey, commentAttachments, type AttachmentRow } from '../../workspace/attachments.ts'
import { blobLocalPath } from '../../media/media.ts'
import { documentTitle } from '../../schema/title.ts'
import { can } from '../../auth/permissions.ts'
import { assertDatasetWritable } from '../../content/freeze.ts'

/** The text a comment keeps when an administrator removed its only file and it had no text. */
export const FILE_REMOVED_BODY = '_(A file was removed from this comment.)_'

interface Joined extends AttachmentRow {
  c_document_id: string | null; c_document_type: string | null; c_thread_id: string | null; c_deleted_at: string | null; c_purged_at: string | null; c_document_created_at: string | null
}
const n = (v: unknown) => Number(v ?? 0)

const SELECT = `SELECT a.*, c.document_id AS c_document_id, c.document_type AS c_document_type, c.thread_id AS c_thread_id, c.deleted_at AS c_deleted_at,
  c.purged_at AS c_purged_at, c.document_created_at AS c_document_created_at FROM comment_attachments a LEFT JOIN comments c ON c.id = a.comment_id`

function view(app: App, ctx: Ctx, r: Joined): SourceFile | undefined {
  let state: FileState = 'live'
  const base: Omit<SourceFile, 'state' | 'usedIn'> = {
    id: r.id, name: r.name, mimeType: r.mime, size: n(r.size), createdAt: r.created_at, private: true,
    uploadedBy: r.uploaded_by.startsWith('tok_') ? { kind: 'token', id: r.uploaded_by } : { kind: 'user', id: r.uploaded_by },
    ...(r.width ? { width: n(r.width), height: n(r.height) } : {}), ...(r.pages ? { pages: n(r.pages) } : {}),
  }
  if (!r.comment_id) return { ...base, state: 'pending', usedIn: [] }
  if (!r.c_document_id || r.c_purged_at) return undefined // the row goes with its comment; a purged one keeps none
  // The comment's document as the caller may read it: its draft, else the published version. A document that is gone
  // (in the Trash, deleted) hides its comments: the file is then "in the Trash" for readers of that type.
  const raw = app.store.load(ctx.ds)
  const doc = raw.get(`drafts.${r.c_document_id}`) ?? raw.get(r.c_document_id)
  const sameDoc = !!doc && doc._type === r.c_document_type && (typeof doc._createdAt === 'string' ? doc._createdAt : '') === r.c_document_created_at
  let label: string | null = null
  if (sameDoc) {
    if (!app.content.canRead(ctx, doc)) return undefined
    label = documentTitle(app.schemas.get(ctx.project.id).get(doc!._type), doc!, ctx.project.settings.i18n.defaultLanguage) || null
  } else if (!can(ctx.access, 'content:read', ctx.ds.name, r.c_document_type ?? undefined) || app.content.hiddenIn(ctx).has(r.c_document_id)) return undefined // TES-556
  if (!sameDoc || r.c_deleted_at) state = 'trashed'
  return {
    ...base, state,
    usedIn: [{ kind: 'comment', id: r.c_thread_id ?? r.comment_id, commentId: r.comment_id, label, documentId: r.c_document_id, documentType: r.c_document_type ?? undefined, ...(state === 'trashed' ? { trashed: true } : {}) }],
  }
}

export const commentsFileSource: FileSource = {
  id: 'comments',
  label: 'Comment attachments',
  description: 'Files attached to comments (screenshots, PDFs, office documents), including uploads that were never sent and files of comments in the Trash.',
  deleteRule: 'The file is removed from its comment (the comment stays); an upload that was never sent is dropped.',
  blobPrefixes: ['comments/'],

  list(app, ctx) {
    const rows = stmt(app.admin.db, `${SELECT} WHERE a.dataset_id = ? ORDER BY a.created_at DESC, a.id`).all(ctx.ds.id) as unknown as Joined[]
    const out: SourceFile[] = []
    for (const r of rows) { const v = view(app, ctx, r); if (v) out.push(v) }
    return out
  },

  get(app, ctx, id) {
    if (!/^catt_[A-Za-z0-9_-]{1,60}$/.test(id)) return undefined
    const r = stmt(app.admin.db, `${SELECT} WHERE a.id = ? AND a.dataset_id = ?`).get(id, ctx.ds.id) as unknown as Joined | undefined
    return r && r.project_id === ctx.project.id ? view(app, ctx, r) : undefined
  },

  async open(app, ctx, file) {
    const r = commentAttachments(app).row(file.id)
    if (!r || r.dataset_id !== ctx.ds.id || r.project_id !== ctx.project.id) return null
    const path = await blobLocalPath(app.privateBlobs, attachmentBlobKey(ctx.project.id, r.file))
    return path ? { path } : null
  },

  async delete(app, ctx, files, o): Promise<DeleteOutcome> {
    const out: DeleteOutcome = { deleted: [], skipped: [] }
    if (!files.length) return out
    assertDatasetWritable(app.admin, ctx.project.id, ctx.ds.name)
    if (o.dryRun) return { deleted: files.map((f) => f.id), skipped: [] }
    return deleteAttachmentFiles(app, ctx, files, (r) => r.dataset_id === ctx.ds.id)
  },

  storage(app, organizationId) {
    return app.identity.orgs.commentFileRows(organizationId).map((r) => ({ projectId: r.projectId, key: r.file, size: r.size }))
  },

  references(app, projectId) {
    const rows = stmt(app.admin.db, 'SELECT DISTINCT file FROM comment_attachments WHERE project_id = ?').all(projectId) as { file: string }[]
    return new Set(rows.map((r) => attachmentBlobKey(projectId, r.file)))
  },

  async expire(app, now) {
    let k = 0
    const att = commentAttachments(app)
    for (const p of app.admin.listProjects()) k += await att.expirePending(p.id, now)
    return k
  },
}

registerFileSource(commentsFileSource)

/** Delete attachment rows and their blobs; `owns` says which rows belong to the calling source (the others are skipped as gone). */
export async function deleteAttachmentFiles(app: App, ctx: Ctx, files: SourceFile[], owns: (r: AttachmentRow) => boolean): Promise<DeleteOutcome> {
  const out: DeleteOutcome = { deleted: [], skipped: [] }
  const att = commentAttachments(app)
  const db = app.admin.db
  const blobs: string[] = []
  tx(db, () => {
    for (const f of files) {
      const r = att.row(f.id)
      if (!r || !owns(r)) { out.skipped.push({ id: f.id, code: 'not_found', reason: 'The file is gone' }); continue }
      stmt(db, 'DELETE FROM comment_attachments WHERE id = ?').run(r.id)
      blobs.push(r.file)
      out.deleted.push(f.id)
      if (!r.comment_id) continue
      // A comment that keeps neither text nor files would show nothing: it says what happened instead.
      const left = n((stmt(db, 'SELECT COUNT(*) AS n FROM comment_attachments WHERE comment_id = ?').get(r.comment_id) as { n: unknown }).n)
      if (!left) stmt(db, "UPDATE comments SET body = ? WHERE id = ? AND body = ''").run(FILE_REMOVED_BODY, r.comment_id)
    }
  })
  await att.dropUnused(ctx.project.id, blobs)
  return out
}
