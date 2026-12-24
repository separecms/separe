// TES-630: get_instance_status, one read of how this server stands, for instance admins (and ops instance tokens).
// FAM-7 (0.121): one tool with `part` (it absorbed get_instance_database, check_updates and list_file_moves); the default
// is a summary, one line per part with its state and the call for more. Each part is the route the Studio reads, called
// as the credential, so the route decides who may read it. Check from outside (call_api POST /v1/instance/site-address/check-outside) reaches outside and stays
// its own tool. Routes: src/server/routes/{doctor,onboarding,site-address,storage,database,modules,updates,file-moves}.ts.
import { registerGlobalToolProvider, toolHelpers, ANN, type GlobalTool } from '../registry.ts'
import { callApi } from '../dispatch.ts'
import { opsPrincipalOf } from '../credential.ts' // TES-475
import { SepareError } from '../../lib/errors.ts'
import { DOCTOR_CHECKS } from '../../setup/doctor.ts'
import { modulesView } from '../../server/routes/modules.ts'
import type { Principal } from '../../auth/permissions.ts'
import type { App } from '../../server/context.ts'

const STATUS_PARTS = ['health', 'setup', 'storage', 'site_address', 'maintenance', 'modules', 'database', 'updates', 'file_moves'] as const
type Part = (typeof STATUS_PARTS)[number]
type Obj = Record<string, any>

const noInstance = () => new SepareError(403, 'forbidden', 'get_instance_status needs an instance admin\'s agent credential (with admin permission) or an ops instance token', {
  details: { required: 'instance:admin' }, hint: 'Create a personal agent token under Account → Connections, or ask an instance admin for an ops instance token (Server admin › Security › API). A project\'s own modules: get_project_context',
})

/** 0.121: a part the credential may not read (the route's generic hint, "ask a project admin", misled ops tokens). */
const PART_DENIED = 'This part needs an instance admin\'s agent credential (a personal agent token or an account connection with admin); an ops instance token reads health, maintenance, modules, database, updates and file_moves'

/** One part: the route the Studio reads, as the credential. */
function readPart(app: App, p: Principal, part: Part, a: Obj): Promise<unknown> | unknown {
  if (part === 'health') return callApi(app, p, { method: 'GET', path: '/v1/instance/doctor', query: { offline: '1', only: Array.isArray(a.checks) && a.checks.length ? a.checks.join(',') : undefined } })
  if (part === 'setup') return callApi(app, p, { method: 'GET', path: '/v1/instance/setup' })
  if (part === 'storage') return callApi(app, p, { method: 'GET', path: '/v1/instance/storage' })
  if (part === 'site_address') return callApi(app, p, { method: 'GET', path: '/v1/instance/site-address' })
  if (part === 'maintenance') return callApi(app, p, { method: 'GET', path: '/v1/instance/database/maintenance' })
  if (part === 'database') return callApi(app, p, { method: 'GET', path: '/v1/instance/database', query: { refresh: a.refresh ? '1' : undefined } })
  if (part === 'updates') return callApi(app, p, { method: 'GET', path: '/v1/instance/updates', query: { refresh: a.refresh ? '1' : undefined } })
  if (part === 'file_moves') return callApi(app, p, { method: 'GET', path: '/v1/instance/file-moves' })
  return modulesView(app)
}

/** SIZE-6: one line per part (its state), so the default answer stays small. */
function line(part: Part, r: Obj): Obj {
  if (part === 'health') return { state: r.summary?.fail ? 'fail' : r.summary?.warn ? 'warn' : 'ok', ...r.summary, problems: (r.checks ?? []).filter((c: Obj) => c.status === 'fail' || c.status === 'warn').map((c: Obj) => c.id) }
  if (part === 'setup') { const items = r.checklist?.items ?? []; return { done: items.filter((i: Obj) => i.done).length, total: items.length, open: items.filter((i: Obj) => !i.done).map((i: Obj) => i.id) } }
  if (part === 'storage') return { database: r.database?.kind, reachable: r.database?.reachable, media: r.media?.kind, analytics: r.analytics?.kind, analyticsAvailable: r.analytics?.available }
  if (part === 'site_address') return { url: r.url, source: r.source, projectHosts: r.projectHosts?.domain ?? null }
  if (part === 'maintenance') return { engine: r.engine, running: r.running ? r.running.action ?? true : null }
  if (part === 'modules') { const m = r.modules ?? []; return { on: m.filter((x: Obj) => x.enabled).map((x: Obj) => x.name), off: m.filter((x: Obj) => !x.enabled).map((x: Obj) => x.name) } }
  if (part === 'database') return { engine: r.engine, bytes: r.bytes?.databases ?? null, migrationsPending: r.migrations?.pending?.length ?? 0, freeDiskBytes: r.disk?.freeBytes ?? null }
  if (part === 'updates') return { status: r.status, current: r.current, latest: r.latest, updateAvailable: r.updateAvailable }
  return { status: r.status, waiting: r.summary?.total ?? 0, stillPublic: r.summary?.stillPublic ?? 0 }
}

registerGlobalToolProvider(({ app, credential: cred, catalog }): GlobalTool[] => {
  if (!opsPrincipalOf(cred) && !catalog) return []
  return [{
    name: 'get_instance_status', toolset: 'instance', title: 'Instance status', group: 'instance', perm: 'admin', annotations: { title: 'Instance status', ...ANN.read },
    // The manual of each part is in docs/reference/mcp-tools/instance.md, not in every tools/list.
    description: 'How this Separe server stands (instance admins; ops instance tokens read health, maintenance, modules, database, updates and file_moves). Without part: a summary, one line per part with its state. part returns one in full: ' +
      'health (the checks of `separe doctor` without outbound calls, each ok, warn, fail or skip with a hint; checks narrows it), setup (what is left of the server setup), storage (database, media storage and the database of the analytics), ' +
      'site_address (address, project hosts, reach probe, being a probe for others: call_api PUT /v1/instance/site-address, …/base-domain, …/reach-probe, …/serve-probe), maintenance (database actions: call_api POST /v1/instance/database/maintenance), modules (on or off for the server and why: update_settings { scope: "instance", section: "modules" }), ' +
      'database (sizes by area and table, migrations, disk; never rows), updates (newer Separe releases from the daily check and the steps to run on the host, such as sudo separe-server upgrade --version v<x> on a Docker server by the install script; the server never updates itself) and file_moves (files that wait to follow their document\'s visibility: call_api POST /v1/instance/file-moves/retry). ' +
      'refresh: true measures the database again, or checks the registry now for updates (an outbound call). A part you may not read answers { error, hint }.',
    inputSchema: toolHelpers.obj({
      part: { type: 'string', enum: ['summary', ...STATUS_PARTS], description: 'One part in full (default summary)' },
      checks: { type: 'array', items: { type: 'string', enum: [...DOCTOR_CHECKS] }, description: 'health: run only these checks' },
      refresh: { type: 'boolean', description: 'database: measure again; updates: check the registry now (outbound)' },
    }),
    // A registry check reaches outside Separe: judged as a write by the agent policy (it can be held for approval).
    policyFor: (a) => (a.part === 'updates' && a.refresh === true ? { group: 'instance', readOnly: false } : undefined),
    run: async (a) => {
      const p = opsPrincipalOf(cred); if (!p) throw noInstance()
      const part = (a.part ?? 'summary') as Part | 'summary'
      if (part !== 'summary' && !(STATUS_PARTS as readonly string[]).includes(part)) throw new SepareError(400, 'invalid_arguments', `Unknown part ${JSON.stringify(part)}`, { details: { parts: STATUS_PARTS }, hint: `part takes summary, ${STATUS_PARTS.join(', ')}` })
      if (a.checks && part !== 'health') throw new SepareError(400, 'invalid_arguments', 'checks narrows part "health" only', { hint: 'Pass part: "health" with checks' })
      if (part !== 'summary') {
        try { return { [part]: await readPart(app, p, part, a) } } catch (e) {
          if (e instanceof SepareError && e.status === 403) throw new SepareError(403, e.code, e.message, { details: e.details, hint: PART_DENIED })
          throw e
        }
      }
      const out: Obj = {}
      for (const x of STATUS_PARTS) {
        try { out[x] = line(x, await readPart(app, p, x, {}) as Obj) } catch (e) {
          const se = e as SepareError
          out[x] = { error: se.code ?? 'error', ...(se.status === 403 ? { hint: PART_DENIED } : se.hint ? { hint: se.hint } : {}) }
        }
      }
      return { ...out, hint: 'get_instance_status { part } returns one part in full' }
    },
  }]
})
