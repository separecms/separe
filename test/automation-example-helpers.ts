// TES-517 C6: the automation examples of the separe-automations skill (skills/separe-automations/references/examples.md)
// replace the built-in templates. Tests load them from the skill, so every example stays a valid, working definition.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AutomationDefinition } from '../src/automations/definition/types.ts'

export const AUTOMATION_EXAMPLES_FILE = join(import.meta.dirname, '..', 'skills', 'separe-automations', 'references', 'examples.md')

/** Every ```json block of the skill's examples page, in order (fresh copies: callers may change them). */
export function automationExamples(): AutomationDefinition[] {
  const md = readFileSync(AUTOMATION_EXAMPLES_FILE, 'utf8')
  return [...md.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]) as AutomationDefinition)
}

/** One example by id (throws when the skill has none: the test names what it needs). */
export function automationExample(id: string): AutomationDefinition {
  const d = automationExamples().find((x) => x.id === id)
  if (!d) throw new Error(`No automation example "${id}" in ${AUTOMATION_EXAMPLES_FILE}`)
  return d
}
