// TES-925: the snapshots of projects deleted for good: types and calls of /v1/organizations/:oid/backups/kept and
// /v1/instance/backups/kept (src/backups/kept.ts).
import { api } from './api'

export interface KeptTarget {
  targetId: string; name: string; kind: string; path?: string; state: 'ok' | 'gone' | 'failing' | 'missing'; error: string | null; checkedAt: string | null; bytes: number
  snapshots: { id: string; createdAt: string; kind: string; label: string; bytes: number; goesAt: string | null; requested: boolean; error: string | null }[]
}
export interface KeptProject {
  projectId: string; name: string; organization: { id: string; name: string } | null; deletedAt: string | null
  snapshots: number; bytes: number; oldestAt: string; newestAt: string; nextAt: string | null; lastAt: string | null; withoutDate: number; targets: KeptTarget[]
}
export interface KeptSnapshotsList { summary: { projects: number; snapshots: number; bytes: number; attention: number }; looking: boolean; projects: KeptProject[] }
export interface DeletedKept { snapshots: number; bytes: number; left: { targetId: string; name: string; state: KeptTarget['state']; error: string | null; snapshots: number }[] }

const base = (oid?: string) => `${oid ? `/v1/organizations/${encodeURIComponent(oid)}` : '/v1/instance'}/backups/kept`
export const keptKey = (oid?: string) => (oid ? ['organization', oid, 'backups', 'kept'] : ['backups', 'kept'])
export const keptApi = {
  list: (oid?: string) => api<KeptSnapshotsList>(base(oid)),
  /** An organization's go through its own route; the server's is for those no organization has. */
  remove: (p: KeptProject, forget: boolean) => api<DeletedKept>(`${base(p.organization?.id)}/${encodeURIComponent(p.projectId)}`, { method: 'DELETE', query: { confirm: p.name, ...(forget ? { forget: 'true' } : {}) } }),
}
