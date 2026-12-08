// TES-649: the one Trash for the team's things, next to deleted documents and media (src/content/trash.ts): deleted
// comments (the comments module), notes (the notes module; a person sees their own, a project admin also the shared
// ones) and discussions with their replies (the discussions module). The Trash routes serve them with `kind`
// (src/server/routes/trash.ts: GET …/trash/<dataset>?kind=comments, POST …/trash/<dataset>/restore { kind, id | ids },
// POST …/purge { kind, id | ids }); each service keeps its own rules (who may restore or delete for good, the module
// switch, the read access to the document), so the Trash only lists and dispatches. TES-660: whoever may restore a
// note, a discussion or a reply may also delete it for good; comments are deleted for good by project admins.
//
// Discussions are the project's, not a dataset's: they show in the Trash of every dataset.
import type { App } from '../server/context.ts'
import type { Ctx } from './types.ts'
import { SepareError } from '../lib/errors.ts'
import { pageInfo, readPaging, type PageInfo } from '../lib/paging.ts'
import { moduleDisabled, moduleEnabled } from '../modules.ts'
import { comments, type CommentView } from '../comments/service.ts'
import { plainText } from '../comments/format.ts'
import { notes } from '../notes/service.ts'
import { discussions, type DCtx } from '../discussions/service.ts'
import { documentTitle } from '../schema/title.ts'

export const TEAM_KINDS = ['comments', 'notes', 'discussions'] as const
export type TeamKind = (typeof TEAM_KINDS)[number]
export const isTeamKind = (v: unknown): v is TeamKind => typeof v === 'string' && (TEAM_KINDS as readonly string[]).includes(v)

/** One deleted comment, note, discussion or discussion reply. */
export interface TeamTrashItem {
  id: string
  kind: 'comment' | 'note' | 'discussion' | 'post'
  /** A note's or a discussion's title; the start of a comment's or a reply's text. */
  title: string
  /** What it was on: a comment's document, a reply's discussion. */
  on: { id: string; type?: string; title: string } | null
  author: string | null
  deletedAt: string
  deletedBy: string
  /** When the retention job deletes it for good; null while the project keeps deleted things (Data retention). */
  expiresAt: string | null
  can: { restore: boolean; purge: boolean }
}

/** The modules a kind needs (comments: on documents with the comments module, on notes with the notes module). */
function assertKind(app: App, ctx: Ctx, kind: TeamKind) {
  const pid = ctx.project.id
  if (kind === 'comments' && !moduleEnabled(app, 'comments', pid) && !moduleEnabled(app, 'notes', pid)) throw moduleDisabled('comments', pid)
  if (kind === 'notes' && !moduleEnabled(app, 'notes', pid)) throw moduleDisabled('notes', pid)
  if (kind === 'discussions' && !moduleEnabled(app, 'discussions', pid)) throw moduleDisabled('discussions', pid)
}

const dctx = (ctx: Ctx): DCtx => ({ project: ctx.project, access: ctx.access })
const excerpt = (v: CommentView): string => {
  const names = new Map(v.mentions.map((m) => [m.id, m.name]))
  const text = plainText(v.body.replace(/<@([A-Za-z0-9_-]{1,64})>/g, (_, id: string) => `@${names.get(id) ?? 'someone'}`))
  if (text) return text.length > 140 ? `${text.slice(0, 139)}…` : text
  return v.attachments.length ? `${v.attachments.length} file${v.attachments.length === 1 ? '' : 's'}` : ''
}

function commentItems(app: App, ctx: Ctx): TeamTrashItem[] {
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

function noteItems(app: App, ctx: Ctx): TeamTrashItem[] {
  return notes(app).trashed(ctx).map((n) => ({
    id: n.id, kind: 'note' as const, title: n.title, on: null, author: n.author, deletedAt: n.deletedAt, deletedBy: n.deletedBy, expiresAt: n.expiresAt,
    can: { restore: true, purge: true },
  }))
}

function discussionItems(app: App, ctx: Ctx): TeamTrashItem[] {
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

/** The deleted things of one kind the caller may restore, newest first (`order: "asc"` reverses), paged. */
export function listTeamTrash(app: App, ctx: Ctx, kind: TeamKind, q: { q?: string; page?: unknown; pageSize?: unknown; order?: unknown }) {
  assertKind(app, ctx, kind)
  const paging = readPaging(q as Record<string, unknown>, { sorts: ['deletedAt'] as const, defaultOrder: 'desc', defaultPageSize: 50, maxPageSize: 500 })
  let items = kind === 'comments' ? commentItems(app, ctx) : kind === 'notes' ? noteItems(app, ctx) : discussionItems(app, ctx)
  const words = q.q?.trim().toLowerCase()
  if (words) items = items.filter((i) => `${i.title} ${i.on?.title ?? ''} ${i.id}`.toLowerCase().includes(words))
  items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || a.id.localeCompare(b.id))
  if (paging.order === 'asc') items.reverse()
  return { kind, items: items.slice(paging.offset, paging.offset + paging.pageSize), ...pageInfo(paging, items.length) }
}

/** Bring one back through its own service (its rules decide). */
export function restoreTeamItem(app: App, ctx: Ctx, kind: TeamKind, id: string): { id: string; ok: true; kind: TeamTrashItem['kind'] } {
  assertKind(app, ctx, kind)
  if (kind === 'comments') { comments(app).restore(ctx, id); return { id, ok: true, kind: 'comment' } }
  if (kind === 'notes') { notes(app).restore(ctx, id); return { id, ok: true, kind: 'note' } }
  if (id.startsWith('dsc_')) { discussions(app).restore(dctx(ctx), id); return { id, ok: true, kind: 'discussion' } }
  discussions(app).restorePost(dctx(ctx), id)
  return { id, ok: true, kind: 'post' }
}

/**
 * Delete one for good through its own service. Comments: project admins. Notes, discussions and replies (TES-660): the
 * people who may restore them, so a person their own, a project admin also shared notes and everyone's discussions.
 */
export function purgeTeamItem(app: App, ctx: Ctx, kind: TeamKind, id: string, o: { dryRun?: boolean }): { kind: TeamTrashItem['kind']; purged: string; dryRun?: boolean } & Record<string, unknown> {
  assertKind(app, ctx, kind)
  if (kind === 'comments') return { kind: 'comment', ...comments(app).purge(ctx, id, o) }
  if (kind === 'notes') return { kind: 'note', ...notes(app).purge(ctx, id, o) }
  if (id.startsWith('dsc_')) return { kind: 'discussion', ...discussions(app).purge(dctx(ctx), id, o) }
  return { kind: 'post', ...discussions(app).purgePost(dctx(ctx), id, o) }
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
