// TES-586: the notes module at App start (src/server/context.ts) and its jobs (src/main.ts).
import type { App } from '../server/context.ts'
import { installNotesAccess } from './access.ts'
import { installNotesNotify } from './notify.ts'
import { eraseAccountNotes } from './erase.ts'
import { installNotesLifecycle } from './lifecycle.ts'

export { startNotesJobs } from './notify.ts'

/** The read rule on the content service, the bell source, the comment and commit listeners. */
export function installNotes(app: App) {
  installNotesAccess(app)
  installNotesNotify(app)
  installNotesLifecycle(app)
  // GDPR: a deleted account takes its personal notes (src/notes/erase.ts) before the account row goes.
  app.admin.deletion.user.add('notes', (id) => { try { eraseAccountNotes(app, id) } catch (e) { console.error('[separe] erasing personal notes failed:', (e as Error).message) } })
}
