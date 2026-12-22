import { AI_PROPOSAL_TASKS } from '../agent/ai-proposal-tasks.ts'
import { AI_INSTRUCTION_TASKS } from '../agent/review.ts'
import { AI_WIDGETS } from '../dashboards/widgets/ai.ts'
import { AI_CHECK } from '../setup/doctor-ai.ts'
import { AI_FILE_SECTION } from '../setup/settings-file-ai.ts'
import { startAiRetentionJob } from '../ai/retention.ts'
import { installAiMemory, startAiMemoryJobs } from '../ai/memory.ts'
import { startTelemetryExport } from '../ai/evals/otel.ts'
import { registerAssistantTools } from '../ai/assistant/tools.ts'
import { registerInstanceAi } from '../server/routes/ai.ts'
import { registerAssistant } from '../server/routes/assistant.ts'
import { registerProjectAi } from '../server/routes/project-ai.ts'
import { registerAiInstructions } from '../server/routes/ai-instructions.ts'
import { registerAiAgents } from '../server/routes/ai-agents.ts'
import { registerAiGoals } from '../server/routes/ai-goals.ts'
import { registerAiPersonas } from '../server/routes/ai-personas.ts'
import { registerAiMemory } from '../server/routes/ai-memory.ts'
import { registerAiEvals } from '../server/routes/ai-evals.ts'
import { registerAiKeyTools, registerAiSettingsTools } from '../mcp/tools/ai.ts'
import { registerAiActionTools } from '../mcp/tools/ai-actions.ts'
import { registerInstructionTools } from '../mcp/tools/ai-instructions.ts'
import { registerAiAgentTools } from '../mcp/tools/ai-agents.ts'
import { registerAiMemoryTools, registerAiPreferenceTools } from '../mcp/tools/ai-memory.ts'
import { defineModule } from './define.ts'

export const ai = defineModule({
  name: 'ai',
  adds: () => ({
    tools: [registerAiKeyTools, registerAiSettingsTools, registerAiActionTools, registerInstructionTools, registerAiAgentTools, registerAiMemoryTools, registerAiPreferenceTools, registerAssistantTools],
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
      { key: 'builtInInstructions',
        notInFile: 'the switches of the built-in AI instructions have their own route: PATCH /v1/projects/<project>/ai/instructions/built-in',
        ownRoute: 'PATCH /v1/projects/<project>/ai/instructions/built-in { "write-like-a-person": false } (Settings › AI › Instructions)' },
    ],
  }),
  // A deleted account takes its AI preferences, feedback and open proposals.
  install: installAiMemory,
  routes: [registerInstanceAi, registerAssistant, registerProjectAi, registerAiInstructions, registerAiAgents, registerAiGoals, registerAiPersonas, registerAiMemory, registerAiEvals],
  jobs(app) {
    startAiRetentionJob(app) // the AI log and assistant conversations (settings.ai.logRetentionDays)
    startAiMemoryJobs(app) // proposed instructions nobody decided expire after 30 days
    startTelemetryExport(app) // the optional OTLP trace export of the AI log
  },
})
