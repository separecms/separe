// TES-556: restricted documents (src/sharing/; docs/guides/access-control/document-sharing.md). Data-plane routes of a
// dataset; every route needs a signed-in caller with content:read who may read the document:
//   GET    /p/:pid/:ver/access/:dataset          the restricted and locked documents the caller reads, with how (list badges)
//   GET    /p/:pid/:ver/access/:dataset/:id      who has access to a document, the caller's level, what they may change
//   GET    /p/:pid/:ver/access/:dataset/:id/people  the members who may be invited (?q= words), for who may change access
//   PATCH  /p/:pid/:ver/access/:dataset/:id      { restricted?, generalAccess?: 'restricted'|'view'|'comment', add?: [{ user, level }], remove?: [user], dryRun? }
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/types.ts'
import { unauthorized } from '../../lib/errors.ts'
import { type Env, type Http, type Helpers } from './shared.ts'

export function registerSharing(http: Http, app: App, h: Helpers) {
  const r = http.scope({ base: '/p/:pid/:ver' })
  const ctxOf = (c: Context<Env>): Ctx => {
    const ctx = h.pctx(c)
    if (ctx.access.principal.kind === 'anonymous') throw unauthorized()
    h.need(ctx.access, 'content:read', ctx.ds.name)
    return ctx
  }
  r.get('/access/:dataset', (c) => {
    c.header('Cache-Control', 'private, no-store')
    return c.json(app.sharing.list(ctxOf(c)))
  })
  r.get('/access/:dataset/:id', (c) => {
    c.header('Cache-Control', 'private, no-store')
    return c.json(app.sharing.describe(ctxOf(c), c.req.param('id')))
  })
  r.get('/access/:dataset/:id/people', (c) => {
    c.header('Cache-Control', 'private, no-store')
    return c.json(app.sharing.candidates(ctxOf(c), c.req.param('id'), c.req.query('q') ?? ''))
  })
  r.patch('/access/:dataset/:id', { dryRun: true }, async (c) => {
    const ctx = ctxOf(c)
    const b = await h.body(c)
    return c.json(app.sharing.update(ctx, c.req.param('id'), { ...b, dryRun: h.bool(c.req.query().dryRun) || b.dryRun === true }))
  })
}
