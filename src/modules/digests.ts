import { startDigests } from '../digest/service.ts'
import { registerDigests } from '../server/routes/digests.ts'
import { registerDigestTools } from '../mcp/tools/digests.ts'
import { defineModule } from './define.ts'

export const digests = defineModule({
  name: 'digests',
  adds: () => ({
    tools: [registerDigestTools],
  }),
  routes: [registerDigests],
  jobs: startDigests,
})
