// WS-T (TES-246): translation workflow API (src/server/routes/translation.ts): jobs, review, glossary.
import { api, type ProjectApi } from './api'

export type Scope = 'missing' | 'outdated' | 'all'
export type JobStatus = 'queued' | 'running' | 'waiting' | 'review' | 'done' | 'cancelled' | 'failed'
export type ItemStatus = 'pending' | 'waiting' | 'translated' | 'accepted' | 'rejected' | 'skipped' | 'failed' | 'cancelled'
export interface Issue { code: string; message: string; segment?: string; term?: string }
export interface Provider { name: string; title: string; description: string; deferred: boolean; ready: boolean; reason?: string }
export interface TranslationSettings { defaultProvider: string; providers: Provider[]; updatedAt: string | null }
export interface Job {
  id: string; dataset: string; status: JobStatus; provider: string; sourceLocale: string; targetLocales: string[]
  selection: { type?: string; ids?: string[]; scope?: Scope }; total: number; error: string | null; createdByLabel: string; createdAt: string; updatedAt: string; finishedAt: string | null
  counts: Record<ItemStatus, number>; progress: { done: number; total: number; percent: number }
}
export interface JobItem {
  jobId: string; documentId: string; type: string; title: string; targetLocale: string; targetId: string | null; status: ItemStatus
  segments: number; characters: number; issues: Issue[]; error: string | null; updatedAt: string; hasWork?: boolean
  /** TES-936: the translation has a draft that is not published (a job's items). */
  draft?: boolean
}
export interface ReviewItem extends JobItem { job: { id: string; provider: string; sourceLocale: string; createdByLabel: string } }
export interface GlossaryEntry { id: string; sourceLocale: string; term: string; translations: Record<string, string>; doNotTranslate: boolean; caseSensitive: boolean; note: string | null; createdAt: string; updatedAt: string }
export interface Overview { settings: TranslationSettings; types: { name: string; title: string; mode: 'field' | 'document' }[]; glossary: { entries: number }; jobs: Job[]; review: number }
export interface JobPlan { dryRun: true; provider: string; sourceLocale: string; targetLocales: string[]; scope: Scope; items: number; estimate: { sampled: number; segments: number; characters: number }; skipped: { id: string; reason: string; locale?: string }[] }
export type ReviewDecision = 'accept' | 'publish' | 'reject'
export interface DecideResult { results: { jobId: string; documentId: string; locale: string; outcome: string; error?: { code: string; message: string } }[]; summary: { total: number; ok: number; failed: number } }

export const trKeys = {
  all: (pid: string) => ['translation', pid] as const,
  overview: (pid: string, ds: string) => ['translation', pid, ds, 'overview'] as const,
  jobs: (pid: string, ds: string) => ['translation', pid, ds, 'jobs'] as const,
  job: (pid: string, ds: string, id: string) => ['translation', pid, ds, 'job', id] as const,
  review: (pid: string, ds: string) => ['translation', pid, ds, 'review'] as const,
  glossary: (pid: string) => ['translation', pid, 'glossary'] as const,
}

export function translationApi(papi: ProjectApi, ds: string) {
  const base = `${papi.inst}/translation`
  const q = { dataset: ds }
  return {
    overview: () => api<Overview>(base, { query: q }),
    settings: () => api<TranslationSettings>(`${base}/settings`),
    saveSettings: (body: { defaultProvider: string | null }) => api<TranslationSettings>(`${base}/settings`, { method: 'PATCH', body }),
    jobs: () => api<{ jobs: Job[] }>(`${base}/jobs`, { query: q }).then((r) => r.jobs),
    job: (id: string) => api<Job & { items: JobItem[] }>(`${base}/jobs/${encodeURIComponent(id)}`, { query: q }),
    plan: (body: Record<string, unknown>) => api<JobPlan>(`${base}/jobs`, { body: { ...body, dataset: ds, dryRun: true } }),
    start: (body: Record<string, unknown>) => api<Job>(`${base}/jobs`, { body: { ...body, dataset: ds } }),
    cancel: (id: string) => api<Job>(`${base}/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST', query: q }),
    resume: (id: string) => api<Job>(`${base}/jobs/${encodeURIComponent(id)}/resume`, { method: 'POST', query: q }),
    review: () => api<{ items: ReviewItem[] }>(`${base}/review`, { query: q }).then((r) => r.items),
    decide: (decision: ReviewDecision, items: { jobId: string; documentId?: string; locale?: string }[], opts: { dryRun?: boolean } = {}) => api<DecideResult>(`${base}/review`, { body: { decision, items, dataset: ds, ...(opts.dryRun ? { dryRun: true } : {}) } }),
    glossary: () => api<{ entries: GlossaryEntry[] }>(`${base}/glossary`).then((r) => r.entries),
    saveTerm: (body: Partial<GlossaryEntry>, id?: string) => api<{ entry: GlossaryEntry }>(id ? `${base}/glossary/${encodeURIComponent(id)}` : `${base}/glossary`, { method: id ? 'PUT' : 'POST', body }),
    deleteTerm: (id: string) => api(`${base}/glossary/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  }
}
export type TranslationApi = ReturnType<typeof translationApi>

export const JOB_STATUS: Record<JobStatus, { label: string; tone: string }> = {
  queued: { label: 'Queued', tone: 'bg-muted-foreground' },
  running: { label: 'Running', tone: 'bg-sky-500' },
  waiting: { label: 'Waiting for agent', tone: 'bg-violet-500' },
  review: { label: 'In review', tone: 'bg-amber-500' },
  done: { label: 'Done', tone: 'bg-emerald-500' },
  cancelled: { label: 'Cancelled', tone: 'bg-muted-foreground/60' },
  failed: { label: 'Failed', tone: 'bg-red-500' },
}
export const ITEM_STATUS: Record<ItemStatus, string> = {
  pending: 'Pending', waiting: 'Waiting', translated: 'In review', accepted: 'Accepted', rejected: 'Rejected', skipped: 'Skipped', failed: 'Failed', cancelled: 'Cancelled',
}
export const SCOPE_LABEL: Record<Scope, string> = { missing: 'Missing translations only', outdated: 'Missing and outdated', all: 'Everything (translate again)' }
