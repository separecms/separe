// `settings.i18n`: the one place a project's languages, fallback chains, URL structure and permalinks are stored.
//  - withI18n():        read normalization (AdminStore.toProject): `i18n` is always present and complete.
//  - mergeSettings():   write path (AdminStore.updateProject/createProject).
//  - checkI18n():       meta-validation with exact paths, like the schema validator.
import type { ProjectSettings } from '../store/types.ts'
import { isObj, type Obj } from '../lib/json.ts'
import {
  type I18nSettings, type Language, type Permalink, type Routing, type SettingsLike, type SiteI18n, type TypeLike,
  LANGUAGE_ID_RE, PREFIX_RE, QUERY_PARAM_RE, isValidTag, normalizeI18n, originOf, pathnameParams, prefixOf,
} from './permalinks.ts'

export type { I18nSettings, Language, Permalink, Routing, SiteI18n }

/** Read normalization: `i18n` always present, with its defaults filled in. */
export function withI18n<T extends Partial<ProjectSettings>>(s: T): T & { i18n: I18nSettings } {
  return { ...s, i18n: normalizeI18n(s as SettingsLike) }
}

/** Keys project settings had before 0.69; `settings.i18n` replaced them, so a write drops them. */
export const REMOVED_LANGUAGE_KEYS = ['locales', 'defaultLocale', 'fallbacks']

/**
 * Settings write merge. A whole `i18n` (with `languages`) replaces the stored one, so a key it leaves out (fallbacks,
 * frontPage, pathnames) is removed; a partial one merges into it. A top-level `null` clears a key.
 */
export function mergeSettings(prev: Partial<ProjectSettings>, patch: Partial<ProjectSettings> | undefined): Partial<ProjectSettings> {
  const next: Partial<ProjectSettings> = { ...prev, ...(patch ?? {}) }
  // TES-016: a top-level null clears the key (PATCH /v1/projects/:pid sends null for keys it removed).
  for (const k of Object.keys(next) as (keyof ProjectSettings)[]) if (next[k] === null) delete next[k]
  for (const k of REMOVED_LANGUAGE_KEYS) delete (next as Obj)[k]
  if (isObj(patch?.i18n) && !Array.isArray(patch.i18n.languages)) next.i18n = { ...(isObj(prev.i18n) ? prev.i18n : normalizeI18n(prev as SettingsLike)), ...patch.i18n }
  return withI18n(next)
}

// ---------------------------------------------------------------- meta-validation

export interface SettingsIssue { path: string; message: string }

const ROUTING_KEYS = new Set(['strategy', 'domains', 'trailingSlash', 'detectLanguage', 'untranslated', 'xDefault', 'queryParam'])
const LITERAL_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const TOKEN_RE = /^\{(slug|path|_id|yyyy|mm|dd|category)\}$/
const STRATEGIES = ['prefix', 'prefix-except-default', 'none', 'query']

/** A permalink pattern: starts with `/`, literal segments `[a-z0-9-]`, tokens `{slug}`, `{path}`, `{_id}`, `{yyyy}`, `{mm}`, `{dd}`, `{category}` (0.44). */
export function checkPattern(pattern: unknown, path: string, opts: { singleton: boolean }): SettingsIssue[] {
  if (typeof pattern !== 'string' || !pattern.startsWith('/')) return [{ path, message: 'A pattern starts with "/", e.g. "/blog/{slug}"' }]
  const out: SettingsIssue[] = []
  const segs = pattern.split('/').slice(1)
  if (pattern !== '/' && segs.some((s) => !s)) out.push({ path, message: 'No empty segments or trailing "/" (the trailing slash is a routing setting)' })
  for (const s of segs.filter(Boolean)) {
    if (s.includes('{')) { if (!TOKEN_RE.test(s)) out.push({ path, message: `"${s}": a segment is either a token ({slug}, {path}, {_id}, {yyyy}, {mm}, {dd}, {category}) or literal text` }) }
    else if (!LITERAL_RE.test(s)) out.push({ path, message: `"${s}": literal segments use lowercase letters, digits and "-"` })
  }
  const tokens = segs.filter((s) => TOKEN_RE.test(s))
  if (tokens.includes('{slug}') && tokens.includes('{path}')) out.push({ path, message: 'Use either {slug} or {path} ({path} already ends with the slug)' })
  if (!opts.singleton && !tokens.includes('{slug}') && !tokens.includes('{path}')) out.push({ path, message: 'The pattern needs {slug} or {path} (only singletons can have a fixed URL)' })
  return out
}

function checkRouting(r: unknown, path: string, ids: string[], partial: boolean): SettingsIssue[] {
  const out: SettingsIssue[] = []
  if (!isObj(r)) return partial && r === undefined ? out : [{ path, message: 'routing is { strategy, trailingSlash, domains?, detectLanguage?, untranslated?, xDefault? }' }]
  for (const k of Object.keys(r)) if (!ROUTING_KEYS.has(k)) out.push({ path: `${path}.${k}`, message: `Unknown routing option "${k}"` })
  if ((!partial || r.strategy !== undefined) && !STRATEGIES.includes(r.strategy as string)) out.push({ path: `${path}.strategy`, message: 'strategy is "prefix", "prefix-except-default", "none" or "query" (?lang=sk)' })
  if (r.queryParam !== undefined && (typeof r.queryParam !== 'string' || !QUERY_PARAM_RE.test(r.queryParam))) out.push({ path: `${path}.queryParam`, message: 'queryParam is a lowercase parameter name, e.g. "lang" or "locale"' })
  if (r.trailingSlash !== undefined && r.trailingSlash !== 'never' && r.trailingSlash !== 'always') out.push({ path: `${path}.trailingSlash`, message: 'trailingSlash is "never" or "always"' })
  if (r.detectLanguage !== undefined && typeof r.detectLanguage !== 'boolean') out.push({ path: `${path}.detectLanguage`, message: 'detectLanguage is a boolean' })
  if (r.untranslated !== undefined && r.untranslated !== 'hide' && r.untranslated !== 'fallback') out.push({ path: `${path}.untranslated`, message: 'untranslated is "hide" or "fallback"' })
  if (r.xDefault !== undefined && r.xDefault !== 'default-language' && r.xDefault !== 'none') out.push({ path: `${path}.xDefault`, message: 'xDefault is "default-language" or "none"' })
  if (r.domains !== undefined) {
    if (!isObj(r.domains)) out.push({ path: `${path}.domains`, message: 'domains maps a language id to an origin, e.g. { "sk": "https://example.sk" }' })
    else {
      const seen = new Map<string, string>()
      for (const [lang, url] of Object.entries(r.domains)) {
        const p = `${path}.domains.${lang}`
        if (!ids.includes(lang)) out.push({ path: p, message: `Unknown language "${lang}"` })
        const origin = typeof url === 'string' ? originOf(url) : ''
        if (!origin || (typeof url === 'string' && url.replace(/\/$/, '') !== origin)) out.push({ path: p, message: 'A domain is an origin without a path, e.g. "https://example.sk" or "https://sk.example.com"' })
        else if (seen.has(origin)) out.push({ path: p, message: `Domain ${origin} is already used by "${seen.get(origin)}"` })
        else seen.set(origin, lang)
      }
    }
  }
  return out
}

/** Validates `settings.i18n` (and per-site `sites[i].i18n`) against the schema. */
export function checkI18n(input: unknown, ctx: { types: TypeLike[]; sites?: { id: string; i18n?: unknown }[] }): SettingsIssue[] {
  const out: SettingsIssue[] = []
  if (!isObj(input)) return [{ path: 'i18n', message: 'i18n is { languages, defaultLanguage, routing, permalinks, fallbacks?, frontPage? }' }]
  const s = input as Partial<I18nSettings>
  // languages
  const ids: string[] = []
  if (!Array.isArray(s.languages) || !s.languages.length) out.push({ path: 'i18n.languages', message: 'Add at least one language' })
  else {
    const prefixes = new Map<string, string>()
    s.languages.forEach((l, i) => {
      const p = `i18n.languages[${i}]`
      if (!isObj(l)) return out.push({ path: p, message: 'A language is { id, tag, title, nativeName, prefix?, dir?, flag?, enabled }' })
      if (typeof l.id !== 'string' || !LANGUAGE_ID_RE.test(l.id)) out.push({ path: `${p}.id`, message: 'Language ids look like en, sk, pt_BR (lowercase language code, optional _REGION)' })
      else if (ids.includes(l.id)) out.push({ path: `${p}.id`, message: `Duplicate language "${l.id}"` })
      else ids.push(l.id)
      if (l.tag !== undefined && (typeof l.tag !== 'string' || !isValidTag(l.tag))) out.push({ path: `${p}.tag`, message: 'tag is a BCP-47 language tag, e.g. "sk-SK" or "pt-BR"' })
      for (const k of ['title', 'nativeName'] as const) if (l[k] !== undefined && (typeof l[k] !== 'string' || !(l[k] as string).trim())) out.push({ path: `${p}.${k}`, message: `${k} must be a non-empty string` })
      if (l.prefix !== undefined && l.prefix !== '' && (typeof l.prefix !== 'string' || !PREFIX_RE.test(l.prefix))) out.push({ path: `${p}.prefix`, message: 'A URL prefix uses lowercase letters, digits and "-", e.g. "sk" or "pt-br"' })
      if (l.dir !== undefined && l.dir !== 'ltr' && l.dir !== 'rtl') out.push({ path: `${p}.dir`, message: 'dir is "ltr" or "rtl"' })
      if (l.flag !== undefined && (typeof l.flag !== 'string' || !/^[a-z]{2}$/i.test(l.flag))) out.push({ path: `${p}.flag`, message: 'flag is an ISO 3166-1 alpha-2 country code, e.g. "sk"' })
      if (l.enabled !== undefined && typeof l.enabled !== 'boolean') out.push({ path: `${p}.enabled`, message: 'enabled is a boolean' })
      if (typeof l.id === 'string') {
        const prefix = prefixOf(l as Language)
        if (prefixes.has(prefix)) out.push({ path: `${p}.prefix`, message: `URL prefix "${prefix}" is already used by "${prefixes.get(prefix)}"` })
        else prefixes.set(prefix, l.id)
      }
    })
  }
  // default language
  const def = s.languages?.find((l) => isObj(l) && l.id === s.defaultLanguage)
  if (typeof s.defaultLanguage !== 'string' || !def) out.push({ path: 'i18n.defaultLanguage', message: `The default language must be one of: ${ids.join(', ') || '(none)'}` })
  else if (def.enabled === false) out.push({ path: 'i18n.defaultLanguage', message: 'The default language cannot be disabled' })
  // fallbacks
  if (s.fallbacks !== undefined) {
    if (!isObj(s.fallbacks)) out.push({ path: 'i18n.fallbacks', message: 'fallbacks maps a language to a list of languages, e.g. { "sk": ["cs", "en"] }' })
    else {
      for (const [lang, chain] of Object.entries(s.fallbacks)) {
        const p = `i18n.fallbacks.${lang}`
        if (!ids.includes(lang)) out.push({ path: p, message: `Unknown language "${lang}"` })
        if (!Array.isArray(chain)) { out.push({ path: p, message: 'A fallback chain is an array of language ids' }); continue }
        chain.forEach((c, j) => {
          if (!ids.includes(c)) out.push({ path: `${p}[${j}]`, message: `Unknown language "${c}"` })
          else if (c === lang) out.push({ path: `${p}[${j}]`, message: 'A language cannot fall back to itself' })
        })
        if (new Set(chain).size !== chain.length) out.push({ path: p, message: 'The chain lists a language twice' })
      }
      const cycle = fallbackCycle(s.fallbacks as Record<string, string[]>)
      if (cycle) out.push({ path: `i18n.fallbacks.${cycle[0]}`, message: `Fallback cycle: ${cycle.join(' → ')}` })
    }
  }
  out.push(...checkRouting(s.routing, 'i18n.routing', ids, false))
  // permalinks
  const types = new Map(ctx.types.map((t) => [t.name, t]))
  if (s.permalinks !== undefined && !isObj(s.permalinks)) out.push({ path: 'i18n.permalinks', message: 'permalinks maps a document type to { pattern, localized?, slugField?, parentField? }' })
  else for (const [name, p] of Object.entries(s.permalinks ?? {})) {
    const path = `i18n.permalinks.${name}`
    const t = types.get(name)
    if (!t || (t.type && t.type !== 'document')) { out.push({ path, message: `Unknown document type "${name}"` }); continue }
    if (t.visibility === 'private' && t.perDocumentVisibility !== true) { out.push({ path, message: `"${name}" is a private type; private documents never get URLs (perDocumentVisibility gives its public documents URLs)` }); continue }
    if (!isObj(p)) { out.push({ path, message: 'A permalink is { pattern, localized?, slugField?, parentField?, untranslated?, sitemap?, archive? }' }); continue }
    const singleton = t.singleton === true || t.singleton === 'perSite'
    out.push(...checkPattern(p.pattern, `${path}.pattern`, { singleton }))
    if (p.localized !== undefined) {
      if (!isObj(p.localized)) out.push({ path: `${path}.localized`, message: 'localized maps a language to a pattern, e.g. { "sk": "/clanky/{slug}" }' })
      else for (const [lang, pat] of Object.entries(p.localized)) {
        if (!ids.includes(lang)) out.push({ path: `${path}.localized.${lang}`, message: `Unknown language "${lang}"` })
        out.push(...checkPattern(pat, `${path}.localized.${lang}`, { singleton }))
      }
    }
    const fields = t.fields ?? []
    const slugField = (p.slugField as string | undefined) ?? 'slug'
    const usesSlug = [p.pattern, ...Object.values(isObj(p.localized) ? p.localized : {})].some((x) => typeof x === 'string' && (x.includes('{slug}') || x.includes('{path}')))
    const sf = fields.find((f) => f.name === slugField)
    if (p.slugField !== undefined && (typeof p.slugField !== 'string' || !sf)) out.push({ path: `${path}.slugField`, message: `"${String(p.slugField)}" is not a field of ${name}` })
    else if (usesSlug && !sf) out.push({ path: `${path}.slugField`, message: `${name} has no "${slugField}" field; add a slug field or set slugField` })
    else if (sf && sf.type !== 'slug') out.push({ path: `${path}.slugField`, message: `"${slugField}" is a ${sf.type}, not a slug field` })
    if (p.parentField !== undefined) {
      const pf = fields.find((f) => f.name === p.parentField)
      if (typeof p.parentField !== 'string' || !pf) out.push({ path: `${path}.parentField`, message: `"${String(p.parentField)}" is not a field of ${name}` })
      else if (pf.type !== 'reference' || !(pf.to ?? []).some((x) => x.type === name)) out.push({ path: `${path}.parentField`, message: `parentField must be a reference to ${name} itself` })
    }
    if (p.untranslated !== undefined && p.untranslated !== 'hide' && p.untranslated !== 'fallback') out.push({ path: `${path}.untranslated`, message: 'untranslated is "hide" or "fallback"' })
    if (p.dateField !== undefined) {
      const df = fields.find((f) => f.name === p.dateField)
      if (typeof p.dateField !== 'string' || !df) out.push({ path: `${path}.dateField`, message: `"${String(p.dateField)}" is not a field of ${name}` })
      else if (df.type !== 'date' && df.type !== 'datetime') out.push({ path: `${path}.dateField`, message: `"${p.dateField}" is a ${df.type}; {yyyy}, {mm} and {dd} need a date or datetime field` })
    }
    // 0.44 (TES-424): {category} is the slug of the primary item of an array with options.primary.
    const primaries = fields.filter((f) => f.type === 'array' && isObj(f.options) && isObj(f.options.primary)).map((f) => f.name)
    const usesCategory = [p.pattern, ...Object.values(isObj(p.localized) ? p.localized : {})].some((x) => typeof x === 'string' && x.includes('{category}'))
    if (p.categoryField !== undefined && (typeof p.categoryField !== 'string' || !primaries.includes(p.categoryField))) {
      out.push({ path: `${path}.categoryField`, message: primaries.length ? `categoryField names an array with options.primary: ${primaries.join(', ')}` : `${name} has no array with options.primary; add options: { primary: true } to an array of references` })
    } else if (usesCategory && !primaries.length) {
      out.push({ path: `${path}.pattern`, message: `{category} needs an array of references with options: { primary: true } on ${name} (its primary item's slug fills the segment)` })
    }
    if (p.archive !== undefined && typeof p.archive !== 'boolean') out.push({ path: `${path}.archive`, message: 'archive is a boolean' })
    if (p.sitemap !== undefined) {
      if (!isObj(p.sitemap)) out.push({ path: `${path}.sitemap`, message: 'sitemap is { include?, priority?, changefreq? }' })
      else {
        const sm = p.sitemap
        if (sm.priority !== undefined && (typeof sm.priority !== 'number' || sm.priority < 0 || sm.priority > 1)) out.push({ path: `${path}.sitemap.priority`, message: 'priority is a number from 0 to 1' })
        if (sm.changefreq !== undefined && !['always', 'hourly', 'daily', 'weekly', 'monthly', 'yearly', 'never'].includes(sm.changefreq as string)) out.push({ path: `${path}.sitemap.changefreq`, message: 'changefreq is always, hourly, daily, weekly, monthly, yearly or never' })
        if (sm.include !== undefined && typeof sm.include !== 'boolean') out.push({ path: `${path}.sitemap.include`, message: 'include is a boolean' })
      }
    }
  }
  if (s.frontPage !== undefined && s.frontPage !== null && (typeof s.frontPage !== 'string' || !s.frontPage)) out.push({ path: 'i18n.frontPage', message: 'frontPage is a document id' })
  out.push(...checkPathnames(s.pathnames, ids))
  out.push(...checkSiteI18n(ctx.sites ?? [], ids))
  return out
}

/** Validates the per-site overrides (`sites[i].i18n`) against the project's language ids. */
export function checkSiteI18n(sites: { i18n?: unknown }[], ids: string[]): SettingsIssue[] {
  const out: SettingsIssue[] = []
  sites.forEach((site, i) => {
    const o = isObj(site) ? site.i18n : undefined
    if (o === undefined || o === null) return
    const p = `sites[${i}].i18n`
    if (!isObj(o)) return out.push({ path: p, message: 'A site override is { languages?, defaultLanguage?, routing?, frontPage? }' })
    const subset = Array.isArray(o.languages) ? o.languages as string[] : undefined
    if (o.languages !== undefined && (!subset || !subset.length)) out.push({ path: `${p}.languages`, message: 'languages is a non-empty subset of the project languages' })
    subset?.forEach((l, j) => { if (!ids.includes(l)) out.push({ path: `${p}.languages[${j}]`, message: `Unknown language "${l}" (project languages: ${ids.join(', ')})` }) })
    if (o.defaultLanguage !== undefined && !(subset ?? ids).includes(o.defaultLanguage as string)) out.push({ path: `${p}.defaultLanguage`, message: `The site default must be one of ${(subset ?? ids).join(', ')}` })
    if (o.routing !== undefined) out.push(...checkRouting(o.routing, `${p}.routing`, ids, true))
  })
  return out
}

const PATHNAME_SEG_RE = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*|\{[a-zA-Z_][a-zA-Z0-9_]*\})$/

function checkPathnamePattern(v: unknown, path: string): SettingsIssue[] {
  if (typeof v !== 'string' || !v.startsWith('/')) return [{ path, message: 'A pathname starts with "/", e.g. "/kontakt" or "/obchod/{category}"' }]
  if (v === '/') return []
  const segs = v.split('/').slice(1)
  if (segs.some((x) => !x)) return [{ path, message: 'No empty segments or trailing "/"' }]
  const bad = segs.find((x) => !PATHNAME_SEG_RE.test(x))
  return bad ? [{ path, message: `"${bad}": a segment is lowercase text (a-z, 0-9, "-") or a {param}` }] : []
}

/** TES-248 `i18n.pathnames`: internal path → public path (string) or language → public path. Params must match. */
export function checkPathnames(input: unknown, ids: string[]): SettingsIssue[] {
  if (input === undefined || input === null) return []
  if (!isObj(input)) return [{ path: 'i18n.pathnames', message: 'pathnames maps an app route to its public paths, e.g. { "/contact": { "sk": "/kontakt" } }' }]
  const out: SettingsIssue[] = []
  const taken = new Map<string, string>()
  for (const [key, v] of Object.entries(input)) {
    const p = `i18n.pathnames.${key}`
    const keyIssues = checkPathnamePattern(key, p)
    if (keyIssues.length) { out.push(...keyIssues); continue }
    const params = pathnameParams(key).sort().join(',')
    const variants: [string, unknown][] = typeof v === 'string' ? [['*', v]] : isObj(v) ? Object.entries(v) : []
    if (typeof v !== 'string' && !isObj(v)) { out.push({ path: p, message: 'A pathname is a path ("/kontakt") or a map of language → path' }); continue }
    for (const [lang, pat] of variants) {
      const lp = lang === '*' ? p : `${p}.${lang}`
      if (lang !== '*' && !ids.includes(lang)) { out.push({ path: lp, message: `Unknown language "${lang}"` }); continue }
      const issues = checkPathnamePattern(pat, lp)
      if (issues.length) { out.push(...issues); continue }
      if (pathnameParams(pat as string).sort().join(',') !== params) out.push({ path: lp, message: `Use the same {params} as "${key}"` })
    }
    for (const lang of ids) {
      const pat = typeof v === 'string' ? v : isObj(v) && typeof v[lang] === 'string' ? v[lang] as string : key
      const shape = `${lang}:${pat.replace(/\{[^}]+\}/g, '{}')}`
      if (taken.has(shape)) out.push({ path: p, message: `"${pat}" (${lang}) is also the path of "${taken.get(shape)}"` })
      else taken.set(shape, key)
    }
  }
  return out
}

/** The first cycle in a fallback graph (`sk → cs → sk`), or null. */
export function fallbackCycle(f: Record<string, string[]>): string[] | null {
  const state = new Map<string, 1 | 2>()
  const stack: string[] = []
  const visit = (n: string): string[] | null => {
    if (state.get(n) === 2) return null
    if (state.get(n) === 1) return [...stack.slice(stack.indexOf(n)), n]
    state.set(n, 1); stack.push(n)
    for (const m of Array.isArray(f[n]) ? f[n] : []) { const c = visit(m); if (c) return c }
    stack.pop(); state.set(n, 2)
    return null
  }
  for (const n of Object.keys(f)) { const c = visit(n); if (c) return c }
  return null
}

/** Dotted paths whose values differ between two settings objects (for dry-run change lists). */
export function settingsChanges(a: unknown, b: unknown, path = 'i18n', out: string[] = []): string[] {
  if (out.length > 50) return out
  if (isObj(a) && isObj(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) settingsChanges(a[k], b[k], `${path}.${k}`, out)
  } else if (Array.isArray(a) && Array.isArray(b) && path.endsWith('languages')) {
    const ids = (x: unknown[]) => x.map((l) => (isObj(l) ? String(l.id) : ''))
    const [ia, ib] = [ids(a), ids(b)]
    for (const id of ib) if (!ia.includes(id)) out.push(`${path}: added ${id}`)
    for (const id of ia) if (!ib.includes(id)) out.push(`${path}: removed ${id}`)
    if (ia.filter((x) => ib.includes(x)).join() !== ib.filter((x) => ia.includes(x)).join()) out.push(`${path}: reordered`)
    for (const l of b) {
      const old = a.find((x) => isObj(x) && isObj(l) && x.id === l.id)
      if (old && isObj(l)) settingsChanges(old, l, `${path}.${l.id}`, out)
    }
  } else if (JSON.stringify(a ?? null) !== JSON.stringify(b ?? null)) out.push(`${path}: ${JSON.stringify(a ?? null)} → ${JSON.stringify(b ?? null)}`)
  return out
}
