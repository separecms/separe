// TES-649: the one Trash for the team's things, next to deleted documents and media (src/content/trash.ts): deleted
// comments (the comments module), notes (the notes module; a person sees their own, a project admin also the shared
// ones) and discussions with their replies (the discussions module). The Trash routes serve them with `kind`
// (src/server/routes/trash.ts: GET …/trash/<dataset>?kind=comments, POST …/trash/<dataset>/restore { kind, id | ids },
// POST …/purge { kind, id | ids }); each service keeps its own rules (who may restore or delete for good, the module
// switch, the read access to the document), so the Trash only lists and dispatches. Each kind is added by its feature
// (`app.content.lifecycle.addTrash`, src/content/lifecycle.ts). TES-660: whoever may restore a
// note, a discussion or a reply may also delete it for good; comments are deleted for good by project admins.
//
// Discussions are the project's, not a dataset's: they show in the Trash of every dataset.
import type { App } from '../server/context.ts'
import type { Ctx } from './types.ts'
import type { TeamTrashItem, TeamTrashKind } from './lifecycle.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { pageInfo, readPaging } from '../lib/paging.ts'
import { moduleDisabled, moduleEnabled } from '../modules.ts'

/** The kind of that name, its module on; anything else is a refusal. */
function kindOf(app: App, ctx: Ctx, kind: string): TeamTrashKind {
  const k = app.content.lifecycle.trashKinds.find((x) => x.kind === kind)
  if (!k) throw badRequest(`There is no Trash of ${kind}`, { kind })
  if (!k.modules.some((m) => moduleEnabled(app, m, ctx.project.id))) throw moduleDisabled(k.modules[0], ctx.project.id)
  return k
}

/** The deleted things of one kind the caller may restore, newest first (`order: "asc"` reverses), paged. */
export function listTeamTrash(app: App, ctx: Ctx, kind: string, q: { q?: string; page?: unknown; pageSize?: unknown; order?: unknown }) {
  const source = kindOf(app, ctx, kind)
  const paging = readPaging(q as Record<string, unknown>, { sorts: ['deletedAt'] as const, defaultOrder: 'desc', defaultPageSize: 50, maxPageSize: 500 })
  let items = source.list(ctx)
  const words = q.q?.trim().toLowerCase()
  if (words) items = items.filter((i) => `${i.title} ${i.on?.title ?? ''} ${i.id}`.toLowerCase().includes(words))
  items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || a.id.localeCompare(b.id))
  if (paging.order === 'asc') items.reverse()
  return { kind, items: items.slice(paging.offset, paging.offset + paging.pageSize), ...pageInfo(paging, items.length) }
}

/** Bring one back through its own service (its rules decide). */
export function restoreTeamItem(app: App, ctx: Ctx, kind: string, id: string): { id: string; ok: true; kind: TeamTrashItem['kind'] } {
  return { id, ok: true, kind: kindOf(app, ctx, kind).restore(ctx, id) }
}

/**
 * Delete one for good through its own service. Comments: project admins. Notes, discussions and replies (TES-660): the
 * people who may restore them, so a person their own, a project admin also shared notes and everyone's discussions.
 */
export function purgeTeamItem(app: App, ctx: Ctx, kind: string, id: string, o: { dryRun?: boolean }) {
  return kindOf(app, ctx, kind).purge(ctx, id, o)
}

/** Several ids: one result each (errors as data), like the documents' bulk restore. */
export function eachTeamItem<T>(ids: string[], one: (id: string) => T) {
  return {
    results: ids.map((id) => {
      try { return { ...one(id) as object, id, ok: true } } catch (e) {
        if (!(e instanceof SepareError)) throw e
        return { id, ok: false, error: { status: e.status, code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) } }
      }
    }),
  }
}
