// TES-925: the trash of projects, for the delete dialog (Settings › General), Organization settings › Deleted projects
// and Server admin › Deleted projects. Server: src/server/routes/deleted-projects.ts. Agents read the list and are sent
// here for the rest (docs/guides/projects.md#deleted-projects).
import { useQuery } from '@tanstack/react-query'
import { api } from './api'

export interface SnapshotPlace { targetId: string; name: string; kind: string; snapshots: number; bytes: number; /** They cannot go with the project: the target is out of its reach, or the organization keeps them. */ stays?: 'unreachable' | 'organization' }
export interface DeletedProject {
  id: string; name: string; organization: { id: string; name: string } | null; archived: boolean
  deletedAt: string; deletedBy: { id: string; name: string } | null
  restoreUntil: string; daysLeft: number; state: 'restorable' | 'deleting'
  datasets: string[]; fileBytes: number; snapshots: SnapshotPlace[]
}
export interface MissedItem { kind: string; name: string; dueAt: string | null; count: number; outcome: 'next' | 'stopped'; nextAt?: string | null }
export interface RestoredProject { id: string; name: string; organizationId: string; dryRun: boolean; warnings: string[]; missed: { total: number; items: MissedItem[] } }
export interface TrashSettings { days: number; default: number; projects: number; due: number }
/** DELETE /v1/projects/:pid: what a delete would do (?dryRun=true), and what it did. */
export interface DeletePreview { id: string; name: string; organizationId: string; trashed: boolean; days: number; canRestore: boolean; snapshots: SnapshotPlace[] }
export interface DeleteResult { id: string; name: string; organizationId: string; trashed: boolean; deletedAt: string; restoreUntil: string | null; canRestore: boolean; /** Snapshots that could not be deleted yet; the server goes on. */ snapshotsWaiting?: number }

/** The kinds of work a restore lists (src/projects/missed.ts), as the person knows them. */
export const MISSED_LABEL: Record<string, string> = {
  release: 'Release', schedule: 'Scheduled document', automation: 'Automation', automation_run: 'Automation run', backup: 'Backup', digest: 'Digest',
  agent_run: 'AI agent run', agent_goal: 'AI agent goal', translation: 'Translation', webhook: 'Webhook', email: 'Email', notification: 'Notification',
  plugin_job: 'Plugin job', reminder: 'Reminder', notice: 'Notices', chat: 'Chat message',
}

const enc = encodeURIComponent
const base = (oid: string) => `/v1/organizations/${enc(oid)}/deleted-projects`
const INSTANCE = '/v1/instance/deleted-projects'

export const deletedProjectsKey = ['deleted-projects'] as const
export const deletedProjectsApi = {
  list: (oid: string) => api<{ days: number; projects: DeletedProject[] }>(base(oid)),
  all: () => api<{ settings: TrashSettings; projects: DeletedProject[] }>(INSTANCE),
  setDays: (days: number, dryRun = false) => api<{ settings: TrashSettings }>(INSTANCE, { method: 'PATCH', body: { days, ...(dryRun ? { dryRun } : {}) } }),
  restore: (oid: string, id: string, dryRun = false) => api<RestoredProject>(`${base(oid)}/${enc(id)}/restore`, { method: 'POST', body: dryRun ? { dryRun } : {} }),
  purge: (oid: string, id: string, name: string, snapshots: boolean) =>
    api<{ keptSnapshots: SnapshotPlace[] }>(`${base(oid)}/${enc(id)}`, { method: 'DELETE', query: { confirm: name, ...(snapshots ? { snapshots: 'delete' } : {}) } }),
}

/** The deleted projects of an organization; not asked for while `enabled` is false (only its administrators may). */
export const useDeletedProjects = (oid: string | undefined, enabled: boolean) =>
  useQuery({ queryKey: [...deletedProjectsKey, oid], queryFn: () => deletedProjectsApi.list(oid!), enabled: enabled && !!oid })
export const useAllDeletedProjects = (enabled = true) => useQuery({ queryKey: [...deletedProjectsKey, 'instance'], queryFn: deletedProjectsApi.all, enabled })
