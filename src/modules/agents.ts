import { AI_CALL_TASKS } from '../agent/ai-call-tasks.ts'
import { AGENT_WIDGETS } from '../dashboards/widgets/ai.ts'
import { installRunWrites } from '../ai/runtime/writes.ts'
import { installAiGoals, startAiGoalChecks } from '../ai/goals/service.ts'
import { agentRunner } from '../ai/runtime/runner.ts'
import { registerEscalateTools } from '../ai/runtime/escalate.ts'
import { registerDelegateTools } from '../ai/runtime/delegate.ts'
import { registerAiGoalTools } from '../mcp/tools/ai-goals.ts'
import { defineModule } from './define.ts'

export const agents = defineModule({
  name: 'agents',
  adds: () => ({
    tools: [registerAiGoalTools, registerEscalateTools, registerDelegateTools],
    widgets: AGENT_WIDGETS,
    tasks: [AI_CALL_TASKS],
  }),
  install(app) {
    installRunWrites(app) // the documents a run writes (revert_ai_run)
    installAiGoals(app) // a published document or a new asset marks the standing goals that listen for it
  },
  jobs(app) {
    agentRunner(app).start() // background runs (resumes runs a previous process left)
    startAiGoalChecks(app) // standing goals, checked on their schedule and after events
  },
})
