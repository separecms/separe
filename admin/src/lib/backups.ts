// TES-430: server backups (Server admin › Services › Backups): types and API calls for /v1/instance/backups.
import { api } from '@/lib/api'
import type { BackupTarget, KindSpec, TargetTestResult } from '@/lib/dataops'

export type Frequency = 'off' | 'hourly' | 'every6h' | 'every12h' | 'daily' | 'weekly'
/** TES-706: auto = a full copy when the S3 bucket is on this server, a list otherwise. */
export type S3Media = 'auto' | 'manifest' | 'copy'
export type CompressionChoice = 'auto' | 'zstd' | 'gzip' | 'none'
export interface ServerRetention { keepLast: number; keepDaily?: number; keepWeekly?: number; keepMonthly?: number }

export interface ServerBackupSettings {
  frequency: Frequency; time: string; weekday: number; retention: ServerRetention; media: boolean; s3Media: S3Media
  compression: CompressionChoice; projectCompression: CompressionChoice; encrypt: boolean; includeSecretKey: boolean; notify: boolean; diskWarnPercent: number; localEnabled: boolean
  passphrase: { set: boolean; source: 'env' | 'stored' | null; readable: boolean | null }
}
export interface Progress { runId: string; phase: string; message: string; files: number; filesTotal: number | null; bytes: number; startedAt: string }
export interface Disk { path: string; totalBytes: number | null; freeBytes: number | null; freePercent: number | null; warn: boolean; warnPercent: number }
export interface ServerTarget extends BackupTarget { enabled: boolean }
export interface BackupsView {
  running: Progress | null
  last: { id: string; status: string; at: string; finishedAt: string | null; durationMs: number | null; bytes: number | null; originalBytes: number | null; error: string | null; hint: string | null } | null
  lastSuccessAt: string | null
  nextRunAt: string | null
  schedule: string
  failingStreak: number
  settings: ServerBackupSettings
  environment: { backupDir: string; database: string; analytics: 'sqlite' | 'postgres'; media: 'local' | 's3'; zstd: boolean; compressionInUse: string; secretKeyIncluded: boolean; s3Local: boolean | null; s3MediaInUse: 'manifest' | 'copy' | null }
  targets: ServerTarget[]
  kinds: KindSpec[]
  disk: Disk
  /** `at`: the moment the warning is about (ISO). */
  warnings: { code: string; message: string; hint?: string; at?: string }[]
  restore: { command: string; steps: string[]; docs: string }
}
export interface Archive {
  id: string; file: string; createdAt: string; finishedAt: string | null; durationMs: number | null; source: string; actor: string | null
  bytes: number | null; originalBytes: number | null; ratio: number | null; media: boolean; encrypted: boolean; secretKey: boolean
  compression: { method: string; level: number | null } | null; database: string | null; separeVersion: string | null
  targets: { id: string; name: string; ok: boolean; error?: string }[]; warning: string | null
  verify: { status: 'ok' | 'failed'; at: string; error: string | null } | null
  /** TES-441: kept whatever the retention says (a restore's safety backup until it is confirmed). */
  protected: { reason: 'safety' | 'restoring'; restoreId: string; at: string } | null
}

// TES-441: Restore from the Studio.
export interface Supervisor { supervised: boolean; canRestart: boolean; kind: 'docker' | 'systemd' | 'other' | null; source: string; detail: string; restartCommand: string | null }
export type RestorePhase = 'verifying' | 'backing-up' | 'scheduling' | 'restarting' | 'pending-restart' | 'failed'
export interface RestoreResult {
  restoreId: string; status: 'ok' | 'failed'; mode: 'restart' | 'next-start'; archiveId: string; archiveFile: string; archiveCreatedAt: string; archiveVersion: string | null; serverVersion: string; migrated: boolean
  requestedBy: { id: string; email: string }; requestedAt: string; appliedAt: string; durationMs: number; safetyBackupId: string | null; safetyDir: string | null; warnings: string[]
  error: string | null; code: string | null; hint: string | null; confirmedAt: string | null; confirmedBy: string | null
}
export interface RestoreStatus {
  maintenance: { reason: string; restoreId: string; since: string; message: string; retryAfter: number } | null
  job: { restoreId: string; phase: RestorePhase; message: string; mode: 'restart' | 'next-start'; archiveId: string; archiveFile: string; startedAt: string; by: string; safetyBackupId: string | null; error: string | null; code: string | null; hint: string | null; restartAt: string | null } | null
  pending: { restoreId: string; mode: 'restart' | 'next-start'; archiveId: string; archiveFile: string; archiveCreatedAt: string; requestedBy: string; requestedAt: string; passphrase: string | null; safetyBackupId: string | null; attempts: number } | null
  last: RestoreResult | null
  supervisor: Supervisor
  confirmText: string
  exitCode: number
  serverVersion: string
}
export interface Counts { projects: number | null; organizations: number | null; users: number | null; documents: number | null }
export interface RestoreReview {
  archive: { id: string; file: string; createdAt: string; separeVersion: string; bytes: number | null; originalBytes: number; entries: number; target: string; encrypted: boolean; secretKey: boolean; database: string
    compression: { method: string; level: number | null }; media: { included: boolean; storage: string; s3: string | null; files: number; bytes: number } }
  ok: boolean
  integrity: { ok: boolean; problems: string[] }
  databases: { name: string; ok: boolean; bytes: number; tables?: number; rows?: number; problem?: string }[]
  counts: { archive: Counts | null; current: Counts }
  compatibility: { ok: boolean; migrate: boolean; code: string | null; message: string; hint: string | null }
  plan: { path: string; action: string; detail?: string }[]
  warnings: string[]
  passphrase: { needed: boolean; source: 'stored' | 'env' | 'typed' | null }
  safetyBackup: { encrypted: boolean; media: boolean; targets: string[] }
  supervisor: Supervisor
  confirmText: string
}
export interface VerifyResult { id: string; ok: boolean; target: string; entries: number; problems: string[]; databases: { name: string; ok: boolean; tables?: number; rows?: number; problem?: string }[] }
export interface PrunePlan { keep: { id: string; createdAt: string; bytes: number }[]; remove: { id: string; createdAt: string; bytes: number }[]; freesBytes: number }

export interface ProjectRow {
  id: string; name: string; organizationId: string | null; archived: boolean; enabled: boolean
  policy: { disabled: true; reason: string; by: string; at: string } | null
  /** TES-925: the organization's backup policy covers it (its own schedules wait). */
  organizationPolicy: { nextRunAt: string | null; lastSuccessAt: string | null; error: string | null; late: boolean } | null
  targets: { id: string; name: string; kind: string }[]
  schedules: { id: string; name: string; cron: string; enabled: boolean; target: string; retention: Record<string, number>; lastRunAt: string | null; lastStatus: string | null; lastError: string | null; nextRunAt: string | null }[]
  snapshots: number; bytes: number; lastSnapshotAt: string | null; lastSnapshotKind: string | null; lastFailure: { at: string; error: string | null } | null
  status: 'ok' | 'failing' | 'paused' | 'unscheduled' | 'off'; settingsUrl: string
}
export interface Overview {
  summary: { projects: number; off: number; failing: number; unscheduled: number; paused: number }
  groups: { organization: { id: string; name: string }; projects: ProjectRow[] }[]
  nextRuns: { kind: 'server' | 'project'; at: string; label: string; projectId: string | null }[]
}
export interface HistoryItem {
  id: string; kind: 'server' | 'project'; projectId: string | null; projectName: string | null; snapshotId: string | null; target: string | null; targetId?: string | null
  /** actor: the stored email, user id or token:<label>; actorName: the person's name when the server knows them. */
  source: string; actor: string | null; actorName?: string | null; status: 'running' | 'ok' | 'error' | 'skipped'; startedAt: string; finishedAt: string | null; durationMs: number | null
  bytes: number | null; originalBytes: number | null; ratio: number | null; media: boolean | null; error: string | null; hint: string | null
  encrypted: boolean | null; compression: { method: string } | string | null; verify: { status: string; at: string } | null; available: boolean
}
export interface HistoryPage { page: number; pageSize: number; total: number; pages: number; sort: string; order: 'asc' | 'desc'; items: HistoryItem[] }
export interface Usage {
  totals: { serverBytes: number; serverOriginalBytes: number; serverArchives: number; projectBytes: number; projectSnapshots: number }
  onServerDisk: { serverArchivesBytes: number; projectSnapshotsBytes: number }
  disk: Disk
  targets: { id: string; name: string; kind: string; scope: 'server' | 'project'; projectId: string | null; bytes: number; items: number }[]
  projects: { projectId: string; name: string; bytes: number; snapshots: number }[]
  trend: { day: string; kind: 'server' | 'project'; bytes: number; runs: number; failed: number }[]
  nextPrune: { server: { archives: number; bytes: number }; projects: { projectId: string; name: string; schedule: string; snapshots: number; bytes: number }[] }
}

const B = '/v1/instance/backups'
export const bkeys = {
  view: ['backups'] as const,
  archives: ['backups', 'archives'] as const,
  overview: ['backups', 'overview'] as const,
  history: (q: object) => ['backups', 'history', q] as const,
  usage: ['backups', 'usage'] as const,
  restore: ['backups', 'restore'] as const,
}

export const backupsApi = {
  view: () => api<BackupsView>(B),
  settings: (body: Record<string, unknown>) => api<{ settings: BackupsView; passphrase?: string }>(`${B}/settings`, { method: 'PATCH', body }),
  preview: (retention: ServerRetention) => api<PrunePlan>(`${B}/settings/preview`, { method: 'POST', body: { retention } }),
  run: (proof: { currentPassword?: string; code?: string } = {}) => api<{ run: { id: string } }>(`${B}/run`, { method: 'POST', body: proof }),
  archives: () => api<{ archives: Archive[] }>(`${B}/archives`),
  verify: (id: string) => api<VerifyResult>(`${B}/archives/${encodeURIComponent(id)}/verify`, { method: 'POST', body: {} }),
  remove: (id: string) => api(`${B}/archives/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  download: (id: string, proof?: { currentPassword?: string; code?: string }) => api<{ url: string; expiresAt: string; file: string }>(`${B}/archives/${encodeURIComponent(id)}/download`, { method: 'POST', body: proof ?? {} }), // TES-537: a step-up confirmation for an archive with the secret key
  createTarget: (body: Record<string, unknown>) => api<{ target: ServerTarget }>(`${B}/targets`, { method: 'POST', body }),
  updateTarget: (id: string, body: Record<string, unknown>) => api<{ target: ServerTarget }>(`${B}/targets/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
  deleteTarget: (id: string) => api(`${B}/targets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testTarget: (id: string) => api<TargetTestResult>(`${B}/targets/${encodeURIComponent(id)}/test`, { method: 'POST', body: {} }),
  overview: () => api<Overview>(`${B}/overview`),
  setProject: (pid: string, enabled: boolean, reason?: string) => api(`${B}/projects/${encodeURIComponent(pid)}`, { method: 'PUT', body: { enabled, ...(reason ? { reason } : {}) } }),
  history: (q: Record<string, string | number | undefined>) => api<HistoryPage>(`${B}/history`, { query: q }),
  usage: () => api<Usage>(`${B}/usage`),
  // TES-441
  restoreStatus: () => api<RestoreStatus>(`${B}/restore`),
  review: (id: string, passphrase?: string) => api<RestoreReview>(`${B}/archives/${encodeURIComponent(id)}/restore/review`, { method: 'POST', body: passphrase ? { passphrase } : {} }),
  restore: (id: string, body: { confirm: string; currentPassword?: string; code?: string; passphrase?: string; mode: 'restart' | 'next-start' }) => api<RestoreStatus>(`${B}/archives/${encodeURIComponent(id)}/restore`, { method: 'POST', body }),
  cancelRestore: () => api<RestoreStatus>(`${B}/restore/cancel`, { method: 'POST', body: {} }),
  confirmRestore: () => api<RestoreStatus>(`${B}/restore/confirm`, { method: 'POST', body: {} }),
}

export const FREQUENCY_LABEL: Record<Frequency, string> = { off: 'Off (manual only)', hourly: 'Every hour', every6h: 'Every 6 hours', every12h: 'Every 12 hours', daily: 'Daily', weekly: 'Weekly' }
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
export const COMPRESSION_LABEL: Record<CompressionChoice, string> = { auto: 'Automatic (zstd when available)', zstd: 'zstd', gzip: 'gzip', none: 'Off' }
export const SOURCE_LABEL: Record<string, string> = { schedule: 'Schedule', manual: 'Manual', cli: 'CLI', upgrade: 'Before upgrade', scheduled: 'Schedule', safety: 'Safety', deploy: 'Deploy', migration: 'Migration', restore: 'Before restore', adopted: 'Found on disk' }

export const duration = (ms?: number | null) => (ms == null ? '—' : ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`)
/** Stored size as a share of the original, e.g. "38%". */
export const ratio = (r?: number | null) => (r == null ? '' : `${Math.round(r * 100)}%`)
