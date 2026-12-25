import { registerCraftTools } from '../ai/assistant/craft.ts'
import { defineModule } from './define.ts'

/**
 * TES-1000: Craft adds a tool and its built-in agent (src/ai/agents.ts MODULE_AGENTS). It has no route of its own: its
 * conversations go through the assistant's (src/server/routes/assistant.ts), which ask for this switch on the craft surface.
 */
export const craft = defineModule({ name: 'craft', adds: () => ({ tools: [registerCraftTools] }) })
