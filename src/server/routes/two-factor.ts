// TES-835: two-factor authentication required by policy (src/auth/two-factor-policy.ts).
//
//   GET   /v1/auth/two-factor                         what the policies ask of you: state, deadline, the prompt
//   POST  /v1/auth/two-factor/remind-later            "Remind me tomorrow" (people in the Studio; never past the deadline)
//   GET   /v1/instance/two-factor                     the server's policy, the counts and who lacks it (instance admins)
//   PATCH /v1/instance/two-factor                     { required, roles?, graceDays?, dryRun? }
//   POST  /v1/instance/two-factor/reminders           { userIds?, dryRun? }: email the people without it
//   …/v1/organizations/:oid/two-factor[/reminders]    the same for an organization (its administrators)
//   …/v1/projects/:pid/two-factor[/reminders]         the same for a project (admin permission)
//
// MCP: get_settings / update_settings { section: "twoFactor" } at every scope; reminders through call_api.
import type { Context } from 'hono'
import { metByProvider } from '../../auth/sso/reach.ts' // TES-582
import type { App } from '../context.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { SepareError, badRequest } from '../../lib/errors.ts'
import { BUILTIN_ROLES } from '../../identity/service.ts'
import { twoFactorReminderEmail } from '../../email/templates.ts'
import {
  LEVEL_ROLES, instancePolicy, nextPolicy, organizationPolicy, peopleOf, policyOut, projectPolicy, requirementFor, requirementView, storePolicy, twoFactorChanged,
  type PolicyLevel, type StoredPolicy,
} from '../../auth/two-factor-policy.ts'

const DAY_MS = 86_400_000
/** One reminder a day per person, however many administrators press the button. */
const REMINDER_GAP_MS = DAY_MS
/** The most people one answer lists (counts always cover everyone). */
const LIST_MAX = 1000

interface Level { level: PolicyLevel; id: string | null; name: string; policy: StoredPolicy | null; activity: { organizationId?: string; projectId?: string }; checkRole?: (r: string) => string; roleOptions: { id: string; name: string }[] }

export function registerTwoFactor(http: Http, app: App, h: Helpers) {
  const id = app.identity

  // ---------------------------------------------------------------- the person
  /** TES-582: the organization whose provider asks for a second factor itself, in a session of its single sign-on. */
  const metIn = (c: Context<Env>) => { const s = c.get('session'); return s ? metByProvider(app, s) : null }
  http.get('/v1/auth/two-factor', (c) => {
    const u = h.userOf(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(requirementView(app, u, metIn(c)))
  })
  http.post('/v1/auth/two-factor/remind-later', (c) => {
    const u = h.userOf(c)
    if (!c.get('session') || c.get('internal')) throw new SepareError(403, 'people_only', 'Remind me tomorrow is for a person signed in to the Studio', { hint: 'Agents and tokens have no prompt to postpone' })
    const r = requirementFor(app, u, metIn(c))
    if (r.state !== 'grace') {
      const overdue = r.state === 'overdue'
      const hint = overdue ? 'POST /v1/auth/2fa/setup, then POST /v1/auth/2fa/enable { code }' : 'GET /v1/auth/two-factor shows what the policies ask of you'
      throw new SepareError(409, 'two_factor_not_pending', overdue ? 'The grace period has ended: set up two-factor authentication now' : 'There is no two-factor setup to postpone', { hint, details: { state: r.state, deadline: r.deadline } })
    }
    const until = new Date(Math.min(Date.now() + DAY_MS, Date.parse(r.deadline!))).toISOString()
    id.store.snoozeTwoFactor(u.id, until)
    return c.json(requirementView(app, u, metIn(c)))
  })

  // ---------------------------------------------------------------- the levels
  const instanceLevel = (c: Context<Env>): Level => {
    h.levelCaller(c, 'instance')
    return { level: 'instance', id: null, name: 'This server', policy: instancePolicy(app), activity: {}, roleOptions: [{ id: 'admin', name: 'Instance admins' }] }
  }
  const orgLevel = (c: Context<Env>, write: boolean): Level => {
    const o = h.levelCaller(c, 'organization', { write, limited: false, organizationToken: true }).org!.organization
    return { level: 'organization', id: o.id, name: o.name, policy: organizationPolicy(o), activity: { organizationId: o.id },
      roleOptions: LEVEL_ROLES.organization!.map((r) => ({ id: r, name: `${r[0].toUpperCase()}${r.slice(1)}s` })) }
  }
  const projectLevel = (c: Context<Env>): Level => {
    const a = h.levelCaller(c, 'project').access!
    const p = app.project(a.projectId)
    const oid = id.orgs.ofProject(p.id)
    return { level: 'project', id: p.id, name: p.name, policy: projectPolicy(p), activity: { projectId: p.id },
      checkRole: (r) => { const ref = id.roleRef(p.id, r); return ref.roleId ?? ref.orgRoleId ?? ref.role },
      roleOptions: [...BUILTIN_ROLES.map((r) => ({ id: r as string, name: r })), ...id.store.roles(p.id).map((r) => ({ id: r.id, name: r.name })), ...(oid ? id.store.orgRoles(oid).map((r) => ({ id: r.id, name: r.name })) : [])] }
  }

  /** A level's answer: its policy, the counts and the people without two-factor authentication (covered first). */
  const view = (l: Level, policy = l.policy) => {
    const { people, counts } = peopleOf(app, l.level, l.id, policy)
    const missing = people.filter((p) => !p.twoFactor).sort((a, b) => Number(b.covered) - Number(a.covered) || (a.deadline ?? '').localeCompare(b.deadline ?? '') || a.email.localeCompare(b.email))
    return { level: l.level, id: l.id, name: l.name, policy: policyOut(policy), roleOptions: l.roleOptions, counts, people: missing.slice(0, LIST_MAX), truncated: missing.length > LIST_MAX }
  }

  const routes = (base: string, levelOf: (c: Context<Env>, write: boolean) => Level) => {
    http.get(`${base}/two-factor`, (c) => {
      c.header('Cache-Control', 'private, no-store')
      return c.json(view(levelOf(c, false)))
    })
    http.patch(`${base}/two-factor`, { dryRun: true }, async (c) => {
      const l = levelOf(c, true)
      const b = await h.body(c)
      if (Array.isArray(b)) throw badRequest('Send a JSON object', undefined, '{ "required": true, "roles": ["administrator"], "graceDays": 7, "dryRun": true }')
      const dryRun = b.dryRun === true || h.bool(c.req.query('dryRun'))
      const u = c.get('principal').kind === 'user' ? h.userOf(c) : null
      const next = nextPolicy(l.level, l.policy, b, u?.id ?? null, l.checkRole)
      const after = view(l, next)
      if (dryRun) return c.json({ ...after, dryRun: true, changed: JSON.stringify(policyOut(next)) !== JSON.stringify(policyOut(l.policy)) })
      storePolicy(app, l.level, l.id, next)
      app.activity.record({ action: 'auth.2fa.policy_updated', ...l.activity, actor: c.get('principal'), target: { type: l.level, id: l.id ?? 'two-factor', label: l.name },
        details: { level: l.level, required: !!next, roles: next?.roles ?? null, graceDays: next?.graceDays ?? null, affected: after.counts.coveredOff,
          before: l.policy ? { roles: l.policy.roles, graceDays: l.policy.graceDays } : null } })
      return c.json(after)
    })
    http.post(`${base}/two-factor/reminders`, { dryRun: true }, async (c) => {
      const l = levelOf(c, true)
      const b = await h.body(c)
      if (b.userIds !== undefined && (!Array.isArray(b.userIds) || b.userIds.some((x: unknown) => typeof x !== 'string'))) throw badRequest('userIds must be a list of user ids', undefined, 'Leave userIds out to remind everyone here without two-factor authentication')
      const dryRun = b.dryRun === true || h.bool(c.req.query('dryRun'))
      const { people } = peopleOf(app, l.level, l.id, l.policy)
      const byId = new Map(people.map((p) => [p.id, p]))
      const wanted: string[] = b.userIds ? [...new Set(b.userIds as string[])] : people.filter((p) => !p.twoFactor).map((p) => p.id)
      const sent: { id: string; email: string; required: boolean; deadline: string | null }[] = []
      const skipped: { id: string; email?: string; reason: 'not_here' | 'two_factor_on' | 'reminded_recently' }[] = []
      const now = Date.now()
      const by = c.get('principal').kind === 'user' ? h.userOf(c) : null
      for (const uid of wanted) {
        const p = byId.get(uid)
        if (!p) { skipped.push({ id: uid, reason: 'not_here' }); continue }
        if (p.twoFactor) { skipped.push({ id: uid, email: p.email, reason: 'two_factor_on' }); continue }
        if (p.remindedAt && now - Date.parse(p.remindedAt) < REMINDER_GAP_MS) { skipped.push({ id: uid, email: p.email, reason: 'reminded_recently' }); continue }
        const user = app.admin.userById(uid)
        if (!user) { skipped.push({ id: uid, reason: 'not_here' }); continue }
        const r = requirementFor(app, user)
        sent.push({ id: uid, email: p.email, required: r.required, deadline: r.deadline })
        if (dryRun) continue
        id.store.noteTwoFactorReminder(uid, by?.id ?? null)
        void id.mailer.send(twoFactorReminderEmail({ to: user.email, where: r.required ? r.sources[0].level === 'instance' ? 'This Separe server' : r.sources[0].name : l.level === 'instance' ? 'this Separe server' : l.name,
          by: by ? by.name || by.email : null, required: r.required, deadline: r.deadline, url: `${app.config.publicUrl}/admin/account/security`,
          details: id.details({ to: user.email, by: by?.email ?? null }) }), { source: 'system', ref: { userId: uid } })
      }
      if (!dryRun && sent.length) {
        twoFactorChanged(app)
        app.activity.record({ action: 'auth.2fa.reminders_sent', ...l.activity, actor: c.get('principal'), target: { type: l.level, id: l.id ?? 'two-factor', label: l.name },
          details: { level: l.level, count: sent.length, users: sent.slice(0, 50).map((s) => s.email) } })
      }
      return c.json({ ...(dryRun ? { dryRun: true } : {}), sent, skipped })
    })
  }
  routes('/v1/instance', (c) => instanceLevel(c))
  routes('/v1/organizations/:oid', orgLevel)
  routes('/v1/projects/:pid', (c) => projectLevel(c))
}
