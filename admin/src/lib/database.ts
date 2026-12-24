// Server admin › Database & storage (2026-11-16): the read-only database statistics of the instance (GET /v1/instance/database…).
// Server: src/store/inspect/. Screens: screens/instance/DatabasePage.tsx.
import { useQuery } from '@tanstack/react-query'
import { api } from './api'

export type DbId = 'main' | 'analytics' | 'firewall'
export type AreaId = 'content' | 'history' | 'identity' | 'activity' | 'analytics' | 'ai' | 'automations' | 'email' | 'webhooks' | 'backups' | 'firewall' | 'plugins' | 'forms' | 'system' | 'other'
export interface Count { rows: number; exact: boolean }

export interface SqliteInfo {
  version: string; pageSize: number; pageCount: number; freelistCount: number; journalMode: string; autoVacuum: 'none' | 'full' | 'incremental'; encoding: string
  analyzed: boolean; dbstat: boolean; freeBytes: number; usedBytes: number; sizeSource: 'dbstat' | 'estimate'
  foreignKeys?: boolean; synchronous?: string; busyTimeoutMs?: number; walAutocheckpoint?: number
}
export interface DatabaseFile { name: string; role: 'database' | 'wal' | 'shared memory'; path: string; bytes: number }
export interface DatabaseInfo {
  id: DbId; label: string; role: string; engine: 'sqlite' | 'postgres'; exists: boolean; path?: string | null
  tables: number; rows: number; dataBytes: number; indexBytes: number; bytes: number; files: DatabaseFile[]; sqlite?: SqliteInfo; location?: string; error?: string
}
/** Where the analytics are and whether they can be stored now. `lost`: what did not fit into memory while the database was away, since the server started. */
export interface AnalyticsStatus {
  kind: 'sqlite' | 'postgres'; location: string; schema?: string; sharedWithContent?: boolean; available: boolean; since?: string; problem?: { message: string; hint?: string }
  waiting: { requests: number; logRows: number }; lost: { requests: number; logRows: number }
}
export interface PostgresInfo {
  version: string; versionNum: number; database: string; user: string; schema: string; databaseBytes: number; schemaBytes: number; uptimeSeconds: number; startedAt: string | null
  connections: { total: number; active: number; idleInTransaction: number; max: number }; cacheHitRatio: number | null
  transactions: { commits: number; rollbacks: number; deadlocks: number; tempBytes: number; statsSince: string | null }
  settings: { sharedBuffers: string; dataChecksums: string; autovacuum: string; encoding: string; statementTimeout: string }
}
export interface SizeEntry { name: string; kind: 'dir' | 'file'; bytes: number; files: number; children?: SizeEntry[] }
export interface Overview {
  generatedAt: string; measuredAt: string; measureMs: number; cacheSeconds: number
  engine: 'sqlite' | 'postgres'; engineVersion: string
  location: { kind: 'sqlite'; file: string; directory: string } | { kind: 'postgres'; url: string; host: string | null; port: number; database: string | null; user: string | null; schema: string; ssl: string | null; passwordSet: boolean }
  postgres?: PostgresInfo | null; postgresError?: string
  databases: DatabaseInfo[]
  analytics: AnalyticsStatus
  bytes: { databases: number; tables: number; postgresDatabase?: number }
  areas: { id: AreaId; label: string; description: string; tables: number; rows: number; bytes: number; share: number }[]
  /** TES-642: every table with its size, largest first. */
  tables: TableRow[]
  sizeSource: Record<string, 'dbstat' | 'estimate' | 'postgres' | 'missing' | 'error'>
  totals: { documents: Count | null; revisions: Count | null; transactions: Count | null; assets: (Count & { bytes: number }) | null; projects: Count | null; datasets: Count | null; users: Count | null; organizations: Count | null; activityEvents: Count | null; analyticsRequests: Count | null }
  migrations: { applied: number; available: number; pending: string[]; latest: { number: number; name: string; appliedAt: string | null } | null }
  media: { kind: 'local'; location: string; bytes: number; files: number; truncated: boolean } | { kind: 's3'; bucket: string; prefix: string; endpoint: string | null; region: string | null; localCache: SizeEntry | null; localCacheMb: number }
  dataDirectory: { path: string; exists: boolean; bytes: number; files: number; truncated: boolean; entries: SizeEntry[] } | null
  imageCache: { path: string; bytes: number; maxMb: number }
  disk: { path: string; totalBytes: number; freeBytes: number } | null
  backups: { lastServerBackup: { id: string; status: string; finishedAt: string | null; bytes: number | null } | null
    integrity: { status: 'ok' | 'failed' | 'unknown'; checkedAt: string | null; source: 'backup' | 'verify' | 'maintenance' | null; backupId: string | null; message: string } }
  server: { version: string; node: string; uptimeSeconds: number }
  hint?: string
}

export interface TableRow {
  database: DbId; name: string; area: AreaId; areaLabel: string; rows: number; rowsExact: boolean; dataBytes: number; indexBytes: number; totalBytes: number; share: number; indexCount: number
  internal: boolean; withoutRowid?: boolean; deadRows?: number; lastAnalyze?: string | null; lastVacuum?: string | null
}
const D = '/v1/instance/database'
export const dbKeys = {
  overview: ['instance-database', 'overview'] as const,
}

export const databaseApi = {
  overview: (refresh?: boolean) => api<Overview>(D, { query: { refresh: refresh ? '1' : undefined } }),
}

// ------------------------------------------------------------------------------------------------ maintenance (TES-460)

export type MaintenanceAction = 'optimize' | 'analyze' | 'quick-check' | 'integrity-check' | 'incremental-vacuum' | 'vacuum' | 'vacuum-full' | 'reindex'
export type MaintenanceTarget = 'main' | 'analytics'
export type RunStatus = 'running' | 'ok' | 'problems' | 'failed' | 'interrupted'
export interface MaintenanceProblem { code: string; status?: number; message: string; hint: string; details?: Record<string, unknown> }
export interface MaintenanceRun {
  id: string; database: MaintenanceTarget; engine: 'sqlite' | 'postgres'; action: MaintenanceAction; title: string; status: RunStatus
  startedAt: string; finishedAt: string | null; ms: number | null; estimateSeconds: number; by: { kind: string; id: string | null; label: string | null }; via: string
  bytesBefore: number | null; bytesAfter: number | null; progress?: { done: number; total: number; step: string | null } | null
  result?: { ok: boolean; summary: string; problems?: string[]; warnings?: string[]; problemsTotal?: number; warningsTotal?: number; method?: 'amcheck' | 'scan' } | null
  error?: { code: string; message: string } | null; elsewhere?: boolean
}
export interface MaintenanceActionView {
  id: MaintenanceAction; engine: 'sqlite' | 'postgres'; database: MaintenanceTarget; title: string; description: string; locks: string; duration: string; heavy: boolean; readOnly: boolean
  sql: string; warning?: string; available: boolean; unavailable: MaintenanceProblem | null; estimateSeconds: number; estimateBasis: 'last run' | 'size'
  /** Heavy SQLite actions: what waits while they run ("Saving is paused for about …"). */
  pauses: string | null
  needs: { stepUp: boolean; agents: boolean; freeBytes: number | null }; lastRun: MaintenanceLastRun | null; cli: string
}
export interface MaintenanceLastRun { id: string; status: RunStatus; startedAt: string; finishedAt: string | null; ms: number | null; summary: string }
export interface MaintenanceTargetView {
  id: MaintenanceTarget; label: string; engine: 'sqlite' | 'postgres'; exists: boolean; path: string | null; bytes: number; usedBytes: number | null; freeBytes: number | null
  autoVacuum: 'none' | 'full' | 'incremental' | null; indexBytes: number | null; largestTableBytes: number | null; tables: number | null
  postgres: { versionNum: number; schema: string; amcheck: string | null; deadRows: number; lastVacuum: string | null; lastAnalyze: string | null } | null
  disk: { path: string; freeBytes: number; totalBytes: number } | null; tempDisk: { path: string; freeBytes: number; sameDisk: boolean } | null; error?: string
  actions: MaintenanceActionView[]
}
export interface MaintenanceView { engine: 'sqlite' | 'postgres'; running: MaintenanceRun | null; targets: MaintenanceTargetView[]; recent: MaintenanceRun[]; notes: string[] }
export interface MaintenancePlan {
  dryRun: true; ok: boolean; database: MaintenanceTarget; engine: 'sqlite' | 'postgres'; estimateSeconds: number; estimateBasis: 'last run' | 'size'
  needs: { stepUp: boolean; agents: boolean; confirm: true; freeBytes: { onDisk: number; onTemp: number } | null }; problems: MaintenanceProblem[]; cli: string
}

export const maintenanceKey = ['instance-database', 'maintenance'] as const
export const maintenanceApi = {
  view: () => api<MaintenanceView>(`${D}/maintenance`),
  plan: (action: MaintenanceAction, database: MaintenanceTarget) => api<MaintenancePlan>(`${D}/maintenance`, { body: { action, database, dryRun: true } }),
  run: (action: MaintenanceAction, database: MaintenanceTarget, proof: Record<string, unknown> = {}) => api<{ run: MaintenanceRun }>(`${D}/maintenance`, { body: { action, database, confirm: true, ...proof } }),
}
/** The list; every second while an action runs (its progress), else on focus. */
export const useMaintenance = () => useQuery({ queryKey: maintenanceKey, queryFn: maintenanceApi.view, refetchInterval: (q) => (q.state.data?.running ? 1000 : false), refetchOnWindowFocus: true })

/** "about 3 s", "about 2 min". */
export function seconds(s: number): string {
  if (s < 90) return `about ${Math.max(1, Math.round(s))} s`
  if (s < 5400) return `about ${Math.round(s / 60)} min`
  return `about ${(s / 3600).toFixed(1)} h`
}

export const useDatabaseOverview = () => useQuery({ queryKey: dbKeys.overview, queryFn: () => databaseApi.overview(), staleTime: 30_000, refetchOnWindowFocus: false })

export const count = (n?: number | null) => (n == null ? '—' : n.toLocaleString('en'))
export const percent = (share: number) => (share >= 0.1 ? `${Math.round(share * 100)}%` : share >= 0.001 ? `${(share * 100).toFixed(1)}%` : share > 0 ? '<0.1%' : '0%')
export function uptime(seconds: number): string {
  const d = Math.floor(seconds / 86400), h = Math.floor((seconds % 86400) / 3600), m = Math.floor((seconds % 3600) / 60)
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`
}

