// TES-482 (N1, 0.84): page and database templates (src/templates/service.ts, rules in src/content/templates.ts).
//   GET  /v1/projects/:pid/datasets/:dataset/templates?type=<type>          the templates (with previews) and each type's default
//   GET  /v1/projects/:pid/datasets/:dataset/templates/:id                  one template
//   POST /v1/projects/:pid/datasets/:dataset/templates                      { from, id?, title?, description?, children?, dryRun? }: save a page as a template
//   POST /v1/projects/:pid/datasets/:dataset/templates/:id/use              { id?, parent?, attributes?, type?, dryRun? }: a new draft from a template
//   PUT  /v1/projects/:pid/datasets/:dataset/types/:type/default-template   { template: <id> | null, dryRun? }: the template the type's New starts from
// Every route needs content:write on the dataset (and the type, with a type scope): templates are for the people and
// agents who create documents with them; a read token gets 403, a type the caller cannot read 404. A template is a
// document, so editing and deleting it are the ordinary data routes.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import { isObj } from '../../lib/json.ts'
import { templates } from '../../templates/service.ts'
import { type Env, type Http, type Helpers } from './shared.ts'

export function registerTemplates(http: Http, app: App, h: Helpers) {
  const { access, need, body } = h
  const P = '/v1/projects/:pid/datasets/:dataset'
  const ctxFor = (c: Context<Env>): Ctx => {
    const a = access(c, c.req.param('pid')!)
    need(a, 'content:write', c.req.param('dataset'))
    const project = app.project(a.projectId)
    return { project, ds: app.dataset(project, c.req.param('dataset')!), access: a }
  }
  const nostore = (c: Context<Env>) => c.header('Cache-Control', 'private, no-store')
  const svc = () => templates(app)
  const input = async (c: Context<Env>) => {
    const raw = await body(c).catch(() => ({}))
    const b = isObj(raw) ? raw : {}
    return { b, dryRun: h.bool(c.req.query('dryRun')) || b.dryRun === true }
  }

  http.get(`${P}/templates`, (c) => {
    const ctx = ctxFor(c)
    nostore(c)
    return c.json(svc().list(ctx, { type: c.req.query('type') }))
  })
  http.get(`${P}/templates/:id`, (c) => {
    const ctx = ctxFor(c)
    nostore(c)
    return c.json(svc().get(ctx, c.req.param('id')))
  })
  http.post(`${P}/templates`, { dryRun: true }, async (c) => {
    const ctx = ctxFor(c)
    const { b, dryRun } = await input(c)
    const r = svc().save(ctx, b.from, { id: b.id, title: b.title, description: b.description, children: b.children, dryRun })
    return c.json(r, dryRun ? 200 : 201)
  })
  http.post(`${P}/templates/:id/use`, { dryRun: true }, async (c) => {
    const ctx = ctxFor(c)
    const { b, dryRun } = await input(c)
    const r = svc().use(ctx, c.req.param('id'), { id: b.id, parent: b.parent, attributes: b.attributes, type: b.type, dryRun })
    return c.json(r, dryRun ? 200 : 201)
  })
  http.put(`${P}/types/:type/default-template`, { dryRun: true }, async (c) => {
    const ctx = ctxFor(c)
    const { b, dryRun } = await input(c)
    return c.json(svc().setDefault(ctx, c.req.param('type'), b.template, { dryRun }))
  })
}
