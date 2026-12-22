import { STEP_TASKS } from '../automations/step-tasks.ts'
import { AUTOMATION_WIDGETS } from '../dashboards/widgets/automations.ts'
import { defineModule } from './define.ts'

export const automations = defineModule({
  name: 'automations',
  adds: () => ({
    widgets: AUTOMATION_WIDGETS,
    tasks: [STEP_TASKS],
  }),
})
