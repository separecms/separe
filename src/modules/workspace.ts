import { COMMENT_WIDGETS } from '../dashboards/widgets/comments.ts'
import { installComments } from '../comments/service.ts'
import { installDiscussions } from '../discussions/service.ts'
import { installNotes, startNotesJobs } from '../notes/install.ts'
import { registerComments } from '../server/routes/comments.ts'
import { registerDiscussions } from '../server/routes/discussions.ts'
import { registerNotes } from '../server/routes/notes.ts'
import { registerCommentTools } from '../mcp/tools/comments.ts'
import { registerDiscussionTools } from '../mcp/tools/discussions.ts'
import { registerNoteTools } from '../mcp/tools/notes.ts'
import { defineModule } from './define.ts'

/** What a team writes to each other next to the content: three parts with a switch each, on what src/workspace/ shares. */
export const workspace = defineModule({
  name: 'workspace',
  parts: [ // the hooks of comments run before those of notes
    {
      name: 'workspace.comments',
      adds: () => ({ tools: [registerCommentTools], widgets: COMMENT_WIDGETS }),
      install: installComments,
      routes: [registerComments],
      openedBy: ['workspace.notes'], // a note's discussion
    },
    {
      name: 'workspace.notes',
      adds: () => ({ tools: [registerNoteTools] }),
      install: installNotes,
      routes: [registerNotes],
      jobs: startNotesJobs,
    },
    {
      name: 'workspace.discussions',
      adds: () => ({ tools: [registerDiscussionTools] }),
      install: installDiscussions,
      routes: [registerDiscussions],
    },
  ],
})
