// WS-C: helpers for sites (multisite) and document-level translations in the Studio.
import { api, type ProjectApi } from './api'
import type { Locale, ProjectSettings, SchemaDef, Site, TypeDef } from './types'
import { storage } from './hooks'
import type { UrlImpact } from './routing'

export const isPerSite = (t?: Pick<TypeDef, 'singleton'> | null) => t?.singleton === 'perSite'
/** A classic singleton (one document, id = type name). */
export const isSingleton = (t?: Pick<TypeDef, 'singleton'> | null) => t?.singleton === true
export const isSiteScoped = (t?: Pick<TypeDef, 'singleton' | 'siteScoped'> | null) => !!t && (t.siteScoped === true || isPerSite(t))
export const isDocI18n = (t?: Pick<TypeDef, 'i18n'> | null) => t?.i18n === 'document'
/** The document with a website's own settings (its name, logo and SEO defaults: "Site settings" in the templates), when the schema has one. */
export const siteSettingsType = (schema: SchemaDef | undefined): TypeDef | undefined =>
  (schema?.types ?? []).find((t) => t.type === 'document' && !!t.singleton && (t.name === 'siteSettings' || !!t.fields?.some((f) => f.type === 'seoSite')))
export const perSiteId = (type: string, site: string) => `${type}--${site}`
export const siteOfId = (type: string, id: string) => (id.startsWith(`${type}--`) ? id.slice(type.length + 2) : undefined)

/** Desk link for a type: classic singletons open their document directly. */
export function typeLink(to: (...s: (string | undefined)[]) => string, t: TypeDef, site?: string | null) {
  if (isSingleton(t)) return to('content', t.name, t.name)
  if (isPerSite(t) && site) return to('content', t.name, perSiteId(t.name, site))
  return to('content', t.name)
}

/** Locales a site serves (its own list or all project locales). */
export function siteLocales(locales: Locale[], site?: Site | null): Locale[] {
  const own = site?.i18n?.languages
  return own?.length ? locales.filter((l) => own.includes(l.id)) : locales
}

/** Remembered site switcher value per project (null = all sites). */
export const siteStore = {
  get: (pid: string): string | null => storage.get<string | null>('site.' + pid, null),
  set: (pid: string, site: string | null) => storage.set('site.' + pid, site),
}

// TES-009: preview URLs are filled by the server (GET /preview/:dataset/doc/:id) and opened with a POSTed token
// (lib/presentation.ts); the secret is never appended to a URL.

/** Preview targets for a document: one per site it appears on (site previewUrl, else the project preview URL). */
export function previewTargets(settings: ProjectSettings, docSites: string[] | undefined, current?: string | null) {
  const sites = settings.sites ?? []
  const fallback = settings.preview?.url
  if (!sites.length) return fallback ? [{ label: 'Preview', url: fallback, site: undefined as string | undefined }] : []
  const on = sites.filter((s) => !docSites || docSites.includes(s.id))
  const list = on.map((s) => ({ label: s.name, url: s.previewUrl || fallback || '', site: s.id })).filter((x) => x.url)
  return list.sort((a, b) => (a.site === current ? -1 : b.site === current ? 1 : 0))
}

// ---------------------------------------------------------------- translations API (routes/i18n.ts)
export type TranslationState = 'source' | 'up-to-date' | 'outdated'
export interface TranslationCell { id: string; lang: string; state: TranslationState; status: 'draft' | 'published' | 'changed'; title: string; updatedAt: string; editedAt: string }
export interface TranslationGroup { id: string; type: string; sourceLang: string; title: string; sites?: string[]; expected: string[]; translations: Record<string, TranslationCell | null>; missing: string[]; outdated: string[] }
export interface TranslationMatrix { type: string; locales: string[]; groups: TranslationGroup[]; summary: Record<string, { source: number; upToDate: number; outdated: number; missing: number }> }
export interface LocaleCoverage {
  dataset: string
  locales: { id: string; title: string; isDefault: boolean; fallbacks: string[]; fields: { filled: number; total: number }; documents: Record<string, { available: number; expected: number }>; usage: { documents: number; values: number } }[]
  types: Record<string, Record<string, { filled: number; total: number }>>
}
export interface SitesInfo { sites: Site[]; locales: Locale[]; defaultLocale: string; fallbacks: Record<string, string[]> }
/** TES-960: the documents on no website are given to `sites`, those of some types to other ones (PUT …/sites). */
export interface SiteAssignment { sites: string[]; types?: Record<string, string[]> }
/** Documents that are on none of the websites, by type. */
export interface Unassigned { documents: number; types: { type: string; title: string; documents: number }[]; datasets: { dataset: string; documents: number }[] }
/** The answer of PUT …/sites, dry run or not. */
export interface SitesChange extends SitesInfo { urlImpact?: UrlImpact; unassigned?: Unassigned; assigned?: number; elsewhere?: number }

export const i18nApi = (papi: ProjectApi) => ({
  matrix: (ds: string, type: string) => api<{ types: TranslationMatrix[] }>(`${papi.base}/data/translations/${ds}`, { query: { type } }).then((r) => r.types[0]),
  group: (ds: string, id: string) => api<{ id: string; root: string; locales: string[]; group: TranslationGroup | null }>(`${papi.base}/data/translations/${ds}/${encodeURIComponent(id)}`),
  coverage: (ds: string) => api<LocaleCoverage>(`${papi.base}/i18n/coverage/${ds}`),
  sites: () => papi.get<SitesInfo>('/sites'),
  putSites: (sites: Site[], o: { force?: boolean; assign?: SiteAssignment; dryRun?: boolean } = {}) => papi.send<SitesChange>('/sites', { method: 'PUT', body: { sites, ...o } }),
  translate: (ds: string, id: string, lang: string, extra: { copyTranslatable?: boolean } = {}) =>
    papi.actions(ds, [{ actionType: 'separe.action.document.translate', publishedId: id, lang: lang, ...extra }], { returnDocuments: true }),
})

/** Query keys for WS-C data. */
export const i18nKeys = {
  unassigned: (pid: string) => ['sites-unassigned', pid] as const,
  matrix: (pid: string, ds: string, type: string) => ['translations', pid, ds, type] as const,
  group: (pid: string, ds: string, id: string) => ['translations', pid, ds, 'group', id] as const,
  coverage: (pid: string, ds: string) => ['coverage', pid, ds] as const,
}
