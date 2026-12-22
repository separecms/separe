import { installDiscussions } from '../discussions/service.ts'
import { registerDiscussions } from '../server/routes/discussions.ts'
import { registerDiscussionTools } from '../mcp/tools/discussions.ts'
import { defineModule } from './define.ts'

export const discussions = defineModule({
  name: 'discussions',
  adds: () => ({
    tools: [registerDiscussionTools],
  }),
  install: installDiscussions,
  routes: [registerDiscussions],
})
