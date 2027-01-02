// OAuth 2.1 endpoints for remote MCP clients (TES-051). Logic lives in src/agent/oauth.ts; the consent screen is a
// Studio route (/admin/oauth/consent) that talks to /v1/oauth/requests/* with the signed-in user's session.
import type { Context } from 'hono'
import { liveServer, mcpServers } from '../../mcp-servers/access.ts' // TES-1012
import { assertAgentCredentialsAllowed } from '../../auth/two-factor-policy.ts' // TES-835
import type { App } from '../context.ts'
import type { AgentService } from '../../agent/index.ts'
import { OAuthError, type ApproveChoice } from '../../agent/oauth.ts'
import { SepareError, forbidden, unauthorized } from '../../lib/errors.ts'
import { metByProvider } from '../../auth/sso/reach.ts' // TES-582
import { derivedTokens, revocationOptions, revokeDerivedTokens } from '../../auth/derived-tokens.ts' // TES-976
import type { Env, Http, Helpers } from './shared.ts'
import { clientIp } from '../../identity/request.ts'
import { networkKey } from '../../lib/rate-limit.ts' // TES-598: IPv6 by /64
import { brandPage } from '../../../sdk/cli/brand-page.ts'
import { assertCallerLive } from '../../auth/credential-recovery.ts' // TES-597 (review M1)
import { adminCapablePersonal, confirmAdminCredential, noticeAdminCredential, noticePersonalCredential, personalNoticeReach, reachText, type PersonalReach } from '../../auth/credential-power.ts' // TES-596 (review)

const PUBLIC_CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'Authorization, Content-Type, MCP-Protocol-Version',
  'access-control-max-age': '600',
}
const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' }

export { clientIp } from '../../identity/request.ts' // TES-218: one proxy-aware implementation

/** TES-380: the branded page (sdk/cli/brand-page.ts); it escapes title and message. */
const errorPage = (title: string, message: string) => brandPage(title, message)

async function params(c: Context<Env>): Promise<Record<string, string | undefined>> {
  const ct = c.req.header('content-type') ?? ''
  const text = await c.req.text()
  if (ct.includes('application/json')) {
    const j = text ? JSON.parse(text) : {}
    return Object.fromEntries(Object.entries(j).map(([k, v]) => [k, v == null ? undefined : String(v)]))
  }
  return Object.fromEntries(new URLSearchParams(text))
}

export function registerOauth(http: Http, app: App, h: Helpers, svc: AgentService) {
  const { userOf, access, need, body } = h
  const open = http.scope({ fromAnywhere: true }) // TES-993: the protocol endpoints read no session; a person's consent (/v1/oauth/requests) does
  const oauth = svc.oauth
  const fail = (c: Context<Env>, e: unknown) => {
    if (e instanceof OAuthError) {
      if (e.status === 401 && c.req.header('authorization')?.startsWith('Basic ')) c.header('WWW-Authenticate', 'Basic realm="separe"')
      return c.json(e.toJSON(), e.status as any, { ...PUBLIC_CORS, ...NO_STORE })
    }
    if (e instanceof SyntaxError) return c.json({ error: 'invalid_request', error_description: 'Malformed request body' }, 400, PUBLIC_CORS)
    throw e
  }

  // ---------------------------------------------------------------- discovery (RFC 9728, RFC 8414)
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp']) {
    open.get(path, (c) => c.json(oauth.protectedResourceMetadata(), 200, { ...PUBLIC_CORS, 'cache-control': 'public, max-age=300' }))
    open.options(path, (c) => c.body(null, 204, PUBLIC_CORS))
  }
  // TES-1012: each custom MCP server is a resource of its own.
  open.get('/.well-known/oauth-protected-resource/mcp/:address', (c) => {
    const s = liveServer(app, mcpServers(app).byAddress(c.req.param('address')))
    if (!s) return c.json({ error: 'not_found', error_description: 'There is no MCP server at this address' }, 404, PUBLIC_CORS)
    return c.json(oauth.serverResourceMetadata(s), 200, { ...PUBLIC_CORS, 'cache-control': 'public, max-age=300' })
  })
  open.options('/.well-known/oauth-protected-resource/mcp/:address', (c) => c.body(null, 204, PUBLIC_CORS))
  // TES-344: the HTTP API as a resource (separe login).
  open.get('/.well-known/oauth-protected-resource/v1', (c) => c.json(oauth.apiResourceMetadata(), 200, { ...PUBLIC_CORS, 'cache-control': 'public, max-age=300' }))
  open.options('/.well-known/oauth-protected-resource/v1', (c) => c.body(null, 204, PUBLIC_CORS))
  for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-authorization-server/mcp']) {
    open.get(path, (c) => c.json(oauth.authorizationServerMetadata(), 200, { ...PUBLIC_CORS, 'cache-control': 'public, max-age=300' }))
    open.options(path, (c) => c.body(null, 204, PUBLIC_CORS))
  }
  for (const path of ['/oauth/register', '/oauth/token', '/oauth/revoke']) open.options(path, (c) => c.body(null, 204, PUBLIC_CORS))

  // ---------------------------------------------------------------- dynamic client registration (RFC 7591)
  open.post('/oauth/register', async (c) => {
    try {
      const rl = svc.limiter.take(`dcr:${networkKey(clientIp(c))}`, [{ limit: 20, windowMs: 3600_000 }])
      if (!rl.ok) return c.json({ error: 'slow_down', error_description: 'Too many client registrations from this address' }, 429, { ...PUBLIC_CORS, 'retry-after': String(rl.retryAfter) })
      const text = await c.req.text()
      return c.json(oauth.register(text ? JSON.parse(text) : null, clientIp(c)), 201, { ...PUBLIC_CORS, ...NO_STORE })
    } catch (e) { return fail(c, e) }
  })

  // ---------------------------------------------------------------- authorization endpoint
  open.get('/oauth/authorize', async (c) => {
    const out = await oauth.authorize(c.req.query())
    if (out.error) return c.html(errorPage(out.error.title, out.error.message), out.error.status as any, { ...NO_STORE, 'x-frame-options': 'DENY' })
    return c.redirect(out.redirect!, 302)
  })

  // ---------------------------------------------------------------- token + revocation
  open.post('/oauth/token', async (c) => {
    try { return c.json(oauth.token(await params(c), c.req.header('authorization')), 200, { ...PUBLIC_CORS, ...NO_STORE }) } catch (e) { return fail(c, e) }
  })
  open.post('/oauth/revoke', async (c) => {
    try { oauth.revoke(await params(c), c.req.header('authorization')); return c.body(null, 200, PUBLIC_CORS) } catch (e) { return fail(c, e) }
  })

  // ---------------------------------------------------------------- consent API for the Studio (cookie session + CSRF)
  const studio = async <T>(c: Context<Env>, fn: () => T | Promise<T>) => {
    try { return c.json(await fn() as object) } catch (e) {
      if (e instanceof OAuthError) throw new SepareError(e.status, e.error, e.message)
      throw e
    }
  }
  /** OAuth errors of the consent API as SepareErrors (as studio() does for a whole answer). */
  const oauthErrors = <T>(fn: () => T): T => { try { return fn() } catch (e) { if (e instanceof OAuthError) throw new SepareError(e.status, e.error, e.message); throw e } }
  http.get('/v1/oauth/requests/:id', (c) => studio(c, () => oauth.requestInfo(c.req.param('id'), userOf(c))))
  http.post('/v1/oauth/requests/:id/approve', async (c) => {
    const u = userOf(c)
    assertAgentCredentialsAllowed(app, u, 'Connecting an app', c.get('session') ? metByProvider(app, c.get('session')!) : null) // TES-835
    const b = await body(c)
    const choice = consentChoice(b)
    // TES-596 (review): a grant that can administer (the instance scope of "*", or admin where the person has it) is
    // confirmed with the step-up, and the administrators of what it reaches hear about it. Third review: the check reads
    // the plan that is then issued (one resolution of the choice), never a second reading of the body.
    const plan = oauthErrors(() => oauth.plan(c.req.param('id'), u, choice))
    const power: PersonalReach = plan.reach
    const capable = adminCapablePersonal(app, u, power)
    if (capable) await confirmAdminCredential(c, app, h, b, 'Connecting an app that can administer', undefined, { always: power.scope === 'instance' }) // TES-693: instance-wide always asks
    return studio(c, async () => {
      const client = oauth.requestClientName(c.req.param('id')) || 'An app' // before issue() ends the request
      assertCallerLive(c, app) // TES-597 (review M1): no await from here to the code
      const r = oauth.issue(plan)
      if (capable) noticeAdminCredential(app, u, 'an app connection (OAuth) that can administer', personalNoticeReach(app, u, power), u.email)
      // The consent: an agent connection is granted (what it may reach, never its tokens).
      const res = r as { client?: { name?: string }; clientName?: string } | undefined
      // TES-597: the person hears about every new connection (it outlives the session that approved it). TES-899: a
      // connection of an app connected before replaces the earlier one once the app has its new token.
      const again = !!plan.replaces?.length
      noticePersonalCredential(app, u, `${client} was connected to your account${again ? ' again' : ''}${capable ? ' and can administer' : ''}`, `${client} was connected to your Separe account with OAuth${capable ? ' and can administer' : ''}.${again ? ' The new connection replaces the earlier one.' : ''}`,
        [{ label: 'App', value: `${client}, OAuth connection` }, { label: 'Reach', value: reachText(app, power) }, { label: 'Can administer', value: capable ? 'Yes' : 'No' }])
      app.activity.record({ action: 'oauth.request_approved', projectId: plan.grant.projectId, actor: c.get('principal'), target: { type: 'oauth_request', id: c.req.param('id'), label: res?.client?.name ?? res?.clientName ?? null },
        details: { projects: choice.projects === '*' ? '*' : choice.projects?.length, permissions: choice.permissions.slice(0, 30), organizations: choice.organizations === '*' ? '*' : Array.isArray(choice.organizations) ? choice.organizations.length : undefined, requireApproval: choice.requireApproval,
          ...(plan.replaces?.length ? { replaces: plan.replaces } : {}) } }) // TES-899
      return r
    })
  })
  /**
   * TES-596 (third review): the consent body, checked strictly (400 for a field of the wrong type: a projectId array once
   * read as "no project" by the admin check and as the project by the grant).
   */
  function consentChoice(b: Record<string, unknown>): ApproveChoice {
    const bad = (field: string, want: string) => new SepareError(400, 'invalid_request', `${field} must be ${want}`, { details: { field }, hint: 'Send { projectId } for one project, { projects: [ids] | "*" } or { organizations: "*" | [{ id, projects?, permissions? }] }, with permissions: [names]' })
    const strings = (v: unknown, field: string): string[] => { if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw bad(field, 'a list of strings'); return v as string[] }
    if (b.projectId !== undefined && b.projectId !== null && typeof b.projectId !== 'string') throw bad('projectId', 'a string ("*" for every project)')
    const projects = b.projects === undefined || b.projects === null ? null : b.projects === '*' ? '*' as const : strings(b.projects, 'projects')
    let organizations: ApproveChoice['organizations']
    if (b.organizations === '*') organizations = '*'
    else if (b.organizations !== undefined && b.organizations !== null) {
      if (!Array.isArray(b.organizations)) throw bad('organizations', '"*" or a list of { id, projects?, permissions? }')
      organizations = b.organizations.map((o, i) => {
        if (!o || typeof o !== 'object' || Array.isArray(o) || typeof (o as { id?: unknown }).id !== 'string') throw bad(`organizations[${i}]`, 'an object with an id')
        const x = o as { id: string; projects?: unknown; permissions?: unknown }
        return { id: x.id, projects: x.projects === undefined || x.projects === null ? null : strings(x.projects, `organizations[${i}].projects`), permissions: x.permissions === undefined || x.permissions === null ? null : strings(x.permissions, `organizations[${i}].permissions`) }
      })
    }
    const permissions = b.permissions === undefined || b.permissions === null ? [] : strings(b.permissions, 'permissions')
    const datasets = b.datasets === undefined || b.datasets === null ? null : strings(b.datasets, 'datasets')
    let projectDatasets: Record<string, string[]> | null = null
    if (b.projectDatasets !== undefined && b.projectDatasets !== null) {
      if (typeof b.projectDatasets !== 'object' || Array.isArray(b.projectDatasets)) throw bad('projectDatasets', 'an object { "<projectId>": [names] }')
      projectDatasets = Object.fromEntries(Object.entries(b.projectDatasets as Record<string, unknown>).map(([k, v]) => [k, strings(v, `projectDatasets.${k}`)]))
    }
    if (b.requireApproval !== undefined && b.requireApproval !== null && typeof b.requireApproval !== 'boolean') throw bad('requireApproval', 'true or false')
    return { projectId: typeof b.projectId === 'string' ? b.projectId : undefined, projects, organizations, permissions, datasets, projectDatasets,
      requireApproval: typeof b.requireApproval === 'boolean' ? b.requireApproval : undefined }
  }
  http.post('/v1/oauth/requests/:id/deny', (c) => {
    userOf(c)
    return studio(c, () => {
      const r = oauth.deny(c.req.param('id'))
      app.activity.record({ action: 'oauth.request_denied', projectId: null, actor: c.get('principal'), target: { type: 'oauth_request', id: c.req.param('id') } })
      return r
    })
  })

  // ---------------------------------------------------------------- connected apps
  http.get('/v1/projects/:pid/oauth/grants', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    return c.json({ grants: oauth.grants(a.projectId) })
  })
  http.delete('/v1/projects/:pid/oauth/grants/:id', { whileReadOnly: true, dryRun: true }, (c) => {
    const a = access(c, c.req.param('pid'))
    if (a.principal.kind === 'anonymous') throw unauthorized() // before the lookup: a 404 must not tell anonymous callers which grant ids exist
    const g = oauth.grantProject(c.req.param('id'))
    if (!g || g.projectId !== a.projectId) throw new SepareError(404, 'not_found', 'Grant not found')
    const own = a.principal.kind === 'user' && a.principal.user.id === g.userId
    if (!own && !a.perms.has('admin')) throw forbidden('admin')
    // TES-976: the project tokens the app left behind, as for a token.
    const grant = oauth.grants(a.projectId).find((x) => x.id === c.req.param('id'))!
    const { dryRun, derived } = revocationOptions(c)
    if (dryRun) return c.json({ dryRun: true, ...derivedTokens(app, a.principal, grant.tokenId) })
    const revoked = derived ? revokeDerivedTokens(app, a.principal, { type: 'oauth_grant', id: grant.tokenId, label: grant.client.name }) : null
    oauth.revokeGrant(grant.id)
    app.activity.record({ action: 'oauth.grant_revoked', projectId: a.projectId, actor: a, target: { type: 'oauth_grant', id: grant.id }, details: { client: grant.client.name, ...(revoked ? { derivedTokens: revoked.derivedTokens.map((t) => t.id) } : {}) } })
    return c.json({ ok: true, ...revoked })
  })
}
