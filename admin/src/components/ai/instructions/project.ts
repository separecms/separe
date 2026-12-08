// TES-551 (W-G2): what the project's instruction screens need from the project: its datasets and agents, and the
// schema's document types, fields and languages that auto instructions pick from.
import { useMemo } from 'react'
import { useProject } from '@/lib/project'
import { documentTypes, fieldTitle } from '@/lib/schema'
import { useAgents } from '@/lib/instructions'
import type { FieldDef, SchemaDef } from '@/lib/types'
import type { PickOption } from './parts'
import type { ProjectInfo } from './InstructionSheet'
import { useProjectMembers } from '@/lib/queries'

/** Top-level fields and the fields of objects one level down ("seo.metaTitle"), as a task names them. */
function fieldOptions(schema: SchemaDef | undefined, typeNames: string[]): PickOption[] {
  const types = documentTypes(schema).filter((t) => !typeNames.length || typeNames.includes(t.name))
  const out = new Map<string, PickOption>()
  const objectFields = (f: FieldDef): FieldDef[] => {
    if (f.type === 'object' || f.type === 'image') return f.fields ?? []
    const named = schema?.types.find((t) => t.name === f.type && t.type === 'object')
    return named?.fields ?? []
  }
  for (const t of types) {
    for (const f of t.fields ?? []) {
      if (f.name.startsWith('_') || f.hidden === true) continue
      if (!out.has(f.name)) out.set(f.name, { value: f.name, label: fieldTitle(f), hint: t.title ?? t.name })
      for (const s of objectFields(f)) {
        const path = `${f.name}.${s.name}`
        if (!out.has(path)) out.set(path, { value: path, label: `${fieldTitle(f)} › ${fieldTitle(s)}` })
      }
    }
  }
  return [...out.values()]
}

/** The project's ProjectInfo for the instruction screens, seen from `dataset`. */
export function useProjectInfo(dataset: string): { info: ProjectInfo | null; agentsError: unknown } {
  const p = useProject()
  const agents = useAgents(p.pid)
  const members = useProjectMembers(p.pid)
  const info = useMemo<ProjectInfo | null>(() => {
    if (!agents.data && !agents.error) return null
    return {
      pid: p.pid, datasets: p.datasets.map((d) => d.name), dataset, agents: agents.data ?? [],
      types: documentTypes(p.schema).map((t) => ({ value: t.name, label: t.title ?? t.name })),
      fieldsFor: (types) => fieldOptions(p.schema, types),
      locales: p.locales.map((l) => ({ value: l.id, label: l.title ?? l.id })),
      members: members.data ? new Map(members.data.map((m) => [m.id, m.name || m.email])) : undefined,
    }
  }, [agents.data, agents.error, members.data, p.pid, p.datasets, p.schema, p.locales, dataset])
  return { info, agentsError: agents.error }
}
