// TES-482 (N1, 0.84): page and database templates in the Studio (src/server/routes/templates.ts). A template is a
// document of its type marked as a template: always private, never in lists, views, trees or search. The Studio lists
// them here, creates pages from them (New ▾), saves pages as templates and sets the default of a type.
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { markNew } from '@/lib/new-documents'
import type { ProjectCtxValue } from '@/lib/project'
import type { TypeDef } from '@/lib/types'

type P = Pick<ProjectCtxValue, 'pid' | 'ds' | 'papi'>

export interface TemplateSummary {
  id: string
  type: string
  title: string
  icon: string | null
  description: string | null
  status: 'draft' | 'changed' | 'published'
  /** The template with its child pages (page trees). */
  pages: number
  /** Their ids, root first. */
  pageIds: string[]
  /** The placeholders its values hold: "@me", "@today", "@now", "$parent". */
  placeholders: string[]
  default: boolean
  updatedAt: string | null
  createdAt: string | null
  preview: { text: string | null; properties: { name: string; title: string; value: string; list?: true }[]; children: string[] }
}
export interface TemplateList { dataset: string; type: string | null; templates: TemplateSummary[]; defaults: Record<string, string | null> }

/** Under the desk's ['docs', pid, ds, type] prefix: saving a template in the editor refreshes the menu. */
export const templatesKey = (pid: string, ds: string, type?: string) => (type ? ['docs', pid, ds, type, 'templates'] as const : ['docs', pid, ds, '__templates'] as const)

export function templatesApi(p: P) {
  const base = `${p.papi.inst}/datasets/${encodeURIComponent(p.ds)}`
  return {
    list: (type?: string) => api<TemplateList>(`${base}/templates${type ? `?type=${encodeURIComponent(type)}` : ''}`, { tag: 'studio.templates' }),
    /** A new draft from a template (its child pages too); returns the new page's id. */
    use: (template: string, body: { parent?: string | null; attributes?: Record<string, unknown> } = {}) =>
      api<{ id: string }>(`${base}/templates/${encodeURIComponent(template)}/use`, { body }).then((r) => { markNew(r.id); return r }), // TES-884
    /** Save a copy of a page (with its child pages unless children: false) as a template; returns the template's id. */
    save: (from: string, body: { title?: string; description?: string; children?: boolean } = {}) =>
      api<{ id: string }>(`${base}/templates`, { body: { from, ...body } }),
    setDefault: (type: string, template: string | null) =>
      api<{ type: string; default: string | null; changed: boolean }>(`${base}/types/${encodeURIComponent(type)}/default-template`, { method: 'PUT', body: { template } }),
  }
}

/** May this person use templates of the type (make new documents of it)? Types that cannot have templates answer false. */
export function templatesFor(p: Pick<ProjectCtxValue, 'can' | 'canCreateType'>, t: TypeDef | undefined): boolean {
  if (!t || t.type !== 'document' || t.singleton || (t as { form?: { enabled?: boolean } }).form?.enabled || (t as { taxonomy?: unknown }).taxonomy || t.name.startsWith('separe.')) return false
  return p.can('content:write') && p.canCreateType(t.name)
}

/** The templates of a type (and its default), for the New menus. */
export function useTemplates(p: P, type: string, enabled = true) {
  return useQuery({ queryKey: templatesKey(p.pid, p.ds, type), queryFn: () => templatesApi(p).list(type), staleTime: 30_000, enabled })
}

/** Every template the person can use (⌘K). */
export function useAllTemplates(p: P, enabled = true) {
  return useQuery({ queryKey: templatesKey(p.pid, p.ds), queryFn: () => templatesApi(p).list(), staleTime: 30_000, enabled })
}

export function invalidateTemplates(qc: QueryClient, pid: string, ds: string, type?: string) {
  if (type) qc.invalidateQueries({ queryKey: templatesKey(pid, ds, type) })
  qc.invalidateQueries({ queryKey: templatesKey(pid, ds) })
}

/** What a placeholder means, for the previews and the template banner. */
export const PLACEHOLDER_LABELS: Record<string, string> = {
  '@me': 'the person who creates it',
  '@today': 'the day it is created',
  '@now': 'the moment it is created',
  $parent: 'the page it is created under',
}
