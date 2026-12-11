// TES-777: the assistant's personas (how it answers: Separe, Short, Detailed, Technical and the admins' own) at the
// three levels (GET/PATCH …/ai/personas). The chat picks one per conversation (lib/assistant.ts); here are the
// settings screens' calls. TES-782: a persona's own text ("How it answers") is an instruction limited to it.
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import type { InstructionScope } from './instructions'

export type PersonaEffort = 'low' | 'medium' | 'high'
export interface PersonaDef { id: string; name: string; description: string; icon?: string | null; effort?: PersonaEffort | null; toolsets?: string[]; starters?: string[] }
export interface Persona extends Required<Pick<PersonaDef, 'id' | 'name' | 'description'>> {
  icon: string | null
  effort: PersonaEffort | null
  toolsets: string[]
  starters: string[]
  source: 'builtin' | 'plugin' | 'instance' | 'organization' | 'project'
  plugin?: string
  /** TES-782: a built-in's or plugin's part of the prompt (own personas: null; their instructions shape them). */
  guidance?: string | null
  enabled: boolean
  switchSource: 'default' | 'instance' | 'organization' | 'project'
}
export interface PersonasView {
  level: 'instance' | 'organization' | 'project'
  personas: Persona[]
  default: string
  stored: { list: PersonaDef[]; enabled: Record<string, boolean>; default: string | null }
}
export interface PersonaChange { personas?: PersonaDef[]; enabled?: Record<string, boolean | null>; default?: string | null; dryRun?: boolean }

const enc = encodeURIComponent
const pathOf = (s: InstructionScope) => (s.kind === 'instance' ? '/v1/instance/ai/personas' : s.kind === 'organization' ? `/v1/organizations/${enc(s.oid)}/ai/personas` : `/v1/projects/${enc(s.pid)}/ai/personas`)
export const personasKey = (s: InstructionScope) => ['ai-personas', s.kind, s.kind === 'organization' ? s.oid : s.kind === 'project' ? s.pid : ''] as const
export const personasApi = (s: InstructionScope) => ({
  get: () => api<PersonasView>(pathOf(s)),
  set: (change: PersonaChange) => api<PersonasView & { changed: boolean; dryRun?: boolean }>(pathOf(s), { method: 'PATCH', body: change }),
})
export const usePersonas = (s: InstructionScope, enabled = true) => useQuery({ queryKey: personasKey(s), queryFn: () => personasApi(s).get(), enabled, retry: false, staleTime: 15_000 })

export const SOURCE_LABEL: Record<Persona['source'], string> = { builtin: 'Built-in', plugin: 'Plugin', instance: 'Server', organization: 'Organization', project: 'Project' }
export const EFFORT_LABEL: Record<PersonaEffort, string> = { low: 'Low effort', medium: 'Medium effort', high: 'High effort' }
/** TES-782: the effort choices of the editor, each with one plain line ('' is the model's default). */
export const EFFORT_OPTIONS: { value: PersonaEffort | ''; label: string; hint: string }[] = [
  { value: '', label: "Model's default", hint: 'The model decides how long to think. Right for most personas.' },
  { value: 'low', label: 'Low', hint: 'Answers fast and thinks little. For short answers and simple questions.' },
  { value: 'medium', label: 'Medium', hint: 'A balance of speed and care.' },
  { value: 'high', label: 'High', hint: 'Thinks longer first. For explanations, plans and tricky questions; slower, and it costs more.' },
]

/** The limits of src/ai/personas.ts. */
export const PERSONA_LIMITS = { name: 40, description: 160, starters: 6, starter: 160, toolsets: 8 } as const
export const PERSONA_ID_RE = /^[a-z][a-z0-9-]{1,39}$/
/** "SEO writer" → "seo-writer": lowercase letters, digits and hyphens, starting with a letter. */
export const personaIdOf = (name: string) =>
  name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 40).replace(/-+$/, '')

/**
 * TES-782: a persona's own text ("How it answers") is one always-on instruction at the persona's level, limited to it
 * (appliesTo.personas), with this slug. It keeps the instructions' versions and checks: no second store of prompt text.
 */
export const personaInstructionSlug = (id: string) => `persona-${id}`
export const personaInstructionTitle = (name: string) => `How ${name} answers`.slice(0, 80)
