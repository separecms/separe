// Where the site defaults live (TES-354): the project's own site settings singleton with a field of type `seoSite`.
// Found through ctx.schema (the caller's view: a private settings type is invisible to anonymous website calls, so they
// get the built-in defaults), or pinned with the `settingsType` option. Reads go through ctx.content with the caller's
// permissions; the route's perspective decides published or draft.
import { siteDefaults } from '../studio/lib/site.js'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/** Singleton document types and their top-level `seoSite` fields, as the caller sees the schema. */
function candidates(ctx) {
  const types = ctx.schema?.types?.() ?? []
  const out = []
  for (const t of types) {
    if (t?.type !== 'document' || !(t.singleton === true || t.singleton === 'perSite')) continue
    for (const f of Array.isArray(t.fields) ? t.fields : []) if (f?.type === 'seoSite') out.push({ type: t.name, field: f.name, singleton: t.singleton, title: t.title ?? t.name, private: t.visibility === 'private' && t.perDocumentVisibility !== true })
  }
  return out
}

/**
 * The settings type: `{ type, field, singleton, title, private, candidates, problem? }`, or `{ type: null, problem }`.
 * `problem.code`: `no_site_settings` (no singleton has a seoSite field), `ambiguous_site_settings` (two do and the
 * `settingsType` option does not pick one), `settings_type_not_found` (the option names a type the caller cannot see),
 * `settings_type_not_singleton`, `settings_field_not_seo_site`.
 */
export function settingsTypeOf(ctx, settings) {
  const found = candidates(ctx)
  const pinned = settings?.settingsType
  if (pinned?.type) {
    const t = ctx.schema?.type?.(pinned.type)
    if (!t) return { type: null, candidates: found, problem: { code: 'settings_type_not_found', message: `The settingsType option names "${pinned.type}", which is not a type of this schema${ctx.actor?.kind === 'anonymous' ? ' readable by anonymous callers' : ''}.` } }
    if (!(t.singleton === true || t.singleton === 'perSite')) return { type: null, candidates: found, problem: { code: 'settings_type_not_singleton', message: `"${pinned.type}" is not a singleton; site defaults need one document per site.` } }
    const fields = (Array.isArray(t.fields) ? t.fields : []).filter((f) => f?.type === 'seoSite')
    const field = pinned.field ? fields.find((f) => f.name === pinned.field) : fields[0]
    if (!field) return { type: null, candidates: found, problem: { code: 'settings_field_not_seo_site', message: `"${pinned.type}" has no${pinned.field ? ` field "${pinned.field}" of` : ' field of'} type seoSite.` } }
    return { type: t.name, field: field.name, singleton: t.singleton, title: t.title ?? t.name, private: t.visibility === 'private' && t.perDocumentVisibility !== true, candidates: found }
  }
  if (!found.length) return { type: null, candidates: found, problem: { code: 'no_site_settings', message: 'No site settings singleton has a field of type seoSite, so pages get no site name, template, description or share image.' } }
  if (found.length > 1) return { type: null, candidates: found, problem: { code: 'ambiguous_site_settings', message: `Several singletons have a seoSite field (${found.map((c) => `${c.type}.${c.field}`).join(', ')}).` } }
  return { ...found[0], candidates: found }
}

/** The settings document id for a site: `<type>--<site>` for a per-site singleton, `<type>` otherwise. */
export function settingsDocId(info, site) {
  if (!info?.type) return null
  if (info.singleton === 'perSite') return site ? `${info.type}--${site}` : null
  return info.type
}

/** The project's languages: the route languages of a site, its default, and the configured fallbacks of a language. */
export function langsFor(ctx, site, lang) {
  const s = (() => { try { return ctx.routes?.site(site) ?? null } catch { return null } })()
  const fallbacks = isObj(ctx.project.settings?.i18n?.fallbacks) ? ctx.project.settings.i18n.fallbacks : {}
  const def = s?.defaultLanguage ?? ctx.project.settings?.i18n?.defaultLanguage ?? 'en'
  const l = lang ?? def
  const list = [l, ...(Array.isArray(fallbacks[l]) ? fallbacks[l] : []), def]
  return { lang: l, defaultLanguage: def, langs: list.filter((x, i) => typeof x === 'string' && list.indexOf(x) === i), site: s }
}

/**
 * The site defaults of a site and language: `{ site: siteDefaults(), info, doc, id }`. A missing type, a missing
 * document or a type the caller may not read give the built-in defaults (`site.found === false`).
 */
export function loadSiteDefaults(ctx, settings, { site, lang, perspective = 'published' } = {}) {
  const info = settingsTypeOf(ctx, settings)
  const { langs } = langsFor(ctx, site, lang)
  const siteId = site ?? (() => { try { return ctx.routes?.site()?.id || undefined } catch { return undefined } })()
  const id = settingsDocId(info, siteId)
  let doc = null
  if (id && ctx.content) {
    try { doc = ctx.content.query('*[_id == $id][0]', { id }, perspective) ?? null } catch { doc = null }
  }
  return { site: siteDefaults(doc, { field: info.field ?? 'seo', langs }), info, doc, id, langs }
}
