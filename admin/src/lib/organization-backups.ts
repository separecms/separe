// TES-925: the backup policy of an organization (Organization settings › Backups): types and calls of
// /v1/organizations/:oid/backups (src/server/routes/organization-backups.ts).
import { api } from './api'
import type { HistoryPage } from './backups'
import type { BackupTarget, KindSpec, Retention, TargetTestResult } from './dataops'

export type OrgBackupStatus = 'failing' | 'late' | 'none' | 'off' | 'waiting' | 'ok'
export interface OrgBackupProject {
  id: string; name: string; archived: boolean; defaultDataset: string; status: OrgBackupStatus
  covered: boolean; /** Why the policy leaves it out. */ leftOut: string | null
  lastSuccessAt: string | null; ageHours: number | null; lastRunAt: string | null; nextRunAt: string | null; error: string | null
  snapshots: number; bytes: number | null; storedBytes: number
}
export interface LeftOut { projectId: string; reason: string }
export interface OrgBackupPolicy {
  configured: boolean; enabled: boolean; cron: string; schedule: string; retention: Retention
  targets: { id: string; name: string; kind: string; encrypt: boolean; test: { ok: boolean; at: string } | null }[]
  leftOut: (LeftOut & { name: string })[]; updatedAt: string | null; updatedBy: string | null; warnings: string[]
}
export interface OrgBackups {
  policy: OrgBackupPolicy; suspended: boolean
  summary: { projects: number; covered: number; failing: number; late: number; none: number; off: number; storedBytes: number }
  projects: OrgBackupProject[]
}
export interface PolicyInput { enabled: boolean; cron: string; targets: string[]; retention: Retention; leftOut: LeftOut[] }
export interface PlanProject {
  id: string; name: string; isNew: boolean; off: boolean; unprotected: boolean
  schedules: { id: string; name: string; cron: string; enabled: boolean }[]; targets: { id: string; name: string; kind: string }[]
}
export interface PolicyPlan { enabled: boolean; covered: PlanProject[]; released: PlanProject[]; leftOut: (LeftOut & { name: string })[]; warnings: string[] }

const B = (oid: string) => `/v1/organizations/${encodeURIComponent(oid)}/backups`
export const orgBackupKeys = {
  all: (oid: string) => ['organization', oid, 'backups'] as const,
  targets: (oid: string) => ['organization', oid, 'backups', 'targets'] as const,
  kinds: (oid: string) => ['organization', oid, 'backups', 'kinds'] as const,
}
export const orgBackupsApi = (oid: string) => ({
  get: () => api<OrgBackups>(B(oid)),
  save: (body: PolicyInput, dryRun: boolean) => api<{ dryRun: boolean; plan: PolicyPlan; policy: OrgBackupPolicy }>(B(oid), { method: 'PATCH', body: { ...body, dryRun } }),
  run: (projectId: string) => api<{ ok: boolean; error: string | null; snapshotId: string | null }>(`${B(oid)}/run`, { method: 'POST', body: { projectId } }),
  kinds: () => api<{ kinds: KindSpec[] }>(`${B(oid)}/kinds`),
  targets: () => api<{ targets: BackupTarget[]; secretKeyConfigured: boolean }>(`${B(oid)}/targets`),
  createTarget: (body: Record<string, unknown>) => api<{ target: BackupTarget }>(`${B(oid)}/targets`, { method: 'POST', body }),
  updateTarget: (id: string, body: Record<string, unknown>) => api<{ target: BackupTarget }>(`${B(oid)}/targets/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  deleteTarget: (id: string) => api(`${B(oid)}/targets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testTarget: (id: string) => api<TargetTestResult>(`${B(oid)}/targets/${encodeURIComponent(id)}/test`, { method: 'POST', body: {} }),
  history: (q: Record<string, string | number | undefined>) => api<HistoryPage>(`${B(oid)}/history`, { query: q }),
})
