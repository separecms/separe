// WS-E data ops: types and API calls for backups, snapshots, export/import, promote and deploy.
import type { ProjectApi } from './api'

/** A target form field (src/dataops/targets/index.ts: the one registry for project and server targets). */
export interface FieldSpec {
  name: string; label: string; type: 'string' | 'number' | 'boolean' | 'select' | 'text'; secret?: boolean; required?: boolean; placeholder?: string; help?: string
  options?: string[]; optionLabels?: Record<string, string>; default?: string | number | boolean
  showIf?: { field: string; in: string[] }; warn?: { in: string[]; message: string }; operatorOnly?: boolean
}
export interface KindSpec { kind: string; label: string; description: string; fields: FieldSpec[]; scopes: ('project' | 'organization' | 'server')[]; operatorOnly: boolean; network: boolean }
/** A connection test: a failure names its cause (`code`) and the next step (`hint`). SFTP asks to confirm the host key (code host_key_unconfirmed, details.hostKey). */
export interface TargetTestResult { ok: boolean; message: string; ms?: number; code?: string; hint?: string; details?: Record<string, unknown> }
export interface SecretInfo { set: boolean; source?: 'env' | 'encrypted'; env?: string }
export interface BackupTarget {
  id: string; name: string; kind: string; config: Record<string, unknown>; secrets: Record<string, SecretInfo>; encrypt: boolean; builtin: boolean
  createdAt: string; updatedAt: string; lastTest: { ok: boolean; message: string; at: string } | null
  /** TES-925: a target of the organization, seen from a project: its name only. */
  organization?: boolean
}
/** TES-925: what a project sees of the organization's backup policy (src/backups/organization.ts, planOf). */
export interface OrganizationPlan {
  organization: { id: string; name: string }; status: 'failing' | 'late' | 'off' | 'waiting' | 'ok'; cron: string; schedule: string; retention: Retention
  targets: { id: string; name: string; kind: string; encrypt: boolean }[]
  lastRunAt: string | null; lastStatus: string | null; lastSuccessAt: string | null; nextRunAt: string | null
}
export interface BackupPolicyView {
  enabled: boolean; policy: { reason: string | null; at: string } | null; hint: string | null
  /** The organization's policy covers the project: its own schedules and targets wait. */ organization: OrganizationPlan | null
  /** You administer the organization (you may delete what its policy keeps). */ organizationAdmin: boolean
}
export interface Retention { keepLast?: number; keepHourly?: number; keepDaily?: number; keepWeekly?: number; keepMonthly?: number }
export interface Schedule {
  id: string; name: string; targetId: string; cron: string; datasets: string[] | null; retention: Retention; enabled: boolean
  lastRunAt: string | null; lastStatus: string | null; lastError: string | null; lastSnapshotId: string | null; nextRunAt: string | null
}
/** TES-736: who made a snapshot (src/dataops/snapshot-view.ts). */
export interface SnapshotCreator { kind: 'user' | 'token' | 'schedule' | 'system'; id: string | null; name: string }
export interface Snapshot {
  id: string; targetId: string; kind: 'manual' | 'scheduled' | 'safety' | 'deploy' | 'migration'; label: string; createdAt: string; scheduleId?: string | null
  /**
   * `documents` counts drafts too (`drafts` of them). `assets`: the asset files it references. `bytes`: what it added to
   * its target; `totalBytes`: the full size of what it restores (absent in older rows); `rescanned`: what it added is not known.
   */
  summary: {
    datasets: { name: string; documents: number; drafts: number; assets: number }[]; schemaVersion: number; assets: number; bytes: number; encrypted: boolean; missingAssets?: number
    totalBytes?: number; uploadedAssets?: number; reusedAssets?: number; rescanned?: boolean
  }
  /** TES-736: the list and inspect routes add these. */
  createdBy?: SnapshotCreator | null
  schedule?: { id: string; name: string | null; exists: boolean } | null
  restoreOf?: { id: string; createdAt: string | null; label: string | null; targetId: string | null; exists: boolean } | null
}
/** TES-736: GET …/snapshots/:id: the manifest without the schema definition, with the sizes and the view fields. */
export interface SnapshotDetail extends Omit<Snapshot, 'summary'> {
  projectId: string; projectName: string; target: string; encrypted: boolean; compression: 'gzip' | 'zstd' | 'none'
  schema: { version: number; types: string[] }
  datasets: { name: string; visibility: 'public' | 'private'; documents: number; drafts: number; assets: number; bytes: number; originalBytes?: number; comments?: { count: number } }[]
  assets: { path: string; size: number }[]
  missingAssets: string[]
  discussions?: { count: number }
  sizes: { added: number | null; total: number; data: number; files: number; documents: number | null }
  activity: { path: string; allowed: boolean }
}
export interface DocChange { id: string; type: string; op: 'added' | 'removed' | 'changed'; fields?: string[] }
export interface DocDiff { added: number; removed: number; changed: number; unchanged: number; changes: DocChange[]; truncated: boolean }
export interface SnapshotDiff { from: string; to: string; schema: { changes: number; breaking: boolean }; datasets: (DocDiff & { name: string })[] }
export interface RestoreResult { snapshotId: string; dryRun: boolean; safetySnapshot?: string; schema: string; schemaChanges?: number; datasets: { dataset: string; upserted: number; deleted: number; unchanged: number; diff?: DocDiff; comments?: CommentRestore; redirects?: RedirectRestore }[]; assetsDownloaded: number }
/** TES-750: what a restore does with a dataset's redirects (absent: the snapshot holds none, or only documents are restored). */
export interface RedirectRestore { restored: number; removed: number; unchanged: number; skipped?: number }
/** TES-744/750: what a promotion does (or would do) with the source's managed redirects. */
export type PromoteRedirects =
  | { carried: true; created: number; updated: number; unchanged: number; kept: number; conflicts: { from: string; site?: string; lang?: string; target: { to: string; status: number; enabled: boolean; auto: boolean }; source: { to: string; status: number; enabled: boolean } }[]; warnings: { code: string; id?: string; message: string }[] }
  | { carried: false; reason: 'ids' | 'off'; left: number; hint: string }
export interface PromoteResult { from: string; to: string; mode: 'published' | 'all'; dryRun: boolean; diff: DocDiff; safetySnapshot?: string; result?: { upserted: number; deleted: number }; draftsLeft: number; redirects: PromoteRedirects }
/** TES-538: what a restore does with a dataset's comments (absent: the snapshot holds none, they stay as they are). */
export interface CommentRestore { restored: number; skipped: number; removed: number }

export const dkeys = {
  targets: (pid: string) => ['backup-targets', pid] as const,
  kinds: (pid: string) => ['backup-kinds', pid] as const,
  schedules: (pid: string) => ['backup-schedules', pid] as const,
  snapshots: (pid: string, target?: string) => ['snapshots', pid, target ?? 'all'] as const,
  /** TES-736: under ['snapshots', pid], so every change that refreshes the list refreshes the detail too. */
  snapshot: (pid: string, id: string, target?: string) => ['snapshots', pid, 'detail', id, target ?? 'any'] as const,
  policy: (pid: string) => ['backup-policy', pid] as const,
}

export function dataopsApi(papi: ProjectApi) {
  const inst = papi.inst
  return {
    kinds: () => papi.get<{ kinds: KindSpec[]; secretKeyConfigured: boolean }>('/backup/kinds'),
    /** TES-430: whether an instance admin turned this project's backups off, and why. */
    policy: () => papi.get<BackupPolicyView>('/backup/policy'),
    targets: () => papi.get<{ targets: BackupTarget[]; secretKeyConfigured: boolean }>('/backup/targets'),
    createTarget: (body: unknown) => papi.send<{ target: BackupTarget }>('/backup/targets', { method: 'POST', body }),
    updateTarget: (id: string, body: unknown) => papi.send<{ target: BackupTarget }>(`/backup/targets/${id}`, { method: 'PATCH', body }),
    deleteTarget: (id: string) => papi.send(`/backup/targets/${id}`, { method: 'DELETE' }),
    testTarget: (id: string) => papi.send<TargetTestResult>(`/backup/targets/${id}/test`, { method: 'POST' }),
    schedules: () => papi.get<{ schedules: Schedule[] }>('/backup/schedules').then((r) => r.schedules),
    createSchedule: (body: unknown) => papi.send<{ schedule: Schedule }>('/backup/schedules', { method: 'POST', body }),
    updateSchedule: (id: string, body: unknown) => papi.send<{ schedule: Schedule }>(`/backup/schedules/${id}`, { method: 'PATCH', body }),
    deleteSchedule: (id: string) => papi.send(`/backup/schedules/${id}`, { method: 'DELETE' }),
    runSchedule: (id: string) => papi.send<{ snapshot: Snapshot }>(`/backup/schedules/${id}/run`, { method: 'POST' }),
    snapshots: (target?: string, rescan?: boolean) => papi.send<{ snapshots: Snapshot[] }>('/snapshots', { method: 'GET', query: { target, rescan: rescan ? 1 : undefined } }).then((r) => r.snapshots),
    /** TES-364: one page of snapshots (newest first by default) with the total. */
    snapshotPage: (target: string | undefined, q: { page: number; pageSize: number; sort?: string; order: 'asc' | 'desc' }, kind?: string) =>
      papi.send<{ snapshots: Snapshot[]; total: number }>('/snapshots', { method: 'GET', query: { target, kind, ...q } }),
    /** TES-736: one snapshot (without a target: the one that holds it, local first). */
    snapshot: (id: string, target?: string) => papi.send<SnapshotDetail>(`/snapshots/${encodeURIComponent(id)}`, { method: 'GET', query: { target } }),
    copySnapshot: (id: string, from: string, to: string) => papi.send<{ snapshot: Snapshot }>(`/snapshots/${encodeURIComponent(id)}/copy`, { method: 'POST', body: { from, to } }),
    createSnapshot: (body: { target?: string; label?: string; datasets?: string[] }) => papi.send<{ snapshot: Snapshot & { uploadedAssets: number; reusedAssets: number } }>('/snapshots', { method: 'POST', body }),
    deleteSnapshot: (id: string, target: string) => papi.send(`/snapshots/${id}`, { method: 'DELETE', query: { target } }),
    diff: (id: string, target: string, against = 'live') => papi.send<SnapshotDiff>(`/snapshots/${id}/diff`, { method: 'GET', query: { target, against } }),
    restore: (id: string, body: { target: string; datasets?: string[]; schema?: boolean; settings?: boolean; dryRun?: boolean }) => papi.send<RestoreResult>(`/snapshots/${id}/restore`, { method: 'POST', body }),
    prune: (target: string) => papi.send<{ deletedBlobs: number; keptBlobs: number; skipped?: string }>('/snapshots/prune', { method: 'POST', body: { target } }),
    downloadUrl: (id: string, target: string) => `${inst}/snapshots/${encodeURIComponent(id)}/download?target=${encodeURIComponent(target)}`,
    exportUrl: (opts: { dataset?: string; assets: boolean; drafts: boolean; comments?: boolean }) => {
      const q = new URLSearchParams()
      if (opts.dataset) q.set('dataset', opts.dataset)
      if (!opts.assets) q.set('assets', '0')
      if (!opts.drafts) q.set('drafts', '0')
      if (opts.comments) q.set('comments', '1') // feat/comment-attachments
      return `${inst}/export${q.size ? `?${q}` : ''}`
    },
    promote: (from: string, body: { to: string; mode: 'published' | 'all'; deleteMissing: boolean; dryRun: boolean; createTarget?: boolean; redirects?: boolean }) =>
      papi.send<PromoteResult>(`/datasets/${encodeURIComponent(from)}/promote`, { method: 'POST', body }),
    copyToServer: (body: { target: string; datasets?: string[]; schema?: boolean; settings?: boolean; dryRun?: boolean }) =>
      papi.send<{ snapshotId: string; target: string; dryRun: boolean; remote: RestoreResult }>('/copy-to-server', { method: 'POST', body }),
  }
}

export const KIND_LABEL: Record<string, string> = { manual: 'Manual', scheduled: 'Scheduled', safety: 'Safety', deploy: 'Copy to server', migration: 'Migration' }

export const CRON_PRESETS: { value: string; label: string }[] = [
  { value: '@every 1h', label: 'Every hour' },
  { value: '@every 6h', label: 'Every 6 hours' },
  { value: '0 3 * * *', label: 'Daily at 03:00 UTC' },
  { value: '0 3 * * 0', label: 'Weekly (Sunday 03:00 UTC)' },
  { value: '0 3 1 * *', label: 'Monthly (1st, 03:00 UTC)' },
]
