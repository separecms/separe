// TES-009: website preview for visual editing (docs/guides/visual-editing.md).
//   GET  /p/:pid/:ver/preview/:dataset/config      allowed preview origins, targets (site, template, origin), token availability
//   GET  /p/:pid/:ver/preview/:dataset/doc/:id     ?site=&lang=  a document's page and draft-mode URL on every site
//   POST /p/:pid/:ver/preview/:dataset/token       a short-lived draft-mode token (POST it to the site as `secret`)
//   POST /p/:pid/:ver/preview/:dataset/check       0.12.1: call each site's draft-mode route from the server and report
//                                                  ok, a wrong secret, not found, unreachable … (src/preview/check.ts)
// All of them need content:read on the dataset: they reveal draft paths and open drafts on the website.
import { allowWhilePaused } from '../read-only.ts' // TES-460
import { Hono, type Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import { documentPreview, previewConfig, previewToken } from '../../preview/service.ts'
import { checkPreview } from '../../preview/check.ts'
import { type Env, type Http, type Helpers, checkApiVersion } from './shared.ts'

export function registerPreview(http: Http, app: App, h: Helpers) {
  const p = new Hono<Env>()
  const pctx = (c: Context<Env>): Ctx => {
    const ver = c.req.param('ver')
    checkApiVersion(ver)
    const project = app.project(c.req.param('pid')!)
    const ds = app.dataset(project, c.req.param('dataset'))
    const access = h.access(c, project.id)
    h.need(access, 'content:read', ds.name)
    c.header('Cache-Control', 'private, no-store')
    return { project, ds, access }
  }
  p.get('/preview/:dataset/config', (c) => c.json(previewConfig(pctx(c), app.config.publicUrl)))
  p.get('/preview/:dataset/doc/:id', (c) => c.json(documentPreview(app, pctx(c), c.req.param('id'), { site: c.req.query('site'), lang: c.req.query('lang') })))
  p.post('/preview/:dataset/token', (c) => c.json(previewToken(pctx(c))))
  p.post('/preview/:dataset/check', async (c) => {
    const ctx = pctx(c)
    const b = await h.body(c).catch(() => ({})) as { site?: unknown; path?: unknown }
    const site = typeof b?.site === 'string' ? b.site : c.req.query('site')
    const path = typeof b?.path === 'string' ? b.path : c.req.query('path')
    return c.json(await checkPreview(app, ctx, { site: site || undefined, path: path || undefined }))
  })
  allowWhilePaused(p, 'POST', '/preview/:dataset/check') // TES-460: answers while saving is paused
  http.route('/p/:pid/:ver', p)
}
