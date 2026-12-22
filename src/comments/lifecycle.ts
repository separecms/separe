// TES-894: comments in the Trash and the retention job (src/content/lifecycle.ts). Installed with the comments
// (src/comments/service.ts); the job also runs while the module is off.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { TeamTrashItem } from '../content/lifecycle.ts'
import type { PageInfo } from '../lib/paging.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { documentTitle } from '../schema/title.ts'
import { plainText } from './format.ts'
import { comments, type CommentView } from './service.ts'

/** The start of a comment's text, for a Trash row. */
export const excerpt = (v: CommentView): string => {
  const names = new Map(v.mentions.map((m) => [m.id, m.name]))
  const text = plainText(v.body.replace(/<@([A-Za-z0-9_-]{1,64})>/g, (_, id: string) => `@${names.get(id) ?? 'someone'}`))
  if (text) return text.length > 140 ? `${text.slice(0, 139)}…` : text
  return v.attachments.length ? `${v.attachments.length} file${v.attachments.length === 1 ? '' : 's'}` : ''
}

function trashed(app: App, ctx: Ctx): TeamTrashItem[] {
  const svc = comments(app)
  const schema = app.schemas.get(ctx.project.id)
  const raw = app.store.load(ctx.ds)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const out: TeamTrashItem[] = []
  for (let page = 1; page <= 50; page++) {
    const r = svc.list(ctx, { trashed: true, page, pageSize: 200 }) as { trashed: CommentView[] } & PageInfo
    for (const v of r.trashed) {
      const doc = raw.get(`drafts.${v.documentId}`) ?? raw.get(v.documentId)
      out.push({
        id: v.id, kind: 'comment', title: excerpt(v),
        on: { id: v.documentId, type: v.documentType, title: documentTitle(schema.get(v.documentType), doc, locale) || v.documentId },
        author: v.author.name, deletedAt: v.trashed!.at, deletedBy: v.trashed!.by, expiresAt: v.trashed!.expiresAt,
        can: { restore: v.can.restore, purge: v.can.purge },
      })
    }
    if (page >= r.pages) break
  }
  return out
}

export function installCommentLifecycle(app: App) {
  const { lifecycle } = app.content
  // TES-521: a document gone for good takes its comments.
  lifecycle.purge.add('comments', (ds, rows) => () => { comments(app).forgetDocuments(ds, rows.filter((r) => !ASSET_TYPES.has(r.type)).map((r) => r.id)) })
  // Comments on documents need the comments module, on notes the notes module.
  lifecycle.addTrash({
    kind: 'comments', modules: ['comments', 'notes'],
    list: (ctx) => trashed(app, ctx),
    restore: (ctx, id) => { comments(app).restore(ctx, id); return 'comment' },
    purge: (ctx, id, o) => ({ kind: 'comment', ...comments(app).purge(ctx, id, o) }),
  })
  lifecycle.addRetention({
    id: 'comments', counts: 'commentsExpired',
    dataset(ds, before, dryRun) {
      const expired = comments(app).expireTrashed(ds, before, dryRun)
      if (!dryRun) comments(app).forgetMissing(ds) // comments of documents gone for good
      return expired
    },
    sweep: (projectId, before) => { comments(app).retain(projectId, before, false) },
  })
}
