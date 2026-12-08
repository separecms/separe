// TanStack Query keys + hooks for server state.
import { useQuery } from '@tanstack/react-query'
import { api, type ProjectApi } from './api'
import type { DocInfo, Member, Project } from './types'
import type { ProjectRolesResponse } from './identity'

export const qk = {
  project: (pid: string) => ['project', pid] as const,
  schema: (pid: string) => ['schema', pid] as const,
  docs: (pid: string, ds: string, type?: string) => (type ? ['docs', pid, ds, type] : ['docs', pid, ds]) as readonly unknown[],
  info: (pid: string, ds: string, id: string) => ['info', pid, ds, id] as const,
  history: (pid: string, ds: string, id: string) => ['history', pid, ds, id] as const,
  issues: (pid: string, ds: string) => ['issues', pid, ds] as const,
  assets: (pid: string, ds: string) => ['assets', pid, ds] as const,
  overview: (pid: string, ds: string) => ['overview', pid, ds] as const,
}

export interface DocRow {
  id: string
  type: string
  status: 'draft' | 'changed' | 'published'
  title: string
  subtitle: string
  media: { ref?: string; url?: string } | null
  updatedAt: string
  errors: number
  /** TES-514: values the schema does not describe (unknown fields), for the list's warning mark. */
  stray?: number
  order: Record<string, unknown>
  /** WS-C */
  lang?: string
  sites?: string[]
  translationOf?: string
  /** TES-432: with a search, where the words matched (a search snippet: HTML escaped, matches in <mark>). */
  snippet?: string
  /** TES-455: the document's visibility when it is set (types with per-document visibility). TES-477: its own, else what it inherits from its parent pages */
  visibility?: 'public' | 'private'
  /** TES-559: the value of the type's embargo field (the draft's, when there is one). */
  embargo?: string
}

export const useDocInfo = (papi: ProjectApi, pid: string, ds: string, id: string, enabled = true) =>
  useQuery<DocInfo>({ queryKey: qk.info(pid, ds, id), queryFn: () => papi.info(ds, id), enabled, retry: (n, e: any) => e?.status !== 404 && n < 2, refetchOnWindowFocus: false })

export const useIssues = (papi: ProjectApi, pid: string, ds: string) => useQuery({ queryKey: qk.issues(pid, ds), queryFn: () => papi.issues(ds) })

// ---------------------------------------------------------------- people, roles and projects (one cache each)

/** A project's members, for pickers, assignees and names (needs content:read; quietly empty otherwise). */
export const useProjectMembers = (pid: string | undefined, enabled = true) => useQuery({
  queryKey: ['members', pid], enabled: !!pid && enabled, staleTime: 60_000, retry: false,
  queryFn: () => api<{ members: Member[] }>(`/v1/projects/${encodeURIComponent(pid!)}/members`).then((r) => r.members),
})
/** A project's roles: built-in, its own and its organization's. */
export const useProjectRoles = (pid: string | undefined, enabled = true) => useQuery({
  queryKey: ['roles', pid], enabled: !!pid && enabled, staleTime: 60_000, retry: false,
  queryFn: () => api<ProjectRolesResponse>(`/v1/projects/${encodeURIComponent(pid!)}/roles`),
})
/** Every project the person can open (instance admins: all of them). */
export const useProjects = (enabled = true) => useQuery({
  queryKey: ['projects'], enabled, staleTime: 60_000,
  queryFn: () => api<{ projects: Project[] }>('/v1/projects').then((r) => r.projects),
})
