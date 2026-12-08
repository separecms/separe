// WS-K: languages & URLs in the Studio. The URL math is the server's own pure module (src/i18n/permalinks.ts,
// aliased as @separecms/permalinks), so the live preview and the editor's per-language URLs match the resolver exactly.
import { useQuery } from '@tanstack/react-query'
import { api, type ProjectApi } from './api'
import type { I18nSettings, PublicRoutingConfig, RouteConflict, TypeLike } from '@separecms/permalinks'
import { languageNames, defaultTag, prefixOf } from '@separecms/permalinks'

export * from '@separecms/permalinks'

export interface RoutableType {
  name: string; title: string; i18n: 'field' | 'document'; singleton: boolean; siteScoped: boolean; private: boolean; taxonomy: boolean
  slugFields: { name: string; localized: boolean }[]; parentFields: string[]
  /** TES-248: date and datetime fields, for {yyyy} {mm} {dd}. */
  dateFields?: string[]
  /** 0.44 (TES-424): arrays with a primary item, for {category}. */
  categoryFields?: string[]
}
export interface I18nView {
  i18n: I18nSettings
  /** The routing in effect per site (the sites themselves are the project's settings.sites, written with PUT …/sites). */
  configs: PublicRoutingConfig[]
  types: RoutableType[]
}
export interface UrlImpact {
  changed: number; removed: number; added: number; conflicts: RouteConflict[]
  samples: { id: string; lang: string; site: string; from: string | null; to: string | null }[]
}
export interface SaveResult { dryRun: boolean; i18n: I18nSettings; changes: string[]; urlImpact: UrlImpact; sync?: Record<string, { added: number; removed: number; previous: number }> }

export const routingKeys = { view: (pid: string) => ['i18n', pid] as const, samples: (pid: string, ds: string) => ['i18n-samples', pid, ds] as const, docs: (pid: string, ds: string, type: string) => ['i18n-docs', pid, ds, type] as const }

export const routingApi = (papi: ProjectApi) => ({
  view: () => papi.get<I18nView>('/i18n'),
  save: (body: { i18n: I18nSettings; dryRun?: boolean; force?: boolean }) => papi.send<SaveResult>('/i18n', { method: 'PATCH', body }),
  rebuild: () => papi.send<{ datasets: Record<string, { added: number; removed: number; previous: number }> }>('/routes/rebuild', { method: 'POST' }),
  docUrls: (ds: string, id: string) => api<{ urls: Record<string, { url: string; path: string; fallback?: boolean }> }>(`${papi.base}/routes/${ds}/doc/${encodeURIComponent(id)}`),
})

export const useI18nView = (papi: ProjectApi, pid: string) => useQuery({ queryKey: routingKeys.view(pid), queryFn: () => routingApi(papi).view(), staleTime: 30_000 })

/**
 * Documents of one routed type with only what URLs need (slug, title, parent, language, group, sites), in the
 * drafts perspective so previews see unpublished parents too. Small sites: one query per type, capped.
 */
export function routeDocsQuery(type: { name: string; slugField: string; titleField?: string; parentField?: string; dateField?: string; categoryArray?: string; categoryField?: string }) {
  const keys = ['_id', '_type', '_lang', '_translationOf', '_sites', '_createdAt', '_updatedAt', 'mergedInto', type.slugField, type.titleField, type.parentField, type.dateField, type.categoryArray, type.categoryField].filter((k): k is string => !!k)
  return `*[_type == "${type.name}"] | order(_updatedAt desc)[0...500]{ ${[...new Set(keys)].join(', ')} }`
}

/** 0.44 (TES-424): the documents `{category}` can name (slug and parent), from the targets of the primary field; null without one. */
export function categoryDocsQuery(t: TypeLike, info: { categoryField?: string }): string | null {
  const f = info.categoryField ? t.fields?.find((x) => x.name === info.categoryField) : undefined
  const to = (f?.to ?? []).map((x) => x.type)
  return to.length ? `*[_type in ${JSON.stringify(to)}] | order(_updatedAt desc)[0...500]{ _id, _type, slug, parent }` : null
}

// ---------------------------------------------------------------- language catalog (no data file: names via Intl)

/** Language ids offered by "Add language"; names are computed with Intl.DisplayNames. */
const CATALOG = ['af', 'am', 'ar', 'az', 'be', 'bg', 'bn', 'bs', 'ca', 'cs', 'cy', 'da', 'de', 'de_AT', 'de_CH', 'el', 'en', 'en_GB', 'en_US', 'es', 'es_MX', 'et', 'eu', 'fa', 'fi', 'fil',
  'fr', 'fr_CA', 'ga', 'gl', 'gu', 'he', 'hi', 'hr', 'hu', 'hy', 'id', 'is', 'it', 'ja', 'ka', 'kk', 'km', 'kn', 'ko', 'lb', 'lo', 'lt', 'lv', 'mk', 'ml', 'mn', 'mr', 'ms', 'mt', 'my',
  'nb', 'ne', 'nl', 'nl_BE', 'nn', 'pa', 'pl', 'ps', 'pt', 'pt_BR', 'pt_PT', 'ro', 'ru', 'si', 'sk', 'sl', 'sq', 'sr', 'sr_Latn', 'sv', 'sw', 'ta', 'te', 'th', 'tr', 'uk', 'ur', 'uz', 'vi',
  'zh_Hans', 'zh_Hant', 'zu']

export interface CatalogEntry { id: string; tag: string; title: string; nativeName: string; prefix: string }
let catalog: CatalogEntry[] | undefined
export function languageCatalog(): CatalogEntry[] {
  catalog ??= CATALOG.map((id) => {
    const tag = defaultTag(id)
    const names = languageNames(tag)
    return { id, tag, ...names, prefix: prefixOf({ id }) }
  }).sort((a, b) => a.title.localeCompare(b.title))
  return catalog
}

/** A best-guess flag (ISO 3166-1) for a tag: its region, else a common default. */
export function flagOf(tag: string): string | undefined {
  try {
    const loc = new Intl.Locale(tag).maximize()
    return loc.region?.toLowerCase()
  } catch { return undefined }
}

/** Regional-indicator emoji for an ISO 3166-1 alpha-2 code. */
export const flagEmoji = (cc?: string) => (cc && /^[a-z]{2}$/i.test(cc) ? String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '')
