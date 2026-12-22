import { COMMENT_WIDGETS } from '../dashboards/widgets/comments.ts'
import { installComments } from '../comments/service.ts'
import { registerComments } from '../server/routes/comments.ts'
import { registerCommentTools } from '../mcp/tools/comments.ts'
import { defineModule } from './define.ts'

export const comments = defineModule({
  name: 'comments',
  adds: () => ({
    tools: [registerCommentTools],
    widgets: COMMENT_WIDGETS,
  }),
  install: installComments,
  routes: [registerComments],
  openedBy: ['notes'],
})
