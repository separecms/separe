import { AGENT_WIDGETS } from '../dashboards/widgets/ai.ts'
import { defineModule } from './define.ts'

export const agents = defineModule({
  name: 'agents',
  widgets: AGENT_WIDGETS,
})
