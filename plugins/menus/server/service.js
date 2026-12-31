// The Menus plugin's reads: the menu of a location with resolved URLs (the website helper, the MCP tool), the overview
// of every site's locations (the Studio's Menus page, the MCP tool) and the menus that link to a document (the "In
// menu" badge). Every read goes through ctx.content as the caller, so anonymous website calls see published menus only.
import { locationsFor, maxDepthOf, pickMenu } from '../studio/lib/menus.js'

export class MenusError extends Error {
  constructor(status, code, message, hint) { super(message); this.name = 'PluginError'; this.status = status; this.code = code; if (hint) this.hint = hint }
}
Object.defineProperty(MenusError.prototype, Symbol.for('separe.pluginError'), { value: true })

/** The project's site ids ([] for a project without sites). */
const siteIds = (ctx) => (Array.isArray(ctx.project.settings?.sites) ? ctx.project.settings.sites.map((s) => s?.id).filter((x) => typeof x === 'string') : [])

/** The site a request is for: the given one (checked), else the first one, as for URLs; null in a project without sites. */
function siteOf(ctx, site) {
  const ids = siteIds(ctx)
  if (!ids.length) {
    if (site) throw new MenusError(400, 'menus_unknown_site', `This project has no sites, so there is no site "${site}"`, 'Leave out site')
    return null
  }
  if (!site) return ids[0] // a website that ran before the project had a second one keeps its menus
  if (!ids.includes(site)) throw new MenusError(400, 'menus_unknown_site', `Unknown site "${site}"`, `Sites of this project: ${ids.join(', ')}`)
  return site
}

/** The languages of a site (Settings › Websites: its own list, else the project's) and its default language. */
function languagesOf(ctx, site) {
  const settings = ctx.project.settings ?? {}
  const all = (settings.i18n?.languages ?? []).map((l) => l?.id).filter(Boolean)
  const own = site ? settings.sites?.find((s) => s?.id === site)?.i18n : undefined
  const languages = own?.languages?.length ? own.languages.filter((l) => all.includes(l)) : all.length ? all : [ctx.project.defaultLocale ?? 'en']
  const defaultLanguage = [own?.defaultLanguage, settings.i18n?.defaultLanguage].find((l) => l && languages.includes(l)) ?? languages[0]
  return { languages, defaultLanguage }
}

/** The menus that claim a location on a site, in a perspective. */
function claimants(ctx, location, site, perspective) {
  const filter = site ? '_type == "menu" && $location in locations && (!defined(_sites) || $site in _sites)' : '_type == "menu" && $location in locations'
  return ctx.content.query(`*[${filter}]{_id, title, _sites, _updatedAt}`, { location, site }, perspective) ?? []
}

/** The projection of an item, `levels` deep: the label, the resolved URL and what the link points at. */
function itemProjection(levels) {
  const target = '"target": link.reference->{_id, _type, "title": coalesce(separe::locale(title, $lang), separe::locale(name, $lang), separe::locale(headline, $lang), separe::locale(heading, $lang), title, name)}'
  const one = `_key, "label": separe::locale(label, $lang), "kind": link.kind, "href": separe::href(link, $lang, $site), "newTab": link.newTab == true, "ref": link.reference._ref, ${target}`
  return levels <= 1 ? `{${one}}` : `{${one}, "children": children[]${itemProjection(levels - 1)}}`
}

const pathOf = (parent, i) => `${parent}[${i}]`

/**
 * The title of a linked page that has none of the usual title fields: the field its type names documents by
 * (ctx.schema.titleField).
 */
function typeTitle(ctx, target, lang, perspective) {
  const field = ctx.schema?.titleField?.(target._type)
  if (!field) return ''
  const t = ctx.content.query(`*[_id == $id][0]{"t": separe::locale(${field}, $lang)}`, { id: target._id, lang }, perspective)?.t
  return typeof t === 'string' ? t : ''
}

/**
 * The resolved items: each `{ key, label, href, kind, newTab, external, id?, type?, children }`. Items whose link no longer
 * leads anywhere on this site and language are left out and listed in `issues` (`target_missing`: the page is
 * deleted, or the caller may not read it; `target_unpublished`: it exists as a draft only; `no_url`: it has no URL on this site in this language). An
 * item left out keeps its sub-items: they move up to its place, unless it has a label of its own and stays as a
 * heading without a link.
 */
function build(ctx, items, issues, parent, lang, perspective) {
  const out = []
  ;(items ?? []).forEach((it, i) => {
    const path = pathOf(parent, i)
    const children = build(ctx, it.children, issues, `${path}.children`, lang, perspective)
    const own = typeof it.label === 'string' && it.label.trim() ? it.label : ''
    const label = own || (typeof it.target?.title === 'string' && it.target.title.trim() ? it.target.title : it.target ? typeTitle(ctx, it.target, lang, perspective) : '')
    const href = typeof it.href === 'string' && it.href ? it.href : null // null: a heading without a link
    let problem = null
    if (it.kind === 'internal') {
      if (!it.target) problem = ctx.content.getDocument(`drafts.${it.ref}`) ? 'target_unpublished' : 'target_missing'
      else if (!href) problem = 'no_url'
    } else if (it.kind && !href) problem = 'no_url'
    if (!problem && !label) problem = 'no_label'
    if (problem) {
      issues.push({ key: it._key, path, problem, label: own || null, ...(it.ref ? { target: it.ref } : {}), message: MESSAGES[problem](it, lang) })
      if (own && children.length) out.push({ key: it._key, label: own, href: null, kind: null, newTab: false, external: false, children })
      else out.push(...children)
      return
    }
    out.push({
      key: it._key, label, href, kind: it.kind ?? null, newTab: it.newTab === true, external: it.kind === 'external' && /^(https?:)?\/\//.test(href ?? ''),
      ...(it.target ? { id: it.target._id, type: it.target._type } : {}), children,
    })
  })
  return out
}

/** The item as people know it: its label, else the id of the page it links to. */
const named = (it) => (typeof it.label === 'string' && it.label.trim() ? `"${it.label}"` : it.ref ? `The item for ${it.ref}` : 'An item')
const MESSAGES = {
  target_missing: (it) => `${named(it)} links to a page that was deleted or that you may not open (${it.ref}): the item is left out`,
  target_unpublished: (it) => `${named(it)} links to a page that is not published (${it.ref}): the item is left out until it is`,
  no_url: (it, lang) => (it.kind === 'internal' ? `${named(it)} links to a page without a URL on this site in ${lang} (${it.ref}): the item is left out` : `${named(it)} has a link without a URL: the item is left out`),
  no_label: () => 'An item has no label and no page to take one from: it is left out',
}

/**
 * The menu a location shows: `{ location, site, lang, menu: { id, title, updatedAt } | null, items, issues?, others? }`.
 * `issues` and `others` (menus the winner beat for the location) are only for callers with content:read.
 */
export function resolveLocation(ctx, { location, site, lang, perspective = 'published' } = {}) {
  if (!ctx.content) throw new MenusError(400, 'menus_no_dataset', 'Menus are read from a dataset', 'Pass dataset')
  const s = siteOf(ctx, site || undefined)
  const declared = locationsFor(ctx.options, s)
  const loc = declared.find((l) => l.name === location)
  if (!loc) {
    throw new MenusError(404, 'menus_unknown_location', `"${location}" is not a menu location${s ? ` of the site ${s}` : ''}`,
      declared.length ? `Locations: ${declared.map((l) => l.name).join(', ')}. Add one in Settings › Modules & plugins › Menus` : 'Add locations in Settings › Modules & plugins › Menus (header, footer, …)')
  }
  const { languages, defaultLanguage } = languagesOf(ctx, s)
  const language = lang || defaultLanguage
  if (!languages.includes(language)) throw new MenusError(400, 'menus_unknown_language', `"${language}" is not a language of ${s ? `the site ${s}` : 'this project'}`, `Languages: ${languages.join(', ')}`)
  const { menu, others } = pickMenu(claimants(ctx, location, s, perspective), s)
  const insider = ctx.can('content:read')
  const base = { location: loc.name, title: loc.title, site: s, lang: language }
  if (!menu) return { ...base, menu: null, items: [], ...(insider ? { issues: [], others: [] } : {}) }
  const doc = ctx.content.query(`*[_id == $id][0]{_id, title, _updatedAt, "items": items[]${itemProjection(maxDepthOf(ctx.options))}}`, { id: menu._id, lang: language, site: s }, perspective)
  const issues = []
  const items = build(ctx, doc?.items, issues, 'items', language, perspective)
  return {
    ...base, menu: { id: String(menu._id).replace(/^drafts\./, ''), title: doc?.title ?? menu.title ?? null, updatedAt: doc?._updatedAt ?? null }, items,
    ...(insider ? { issues, others: others.map((m) => ({ id: String(m._id).replace(/^drafts\./, ''), title: m.title ?? null })) } : {}),
  }
}

/**
 * Every site's locations with the menu each shows (published, and the draft when it differs), the menus that compete
 * for one, the items that need attention, menus assigned nowhere, and locations menus name that no site declares.
 * `trees` (the Studio's Menus page) adds what each location shows: the resolved `items`, `preview: 'draft'` when they are
 * those of a menu that is not published yet, `changed` when the shown menu has unpublished changes, and `all` menus.
 */
export function overview(ctx, { site, trees = false } = {}) {
  if (!ctx.content) throw new MenusError(400, 'menus_no_dataset', 'Menus are read from a dataset', 'Pass dataset')
  const ids = siteIds(ctx)
  if (site && !ids.includes(site)) throw new MenusError(400, 'menus_unknown_site', `Unknown site "${site}"`, ids.length ? `Sites of this project: ${ids.join(', ')}` : 'This project has no sites: leave out site')
  const sites = site ? [site] : ids.length ? ids : [null]
  const menus = ctx.content.query('*[_type == "menu"] | order(title asc){_id, title, locations, _sites, _updatedAt}', {}, 'drafts') ?? []
  const declaredAnywhere = new Set()
  const out = sites.map((s) => {
    const { defaultLanguage } = languagesOf(ctx, s)
    const locations = locationsFor(ctx.options, s).map((l) => {
      declaredAnywhere.add(l.name)
      const live = resolveLocation(ctx, { location: l.name, site: s ?? undefined, lang: defaultLanguage, perspective: 'published' })
      const draft = pickMenu(menus.filter((m) => (m.locations ?? []).includes(l.name)), s)
      const draftId = draft.menu ? String(draft.menu._id).replace(/^drafts\./, '') : null
      const planned = trees && !live.menu && draft.menu ? resolveLocation(ctx, { location: l.name, site: s ?? undefined, lang: defaultLanguage, perspective: 'drafts' }) : null
      return {
        ...(trees ? { items: (planned ?? live).items, ...(planned ? { preview: 'draft' } : {}), ...(live.menu && ctx.content.getDocument(`drafts.${live.menu.id}`) ? { changed: true } : {}) } : {}),
        ...l, menu: live.menu, issues: live.issues ?? [], others: live.others ?? [],
        ...(draftId !== (live.menu?.id ?? null) ? { draft: draft.menu ? { id: draftId, title: draft.menu.title ?? null } : null } : {}),
        ...(draft.others.length ? { draftOthers: draft.others.map((m) => ({ id: String(m._id).replace(/^drafts\./, ''), title: m.title ?? null })) } : {}),
      }
    })
    return { site: s, language: defaultLanguage, locations }
  })
  const unassigned = menus.filter((m) => !(m.locations ?? []).length).map((m) => ({ id: String(m._id).replace(/^drafts\./, ''), title: m.title ?? null }))
  const undeclared = [...new Set(menus.flatMap((m) => m.locations ?? []))].filter((n) => typeof n === 'string' && !declaredAnywhere.has(n))
  const all = menus.map((m) => ({ id: String(m._id).replace(/^drafts\./, ''), title: m.title ?? null, sites: Array.isArray(m._sites) ? m._sites : null, locations: m.locations ?? [] }))
  return { sites: out, menus: menus.length, unassigned, undeclared, maxDepth: maxDepthOf(ctx.options), ...(trees ? { all } : {}) }
}

/** The menus (with their drafts) that link to a document: `{ id, menus: [{ id, title, locations, sites }] }`. */
export function usage(ctx, id) {
  if (!ctx.content) throw new MenusError(400, 'menus_no_dataset', 'Menus are read from a dataset', 'Pass dataset')
  const base = String(id ?? '').replace(/^drafts\./, '')
  if (!base) throw new MenusError(400, 'menus_bad_request', 'Pass the id of a document', 'GET /plugins/menus/:pid/usage/<document id>')
  const rows = ctx.content.query('*[_type == "menu" && references($id)] | order(title asc){_id, title, locations, _sites}', { id: base }, 'drafts') ?? []
  return { id: base, menus: rows.map((m) => ({ id: String(m._id).replace(/^drafts\./, ''), title: m.title ?? null, locations: m.locations ?? [], sites: m._sites ?? null })) }
}

