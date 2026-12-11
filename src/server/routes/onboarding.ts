// WS-O (onboarding): instance health checks (the same checks as `separe doctor`) and the project's "Getting started"
// checklist. MCP: get_instance_status (src/mcp/tools/instance-status.ts); the checklist is in get_project_context. Guide: docs/self-hosting/install-and-configure.md.
import type { Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import { SepareError } from '../../lib/errors.ts'
import { runDoctor, DOCTOR_CHECKS } from '../../setup/doctor.ts'
import { onboardingStatus, setDismissed } from '../../setup/onboarding.ts'
import { resetWelcome, updateWelcome, welcomeState } from '../../setup/welcome.ts' // TES-778

export function registerOnboarding(http: Http, app: App, h: Helpers) {
  // Instance admins (TES-475: and `ops` instance tokens): the report names paths, hosts and configuration problems (never secret values).
  http.get('/v1/instance/doctor', async (c) => {
    h.instanceOps(c)
    c.header('Cache-Control', 'no-store')
    const only = c.req.query('only')?.split(',').map((s) => s.trim()).filter(Boolean)
    const bad = only?.filter((id) => !(DOCTOR_CHECKS as readonly string[]).includes(id))
    if (bad?.length) throw new SepareError(400, 'unknown_check', `Unknown check: ${bad.join(', ')}`, { details: { checks: DOCTOR_CHECKS }, hint: `Use ids from: ${DOCTOR_CHECKS.join(', ')}` })
    return c.json(await runDoctor({ app, where: 'server', offline: h.bool(c.req.query('offline')), only }))
  })

  http.get('/v1/projects/:pid/onboarding', (c) => {
    const p = c.get('principal')
    if (p.kind === 'anonymous') throw new SepareError(401, 'unauthorized', 'Authentication required') // public datasets are readable; the checklist is not
    const a = h.access(c, c.req.param('pid')); h.need(a, 'content:read')
    const userId = p.kind === 'user' ? p.user.id : p.kind === 'token' ? p.token.userId ?? null : null
    return c.json(onboardingStatus(app, a.projectId, userId, a))
  })
  http.put('/v1/projects/:pid/onboarding', async (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'content:read')
    const p = c.get('principal')
    const userId = p.kind === 'user' ? p.user.id : p.kind === 'token' ? p.token.userId ?? null : null
    if (!userId) throw new SepareError(400, 'onboarding_needs_user', 'Dismissing the checklist is per person; this credential acts for no user', { hint: 'Use a session or a personal agent token, or read the checklist with GET only' })
    const b = await h.body<{ dismissed?: unknown }>(c)
    if (typeof b.dismissed !== 'boolean') throw new SepareError(400, 'bad_request', 'dismissed must be true or false', { hint: 'PUT { "dismissed": true } hides the card; false shows it again' })
    setDismissed(app, a.projectId, userId, b.dismissed)
    return c.json(onboardingStatus(app, a.projectId, userId, a))
  })

  // TES-778: a person's first minutes (the welcome, the agent step, the tour), kept per person (src/setup/welcome.ts).
  // The person's own state: a session or a credential that acts for them ("See as" is refused for /v1/auth/ routes).
  http.get('/v1/auth/onboarding', (c) => {
    c.header('Cache-Control', 'private, no-store')
    return c.json(welcomeState(app, h.userOf(c)))
  })
  http.patch('/v1/auth/onboarding', async (c) => c.json(updateWelcome(app, h.userOf(c), await h.body(c))))
  // Start over: the welcome and the tour show again at the next visit.
  http.delete('/v1/auth/onboarding', (c) => {
    const u = h.userOf(c)
    resetWelcome(app, u.id, u.id)
    return c.json(welcomeState(app, u))
  })
  // A project admin starts a member's welcome over (Settings › Members, the row's menu).
  http.delete('/v1/projects/:pid/members/:uid/onboarding', (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'admin')
    const uid = c.req.param('uid')
    const user = app.admin.userById(uid)
    if (!user || !app.identity.grantFor(a.projectId, uid)) {
      throw new SepareError(404, 'not_member', `User ${uid} is not a member of this project`, { details: { userId: uid }, hint: `GET /v1/projects/${a.projectId}/members lists the members and their ids` })
    }
    const by = a.principal.kind === 'user' ? a.principal.user.id : 'token'
    resetWelcome(app, uid, by)
    app.activity.record({ action: 'member.onboarding_reset', projectId: a.projectId, actor: a, target: { type: 'user', id: uid, label: user.email }, details: { email: user.email } })
    return c.json({ ok: true, welcome: { due: true } })
  })
}
