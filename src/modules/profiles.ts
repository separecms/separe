import { installProfiles } from '../profiles/service.ts'
import { registerProfiles } from '../server/routes/profiles.ts'
import { registerProfileTools } from '../mcp/tools/profiles.ts'
import { defineModule } from './define.ts'

export const profiles = defineModule({
  name: 'profiles',
  adds: () => ({
    tools: [registerProfileTools],
  }),
  install: installProfiles,
  routes: [registerProfiles],
})
