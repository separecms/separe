// TES-551 (M6): the instruction lock of organization agent templates (src/ai/agent-templates.ts), the M1 lock rule
// applied to a copy: while its template exists and locks its instructions, a project cannot change, delete, restore or
// replace the copy's agent instructions (the instruction with slug AGENT_INSTRUCTIONS_SLUG); it adds instructions of its
// own next to them. Only "update from template" writes them (withTemplateWrite). Kept apart from the templates so the
// instruction service checks it without an import cycle.
import { AsyncLocalStorage } from 'node:async_hooks'
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { stmt } from '../store/sqlite/db.ts'
import { parseJsonColumn } from '../lib/json.ts'

/** The agent-level instruction that holds a custom agent's own instructions. */
export const AGENT_INSTRUCTIONS_SLUG = 'agent-instructions'

const templateWrite = new AsyncLocalStorage<true>()
/** Run `fn` as the template's own write (update from template, a new copy): the lock does not hold it. */
export const withTemplateWrite = <T>(fn: () => T): T => templateWrite.run(true, fn)

/** The template that locks this agent's instructions now, or null. */
export function lockingTemplate(app: App, agentId: string): { id: string; name: string; organizationId: string } | null {
  const a = stmt(app.admin.db, 'SELECT template FROM ai_agents WHERE id = ?').get(agentId) as { template: unknown } | undefined
  const ref = parseJsonColumn<{ templateId?: string } | null>(a?.template, null)
  if (!ref?.templateId) return null
  const t = stmt(app.admin.db, 'SELECT id, name, organization_id, instructions_locked FROM ai_agent_templates WHERE id = ?').get(ref.templateId) as { id: string; name: string; organization_id: string; instructions_locked: number | boolean } | undefined
  if (!t || !(t.instructions_locked === 1 || t.instructions_locked === true || Number(t.instructions_locked) === 1)) return null
  return { id: t.id, name: t.name, organizationId: t.organization_id }
}

/**
 * Refuse a write to a locked copy's agent instructions (409 ai_instruction_locked): `slugs` are the slugs the write
 * touches (the instruction's own, the one it would take, the one it replaces).
 */
export function assertTemplateUnlocked(app: App, agentId: string, slugs: (string | null | undefined)[]) {
  if (templateWrite.getStore() || !slugs.includes(AGENT_INSTRUCTIONS_SLUG)) return
  const t = lockingTemplate(app, agentId)
  if (!t) return
  throw new SepareError(409, 'ai_instruction_locked', `This agent's instructions come from the organization template "${t.name}", which locks them`, {
    details: { templateId: t.id, organizationId: t.organizationId, slug: AGENT_INSTRUCTIONS_SLUG },
    hint: 'Add an instruction of your own to the agent next to them, take the template\'s newer text with "Update from template", or ask an organization administrator to unlock the template',
  })
}
