// TES-777: the assistant's personas (how it answers: Separe, Short, Detailed, Technical and the admins' own) at the
// three levels (GET/PATCH …/ai/personas). The chat picks one per conversation (lib/assistant.ts); here are the
// settings screens' calls.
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
