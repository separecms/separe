// TES-281 (WS-E): project secrets for automation steps ({ "secret": "NAME" } in http.request / webhook.send).
// Values are write-only: they are encrypted at rest (SEPARE_SECRET_KEY) and never returned, logged or put in run logs.
//   GET    /v1/projects/:pid/automation-secrets        names, hints (last four characters of long values), hosts, dates
//   PUT    /v1/projects/:pid/automation-secrets/:name  { value, hosts? } → 201 created | 200 updated; { hosts } alone
//          changes the hosts of a stored secret (project admin, TES-450)
//   DELETE /v1/projects/:pid/automation-secrets/:name
// Writes are a person's, in a Studio session (TES-951, src/auth/agent-boundaries.ts); agents and tokens read the list.
// Permission: automations:write. Writes and deletes are refused in an archived project. The automation routes, MCP tools and CLI are WS-M's (src/server/routes/automations.ts).
import type { App } from '../context.ts'
import { automations } from '../../automations/service.ts'
import type { Http, Helpers } from './shared.ts'

export function registerAutomationSecrets(http: Http, app: App, h: Helpers) {
  const { access, body } = h
  const ctx = (c: Parameters<typeof access>[0]) => ({ access: access(c, c.req.param('pid')!) })

  http.get('/v1/projects/:pid/automation-secrets', (c) => {
    const secrets = automations(app).listSecrets(ctx(c))
    c.header('Cache-Control', 'no-store')
    return c.json({ secrets })
  })
  http.put('/v1/projects/:pid/automation-secrets/:name', async (c) => {
    const b = await body<{ value?: unknown; hosts?: unknown }>(c)
    const r = automations(app).putSecret(ctx(c), c.req.param('name')!, b.value, b.hosts)
    return c.json({ secret: { name: r.name }, status: r.status }, r.status === 'created' ? 201 : 200)
  })
  http.delete('/v1/projects/:pid/automation-secrets/:name', (c) => {
    automations(app).deleteSecret(ctx(c), c.req.param('name')!)
    return c.json({ ok: true })
  })
}
