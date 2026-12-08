// Which document types get share cards, for agents (og_configure { types }). Every other option is written through the
// plugin's settings pages (update_plugin_settings): the one write path for plugin options. Values the schema owns
// (options.og on a type, a template's theme) are not settings; changing them is a schema deploy.
import { OgError } from './config.js'
import { cleanFamily, installGoogleFont } from './fonts.js'
import { appliesRows, withTypes } from '../studio/applies.js'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Switch document types on or off for share cards (admin): `types` is `{ post: true, tag: false, author: null }` (null
 * goes back to the default) and is saved as `appliesTo`; private types and types the schema decides are refused.
 * `dryRun` returns the result without saving.
 */
export async function configure(ctx, { types, dryRun = false } = {}) {
  if (!isObj(types) || !Object.keys(types).length || Object.values(types).some((v) => v !== true && v !== false && v !== null)) throw new OgError(400, 'bad_request', 'types maps document type names to true (cards), false (none) or null (the default)', 'e.g. { "types": { "tag": false, "author": true } }; other settings: update_plugin_settings { plugin: "og", section: "templates" | "brand" }')
  const before = ctx.options ?? {}
  let appliesTo
  try { appliesTo = withTypes(before, ctx.schema?.types?.() ?? [], types, { settings: ctx.project.settings ?? {} }) } catch (e) {
    if (e?.code === 'private_type') throw new OgError(422, 'og_private_type', e.message, 'Private types never get share images; nothing can turn them on')
    if (e?.code === 'type_locked') throw new OgError(409, 'og_type_locked', e.message, 'The schema\'s options.og wins over the settings')
    if (e?.code === 'unknown_type') throw new OgError(404, 'og_unknown_type', e.message, 'og_templates lists the document types (types[])')
    throw e
  }
  const changed = JSON.stringify(before.appliesTo ?? null) !== JSON.stringify(appliesTo) ? ['appliesTo'] : []
  const typesOf = (options) => appliesRows(ctx.schema?.types?.() ?? [], { options, settings: ctx.project.settings ?? {} }).map(({ type, title, on, source, reason }) => ({ type, title, covered: on, source, reason }))
  if (dryRun) return { dryRun: true, changed, appliesTo, types: typesOf({ ...before, appliesTo }) }
  const r = changed.length ? await ctx.configure({ options: { appliesTo } }) : { options: before }
  if (changed.length) ctx.audit('configure', { changed })
  return { dryRun: false, changed, appliesTo: r.options.appliesTo ?? appliesTo, types: typesOf(r.options) }
}

const USES = { heading: ['headingFont'], body: ['bodyFont'], both: ['headingFont', 'bodyFont'] }

/**
 * Install a Google font (og_install_font, POST /plugins/og/:pid/fonts/google). `use` also saves it as the heading
 * font, the body font or both (for every site; per-site fonts are the brand settings page's `sites`).
 */
export async function installFont(ctx, { family, use, dryRun = false } = {}) {
  if (use !== undefined && use !== null && !USES[use]) throw new OgError(400, 'bad_request', `use must be heading, body or both, not "${String(use).slice(0, 40)}"`, 'Leave use out to only install the font')
  const r = await installGoogleFont(ctx, { family, dryRun })
  if (!use) return r
  const options = Object.fromEntries(USES[use].map((k) => [k, r.family ?? cleanFamily(family)]))
  if (dryRun) return { ...r, configured: { dryRun: true, options } }
  await ctx.configure({ options })
  ctx.audit('configure', { changed: Object.keys(options) })
  return { ...r, configured: { dryRun: false, options } }
}
