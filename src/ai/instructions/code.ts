// TES-551 (M1, design §4.7): instructions as code. A project's own instructions (levels project, dataset and agent) as
// plain entries, so they travel in the settings file (src/setup/settings-file.ts, `ai.instructions`: pulled, diffed and
// pushed like the rest of a project's setup).
import type { App } from '../../server/context.ts'
import { SepareError } from '../../lib/errors.ts'
import { isObj, type Obj } from '../../lib/json.ts'
import { getAgent, listAgents } from '../agents.ts'
import type { Instruction } from './model.ts'
import { instructionStore, scopeIdOf, type InstructionScope } from './service.ts'

/** One instruction as code: where it lives (level, dataset or agent slug) and what it says. */
export interface InstructionEntry {
  level: 'project' | 'dataset' | 'agent'
  dataset?: string
  agent?: string
  slug: string
  title: string
  description?: string
  body: string
  activation?: Instruction['activation']
  appliesTo?: Instruction['appliesTo']
  replaces?: string | null
  enabled?: boolean
}
const ENTRY_KEYS = ['level', 'dataset', 'agent', 'slug', 'title', 'description', 'body', 'activation', 'appliesTo', 'replaces', 'enabled']

/** "project:brand-voice", "dataset:staging:prices", "agent:assistant:persona": what an entry is matched by. */
export const entryKey = (e: Pick<InstructionEntry, 'level' | 'dataset' | 'agent' | 'slug'>) => [e.level, e.level === 'dataset' ? e.dataset : e.level === 'agent' ? e.agent : null, e.slug].filter((x) => x !== null && x !== undefined).join(':')

/** The project's own instructions as entries (stable key order; defaults left out). */
export function portableInstructions(app: App, projectId: string): InstructionEntry[] {
  const agents = new Map(listAgents(app, projectId).map((a) => [a.id, a.slug]))
  return instructionStore(app).forProject(projectId, null).filter((i) => i.projectId === projectId && i.status === 'active').map((i) => ({
    level: i.level as InstructionEntry['level'], ...(i.level === 'dataset' ? { dataset: i.dataset! } : {}), ...(i.level === 'agent' ? { agent: agents.get(i.agentId!) ?? i.agentId! } : {}),
    slug: i.slug, title: i.title, ...(i.description ? { description: i.description } : {}), body: i.body, activation: i.activation,
    ...(Object.keys(i.appliesTo).length ? { appliesTo: i.appliesTo } : {}), ...(i.replaces ? { replaces: i.replaces } : {}), ...(i.enabled ? {} : { enabled: false }),
  }))
}

/** Check one entry's shape (the service checks its content); throws a SepareError naming the field. */
export function checkEntry(raw: unknown, at: string): InstructionEntry {
  const bad = (field: string, message: string) => new SepareError(400, 'invalid_ai_instruction', `${at}${field ? `.${field}` : ''}: ${message}`, { details: { field: `${at}${field ? `.${field}` : ''}` },
    hint: 'An entry is { level?: "project" | "dataset" | "agent", dataset?, agent?, slug, title, body, description?, activation?, appliesTo?, replaces?, enabled? }' })
  if (!isObj(raw)) throw bad('', 'must be an object')
  const extra = Object.keys(raw).find((k) => !ENTRY_KEYS.includes(k))
  if (extra) throw bad(extra, 'unknown field')
  const level = (raw.level ?? (raw.agent ? 'agent' : raw.dataset ? 'dataset' : 'project')) as InstructionEntry['level']
  if (!['project', 'dataset', 'agent'].includes(level)) throw bad('level', 'must be project, dataset or agent (instance and organization instructions are not part of a project)')
  if (level === 'dataset' && (typeof raw.dataset !== 'string' || !raw.dataset)) throw bad('dataset', 'a dataset instruction names its dataset')
  if (level === 'agent' && (typeof raw.agent !== 'string' || !raw.agent)) throw bad('agent', 'an agent instruction names its agent (assistant, actions)')
  if (typeof raw.slug !== 'string' || !raw.slug) throw bad('slug', 'is required (what the entry is matched by)')
  if (typeof raw.title !== 'string' || typeof raw.body !== 'string') throw bad(typeof raw.title !== 'string' ? 'title' : 'body', 'is required')
  return { ...(raw as unknown as InstructionEntry), level }
}

/** The scope an entry names in a project. */
export function scopeOfEntry(app: App, projectId: string, e: InstructionEntry): InstructionScope {
  if (e.level === 'dataset') return { level: 'dataset', projectId, dataset: e.dataset! }
  if (e.level === 'agent') return { level: 'agent', projectId, agentId: getAgent(app, projectId, e.agent!).id }
  return { level: 'project', projectId }
}

/** The stored row an entry matches, or null. */
export function rowOfEntry(app: App, projectId: string, e: InstructionEntry): Instruction | null {
  const scope = scopeOfEntry(app, projectId, e)
  return instructionStore(app).bySlug(scope.level, scopeIdOf(scope), e.slug)
}

/** The body of a create or update from an entry. */
export const bodyOfEntry = (e: InstructionEntry): Obj => ({
  slug: e.slug, title: e.title, description: e.description ?? '', body: e.body, activation: e.activation ?? 'always', appliesTo: e.appliesTo ?? {}, replaces: e.replaces ?? null, enabled: e.enabled ?? true,
})
