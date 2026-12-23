// What a type's card is made of, and where each part comes from. Code (the type's `options.og`, deployed with the
// schema, and the template's own theme) wins over the Studio settings (the plugin's options), which win over the
// defaults. Every value carries its source, so the Studio can lock what the code owns and agents can explain it.
import { createHash } from 'node:crypto'
import { OG_SIZE, OG_THEME_KEYS, checkOgTypeOptions } from '../../../sdk/og.js'
import { BUILTIN_TEMPLATES } from './templates.js'
import { cardApplies, isPrivateType } from '../studio/lib/applies.js'

/** Bump when the renderer's output changes for the same template and data: every cached card renders again. */
export const RENDER_VERSION = '1'

/** The theme when nothing sets a token. */
export const DEFAULT_THEME = {
  background: '#ffffff', text: '#111827', muted: '#4b5563', accent: '#2b3fd8', fallbackBackground: '#e5e7eb',
  headingFont: 'Inter', bodyFont: 'Inter', logo: '', fallbackImage: '',
}
const IMAGE_TOKENS = new Set(['logo', 'fallbackImage'])
/** The Studio's names of the theme options (the plugin's options; perSite). */
export const THEME_OPTION = { background: 'background', text: 'text', muted: 'muted', accent: 'accent', fallbackBackground: 'fallbackBackground', headingFont: 'headingFont', bodyFont: 'bodyFont', logo: 'logo', fallbackImage: 'fallbackImage' }

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const MAIN_IMAGES = ['mainImage', 'image', 'cover', 'heroImage', 'featuredImage']
const SUBTITLE_FIELDS = ['excerpt', 'description', 'summary', 'subtitle', 'intro', 'lead']


export const hash = (v, n = 16) => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex').slice(0, n)

/** An image option or token as an asset id (`image-…`), or ''. */
export function assetIdOf(v) {
  if (typeof v === 'string') return /^(image|file)-/.test(v) ? v : ''
  if (isObj(v)) {
    if (isObj(v.asset) && typeof v.asset._ref === 'string') return v.asset._ref
    if (typeof v._ref === 'string') return v._ref
    if (typeof v._id === 'string') return v._id
  }
  return ''
}

// ------------------------------------------------------------------ schema: options.og on types

const ogOf = (t) => (isObj(t?.options) ? t.options.og : undefined)
const inlineTemplate = (og) => (isObj(og) && isObj(og.template) ? og.template : null)

/** The templates the schema defines inline (`options.og.template` objects), by name. */
export function codeTemplates(types) {
  const out = new Map()
  for (const t of types ?? []) {
    const tpl = inlineTemplate(ogOf(t))
    if (tpl && typeof tpl.name === 'string' && !out.has(tpl.name)) out.set(tpl.name, { def: tpl, type: t.name })
  }
  return out
}

/** The `typeOptions.og` check (schema meta-validation): shape, expressions, template names and conflicts. */
export function checkTypeOption(value, { type, types, checkExpression }) {
  const issues = checkOgTypeOptions(value, { checkExpression })
  if (type?.type !== 'document' && value !== false) issues.push({ path: '', message: 'options.og applies to document types only' })
  // Private types never get share images, so the schema cannot turn them on either.
  if (isPrivateType(type) && value !== false && value !== undefined && value !== null) issues.push({ path: '', message: 'Private types never get share images: remove options.og, or set it to false' })
  if (!isObj(value)) return issues
  const t = value.template
  if (typeof t === 'string' && !BUILTIN_TEMPLATES[t] && !codeTemplates(types).has(t)) {
    issues.push({ path: 'template', message: `Unknown template "${t}". Built in: ${Object.keys(BUILTIN_TEMPLATES).join(', ')}; or pass defineOgTemplate(...) from separe/og` })
  }
  if (isObj(t) && typeof t.name === 'string') {
    if (BUILTIN_TEMPLATES[t.name]) issues.push({ path: 'template.name', message: `"${t.name}" is a built-in template; give yours another name` })
    const first = (types ?? []).find((x) => inlineTemplate(ogOf(x))?.name === t.name)
    const a = JSON.stringify(inlineTemplate(ogOf(first)))
    if (first && first.name !== type.name && a !== JSON.stringify(t)) issues.push({ path: 'template.name', message: `Type ${first.name} defines another template named "${t.name}"; share one defineOgTemplate() object or rename one` })
  }
  return issues
}

// ------------------------------------------------------------------ per type

/** Every template this project can use: the built-ins and the schema's own, with their source and version. */
export function allTemplates(types) {
  const out = []
  for (const [name, def] of Object.entries(BUILTIN_TEMPLATES)) out.push({ name, title: def.title ?? name, description: def.description ?? '', source: 'builtin', def, version: templateVersion(def) })
  for (const [name, { def, type }] of codeTemplates(types)) out.push({ name, title: def.title ?? name, description: def.description ?? '', source: 'code', type, def, version: templateVersion(def) })
  return out
}

export const templateVersion = (def) => hash({ r: RENDER_VERSION, def }, 12)

const stringOpt = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '')

/**
 * The card configuration of a document type: whether it gets cards (and why: the applies-to list, ../studio/lib/applies.js),
 * the template, the expressions that fill it and `prefer`. `typeDef` is the expanded type (ctx.schema.type), `types`
 * every type.
 */
export function typeConfig({ typeDef, types, options = {}, settings = {} }) {
  const a = cardApplies.appliesTo(typeDef, { options, settings })
  if (!typeDef) return { type: null, covered: false, reason: a.reason, source: a.source, locked: true }
  const name = typeDef.name
  const og = ogOf(typeDef)
  const base = { type: name, title: a.title || name, hasUrl: a.hasUrl, locked: a.locked }
  if (a.reason === 'not_a_document_type' || a.source === 'private' || og === false) return { ...base, covered: false, reason: a.reason, source: a.source }
  const covered = a.on
  const reason = a.reason
  const o = isObj(og) ? og : {}
  const rows = Array.isArray(options.typeTemplates) ? options.typeTemplates.filter(isObj) : []
  const row = rows.find((r) => r.type === name)
  const templates = allTemplates(types)
  const byName = (n) => templates.find((t) => t.name === n)
  let template
  // A template somebody named and nobody defines: the card is drawn with the next one in line, and everything that
  // shows the type says so (the Share images page and tab, seo_card_templates, seo_card_preview).
  const missing = (name, where, path) => ({ code: 'unknown_template', template: name, path, message: `${where} names the template "${name}", which does not exist`, hint: `Templates: ${templates.map((t) => t.name).join(', ')}` })
  const problem = typeof o.template === 'string' ? (byName(o.template) ? null : missing(o.template, `The schema (options.og.template of ${name})`, 'options.og.template'))
    : isObj(o.template) ? null
      : stringOpt(row?.template) ? (byName(row.template) ? null : missing(row.template, `The setting for ${base.title}`, 'typeTemplates'))
        : stringOpt(options.template) && !byName(options.template) ? missing(options.template, 'The default template', 'template') : null
  if (isObj(o.template)) template = { ...byName(o.template.name), source: 'type' }
  else if (typeof o.template === 'string' && byName(o.template)) template = { ...byName(o.template), source: 'type' }
  else if (stringOpt(row?.template) && byName(row.template)) template = { ...byName(row.template), source: 'settings' }
  else if (stringOpt(options.template) && byName(options.template)) template = { ...byName(options.template), source: 'settings' }
  else template = { ...byName('standard'), source: 'default' }
  return {
    ...base, covered, reason, source: a.source,
    template, problem, mapping: mappingOf(typeDef, o), prefer: o.prefer === 'image' ? 'image' : 'card',
    themeOverrides: isObj(o.theme) ? o.theme : {},
  }
}

/** The GROQ-lite expressions behind the card values of a type, with their source (`type` = options.og, else `default`). */
export function mappingOf(typeDef, o = {}) {
  const fields = Array.isArray(typeDef?.fields) ? typeDef.fields : []
  const has = (n) => fields.some((f) => f?.name === n)
  const fieldOf = (n) => fields.find((f) => f?.name === n)
  const pick = (k, fallback) => (typeof o[k] === 'string' && o[k].trim() ? { expr: o[k].trim(), source: 'type' } : fallback ? { expr: fallback, source: 'default' } : null)
  const previewTitle = typeof typeDef?.preview?.select?.title === 'string' ? typeDef.preview.select.title : null
  const title = previewTitle ?? (has('title') ? 'title' : has('name') ? 'name' : has('headline') ? 'headline' : null)
  const seoField = fields.find((f) => f?.type === 'seo')?.name
  const subs = [...(seoField ? [`${seoField}.metaDescription`] : []), ...SUBTITLE_FIELDS.filter((n) => has(n) && ['string', 'text'].includes(fieldOf(n)?.type))]
  const subtitle = subs.length ? (subs.length === 1 ? subs[0] : `coalesce(${subs.join(', ')})`) : null
  const featured = isObj(typeDef?.featuredImage) && typeof typeDef.featuredImage.field === 'string' ? typeDef.featuredImage.field : typeDef?.featuredImage === true ? 'featuredImage' : null
  const image = featured ?? MAIN_IMAGES.find((n) => fieldOf(n)?.type === 'image') ?? fields.find((f) => f?.type === 'image' && !f.localized)?.name ?? null
  return {
    title: pick('title', title),
    subtitle: pick('subtitle', subtitle),
    eyebrow: pick('eyebrow', null),
    image: pick('image', image),
    alt: pick('alt', null),
  }
}

/**
 * Which image of the project's Brand (ctx.brand) a card without a logo of its own draws: the logo, on a dark surface
 * the logo for dark backgrounds, else the mark. The logo stands on the background colour, in Split on the accent.
 */
export function brandSlot(brand, theme, template) {
  if (!brand) return ''
  const order = isDark(template?.name === 'split' ? theme.accent : theme.background) ? ['logoDark', 'logo', 'mark'] : ['logo', 'mark']
  return order.find((k) => brand[k]) ?? ''
}
/** A hex or rgb() colour that needs light text on it (any other notation counts as light). */
function isDark(color) {
  const c = String(color ?? '').trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c)?.[1]
  const rgb = hex ? (hex.length === 3 ? [...hex].map((x) => x + x) : hex.match(/../g)).map((x) => parseInt(x, 16)) : /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(c)?.slice(1).map(Number)
  return !!rgb && 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2] < 128
}

/**
 * The theme of a card: each token from the type's `options.og.theme` (`type`), the template's theme (`template`), the
 * Studio settings for the site (`settings`) or the default (`default`). `locked` lists the tokens code owns. A logo
 * nobody set comes from the project's Brand (cardPlan: its source is then `brand`).
 */
export function resolveTheme({ siteOptions = {}, template, typeOverrides = {}, override = {} }) {
  const theme = {}
  const sources = {}
  for (const k of OG_THEME_KEYS) {
    const fromType = typeOverrides[k]
    const fromTemplate = template?.def?.theme?.[k]
    const fromStudio = override[k] !== undefined ? override[k] : siteOptions[THEME_OPTION[k]]
    const studio = IMAGE_TOKENS.has(k) ? assetIdOf(fromStudio) : stringOpt(fromStudio)
    if (fromType !== undefined && fromType !== null && fromType !== '') { theme[k] = fromType; sources[k] = 'type' }
    else if (fromTemplate !== undefined && fromTemplate !== null && fromTemplate !== '') { theme[k] = fromTemplate; sources[k] = 'template' }
    else if (studio) { theme[k] = studio; sources[k] = 'settings' }
    else { theme[k] = DEFAULT_THEME[k]; sources[k] = 'default' }
  }
  return { theme, sources, locked: OG_THEME_KEYS.filter((k) => sources[k] === 'type' || sources[k] === 'template') }
}

export const sizeOf = (template) => template?.def?.size ?? OG_SIZE
export const formatOf = (template) => (template?.def?.format === 'png' ? 'png' : 'jpeg')
