// TES-765: Server admin › Site address › Search engines (src/server/search-engines.ts), for instance admins.
//
//   GET   /v1/instance/search-engines   the setting, the default, what each kind of path answers and robots.txt
//   PATCH /v1/instance/search-engines   { hideMedia?, dryRun? }
//
// MCP: get_settings / update_settings { scope: "instance", section: "searchEngines" } (these routes).
import type { App } from '../context.ts'
import type { Http, Helpers } from './shared.ts'
import { describeSearchEngines, updateSearchEngines } from '../search-engines.ts'

export function registerSearchEngines(http: Http, app: App, h: Helpers) {
  http.get('/v1/instance/search-engines', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(describeSearchEngines(app))
  })
  http.patch('/v1/instance/search-engines', { dryRun: true }, async (c) => {
    h.instanceAdmin(c)
    const b = await h.body<Record<string, unknown>>(c)
    const r = updateSearchEngines(app, b, b.dryRun === true || h.bool(c.req.query('dryRun')))
    if (!r.dryRun && r.changed) app.activity.record({ action: 'instance.search_engines_updated', actor: c.get('principal'), target: { type: 'search_engines', id: 'instance' }, details: { hideMedia: r.settings.hideMedia } })
    return c.json(r)
  })
}
