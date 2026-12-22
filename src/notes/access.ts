// TES-586: who reads a note (ContentService.canRead asks this for every note and notebook, on every read path: the
// notes routes and tools, a document by id, history, revisions, the comment engine, mentions, files of a note).
//
//   - The notes part must be on for the project. While it is off nobody reads notes over the API (the data is kept;
//     the server's own work, such as snapshots and backups, still reads them).
//   - A person (a Studio session, or an agent credential acting for a person) with content:read in the dataset, or a
//     project token without a person that also holds content:write. A website's read token never reads notes, and
//     anonymous callers never do (notes are a fully private type).
//   - A personal note (`shared` not true) is its author's alone: a project admin, an organization administrator or the
//     instance admin does not read it either, and neither does "See as another user" (it would show the seen person's
//     private notes to the admin). The author's own agent credential reads it, as the author.
//   - A shared note, and every notebook, is read by everyone above. Type scopes of roles and tokens do not apply to
//     notes (they name the project's own types), as for comments.
// Writes have their own checks in src/notes/service.ts; the write pipeline refuses note types from anywhere else.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Doc } from '../query/index.ts'
import type { Access } from '../auth/permissions.ts'
import { can, isSuperadmin, personOf } from '../auth/permissions.ts'
import { moduleEnabled } from '../modules.ts'
import { NOTEBOOK_TYPE, NOTE_TYPE, authorOf, isShared } from './model.ts'

/** The server's own work (snapshots, exports to a backup, the reminder job): a principal-less access with admin. */
export const isSystemAccess = (a: Access): boolean => a.principal.kind === 'anonymous' && a.perms.has('admin')

/** Is the caller seeing the Studio as another user? */
export const isSeeAs = (a: Access): boolean => a.principal.kind === 'user' && !!a.principal.seeAs

/** May the caller use notes at all in this dataset (before any note is looked at)? */
export function usesNotes(a: Access, dataset: string): boolean {
  if (a.principal.kind === 'anonymous') return false
  if (!can(a, 'content:read', dataset)) return false
  return !!personOf(a) || can(a, 'content:write', dataset)
}

/** The read rule for one note or notebook (see the header). */
export function canReadNote(app: App, ctx: Ctx, doc: Doc): boolean {
  const a = ctx.access
  if (isSystemAccess(a)) return true
  if (!moduleEnabled(app, 'workspace.notes', ctx.project.id)) return false
  if (!usesNotes(a, ctx.ds.name)) return false
  if (doc._type === NOTEBOOK_TYPE) return true
  if (doc._type !== NOTE_TYPE) return false
  if (isShared(doc)) return true
  const me = personOf(a)
  return !!me && !isSeeAs(a) && authorOf(doc) === me
}

/** Install the rule on the content service (App start). */
export function installNotesAccess(app: App) {
  app.content.notes = { canRead: (ctx, doc) => canReadNote(app, ctx, doc), enabled: (pid) => moduleEnabled(app, 'workspace.notes', pid) }
}

/**
 * Security review: other people's personal notes, to leave out of datasets about to leave the server as a download (a
 * snapshot download; the download also leaves out the private files only those notes use). null: nothing is left out
 * (the instance admin keeps everything; server backups are theirs too).
 */
export function othersPersonalNote(a: Access): ((d: Doc) => boolean) | null {
  if (isSuperadmin(a.principal, { notSeeAs: true })) return null
  const me = isSeeAs(a) ? null : personOf(a)
  return (x) => x._type === NOTE_TYPE && !isShared(x) && (!me || authorOf(x) !== me)
}
