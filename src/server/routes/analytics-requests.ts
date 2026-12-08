// TES-357: request detail (registered by registerAnalytics).
//   GET    /v1/projects/:pid/analytics/requests/:id            analytics:read (stack traces and internal error messages: admins)
//   …and the same under /v1/instance/analytics/… for instance admins (the instance view).
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Filter } from '../../analytics/store.ts'
import type { EffectiveAnalytics } from '../../analytics/settings.ts'
import { SepareError } from '../../lib/errors.ts'
import { analytics } from '../../analytics/index.ts'
import { can, isSuperadmin } from '../../auth/permissions.ts'
import { fingerprint } from '../../analytics/fingerprint.ts'
import { queryOfRequest, requestPeriod } from '../../analytics/requests.ts'
import type { Env, Http, Helpers } from './shared.ts'

type Reader = (c: Context<Env>, pid: string | null) => { filter: Filter; settings: EffectiveAnalytics }

export function registerAnalyticsRequests(http: Http, app: App, h: Helpers, reader: Reader) {
  const col = () => analytics(app)

  /** Is the viewer an admin of the scope (project admin, or instance admin for the instance view)? */
  const scopeAdmin = (c: Context<Env>, pid: string | null): boolean => {
    const p = c.get('principal')
    if (isSuperadmin(p)) return true
    if (pid === null) return false
    try { return can(h.access(c, pid), 'admin') } catch { return false }
  }
  const rowId = (c: Context<Env>) => {
    const id = Number(c.req.param('id'))
    if (!Number.isInteger(id) || id <= 0) throw new SepareError(404, 'not_found', `Request ${c.req.param('id')} not found`, { hint: 'The id is the number from GET …/analytics/requests; an X-Request-Id is found with ?requestId=<id> (MCP list_analytics_requests { id } takes either)' })
    return id
  }
  const missing = (id: number) => new SepareError(404, 'not_found', `Request ${id} not found`, {
    hint: 'It may be outside your datasets or past the retention period (settings.analytics.retentionDays). List requests with GET …/analytics/requests',
  })

  // ---------------------------------------------------------------------------------------------- detail
  const detail = (c: Context<Env>, pid: string | null) => {
    const { filter } = reader(c, pid)
    const collector = col()
    collector.flush()
    const id = rowId(c)
    const store = collector.store()
    const row = store.request(filter, id)
    if (!row) throw missing(id)
    const admin = scopeAdmin(c, pid)
    // Internal error messages and stack traces are for admins; other readers see what the client saw.
    if (!admin) {
      row.stack = null
      if (row.error === 'internal_error') row.errorMessage = 'Internal server error'
    }
    let query: Record<string, unknown> | null = null
    const q = queryOfRequest(row)
    if (q || row.fingerprint) {
      const stored = row.fingerprint && row.project ? store.queryText(row.project, row.fingerprint) : null
      query = {
        fingerprint: row.fingerprint ?? (q ? fingerprint(q.text).id : null),
        text: q?.text ?? stored?.sample ?? null, params: q?.params ?? (row.params as Record<string, unknown> | null) ?? null,
        source: q?.source ?? (stored ? 'sample' : null), normalized: stored?.text ?? (q ? fingerprint(q.text).text : null),
      }
    }
    return c.json({
      request: row,
      query,
      navigation: store.neighbours(filter, requestPeriod(c.req.query()), id),
      related: store.related(filter, row),
    })
  }

  for (const [base, pidOf] of [['/v1/projects/:pid/analytics', (c: Context<Env>) => c.req.param('pid')!], ['/v1/instance/analytics', () => null]] as const) {
    http.get(`${base}/requests/:id`, (c) => detail(c, pidOf(c)))
  }
}
