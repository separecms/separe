// TES-482 (N1, 0.84): page and database templates, the service (the rules are in src/content/templates.ts).
//   list(ctx, type?)            the templates of a dataset (or of one type) with a preview, and the default per type
//   use(ctx, template, …)       a new draft from a template (the `useTemplate` action: child pages, placeholders)
//   save(ctx, from, …)          a copy of a page as a new template (the `saveAsTemplate` action)
//   setDefault(ctx, type, id)   the template a type's New starts from (null: a blank page)
// The default template of a type is a setting of the type in the dataset, kept next to its saved views (saved_views,
// kind `templates`, one row per dataset and type, like the database header): nothing in the schema changes, and it
// goes with the dataset. A saved view may name its own (`template` in the view, src/views/service.ts).
// Templates are listed only to principals who may write content in the dataset (and the type, with a type scope);
// everyone else gets 403, a type they cannot read 404. HTTP: src/server/routes/templates.ts; MCP: src/mcp/tools/templates.ts.
import type { App } from '../server/context.ts'
import type { Ctx, WriteResult } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { TypeDef } from '../schema/types.ts'
import { SepareError, forbidden } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { can, assertCan } from '../auth/permissions.ts'
import { documentTitle } from '../schema/title.ts'
import { editorOptions, isPortableText } from '../editor/expand.ts'
import { parentOf } from '../taxonomy/hierarchy.ts'
import { SavedViewStore, datasetScope } from '../views/store.ts'
import { isTemplate, templatesAllowed, templatePages, placeholdersIn, noTemplates } from '../content/templates.ts'

export const DEFAULTS_KIND = 'templates' as const

/** One template as the API lists it. */
export interface TemplateSummary {
  id: string
  type: string
  title: string
  /** The page icon (an emoji) of a Notion-style type, else null. */
  icon: string | null
  description: string | null
  status: 'draft' | 'changed' | 'published'
  /** The template's pages: its root page and, for a tree type, every page below it. */
  pages: number
  /** Their ids, root first (deleting a template deletes them all). */
  pageIds: string[]
  /** The placeholders its values hold ("@me", "@today", "@now", "$parent"). */
  placeholders: string[]
  /** The type's default template (its New starts from it). */
  default: boolean
  updatedAt: string | null
  createdAt: string | null
  /** What the New menu previews: the start of the body, the properties it sets, the titles of its child pages. */
  preview: { text: string | null; properties: { name: string; title: string; value: string; /** a list (the value is its items joined with ", ") */ list?: true }[]; children: string[] }
}

export interface TemplateList { dataset: string; type: string | null; templates: TemplateSummary[]; defaults: Record<string, string | null> }

const TEXT_MAX = 280
const PROPS_MAX = 8
const CHILDREN_MAX = 8

/** The plain text of Portable Text blocks, up to `max` characters. */
function ptText(v: unknown, max = TEXT_MAX): string | null {
  if (!Array.isArray(v)) return null
  const parts: string[] = []
  let n = 0
  for (const b of v) {
    if (!isObj(b) || b._type !== 'block' || !Array.isArray(b.children)) continue
    const t = b.children.map((c) => (isObj(c) && typeof c.text === 'string' ? c.text : '')).join('').trim()
    if (!t) continue
    parts.push(t)
    n += t.length
    if (n >= max) break
  }
  const text = parts.join(' · ')
  return text ? (text.length > max ? `${text.slice(0, max - 1)}…` : text) : null
}

/** A short text of a property value for the preview ("@today" and other placeholders as they are). */
function short(v: unknown, locale: string): string | null {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'string') return v.length > 60 ? `${v.slice(0, 59)}…` : v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) {
    const items = v.map((x) => short(x, locale)).filter((x): x is string => !!x)
    return items.length ? items.slice(0, 4).join(', ') + (items.length > 4 ? ` +${items.length - 4}` : '') : null
  }
  if (isObj(v)) {
    if (v._type === 'userRef') return typeof v.id === 'string' ? v.id : null
    if (typeof v._ref === 'string') return v._ref
    if (typeof v.current === 'string') return v.current
    if (typeof v[locale] === 'string') return short(v[locale], locale)
  }
  return null
}

export class TemplateService {
  app: App
  store: SavedViewStore
  constructor(app: App) {
    this.app = app
    this.store = new SavedViewStore(app.admin.db)
  }

  /** 403 unless the principal may see templates in the dataset. */
  assertReads(ctx: Ctx, type?: string) {
    if (!this.app.content.readsTemplates(ctx, type)) throw forbidden('content:write')
  }

  /** A document type that can have templates and that the caller may write; 404 for a type it cannot read. */
  type(ctx: Ctx, name: unknown): TypeDef {
    const schema = this.app.schemas.get(ctx.project.id)
    const names = () => schema.documentTypes().filter((t) => templatesAllowed(t) && this.app.content.canReadType(ctx, t.name) && can(ctx.access, 'content:write', ctx.ds.name, t.name)).map((t) => t.name)
    if (typeof name !== 'string' || !name) throw new SepareError(400, 'bad_request', 'type is required', { hint: `Types with templates: ${names().slice(0, 20).join(', ') || 'none you can write'}` })
    const t = schema.get(name)
    if (!t || t.type !== 'document' || !this.app.content.canReadType(ctx, name) || !can(ctx.access, 'content:read', ctx.ds.name, name)) {
      throw new SepareError(404, 'not_found', `Type ${name} not found`, { hint: `Types with templates: ${names().slice(0, 20).join(', ') || 'none you can write'}` })
    }
    if (!templatesAllowed(t)) throw noTemplates(name)
    assertCan(ctx.access, 'content:write', ctx.ds.name, name)
    return t
  }

  /** The stored default template of a type, when it is still a template of that type (else null). */
  defaultFor(ctx: Ctx, type: string): string | null {
    const row = this.store.get<{ default?: unknown }>(DEFAULTS_KIND, datasetScope(ctx.ds.id), type)
    const id = typeof row?.config?.default === 'string' ? row.config.default : null
    if (!id) return null
    const raw = this.app.store.load(ctx.ds)
    const d = raw.get(`drafts.${id}`) ?? raw.get(id)
    // Only a template the caller may read: a private type's default named nothing to a token without it.
    return d && isTemplate(d) && d._type === type && !parentOf(d) && this.app.content.canRead(ctx, d) ? id : null
  }

  /** The templates of the dataset (or of one type), root pages only, A–Z, with the defaults of their types. */
  list(ctx: Ctx, opts: { type?: unknown } = {}): TemplateList {
    const schema = this.app.schemas.get(ctx.project.id)
    let types: TypeDef[]
    if (opts.type !== undefined && opts.type !== null && opts.type !== '') types = [this.type(ctx, opts.type)]
    else {
      this.assertReads(ctx)
      types = schema.documentTypes().filter((t) => templatesAllowed(t) && this.app.content.canReadType(ctx, t.name) && can(ctx.access, 'content:write', ctx.ds.name, t.name))
    }
    const view = this.app.content.viewFor(ctx, 'drafts', { templates: true })
    const raw = this.app.store.load(ctx.ds)
    const loc = ctx.project.settings.i18n.defaultLanguage
    const templates: TemplateSummary[] = []
    const defaults: Record<string, string | null> = {}
    for (const t of types) {
      const def = this.defaultFor(ctx, t.name)
      defaults[t.name] = def
      const ed = editorOptions(t)
      for (const d of view.byType(t.name)) {
        if (!isTemplate(d) || parentOf(d)) continue
        const pages = templatePages(view, d, t)
        const pub = raw.has(d._id), draft = raw.has(`drafts.${d._id}`)
        const props: TemplateSummary['preview']['properties'] = []
        for (const name of ed?.properties ?? t.fields.filter((f) => f.name !== ed?.title && !isPortableText(f) && !['parent', 'order', 'icon', 'cover', 'slug'].includes(f.name)).map((f) => f.name)) {
          if (props.length >= PROPS_MAX) break
          const f = t.fields.find((x) => x.name === name)
          if (!f) continue
          // A choice shows its title ("Needs review"), not its stored value.
          const list = (f.options?.list ?? (f.of?.[0]?.options as { list?: unknown } | undefined)?.list) as unknown
          const titleOf = (v: unknown) => (Array.isArray(list) ? (list.find((o) => isObj(o) && o.value === v) as { title?: string } | undefined)?.title : undefined) ?? v
          const raw = d[name]
          const value = short(Array.isArray(raw) ? raw.map(titleOf) : titleOf(raw), loc)
          if (value) props.push({ name, title: f.title ?? name.charAt(0).toUpperCase() + name.slice(1).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase(), value, ...(Array.isArray(raw) ? { list: true } : {}) })
        }
        const body = ed?.body ?? t.fields.find((f) => isPortableText(f))?.name
        const bodyValue = body ? d[body] : undefined
        templates.push({
          id: d._id, type: t.name, title: documentTitle(t, d, loc) || 'Untitled', icon: ed?.icon && typeof d.icon === 'string' && d.icon ? d.icon : null,
          description: typeof d._templateDescription === 'string' && d._templateDescription ? d._templateDescription : null,
          status: pub && draft ? 'changed' : draft ? 'draft' : 'published', pages: pages.length, pageIds: pages.map((x) => x._id),
          placeholders: pages.flatMap((p) => placeholdersIn(p, t, schema)).filter((x, i, a) => a.indexOf(x) === i).sort(),
          default: def === d._id, updatedAt: typeof d._updatedAt === 'string' ? d._updatedAt : null, createdAt: typeof d._createdAt === 'string' ? d._createdAt : null,
          preview: { text: ptText(isObj(bodyValue) && !Array.isArray(bodyValue) ? bodyValue[loc] : bodyValue), properties: props, children: pages.slice(1, 1 + CHILDREN_MAX).map((p) => documentTitle(t, p, loc) || 'Untitled') },
        })
      }
    }
    templates.sort((a, b) => Number(b.default) - Number(a.default) || a.type.localeCompare(b.type) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
    return { dataset: ctx.ds.name, type: opts.type ? String(opts.type) : null, templates, defaults }
  }

  /** One template by id (404 when it is no template the caller may see). */
  get(ctx: Ctx, id: string): TemplateSummary {
    const base = String(id ?? '').replace(/^drafts\./, '')
    const raw = this.app.store.load(ctx.ds)
    const d = raw.get(`drafts.${base}`) ?? raw.get(base)
    if (!d || !isTemplate(d) || !this.app.content.canRead(ctx, d)) throw new SepareError(404, 'template_not_found', `Template ${base} not found`, { hint: 'list_templates { type } lists the templates you can use' })
    const hit = this.list(ctx, { type: d._type }).templates.find((t) => t.id === base)
    if (!hit) throw new SepareError(404, 'template_not_found', `Template ${base} not found`, { hint: parentOf(d) ? `${base} is a page of a template; use the template's root page` : 'list_templates { type } lists the templates you can use' })
    return hit
  }

  /** A new draft from a template (with its child pages). Returns the write and the id of the new page. */
  use(ctx: Ctx, template: unknown, input: { id?: unknown; parent?: unknown; attributes?: unknown; type?: unknown; dryRun?: boolean; strict?: boolean }): WriteResult & { id: string; template: string } {
    if (typeof template !== 'string' || !template) throw new SepareError(400, 'bad_request', 'template is required (the id of a template)', { hint: 'list_templates { type } lists them' })
    if (input.attributes !== undefined && !isObj(input.attributes)) throw new SepareError(400, 'bad_request', 'attributes must be an object of field values', { hint: '{ "title": "Weekly sync, 24 November" }' })
    if (input.parent !== undefined && input.parent !== null && typeof input.parent !== 'string') throw new SepareError(400, 'bad_request', 'parent must be a document id or null')
    if (input.id !== undefined && input.id !== null && typeof input.id !== 'string') throw new SepareError(400, 'bad_request', 'id must be a string')
    const r = this.app.content.actions(ctx, [{ actionType: 'useTemplate', template, id: input.id as string | undefined, parent: input.parent as string | null | undefined, attributes: input.attributes as Obj | undefined, type: input.type as string | undefined }], { dryRun: input.dryRun, strict: input.strict, returnDocuments: true })
    const created = r.documents?.find((d) => (d as Doc)._id.startsWith('drafts.')) as Doc | undefined
    const { documents: _docs, ...rest } = r
    return { ...rest, id: created ? created._id.slice(7) : '', template: template.replace(/^drafts\./, '') }
  }

  /** A copy of a page (with its child pages unless children: false) as a new template. */
  save(ctx: Ctx, from: unknown, input: { id?: unknown; title?: unknown; description?: unknown; children?: unknown; dryRun?: boolean }): WriteResult & { id: string } {
    if (typeof from !== 'string' || !from) throw new SepareError(400, 'bad_request', 'from is required (the id of the page to save as a template)')
    if (input.children !== undefined && typeof input.children !== 'boolean') throw new SepareError(400, 'bad_request', 'children must be true or false')
    if (input.title !== undefined && input.title !== null && typeof input.title !== 'string') throw new SepareError(400, 'bad_request', 'title must be a string')
    if (input.id !== undefined && input.id !== null && typeof input.id !== 'string') throw new SepareError(400, 'bad_request', 'id must be a string')
    const base = from.replace(/^drafts\./, '')
    const raw = this.app.store.load(ctx.ds)
    const src = raw.get(`drafts.${base}`) ?? raw.get(base)
    const t = src ? this.app.schemas.get(ctx.project.id).get(src._type) : undefined
    const titleField = t ? editorOptions(t)?.title ?? (t.fields.some((f) => f.name === 'title' && f.type === 'string') ? 'title' : null) : null
    const tf = titleField ? t!.fields.find((f) => f.name === titleField) : undefined
    const title = typeof input.title === 'string' && input.title.trim() ? input.title.trim() : undefined
    const attributes = title && tf ? { [tf.name]: tf.localized ? { ...(isObj(src?.[tf.name]) ? src![tf.name] as Obj : {}), [ctx.project.settings.i18n.defaultLanguage]: title } : title } : undefined
    const r = this.app.content.actions(ctx, [{ actionType: 'saveAsTemplate', id: base, newId: input.id as string | undefined, attributes, description: input.description as string | null | undefined, children: input.children as boolean | undefined }], { dryRun: input.dryRun, returnDocuments: true })
    const created = r.documents?.find((d) => isTemplate(d) && !parentOf(d as Doc)) as Doc | undefined
    const { documents: _docs, ...rest } = r
    return { ...rest, id: created ? created._id.replace(/^drafts\./, '') : '' }
  }

  /** The default template of a type (null: a blank page). Needs content:write on the type. */
  setDefault(ctx: Ctx, type: unknown, template: unknown, opts: { dryRun?: boolean } = {}): { type: string; default: string | null; changed: boolean; dryRun?: true } {
    const t = this.type(ctx, type)
    const cur = this.defaultFor(ctx, t.name)
    let next: string | null = null
    if (template !== null && template !== undefined && template !== '') {
      if (typeof template !== 'string') throw new SepareError(400, 'bad_request', 'template must be the id of a template, or null')
      const id = template.replace(/^drafts\./, '')
      const raw = this.app.store.load(ctx.ds)
      const d = raw.get(`drafts.${id}`) ?? raw.get(id)
      if (!d || !isTemplate(d) || !this.app.content.canRead(ctx, d)) throw new SepareError(404, 'template_not_found', `Template ${id} not found`, { hint: `list_templates { type: "${t.name}" } lists them` })
      if (d._type !== t.name) throw new SepareError(422, 'template_type_mismatch', `Template ${id} is a ${d._type} template, not a ${t.name} one`, { details: { template: id, type: d._type }, hint: `Pick a template of ${t.name}` })
      if (parentOf(d)) throw new SepareError(422, 'not_a_template', `${id} is a page inside a template`, { hint: 'Name the template\'s root page' })
      next = id
    }
    const changed = cur !== next
    if (opts.dryRun) return { type: t.name, default: next, changed, dryRun: true }
    if (changed) {
      const scope = datasetScope(ctx.ds.id)
      if (next) this.store.put({ kind: DEFAULTS_KIND, scope, id: t.name, datasetId: ctx.ds.id, owner: null, type: t.name, name: t.name, config: { default: next } }, ctx.access.author)
      else this.store.delete(DEFAULTS_KIND, scope, t.name)
      this.app.activity?.record({ action: 'template.default_set', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'type', id: t.name }, details: { template: next } })
    }
    return { type: t.name, default: next, changed }
  }
}

const services = new WeakMap<App, TemplateService>()
/** The template service of an app (one per app). */
export function templates(app: App): TemplateService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new TemplateService(app)))
  return s
}
