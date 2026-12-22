import { AI_PROPOSAL_TASKS } from '../agent/ai-proposal-tasks.ts'
import { AI_INSTRUCTION_TASKS } from '../agent/review.ts'
import { AI_WIDGETS } from '../dashboards/widgets/ai.ts'
import { AI_CHECK } from '../setup/doctor-ai.ts'
import { AI_FILE_SECTION } from '../setup/settings-file-ai.ts'
import { defineModule } from './define.ts'

export const ai = defineModule({
  name: 'ai',
  adds: () => ({
    widgets: AI_WIDGETS,
    tasks: [AI_PROPOSAL_TASKS, AI_INSTRUCTION_TASKS],
    doctorChecks: [AI_CHECK],
    fileSections: [AI_FILE_SECTION],
    settings: [
      { key: 'ai',
        notInFile: 'AI settings are the top-level "ai" section of the file',
        ownRoute: 'Change AI settings with PATCH /v1/projects/<project>/ai (MCP update_settings section "ai"); enabled, models and the budget need an instance admin' },
      { key: 'personas',
        notInFile: 'the assistant\'s personas have their own route: PATCH /v1/projects/<project>/ai/personas (MCP update_settings section "ai.personas")',
        ownRoute: 'PATCH /v1/projects/<project>/ai/personas { "personas"?: [{ "id": "seo-writer", "name": "SEO writer", "description": "…" }], "enabled"?: { "short": false }, "default"?: "seo-writer", "dryRun": true } (MCP update_settings { section: "ai.personas" })' },
    ],
  }),
})
