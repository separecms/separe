import { registerTranslation } from '../server/routes/translation.ts'
import { registerTranslationTools } from '../mcp/tools/translation.ts'
import { defineModule } from './define.ts'

export const translation = defineModule({
  name: 'translation',
  adds: () => ({
    tools: [registerTranslationTools],
  }),
  routes: [registerTranslation],
})
