// TES-763: knowledge bases in the Studio (the knowledge module; server: src/knowledge/, src/server/routes/knowledge.ts).
// A base is a record of the project settings; its entries are documents of the built-in type knowledgeEntry, edited in
// the normal editor (Content). This file holds the types, the API client and the query keys.
import { api } from './api'

export const ENTRY_TYPE = 'knowledgeEntry'

export interface KnowledgeSource { dataset: string; filter?: string }
export interface KnowledgeBase { id: string; name: string; purpose: string; dataset: string; sources: KnowledgeSource[]; /** entries the caller may read (null: it may not read the dataset) */ entries?: number | null }
export interface KnowledgeView { bases: KnowledgeBase[]; entryType: string; datasets: string[]; limits: Record<string, number>; dryRun?: true }
export interface OutlineItem { id: string; path: string; depth: number; title: string; tag: 'core' | 'peripheral' | null; summary: string; stale: boolean; children: number }
export interface Outline { base: { id: string; name: string; purpose: string; dataset: string }; entries: OutlineItem[]; total: number; truncated: boolean; stale: number }
export interface SourceState { dataset: string; document: string; revision?: string; title: string | null; updatedAt: string | null; state: 'fresh' | 'changed' | 'missing' }
export interface Entry extends OutlineItem {
  dataset: string; status: 'draft' | 'published' | 'changed'; updatedAt: string | null; body: string; critical: string[]; builtAt: string | null
  citations: { dataset: string; document: string; revision?: string; passage?: string; title: string | null }[]
  freshness: { state: 'fresh' | 'stale' | 'unknown'; changed: SourceState[]; missing: SourceState[]; checked: number }
}

/** TES-763 (M3): a build (src/knowledge/build.ts): an AI run that writes entries into a release for review. */
export type BuildReason = 'new' | 'changed' | 'sources_added' | 'sources_gone' | 'resolution' | 'full' | 'group'
export interface BuildTopic { path: string; title: string; entryId: string; action: 'create' | 'update'; reason: BuildReason; sources: number; written?: boolean }
export interface BuildReport {
  base: { id: string; name: string; dataset: string }; dryRun: boolean; full: boolean
  sources: { read: number; new: number; truncated: boolean }
  topics: BuildTopic[]; unchanged: number
  left: { dataset: string; document: string; title: string; reason: string }[]
  issues: { id: string; kind: 'conflict' | 'gap'; topic: string; title: string }[]
  outdated: { id: string; topic: string; title: string }[]
  release: { id: string; title: string; reused: boolean } | null
  estimate: { calls: number; inputTokens: number; outputTokens: number; usd: number | null; maxUsd: number | null; priced: boolean; model: string | null }
  ai?: { canUse: boolean; reason: string | null; message: string | null }
  model: string | null; calls: number; costUsd: number
  stopped?: { code: string; message: string }
}
export interface Build {
  id: string; base: string; dataset: string; runId: string | null; releaseId: string | null; status: 'running' | 'succeeded' | 'failed' | 'cancelled'; full: boolean
  startedBy: string | null; report: BuildReport | null; error: { code: string; message: string; hint?: string } | null; costUsd: number; createdAt: string; finishedAt: string | null
}

const enc = encodeURIComponent
export function knowledgeApi(pid: string) {
  const base = `/v1/projects/${enc(pid)}/knowledge`
  return {
    get: () => api<KnowledgeView>(base),
    save: (bases: Omit<KnowledgeBase, 'entries'>[], dryRun = false) => api<KnowledgeView>(base, { method: 'PUT', body: { bases, ...(dryRun ? { dryRun: true } : {}) } }),
    outline: (id: string) => api<Outline>(`${base}/${enc(id)}/outline`),
    entry: (id: string, entry: string) => api<Entry>(`${base}/${enc(id)}/entries/${enc(entry)}`),
    builds: (id: string) => api<{ builds: Build[] }>(`${base}/${enc(id)}/builds?limit=10`).then((r) => r.builds),
    preview: (id: string, o: { full?: boolean } = {}) => api<{ dryRun: true; report: BuildReport }>(`${base}/${enc(id)}/builds`, { method: 'POST', body: { dryRun: true, ...(o.full ? { full: true } : {}) } }).then((r) => r.report),
    startBuild: (id: string, o: { full?: boolean; budgetUsd?: number } = {}) => api<Build>(`${base}/${enc(id)}/builds`, { method: 'POST', body: o }),
    cancelBuild: (id: string, build: string) => api<Build>(`${base}/${enc(id)}/builds/${enc(build)}/cancel`, { method: 'POST', body: {} }),
  }
}

export const knowledgeKeys = {
  all: (pid: string) => ['knowledge', pid] as const,
  outline: (pid: string, base: string) => ['knowledge', pid, 'outline', base] as const,
  builds: (pid: string, base: string) => ['knowledge', pid, 'builds', base] as const,
}
