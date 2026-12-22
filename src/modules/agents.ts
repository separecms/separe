import { AI_CALL_TASKS } from '../agent/ai-call-tasks.ts'
import { AGENT_WIDGETS } from '../dashboards/widgets/ai.ts'
import { defineModule } from './define.ts'

export const agents = defineModule({
  name: 'agents',
  adds: () => ({
    widgets: AGENT_WIDGETS,
    tasks: [AI_CALL_TASKS],
  }),
})
