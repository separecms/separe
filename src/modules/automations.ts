import { STEP_TASKS } from '../automations/step-tasks.ts'
import { AUTOMATION_WIDGETS } from '../dashboards/widgets/automations.ts'
import { automations as service } from '../automations/service.ts'
import { registerAutomations } from '../server/routes/automations.ts'
import { registerAutomationSecrets } from '../server/routes/automation-secrets.ts'
import { registerAutomationAlerts } from '../server/routes/automation-alerts.ts'
import { registerAutomationTools } from '../mcp/tools/automations.ts'
import { defineModule } from './define.ts'

export const automations = defineModule({
  name: 'automations',
  adds: () => ({
    tools: [registerAutomationTools],
    widgets: AUTOMATION_WIDGETS,
    tasks: [STEP_TASKS],
  }),
  // The triggers (commit, release and schema hooks); the worker starts with the jobs.
  install: (app) => { service(app) },
  routes: [registerAutomations, registerAutomationSecrets, registerAutomationAlerts],
  jobs: (app) => { service(app).start() },
})
