// TES-517 (B8): saved views, one route set for every kind (src/views/saved.ts): documents (table and board views of a
// document type), activity and analytics (saved filters of a log), and TES-779 pin (a person's pins of the calm
// Studio's sidebar in a project, src/views/pins.ts: scope project:<id>, body { target, label?, position?, dataset? }).
//   GET    /v1/views/:kind?scope=&dataset=&type=        the views the caller may see
//   GET    /v1/views/:kind/:id?scope=&dataset=          one view (documents: also "default.<type>.<layout>")
//   PUT    /v1/views/:kind/:id?scope=&dataset=&dryRun   create or replace; the body is the kind's definition
//   POST   /v1/views/:kind?scope=&dataset=&dryRun       the same with "id" in the body; an activity or analytics
//                                                        filter needs no id (the same name again replaces its query)
//   DELETE /v1/views/:kind/:id?scope=&dataset=&dryRun
// `scope` is project:<id> for documents (with `dataset`, default: the project's default dataset) and
// project:<id>, organization:<id> or instance for activity and analytics. `scope`, `dataset` and `dryRun` may also
// be in the body. Permissions are the kind's: documents need content:read (shared views content:write),
// filters read access to their log. The rows of a documents view: src/server/routes/views.ts.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { isObj } from '../../lib/json.ts'
import { SavedViews, viewKind, type ViewCaller } from '../../views/saved.ts'
import { assertScopeOpen } from '../../auth/sso/reach.ts'
import type { Env, Http, Helpers } from './shared.ts'

export function registerSavedViews(http: Http, app: App, h: Helpers) {
  const svc = new SavedViews(app)
  const caller = (c: Context<Env>): ViewCaller => ({
    principal: c.get('principal'),
    access: (pid) => h.accessInside(c, pid),
    need: (a, perm, dataset) => h.need(a, perm as never, dataset),
    instanceAdmin: () => { h.instanceAdmin(c) },
  })
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  /** scope, dataset and dryRun from the query string, else from the body. A place the session does not open is refused here. */
  const place = (c: Context<Env>, b?: Record<string, unknown>) => {
    const scope = c.req.query('scope') || str(b?.scope)
    assertScopeOpen(app, c.get('principal'), scope)
    return { scope, dataset: c.req.query('dataset') || str(b?.dataset), dryRun: h.bool(c.req.query('dryRun')) || b?.dryRun === true }
  }
  const nostore = (c: Context<Env>) => c.header('Cache-Control', 'private, no-store')
  const save = async (c: Context<Env>, id?: string) => {
    const kind = viewKind(c.req.param('kind'))
    const b = await h.body(c)
    const at = place(c, isObj(b) ? b : undefined)
    const r = svc.save(caller(c), kind, id ?? (isObj(b) ? str(b.id) : undefined), b, at)
    return c.json(r, r.created && !at.dryRun ? 201 : 200)
  }

  http.get('/v1/views/:kind', (c) => {
    const r = svc.list(caller(c), viewKind(c.req.param('kind')), { ...place(c), type: c.req.query('type') || undefined })
    nostore(c)
    return c.json(r)
  })
  http.get('/v1/views/:kind/:id', (c) => {
    const r = svc.get(caller(c), viewKind(c.req.param('kind')), c.req.param('id'), place(c))
    nostore(c)
    return c.json(r)
  })
  http.post('/v1/views/:kind', (c) => save(c))
  http.put('/v1/views/:kind/:id', (c) => save(c, c.req.param('id')))
  http.delete('/v1/views/:kind/:id', (c) => c.json(svc.delete(caller(c), viewKind(c.req.param('kind')), c.req.param('id'), place(c))))
}
