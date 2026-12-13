// Server admin › Database & storage (2026-11-16): read-only statistics of the instance's databases (sizes by area and by table), for
// instance admins and (TES-475) `ops` instance tokens. TES-642: no table browser or row preview; rows are read with
// sqlite3 or psql on the server.
// MCP: get_instance_status { part: "database" } (src/mcp/tools/instance-status.ts). Logic: src/store/inspect/. Guide: docs/self-hosting/database.md.
// TES-460 (0.79): maintenance actions (GET/POST /v1/instance/database/maintenance, src/store/maintenance/). Instance
// admins only; heavy actions need the step-up confirmation (people only); agents run the light ones with confirm: true.
import { allowWhilePaused } from '../read-only.ts' // TES-460
import type { Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import { databaseOverview } from '../../store/inspect/index.ts'
import { instancePermissions } from '../../auth/permissions.ts'
import { checkMaintenance, maintenanceView, planMaintenance, startMaintenance, waitForRun } from '../../store/maintenance/index.ts'
import { requireStepUp } from '../../auth/step-up.ts'
import { SepareError } from '../../lib/errors.ts'
import { callScope } from '../../activity/scope.ts'
import { currentRequest } from '../../identity/request.ts'

/** The longest a POST waits for the run to finish (`wait`, seconds); the Studio polls instead. */
const MAX_WAIT_S = 60

export function registerDatabase(http: Http, app: App, h: Helpers) {
  const D = '/v1/instance/database'
  // TES-475: an `ops` instance token reads the statistics too (true: the caller is an instance admin).
  const admin = (c: Parameters<Helpers['instanceAdmin']>[0]) => { const p = h.instanceOps(c); c.header('Cache-Control', 'no-store'); return instancePermissions(p).has('instance:admin') }

  http.get(D, async (c) => {
    admin(c)
    return c.json(await databaseOverview(app, { refresh: h.bool(c.req.query('refresh')) }))
  })

  // TES-460: maintenance. The list (an `ops` instance token reads it too, like the statistics) and one action.
  http.get(`${D}/maintenance`, (c) => {
    // Paths and process ids are for instance admins; an `ops` instance token reads the rest.
    return c.json(maintenanceView(app, { full: admin(c) }))
  })

  http.post(`${D}/maintenance`, async (c) => {
    const me = h.instanceAdmin(c) // a person who is an instance admin, or their agent; never an instance token
    c.header('Cache-Control', 'no-store')
    const p = c.get('principal')
    if (p.kind === 'user' && p.seeAs) throw new SepareError(403, 'see_as_not_allowed', 'Database maintenance is not possible while you see Separe as another user', { hint: 'Exit "See as" and run it as yourself' })
    const b = await h.body<Record<string, unknown>>(c)
    if (b.dryRun === true) return c.json(planMaintenance(app, b))
    const { def } = checkMaintenance(app, b)
    if (b.confirm !== true) {
      throw new SepareError(400, 'confirmation_required', `Send confirm: true to run ${def.title.toLowerCase()} on the ${String(b.database ?? 'main')} database`, { hint: 'Run it with dryRun: true first to see the estimate and what stands in the way' })
    }
    // Heavy actions (full VACUUM, REINDEX, VACUUM FULL): a person confirms it's them; agents, tokens and MCP calls are refused.
    if (def.heavy) await requireStepUp(c, app, h, me, b, { hint: 'Confirm with your password or a two-factor code, or with a link by email. Heavy maintenance is for people in the Studio or the CLI on the server; agents run the light actions' })
    const req = currentRequest()
    const run = startMaintenance(app, { action: b.action, database: b.database }, { actor: p, via: callScope() ? 'mcp' : req.meta?.().via ?? 'api', ip: req.ip })
    const wait = Math.min(MAX_WAIT_S, Math.max(0, Number(b.wait) || 0))
    const out = (wait ? await waitForRun(app, run.id, wait * 1000) : null) ?? run
    return c.json({ run: out }, out.status === 'running' ? 202 : 200)
  })
  allowWhilePaused(http, 'POST', '/v1/instance/database/maintenance') // TES-460: answers while saving is paused
}
