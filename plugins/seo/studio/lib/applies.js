// Which document types the SEO features apply to ("Applies to"). One answer, pure, read by every
// feature on the server and in the Studio: the SEO analysis tab, panel and score, the `seo` field, the site audit, the
// sitemap, the meta route, the score validator and the agent tools. In order:
//   1. Private types (`visibility: 'private'`: the handbook, every form) never: websites and search engines never see
//      them. Nothing turns them on, not even the schema.
//   2. Code: the type's `options.seo`, deployed with the schema (false: off; true or an object: on). Locked in the admin.
//   3. The admin's list: the plugin option `appliesTo: { on: [...], off: [...] }` (Settings › Modules & plugins › SEO › Configure › Content types, the SEO
//      page's Content types tab, seo_configure). It holds only the types that differ from the default.
//   4. The default: on for types with a URL (a permalink pattern for the project or one of its sites, Settings ›
//      Languages & URLs), because those are the pages search engines find; off for the rest (the site settings
//      singleton, authors or categories without pages).

export const SEO_TYPE_OPTION = 'seo'
export const CHANGEFREQ = ['always', 'hourly', 'daily', 'weekly', 'monthly', 'yearly', 'never']

/** What each reason means, for the Studio and agents. */
export const REASONS = {
  private_type: 'Private types never get SEO',
  off_in_code: 'Turned off in the schema (options.seo: false)',
  on_in_code: 'Turned on in the schema (options.seo)',
  turned_off: 'Turned off here',
  turned_on: 'Turned on here',
  has_url: 'Has a URL, so it gets SEO',
  no_url: 'No URL yet (Settings › Languages & URLs)',
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const names = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))] : [])

/** The admin's list from the plugin options: `{ on, off }` (each a list of type names). */
export function appliesOption(options) {
  const a = isObj(options?.appliesTo) ? options.appliesTo : {}
  return { on: names(a.on), off: names(a.off) }
}

/** Names of the types with a URL: a permalink pattern for the project or for one of its sites. */
export function routedTypes(settings) {
  const out = new Set()
  const add = (p) => { if (isObj(p)) for (const [k, v] of Object.entries(p)) if (v) out.add(k) }
  add(settings?.i18n?.permalinks)
  for (const s of Array.isArray(settings?.sites) ? settings.sites : []) add(s?.i18n?.permalinks)
  return out
}

// Types with per-document visibility have public documents: SEO applies to them (their private documents are never read).
const isPrivate = (t) => (t?.visibility === 'private' && t?.perDocumentVisibility !== true) || !!t?.form
/** Document types people create (plugin types and objects are not listed). */
export const isDocumentType = (t) => !!t && t.type === 'document' && !t.plugin && typeof t.name === 'string'

/**
 * Whether SEO applies to one document type, and why: `{ type, title, on, source, reason, locked }`. `source` is
 * `private`, `code`, `settings` or `default`; `locked` means the admin cannot change it (private or code). Null for
 * what is not a document type. `routed` (a Set) may be passed to avoid recomputing it per type.
 */
export function appliesTo(typeDef, { options = {}, settings = {}, routed } = {}) {
  if (!isDocumentType(typeDef)) return null
  const base = { type: typeDef.name, title: typeof typeDef.title === 'string' && typeDef.title ? typeDef.title : typeDef.name }
  if (isPrivate(typeDef)) return { ...base, on: false, source: 'private', reason: 'private_type', locked: true }
  const code = isObj(typeDef.options) ? typeDef.options[SEO_TYPE_OPTION] : undefined
  if (code === false) return { ...base, on: false, source: 'code', reason: 'off_in_code', locked: true }
  if (code === true || isObj(code)) return { ...base, on: true, source: 'code', reason: 'on_in_code', locked: true }
  const list = appliesOption(options)
  if (list.off.includes(typeDef.name)) return { ...base, on: false, source: 'settings', reason: 'turned_off', locked: false }
  if (list.on.includes(typeDef.name)) return { ...base, on: true, source: 'settings', reason: 'turned_on', locked: false }
  const hasUrl = (routed ?? routedTypes(settings)).has(typeDef.name)
  return { ...base, on: hasUrl, source: 'default', reason: hasUrl ? 'has_url' : 'no_url', locked: false, hasUrl }
}

/** The applies-to list: one row per document type of the schema, in schema order. */
export function appliesRows(types, { options = {}, settings = {} } = {}) {
  const routed = routedTypes(settings)
  return (Array.isArray(types) ? types : []).map((t) => {
    const r = appliesTo(t, { options, settings, routed })
    return r ? { ...r, hasUrl: routed.has(t.name) } : null
  }).filter(Boolean)
}

/**
 * The plugin option after switching types on or off: `changes` is `{ [type]: true | false | null }` (null: back to the
 * default). Only types that differ from the default are stored. Throws `{ code, type }` for a private type, a type
 * the schema decides, or an unknown one (the callers turn it into their own error).
 */
export function withTypes(options, types, changes, { settings = {} } = {}) {
  const cur = appliesOption(options)
  const on = new Set(cur.on)
  const off = new Set(cur.off)
  const routed = routedTypes(settings)
  for (const [name, value] of Object.entries(isObj(changes) ? changes : {})) {
    const t = (types ?? []).find((x) => isDocumentType(x) && x.name === name)
    if (!t) throw Object.assign(new Error(`Unknown document type "${name}"`), { code: 'unknown_type', type: name })
    const r = appliesTo(t, { options, settings, routed })
    if (value === null || value === undefined) { on.delete(name); off.delete(name); continue } // back to the default (and out of the list)
    if (r.source === 'private') {
      if (value === true) throw Object.assign(new Error(`"${name}" is a private type: private types never get SEO`), { code: 'private_type', type: name })
      continue
    }
    if (r.source === 'code') {
      if (value !== r.on) throw Object.assign(new Error(`The schema decides for "${name}" (options.seo): change it in code and deploy`), { code: 'type_locked', type: name })
      continue
    }
    on.delete(name); off.delete(name)
    const byDefault = routed.has(name)
    if (value === true && !byDefault) on.add(name)
    if (value === false && byDefault) off.add(name)
  }
  return { on: [...on].sort(), off: [...off].sort() }
}

/**
 * The type's own sitemap rule from code (`options.seo.sitemap`): false (its pages stay out of the sitemap), an object
 * with `priority` and `changefreq`, or null when the code says nothing.
 */
export function codeSitemap(typeDef) {
  const code = isObj(typeDef?.options) ? typeDef.options[SEO_TYPE_OPTION] : undefined
  if (!isObj(code) || code.sitemap === undefined || code.sitemap === true) return null
  if (code.sitemap === false) return false
  if (!isObj(code.sitemap)) return null
  return { ...(typeof code.sitemap.priority === 'number' ? { priority: code.sitemap.priority } : {}), ...(CHANGEFREQ.includes(code.sitemap.changefreq) ? { changefreq: code.sitemap.changefreq } : {}) }
}

/**
 * The `typeOptions.seo` check (schema meta-validation, at schema save and deploy): `options.seo` is a boolean or
 * `{ sitemap: false | { priority, changefreq } }`, on document types only, and never on a private type.
 */
export function checkSeoTypeOption(value, { type } = {}) {
  const issues = []
  const add = (path, message) => issues.push({ path, message })
  if (type?.type !== 'document' && value !== false) add('', 'options.seo applies to document types only')
  if (typeof value === 'boolean') {
    if (value && isPrivate(type)) add('', 'Private types never get SEO: remove options.seo, or set it to false')
    return issues
  }
  if (!isObj(value)) { add('', 'options.seo is true, false or { sitemap }'); return issues }
  if (isPrivate(type)) add('', 'Private types never get SEO: remove options.seo, or set it to false')
  for (const k of Object.keys(value)) if (k !== 'sitemap') add(k, `Unknown key "${k}". options.seo takes { sitemap: false | { priority, changefreq } }`)
  const sm = value.sitemap
  if (sm !== undefined && typeof sm !== 'boolean') {
    if (!isObj(sm)) add('sitemap', 'sitemap is false (the type\'s pages stay out of the sitemap) or { priority, changefreq }')
    else {
      for (const k of Object.keys(sm)) if (k !== 'priority' && k !== 'changefreq') add(`sitemap.${k}`, `Unknown key "${k}": use priority or changefreq`)
      if (sm.priority !== undefined && (typeof sm.priority !== 'number' || sm.priority < 0 || sm.priority > 1)) add('sitemap.priority', 'Priority is a number from 0 to 1')
      if (sm.changefreq !== undefined && !CHANGEFREQ.includes(sm.changefreq)) add('sitemap.changefreq', `changefreq is one of ${CHANGEFREQ.join(', ')}`)
    }
  }
  return issues
}

/**
 * 0.121 (DUP-9): the plugin's `checkOptions` hook: types newly listed in `appliesTo` that cannot be switched (unknown,
 * private when turned on, decided by the schema), so every write path refuses them like the `types` switch does.
 */
export function appliesToIssues({ options, previous, types, settings } = {}, { optionName = 'seo', tool = 'seo_settings_check (types[])' } = {}) {
  const now = appliesOption(options ?? {})
  const was = appliesOption(previous ?? {})
  const changes = {}
  for (const t of now.on) if (!was.on.includes(t)) changes[t] = true
  for (const t of now.off) if (!was.off.includes(t)) changes[t] = false
  const issues = []
  for (const [name, value] of Object.entries(changes)) {
    try { withTypes(previous ?? {}, types ?? [], { [name]: value }, { settings: settings ?? {} }) } catch (e) {
      issues.push({ path: `appliesTo.${value ? 'on' : 'off'}`, message: e?.message ?? String(e), hint: e?.code === 'unknown_type' ? `Remove "${name}": ${tool} lists the document types` : e?.code === 'private_type' ? 'Private types never get them; remove it' : `The schema's options.${optionName} decides; change it in code` })
    }
  }
  return issues
}
