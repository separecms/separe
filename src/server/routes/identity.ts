// WS-B identity routes (TES-030…TES-036): the request context, account (reset, email change, sessions,
// TOTP 2FA), instance user administration, project members / invitations / custom roles, audit log, email diagnostics.
import { nameUpdate } from '../../identity/names.ts'
import { planMembers, applyPlan, planError, readEmails, readUserIds, inviteSummary, type InviteLine, type MemberOp, type PlanProblem } from '../../identity/bulk-members.ts' // TES-676, TES-715
import type { Context } from 'hono'
import { getCookie } from 'hono/cookie'
import type { App } from '../context.ts'
import { SepareError, badRequest, forbidden, notFound, unauthorized } from '../../lib/errors.ts'
import { moduleDisabled, moduleEnabled } from '../../modules.ts'
import { profiles } from '../../profiles/service.ts'
import { hashPassword } from '../../auth/password.ts'
import type { Role, User } from '../../store/types.ts'
import { USER_SORTS, type Invitation } from '../../store/sqlite/identity-store.ts'
import { readPaging, MAX_PAGE_SIZE, pageInfo, pageArray } from '../../lib/paging.ts' // TES-364
import { checkPassword, isOwnerRef, mustSignIn, type RoleRef } from '../../identity/service.ts'
import { requestContext, clientIp, currentRequest, geoCountry, type RequestMeta } from '../../identity/request.ts'
import { clientDetailsOf } from '../../client-details/record.ts' // TES-700
import { networkKey } from '../../lib/rate-limit.ts' // TES-598: IPv6 by /64
import { normalizeClient, uaClient, originOf, sourceOf } from '../../analytics/dims.ts' // 0.34 (TES-365): the request's surface
import { isEmail } from '../../email/mailer.ts'
import { checkNewAccount, createAccount } from '../../identity/accounts.ts' // TES-673
import { type Env, type Http, type Helpers, noStore, queryInt } from './shared.ts'
import { handOver, handOverEverywhere, handOverView, readHandOver } from '../../identity/handover.ts' // TES-985
import { checkProjectJoin } from '../../organizations/usage.ts' // 0.18 (WS-O1)
import { knownToOrganization } from '../../organizations/access.ts' // WS-O3 (O3-03)
import { securityNoticeEmail } from '../../email/templates.ts'
import { noticeInstanceAdmins, sessionsUrl } from '../../email/notices.ts' // TES-530, TES-596
import { principalText } from '../../email/details.ts' // 2026-12-01
import { deviceOf, type DeviceInfo } from '../../identity/device.ts' // TES-377
import type { ActivityEvent } from '../../activity/types.ts'
import { putSessionSettings, resetSessionSettings, resolveSessionSettings, sessionSettingsView } from '../../identity/session-settings.ts' // TES-429
import { SESSION_DEFAULTS } from '../../auth/sessions.ts'
import { endRemembered } from '../../auth/step-up-remember.ts' // TES-693
import { passwordSignInEnabled, requirePasswordSignIn } from '../../auth/sign-in-methods.ts' // TES-537
import { assertOwnAccount, belongsOnlyTo } from '../../auth/sso/reach.ts' // TES-582
import { assertNotLastEmergency } from '../../auth/sso/emergency.ts' // TES-582
import { requirementFor, twoFactorChanged, twoFactorDue } from '../../auth/two-factor-policy.ts' // TES-835
import { forgetDevices, revokeMagicLinks } from '../../auth/magic-link.ts' // TES-537
import { requireStepUp } from '../../auth/step-up.ts' // TES-537
import { isSuperadmin, parseTypeScope, reachOf, UNRESTRICTED, type TypeScope } from '../../auth/permissions.ts'
import { assertNoIdentity, assertWriteScopeAvailable, parseWriteScope, type WriteScope } from '../../auth/write-scope.ts' // TES-583
import { checkWriteScope, writeLimitOf, writeScopeWarnings } from '../../content/write-scope.ts'
import { memberForNonAdmin, seesEmailOf, seesMemberAccounts, seesMemberEmails } from '../../identity/member-view.ts'
import { agentAccessHeld, createdTokensNotice, recoverAccess, recoveryAnswer, recoveryDetails, recoverySentence, type Recovery } from '../../auth/credential-recovery.ts' // TES-597
import { bulkProjectInvite } from './members-bulk.ts' // feat/org-roles
import { confirmAdminRole, noticeAdminRole, roleAdministers } from '../../auth/credential-power.ts' // TES-596 (third review)
import { redactText } from '../../lib/redact.ts' // 0.121 (H): the message of a refused request in its activity event
import { cookieName } from '../../auth/cookie-name.ts' // TES-746: the port in the cookie name on loopback hosts
import { recordDenied as recordDeniedEvent } from '../../activity/outsiders.ts' // TES-743 (F1)

/** TES-364: sort keys of the project member list. */
const MEMBER_SORTS = ['name', 'email', 'role', 'joined', 'profile'] as const

export function registerIdentity(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool, instanceAdmin } = h
  /** TES-505: a list filter of ids (`?projectId=a,b` or `?projectId=a&projectId=b`), at most 100. */
  const idList = (c: Context<Env>, name: string): string[] | undefined => {
    const ids = [...new Set((c.req.queries(name) ?? []).flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean))]
    if (ids.length > 100) throw badRequest(`Too many ids in ${name} (${ids.length}, at most 100)`, undefined, `Filter by at most 100 ids at a time, comma-separated: ?${name}=<id>,<id>`)
    return ids.length ? ids : undefined
  }
  const id = app.identity
  const store = id.store

  // ---------------------------------------------------------------- request context (who asks, from where) for the activity log; refused writes
  http.use('*', async (c, next) => {
    // WS-O: in-process MCP dispatches keep the outer /mcp request's IP and user agent.
    // TES-361: an internal dispatch outside any request (a plugin's or automation's job) is recorded on its own.
    const internal = !!c.get('internal')
    const info = internal ? (requestContext.getStore() ?? { ip: null, userAgent: null, analytics: (c.get as (k: string) => unknown)('analytics'), meta: () => ({ requestId: null, via: 'plugin' as const, client: null }) })
      : { ip: clientIp(c), userAgent: c.req.header('user-agent') ?? null, analytics: (c.get as (k: string) => unknown)('analytics') /* WS-N */, meta: requestMeta(c, h) /* 0.34 */, country: () => geoCountry(c) /* 2026-12-01: email details */ }
    // TES-493: events of a request made while seeing as another user are recorded as "<admin> as <user>".
    const pr = c.get('principal')
    if (!internal && pr?.kind === 'user' && pr.seeAs) (info as { seeAs?: unknown }).seeAs = { id: pr.seeAs.id, admin: { id: pr.seeAs.admin.id, label: pr.seeAs.admin.name || pr.seeAs.admin.email }, user: { id: pr.user.id, label: pr.user.name || pr.user.email } }
    await requestContext.run(info, async () => {
      await next()
      if (!internal) recordDenied(c)
    })
  })

  /**
   * 0.34 (TES-365): a write request refused for lack of permission (401/403) by a signed-in user or a token is a denied
   * attempt in the activity log (MCP calls record their own; anonymous traffic is the firewall's and analytics' job).
   */
  const recordDenied = (c: Context<Env>) => {
    const status = c.res.status
    // TES-902: a write of a caller outside the project is refused with the 404 of an unknown project; it is recorded too.
    const refused = c.get('refusedAs') ?? status
    if ((refused !== 403 && refused !== 401) || !/^(POST|PUT|PATCH|DELETE)$/.test(c.req.method) || c.req.path === '/mcp' || c.req.path.startsWith('/mcp/')) return
    const principal = c.get('principal')
    if (!principal || principal.kind === 'anonymous') return
    const route = c.req.routePath && !c.req.routePath.endsWith('*') ? c.req.routePath : c.req.path
    const pid = /^\/(?:v1\/projects|p)\/([^/]+)/.exec(c.req.path)?.[1] ?? null
    const ds = /^\/p\/[^/]+\/[^/]+\/data\/[a-z]+\/([^/?]+)/.exec(c.req.path)?.[1] ?? null
    const meta = currentRequest()
    void c.res.clone().json().catch(() => null).then((body: any) => requestContext.run(meta, () => {
      const code = typeof body?.error?.code === 'string' ? body.error.code : status === 401 ? 'unauthorized' : 'forbidden'
      const project = pid ? app.admin.project(pid) : undefined
      // TES-743 (F1): a caller from outside the project's organization is named in the instance log only.
      recordDeniedEvent(app, {
        action: 'request.denied', category: 'security', outcome: 'denied', projectId: project?.id ?? null, dataset: project ? ds : null, actor: principal,
        target: { type: 'route', id: route }, details: { method: c.req.method, route, error: code, status, ...(body?.error?.details?.required ? { required: body.error.details.required } : {}),
          // 0.121 (H): what the caller was told, so the event says why (secret-looking values redacted, cut at 300 characters)
          ...(typeof body?.error?.message === 'string' ? { message: redactText(body.error.message).slice(0, 300) } : {}), ...(typeof body?.error?.hint === 'string' ? { hint: redactText(body.error.hint).slice(0, 300) } : {}) },
      })
    }))
  }
  // ---------------------------------------------------------------- helpers
  const sessionUser = (c: Context<Env>): User => {
    const p = c.get('principal')
    if (p.kind !== 'user') throw unauthorized('Sign in with a user account (API tokens cannot manage accounts)')
    return p.user
  }
  const actor = (c: Context<Env>) => c.get('principal')
  /** 2026-12-01: who made an administrator's change, for the Details block of the notice. */
  const adminLabel = (c: Context<Env>) => principalText(c.get('principal'), 'administrator') ?? 'An administrator'
  /** TES-537 (second review): a disabled account is not added to a project or an organization. */
  const disabledAccount = (email: string) => new SepareError(409, 'account_disabled', `${email} is disabled`, { hint: 'An instance admin enables the account first (Server admin › Users, PATCH /v1/instance/users/:id { "status": "active" })' })
  /** Show invite links to admins only when no email leaves the server (log transport) or sending failed. */
  const linkFor = (r: { inviteUrl: string; emailSent: boolean }) => (!id.mailer.delivers || !r.emailSent ? r.inviteUrl : undefined)
  const inviteOut = (i: Invitation) => ({ ...i, roleLabel: id.roleLabel(i) })
  const memberOut = (pid: string) => store.members(pid)
  /** 2026-12-04: whether a member's profile is public in the project; null while the profiles module is off there. */
  const profilePublicOf = (pid: string): ((uid: string) => boolean) | null => {
    if (!moduleEnabled(app, 'profiles', pid)) return null
    const rows = profiles(app).store.projectRows(pid)
    return (uid) => !!rows.get(uid)?.public
  }
  const findUser = (uid: string) => { const u = app.admin.userById(uid); if (!u) throw notFound('User', 'GET /v1/instance/users lists the users with their ids (MCP call_api)'); return u }
  /** TES-596: the "Confirm it's you" step-up for a new instance admin, a promotion, another person's password or second factor. */
  // TES-693: always asks (another account's credentials and instance admin rights outlast this session).
  const adminStepUp = (c: Context<Env>, me: User, b: Record<string, unknown>) => requireStepUp(c, app, h, me, b, { always: true })
  /** An agent credential: internal dispatch (MCP tools, call_api) or an agent acting as its user. */
  const agentCaller = (c: Context<Env>) => { const p = c.get('principal'); return !!c.get('internal') || (p.kind === 'user' && !!p.agent) }
  /** TES-596 (review): 403 human_required for an agent credential (people in the Studio only). */
  const humanOnly = (c: Context<Env>, what: string) => {
    if (agentCaller(c)) throw new SepareError(403, 'human_required', `${what} needs a person signed in to the Studio; agents cannot do this`, { hint: 'Ask an instance admin to do it in Server admin › Users' })
  }
  /** TES-596: every active instance admin hears about a new instance admin (it may be the only sign of a stolen session). */
  const noticeAdmins = (event: string, detail: string, by?: string) => noticeInstanceAdmins(app, event, detail, by)
  const isOwnerGrant = (g: { role: Role; custom?: unknown } | undefined) => g?.role === 'owner' && !g.custom
  /** TES-596 (third review): the member already has this built-in role or owner (nothing is given that administers more). */
  const sameOrHigher = (g: { role: Role; custom?: unknown } | undefined, ref: RoleRef) => !!g && !g.custom && (g.role === 'owner' || g.role === ref.role)
  const projectInvitation = (pid: string, iid: string) => {
    const inv = store.invitation(iid)
    if (!inv || inv.projectId !== pid) throw notFound('Invitation', 'GET /v1/projects/<project>/invitations lists the pending ones with their ids')
    return inv
  }

  // ================================================================ account (TES-033, TES-034)
  // TES-537: while password sign-in is off, password resets are off too (403 password_sign_in_disabled; stored passwords stay).
  http.post('/v1/auth/forgot-password', async (c) => {
    requirePasswordSignIn(app, 'Password reset')
    const b = await body(c)
    id.requestReset(String(b.email ?? ''), clientIp(c))
    return c.json({ ok: true, message: 'If an account exists for that email, we sent a link to reset the password.' })
  })
  // TES-680: the ticket travels in the body, never in a URL (proxy and CDN access logs keep request lines). Read-only.
  http.post('/v1/auth/reset-password/check', async (c) => {
    const b = await body(c)
    if (!id.limits.ticket.take(`peek|${networkKey(clientIp(c))}`).ok) throw new SepareError(429, 'rate_limited', 'Too many attempts; try again later')
    if (!passwordSignInEnabled(app)) return c.json({ valid: false, reason: 'password_sign_in_disabled' })
    return c.json({ valid: !!store.peekTicket(String(b.ticket ?? ''), 'reset') })
  })
  http.post('/v1/auth/reset-password', async (c) => {
    requirePasswordSignIn(app, 'Password reset')
    const b = await body(c)
    const r = await id.resetPassword(String(b.ticket ?? ''), String(b.password ?? ''), clientIp(c))
    return c.json({ ok: true, ...recoveryAnswer(r.recovery) }) // TES-597
  })

  http.get('/v1/auth/account', (c) => {
    const u = sessionUser(c)
    const t = store.totp(u.id)
    const full = app.admin.userByEmail(u.email)
    return c.json({
      user: u, hasPassword: !!full?.passwordHash,
      twoFactor: { enabled: !!t?.enabledAt, enabledAt: t?.enabledAt ?? null, recoveryCodesLeft: t?.enabledAt ? store.recoveryCodesLeft(u.id) : 0 },
      // TES-1008: what this session may not change (the routes refuse it): a session of single sign-on sets no password, and
      // no second factor while the account reaches further than that organization.
      closed: reachOf(u)?.only ? { password: true, twoFactorSetup: !belongsOnlyTo(app, u.id, reachOf(u)!.only!) } : null,
      // TES-582: a session limited to one organization shows itself, not where else the person is signed in.
      sessions: sessionsOut(app, u.id, getCookie(c, cookieName(c, 'separe_session')), false).filter((s) => s.current || !reachOf(u)?.only),
    })
  })
  http.get('/v1/auth/sign-ins', (c) => { const u = sessionUser(c); return c.json(signInsAnswer(app, u.id, c.req.query())) }) // TES-377
  http.post('/v1/auth/email', async (c) => {
    const u = sessionUser(c)
    const b = await body(c)
    if (!u.isInstanceAdmin) throw new SepareError(403, 'instance_admin_required', 'Only an instance admin can change an account\'s email address', { hint: 'Ask an instance admin to change it in Server admin › Users (PATCH /v1/instance/users/:id)' })
    await requireStepUp(c, app, h, u, { ...b, currentPassword: b.currentPassword ?? b.password }, { always: true }) // TES-537; TES-693: always asks
    return c.json({ ok: true, ...(await id.requestEmailChange(u, String(b.email ?? ''))) })
  })
  http.post('/v1/auth/confirm-email', async (c) => {
    const b = await body(c)
    const u = id.confirmEmailChange(String(b.ticket ?? ''), clientIp(c))
    endRemembered(app, u, 'email_changed') // TES-693
    return c.json({ ok: true, email: u.email })
  })

  // sessions
  http.get('/v1/auth/sessions', (c) => { const u = sessionUser(c); return c.json({ sessions: sessionsOut(app, u.id, getCookie(c, cookieName(c, 'separe_session')), false) }) })
  http.delete('/v1/auth/sessions/:sid', (c) => {
    const u = sessionUser(c)
    if (!store.revokeSession(u.id, c.req.param('sid'))) throw notFound('Session', 'The sessions list (GET /v1/auth/sessions, or Server admin › Users for a user) shows the ids')
    app.activity.record({ action: 'auth.session.revoked', actor: actor(c), target: { type: 'session', id: c.req.param('sid') } })
    return c.json({ ok: true })
  })
  http.post('/v1/auth/sessions/revoke-others', (c) => {
    const u = sessionUser(c)
    endRemembered(app, u, 'signed_out_everywhere') // TES-693: this session is asked again too
    const n = store.revokeSessions(u.id, getCookie(c, cookieName(c, 'separe_session')))
    forgetDevices(app.admin, u.id) // TES-537: "sign out everywhere": known browsers start over
    const rec = recoverAccess(app, u.id) // TES-597: and every agent credential that acts as the person
    app.activity.record({ action: 'auth.session.revoked', actor: actor(c), target: { type: 'user', id: u.id }, details: { count: n, others: true, ...recoveryDetails(rec) } })
    void id.mailer.send(securityNoticeEmail({ to: u.email, event: 'You signed out everywhere', detail: `Your Separe account was signed out of every other browser and device (${n} session${n === 1 ? '' : 's'}).${recoverySentence(rec)}`, more: createdTokensNotice(rec.createdTokens), url: sessionsUrl(app),
      details: id.details({ to: u.email, by: u.email, request: true }) }))
    return c.json({ ok: true, revoked: n, ...recoveryAnswer(rec) })
  })

  // TES-429: the session limits of the server (Server admin › Sign-in methods › Sessions); the environment locks the values it sets.
  http.get('/v1/instance/sessions', (c) => {
    instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(sessionSettingsView(app))
  })
  // TES-693: a longer "Don't ask again" (stepUpMinutes up, or on from 0) asks for a confirmation that a remembered one
  // never replaces (agents may: they never confirm, so they gain nothing). Shorter or off asks nothing.
  const stepUpLonger = (next: unknown) => typeof next === 'number' && next > resolveSessionSettings(app).settings.stepUpMinutes
  http.patch('/v1/instance/sessions', { dryRun: true }, async (c) => { // TES-517: PATCH merges (values left out keep their value)
    const me = instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const b = await body(c)
    if (!b || typeof b !== 'object' || Array.isArray(b)) throw badRequest('Send a JSON object', undefined, 'e.g. { "idleMinutes": 120, "rememberDays": 14, "maxDays": 60 }')
    const { dryRun: dry, currentPassword: _pw, code: _code, recoveryCode: _rc, ...patch } = b as Record<string, unknown>
    const dryRun = dry === true || c.req.query('dryRun') === 'true'
    if (!dryRun && stepUpLonger(patch.stepUpMinutes)) await requireStepUp(c, app, h, me, b, { always: true, agents: 'allow' })
    const r = putSessionSettings(app, patch, { dryRun })
    if (r.saved) app.activity.record({ action: 'instance.sessions_updated', actor: actor(c), target: { type: 'instance', id: 'sessions' }, details: { fields: r.fields, settings: r.effective } })
    return c.json({ ...sessionSettingsView(app), ...(r.dryRun ? { dryRun: true, effective: r.effective } : {}) })
  })
  http.delete('/v1/instance/sessions', async (c) => {
    const me = instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    if (stepUpLonger(SESSION_DEFAULTS.stepUpMinutes)) await requireStepUp(c, app, h, me, await body(c), { always: true, agents: 'allow' }) // TES-693
    resetSessionSettings(app)
    app.activity.record({ action: 'instance.sessions_reset', actor: actor(c), target: { type: 'instance', id: 'sessions' } })
    return c.json(sessionSettingsView(app))
  })

  // TOTP 2FA
  // TES-537: setting up needs a step-up confirmation; turning off and new recovery codes need a two-factor code.
  // TES-693: setup always asks (a remembered confirmation does not count), and every change of two-factor authentication
  // ends the remembered confirmations of the account.
  http.post('/v1/auth/2fa/setup', async (c) => { const u = sessionUser(c); assertOwnAccount(app, u); const b = await body(c); await requireStepUp(c, app, h, u, { ...b, currentPassword: b.currentPassword ?? b.password }, { noRecent: true, always: true }); return c.json(await id.startTwoFactor(u)) }) // TES-537 (second review): a passwordless account confirms with a link, not a recent sign-in
  http.post('/v1/auth/2fa/enable', async (c) => {
    const u = sessionUser(c)
    assertOwnAccount(app, u) // TES-582
    const b = await body(c)
    const r = await id.enableTwoFactor(u, b.code)
    // Other sessions were established with a single factor: sign them out.
    endRemembered(app, u, 'two_factor_changed') // TES-693
    store.revokeSessions(u.id, getCookie(c, cookieName(c, 'separe_session')))
    twoFactorChanged(app) // TES-835: a required setup is done (the session opens everything again)
    return c.json(r)
  })
  http.post('/v1/auth/2fa/disable', async (c) => { const u = sessionUser(c); const b = await body(c); if (!id.twoFactorEnabled(u.id)) throw new SepareError(409, 'not_enabled', 'Two-factor authentication is off'); assertNotLastEmergency(app, u); await requireStepUp(c, app, h, u, b, { codeOnly: 'any' }); await id.disableTwoFactor(u); endRemembered(app, u, 'two_factor_changed'); twoFactorChanged(app); return c.json({ ok: true }) })
  http.post('/v1/auth/2fa/recovery-codes', async (c) => { const u = sessionUser(c); const b = await body(c); if (!id.twoFactorEnabled(u.id)) throw new SepareError(409, 'not_enabled', 'Two-factor authentication is off'); await requireStepUp(c, app, h, u, b, { codeOnly: 'totp' }); const r = await id.regenerateRecoveryCodes(u); endRemembered(app, u, 'two_factor_changed'); return c.json(r) })

  // ================================================================ instance user administration (TES-036)
  http.get('/v1/instance/users', (c) => {
    instanceAdmin(c)
    const q = c.req.query()
    // TES-505: projectId and organizationId take one id, a comma-separated list or repeated parameters (members of any).
    if (q.twoFactor && q.twoFactor !== 'on' && q.twoFactor !== 'off') throw badRequest(`Unknown twoFactor filter "${q.twoFactor}"`, { allowed: ['on', 'off'] }, 'twoFactor=on or twoFactor=off') // TES-835
    const filter = { q: q.q, status: q.status, admins: bool(q.admins), projectIds: idList(c, 'projectId'), organizationIds: idList(c, 'organizationId'), twoFactor: q.twoFactor as 'on' | 'off' | undefined }
    // TES-364: page / pageSize / sort / order (the paging contract).
    const p = readPaging(q, { sorts: USER_SORTS, defaultSort: 'name', defaultOrder: 'asc' })
    const r = store.searchUsers({ ...filter, limit: p.pageSize, offset: p.offset, sort: p.sort, order: p.order })
    return c.json({ ...r, users: r.users.map((u) => ({ ...u, ...twoFactorDue(app, u) })), ...pageInfo(p, r.total) }) // TES-835: twoFactorRequired
  })
  http.get('/v1/instance/users/:id', (c) => {
    instanceAdmin(c)
    const u = findUser(c.req.param('id'))
    const full = app.admin.userByEmail(u.email)
    return c.json({ user: u, hasPassword: !!full?.passwordHash, twoFactor: id.twoFactorEnabled(u.id), projects: store.userProjects(u.id), sessions: store.sessions(u.id, app.admin.sessionLimits()).length,
      organizations: id.orgs.forUser(u.id).map(({ organization: o, role }) => ({ id: o.id, name: o.name, slug: o.slug, role })), // 0.18 (WS-O1)
      agentAccess: agentAccessHeld(app, u.id) }) // TES-597: what signing them out everywhere would revoke
  })
  http.post('/v1/instance/users', async (c) => {
    const me = instanceAdmin(c)
    const b = await body(c)
    const { email, password } = checkNewAccount(app, b) // TES-673: the checks of `separe-server users create` too; no password: an invitation
    // TES-596: a new instance admin (an account with a password, or an invitation link) is a lasting credential: confirm it is you.
    if (b.isInstanceAdmin) await adminStepUp(c, me, b)
    if (password) {
      const { user } = await createAccount(app, { email, password, name: String(b.name ?? ''), isInstanceAdmin: !!b.isInstanceAdmin, actor: actor(c), by: me.email })
      return c.json({ user }, 201)
    }
    const r = await id.invite({ project: null, email, instanceAdmin: !!b.isInstanceAdmin, inviter: me })
    return c.json({ invitation: inviteOut(r.invitation), inviteUrl: linkFor(r), emailSent: r.emailSent, emailError: r.emailError }, 201)
  })
  /** What follows a new status or instance admin right of an account (`u` as it was): sessions end on disable, and the activity. */
  const accountChanged = (c: Context<Env>, u: User, status: string | undefined, isInstanceAdmin: boolean | undefined, details: Record<string, unknown> = {}) => {
    if (status === 'disabled' && u.status !== 'disabled') { store.revokeSessions(u.id); revokeMagicLinks(app.admin, u.id); forgetDevices(app.admin, u.id); app.activity.record({ action: 'user.disabled', actor: actor(c), target: { type: 'user', id: u.id }, details: { email: u.email, ...details } }) }
    if (status === 'active' && u.status === 'disabled') app.activity.record({ action: 'user.enabled', actor: actor(c), target: { type: 'user', id: u.id }, details: { email: u.email, ...details } })
    if (isInstanceAdmin !== undefined && isInstanceAdmin !== u.isInstanceAdmin) app.activity.record({ action: isInstanceAdmin ? 'user.promoted' : 'user.demoted', actor: actor(c), target: { type: 'user', id: u.id }, details: { email: u.email, ...details } })
  }
  // TES-715: one instance role or status for many accounts, as PATCH /v1/projects/:pid/members and
  // PATCH /v1/organizations/:oid/members do for members: { userIds, role?: "instance-admin" | "user",
  // status?: "active" | "disabled", dryRun? }. All or nothing: any problem changes nobody, and the dry run lists them.
  http.patch('/v1/instance/users', { dryRun: true }, async (c) => {
    const me = instanceAdmin(c)
    const b = await body(c)
    const userIds = readUserIds(b.userIds)
    const role = b.roleId ?? b.role
    if (role !== undefined && role !== 'instance-admin' && role !== 'user') throw new SepareError(400, 'unknown_role', `Unknown instance role "${String(role)}"`, { details: { allowed: ['instance-admin', 'user'] }, hint: 'GET /v1/instance/roles lists them: instance-admin or user' })
    if (b.status !== undefined && !['active', 'disabled'].includes(b.status)) throw badRequest('status must be active or disabled')
    if (role === undefined && b.status === undefined) throw badRequest('role or status is required', undefined, 'Send { "userIds": ["usr_…"], "status": "disabled", "dryRun": true } (or "role": "instance-admin" | "user"); GET /v1/instance/users lists the ids')
    const agent = agentCaller(c)
    const wantAdmin = role === undefined ? undefined : role === 'instance-admin'
    const label = (admin: boolean) => (admin ? 'instance-admin' : 'user')
    const problems: PlanProblem[] = []
    const changes: { userId: string; email: string | null; name: string | null; action: 'change' | 'unchanged'; from: { role: string; status: string } | null; to: { role: string; status: string } | null }[] = []
    const users = new Map<string, User>()
    let adminsAfter = store.instanceAdminCount()
    for (const uid of userIds) {
      const u = app.admin.userById(uid)
      if (!u) { problems.push({ status: 404, code: 'not_found', message: `User ${uid} not found`, userId: uid, hint: 'Leave it out (GET /v1/instance/users lists the users with their ids)' }); continue }
      users.set(uid, u)
      const toAdmin = wantAdmin ?? u.isInstanceAdmin
      // An invited account keeps its status until it is used (as PATCH /v1/instance/users/:id).
      const toStatus = b.status === undefined || (b.status === 'active' && u.status === 'invited') ? u.status : b.status as User['status']
      const from = { role: label(u.isInstanceAdmin), status: u.status }
      const to = { role: label(toAdmin), status: toStatus }
      const action = from.role === to.role && from.status === to.status ? 'unchanged' : 'change'
      changes.push({ userId: uid, email: u.email, name: u.name, action, from, to })
      if (action === 'unchanged') continue
      if (uid === me.id && (toStatus === 'disabled' || !toAdmin)) problems.push({ status: 400, code: 'bad_request', message: 'You cannot disable or demote yourself', userId: uid, hint: 'Leave yourself out, or ask another instance admin' })
      if (agent && from.role !== to.role) problems.push({ status: 403, code: 'human_required', message: `Granting or removing instance admin rights (${u.email}) needs a person signed in to the Studio; agents cannot do this`, userId: uid, hint: 'Ask an instance admin to do it in Server admin › Users' })
      const was = u.isInstanceAdmin && u.status === 'active'
      const will = toAdmin && toStatus === 'active'
      if (was !== will) adminsAfter += will ? 1 : -1
    }
    if (adminsAfter < 1) problems.push({ status: 400, code: 'bad_request', message: 'The instance needs at least one active instance admin', hint: 'Leave an active instance admin out of the change' })
    const plan = { ok: !problems.length, role: role === undefined ? null : String(role), status: b.status ?? null, changes, problems,
      counts: { change: changes.filter((x) => x.action === 'change').length, unchanged: changes.filter((x) => x.action === 'unchanged').length } }
    if (bool(c.req.query('dryRun')) || b.dryRun === true) return c.json({ dryRun: true, changed: false, ...plan })
    if (problems.length) {
      const first = problems[0]
      throw new SepareError(first.status, first.code, problems.length > 1 ? `${first.message} (and ${problems.length - 1} more problem(s))` : first.message, { details: { problems, changes }, ...(first.hint ? { hint: first.hint } : {}) })
    }
    const changed = changes.filter((x) => x.action === 'change')
    // TES-596: instance admin rights (a promotion, or a disabled instance admin back) are confirmed by the person.
    const promoted = changed.filter((x) => x.from!.role === 'user' && x.to!.role === 'instance-admin')
    if (promoted.length || changed.some((x) => x.from!.status === 'disabled' && x.to!.status === 'active' && x.to!.role === 'instance-admin')) await adminStepUp(c, me, b)
    for (const x of changed) {
      const u = users.get(x.userId)!
      const status = x.to!.status === u.status ? undefined : x.to!.status
      const isInstanceAdmin = x.to!.role === x.from!.role ? undefined : x.to!.role === 'instance-admin'
      app.admin.updateUser(u.id, { isInstanceAdmin, status: status as User['status'] | undefined })
      accountChanged(c, u, status, isInstanceAdmin, { bulk: true })
    }
    if (promoted.length) {
      const who = promoted.map((x) => x.email).join(', ')
      noticeAdmins(`${who} ${promoted.length > 1 ? 'were' : 'was'} made instance admin${promoted.length > 1 ? 's' : ''}`, `${me.email} gave ${who} instance admin rights on this server.`, me.email)
    }
    return c.json({ dryRun: false, changed: changed.length > 0, ...plan, changes: changes.map((x) => ({ ...x, ...(users.has(x.userId) ? { user: app.admin.userById(x.userId) } : {}) })) })
  })
  http.patch('/v1/instance/users/:id', async (c) => {
    const me = instanceAdmin(c)
    const u = findUser(c.req.param('id'))
    const b = await body(c)
    const self = u.id === me.id
    const p = c.get('principal')
    const agent = p.kind === 'user' && !!p.agent
    if (b.status !== undefined && !['active', 'disabled'].includes(b.status)) throw badRequest('status must be active or disabled')
    if (self && (b.status === 'disabled' || b.isInstanceAdmin === false)) {
      throw new SepareError(400, 'bad_request', 'You cannot disable or demote yourself', { hint: 'Ask another instance admin to do it' })
    }
    if (u.isInstanceAdmin && u.status === 'active' && (b.status === 'disabled' || b.isInstanceAdmin === false) && store.instanceAdminCount() <= 1) throw badRequest('The instance needs at least one active instance admin')
    // TES-377: email and password. Agents may rename people and change the address of people who are not instance
    // admins; passwords, instance admin rights and instance admins' addresses are for people signed in to the Studio.
    const human = (what: string) => { if (agent) throw new SepareError(403, 'human_required', `${what} needs a person signed in to the Studio; agents cannot do this`, { hint: 'Ask an instance admin to do it in Server admin › Users' }) }
    if (b.isInstanceAdmin !== undefined && !!b.isInstanceAdmin !== u.isInstanceAdmin) human('Granting or removing instance admin rights')
    let email: string | undefined
    if (b.email !== undefined && b.email !== null) {
      email = String(b.email).trim().toLowerCase()
      if (!isEmail(email)) throw badRequest('A valid email is required')
      if (email === u.email) email = undefined
      else {
        // TES-596 (review): anyone's address (then Forgot password takes the account): people only, with step-up.
        human('Changing another account\'s email address')
        const other = app.admin.userByEmail(email)
        if (other && other.id !== u.id) throw new SepareError(409, 'email_taken', 'That email address is already used by another account', { hint: 'Use another address, or delete the other account first' })
      }
    }
    let newPassword: string | undefined
    if (b.password !== undefined && b.password !== null && b.password !== '') {
      human('Setting a password')
      requirePasswordSignIn(app, 'Setting a password') // TES-537
      if (self) throw new SepareError(400, 'bad_request', 'Change your own password in Account › Security', { hint: 'Account › Security asks for your current password' })
      newPassword = checkPassword(b.password)
    }
    // TES-537 (second review): your own address changes only through Account (POST /v1/auth/email, confirmed by a link to
    // the new address); another instance admin's address or password needs your step-up confirmation.
    if (self && email) throw new SepareError(403, 'use_account_email', 'Change your own email address in Account › Profile', { hint: 'Account › Profile › Change email (POST /v1/auth/email) confirms it is you and the new address' })
    // TES-596: so does giving someone instance admin rights and setting anyone's password (a lasting way in for whoever holds the session).
    const promote = b.isInstanceAdmin !== undefined && !!b.isInstanceAdmin && !u.isInstanceAdmin
    const enableAdmin = b.status === 'active' && u.status === 'disabled' && u.isInstanceAdmin // TES-596 (review): a disabled instance admin back
    if (email || newPassword || promote || enableAdmin) await adminStepUp(c, me, b)
    const passwordHash = newPassword ? await hashPassword(newPassword) : undefined // after the confirmation: a refused request costs no hash
    let rec: Recovery | undefined // TES-597
    const status = b.status === 'active' && u.status === 'invited' ? undefined : b.status
    const named = nameUpdate(u, b) // 2026-12-04: a name, or the name in parts
    app.admin.updateUser(u.id, { ...named, isInstanceAdmin: b.isInstanceAdmin === undefined ? undefined : !!b.isInstanceAdmin, status })
    if (email) {
      store.setUserEmail(u.id, email)
      app.activity.record({ action: 'user.email_changed', actor: actor(c), target: { type: 'user', id: u.id }, details: { from: u.email, to: email } })
      endRemembered(app, u, 'admin_changed_account', { actor: { kind: 'user', id: me.id, label: me.email } }) // TES-693
      // The old address hears about it: it may be the only way the person learns that the account moved.
      void id.mailer.send(securityNoticeEmail({ to: u.email, event: 'Your email address was changed', detail: `An administrator changed the email address of your Separe account to ${email}. Sign in with the new address from now on.`, url: sessionsUrl(app),
        details: id.details({ to: u.email, by: adminLabel(c), more: [{ label: 'New address', value: email }] }) }))
    }
    if (passwordHash) {
      // An invited account becomes active with its first password (as a reset link does).
      app.admin.updateUser(u.id, { passwordHash, ...(u.status === 'invited' ? { status: 'active' as const } : {}) })
      const revoked = store.revokeSessions(u.id)
      store.invalidateTickets(u.id, 'reset')
      rec = recoverAccess(app, u.id) // TES-597: a new password is a recovery: agent credentials end too
      app.activity.record({ action: 'user.password_set', actor: actor(c), target: { type: 'user', id: u.id }, details: { email: email ?? u.email, sessionsRevoked: revoked, ...recoveryDetails(rec) } })
      void id.mailer.send(securityNoticeEmail({ to: email ?? u.email, event: 'Your password was changed', detail: `An administrator set a new password for your Separe account, and all sessions were signed out.${recoverySentence(rec).replace('connect your agents again', 'connect them again')}`, more: createdTokensNotice(rec.createdTokens), url: sessionsUrl(app),
        details: id.details({ to: email ?? u.email, by: adminLabel(c) }) }))
    }
    accountChanged(c, u, status, b.isInstanceAdmin === undefined ? undefined : !!b.isInstanceAdmin)
    if (promote) noticeAdmins(`${email ?? u.email} was made an instance admin`, `${me.email} gave ${email ?? u.email} instance admin rights on this server.`, me.email)
    if ((named.name !== undefined && named.name !== u.name) || named.names !== undefined) app.activity.record({ action: 'user.updated', actor: actor(c), target: { type: 'user', id: u.id }, details: { name: named.name ?? u.name, ...(named.names !== undefined ? { nameParts: named.names ? Object.keys(named.names).filter((k) => k !== 'display') : null } : {}) } })
    return c.json({ user: app.admin.userById(u.id), ...(rec ? recoveryAnswer(rec) : {}) })
  })
  /** TES-985: the projects an account reaches as a member (or as an administrator of their organization), with the caller's access. */
  const placesOf = (c: Context<Env>, u: User) => app.admin.listProjects().filter((p) => id.grantFor(p.id, u.id)).map((p) => access(c, p.id))
  http.get('/v1/instance/users/:id/hand-over', (c) => {
    instanceAdmin(c)
    const u = findUser(c.req.param('id'))
    noStore(c)
    return c.json(handOverView(app, placesOf(c, u), [u.id]))
  })
  http.delete('/v1/instance/users/:id', { dryRun: true }, async (c) => {
    const me = instanceAdmin(c)
    const u = findUser(c.req.param('id'))
    const b = await body(c)
    const over = readHandOver(b.handOver)
    const dryRun = b.dryRun === true || bool(c.req.query('dryRun'))
    const assertDeletable = () => {
      if (me.id === u.id) throw badRequest('You cannot delete yourself')
      if (u.isInstanceAdmin && u.status === 'active' && store.instanceAdminCount() <= 1) throw badRequest('The instance needs at least one active instance admin')
      const soleOwner = store.userProjects(u.id).filter((p) => p.role === 'owner' && !p.roleId && store.ownerCount(p.id) <= 1)
      if (soleOwner.length && !bool(c.req.query('force'))) {
        throw new SepareError(409, 'sole_owner', `${u.email} is the only owner of ${soleOwner.length} project(s)`, { details: { projects: soleOwner.map((p) => ({ id: p.id, name: p.name })) }, hint: 'Make someone else owner first, or pass ?force=true (instance admins keep access)' })
      }
    }
    assertDeletable()
    const handed = over ? { handedOver: await handOverEverywhere(app, (pid) => access(c, pid), placesOf(c, u).map((a) => a.projectId), u.id, over, { dryRun }) } : {}
    if (dryRun) return c.json({ dryRun: true, ...handed })
    if (over) assertDeletable() // again: owners may have changed while it handed over
    app.admin.deleteUser(u.id)
    app.activity.record({ action: 'user.deleted', actor: actor(c), target: { type: 'user', id: u.id }, details: { email: u.email } })
    return c.json({ ok: true, ...handed })
  })
  http.post('/v1/instance/users/:id/reset-link', async (c) => {
    const me = instanceAdmin(c)
    const u = findUser(c.req.param('id'))
    const b = await body(c)
    if (u.status === 'disabled') throw badRequest('Enable the user first')
    requirePasswordSignIn(app, 'Password reset') // TES-537
    // TES-537 (second review): never a reset link for yourself (Account › Security), and a step-up confirmation for an instance admin's.
    if (u.id === me.id) throw new SepareError(403, 'use_account_password', 'Change your own password in Account › Security', { hint: 'Account › Security confirms it is you first. Lost it? Sign out and use Forgot password' })
    // TES-596 (review): whoever holds a reset link sets the password: people only, with step-up, for every account.
    humanOnly(c, 'A password reset link')
    await adminStepUp(c, me, b)
    const r = await id.adminResetLink(u, actor(c), !!b.send)
    return c.json(r)
  })
  http.post('/v1/instance/users/:id/sessions/revoke', async (c) => {
    instanceAdmin(c)
    const u = findUser(c.req.param('id'))
    const b = await body(c)
    if (b.revokeAgentAccess !== undefined && typeof b.revokeAgentAccess !== 'boolean') throw badRequest('revokeAgentAccess must be true or false', undefined, 'true (the default for people) also revokes the user\'s personal agent tokens and connected apps')
    // TES-597: a person signing someone out everywhere ends their agent credentials too (the default); an agent never
    // revokes another person's agent credentials (it signs the sessions out only, and asking for more is 403).
    if (b.revokeAgentAccess === true) humanOnly(c, 'Revoking another person\'s agent tokens and connected apps')
    const n = store.revokeSessions(u.id)
    forgetDevices(app.admin, u.id) // TES-537
    const revoke = b.revokeAgentAccess ?? !agentCaller(c)
    const rec = recoverAccess(app, u.id, revoke)
    app.activity.record({ action: 'auth.session.revoked', actor: actor(c), target: { type: 'user', id: u.id }, details: { count: n, byAdmin: true, ...recoveryDetails(rec) } })
    if (revoke) void id.mailer.send(securityNoticeEmail({ to: u.email, event: 'An administrator signed you out everywhere', detail: `An administrator signed your Separe account out of every browser and device.${recoverySentence(rec)}`, more: createdTokensNotice(rec.createdTokens), url: sessionsUrl(app),
      details: id.details({ to: u.email, by: adminLabel(c) }) }))
    return c.json({ ok: true, revoked: n, ...recoveryAnswer(rec) })
  })
  // TES-377: sign-in history and active sessions of a user (IP addresses in the instance's activity IP mode).
  http.get('/v1/instance/users/:id/sign-ins', (c) => {
    instanceAdmin(c)
    const u = findUser(c.req.param('id'))
    return c.json(signInsAnswer(app, u.id, c.req.query()))
  })
  http.get('/v1/instance/users/:id/sessions', (c) => {
    const me = instanceAdmin(c)
    const u = findUser(c.req.param('id'))
    return c.json({ sessions: sessionsOut(app, u.id, u.id === me.id ? getCookie(c, cookieName(c, 'separe_session')) : undefined, true) })
  })
  http.delete('/v1/instance/users/:id/sessions/:sid', (c) => {
    instanceAdmin(c)
    const u = findUser(c.req.param('id'))
    if (!store.revokeSession(u.id, c.req.param('sid'))) throw notFound('Session', 'The sessions list (GET /v1/auth/sessions, or Server admin › Users for a user) shows the ids')
    app.activity.record({ action: 'auth.session.revoked', actor: actor(c), target: { type: 'user', id: u.id }, details: { session: c.req.param('sid'), email: u.email, byAdmin: true } })
    return c.json({ ok: true })
  })
  http.delete('/v1/instance/users/:id/2fa', async (c) => {
    const me = instanceAdmin(c)
    const u = findUser(c.req.param('id'))
    if (!id.twoFactorEnabled(u.id)) throw new SepareError(409, 'not_enabled', 'Two-factor authentication is off for this user')
    // TES-596: anyone's second factor (with the password, or a reset link, the account is taken): people only, with step-up.
    humanOnly(c, 'Resetting two-factor authentication')
    await adminStepUp(c, me, await body(c))
    store.disableTotp(u.id)
    store.revokeSessions(u.id)
    twoFactorChanged(app) // TES-835
    app.activity.record({ action: 'auth.2fa.reset', actor: actor(c), target: { type: 'user', id: u.id }, details: { email: u.email } })
    // TES-835 (5): the person hears about it (a reset by someone who took over an admin account would go unnoticed).
    const required = requirementFor(app, u)
    void id.mailer.send(securityNoticeEmail({ to: u.email, event: 'Two-factor authentication was reset',
      detail: `An administrator (${me.email}) turned off two-factor authentication on your Separe account, and every session was signed out. ${required.required ? 'Your account must have it: you set it up again the next time you sign in.' : 'Set it up again in Account › Security.'}`,
      url: `${app.config.publicUrl}/admin/account/security`, buttonLabel: 'Open Account › Security', ifNotYou: 'If you did not ask for this, contact your administrator at once.', details: id.details({ to: u.email, by: me.email }) }))
    return c.json({ ok: true })
  })

  // TES-715 (FAM-9): the instance level has the members (users), invitations and roles of the project and organization
  // levels, for instance admins only (call_api reaches them for an instance admin's agent credential).
  const instanceInvitation = (invitationId: string) => {
    const inv = store.invitation(invitationId)
    if (!inv || inv.projectId || inv.organizationId) throw notFound('Invitation', 'GET /v1/instance/invitations lists the instance invitations with their ids')
    return inv
  }
  http.get('/v1/instance/roles', (c) => {
    instanceAdmin(c)
    // The two roles an account has on the instance; project and organization roles are under those levels.
    const count = (admins: boolean) => store.searchUsers({ admins, limit: 1 }).total
    const admins = count(true) // users: the accounts of each role, whatever their status
    return c.json({ roles: [
      { id: 'instance-admin', name: 'Instance admin', builtin: true, description: 'Runs the server: users, organizations, projects, instance settings and every project.', users: admins, set: 'isInstanceAdmin: true (PATCH /v1/instance/users/:id or POST /v1/instance/invitations, a person with a step-up confirmation)' },
      { id: 'user', name: 'User', builtin: true, description: 'An account: it reaches what its project and organization roles give it.', users: count(false) - admins, set: 'isInstanceAdmin: false' },
    ] })
  })
  /**
   * TES-715: POST /v1/instance/invitations with `emails`: one invitation per new address, all with or all without
   * instance admin rights; `dryRun` answers the plan. An address with an account is `member`, a pending one `invited`.
   */
  const bulkInstanceInvite = async (c: Context<Env>, me: User, b: Record<string, any>) => {
    const emails = readEmails(b.emails)
    const admin = !!b.isInstanceAdmin
    const role = { id: admin ? 'instance-admin' : 'user', label: admin ? 'instance admin' : 'user' }
    const lines = emails.map((email): InviteLine => {
      if (!isEmail(email)) return { email, status: 'invalid' }
      const u = app.admin.userByEmail(email)
      if (u) return { email, status: u.status === 'disabled' ? 'disabled' : 'member' }
      if (store.pendingInvitation(null, email)) return { email, status: 'invited' }
      const wait = id.inviteRetryAfter({ projectId: null, organizationId: null }, email)
      return wait ? { email, status: 'rate_limited', retryAfter: wait } : { email, status: 'invite' }
    })
    if (b.dryRun === true || bool(c.req.query('dryRun'))) return c.json({ dryRun: true, role, results: lines, summary: inviteSummary(lines) })
    if (admin && lines.some((l) => l.status === 'invite')) await adminStepUp(c, me, b) // TES-596: invitation links with instance admin rights
    const results: (InviteLine & { invitation?: unknown; emailSent?: boolean; inviteUrl?: string; error?: { code: string; message: string } })[] = []
    for (const l of lines) {
      if (l.status !== 'invite') { results.push(l); continue }
      try {
        const r = await id.invite({ project: null, email: l.email, instanceAdmin: admin, inviter: me })
        const url = linkFor(r)
        results.push({ ...l, invitation: inviteOut(r.invitation), emailSent: r.emailSent, ...(url ? { inviteUrl: url } : {}) })
      } catch (e) {
        const err = e as SepareError
        results.push({ ...l, status: err.code === 'rate_limited' ? 'rate_limited' : l.status, error: { code: err.code ?? 'error', message: err.message } })
      }
    }
    const sent = results.filter((r) => r.invitation).length
    return c.json({ dryRun: false, role, results, summary: { ...inviteSummary(results), sent } }, sent ? 201 : 200)
  }
  http.get('/v1/instance/invitations', (c) => {
    instanceAdmin(c)
    const status = c.req.query('status') as Invitation['status'] | undefined
    return c.json({ invitations: store.invitations(null, status).map(inviteOut) })
  })
  http.post('/v1/instance/invitations', { dryRun: true }, async (c) => {
    const me = instanceAdmin(c)
    const b = await body(c)
    // TES-715: several addresses, as the project and organization invitations. A dry run of one address takes the same
    // path, so `dryRun` is never ignored.
    const dryOne = b.emails === undefined && (b.dryRun === true || bool(c.req.query('dryRun')))
    if (b.emails !== undefined || dryOne) return bulkInstanceInvite(c, me, dryOne ? { ...b, emails: [String(b.email ?? '')] } : b)
    if (b.isInstanceAdmin) await adminStepUp(c, me, b) // TES-596: an invitation link with instance admin rights
    const r = await id.invite({ project: null, email: b.email, instanceAdmin: !!b.isInstanceAdmin, inviter: me })
    return c.json({ invitation: inviteOut(r.invitation), inviteUrl: linkFor(r), emailSent: r.emailSent, emailError: r.emailError }, 201)
  })
  http.post('/v1/instance/invitations/:id/resend', async (c) => {
    const me = instanceAdmin(c)
    const inv = instanceInvitation(c.req.param('id'))
    if (inv.instanceAdmin) await adminStepUp(c, me, await body(c)) // TES-596: a new link with instance admin rights
    const r = await id.resend(inv, null, me, actor(c))
    return c.json({ invitation: inviteOut(r.invitation), inviteUrl: linkFor(r), emailSent: r.emailSent, emailError: r.emailError })
  })
  http.delete('/v1/instance/invitations/:id', (c) => {
    instanceAdmin(c)
    const inv = instanceInvitation(c.req.param('id'))
    if (inv.status !== 'pending') throw new SepareError(409, 'invitation_closed', `Invitation is ${inv.status}`, { hint: 'GET /v1/instance/invitations?status=pending lists the open ones' })
    store.revokeInvitation(inv.id)
    app.activity.record({ action: 'invite.revoked', actor: actor(c), target: { type: 'invitation', id: inv.id }, details: { email: inv.email } })
    return c.json({ ok: true })
  })

  // ================================================================ project members, invitations, roles (TES-030, TES-031)
  http.get('/v1/projects/:pid/members', (c) => {
    // WS-S (TES-218): member emails are personal data; API tokens (website read tokens, agents) need admin to list them.
    const a = access(c, c.req.param('pid')); need(a, a.principal.kind === 'token' ? 'admin' : 'content:read')
    // TES-364: page / pageSize / sort (name, email, role, joined) / order.
    const p = readPaging(c.req.query(), { sorts: MEMBER_SORTS, defaultSort: 'name', defaultOrder: 'asc', defaultPageSize: MAX_PAGE_SIZE })
    // TES-555: role= filters before paging (a built-in name, or a project or organization role by id or name, as
    // everywhere a role is given; 400 unknown_role otherwise). A built-in role matches only members without a custom role.
    const roleQ = c.req.query('role')?.trim()
    const ref = roleQ ? id.roleRef(a.projectId, roleQ) : null
    const want = ref?.source === 'builtin' ? null : ref ? (ref.roleId ?? ref.orgRoleId) : null
    // 2026-12-04: with the profiles module on, whether each profile is public on the project's websites (profilePublic;
    // the same fact GET …/profiles shows these callers) and profile=public|private filters by it.
    const publicOf = profilePublicOf(a.projectId)
    const profQ = c.req.query('profile')?.trim()
    if (profQ && !['public', 'private'].includes(profQ)) throw badRequest(`Unknown profile filter "${profQ}"`, { allowed: ['public', 'private'] }, 'profile=public or profile=private (the profiles module must be on)')
    if (profQ && !publicOf) throw moduleDisabled('profiles', a.projectId)
    // TES-743 (F4): account details (status, instance admin, second factor, sign-ins) for admins only; emails for people
    // TES-865: emails for editors and admins, or for every Studio session when the project shows them (src/identity/member-view.ts). Sorting uses only what the caller sees.
    const admin = seesMemberAccounts(a)
    const emails = seesMemberEmails(a, app.project(a.projectId).settings)
    // TES-835: twoFactor=on|off (admins), and for a member without it whom a policy requires, twoFactorRequired { state, deadline }.
    const tfQ = c.req.query('twoFactor')?.trim()
    if (tfQ && tfQ !== 'on' && tfQ !== 'off') throw badRequest(`Unknown twoFactor filter "${tfQ}"`, { allowed: ['on', 'off'] }, 'twoFactor=on or twoFactor=off')
    if (tfQ && !admin) throw new SepareError(403, 'forbidden', 'Only project admins see who has two-factor authentication', { hint: 'Leave twoFactor out' })
    const all = memberOut(a.projectId).filter((m) => (!ref || (want ? m.roleId === want : !m.roleId && m.role === ref.role)) && (!tfQ || m.twoFactor === (tfQ === 'on')))
      .map((m) => (admin ? { ...m, ...twoFactorDue(app, m) } : memberForNonAdmin(m, seesEmailOf(a, emails, m.id))))
      .map((m) => (publicOf ? { ...m, profilePublic: publicOf(m.id) } : m))
      .filter((m) => !profQ || (m as { profilePublic?: boolean }).profilePublic === (profQ === 'public'))
    const { rows, ...info } = pageArray(all, p, { name: (m) => m.name || ('email' in m ? m.email ?? '' : ''), email: (m) => ('email' in m ? m.email ?? '' : ''), role: (m) => m.roleName ?? m.role, joined: (m) => m.joinedAt,
      profile: (m) => ((m as { profilePublic?: boolean }).profilePublic ? 'public' : 'private') })
    return c.json({ members: rows, ...info })
  })
  http.post('/v1/projects/:pid/members', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    const ref = id.roleRef(a.projectId, b.roleId ?? b.role ?? 'editor')
    id.assertCanAssign(a, ref)
    const email = String(b.email ?? '').trim().toLowerCase()
    if (!isEmail(email)) throw badRequest('A valid email is required')
    const user = app.admin.userByEmail(email)
    const project = app.project(a.projectId)
    // WS-O3 (O3-03): an existing account outside the project's organization is invited too, like an unknown address:
    // the answer must not tell an administrator of one organization which addresses have accounts on the instance
    // (or their names), and nobody is pulled into another organization without accepting. The superadmin adds directly.
    const known = !!user && (isSuperadmin(a.principal) || knownToOrganization(app, project.organizationId, user.id))
    if (user && known) {
      const cur = store.grant(a.projectId, user.id)
      // TES-750: the owner is a member already. Their role changes with PATCH …/members/:uid, which keeps the last owner.
      if (isOwnerGrant(cur)) {
        throw new SepareError(409, 'already_owner', `${user.email} is already an owner of this project`, {
          details: { userId: user.id },
          hint: `Nothing was changed. To give an owner another role, an owner sends PATCH /v1/projects/${a.projectId}/members/${user.id} { "role": "…" } (the project keeps at least one owner)`,
        })
      }
      // TES-750: the instance admin reaches every project without a membership; as a member they would take a seat of the
      // organization's members quota for nothing. Only on this direct path, where the account is known to the
      // organization (its member lists show who is the instance admin); an address it does not know gets an invitation
      // like any other, so the answer tells nobody whose address it is.
      if (!cur && user.isInstanceAdmin) {
        throw new SepareError(409, 'instance_admin_not_member', `${user.email} is the instance admin, who opens every project without being a member`, {
          details: { userId: user.id },
          hint: 'Nothing to add: the instance admin reaches this project from Server admin › Projects, and takes no seat of the organization. To give another person access, add their address.',
        })
      }
    }
    checkProjectJoin(app, a.projectId, user?.id ?? null) // 0.18 (WS-O1): the organization's members quota
    // TES-596 (third review): owner and admin are given by a person who confirms it (an existing account or an invitation).
    const powerful = roleAdministers(ref) && !(user && sameOrHigher(store.grant(a.projectId, user.id), ref))
    if (powerful) await confirmAdminRole(c, app, h, b, `Giving the ${ref.label} role`)
    const by = a.principal.kind === 'user' ? a.principal.user : null
    // TES-537 (review): an existing account is added, password or not; only a pending one (status invited) is invited again.
    if (!user || !mustSignIn(user) || !known) {
      // No account yet: invite instead (the account is created when the invitation is accepted).
      const inviter = a.principal.kind === 'user' ? a.principal.user : null
      const r = await id.invite({ project, email, ref, inviter, access: a })
      if (powerful) noticeAdminRole(app, by, `${email} an invitation with the ${ref.label} role in ${project.name}`, { projects: [a.projectId] })
      return c.json({ member: null, invitation: inviteOut(r.invitation), inviteUrl: linkFor(r), emailSent: r.emailSent, emailError: r.emailError }, 201)
    }
    if (user.status === 'disabled') throw disabledAccount(email) // TES-537 (second review)
    const cur = store.grant(a.projectId, user.id)
    store.setMember(a.projectId, user.id, ref.role, ref.roleId, ref.orgRoleId)
    app.activity.record({ action: cur ? 'member.role_changed' : 'member.added', projectId: a.projectId, actor: a, target: { type: 'user', id: user.id }, details: { email: user.email, role: ref.label } })
    if (powerful) noticeAdminRole(app, by, `${user.email} the ${ref.label} role in ${project.name}`, { projects: [a.projectId] })
    return c.json({ member: memberOut(a.projectId).find((m) => m.id === user.id) }, 201)
  })
  http.patch('/v1/projects/:pid/members/:uid', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    const uid = c.req.param('uid')
    // TES-676: the plan of the bulk route with one member: the same checks and answers (404 not_member, 403 for an
    // owner's role, 409 last_owner).
    const op: MemberOp = { kind: 'set', input: String(b.roleId ?? b.role ?? '') }
    const cur = store.grant(a.projectId, uid)
    const ref = id.roleRef(a.projectId, b.roleId ?? b.role)
    const plan = planMembers(app, a, a.projectId, [uid], op)
    if (!plan.ok) throw planError(plan)
    const powerful = !!cur && roleAdministers(ref) && !sameOrHigher(cur, ref) // TES-596 (third review)
    if (powerful) await confirmAdminRole(c, app, h, b, `Giving the ${ref.label} role`)
    applyPlan(app, a, plan, op, { single: true })
    if (powerful) noticeAdminRole(app, a.principal.kind === 'user' ? a.principal.user : null, `${app.admin.userById(uid)?.email ?? uid} the ${ref.label} role in ${app.project(a.projectId).name}`, { projects: [a.projectId] })
    return c.json({ ok: true, member: memberOut(a.projectId).find((m) => m.id === uid) })
  })
  // TES-985: { handOver: { to, documents } } hands over what the person has here first; the removal comes last.
  http.delete('/v1/projects/:pid/members/:uid', { whileReadOnly: true, dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    const uid = c.req.param('uid')
    const over = readHandOver(b.handOver)
    const op: MemberOp = { kind: 'remove' }
    const checked = () => { const plan = planMembers(app, a, a.projectId, [uid], op); if (!plan.ok) throw planError(plan); return plan }
    checked()
    const dryRun = b.dryRun === true || bool(c.req.query('dryRun'))
    const handed = over ? { handedOver: await handOver(app, a, [uid], over, { dryRun }) } : {}
    if (dryRun) return c.json({ dryRun: true, ...handed })
    applyPlan(app, a, checked(), op, { single: true }) // checked again: the members may have changed while it handed over
    return c.json({ ok: true, ...handed })
  })

  // invitations
  http.get('/v1/projects/:pid/invitations', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const status = c.req.query('status') as Invitation['status'] | undefined
    return c.json({ invitations: store.invitations(a.projectId, status).map(inviteOut) })
  })
  http.post('/v1/projects/:pid/invitations', { dryRun: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    // feat/org-roles: several addresses with one role. A dry run of one address takes the same path, so `dryRun` is
    // never ignored (an MCP dry run skips the approval and the confirmation: it must change nothing).
    const dryOne = b.emails === undefined && (b.dryRun === true || bool(c.req.query('dryRun')))
    if (b.emails !== undefined || dryOne) return bulkProjectInvite(app, h, c, a, dryOne ? { ...b, emails: [String(b.email ?? '')] } : b, inviteOut, linkFor)
    const ref: RoleRef = id.roleRef(a.projectId, b.roleId ?? b.role ?? 'editor')
    id.assertCanAssign(a, ref)
    checkProjectJoin(app, a.projectId, app.admin.userByEmail(String(b.email ?? ''))?.id ?? null) // 0.18 (WS-O1): the organization's members quota
    if (roleAdministers(ref)) await confirmAdminRole(c, app, h, b, `An invitation with the ${ref.label} role`) // TES-596 (third review)
    const inviter = a.principal.kind === 'user' ? a.principal.user : null
    const r = await id.invite({ project: app.project(a.projectId), email: b.email, ref, inviter, access: a })
    if (roleAdministers(ref)) noticeAdminRole(app, inviter, `${String(b.email)} an invitation with the ${ref.label} role in ${app.project(a.projectId).name}`, { projects: [a.projectId] })
    return c.json({ invitation: inviteOut(r.invitation), inviteUrl: linkFor(r), emailSent: r.emailSent, emailError: r.emailError }, 201)
  })
  http.post('/v1/projects/:pid/invitations/:id/resend', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const inv = projectInvitation(a.projectId, c.req.param('id'))
    if (isOwnerRef(inv) && a.role !== 'owner') throw forbidden('owner')
    if (roleAdministers(inv)) await confirmAdminRole(c, app, h, await body(c), `A new link of an invitation with the ${inv.role} role`) // TES-596 (third review)
    const inviter = a.principal.kind === 'user' ? a.principal.user : null
    const r = await id.resend(inv, app.project(a.projectId), inviter, a)
    return c.json({ invitation: inviteOut(r.invitation), inviteUrl: linkFor(r), emailSent: r.emailSent, emailError: r.emailError })
  })
  http.delete('/v1/projects/:pid/invitations/:id', { whileReadOnly: true }, (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const inv = projectInvitation(a.projectId, c.req.param('id'))
    if (inv.status !== 'pending') throw new SepareError(409, 'invitation_closed', `Invitation is ${inv.status}`)
    store.revokeInvitation(inv.id)
    app.activity.record({ action: 'invite.revoked', projectId: a.projectId, actor: a, target: { type: 'invitation', id: inv.id }, details: { email: inv.email } })
    return c.json({ ok: true })
  })

  // custom roles
  http.get('/v1/projects/:pid/roles', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    // feat/org-roles: the project's own roles and the organization's (offered here too), each with its `source`.
    const oid = id.orgs.ofProject(a.projectId)
    const inProject = new Map<string, number>()
    for (const m of store.members(a.projectId)) if (m.roleSource === 'organization' && m.roleId) inProject.set(m.roleId, (inProject.get(m.roleId) ?? 0) + 1)
    const project = app.project(a.projectId)
    const limit = (r: { writeScope: Parameters<typeof writeLimitOf>[2] }) => writeLimitOf(app.content, { project, ds: app.dataset(project, project.settings.defaultDataset), access: a }, r.writeScope) // TES-583
    return c.json({ builtin: id.builtinRoles(), roles: store.roles(a.projectId).map((r) => ({ ...r, ...limit(r) })),
      organizationRoles: oid ? store.orgRoles(oid).map(({ members: _m, projects: _p, invitations: _i, ...r }) => ({ ...r, ...limit(r), members: inProject.get(r.id) ?? 0 })) : [] })
  })
  http.post('/v1/projects/:pid/roles', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const v = id.validateRole(a.projectId, await body(c))
    const role = store.createRole(a.projectId, v)
    app.activity.record({ action: 'role.created', projectId: a.projectId, actor: a, target: { type: 'role', id: role.id }, details: { name: role.name, permissions: role.permissions, datasets: role.datasets, types: role.types, writeScope: role.writeScope } })
    return c.json({ role, warnings: roleWarnings(app, a.projectId, v) }, 201)
  })
  // TES-583: what a write scope would allow, before a role or a token gets it: the documents it matches, in words, and advice.
  http.post('/v1/projects/:pid/roles/check', { reads: true }, async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    const project = app.project(a.projectId)
    const ds = app.dataset(project, typeof b.dataset === 'string' && b.dataset ? b.dataset : project.settings.defaultDataset)
    const scope = parseWriteScope(b.writeScope)
    if (b.person === false) assertNoIdentity(scope, 'a project token or an AI agent')
    if (Array.isArray(b.permissions)) assertWriteScopeAvailable(scope, b.permissions)
    c.header('Cache-Control', 'private, no-store')
    return c.json(checkWriteScope(app.content, { project, ds, access: a }, scope, parseTypeScope(b.types, UNRESTRICTED).write))
  })
  http.patch('/v1/projects/:pid/roles/:id', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const cur = store.role(a.projectId, c.req.param('id'))
    if (!cur) throw notFound('Role', 'list_roles lists the custom roles with their ids')
    const v = id.validateRole(a.projectId, await body(c), cur)
    store.updateRole(a.projectId, cur.id, v)
    const role = store.role(a.projectId, cur.id)!
    const changed = (['name', 'description', 'permissions', 'datasets', 'types', 'writeScope'] as const).filter((k) => JSON.stringify(cur[k]) !== JSON.stringify(role[k]))
    if (changed.length) app.activity.record({ action: 'role.updated', projectId: a.projectId, actor: a, target: { type: 'role', id: role.id }, details: { name: role.name, changed, ...Object.fromEntries(changed.map((k) => [k, role[k]])) } })
    return c.json({ role, warnings: roleWarnings(app, a.projectId, v) })
  })
  http.delete('/v1/projects/:pid/roles/:id', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const cur = store.role(a.projectId, c.req.param('id'))
    if (!cur) throw notFound('Role', 'list_roles lists the custom roles with their ids')
    const reassignTo = c.req.query('reassign')
    let reassign: { role: Role; roleId: string | null; orgRoleId: string | null } | undefined
    if (reassignTo) {
      const ref = id.roleRef(a.projectId, reassignTo)
      if (ref.roleId === cur.id) throw badRequest('Cannot reassign members to the role being deleted')
      if (isOwnerRef(ref)) throw badRequest('Members cannot be reassigned to owner in bulk')
      if (ref.role === 'admin' && ref.source === 'builtin' && a.role !== 'owner') throw forbidden('owner')
      reassign = { role: ref.role, roleId: ref.roleId, orgRoleId: ref.orgRoleId }
    }
    const members = store.roles(a.projectId).find((r) => r.id === cur.id)?.members ?? 0
    store.deleteRole(a.projectId, cur.id, reassign)
    app.activity.record({ action: 'role.deleted', projectId: a.projectId, actor: a, target: { type: 'role', id: cur.id }, details: { name: cur.name, members, reassignedTo: reassignTo ?? 'viewer' } })
    return c.json({ ok: true })
  })

}

/**
 * TES-377: one sign-in event as the sign-in history shows it. `result`: signed_in, failed (wrong password), blocked
 * (the account is disabled or not activated), two_factor_failed, or locked (the attempt that used up the allowance).
 */
function signInOut(e: ActivityEvent) {
  const d = (e.details ?? {}) as Record<string, any>
  const failed = e.action === 'auth.login_failed'
  const reason = typeof d.reason === 'string' ? d.reason : null
  const result = !failed ? 'signed_in' : d.locked ? 'locked' : reason === 'two_factor' ? 'two_factor_failed' : reason?.startsWith('account ') ? 'blocked' : 'failed'
  return {
    id: e.id, ts: e.ts, outcome: failed ? 'failed' : 'success', result, method: typeof d.method === 'string' ? d.method : failed ? 'password' : null, reason,
    ip: e.ip, userAgent: e.userAgent, device: (d.device as DeviceInfo | undefined) ?? deviceOf(e.userAgent), country: typeof d.country === 'string' ? d.country : null,
    session: typeof d.session === 'string' ? d.session : null,
    // 2026-12-01: a device or network new for the account, and whether the new sign-in notice went out (src/auth/new-sign-in.ts).
    newDevice: d.newDevice === true, newNetwork: d.newNetwork === true, notice: d.notice === true,
  }
}

/** TES-377: a page of a user's sign-in history (`page`, `pageSize` up to 100, newest first). */
function signInsAnswer(app: App, userId: string, q: Record<string, string>) {
  const pageSize = queryInt(q.pageSize, { def: 20, min: 1, max: 100, name: 'pageSize' })
  const page = queryInt(q.page, { def: 1, min: 1, name: 'page' })
  const r = app.activity.store.signIns(userId, { offset: (page - 1) * pageSize, limit: pageSize })
  return { signIns: r.events.map(signInOut), total: r.total, page, pageSize, pages: Math.max(1, Math.ceil(r.total / pageSize)) }
}

/**
 * TES-377: a user's active sessions with the device, and the country and method of the sign-in that opened each (from
 * the sign-in event, while the activity log keeps it). `mask`: the IP as the activity log would store it (an admin
 * looking at someone's sessions); the person's own list shows the full address as before.
 */
function sessionsOut(app: App, userId: string, currentCookie: string | undefined, mask: boolean) {
  const logins = new Map<string, Record<string, any>>()
  for (const e of app.activity.store.signIns(userId, { offset: 0, limit: 200 }).events) {
    const s = e.details?.session
    if (e.action === 'auth.login' && typeof s === 'string' && !logins.has(s)) logins.set(s, e.details!)
  }
  const list = app.identity.store.sessions(userId, app.admin.sessionLimits(), currentCookie)
  // TES-700: the country client details kept for the session (proxy header or the GeoIP database).
  const kept = clientDetailsOf(app, 'session', list.map((s) => s.id), { withIp: false })
  return list.map((s) => {
    const d = logins.get(s.id)
    const country = typeof d?.country === 'string' ? d.country : kept.get(s.id)?.country ?? null
    return { ...s, ip: mask ? app.activity.maskIp(s.ip) : s.ip, device: deviceOf(s.userAgent), country, method: typeof d?.method === 'string' ? d.method : null }
  })
}

/** What is worth a look in a saved role; it is stored either way. */
const roleWarnings = (app: App, pid: string, v: { types: TypeScope; writeScope: WriteScope | null }): string[] =>
  [...unknownTypes(app, pid, v.types.read, v.types.write), ...writeScopeWarnings(app.schemas.get(pid), app.project(pid), v.writeScope)]

/** Type names in a role scope that the schema does not (yet) define: allowed, but reported. */
function unknownTypes(app: App, pid: string, ...lists: (string[] | null)[]): string[] {
  const known = new Set(app.schemas.get(pid).documentTypes().map((t) => t.name))
  const unknown = [...new Set(lists.flatMap((l) => l ?? []))].filter((t) => t !== '*' && !known.has(t))
  return unknown.length ? [`Not a document type in the current schema: ${unknown.join(', ')}`] : []
}

/**
 * 0.34 (TES-365): the request id, surface and client of a request for the activity log, computed on first use (after
 * authentication). The surface follows analytics' request source (src/analytics/dims.ts): the Studio, the CLI, MCP,
 * plugins; incoming automation hooks are "webhook"; other signed-in users are the Studio and everything else the API.
 */
function requestMeta(c: Context<Env>, h: Helpers): () => RequestMeta {
  let m: RequestMeta | null = null
  return () => {
    if (m) return m
    const path = c.req.path
    const ua = c.req.header('user-agent') ?? null
    const rec = (c.get as (k: string) => unknown)('analytics') as { client?: string | null; rid?: string | null } | undefined
    const client = rec?.client ?? normalizeClient(c.req.header('x-separe-client')) ?? uaClient(ua)
    const origin = c.req.header('origin') ?? null
    const ref = origin ? null : c.req.header('referer') ?? null
    const own = originOf(origin, ref)
    const source = sourceOf({ path, client, origin: own, selfOrigin: own !== null && h.isSelfOrigin(c, own), internal: false, ua, tag: c.req.header('x-separe-tag') ?? null,
      studioReferer: ref !== null && /^https?:\/\/[^/?#]+\/admin(?:[/?#]|$)/.test(ref) })
    const p = c.get('principal')
    const via: RequestMeta['via'] = source === 'mcp' ? 'mcp' : source === 'studio' ? 'studio' : source === 'cli' ? 'cli' : source === 'plugin' ? 'plugin'
      : /\/automations\/[^/]+\/hooks\//.test(path) ? 'webhook' : p?.kind === 'user' ? 'studio' : 'api'
    m = { requestId: (c.get('requestId') as string | undefined) ?? rec?.rid ?? null, via, client }
    return m
  }
}
