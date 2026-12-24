// What a type's card is made of, and where each part comes from. Code (the type's `options.og`, deployed with the
// schema, and the template's own theme) wins over the Studio settings (the plugin's options), which win over the
// defaults. Only the template is the other way round: one chosen for the type in the Studio wins over the schema's.
// Every value carries its source, so the Studio can lock what the code owns and agents can explain it.
import { createHash } from 'node:crypto'
import { OG_SIZE, OG_THEME_KEYS, checkOgLayout, checkOgTypeOptions, ogTemplateRoot } from '../../../sdk/og.js'
import { BUILTIN_TEMPLATES } from './templates.js'
import { cardApplies, isPrivateType } from '../studio/lib/applies.js'
import { MAX_TEMPLATES, TEMPLATE_NAME, storedTemplates } from '../studio/lib/templates.js'
import { isDark, parseColour, readableOn } from './colour.js'

/** Bump when the renderer's output changes for the same template and data: every cached card renders again. */
export const RENDER_VERSION = '2'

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
    issues.push({ path: 'template', message: `Unknown template "${t}". Built in: ${Object.keys(BUILTIN_TEMPLATES).join(', ')}; or pass defineOgTemplate(...) from separe/og. A template made in the Studio is chosen on the Share images page, not in the schema` })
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

/**
 * Every template this project can use: the built-ins, the schema's own and the ones made in the Studio (`cardTemplates`),
 * with their source and version. `def.root` is the tree to draw, also for a layout. A name the schema uses too is the
 * schema's; a stored layout that is not valid (written by hand into an instance config) is no template.
 */
export function allTemplates(types, options = {}) {
  const out = []
  const add = (name, def, source, version, more = {}) => out.push({ name, title: def.title || name, description: def.description ?? '', source, ...more, def, version })
  const drawn = (def) => (def.layout && !def.root ? { ...def, root: ogTemplateRoot(def) } : def)
  for (const [name, def] of Object.entries(BUILTIN_TEMPLATES)) add(name, def, 'builtin', templateVersion(def))
  for (const [name, { def, type }] of codeTemplates(types)) { const d = drawn(def); add(name, d, 'code', templateVersion(d), { type }) }
  for (const t of storedTemplates(options)) {
    if (out.some((x) => x.name === t.name) || checkOgLayout(t.layout).length) continue
    // The version is what is drawn: another title or description leaves every card as it is.
    const root = ogTemplateRoot(t)
    add(t.name, { title: t.title, description: t.description, layout: t.layout, root }, 'studio', templateVersion({ root }))
  }
  return out
}

const oneLine = (v, max) => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f]/.test(v)

/** What is wrong with one stored template: `[{ path, message }]`, paths relative to it. */
export function checkStoredTemplate(t) {
  if (!isObj(t)) return [{ path: '', message: 'A template is { name, title, layout }' }]
  const issues = []
  for (const k of Object.keys(t)) if (!['name', 'title', 'description', 'layout', '_key', '_type'].includes(k)) issues.push({ path: k, message: `Unknown key "${k}" (use name, title, description, layout)` })
  if (typeof t.name !== 'string' || !TEMPLATE_NAME.test(t.name)) issues.push({ path: 'name', message: 'name starts with a small letter and has letters, digits and hyphens, at most 48, e.g. "price-tag"' })
  else if (BUILTIN_TEMPLATES[t.name]) issues.push({ path: 'name', message: `"${t.name}" is a built-in template; give yours another name` })
  if (t.title !== undefined && !oneLine(t.title, 80)) issues.push({ path: 'title', message: 'title is one line of at most 80 characters' })
  if (t.description !== undefined && !oneLine(t.description, 300)) issues.push({ path: 'description', message: 'description is one line of at most 300 characters' })
  return [...issues, ...checkOgLayout(t.layout).map((i) => ({ ...i, path: i.path ? `layout.${i.path}` : 'layout' }))]
}

/** The plugin's `checkOptions` for `cardTemplates` and `cardPages`, on every write path (Studio, agents, settings file). */
export function cardOptionIssues({ options } = {}) {
  const issues = []
  const list = Array.isArray(options?.cardTemplates) ? options.cardTemplates : []
  if (list.length > MAX_TEMPLATES) issues.push({ path: 'cardTemplates', message: `A project keeps at most ${MAX_TEMPLATES} templates` })
  else list.forEach((t, i) => {
    issues.push(...checkStoredTemplate(t).map((x) => ({ ...x, path: `cardTemplates[${i}]${x.path ? `.${x.path}` : ''}`, hint: 'The blocks and keys of a layout: docs/reference/share-images.md' })))
    if (isObj(t) && list.findIndex((x) => x?.name === t.name) !== i) issues.push({ path: `cardTemplates[${i}].name`, message: `Two templates are named "${t.name}"` })
  })
  const pages = Array.isArray(options?.cardPages) ? options.cardPages : []
  pages.forEach((p, i) => {
    if (!isObj(p) || !PAGE_KEY.test(p.page ?? '')) issues.push({ path: `cardPages[${i}].page`, message: 'page is "start", "archive:<type>" or "app:</path>"', hint: 'seo_card_templates lists the pages of the website (pages[])' })
    else if (pages.findIndex((x) => x?.page === p.page) !== i) issues.push({ path: `cardPages[${i}].page`, message: `"${p.page}" is listed twice` })
  })
  return issues
}

/** A page that is no document: the start page of a website without one, a type's archive, a page of the app. */
export const PAGE_KEY = /^(start|archive:[a-zA-Z][a-zA-Z0-9_]{0,63}|app:\/[^\s{}[\]*]{0,200})$/

/** The template of a page that is no document, and whether it gets a card (`cardPages`: off unless listed). */
export function pageConfig({ page, types, options = {} }) {
  const row = (Array.isArray(options.cardPages) ? options.cardPages : []).find((p) => isObj(p) && p.page === page)
  const templates = allTemplates(types, options)
  const byName = (n) => (stringOpt(n) ? templates.find((t) => t.name === n) : null)
  const lost = stringOpt(row?.template) && !byName(row.template) ? row.template : stringOpt(options.template) && !row?.template && !byName(options.template) ? options.template : null
  const template = byName(row?.template) ?? byName(options.template) ?? byName('standard')
  return {
    page, covered: !!row, reason: row ? 'turned_on' : 'turned_off', template: { ...template, source: byName(row?.template) || byName(options.template) ? 'settings' : 'default' },
    problem: lost ? unknownTemplate(lost, row?.template ? `The setting for ${page}` : 'The default template', row?.template ? 'cardPages' : 'template', templates) : null,
  }
}

export const templateVersion = (def) => hash({ r: RENDER_VERSION, def }, 12)

const unknownTemplate = (name, where, path, templates) => ({ code: 'unknown_template', template: name, path, message: `${where} names the template "${name}", which does not exist`, hint: `Templates: ${templates.map((t) => t.name).join(', ')}` })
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
  const templates = allTemplates(types, options)
  const byName = (n) => templates.find((t) => t.name === n)
  let template
  // A template somebody named and nobody defines: the card is drawn with the next one in line, and everything that
  // shows the type says so (the Share images page and tab, seo_card_templates, seo_card_preview).
  const missing = (name, where, path) => unknownTemplate(name, where, path, templates)
  // The schema's template is what the type starts with; a template chosen for the type in the project wins over it.
  const inSchema = isObj(o.template) ? o.template.name : stringOpt(o.template)
  const problem = stringOpt(row?.template) && !byName(row.template) ? missing(row.template, `The setting for ${base.title}`, 'typeTemplates')
    : inSchema ? (byName(inSchema) ? null : missing(inSchema, `The schema (options.og.template of ${name})`, 'options.og.template'))
      : stringOpt(options.template) && !byName(options.template) ? missing(options.template, 'The default template', 'template') : null
  if (stringOpt(row?.template) && byName(row.template)) template = { ...byName(row.template), source: 'settings' }
  else if (inSchema && byName(inSchema)) template = { ...byName(inSchema), source: 'type' }
  else if (stringOpt(options.template) && byName(options.template)) template = { ...byName(options.template), source: 'settings' }
  else template = { ...byName('standard'), source: 'default' }
  return {
    ...base, covered, reason, source: a.source,
    template, schemaTemplate: inSchema && byName(inSchema) ? inSchema : null, problem, mapping: mappingOf(typeDef, o), prefer: o.prefer === 'image' ? 'image' : 'card',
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

const LOGO_SRC = /^\{\{\s*(logo|theme\.logo)\s*\}\}$/

/**
 * The colour a template puts behind its logo: the nearest element around it with a background colour, as this card
 * shows it (`hasImage`: elements that depend on the picture). null when the template has no logo.
 */
export function logoGround(def, theme, hasImage) {
  const shown = (p) => !(p.$if === 'image' && !hasImage) && !(p.$unless === 'image' && hasImage)
  const find = (node, ground) => {
    if (!isObj(node) || !shown(node.props ?? {})) return null
    const { style, src, children } = node.props ?? {}
    if (node.type === 'img') return LOGO_SRC.test(src) ? ground : null
    const own = [style?.backgroundColor, style?.background].map((v) => (typeof v === 'string' ? v.replace(/\{\{\s*theme\.(\w+)\s*\}\}/g, (_, k) => theme[k] ?? '') : '')).find((v) => parseColour(v))
    for (const kid of [children].flat()) { const hit = find(kid, own ?? ground); if (hit) return hit }
    return null
  }
  return find(def?.root, theme.background)
}

/**
 * Which image of the project's Brand (ctx.brand) a card without a logo of its own draws: the logo, on a dark ground
 * the logo for dark backgrounds, else the mark.
 */
export function brandSlot(brand, theme, template, hasImage = true) {
  if (!brand) return ''
  const order = isDark(logoGround(template?.def, theme, hasImage) ?? theme.background) ? ['logoDark', 'logo', 'mark'] : ['logo', 'mark']
  return order.find((k) => brand[k]) ?? ''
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

/** The text colour on the accent colour (`{{theme.onAccent}}`): the background colour, else the text colour, else white or black, whichever can be read. */
export const onAccent = (theme) => readableOn(theme.accent, [theme.background, theme.text])

export const sizeOf = (template) => template?.def?.size ?? OG_SIZE
export const formatOf = (template) => (template?.def?.format === 'png' ? 'png' : 'jpeg')
