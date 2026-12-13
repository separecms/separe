// TES-700: the settings of the client details module, one route pair per level. TES-838: the routes are core: `ip` is
// the IP policy of every log (src/client-details/settings.ts addressMode) and works while the module is off there; the
// module's other keys then answer 404 module_disabled with how to turn it on.
//
//   GET   /v1/instance/client-details               instance admins
//   PATCH /v1/instance/client-details               { forms?, security?, ip?, retentionDays?, dryRun? } (null: the default)
//   GET   /v1/organizations/:oid/client-details     organization administrators
//   PATCH /v1/organizations/:oid/client-details     the same keys, within the instance's cap
//   GET   /v1/projects/:pid/client-details          project admins
//   PATCH /v1/projects/:pid/client-details          the same keys, within the instance's cap; retentionDays only through
//                                                   PATCH /v1/projects/:pid/retention { clientDetails } (TES-823, Data retention)
//
// Every answer: { level, settings (what this level stored), effective (what is in effect here), cap (the instance's ip
// and retentionDays, the most any level may choose), defaults, geoip (whether a country source exists), canManage,
// module: { enabled, source } (the client_details switch here: off, only ip applies) }.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Env, Http, Helpers } from './shared.ts'
import type { Principal } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { can } from '../../auth/permissions.ts'
import { orgCaller } from '../../organizations/access.ts'
import { geoip } from '../../firewall/geoip.ts'
import { trustedProxies } from '../../identity/request.ts'
import {
  CLIENT_DETAILS_DEFAULTS, effectiveClientDetails, instanceClientDetails, instanceEffective, mergeClientDetails, organizationClientDetails, projectClientDetails,
  setInstanceClientDetails, setOrganizationClientDetails, setProjectClientDetails, type ClientDetailsSettings, type ClientLevel,
} from '../../client-details/settings.ts'
import { runClientRetention } from '../../client-details/record.ts'
import { moduleOff, moduleStates } from '../../modules.ts'
import { guardRetention } from './retention.ts'

interface Target { level: ClientLevel; pid: string | null; oid: string | null; manage: boolean; principal: Principal }

export function registerClientDetails(http: Http, app: App, h: Helpers) {
  const target = (c: Context<Env>, level: ClientLevel, write = false): Target => {
    const principal = c.get('principal')
    if (level === 'project') {
      const a = h.access(c, c.req.param('pid')!)
      h.need(a, 'admin')
      return { level, pid: a.projectId, oid: null, manage: can(a, 'admin'), principal }
    }
    if (level === 'organization') {
      // TES-714: a credential limited to some projects reads these settings (no project data) and changes none.
      const caller = orgCaller(app, principal, c.req.param('oid')!, 'administrator', { limited: !write })
      return { level, pid: null, oid: caller.organization.id, manage: !caller.readOnly && !caller.projects, principal }
    }
    h.instanceAdmin(c)
    return { level, pid: null, oid: null, manage: true, principal }
  }
  const stored = (t: Target): ClientDetailsSettings => (t.level === 'project' ? projectClientDetails(app, t.pid!) : t.level === 'organization' ? organizationClientDetails(app, t.oid) : instanceClientDetails(app))
  // TES-838: the module switch at this level (source: the level that decided, as in GET …/modules).
  const moduleOf = (t: Target) => {
    const m = moduleStates(app, t.pid ?? undefined, t.oid).find((x) => x.name === 'client_details')!
    return { enabled: m.enabled, source: m.source }
  }
  const view = (t: Target, settings = stored(t), effective = effectiveClientDetails(app, { projectId: t.pid, organizationId: t.oid })) => {
    const cap = instanceEffective(app)
    return {
      level: t.level, settings, effective, cap: { ip: cap.ip, retentionDays: cap.retentionDays }, defaults: CLIENT_DETAILS_DEFAULTS, canManage: t.manage, module: moduleOf(t),
      // Where a country comes from: a trusted proxy's geo header (SEPARE_TRUSTED_PROXIES) or the local database (SEPARE_GEOIP_DB).
      geoip: { database: !!geoip(), trustedProxy: trustedProxies().any },
    }
  }

  const get = (level: ClientLevel) => (c: Context<Env>) => c.json(view(target(c, level)))
  const patch = (level: ClientLevel) => async (c: Context<Env>) => {
    const t = target(c, level, true)
    if (!t.manage) throw new SepareError(403, 'forbidden', 'Changing the client details settings needs an administrator', { details: { required: 'admin' }, hint: 'Ask an administrator of this level to change them; you can read them' })
    const b = await h.body(c)
    const { dryRun, ...change } = (b ?? {}) as Record<string, unknown>
    // TES-838: while the module is off here only the IP policy can change; the other keys belong to the module.
    const moduleKeys = Object.keys(change).filter((k) => k !== 'ip')
    if (moduleKeys.length && !moduleOf(t).enabled) {
      const off = moduleOff(app, 'client_details', t.pid ?? undefined)
      throw new SepareError(404, 'module_disabled', `The Client details module is off here: only ip can be changed while it is off (sent: ${moduleKeys.join(', ')})`, {
        details: { module: 'client_details', keys: moduleKeys, allowed: ['ip'], ...(t.pid ? { projectId: t.pid } : {}) },
        hint: `Send { "ip": "truncated" | "hashed" | "none" } alone, or turn the module on first. ${off.hint}` })
    }
    const next = mergeClientDetails(stored(t), change, level, level === 'instance' ? null : instanceEffective(app)) // invalid values first
    // TES-823: a project's retention is set on Data retention (PATCH …/retention { clientDetails }); null on a project without
    // its own value changes nothing. The organization's and the server's stay here: they are the defaults and the cap.
    if (level === 'project' && 'retentionDays' in change && !(change.retentionDays === null && stored(t).retentionDays === undefined)) {
      guardRetention(c, t.pid!, 'clientDetails', 'retentionDays', change.retentionDays, effectiveClientDetails(app, { projectId: t.pid }).retentionDays)
    }
    if (dryRun === true || h.bool(c.req.query('dryRun'))) return c.json({ ...view(t, next, effectiveClientDetails(app, { projectId: t.pid, organizationId: t.oid }, { level, settings: next })), dryRun: true })
    if (level === 'project') setProjectClientDetails(app, t.pid!, next)
    else if (level === 'organization') setOrganizationClientDetails(app, t.oid!, next)
    else setInstanceClientDetails(app, next)
    runClientRetention(app) // a shorter retention applies at once
    app.activity.ipModeChanged?.() // TES-823: the activity and request logs keep addresses by this policy
    app.activity.record({ action: 'client_details.settings_updated', category: 'settings', projectId: t.pid, organizationId: t.oid ?? undefined, actor: t.principal,
      target: { type: 'settings', id: 'clientDetails' }, details: { changed: Object.keys(change), settings: next } })
    return c.json(view(t))
  }

  http.get('/v1/instance/client-details', get('instance'))
  http.patch('/v1/instance/client-details', patch('instance'))
  http.get('/v1/organizations/:oid/client-details', get('organization'))
  http.patch('/v1/organizations/:oid/client-details', patch('organization'))
  http.get('/v1/projects/:pid/client-details', get('project'))
  http.patch('/v1/projects/:pid/client-details', patch('project'))
}
