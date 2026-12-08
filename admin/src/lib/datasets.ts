// Dataset detail (GET /v1/projects/:pid/datasets/:name) and dataset changes (PATCH …/datasets/:name).
import type { ProjectApi } from './api'
import type { Dataset, DatasetFreeze } from './types'
import { DATE_LOCALE } from '@/lib/time'

export interface DatasetTypeCount { type: string; title: string; inSchema: boolean; private: boolean; published: number; drafts: number; versions: number; total: number }
export interface DatasetOperation {
  id: 'setDefault' | 'visibility' | 'copy' | 'export' | 'backup' | 'promote' | 'retention' | 'delete' | 'freeze' | 'unfreeze'
  label: string; method: string; path: string; body?: Record<string, unknown>; mcp: string | null
  permission: 'content:read' | 'admin'; allowed: boolean; reason?: string; effect: string
}
export interface DatasetDetail {
  dataset: { id: string; name: string; visibility: 'public' | 'private'; createdAt: string; default: boolean; frozen: DatasetFreeze | null }
  urls: { api: string; query: string; doc: string; mutate: string; actions: string; assets: { images: string; files: string }; media: string; live: string; export: string }
  client: string
  documents: { published: number; drafts: number; versions: number; releases: number; types: DatasetTypeCount[] }
  assets: { images: { count: number; bytes: number }; files: { count: number; bytes: number }; count: number; bytes: number }
  history: { revisions: number; oldestRevision: string | null; transactions: number; retention: { enabled: boolean; days: number; keepLast: number } }
  lastWrite: { at: string; transactionId: string | null; author: { id: string; kind: 'user' | 'token' | 'system'; name: string } | null } | null
  storage: { bytes: number | null; note: string }
  requests: { range: string; from: string; to: string; excluded: string[]; requests: number; errors: number; serverErrors: number; errorRate: number | null; p95: number | null; approximate: { filter: string; reason: string }[] } | null
  access: {
    visibility: 'public' | 'private'; anonymous: string
    tokens?: { id: string; label: string; role: string | null; permissions: string[]; datasets: string[] | null; scope: 'dataset' | 'all'; agent: boolean; lastUsedAt: string | null }[]
    roles?: { id: string; name: string; permissions: string[]; datasets: string[] | null; scope: 'dataset' | 'all'; members: number }[]
    cors?: { origin: string; allowCredentials: boolean }[]
    webhooks?: { id: string; name: string; url: string; events: string[]; enabled: boolean; consecutiveFailures: number }[]
  }
  operations: DatasetOperation[]
  unavailable: { field: string; reason: string }[]
}

export const datasetKey = (pid: string, name: string) => ['dataset-detail', pid, name] as const

/** TES-536: the freeze in effect (an operation's freeze that was not renewed in time has ended). */
export const activeFreeze = (f: DatasetFreeze | null | undefined, now = Date.now()): DatasetFreeze | null =>
  !f || (f.operation && Date.parse(f.operation.expiresAt) <= now) ? null : f

/** TES-536: "by Jane (Launch)" or "while promote staging → production runs". */
export const freezeText = (f: DatasetFreeze) => f.reason === 'manual' ? `by ${f.by?.label ?? 'an admin'}${f.note ? ` (${f.note})` : ''}` : `while ${f.operation?.label ?? f.reason} runs`

export function datasetsApi(papi: ProjectApi) {
  const path = (name: string) => `/datasets/${encodeURIComponent(name)}`
  return {
    detail: (name: string) => papi.get<DatasetDetail>(path(name)),
    update: (name: string, body: { visibility?: 'public' | 'private'; default?: true; frozen?: boolean; note?: string }) =>
      papi.send<{ changed: boolean; dataset: Dataset & { default: boolean } }>(path(name), { method: 'PATCH', body }),
    backup: (name: string) => papi.send<{ snapshot: { id: string; createdAt: string } }>('/snapshots', { method: 'POST', body: { datasets: [name], label: `${name} backup` } }),
    retention: (name: string, dryRun: boolean) =>
      papi.send<{ deleted: number; datasets: { dataset: string; deleted: number }[]; cutoff: string }>('/history/prune', { method: 'POST', body: { datasets: [name], dryRun } }),
  }
}

/** "Nov 13, 2026, 10:42 AM GMT+1": absolute, with the time zone. */
// dateStyle/timeStyle cannot be combined with timeZoneName, so the fields are spelled out.
export const absoluteTime = (iso: string) => new Date(iso).toLocaleString(DATE_LOCALE, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' })
