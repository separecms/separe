import { AI_PROPOSAL_TASKS } from '../agent/ai-proposal-tasks.ts'
import { AI_INSTRUCTION_TASKS } from '../agent/review.ts'
import { AI_WIDGETS } from '../dashboards/widgets/ai.ts'
import { defineModule } from './define.ts'

export const ai = defineModule({
  name: 'ai',
  adds: () => ({ widgets: AI_WIDGETS, tasks: [AI_PROPOSAL_TASKS, AI_INSTRUCTION_TASKS] }),
})
