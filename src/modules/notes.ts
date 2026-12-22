import { installNotes, startNotesJobs } from '../notes/install.ts'
import { registerNotes } from '../server/routes/notes.ts'
import { registerNoteTools } from '../mcp/tools/notes.ts'
import { defineModule } from './define.ts'

export const notes = defineModule({
  name: 'notes',
  adds: () => ({
    tools: [registerNoteTools],
  }),
  install: installNotes,
  routes: [registerNotes],
  jobs: startNotesJobs,
})
