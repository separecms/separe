// TES-894: discussions and their replies in the Trash and the retention job (src/content/lifecycle.ts). They are the
// project's, not a dataset's. The job also runs while the module is off.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { TeamTrashItem } from '../content/lifecycle.ts'
import type { PageInfo } from '../lib/paging.ts'
import type { CommentView } from '../comments/service.ts'
import { excerpt } from '../workspace/format.ts'
import { discussions, type DCtx } from './service.ts'

const dctx = (ctx: Ctx): DCtx => ({ project: ctx.project, access: ctx.access })
/** A discussion's id, or a reply's. */
const isDiscussion = (id: string) => id.startsWith('dsc_')

function trashed(app: App, ctx: Ctx): TeamTrashItem[] {
  const svc = discussions(app)
  const out: TeamTrashItem[] = []
  type Trashed = { trashed?: { at: string; by: string; expiresAt: string | null } }
  for (let page = 1; page <= 100; page++) {
    const r = svc.list(dctx(ctx), { trashed: true, page, pageSize: 100 }) as unknown as PageInfo & {
      discussions: ({ id: string; title: string; author: { name: string } } & Trashed)[]
      posts?: (CommentView & { discussionId: string; discussionTitle: string; number: number })[]
    }
    for (const d of r.discussions) {
      if (!d.trashed) continue
      out.push({ id: d.id, kind: 'discussion', title: d.title, on: null, author: d.author.name, deletedAt: d.trashed.at, deletedBy: d.trashed.by, expiresAt: d.trashed.expiresAt, can: { restore: true, purge: true } })
    }
    // Replies in the Trash of discussions that are not (the same on every page).
    if (page === 1) for (const p of r.posts ?? []) {
      out.push({ id: p.id, kind: 'post', title: excerpt(p), on: { id: p.discussionId, title: p.discussionTitle }, author: p.author.name, deletedAt: p.trashed!.at, deletedBy: p.trashed!.by, expiresAt: p.trashed!.expiresAt, can: { restore: true, purge: true } })
    }
    if (page >= r.pages) break
  }
  return out
}

export function installDiscussionLifecycle(app: App) {
  app.content.lifecycle.addTrash({
    kind: 'discussions', modules: ['workspace.discussions'],
    list: (ctx) => trashed(app, ctx),
    restore(ctx, id) {
      if (isDiscussion(id)) { discussions(app).restore(dctx(ctx), id); return 'discussion' }
      discussions(app).restorePost(dctx(ctx), id)
      return 'post'
    },
    purge: (ctx, id, o) => (isDiscussion(id)
      ? { kind: 'discussion', ...discussions(app).purge(dctx(ctx), id, o) }
      : { kind: 'post', ...discussions(app).purgePost(dctx(ctx), id, o) }),
  })
  app.content.lifecycle.addRetention({
    id: 'discussions', counts: 'discussionsExpired',
    project: (projectId, before, dryRun) => discussions(app).retain(projectId, before, dryRun),
    sweep: (projectId, before) => { discussions(app).retain(projectId, before, false) },
  })
}
