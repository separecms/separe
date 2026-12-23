// Which document types get share cards, for agents (seo_card_types { types }). Every other option is written through the
// plugin's settings pages (update_plugin_settings): the one write path for plugin options. Values the schema owns
// (options.og on a type, a template's theme) are not settings; changing them is a schema deploy.
import { SeoError } from '../server/error.js'
import { cleanFamily, installGoogleFont } from './fonts.js'
import { cardApplies } from '../studio/lib/applies.js'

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
