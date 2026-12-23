// The templates people make: reading, saving and deleting one of them (the plugin option `cardTemplates`), for the
// builder in the Studio and for agents (seo_card_template). One template at a time, so two people who work on two
// templates never undo each other's work.
import { SeoError } from '../server/error.js'
import { ogTemplateRoot, ogValuesIn } from '../../../sdk/og.js'
import { MAX_TEMPLATES, storedTemplates } from '../studio/lib/templates.js'
import { allTemplates, checkStoredTemplate, hash, pageConfig, typeConfig } from './config.js'
import { cardFields } from './fields.js'

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const clean = ({ name, title, description, layout }) => ({ name, ...(title ? { title: title.trim() } : {}), ...(description ? { description: description.trim() } : {}), layout })
/** Names one saved state of a template. */
export const revisionOf = (t) => hash(clean(t), 12)

/** What uses each template now: name → `{ types: [{ type, title, pages }], pages: [key], isDefault, count }`. `count` is live pages. */
export function usage(ctx) {
  const types = ctx.schema?.types?.() ?? []
  const options = ctx.options ?? {}, settings = ctx.project.settings ?? {}
  const out = new Map()
  const at = (name) => { if (!out.has(name)) out.set(name, { types: [], pages: [], isDefault: false, count: 0 }); return out.get(name) }
  for (const t of types.filter((x) => x.type === 'document' && !x.plugin)) {
    const c = typeConfig({ typeDef: t, types, options, settings })
    if (!c.covered) continue
    const pages = ctx.content?.query('count(*[_type == $type])', { type: t.name }, 'published') ?? 0
    const u = at(c.template.name)
    u.types.push({ type: t.name, title: c.title, pages })
    u.count += pages
  }
  for (const p of Array.isArray(options.cardPages) ? options.cardPages : []) { if (!isObj(p)) continue; const u = at(pageConfig({ page: p.page, types, options }).template.name); u.pages.push(p.page); u.count++ }
  at(allTemplates(types, options).some((t) => t.name === options.template) ? options.template : 'standard').isDefault = true
  return out
}
const NOWHERE = { types: [], pages: [], isDefault: false, count: 0 }

/** Fields a template shows that a type using it does not have, or keeps private: `[{ path, message, hint }]`. */
export function fieldWarnings(ctx, template, used) {
  const wanted = [...ogValuesIn(ogTemplateRoot(template))].filter((n) => n.startsWith('field.')).map((n) => n.slice(6))
  if (!wanted.length) return []
  const all = used.types.length ? used.types : (ctx.schema?.types?.() ?? []).filter((t) => t.type === 'document').map((t) => ({ type: t.name, title: t.title ?? t.name }))
  return wanted.flatMap((name) => {
    const without = all.filter((t) => !cardFields(ctx, t.type).some((f) => f.name === name))
    if (!without.length || (!used.types.length && without.length < all.length)) return []
    const where = used.types.length ? without.map((t) => t.title).join(', ') : 'No document type'
    return [{ path: `cardTemplates.${template.name}`, message: used.types.length ? `The template ${template.title || template.name} shows the field "${name}", which ${where} ${without.length === 1 ? 'does' : 'do'} not have or keep private; their cards leave it out` : `${where} has a public field "${name}" a card can show`, hint: 'Choose another field in the template, or use another template there. Private fields are never drawn' }]
  })
}

const sees = (ctx) => (Array.isArray(ctx.options?.cardTemplates) ? ctx.options.cardTemplates : [])
function expect(stored, revision, name) {
  if (revision === undefined) return
  if (revision === null && stored) throw new SeoError(409, 'seo_template_exists', `A template named "${name}" exists already`, 'Choose another name, or change the existing template')
  if (revision !== null && (!stored || revisionOf(stored) !== revision)) throw new SeoError(409, 'seo_template_changed', stored ? `Somebody else changed the template "${name}" since you opened it` : `Somebody else deleted the template "${name}" since you opened it`, 'Load it again, or save your version under another name', { template: stored ? { ...stored, revision: revisionOf(stored) } : null })
}

/**
 * Save a template (admin). `revision`: the state the caller started from (null: it must be new); left out, the last save
 * wins. Answers the template, the live pages whose card changes and warnings; `dryRun` changes nothing.
 */
export function saveTemplate(ctx, { name, title, description, layout, revision, dryRun = false } = {}) {
  const types = ctx.schema?.types?.() ?? []
  const known = storedTemplates(ctx.options)
  const old = known.find((t) => t.name === name) ?? null
  const next = { name, title: title ?? old?.title, description: description ?? old?.description, layout: layout ?? old?.layout }
  const issues = checkStoredTemplate(Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)))
  if (issues.length) throw new SeoError(422, 'seo_invalid_template', `The template is not valid: ${issues.slice(0, 5).map((i) => `${i.path || 'template'}: ${i.message}`).join('; ')}`, 'The blocks and keys of a layout: docs/reference/share-images.md', issues)
  const code = allTemplates(types).find((t) => t.name === name && t.source === 'code')
  if (code) throw new SeoError(409, 'seo_template_in_code', `The schema has a template named "${name}" (${code.type}), and the schema wins`, 'Choose another name')
  expect(old, revision, name)
  if (!old && known.length >= MAX_TEMPLATES) throw new SeoError(422, 'seo_too_many_templates', `A project keeps at most ${MAX_TEMPLATES} templates`, 'Delete one nothing uses first')
  const template = clean(next)
  const used = usage(ctx).get(name) ?? NOWHERE
  const drawn = !old || JSON.stringify(ogTemplateRoot(old)) !== JSON.stringify(ogTemplateRoot(template))
  const out = { dryRun: !!dryRun, created: !old, template: { ...template, revision: revisionOf(template) }, pages: drawn ? used.count : 0, usedBy: { types: used.types, pages: used.pages, isDefault: used.isDefault }, warnings: fieldWarnings(ctx, template, used) }
  if (dryRun) return out
  const all = sees(ctx)
  ctx.configure({ options: { cardTemplates: old ? all.map((t) => (t?.name === name ? { ...(t._key ? { _key: t._key } : {}), ...template } : t)) : [...all, template] } })
  ctx.audit('template', { name, created: !old, pages: out.pages })
  if (out.pages) ctx.purge(['seo'])
  return out
}

/** Delete a template (admin): what uses it goes back to the default template, in the same save. */
export function deleteTemplate(ctx, { name, revision, dryRun = false } = {}) {
  const old = storedTemplates(ctx.options).find((t) => t.name === name) ?? null
  if (!old && revision === undefined) throw new SeoError(404, 'seo_unknown_template', `No template "${String(name).slice(0, 60)}" was made in this project`, 'Only templates made in the Studio or with seo_card_template can be deleted (source "studio" in seo_card_templates)')
  expect(old, revision, name)
  const o = ctx.options ?? {}
  const used = usage(ctx).get(name) ?? NOWHERE
  const out = { dryRun: !!dryRun, deleted: name, pages: used.count, usedBy: { types: used.types, pages: used.pages, isDefault: used.isDefault } }
  if (dryRun) return out
  const rows = Array.isArray(o.typeTemplates) ? o.typeTemplates : [], pages = Array.isArray(o.cardPages) ? o.cardPages : []
  ctx.configure({ options: {
    cardTemplates: sees(ctx).filter((t) => t?.name !== name),
    ...(rows.some((r) => r?.template === name) ? { typeTemplates: rows.filter((r) => r?.template !== name) } : {}),
    ...(pages.some((p) => p?.template === name) ? { cardPages: pages.map((p) => { if (p?.template !== name) return p; const { template: _t, ...rest } = p; return rest }) } : {}),
    ...(o.template === name ? { template: null } : {}),
  } })
  ctx.audit('template', { name, deleted: true, pages: used.count })
  if (used.count) ctx.purge(['seo'])
  return out
}
