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

const enc = encodeURIComponent
export function knowledgeApi(pid: string) {
  const base = `/v1/projects/${enc(pid)}/knowledge`
  return {
    get: () => api<KnowledgeView>(base),
    save: (bases: Omit<KnowledgeBase, 'entries'>[], dryRun = false) => api<KnowledgeView>(base, { method: 'PUT', body: { bases, ...(dryRun ? { dryRun: true } : {}) } }),
    outline: (id: string) => api<Outline>(`${base}/${enc(id)}/outline`),
    entry: (id: string, entry: string) => api<Entry>(`${base}/${enc(id)}/entries/${enc(entry)}`),
  }
}

export const knowledgeKeys = {
  all: (pid: string) => ['knowledge', pid] as const,
  outline: (pid: string, base: string) => ['knowledge', pid, 'outline', base] as const,
}
