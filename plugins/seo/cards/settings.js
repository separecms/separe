// The settings of share cards: which types get them (seo_card_types), the fonts, and the one save of the Share images
// page. Agents change the other options through the plugin's settings pages (update_plugin_settings). Values the schema
// owns (options.og on a type, a template's theme) are not settings; changing them is a schema deploy.
import { SeoError } from '../server/error.js'
import { THEME_OPTION, assetIdOf } from './config.js'
import { cleanFamily, installGoogleFont } from './fonts.js'
import { cardApplies } from '../studio/lib/applies.js'
import { sitesOf } from '../server/data.js'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Switch document types on or off for share cards (admin): `types` is `{ post: true, tag: false, author: null }` (null
 * goes back to the default) and is saved as `cardTypes`; private types and types the schema decides are refused.
 * `dryRun` returns the result without saving.
 */
export async function configure(ctx, { types, dryRun = false } = {}) {
  if (!isObj(types) || !Object.keys(types).length || Object.values(types).some((v) => v !== true && v !== false && v !== null)) throw new SeoError(400, 'bad_request', 'types maps document type names to true (cards), false (none) or null (the default)', 'e.g. { "types": { "tag": false, "author": true } }; other settings: update_plugin_settings { plugin: "seo", section: "templates" | "brand" }')
  const before = ctx.options ?? {}
  let cardTypes
  try { cardTypes = cardApplies.withTypes(before, ctx.schema?.types?.() ?? [], types, { settings: ctx.project.settings ?? {} }) } catch (e) {
    if (e?.code === 'private_type') throw new SeoError(422, 'seo_private_type', e.message, 'Private types never get share images; nothing can turn them on')
    if (e?.code === 'type_locked') throw new SeoError(409, 'seo_type_locked', e.message, 'The schema\'s options.og wins over the settings')
    if (e?.code === 'unknown_type') throw new SeoError(404, 'seo_unknown_type', e.message, 'seo_card_templates lists the document types (types[])')
    throw e
  }
  const changed = JSON.stringify(before.cardTypes ?? null) !== JSON.stringify(cardTypes) ? ['cardTypes'] : []
  const typesOf = (options) => cardApplies.appliesRows(ctx.schema?.types?.() ?? [], { options, settings: ctx.project.settings ?? {} }).map(({ type, title, on, source, reason }) => ({ type, title, covered: on, source, reason }))
  if (dryRun) return { dryRun: true, changed, cardTypes, types: typesOf({ ...before, cardTypes }) }
  const r = changed.length ? await ctx.configure({ options: { cardTypes } }) : { options: before }
  if (changed.length) ctx.audit('configure', { changed })
  return { dryRun: false, changed, cardTypes: r.options.cardTypes ?? cardTypes, types: typesOf(r.options) }
}

const IMAGES = new Set(['logo', 'fallbackImage'])
const SITE_KEYS = ['cardSiteName', ...Object.values(THEME_OPTION)]
const PROJECT_KEYS = ['template', 'typeTemplates', 'cardTypes', 'cardPages']
/** A value as the page sends and gets it: a picture is its asset id, nothing is null. */
const plain = (k, v) => (IMAGES.has(k) ? assetIdOf(v) || null : v === undefined || v === '' ? null : v)
const siteRows = (options) => (Array.isArray(options?.sites) ? options.sites.filter((s) => isObj(s) && typeof s.site === 'string') : [])

/** The settings of the page: `{ project: { template, …, logo }, sites: { <id>: { accent, … } } }`, only what is set. */
export function cardSettings(options = {}) {
  const pick = (o, keys) => Object.fromEntries(keys.map((k) => [k, plain(k, o[k])]).filter(([, v]) => v !== null))
  return { project: pick(options, [...PROJECT_KEYS, ...SITE_KEYS]), sites: Object.fromEntries(siteRows(options).map((s) => [s.site, pick(s, SITE_KEYS)])) }
}

/**
 * The one save of the Share images page (admin): `project` and `sites` hold the keys that changed (null: back to the
 * default), `base` what the person saw when they started. A key somebody else changed meanwhile is refused, by name;
 * the rest of a colleague's work is never touched.
 */
export function saveCards(ctx, { project = {}, sites = {}, base = {}, dryRun = false } = {}) {
  if (!isObj(project) || !isObj(sites) || !isObj(base) || Object.values(sites).some((s) => !isObj(s))) throw new SeoError(400, 'bad_request', 'Send { project, sites, base }, each an object of settings')
  const known = (o, keys, where) => { for (const k of Object.keys(o)) if (!keys.includes(k)) throw new SeoError(400, 'bad_request', `Unknown setting "${k}"${where}`, `Settings: ${keys.join(', ')}`) }
  known(project, [...PROJECT_KEYS, ...SITE_KEYS], '')
  for (const [id, s] of Object.entries(sites)) {
    known(s, SITE_KEYS, ` of the website ${id}`)
    if (!sitesOf(ctx).some((x) => x.id === id)) throw new SeoError(404, 'seo_unknown_site', `Unknown site "${id}"`, `Sites of this project: ${sitesOf(ctx).map((x) => x.id).join(', ') || 'none (use project)'}`)
  }
  const now = cardSettings(ctx.options)
  const same = (k, a, b) => JSON.stringify(plain(k, a)) === JSON.stringify(plain(k, b))
  const lost = [
    ...Object.keys(project).filter((k) => !same(k, now.project[k], base.project?.[k]) && !same(k, now.project[k], project[k])),
    ...Object.entries(sites).flatMap(([id, s]) => Object.keys(s).filter((k) => !same(k, now.sites[id]?.[k], base.sites?.[id]?.[k]) && !same(k, now.sites[id]?.[k], s[k])).map((k) => `sites.${id}.${k}`)),
  ]
  if (lost.length) throw new SeoError(409, 'seo_settings_changed', 'Somebody else changed these settings since you opened the page', 'Load the page again and make your change once more', { changed: lost, settings: now })
  const stored = (k, v) => (IMAGES.has(k) && plain(k, v) ? { _type: 'image', asset: { _type: 'reference', _ref: assetIdOf(v) } } : plain(k, v))
  const options = Object.fromEntries(Object.entries(project).map(([k, v]) => [k, stored(k, v)]))
  if (Object.keys(sites).length) {
    // A website's row holds options of the other parts too (robots, the sitemap): they stay as they are.
    const rows = siteRows(ctx.options).map((s) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, IMAGES.has(k) ? stored(k, v) : v])))
    for (const [id, s] of Object.entries(sites)) {
      let row = rows.find((r) => r.site === id)
      if (!row) rows.push(row = { site: id })
      for (const [k, v] of Object.entries(s)) { const x = stored(k, v); if (x === null) delete row[k]; else row[k] = x }
    }
    options.sites = rows.filter((r) => Object.keys(r).some((k) => k !== 'site' && !k.startsWith('_')))
  }
  const changed = [...Object.keys(project), ...Object.entries(sites).flatMap(([id, s]) => Object.keys(s).map((k) => `sites.${id}.${k}`))]
  if (dryRun || !changed.length) return { dryRun: !!dryRun, changed, settings: now }
  const r = ctx.configure({ options })
  ctx.audit('configure', { changed })
  ctx.purge(['seo'])
  return { dryRun: false, changed, settings: cardSettings(r.options) }
}

const USES = { heading: ['headingFont'], body: ['bodyFont'], both: ['headingFont', 'bodyFont'] }

/**
 * Install a Google font (seo_card_font, POST /plugins/seo/:pid/cards/fonts/google). `use` also saves it as the heading
 * font, the body font or both (for every site; per-site fonts are the brand settings page's `sites`).
 */
export async function installFont(ctx, { family, use, dryRun = false } = {}) {
  if (use !== undefined && use !== null && !USES[use]) throw new SeoError(400, 'bad_request', `use must be heading, body or both, not "${String(use).slice(0, 40)}"`, 'Leave use out to only install the font')
  const r = await installGoogleFont(ctx, { family, dryRun })
  if (!use) return r
  const options = Object.fromEntries(USES[use].map((k) => [k, r.family ?? cleanFamily(family)]))
  if (dryRun) return { ...r, configured: { dryRun: true, options } }
  await ctx.configure({ options })
  ctx.audit('configure', { changed: Object.keys(options) })
  return { ...r, configured: { dryRun: false, options } }
}
