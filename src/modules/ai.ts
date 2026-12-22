import { AI_WIDGETS } from '../dashboards/widgets/ai.ts'
import { defineModule } from './define.ts'

export const ai = defineModule({
  name: 'ai',
  widgets: AI_WIDGETS,
})
