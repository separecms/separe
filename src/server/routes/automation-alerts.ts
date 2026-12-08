// TES-281 (0.10, WS-K): failure alerts of automations (settings.alerts; src/automations/alerts.ts).
//   GET  /v1/projects/:pid/automation-alerts?state=open,acknowledged,resolved   automations:read  (default: open,acknowledged)
//   POST /v1/projects/:pid/automation-alerts/:automationId/acknowledge         automations:write
import type { App } from '../context.ts'
import { SepareError } from '../../lib/errors.ts'
import { automationAlerts, type AlertState } from '../../automations/alerts.ts'
import type { Http, Helpers } from './shared.ts'

const STATES = ['open', 'acknowledged', 'resolved']

export function registerAutomationAlerts(http: Http, app: App, h: Helpers) {
  const ctx = (c: Parameters<Helpers['access']>[0], perm: 'automations:read' | 'automations:write') => {
    const access = h.access(c, c.req.param('pid')!)
    h.need(access, perm) // 401 for anonymous, 403 without the permission
    c.header('Cache-Control', 'private, no-store')
    return { access, project: app.project(access.projectId) }
  }
  http.get('/v1/projects/:pid/automation-alerts', (c) => {
    const x = ctx(c, 'automations:read')
    const state = c.req.query('state')?.split(',').map((s) => s.trim()).filter(Boolean)
    for (const s of state ?? []) if (!STATES.includes(s)) throw new SepareError(400, 'bad_request', `state must be one of ${STATES.join(', ')}`, { hint: 'e.g. ?state=open or ?state=open,acknowledged (the default)' })
    return c.json({ alerts: automationAlerts(app).list(x, { state: state as AlertState[] | undefined }) })
  })
  http.post('/v1/projects/:pid/automation-alerts/:automationId/acknowledge', (c) => {
    return c.json(automationAlerts(app).acknowledge(ctx(c, 'automations:write'), c.req.param('automationId')!))
  })
}
