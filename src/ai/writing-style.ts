// TES-944: "Write like a person", the built-in instruction for everything AI writes for a site. It is in code and
// versioned with the release (like src/ai/platform.ts), on by default everywhere, and it is its own part of the prompt
// right after Separe's rules, so whatever the admins, the persona or the person say comes later and wins.
//
// The switch follows src/lib/switches.ts: server, organization, project, in the shape every switch has
// ({ "write-like-a-person": false }). It does not count toward the always-on budget (nobody can shorten it).
//
// The text is a list of rules a model can follow in any language, not a list of banned words: a word list only fits
// English, and models trade a banned word for its neighbour. It is sent with every call that writes, so every line
// has to earn its place; test/ai-writing-style.test.ts holds it under 400 tokens.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import {
  checkSwitchChanges, instanceSwitches, mergeSwitchMap, organizationOfProject, organizationSwitches, readSwitchMap, resolveSwitch, setInstanceSwitches, setOrganizationSwitches,
  type SwitchState,
} from '../lib/switches.ts'
import { tokensOf, type Surface } from './instructions/model.ts'

export const WRITING_STYLE = 'write-like-a-person'
export const WRITING_STYLE_TITLE = 'Write like a person'
/** Raise it with every change of the text: the prompt preview and the AI log name it. */
export const WRITING_STYLE_VERSION = 1

/** Every surface that writes text for a site. Not `automation`: labels and extracted data are not prose. */
export const WRITING_STYLE_SURFACES: readonly Surface[] = ['assistant', 'agent_run', 'action', 'translation', 'plugin', 'mcp']

export const WRITING_STYLE_TEXT = `Write like a person. These are Separe's defaults for text that goes into content, in every language. Where an instruction, a persona, a field's description or the person asks for something else, follow that instead.
- Give each sentence something concrete from the material you have: a fact, a name, a number, an example, a step. If the material has nothing more to say, stop. Never make up a detail to sound concrete.
- Do not inflate. Say what a thing is or does, not that it is important, unique, modern or exciting.
- Leave out sentences that would fit any other text just as well: openings about today's world, rhetorical questions, "not just this, but that" contrasts, invitations to discover something.
- List as many things as there are. Do not fill a list up to three, and do not say one thing twice in other words.
- Start with the point and end after the last fact. No closing summary, moral or outlook.
- Prefer verbs and everyday words. Let short and long sentences mix as they do in speech.
- Use the typography of the language you write in: its quotation marks, dashes, spacing and capital letters in headings. No emoji or bold text as decoration.
- Style never changes substance: keep facts, names, numbers, quotations and legal wording exactly as they are. A translation says what its source says, also where the source breaks these rules.`

export type WritingStyleAt = { projectId: string } | { organizationId: string } | Record<string, never>
const NAMES = [WRITING_STYLE] as const

/** Is it on at this place, and which level decided? */
export function writingStyle(app: App, at: WritingStyleAt): SwitchState {
  const projectId = 'projectId' in at ? at.projectId : null
  const organizationId = projectId ? organizationOfProject(app, projectId) : 'organizationId' in at ? at.organizationId : null
  return resolveSwitch(WRITING_STYLE, {
    instance: instanceSwitches(app, 'builtInInstructions'),
    organization: organizationSwitches(app, organizationId, 'builtInInstructions'),
    ...(projectId ? { project: readSwitchMap(app.admin.project(projectId)?.settings.builtInInstructions) } : {}),
  }, { instance: true })
}

const storedAt = (app: App, at: WritingStyleAt) => ('projectId' in at ? readSwitchMap(app.admin.project(at.projectId)?.settings.builtInInstructions)
  : 'organizationId' in at ? organizationSwitches(app, at.organizationId, 'builtInInstructions') : instanceSwitches(app, 'builtInInstructions'))?.[WRITING_STYLE] ?? null

/** The built-in instructions of a place, as the instruction lists show them. */
export function builtInInstructions(app: App, at: WritingStyleAt) {
  const s = writingStyle(app, at)
  return [{
    slug: WRITING_STYLE, title: WRITING_STYLE_TITLE, version: WRITING_STYLE_VERSION, body: WRITING_STYLE_TEXT, surfaces: WRITING_STYLE_SURFACES,
    enabled: s.enabled, switchSource: s.source, /** What this level decided; null: nothing. */ stored: storedAt(app, at), chars: WRITING_STYLE_TEXT.length, tokensEst: tokensOf(WRITING_STYLE_TEXT.length),
  }]
}

/** Change one level's switches: `{ "write-like-a-person": true | false | null }`; null removes the level's decision. */
export function setBuiltInInstructions(app: App, at: WritingStyleAt, value: unknown, o: { dryRun?: boolean } = {}): { changed: boolean } {
  const changes = checkSwitchChanges(value, NAMES, 'builtInInstructions')
  if (!(WRITING_STYLE in changes)) return { changed: false }
  const next = changes[WRITING_STYLE]
  if (next === true) {
    // A level can only turn on what the levels above leave on (src/lib/switches.ts): say so instead of saving a value without effect.
    const orgId = 'projectId' in at ? organizationOfProject(app, at.projectId) : null
    const above = 'projectId' in at ? writingStyle(app, orgId ? { organizationId: orgId } : {}) : 'organizationId' in at ? writingStyle(app, {}) : null
    if (above && !above.enabled) {
      const who = above.source === 'organization' ? 'organization' : 'server'
      throw new SepareError(409, 'switched_off_above', `"${WRITING_STYLE_TITLE}" is switched off for the whole ${who}`, { details: { instruction: WRITING_STYLE, source: above.source }, hint: `Switch it on for the ${who} first, or add an instruction of your own` })
    }
  }
  // An organization keeps only "off" (organizationSwitchMap): on is the same as no decision.
  const target = 'organizationId' in at && next === true ? null : next
  const changed = storedAt(app, at) !== target
  if (o.dryRun || !changed) return { changed }
  if ('projectId' in at) app.admin.updateProject(at.projectId, { settings: { builtInInstructions: mergeSwitchMap(readSwitchMap(app.admin.project(at.projectId)?.settings.builtInInstructions), changes) } as never })
  else if ('organizationId' in at) setOrganizationSwitches(app, at.organizationId, 'builtInInstructions', changes)
  else setInstanceSwitches(app, 'builtInInstructions', changes)
  return { changed }
}
