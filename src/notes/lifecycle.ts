// TES-894: notes in the Trash and the retention job (src/content/lifecycle.ts), and the private files only they used.
import type { App } from '../server/context.ts'
import { NOTE_TYPE, NOTE_TYPES } from './model.ts'
import { dropUnusedPrivateFiles, notesHistoryFiles, privateRefs, revisionFiles } from './files.ts'
import { notes } from './service.ts'

export function installNotesLifecycle(app: App) {
  const { lifecycle } = app.content
  // TES-586: the Trash of documents never lists notes and notebooks; their own kind does.
  for (const type of NOTE_TYPES) lifecycle.ownTrash.add(type)
  lifecycle.addTrash({
    kind: 'notes', modules: ['workspace.notes'],
    list: (ctx) => notes(app).trashed(ctx).map((n) => ({
      id: n.id, kind: 'note' as const, title: n.title, on: null, author: n.author, deletedAt: n.deletedAt, deletedBy: n.deletedBy, expiresAt: n.expiresAt,
      can: { restore: true, purge: true },
    })),
    restore: (ctx, id) => { notes(app).restore(ctx, id); return 'note' },
    purge: (ctx, id, o) => ({ kind: 'note', ...notes(app).purge(ctx, id, o) }),
  })
  // TES-586 (security review of notes as pages): a note gone for good takes the private files it and its earlier
  // versions used, where nothing else holds them: left alone they would be files nothing uses, which every reader of
  // all content may open (a personal note's picture included). Collected before its history goes.
  lifecycle.purge.add('notes', (ds, rows) => {
    const gone = rows.filter((r) => r.type === NOTE_TYPE)
    if (!gone.length) return
    const files = new Set<string>()
    for (const r of gone) for (const f of privateRefs(r.published ?? r.draft)) files.add(f)
    try { for (const set of revisionFiles(app.admin.db, ds.id, gone.map((r) => r.id)).values()) for (const f of set) files.add(f) } catch { /* a store without revisions */ }
    return () => {
      app.content.forgetNoteFiles(ds)
      if (files.size) dropUnusedPrivateFiles(app, app.project(ds.projectId), ds, files)
    }
  })
  // The same when old versions go: a file only they held is deleted after the run (never a file nothing uses).
  lifecycle.addRetention({
    id: 'notes',
    before(project, ds) {
      const files = notesHistoryFiles(app, ds)
      return () => { if (files.size) { app.content.forgetNoteFiles(ds); dropUnusedPrivateFiles(app, project, ds, files) } }
    },
  })
}
