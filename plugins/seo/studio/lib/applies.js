// Which document types a feature of the plugin covers ("Applies to"): one set of rules for the two lists the plugin
// has, SEO (`appliesTo`, options.seo) and share cards (`cardTypes`, options.og). Pure, and read by every feature on the
// server and in the Studio: the SEO analysis tab, panel and score, the `seo` field, the site audit, the sitemap, the
// meta route, the score validator, the card routes, previews, warming and the agent tools. The Studio can only load
// files of the studio folder, so what both sides share lives in studio/lib. In order:
//   1. Private types (`visibility: 'private'` without per-document visibility, every form) never: websites, search
//      engines and networks never see them. Nothing turns them on, not even the schema.
//   2. Code: the type's `options.seo` or `options.og`, deployed with the schema (false: off; true or an object: on).
//      Locked in the Studio.
//   3. The admin's list: the plugin option `{ on: [...], off: [...] }` (Settings › Modules & plugins › SEO › Configure,
//      the SEO page, seo_configure and seo_card_types). It holds only the types that differ from the default.
//   4. The default: on for types with a URL (a permalink pattern for the project or one of its sites, Settings ›
//      Languages & URLs), because those are the pages people find and share; off for the rest (the site settings
//      singleton, authors or categories without pages).

export const CHANGEFREQ = ['always', 'hourly', 'daily', 'weekly', 'monthly', 'yearly', 'never']

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const names = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))] : [])

/** Names of the types with a URL: a permalink pattern for the project or for one of its sites. */
export function routedTypes(settings) {
  const out = new Set()
  const add = (p) => { if (isObj(p)) for (const [k, v] of Object.entries(p)) if (v) out.add(k) }
  add(settings?.i18n?.permalinks)
  for (const s of Array.isArray(settings?.sites) ? settings.sites : []) add(s?.i18n?.permalinks)
  return out
}

// Types with per-document visibility have public documents: they are covered (their private documents are never read).
export const isPrivateType = (t) => (t?.visibility === 'private' && t?.perDocumentVisibility !== true) || !!t?.form
/** Document types people create (plugin types and objects are not listed). */
export const isDocumentType = (t) => !!t && t.type === 'document' && !t.plugin && typeof t.name === 'string'

/**
 * The applies-to functions of one feature. `option` is the plugin option with the list, `schemaOption` the key under
 * the type's `options`, `gets` ends the sentences ("Private types never get …", "Has a URL, so it gets …") and `tool`
 * is where agents find the list.
 */
function feature({ option, schemaOption, gets, tool }) {
  /** What each reason means, for the Studio and agents. */
  const REASONS = {
    private_type: `Private types never get ${gets.never}`,
    off_in_code: `Turned off in the schema (options.${schemaOption}: false)`,
    on_in_code: `Turned on in the schema (options.${schemaOption})`,
    turned_off: 'Turned off here',
    turned_on: 'Turned on here',
    has_url: `Has a URL, so it gets ${gets.url}`,
    no_url: 'No URL yet (Settings › Languages & URLs)',
    private_dataset: 'This dataset is private, so a network could not fetch a picture',
    not_a_document_type: 'Not a document type',
    unknown_type: 'Unknown type',
  }

  /** The admin's list from the plugin options: `{ on, off }` (each a list of type names). */
  const appliesOption = (options) => {
    const a = isObj(options?.[option]) ? options[option] : {}
    return { on: names(a.on), off: names(a.off) }
  }

  /**
   * Whether one type is covered, and why: `{ type, title, on, source, reason, locked, hasUrl }`. `source` is `private`,
   * `code`, `settings` or `default`; `locked` means the Studio cannot change it. What is not a document type is off
   * (`not_a_document_type`, `unknown_type`). `routed` (a Set) may be passed to avoid recomputing it per type.
   */
  const appliesTo = (typeDef, { options = {}, settings = {}, routed } = {}) => {
    if (!typeDef) return { type: null, title: '', on: false, source: 'default', reason: 'unknown_type', locked: true, hasUrl: false }
    const base = { type: typeDef.name, title: typeof typeDef.title === 'string' && typeDef.title ? typeDef.title : typeDef.name }
    if (!isDocumentType(typeDef)) return { ...base, on: false, source: 'default', reason: 'not_a_document_type', locked: true, hasUrl: false }
    const hasUrl = (routed ?? routedTypes(settings)).has(typeDef.name)
    const row = (on, source, reason) => ({ ...base, on, source, reason, locked: source === 'private' || source === 'code', hasUrl })
    if (isPrivateType(typeDef)) return row(false, 'private', 'private_type')
    const code = isObj(typeDef.options) ? typeDef.options[schemaOption] : undefined
    if (code === false) return row(false, 'code', 'off_in_code')
    if (code === true || isObj(code)) return row(true, 'code', 'on_in_code')
    const list = appliesOption(options)
    if (list.off.includes(typeDef.name)) return row(false, 'settings', 'turned_off')
    if (list.on.includes(typeDef.name)) return row(true, 'settings', 'turned_on')
    return row(hasUrl, 'default', hasUrl ? 'has_url' : 'no_url')
  }

  /** The applies-to list: one row per document type of the schema, in schema order. */
  const appliesRows = (types, { options = {}, settings = {} } = {}) => {
    const routed = routedTypes(settings)
    return (Array.isArray(types) ? types : []).filter(isDocumentType).map((t) => appliesTo(t, { options, settings, routed }))
  }

  /**
   * The plugin option after switching types on or off: `changes` is `{ [type]: true | false | null }` (null: back to
   * the default). Only types that differ from the default are stored. Throws `{ code, type }` (unknown_type,
   * private_type, type_locked) for the callers to turn into their own error.
   */
  const withTypes = (options, types, changes, { settings = {} } = {}) => {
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
        if (value === true) throw Object.assign(new Error(`"${name}" is a private type: private types never get ${gets.never}`), { code: 'private_type', type: name })
        continue
      }
      if (r.source === 'code') {
        if (value !== r.on) throw Object.assign(new Error(`The schema decides for "${name}" (options.${schemaOption}): change it in code and deploy`), { code: 'type_locked', type: name })
        continue
      }
      on.delete(name); off.delete(name)
      if (value === true && !routed.has(name)) on.add(name)
      if (value === false && routed.has(name)) off.add(name)
    }
    return { on: [...on].sort(), off: [...off].sort() }
  }

  /**
   * The plugin's `checkOptions` hook: types newly listed in the option that cannot be switched (unknown, private when
   * turned on, decided by the schema), so every write path refuses them like the `types` switch does.
   */
  const appliesToIssues = ({ options, previous, types, settings } = {}) => {
    const now = appliesOption(options ?? {})
    const was = appliesOption(previous ?? {})
    const changes = {}
    for (const t of now.on) if (!was.on.includes(t)) changes[t] = true
    for (const t of now.off) if (!was.off.includes(t)) changes[t] = false
    const issues = []
    for (const [name, value] of Object.entries(changes)) {
      try { withTypes(previous ?? {}, types ?? [], { [name]: value }, { settings: settings ?? {} }) } catch (e) {
        issues.push({ path: `${option}.${value ? 'on' : 'off'}`, message: e?.message ?? String(e), hint: e?.code === 'unknown_type' ? `Remove "${name}": ${tool} lists the document types` : e?.code === 'private_type' ? 'Private types never get them; remove it' : `The schema's options.${schemaOption} decides; change it in code` })
      }
    }
    return issues
  }

  return { REASONS, appliesOption, appliesTo, appliesRows, withTypes, appliesToIssues }
}

/** The types SEO applies to. */
export const seoApplies = feature({ option: 'appliesTo', schemaOption: 'seo', gets: { never: 'SEO', url: 'SEO' }, tool: 'seo_settings_check (types[])' })
/** The types that get a generated share card. */
export const cardApplies = feature({ option: 'cardTypes', schemaOption: 'og', gets: { never: 'share images', url: 'cards' }, tool: 'seo_card_templates (types[])' })
export const { REASONS, appliesOption, appliesRows, withTypes, appliesToIssues } = seoApplies
/** Whether SEO applies to one document type, and why; null for what is not a document type. */
export const appliesTo = (typeDef, options) => (isDocumentType(typeDef) ? seoApplies.appliesTo(typeDef, options) : null)

/**
 * The type's own sitemap rule from code (`options.seo.sitemap`): false (its pages stay out of the sitemap), an object
 * with `priority` and `changefreq`, or null when the code says nothing.
 */
export function codeSitemap(typeDef) {
  const code = isObj(typeDef?.options) ? typeDef.options.seo : undefined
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
    if (value && isPrivateType(type)) add('', 'Private types never get SEO: remove options.seo, or set it to false')
    return issues
  }
  if (!isObj(value)) { add('', 'options.seo is true, false or { sitemap }'); return issues }
  if (isPrivateType(type)) add('', 'Private types never get SEO: remove options.seo, or set it to false')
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
