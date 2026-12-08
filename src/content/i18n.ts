// WS-C (multisite & multilanguage): project settings for sites/fallbacks, the `translate` action payload,
// translation status (matrix) and locale coverage. See internal/ARCHITECTURE.md §18.1.
import type { Doc } from '../query/index.ts'
import type { ContentStore, Dataset, Project, ProjectSettings, Site } from '../store/types.ts'
import type { ContentService, Ctx } from './service.ts'
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import { SchemaIndex, memberTypeName } from '../schema/builtins.ts'
import { SITE_ID_RE, isDocI18n, isSiteScoped, translateMode } from '../schema/i18n.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, clone, type Obj } from '../lib/json.ts'
import { syncValue } from '../i18n/sync.ts' // TES-347
import { checkI18n, checkSiteI18n } from '../i18n/settings.ts'
import { normalizeI18n, type SiteI18n } from '../i18n/permalinks.ts'
import { documentTitle } from '../schema/title.ts'
import { groupRootOf } from '../query/i18n.ts'

export const siteIds = (s: Pick<ProjectSettings, 'sites'>): string[] => (s.sites ?? []).map((x) => x.id)
/** Sites that serve a subset of the project's languages (`sites[i].i18n.languages`), by site id. */
export function siteLocales(s: Pick<ProjectSettings, 'sites'>): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const site of s.sites ?? []) if (site.i18n?.languages?.length) out[site.id] = site.i18n.languages
  return out
}
/** Locales a site serves (its own list, or every project locale). */
export function localesOfSite(s: LanguageSettings, siteId?: string): string[] {
  return getLocaleConfig(s, siteId).locales
}

type LanguageSettings = Partial<Pick<ProjectSettings, 'sites' | 'i18n'>>
interface LocaleConfig { locales: string[]; defaultLocale: string; fallbacks: Record<string, string[]>; titles: Record<string, string> }

/**
 * The one read path for a project's languages (project-wide, or narrowed to one site): every language id of
 * `settings.i18n` (disabled ones too), the default, the fallback chains and the titles. A site narrows the list and
 * the default with `sites[i].i18n`.
 */
export function getLocaleConfig(s: LanguageSettings, siteId?: string): LocaleConfig {
  const languages = s.i18n?.languages ?? []
  const all = languages.map((l) => l.id)
  const o = siteId ? s.sites?.find((x) => x.id === siteId)?.i18n : undefined
  const locales = o?.languages?.length ? o.languages.filter((l) => all.includes(l)) : all
  const wanted = [o?.defaultLanguage, s.i18n?.defaultLanguage].find((l) => l && locales.includes(l))
  return { locales, defaultLocale: wanted ?? locales[0] ?? s.i18n?.defaultLanguage ?? 'en', fallbacks: s.i18n?.fallbacks ?? {}, titles: Object.fromEntries(languages.map((l) => [l.id, l.title])) }
}

/** The project's languages as `{ id, title }` (API views: the schema, the sites list, describe_project). */
export const localeList = (s: Pick<ProjectSettings, 'i18n'>): { id: string; title: string }[] => s.i18n.languages.map((l) => ({ id: l.id, title: l.title }))

export interface SettingsIssue { path: string; message: string }

/** Validates `sites` against the project's languages. */
function checkSites(sites: unknown, languages: string[]): SettingsIssue[] {
  const issues: SettingsIssue[] = []
  if (sites === undefined || sites === null) return issues
  if (!Array.isArray(sites)) return [{ path: 'sites', message: 'sites must be an array of { id, name, url }' }]
  if (sites.length > 50) issues.push({ path: 'sites', message: 'At most 50 sites per project' })
  const seen = new Set<string>()
  sites.forEach((site: Site, i: number) => {
    const p = `sites[${i}]`
    if (!isObj(site)) return issues.push({ path: p, message: 'A site is { id, name, url, previewUrl?, i18n?: { languages?, defaultLanguage? } }' })
    if (typeof site.id !== 'string' || !SITE_ID_RE.test(site.id)) issues.push({ path: `${p}.id`, message: 'Site ids: lowercase letters, digits and single dashes, max 32 characters (e.g. "main", "blog")' })
    else if (seen.has(site.id)) issues.push({ path: `${p}.id`, message: `Duplicate site id "${site.id}"` })
    seen.add(site.id)
    if (typeof site.name !== 'string' || !site.name.trim()) issues.push({ path: `${p}.name`, message: 'Site name is required' })
    if (typeof site.url !== 'string' || !/^https?:\/\/[^\s/]+/.test(site.url)) issues.push({ path: `${p}.url`, message: 'Site url must be an absolute http(s) URL, e.g. https://example.com' })
    if (site.previewUrl !== undefined && site.previewUrl !== null && (typeof site.previewUrl !== 'string' || !/^https?:\/\//.test(site.previewUrl))) {
      issues.push({ path: `${p}.previewUrl`, message: 'previewUrl must be an absolute http(s) URL template ({path}, {id}, {type})' })
    }
    for (const [old, now] of [['locales', 'i18n.languages'], ['defaultLocale', 'i18n.defaultLanguage']]) {
      if (old in site) issues.push({ path: `${p}.${old}`, message: `The languages of a site are set in ${p}.${now}` })
    }
  })
  issues.push(...checkSiteI18n(sites as { i18n?: unknown }[], languages))
  return issues
}

/** `sites` without the removed languages in their overrides (so removing a language never leaves dangling references). */
export function sitesWithoutLanguages(sites: Site[] | undefined, removed: string[]): Site[] | undefined {
  if (!removed.length || !Array.isArray(sites)) return sites
  return sites.map((site) => {
    if (!isObj(site) || !isObj(site.i18n)) return site
    const o: SiteI18n = { ...site.i18n }
    if (Array.isArray(o.languages)) { o.languages = o.languages.filter((l) => !removed.includes(l)); if (!o.languages.length) delete o.languages }
    if (o.defaultLanguage && removed.includes(o.defaultLanguage)) delete o.defaultLanguage
    if (isObj(o.routing?.domains)) o.routing = { ...o.routing, domains: Object.fromEntries(Object.entries(o.routing.domains).filter(([k]) => !removed.includes(k))) }
    const { i18n: _old, ...rest } = site
    return Object.keys(o).length ? { ...rest, i18n: o } : rest
  })
}

/** Validates the sites of `next` against its languages. Throws 422 invalid_settings. */
export function prepareSites(next: ProjectSettings): ProjectSettings {
  const out: ProjectSettings = { ...next }
  if (out.sites === null) delete out.sites
  const issues = checkSites(out.sites, normalizeI18n(out).languages.map((l) => l.id))
  if (issues.length) {
    throw new SepareError(422, 'invalid_settings', `Settings have ${issues.length} problem(s): ${issues[0].path}: ${issues[0].message}`, {
      details: issues, hint: 'sites: [{ "id": "main", "name": "Main site", "url": "https://example.com", "i18n"?: { "languages": ["en"], "defaultLanguage": "en" } }]',
    })
  }
  return out
}

/**
 * When a settings patch touches sites or languages (PATCH /v1/projects/:pid changes sites; an import or a restore
 * may carry `i18n` too), validate them and return the patch with the cleaned sites (`null` clears them). Permalinks
 * are checked where the schema is known (PATCH …/i18n). Returns `changed` so callers can re-validate documents.
 */
export function applyLanguagePatch(prev: ProjectSettings, patch: Partial<ProjectSettings> | undefined): { patch: Partial<ProjectSettings> | undefined; changed: boolean } {
  if (!isObj(patch) || !LANGUAGE_KEYS.some((k) => k in patch)) return { patch, changed: false }
  if ('i18n' in patch) {
    const issues = checkI18n({ ...(isObj(patch.i18n) ? patch.i18n : {}), permalinks: {} }, { types: [] })
    if (issues.length) throw new SepareError(422, 'invalid_settings', `Settings have ${issues.length} problem(s): ${issues[0].path}: ${issues[0].message}`, { details: issues, hint: 'i18n: { "languages": [{ "id": "en", "title": "English" }], "defaultLanguage": "en", "fallbacks"?: { "sk": ["cs", "en"] } }' })
  }
  const next = prepareSites({ ...prev, ...patch } as ProjectSettings)
  return { patch: { ...patch, ...('sites' in patch ? { sites: next.sites } : {}) }, changed: LANGUAGE_KEYS.some((k) => JSON.stringify(prev[k] ?? null) !== JSON.stringify(next[k] ?? null)) }
}
const LANGUAGE_KEYS = ['sites', 'i18n'] as const

// ---------------------------------------------------------------- translate action

/** Attributes of a new translation: non-translatable top-level fields are copied, translatable ones are left empty. */
export function translationAttributes(source: Obj, type: TypeDef, schema: SchemaIndex, opts: { copyTranslatable?: boolean; attributes?: Obj }): Obj {
  const out: Obj = {}
  const defs = new Map(type.fields.map((f) => [f.name, f]))
  for (const [k, v] of Object.entries(source)) {
    if (k.startsWith('_')) continue
    const f = defs.get(k)
    if (!f) continue // unknown fields are not carried into new documents
    const mode = translateMode(f, schema) // TES-247: copy | translate | ignore
    if (mode === 'ignore') continue
    if (mode === 'copy') out[k] = syncValue(v) // TES-347: images without the source's own alt (it inherits the asset's)
    else if (opts.copyTranslatable) out[k] = clone(v)
  }
  if (isSiteScoped(type) && Array.isArray(source._sites)) out._sites = [...(source._sites as string[])]
  for (const [k, v] of Object.entries(opts.attributes ?? {})) {
    if (['_id', '_type', '_rev', '_createdAt', '_updatedAt', '_lang', '_translationOf'].includes(k)) continue
    out[k] = clone(v)
  }
  return out
}

export function assertTranslatable(type: TypeDef | undefined, typeName: string) {
  if (!isDocI18n(type)) {
    throw new SepareError(422, 'not_translatable', `"${typeName}" does not use document-level i18n`, {
      hint: 'Set "i18n": "document" on the type to keep one document per language, or use localized fields (value per locale) instead',
    })
  }
}

// ---------------------------------------------------------------- translation status

export type TranslationState = 'source' | 'up-to-date' | 'outdated'
export interface TranslationCell {
  id: string
  lang: string
  state: TranslationState
  status: 'draft' | 'published' | 'changed'
  title: string
  updatedAt: string
  /** When the content was last edited (revision history), used for "outdated". */
  editedAt: string
}
export interface TranslationGroup {
  id: string
  type: string
  sourceLang: string
  title: string
  sites?: string[]
  /** Locales this group is expected in (its sites' locales, or all project locales). */
  expected: string[]
  translations: Record<string, TranslationCell | null>
  missing: string[]
  outdated: string[]
}

const CONTENT_KINDS = new Set(['edit', 'restore', 'translate'])

/**
 * Translation groups of one document type, computed over the draft-overlay view (current content).
 * `raw` provides draft/published status; `editedAt` uses revision history, else `_updatedAt`.
 */
export function translationStatus(opts: {
  store: ContentStore; ds: Dataset; type: TypeDef; settings: ProjectSettings
  overlay: Doc[]; raw: Map<string, Doc>; onlyGroup?: string
}): { type: string; locales: string[]; groups: TranslationGroup[]; summary: Record<string, { source: number; upToDate: number; outdated: number; missing: number }> } {
  const { store, ds, type, settings, overlay, raw } = opts
  const locales = settings.i18n.languages.map((l) => l.id)
  const editedCache = new Map<string, string>()
  const editedAt = (d: Doc): string => {
    const base = String(d._id)
    const hit = editedCache.get(base)
    if (hit) return hit
    let at = String(d._updatedAt ?? '')
    const rev = store.history(ds, base, 50).find((r) => CONTENT_KINDS.has(r.kind) && !r.deleted)
    if (rev) at = rev.createdAt
    editedCache.set(base, at)
    return at
  }
  const status = (base: string) => (raw.has(base) && raw.has(`drafts.${base}`) ? 'changed' : raw.has(base) ? 'published' : 'draft') as TranslationCell['status']
  const docs = overlay.filter((d) => d._type === type.name)
  const byId = new Map(docs.map((d) => [String(d._id), d]))
  const members = new Map<string, Doc[]>()
  const roots: Doc[] = []
  for (const d of docs) {
    const src = typeof d._translationOf === 'string' ? d._translationOf : undefined
    if (src && byId.has(src)) { let l = members.get(src); if (!l) members.set(src, (l = [])); l.push(d) }
    else roots.push(d) // sources, plus orphaned translations (shown as their own group)
  }
  const cell = (d: Doc, state: TranslationState): TranslationCell => ({
    id: String(d._id), lang: String(d._lang ?? settings.i18n.defaultLanguage), state, status: status(String(d._id)), title: documentTitle(type, d, d._lang as string | undefined),
    updatedAt: String(d._updatedAt ?? ''), editedAt: editedAt(d),
  })
  const summary: Record<string, { source: number; upToDate: number; outdated: number; missing: number }> = Object.fromEntries(locales.map((l) => [l, { source: 0, upToDate: 0, outdated: 0, missing: 0 }]))
  const groups: TranslationGroup[] = []
  for (const root of roots) {
    const rid = String(root._id)
    if (opts.onlyGroup && rid !== opts.onlyGroup) continue
    const sourceLang = String(root._lang ?? settings.i18n.defaultLanguage)
    const sites = isSiteScoped(type) && Array.isArray(root._sites) ? (root._sites as string[]) : undefined
    const expected = sites?.length && sites.every((s) => settings.sites?.find((x) => x.id === s)?.i18n?.languages?.length)
      ? locales.filter((l) => sites.some((s) => localesOfSite(settings, s).includes(l))) : locales
    const src = cell(root, 'source')
    const translations: Record<string, TranslationCell | null> = Object.fromEntries(locales.map((l) => [l, null]))
    translations[sourceLang] = src
    for (const t of members.get(rid) ?? []) {
      const lang = String(t._lang ?? settings.i18n.defaultLanguage)
      if (translations[lang]) continue // duplicate language: validation reports translation_exists
      const c = cell(t, 'up-to-date')
      if (src.editedAt > c.editedAt) c.state = 'outdated'
      translations[lang] = c
    }
    const missing = expected.filter((l) => !translations[l])
    const outdated = Object.values(translations).filter((c): c is TranslationCell => c?.state === 'outdated').map((c) => c.lang)
    for (const l of locales) {
      const c = translations[l]
      const sm = summary[l]
      if (!sm) continue
      if (!c) { if (expected.includes(l)) sm.missing++ }
      else if (c.state === 'source') sm.source++
      else if (c.state === 'outdated') sm.outdated++
      else sm.upToDate++
    }
    groups.push({ id: rid, type: type.name, sourceLang, title: src.title, ...(sites ? { sites } : {}), expected, translations, missing, outdated })
  }
  groups.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
  return { type: type.name, locales, groups, summary }
}

/**
 * Deleting a source document entirely would orphan its translations: returns blocking translation ids
 * per deleted base id (published or draft translations that survive the transaction).
 */
export function translationBlockers(deletes: string[], exists: (id: string) => boolean, all: Iterable<Doc>): { id: string; translations: string[] }[] {
  const gone = new Set<string>()
  for (const id of deletes) {
    const base = id.replace(/^drafts\./, '')
    if (!exists(base) && !exists(`drafts.${base}`)) gone.add(base)
  }
  if (!gone.size) return []
  const out = new Map<string, Set<string>>()
  for (const d of all) {
    const src = d._translationOf
    if (typeof src !== 'string' || !gone.has(src)) continue
    const base = String(d._id).replace(/^drafts\./, '')
    if (gone.has(base)) continue
    let s = out.get(src)
    if (!s) out.set(src, (s = new Set()))
    s.add(base)
  }
  return [...out].map(([id, s]) => ({ id, translations: [...s] }))
}

// ---------------------------------------------------------------- locale coverage

export interface LocaleCoverage {
  locales: { id: string; title: string; isDefault: boolean; fallbacks: string[]
    /** Field-level: localized values that have content in this locale / localized values with content in any locale. */
    fields: { filled: number; total: number }
    /** Document-level: translation groups available in this locale / groups expecting it, per i18n type. */
    documents: Record<string, { available: number; expected: number }>
    /** Documents that hold content in this locale (field values or `_lang`): what removing the locale affects. */
    usage: { documents: number; values: number }
  }[]
  /** Per document type: field-level coverage per locale. */
  types: Record<string, Record<string, { filled: number; total: number }>>
}

function localeCoverage(schema: SchemaIndex, settings: ProjectSettings, overlay: Doc[]): LocaleCoverage {
  const locales = settings.i18n.languages.map((l) => l.id)
  const empty = () => Object.fromEntries(locales.map((l) => [l, { filled: 0, total: 0 }])) as Record<string, { filled: number; total: number }>
  const fieldTotals = empty()
  const types: LocaleCoverage['types'] = {}
  const usageDocs: Record<string, Set<string>> = Object.fromEntries(locales.map((l) => [l, new Set<string>()]))
  const usageValues: Record<string, number> = Object.fromEntries(locales.map((l) => [l, 0]))
  const nonEmpty = (v: unknown) => !(v == null || v === '' || (Array.isArray(v) && v.length === 0) || (isObj(v) && Object.keys(v).length === 0))

  const walk = (fields: FieldDef[], value: Obj, docId: string, per: Record<string, { filled: number; total: number }>, depth: number) => {
    if (depth > 12) return
    for (const f of fields) {
      const v = value[f.name]
      if (v === undefined) continue
      if (f.localized && isObj(v)) {
        const present = locales.filter((l) => nonEmpty(v[l]))
        if (present.length) for (const l of locales) {
          per[l].total++; fieldTotals[l].total++
          if (present.includes(l)) { per[l].filled++; fieldTotals[l].filled++ }
        }
        for (const l of Object.keys(v)) if (usageValues[l] !== undefined && nonEmpty(v[l])) { usageValues[l]++; usageDocs[l].add(docId) }
        continue
      }
      walkValue(f, v, docId, per, depth + 1)
    }
  }
  const walkValue = (f: FieldDef | MemberDef, v: unknown, docId: string, per: Record<string, { filled: number; total: number }>, depth: number) => {
    if (f.type === 'array' && Array.isArray(v)) {
      for (const item of v) {
        if (!isObj(item)) continue
        const m = (f.of ?? []).find((x) => memberTypeName(x) === item._type)
        if (m) walkValue(m, item, docId, per, depth)
      }
      return
    }
    if (!isObj(v)) return
    if (f.fields?.length) return walk(f.fields, v, docId, per, depth)
    const named = schema.get(f.type)
    if (named?.type === 'object') walk(named.fields, v, docId, per, depth)
  }

  const docLevel: Record<string, Record<string, { available: number; expected: number }>> = Object.fromEntries(locales.map((l) => [l, {}]))
  for (const t of schema.documentTypes()) {
    const docs = overlay.filter((d) => d._type === t.name)
    if (!docs.length) continue
    const per = empty()
    for (const d of docs) {
      walk(t.fields, d, String(d._id), per, 0)
      if (isDocI18n(t) && typeof d._lang === 'string' && usageDocs[d._lang]) usageDocs[d._lang].add(String(d._id))
    }
    if (locales.some((l) => per[l].total)) types[t.name] = per
    if (isDocI18n(t)) {
      const ids = new Set(docs.map((d) => String(d._id)))
      const groups = new Map<string, Set<string>>()
      const rootSites = new Map<string, string[] | undefined>()
      for (const d of docs) {
        const src = typeof d._translationOf === 'string' && ids.has(d._translationOf) ? d._translationOf : String(d._id)
        let g = groups.get(src)
        if (!g) groups.set(src, (g = new Set()))
        g.add(String(d._lang ?? settings.i18n.defaultLanguage))
        if (src === d._id) rootSites.set(src, Array.isArray(d._sites) ? (d._sites as string[]) : undefined)
      }
      for (const l of locales) {
        const r = (docLevel[l][t.name] = { available: 0, expected: 0 })
        for (const [root, langs] of groups) {
          const sites = rootSites.get(root)
          const expected = !sites?.length || !isSiteScoped(t) || sites.some((s) => localesOfSite(settings, s).includes(l))
          if (expected) r.expected++
          if (langs.has(l)) r.available++
        }
      }
    }
  }
  return {
    locales: settings.i18n.languages.map((l) => ({
      id: l.id, title: l.title, isDefault: l.id === settings.i18n.defaultLanguage, fallbacks: settings.i18n.fallbacks?.[l.id] ?? [],
      fields: fieldTotals[l.id], documents: docLevel[l.id], usage: { documents: usageDocs[l.id].size, values: usageValues[l.id] },
    })),
    types,
  }
}

// ---------------------------------------------------------------- service-level reports (REST + MCP)

type Svc = Pick<ContentService, 'store' | 'admin' | 'schemas' | 'view' | 'viewFor' | 'canRead' | 'canReadType'>

/** Translation matrix for one i18n type (or all of them) in a dataset. */
export function translationsReport(svc: Svc, ctx: Ctx, typeName?: string) {
  const schema = svc.schemas.get(ctx.project.id)
  const types = typeName ? [schema.get(typeName)] : schema.documentTypes().filter((t) => isDocI18n(t))
  if (typeName) assertTranslatable(types[0], typeName)
  // WS-B: never report on types outside the principal's read scope
  if (typeName && !svc.canReadType(ctx, typeName)) throw new SepareError(404, 'not_found', `Type ${typeName} not found`)
  const visibleTypes = types.filter((t) => svc.canReadType(ctx, t!.name))
  // TES-450: the caller's own view. The type filter alone listed private documents of types with per-document
  // visibility (id, title, language) to tokens without the private grant.
  const overlay = svc.viewFor(ctx, 'drafts').all()
  const raw = svc.store.load(ctx.ds)
  return {
    dataset: ctx.ds.name, defaultLocale: ctx.project.settings.i18n.defaultLanguage,
    types: visibleTypes.map((t) => translationStatus({ store: svc.store, ds: ctx.ds, type: t!, settings: ctx.project.settings, overlay, raw })),
  }
}

/** The translation group of one document (any member id). */
export function translationGroupReport(svc: Svc, ctx: Ctx, id: string) {
  const base = id.replace(/^drafts\./, '')
  const overlay = svc.viewFor(ctx, 'drafts') // TES-450: a private translation in the group is not named either
  const doc = overlay.byId(base)
  if (!doc || !svc.canRead(ctx, doc)) throw new SepareError(404, 'not_found', `Document ${base} not found`) // WS-B: read scope
  const type = svc.schemas.get(ctx.project.id).get(doc._type)
  assertTranslatable(type, doc._type)
  const root = groupRootOf(doc)
  const r = translationStatus({ store: svc.store, ds: ctx.ds, type: type!, settings: ctx.project.settings, overlay: overlay.all(), raw: svc.store.load(ctx.ds), onlyGroup: overlay.byId(root) ? root : base })
  return { id: base, root, locales: r.locales, group: r.groups[0] ?? null }
}

export function coverageReport(svc: Svc, ctx: Ctx) {
  // TES-450: counted over what the caller may read (it named types outside a role's read scope, with their counts).
  return { dataset: ctx.ds.name, ...localeCoverage(svc.schemas.get(ctx.project.id), ctx.project.settings, svc.viewFor(ctx, 'drafts').all()) }
}

/** Documents (any dataset, draft overlay) that list each site in `_sites`. */
export function siteUsage(svc: Svc, projectId: string, sites: string[]): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(sites.map((s) => [s, 0]))
  for (const ds of svc.admin.datasets(projectId)) {
    for (const d of svc.view(ds, 'drafts').all()) {
      if (!Array.isArray(d._sites)) continue
      for (const s of d._sites as string[]) if (s in out) out[s]++
    }
  }
  return out
}

/** Documents (any dataset, draft overlay) holding content in each locale (localized values or `_lang`). */
export function localeUsage(svc: Svc, project: Project, locales: string[]): Record<string, number> {
  const out: Record<string, number> = Object.fromEntries(locales.map((l) => [l, 0]))
  const schema = svc.schemas.get(project.id)
  for (const ds of svc.admin.datasets(project.id)) {
    const cov = localeCoverage(schema, project.settings, svc.view(ds, 'drafts').all())
    for (const l of cov.locales) if (l.id in out) out[l.id] += l.usage.documents
  }
  return out
}
