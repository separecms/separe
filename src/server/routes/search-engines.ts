// TES-765: Server admin › Search engines (src/server/search-engines.ts), for instance admins.
//
//   GET   /v1/instance/search-engines   the setting, the default, the header and the robots.txt it answers
//   PATCH /v1/instance/search-engines   { noindex?, indexMedia?, dryRun? }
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
  http.patch('/v1/instance/search-engines', async (c) => {
    h.instanceAdmin(c)
    const b = await h.body<Record<string, unknown>>(c)
    const r = updateSearchEngines(app, b, b.dryRun === true || h.bool(c.req.query('dryRun')))
    if (!r.dryRun && r.changed) app.activity.record({ action: 'instance.search_engines_updated', actor: c.get('principal'), target: { type: 'search_engines', id: 'instance' }, details: { noindex: r.settings.noindex, indexMedia: r.settings.indexMedia } })
    return c.json(r)
  })
}
