// Which document types get a generated share card ("Applies to"). Pure, shared by the server
// (cards/config.js: the card and info routes, previews, warming, seo_card_templates, seo_card_types) and the Studio (the
// "Share image" tab, the Types and templates list, Settings › Modules & plugins › SEO › Configure). In order:
//   1. Private types (`visibility: 'private'` without per-document visibility, every form) never: their documents are never public. Not even the schema
//      turns them on (options.og on a private type fails the deploy).
//   2. Code: the type's `options.og` (false: off; true or an object: on), deployed with the schema. Locked in the Studio.
//   3. The Studio's list: the plugin option `cardTypes: { on: [...], off: [...] }`.
//   4. The default: on for types with a URL (a permalink pattern for the project or one of its sites), because only
//      pages get shared; off for the rest (the site settings singleton, authors or categories without pages).

export const OG_TYPE_OPTION = 'og'

/** What each reason means, for the Studio and agents. */
export const REASONS = {
  private_type: 'Private types never get share images',
  off_in_code: 'Turned off in the schema (options.og: false)',
  on_in_code: 'Turned on in the schema (options.og)',
  turned_off: 'Turned off here',
  turned_on: 'Turned on here',
  has_url: 'Has a URL, so it gets cards',
  no_url: 'No URL yet (Settings › Languages & URLs)',
  not_a_document_type: 'Not a document type',
  unknown_type: 'Unknown type',
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const names = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()))] : [])

/** The Studio's list from the plugin options: `{ on, off }` (each a list of type names). */
export function appliesOption(options) {
  const a = isObj(options?.cardTypes) ? options.cardTypes : {}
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

// Types with per-document visibility have public documents: they get cards (their private documents are never read).
export const isPrivateType = (t) => (t?.visibility === 'private' && t?.perDocumentVisibility !== true) || !!t?.form
export const isDocumentType = (t) => !!t && t.type === 'document' && !t.plugin && typeof t.name === 'string'

/**
 * Whether one type gets cards, and why: `{ type, title, on, source, reason, locked, hasUrl }`. `source` is `private`,
 * `code`, `settings` or `default`; `locked` means the Studio cannot change it. Not a document type: `on: false`,
 * reason `not_a_document_type`.
 */
export function appliesTo(typeDef, { options = {}, settings = {}, routed } = {}) {
  if (!typeDef) return { type: null, title: '', on: false, source: 'default', reason: 'unknown_type', locked: true, hasUrl: false }
  const base = { type: typeDef.name, title: typeof typeDef.title === 'string' && typeDef.title ? typeDef.title : typeDef.name }
  if (!isDocumentType(typeDef)) return { ...base, on: false, source: 'default', reason: 'not_a_document_type', locked: true, hasUrl: false }
  const hasUrl = (routed ?? routedTypes(settings)).has(typeDef.name)
  if (isPrivateType(typeDef)) return { ...base, on: false, source: 'private', reason: 'private_type', locked: true, hasUrl }
  const code = isObj(typeDef.options) ? typeDef.options[OG_TYPE_OPTION] : undefined
  if (code === false) return { ...base, on: false, source: 'code', reason: 'off_in_code', locked: true, hasUrl }
  if (code !== undefined && code !== null) return { ...base, on: true, source: 'code', reason: 'on_in_code', locked: true, hasUrl }
  const list = appliesOption(options)
  if (list.off.includes(typeDef.name)) return { ...base, on: false, source: 'settings', reason: 'turned_off', locked: false, hasUrl }
  if (list.on.includes(typeDef.name)) return { ...base, on: true, source: 'settings', reason: 'turned_on', locked: false, hasUrl }
  return { ...base, on: hasUrl, source: 'default', reason: hasUrl ? 'has_url' : 'no_url', locked: false, hasUrl }
}

/** The applies-to list: one row per document type of the schema, in schema order. */
export function appliesRows(types, { options = {}, settings = {} } = {}) {
  const routed = routedTypes(settings)
  return (Array.isArray(types) ? types : []).filter(isDocumentType).map((t) => appliesTo(t, { options, settings, routed }))
}

/**
 * The plugin option after switching types on or off: `changes` is `{ [type]: true | false | null }` (null: back to the
 * default). Only types that differ from the default are stored. Throws `{ code, type }` (unknown_type, private_type,
 * type_locked) for the callers to turn into their own error.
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
      if (value === true) throw Object.assign(new Error(`"${name}" is a private type: private types never get share images`), { code: 'private_type', type: name })
      continue
    }
    if (r.source === 'code') {
      if (value !== r.on) throw Object.assign(new Error(`The schema decides for "${name}" (options.og): change it in code and deploy`), { code: 'type_locked', type: name })
      continue
    }
    on.delete(name); off.delete(name)
    if (value === true && !routed.has(name)) on.add(name)
    if (value === false && routed.has(name)) off.add(name)
  }
  return { on: [...on].sort(), off: [...off].sort() }
}

/**
 * 0.121 (DUP-9): the plugin's `checkOptions` hook: types newly listed in `cardTypes` that cannot be switched (unknown,
 * private when turned on, decided by the schema), so every write path refuses them like the `types` switch does.
 */
export function appliesToIssues({ options, previous, types, settings } = {}, { optionName = 'og', tool = 'seo_card_templates (types[])' } = {}) {
  const now = appliesOption(options ?? {})
  const was = appliesOption(previous ?? {})
  const changes = {}
  for (const t of now.on) if (!was.on.includes(t)) changes[t] = true
  for (const t of now.off) if (!was.off.includes(t)) changes[t] = false
  const issues = []
  for (const [name, value] of Object.entries(changes)) {
    try { withTypes(previous ?? {}, types ?? [], { [name]: value }, { settings: settings ?? {} }) } catch (e) {
      issues.push({ path: `cardTypes.${value ? 'on' : 'off'}`, message: e?.message ?? String(e), hint: e?.code === 'unknown_type' ? `Remove "${name}": ${tool} lists the document types` : e?.code === 'private_type' ? 'Private types never get them; remove it' : `The schema's options.${optionName} decides; change it in code` })
    }
  }
  return issues
}
