// TES-586 (GDPR): a deleted account takes its personal notes with it: every version (live, in the notes' Trash, the
// history), the private files only those notes use (also through their earlier versions), their comments,
// subscribers, reminders and notices. Shared notes stay: they are the project's, and their author reads as "Former
// member" like every other trace of a deleted account.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Dataset, Project } from '../store/types.ts'
import { collectRefs } from '../content/views.ts'
import { commitPrivate } from '../forms/retention.ts'
import { privateBlobKey } from '../forms/signed.ts'
import { systemAccess } from '../dataops/core.ts'
import { comments } from '../comments/service.ts'
import { stmt } from '../store/sqlite/db.ts'
import { privateRefs, revisionFiles } from './files.ts'
import { NOTE_TYPE, authorOf, isShared } from './model.ts'

/** Erase one person's personal notes in one dataset. Returns how many notes went. */
export function erasePersonalNotes(app: App, project: Project, ds: Dataset, userId: string): number {
  const raw = app.store.load(ds)
  const mine = (d: { _type?: unknown } & object) => d._type === NOTE_TYPE && !isShared(d) && authorOf(d) === userId
  const live = [...app.content.view(ds, 'raw').byType(NOTE_TYPE)].filter(mine).map((d) => d._id)
  let trashed: { id: string; doc: object }[] = []
  try {
    trashed = app.store.trashList(ds, { types: [NOTE_TYPE], limit: 10_000, offset: 0 }).rows
      .map((l) => { const r = app.store.trashItem(ds, l.id); return { id: l.id, doc: (r?.published ?? r?.draft ?? null) as object | null } }) // the list has no bodies
      .filter((r): r is { id: string; doc: object } => !!r.doc && mine(r.doc as never))
  } catch { /* a store without the Trash */ }
  if (!live.length && !trashed.length) return 0
  const ids = new Set([...live, ...trashed.map((t) => t.id)])
  // Their private files: only those nothing else (live) uses.
  const files = new Set<string>()
  for (const id of live) for (const r of collectRefs(raw.get(id))) if (raw.get(r.id)?.private === true) files.add(r.id)
  for (const t of trashed) for (const r of collectRefs(t.doc)) if (raw.get(r.id)?.private === true) files.add(r.id)
  // Security review (notes-pages): and the files their earlier versions referenced (a replaced cover, a removed
  // picture). Real references only (src/notes/files.ts): a file id typed as text is no reference.
  for (const set of revisionFiles(app.admin.db, ds.id, [...ids]).values()) for (const a of set) if (raw.get(a)?.private === true) files.add(a)
  // Only files nothing else uses: no other live document, and no earlier version of another document.
  const heldElsewhere = (a: string) => (stmt(app.admin.db, `SELECT document_id, snapshot FROM revisions WHERE dataset_id = ? AND snapshot LIKE ? ESCAPE '\\'`).all(ds.id, `%${a.replace(/[%_\\]/g, (c) => `\\${c}`)}%`) as { document_id: string; snapshot: string | null }[])
    .some((r) => !ids.has(r.document_id) && r.document_id !== a && (() => { try { return privateRefs(JSON.parse(String(r.snapshot ?? 'null'))).has(a) } catch { return false } })())
  const orphaned = [...files].filter((a) => app.content.referrers(ds, a).every((src) => ids.has(src) || src === a) && !heldElsewhere(a))
  const paths = new Map(orphaned.map((a) => [a, String(raw.get(a)?.path ?? '')]))
  const ctx: Ctx = { project, ds, access: systemAccess(project.id, 'system:account-deletion') }
  commitPrivate(app, ctx, [], 'erase', [...live, ...orphaned], { quiet: true, erasure: 'retention' }) // passes the write gate of a read-only project and of one in the trash
  for (const a of orphaned) {
    const path = paths.get(a)!
    const still = app.admin.storedDatasets(project.id).some((d) => d.id !== ds.id && app.store.load(d).has(a))
    if (!still && path) void Promise.resolve(app.privateBlobs.delete(privateBlobKey(project.id, path.replace(/^private\//, '')))).catch(() => {})
  }
  if (trashed.length) app.store.trashRemove(ds, trashed.map((t) => t.id))
  app.store.purgeHistory(ds, [...ids, ...orphaned])
  app.content.forgetNoteFiles(ds)
  comments(app).forgetDocuments(ds, [...ids]) // their discussions (and, through the notes hook, subscribers, reminders, notices)
  return ids.size
}

/** Every project and dataset: the personal notes of a person whose account is being deleted. */
export function eraseAccountNotes(app: App, userId: string): number {
  let total = 0
  for (const project of app.admin.storedProjects()) { // TES-925: a project in the trash is no hiding place for personal data
    for (const ds of app.admin.storedDatasets(project.id)) {
      try { total += erasePersonalNotes(app, project, ds, userId) } catch (e) { console.error(`[separe] erasing the personal notes of a deleted account in ${project.id}/${ds.name}:`, (e as Error).message) }
    }
    // The activity log names no note: a count only.
  }
  if (total) app.activity.record({ action: 'notes.erased', category: 'content', summary: `Erased ${total === 1 ? 'a personal note' : `${total} personal notes`} of a deleted account`, details: { notes: total, reason: 'account_deleted' } })
  return total
}
