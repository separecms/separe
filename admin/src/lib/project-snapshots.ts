// TES-925: a new project from a snapshot of a project of the organization, also of a deleted one: types and calls of
// /v1/organizations/:oid/project-snapshots (src/server/routes/project-snapshots.ts).
import { useQuery } from '@tanstack/react-query'
import { api } from './api'

export type SourceState = 'live' | 'deleted' | 'gone'
export interface SourceProject {
  id: string; name: string; /** `gone`: deleted for good; only its snapshots are left. */ state: SourceState; deletedAt: string | null
  places: { targetId: string; name: string; kind: string; snapshots: number }[]
  /** Nothing on the server says whose it was: only instance admins see it. */ unknownOwner?: true
}
export interface SourceSnapshot {
  id: string; createdAt: string; kind: string; label: string; targetId: string; target: string
  datasets: { name: string; documents: number }[]; documents: number; files: number; bytes: number
}
/** What a person sets up again, on `screen` of the new project (a path within it). */
export interface SetUpAgain { key: string; title: string; note: string; screen: string; count?: number }
export interface NewProjectFromSnapshot {
  dryRun: boolean; project: { id: string; name: string; url: string; dataset: string } | null; name: string
  source: { projectId: string; name: string; state: SourceState }
  snapshot: { id: string; createdAt: string; label: string; targetId: string; target: string }
  brings: { types: number; datasets: { name: string; visibility: 'public' | 'private'; documents: number; drafts: number }[]; documents: number; files: number; bytes: number; comments: number; discussions: number; redirects: number; roles: number }
  filesMissing: number; off: SetUpAgain[]; notBrought: SetUpAgain[]; warnings: string[]
}

const S = (oid: string) => `/v1/organizations/${encodeURIComponent(oid)}/project-snapshots`
const enc = encodeURIComponent
export const projectSnapshotsKey = (oid: string | undefined) => ['organization', oid, 'project-snapshots'] as const
export const projectSnapshotsApi = {
  projects: (oid: string) => api<{ projects: SourceProject[] }>(S(oid)),
  snapshots: (oid: string, source: string) => api<{ project: SourceProject; snapshots: SourceSnapshot[]; more: number; unreadable: { targetId: string; name: string; error: string }[] }>(`${S(oid)}/${enc(source)}`),
  make: (oid: string, source: string, id: string, body: { target: string; name?: string; dryRun?: boolean }) => api<NewProjectFromSnapshot>(`${S(oid)}/${enc(source)}/${enc(id)}/new-project`, { method: 'POST', body }),
}
/** The projects of an organization with snapshots; only its administrators may ask. */
export const useSourceProjects = (oid: string | undefined, enabled: boolean) =>
  useQuery({ queryKey: projectSnapshotsKey(oid), queryFn: () => projectSnapshotsApi.projects(oid!), enabled: enabled && !!oid })
