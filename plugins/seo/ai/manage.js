// Managing the site llms.txt: read the configuration, change it (with a dry run that shows the change of the generated
// files), keep the last saved configurations to restore, exclude a document, and check what the website serves.
// Routes (routes.js) and MCP tools (tools.js) call these with the caller's plugin context.
import { SeoError } from '../server/error.js'
import { siteOf } from './engine.js'
import { buildFull, buildLlms, effectiveBlocks, headerFor, projectEnv, seoSite, withOptions } from './llms.js'
import { BLOCK_TYPES, COMBINE, LANGUAGE_LABELS, LLMS_KEYS, MODES, PREAMBLES, SITE_KEYS, applyPatch, configOf, headerOf, mergeConfig, normalizeBlocks, setValues, validateLlmsConfig } from '../studio/ai/lib/llmsconfig.js'
import { PLACEHOLDERS } from '../studio/ai/lib/llms.js'
import { diffLines, unifiedDiff } from '../studio/ai/lib/diff.js'
import { isObj } from '../studio/ai/lib/text.js'

const HISTORY_KEY = 'llms-history'
export const HISTORY_MAX = 20
const HISTORY_BYTES = 240 * 1024

// ------------------------------------------------------------------------------------------------ read

/**
 * The llms.txt configuration as stored (`config`: the plugin options it is made of), what is in effect for a site and
 * language (mode, blocks with the defaults when none are configured, header), the block types and placeholders an
 * editor can use, the project's sites and languages, the history and whether the caller may change it.
 */
export async function getConfig(ctx, ref = {}) {
  const site = siteOf(ctx, ref)
  const config = configOf(ctx.options ?? {})
  // TES-702: what an empty H1 or summary falls back to (the SEO site defaults, then the site name).
  const fallback = headerFor(site, configOf({}), seoSite(ctx, site))
  const eff = effectiveBlocks(ctx, site)
  const sites = (ctx.project.settings?.sites ?? []).filter(isObj).map((s) => {
    const x = siteOf(ctx, { site: s.id })
    return { id: s.id, name: s.name ?? s.id, url: x.baseUrl || null, languages: x.languages, defaultLanguage: x.defaultLanguage }
  })
  return {
    site: site.id, lang: site.lang, languages: site.languages, defaultLanguage: site.defaultLanguage, sites, routedTypes: site.routedTypes,
    config, mode: eff.mode, defaults: eff.defaults, blocks: eff.blocks,
    header: { ...headerOf(config, { site: site.id, lang: site.lang, defaultLang: site.defaultLanguage }), defaultTitle: fallback.title, defaultSummary: fallback.summary },
    choices: { modes: MODES, combine: COMBINE, languageLabels: LANGUAGE_LABELS, fullPreamble: PREAMBLES, blockTypes: BLOCK_TYPES, placeholders: PLACEHOLDERS },
    history: historyList(ctx),
    canEdit: typeof ctx.can === 'function' ? ctx.can('admin') : false,
  }
}

// ------------------------------------------------------------------------------------------------ change

/**
 * The plugin options after a change. `change` has any of:
 * - `options`: llms option keys to replace (`blocks`, `llmsMode`, `entries`, `variants`, `combine`, `llmsFull`, …) and
 *   `sites` entries ({ site, llmsSiteName?, summary?, notes?, customMarkdown? }) to merge per site;
 * - `header`: `{ site?, lang?, title?, summary?, notes? }` for one site and language (stored where the editor stores it:
 *   the site's default language in the perSite options, other languages in `variants`);
 * - `custom`: `{ site?, lang?, markdown }`, the fully custom text of one site and language.
 */
export function nextOptions(ctx, change = {}) {
  if (!isObj(change)) throw new SeoError(400, 'bad_request', 'Pass { options?, header?, custom? }', 'e.g. { "options": { "llmsMode": "blocks" } }')
  const unknown = isObj(change.options) ? Object.keys(change.options).filter((k) => k !== 'sites' && !LLMS_KEYS.includes(k)) : []
  if (unknown.length) throw new SeoError(422, 'seo_invalid_config', `Not llms.txt options: ${unknown.join(', ')}`, `Change these under Settings › Modules & plugins › AI visibility › Configure; llms.txt options are ${LLMS_KEYS.join(', ')} and sites`)
  let cfg = configOf(ctx.options ?? {})
  const siteCount = (ctx.project.settings?.sites ?? []).length
  for (const [what, values] of [['header', isObj(change.header) ? { llmsSiteName: change.header.title, summary: change.header.summary, notes: change.header.notes } : null], ['custom', isObj(change.custom) ? { customMarkdown: change.custom.markdown } : null]]) {
    if (!values) continue
    const ref = change[what]
    const site = siteOf(ctx, { site: ref.site, lang: ref.lang })
    if (ref.lang && site.languages.length && !site.languages.includes(ref.lang)) throw new SeoError(422, 'seo_invalid_config', `Unknown language "${ref.lang}"`, `Languages of this site: ${site.languages.join(', ')}`)
    const set = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v ?? '']))
    cfg = setValues(cfg, { site: site.id, lang: ref.lang || site.defaultLanguage, defaultLang: site.defaultLanguage, siteCount }, set)
  }
  if (isObj(change.options)) {
    const patch = { ...change.options }
    if (Array.isArray(patch.blocks)) patch.blocks = normalizeBlocks(patch.blocks)
    cfg = applyPatch(cfg, patch)
  }
  // Every llms key and per-site value as it should be: absent ones are cleared (null), other options stay.
  const full = {}
  for (const k of LLMS_KEYS) full[k] = cfg[k] === undefined ? null : cfg[k]
  const ids = new Set([...(Array.isArray(ctx.options?.sites) ? ctx.options.sites : []), ...(cfg.sites ?? [])].map((e) => e?.site).filter(Boolean))
  full.sites = [...ids].map((site) => {
    const e = (cfg.sites ?? []).find((x) => x.site === site) ?? {}
    return Object.fromEntries([['site', site], ...SITE_KEYS.map((k) => [k, e[k] ?? null])])
  })
  return mergeConfig(ctx.options ?? {}, full)
}

/** The option values to save with ctx.configure: every llms key and the merged per-site entries. */
function saveable(options) {
  const out = {}
  for (const k of LLMS_KEYS) out[k] = options[k] === undefined ? null : options[k]
  if (Array.isArray(options.sites)) out.sites = options.sites
  return out
}

/** Render before and after: the llms.txt diff and the llms-full.txt size change. */
async function compare(ctx, after, ref) {
  const nextCtx = withOptions(ctx, after)
  const [a, b] = await Promise.all([buildLlms(ctx, ref, { force: true }), buildLlms(nextCtx, ref, { force: true })])
  const d = diffLines(a.text, b.text)
  const full = (ctx.options?.llmsFull === true || after.llmsFull === true) ? await Promise.all([
    ctx.options?.llmsFull === true ? buildFull(ctx, ref) : null,
    after.llmsFull === true ? buildFull(nextCtx, ref) : null,
  ]) : null
  const fullOf = (f) => (f ? { bytes: f.bytes, included: f.included, omitted: f.omitted, pages: f.pages.filter((p) => p.status === 'included').map((p) => p.id) } : null)
  let fullChange = null
  if (full) {
    const [x, y] = full.map(fullOf)
    fullChange = { before: x, after: y, added: y ? y.pages.filter((p) => !(x?.pages ?? []).includes(p)) : [], removed: x ? x.pages.filter((p) => !(y?.pages ?? []).includes(p)) : [] }
  }
  return {
    changed: a.text !== b.text, before: a.text, after: b.text, added: d.added, removed: d.removed, diff: unifiedDiff(d),
    issues: b.issues, full: fullChange, llmsTxt: after.llmsTxt !== false,
  }
}

/**
 * Change the llms.txt configuration. With `dryRun` nothing is saved: the answer shows the generated llms.txt before
 * and after (and the llms-full.txt change) and the problems. Saving needs `admin` (ctx.configure), validates against
 * the options schema and records the new configuration in the history.
 */
export async function updateConfig(ctx, change = {}, ref = {}) {
  const after = nextOptions(ctx, change)
  const issues = validateLlmsConfig(configOf(after), projectEnv(ctx))
  const errors = issues.filter((i) => i.level === 'error')
  const result = await compare(ctx, after, ref).catch((e) => { if (e instanceof SeoError) return { error: { code: e.code, message: e.message, hint: e.hint } }; throw e })
  if (change.dryRun === true) return { dryRun: true, saved: false, valid: !errors.length, configIssues: issues, ...result }
  if (errors.length) throw new SeoError(422, 'seo_invalid_config', `The llms.txt configuration has ${errors.length} problem${errors.length === 1 ? '' : 's'}: ${errors.slice(0, 3).map((e) => `${e.path}: ${e.message}`).join('; ')}`, 'Run it with dryRun: true to see every problem; fix them and save again')
  if (typeof ctx.can === 'function' && !ctx.can('admin')) throw new SeoError(403, 'forbidden', 'Changing llms.txt needs the admin permission', 'Ask a project admin, or preview the change with dryRun: true')
  const before = configOf(ctx.options ?? {})
  ctx.configure({ options: saveable(after) })
  const entry = recordHistory(ctx, configOf(after), { note: typeof change.note === 'string' ? change.note.slice(0, 200) : undefined, previous: before })
  return { dryRun: false, saved: true, valid: true, configIssues: issues, historyId: entry?.id ?? null, ...result }
}

// ------------------------------------------------------------------------------------------------ history

/** The saved configurations, newest first: `{ id, at, actor, note, summary }` (the config itself with historyEntry). */
export function historyList(ctx) {
  const list = readHistory(ctx)
  return list.map((e) => ({ id: e.id, at: e.at, actor: e.actor, note: e.note ?? null, summary: summarize(e.config) }))
}

const readHistory = (ctx) => { try { const v = ctx.store?.get(HISTORY_KEY); return Array.isArray(v) ? v : [] } catch { return [] } }

function summarize(config = {}) {
  const blocks = Array.isArray(config.blocks) ? config.blocks : []
  return { mode: config.llmsMode ?? 'generated', blocks: blocks.length, sections: blocks.filter((b) => BLOCK_TYPES[b?._type]?.section).length, entries: (config.entries ?? []).length, llmsFull: config.llmsFull === true }
}

/**
 * Record a saved configuration (the last HISTORY_MAX, within the store's size limit). The first save also records the
 * configuration it replaced, so it can be restored.
 */
export function recordHistory(ctx, config, { note, previous } = {}) {
  if (!ctx.store) return null
  let list = readHistory(ctx)
  const at = new Date().toISOString()
  const actor = ctx.actor?.label ?? ctx.actor?.id ?? null
  const id = () => `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  if (!list.length && previous && JSON.stringify(previous) !== JSON.stringify(config)) list.push({ id: id(), at, actor: null, note: 'Before the first change in the editor', config: previous })
  const entry = { id: id(), at, actor, ...(note ? { note } : {}), config }
  list = [entry, ...list].slice(0, HISTORY_MAX)
  while (list.length > 1 && Buffer.byteLength(JSON.stringify(list)) > HISTORY_BYTES) list.pop()
  ctx.store.set(HISTORY_KEY, list)
  return entry
}

/** One saved configuration by id. */
export function historyEntry(ctx, id) {
  const e = readHistory(ctx).find((x) => x.id === id)
  if (!e) throw new SeoError(404, 'seo_history_not_found', `No saved llms.txt configuration ${id}`, 'List them with GET /plugins/seo/:pid/llms/history (or seo_llms_txt with view "config")')
  return e
}

/** Restore a saved configuration (dry run first: the same answer as updateConfig). */
export function restoreConfig(ctx, id, { dryRun = false } = {}, ref = {}) {
  const e = historyEntry(ctx, id)
  // Every llms key and per-site value is replaced: keys the entry lacks are cleared.
  const options = {}
  for (const k of LLMS_KEYS) options[k] = e.config[k] === undefined ? null : e.config[k]
  const siteIds = (ctx.project.settings?.sites ?? []).map((s) => s?.id).filter(Boolean)
  options.sites = siteIds.map((site) => {
    const saved = (e.config.sites ?? []).find((x) => x.site === site) ?? {}
    return Object.fromEntries([['site', site], ...SITE_KEYS.map((k) => [k, saved[k] ?? null])])
  })
  return updateConfig(ctx, { options, dryRun, note: `Restored the configuration of ${e.at}` }, ref)
}

// ------------------------------------------------------------------------------------------------ per-document exclusion

/**
 * Leave a document out of llms.txt (or include it again): sets `geo.exclude` on the document through the content API,
 * as the caller. The change goes to the draft; when the caller may publish and the document had no other unpublished
 * changes, it is published at once (`mode: "published"`), otherwise it waits in the draft (`mode: "draft"`).
 */
export function setExcluded(ctx, { id, exclude = true } = {}) {
  if (!ctx.content) throw new SeoError(400, 'seo_no_dataset', 'This call needs a dataset', 'Pass ?dataset= or use the project default dataset')
  const base = String(id ?? '').replace(/^drafts\./, '')
  if (!base) throw new SeoError(400, 'bad_request', 'Pass the document id', 'e.g. { "id": "post-hello", "exclude": true }')
  const published = ctx.content.getDocument(base)
  const draft = ctx.content.getDocument(`drafts.${base}`)
  if (!published && !draft) throw new SeoError(404, 'not_found', `Document ${base} not found`, 'Check the id (find it with query or search_documents)')
  const patch = exclude ? { set: { 'geo.exclude': true } } : { unset: ['geo.exclude'] }
  const canPublish = typeof ctx.can === 'function' && ctx.can('content:publish')
  const publish = !!published && !draft && canPublish
  const actions = [{ actionType: 'edit', id: base, patch }, ...(publish ? [{ actionType: 'publish', id: base }] : [])]
  ctx.content.actions(actions)
  return {
    id: base, exclude: !!exclude, mode: publish ? 'published' : 'draft',
    message: publish ? `${exclude ? 'Left out of' : 'Listed in'} llms.txt from now on.` : `Saved in the draft of ${base}; publish it to ${exclude ? 'leave it out of' : 'list it in'} llms.txt.`,
    ...(publish ? {} : { hint: draft ? 'The document already had unpublished changes, so they were not published for you' : 'You may not publish: ask an editor to publish the draft' }),
  }
}
