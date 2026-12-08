// TES-247: the UI dictionary (Content → Dictionary) and TES-248: the redirect manager (Settings → Redirects).
import type { ProjectApi } from './api'

export type PluralForms = Partial<Record<'zero' | 'one' | 'two' | 'few' | 'many' | 'other', string>>
export type Message = string | PluralForms
export interface DictionaryEntry {
  key: string; description: string; messages: Record<string, Message>; updatedAt: string; updatedBy: string | null
  /** WS-I 0.15: "new" until an editor reviews an auto-registered key; "manual" | "auto" (website) | "extract" (code). */
  status?: 'new' | 'reviewed'; source?: 'manual' | 'auto' | 'extract'; createdAt?: string | null
}
export interface DictionaryIssue { key: string; lang?: string; code: 'missing_translation' | 'placeholder_mismatch' | 'unknown_locale'; message: string }
export interface DictionaryView {
  languages: { id: string; tag: string; title: string; nativeName: string; enabled: boolean }[]
  defaultLanguage: string
  entries: DictionaryEntry[]
  issues: DictionaryIssue[]
  /** WS-I 0.15: keys waiting for review. */
  counts?: { new: number }
}
export interface DictionaryWrite { dryRun: boolean; created: string[]; updated: string[]; deleted: string[]; issues: DictionaryIssue[] }

export const PLURAL_ORDER = ['zero', 'one', 'two', 'few', 'many', 'other'] as const
export const isPlural = (m: Message | undefined): m is PluralForms => !!m && typeof m === 'object'
/** `{name}` placeholders of a message. */
export function placeholders(m: Message | undefined): string[] {
  const out = new Set<string>()
  for (const s of isPlural(m) ? Object.values(m) : [m]) if (typeof s === 'string') for (const x of s.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) out.add(x[1])
  return [...out].sort()
}
/** CLDR plural categories a language uses (`sk-SK` → one, few, many, other). */
export function pluralCategories(tag: string): string[] {
  try {
    const cats = new Intl.PluralRules(tag).resolvedOptions().pluralCategories as string[]
    return PLURAL_ORDER.filter((c) => cats.includes(c))
  } catch { return ['one', 'other'] }
}
export const KEY_RE = /^[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*$/

export const dictionaryKeys = { all: (pid: string) => ['dictionary', pid] as const }
export function dictionaryApi(papi: ProjectApi) {
  return {
    list: () => papi.get<DictionaryView>('/i18n/dictionary'),
    types: () => papi.send<string>('/i18n/dictionary/types', { method: 'GET', text: true }),
    set: (entries: Record<string, { messages?: Record<string, Message | null>; description?: string; status?: 'new' | 'reviewed' } | null>, opts: { dryRun?: boolean } = {}) =>
      papi.send<DictionaryWrite>('/i18n/dictionary', { method: 'PUT', body: { entries, ...opts } }),
    remove: (key: string) => papi.send<DictionaryWrite>('/i18n/dictionary', { method: 'PUT', body: { entries: { [key]: null } } }),
  }
}

// ---------------------------------------------------------------- redirects

export type RedirectStatus = 301 | 302 | 307 | 308
export interface Redirect {
  id: string; from: string; to: string; status: RedirectStatus; match: 'exact' | 'regex'; site: string; lang: string
  enabled: boolean; auto: boolean; docId: string | null; note: string; position: number; createdAt: string; updatedAt: string
}
export interface RedirectWarning { code: string; id?: string; message: string }
export interface RedirectList {
  redirects: Redirect[]
  settings: { auto?: boolean; autoStatus?: 301 | 308 }
  loops: { ids: string[]; paths: string[] }[]
  chains: { id: string; hops: number; paths: string[] }[]
  shadowed: RedirectWarning[]
}
export interface ImportReport { created: number; updated: number; deleted: number; unchanged: number; errors: { line: number; field?: string; message: string }[]; warnings: RedirectWarning[]; dryRun: boolean }
export type RedirectInput = Partial<Pick<Redirect, 'from' | 'to' | 'status' | 'match' | 'site' | 'lang' | 'enabled' | 'note'>>

export const redirectKeys = { list: (pid: string, ds: string) => ['redirects', pid, ds] as const }
export function redirectApi(papi: ProjectApi, ds: string) {
  const base = `/redirects/${encodeURIComponent(ds)}`
  return {
    list: () => papi.get<RedirectList>(base),
    create: (r: RedirectInput, dryRun = false) => papi.send<{ redirect: Redirect; warnings: RedirectWarning[] }>(base, { body: { ...r, dryRun } }),
    update: (id: string, r: RedirectInput) => papi.send<{ redirect: Redirect; warnings: RedirectWarning[] }>(`${base}/${encodeURIComponent(id)}`, { method: 'PATCH', body: r }),
    remove: (ids: string[]) => papi.send<{ deleted: string[] }>(`${base}/delete`, { body: { ids } }),
    import: (body: { csv?: string; fromType?: string; mode?: 'merge' | 'replace'; dryRun?: boolean }) => papi.send<ImportReport>(`${base}/import`, { body }),
    exportUrl: () => `${papi.inst}${base}/export.csv`,
    settings: (s: { auto?: boolean; autoStatus?: 301 | 308 }) => papi.send<{ settings: RedirectList['settings'] }>('/redirect-settings', { method: 'PATCH', body: s }),
  }
}
