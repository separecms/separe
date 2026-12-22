// HTTP API (internal/ARCHITECTURE.md §8). Instance API under /v1, project API under /p/:projectId/v<version>.
import { projectArchived } from '../content/archive.ts' // WS-G (TES-209)
import { bodyLimit } from './body-limit.ts' // WS-Y
import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { App } from './context.ts'
import { SepareError, badRequest, unauthorized, forbidden, isSqliteBusy, databaseBusy, logBusy } from '../lib/errors.ts'
import { providerErrorFor } from '../ai/provider-errors.ts' // TES-934
import { holdsNul } from '../lib/names.ts' // TES-509
import { writePause, maintenanceInProgress } from '../store/maintenance/pause.ts' // TES-460
import { Routes, assertRouteFacts, routeOf } from './route-facts.ts' // TES-894
import { cookieMaxAge, sessionEndedError } from '../auth/sessions.ts' // TES-429
import type { SessionRow } from '../store/sqlite/admin-store.ts'
import { assertCan, instancePermissions, type Access, type Principal } from '../auth/permissions.ts'
import type { Permission } from '../store/types.ts'
import { randomSecret } from '../lib/ids.ts'
import { hasPrivateDataset, signMediaUrlsIn } from '../media/private.ts' // TES-022
import { env, mediaOnlyHosts, mediaUrlProblem, baseDomainProblem } from '../config.ts' // H (0.15): media host
import { getPath as urlPath } from 'hono/utils/url'
import { PROJECT_HOST_MEDIA, PROJECT_HOST_PATH, projectHostLabel } from '../setup/project-hosts.ts' // TES-417
import { ASK_PATH, CHECK_PATH, askAnswer, checkTokenValid, hostOf, previousRedirect } from '../setup/site-address.ts' // TES-396
import { registerSiteAddress } from './routes/site-address.ts' // TES-396
import { registerSearchEngines } from './routes/search-engines.ts' // TES-765
import { searchEnginesMiddleware } from './search-engines.ts' // TES-765
import { registerReachProbe } from './routes/reach-probe.ts' // TES-399
import { registerClientDetails } from './routes/client-details.ts' // TES-700
import { registerNotificationChannels } from './routes/notification-channels.ts' // the notifications module
import { registerDigests } from './routes/digests.ts' // TES-819: the digests module
import { registerChat } from './routes/chat.ts' // TES-833: the chat module
import { safeEqual } from '../auth/crypto.ts'


import { seeAsPrincipal, seeAsGuard } from '../identity/see-as.ts' // TES-493
import { type Env, type Helpers, checkApiVersion } from './routes/shared.ts'
import { UNSUBSCRIBE_PATH } from '../email/unsubscribe.ts' // TES-530
import type { Ctx } from '../content/service.ts'
import { registerAuth } from './routes/auth.ts'
import { registerProjects } from './routes/projects.ts'
import { registerData } from './routes/data.ts'
import { registerLive } from './routes/live.ts' // TES-008
import { fileFollow } from '../media/follow.ts' // TES-477
import { registerDelivery } from './routes/delivery.ts'
import { registerForms, FORM_INTAKE_PATH } from './routes/forms.ts'
import { registerStructure } from './routes/structure.ts'
import { registerIdentity } from './routes/identity.ts'
import { requestHost, hostOfRequest, PLATFORM_CLIENT_HEADERS } from '../identity/request.ts' // TES-464: trusted proxies
import { registerPlugins } from './routes/plugins.ts' // WS-A
import { registerTaxonomy } from './routes/taxonomy.ts'
import { registerTree } from './routes/tree.ts' // 0.37 (K1): page trees
import { registerViews } from './routes/views.ts' // 0.54 (TES-448): saved database views
import { registerTemplates } from './routes/templates.ts' // TES-482 (N1): page and database templates
import { registerI18n } from './routes/i18n.ts'
import { registerAgents } from './routes/agents.ts'
import { registerRoutes } from './routes/routes.ts' // WS-K
import { registerFeeds } from './routes/feeds.ts' // 0.99 (TES-557): the feeds module
import { registerRedirects } from './routes/redirects.ts' // WS-K 0.5 (TES-248)
import { registerDictionary } from './routes/dictionary.ts' // WS-K 0.5 (TES-247)
import { agents } from '../agent/index.ts'
import { nearRoutes, type RouteInfo } from '../mcp/api.ts' // TES-747: the near-miss routes of a 404
import { declaresVersion, refusalCode, MCP_UNAUTHORIZED_HINT } from '../mcp/protocol.ts' // TES-747
import { registerDataops } from './routes/dataops.ts' // WS-E
import { registerDocs } from './routes/docs.ts'
import { registerFields } from './routes/fields.ts' // WS-L
import { registerAgentAccess } from './routes/agent-access.ts' // WS-O
import { registerInternalHttp, internalPrincipal } from '../mcp/dispatch.ts' // WS-O
import { registerCache, isMetricsToken } from './routes/cache.ts' // WS-M
import { registerAutomationSecrets } from './routes/automation-secrets.ts' // TES-281 (WS-E)
import { registerAutomationAlerts } from './routes/automation-alerts.ts' // TES-281 (0.10, WS-K)
import { registerMedia } from './routes/media.ts' // WS-P
import { registerSkills } from './routes/skills.ts' // TES-270
import { installAnalytics } from '../analytics/index.ts' // WS-N
import { securityLog } from '../security/log.ts' // TES-767
import { registerSecurity } from './routes/security.ts' // TES-767
import { noteError, phase } from '../analytics/collector.ts' // TES-357
import { requestIdMiddleware } from './request-id.ts' // TES-357
import { registerAnalytics } from './routes/analytics.ts' // WS-N
import { registerActivity } from './routes/activity.ts' // 0.34 (TES-365)
import { registerSavedViews } from './routes/saved-views.ts' // TES-517 (B8): one route set for saved views
import { registerDashboards } from './routes/dashboards.ts' // TES-518: dashboards, layouts per person, widget data
import { moduleEnabled, moduleOff } from '../modules.ts' // 0.17 (WS-C)
import { registerModules } from './routes/modules.ts' // 0.17 (WS-C)
import { registerTypeLocks } from './routes/type-locks.ts' // TES-684
import { registerSignIn } from './routes/sign-in.ts' // TES-537
import { registerTwoFactor } from './routes/two-factor.ts' // TES-835
import { twoFactorGate } from '../auth/two-factor-policy.ts' // TES-835
import { registerTasks } from './routes/tasks.ts' // 0.17 (WS-C)
import { registerInbox } from './routes/inbox.ts' // TES-771: the one Inbox, review requests, view subscriptions, approval rules
import { registerApprovals } from './routes/approvals.ts' // TES-694
import { registerFirewall } from './routes/firewall.ts' // WS-W
import { registerTranslation } from './routes/translation.ts' // WS-T
import { registerReleases } from './routes/releases.ts' // TES-010
import { registerHistory } from './routes/history.ts' // WS-R (TES-014)
import { registerRetention } from './routes/retention.ts' // TES-517 (B14)
import { registerTrash } from './routes/trash.ts' // 0.40 (TES-387)
import { registerStorage } from './routes/storage.ts' // P (TES-013)
import { registerDatabase } from './routes/database.ts' // Server admin › Database & storage (read-only statistics)
import { registerBackups } from './routes/backups.ts' // TES-430
import { registerOrganizationBackups } from './routes/organization-backups.ts' // TES-925
import { firewall } from '../firewall/index.ts' // WS-W
import { registerPreview } from './routes/preview.ts' // TES-009
import { registerAutomations } from './routes/automations.ts' // TES-281 (WS-M)
import { registerEmail } from './routes/email.ts' // WS-N
import { registerInstanceAi } from './routes/ai.ts' // 0.21 (WS-W): Server admin › AI
import { registerAssistant } from './routes/assistant.ts' // 0.37 (A1, TES-373): the AI assistant
import { registerProjectAi } from './routes/project-ai.ts' // 0.37 (TES-372)
import { registerAiInstructions } from './routes/ai-instructions.ts' // TES-551: instructions, preview
import { registerAiMemory } from './routes/ai-memory.ts' // TES-551 (M4): preferences, proposals
import { registerAiEvals } from './routes/ai-evals.ts' // TES-551 (M5): feedback, evals, usage per agent, trace export
import { registerAiAgents } from './routes/ai-agents.ts' // TES-551: agents, runs, approvals, revert, kill switches
import { registerAiGoals } from './routes/ai-goals.ts' // TES-773: standing goals of agents (dry run: reports, fixes as proposals)
import { registerAiPersonas } from './routes/ai-personas.ts' // TES-777: the assistant's personas at the three levels
import { registerOnboarding } from './routes/onboarding.ts' // WS-O: instance doctor, getting started checklist
import { registerFileMoves } from './routes/file-moves.ts' // TES-509: file moves that wait (files follow their documents)
import { registerUpdates } from './routes/updates.ts' // TES-355: the update check
import { registerDeletedProjects } from './routes/deleted-projects.ts' // TES-925
import { registerProjectSnapshots } from './routes/project-snapshots.ts' // TES-925
import { registerOrganizations } from './routes/organizations.ts' // 0.18 (WS-O1)
import { registerMembersBulk } from './routes/members-bulk.ts' // feat/org-roles
import { registerMemberDetail } from './routes/members-detail.ts' // 2026-12-04: one member, the member export
import { registerInstanceTokens } from './routes/instance-tokens.ts' // TES-475
import { registerSeeAs } from './routes/see-as.ts' // TES-493
import { registerProfiles } from './routes/profiles.ts' // TES-483
import { registerBrand } from './routes/brand.ts' // TES-830
import { registerCalendar } from './routes/calendar.ts' // TES-501
import { registerPreviewLinks } from './routes/preview-links.ts' // TES-561
import { registerComments } from './routes/comments.ts' // TES-521
import { registerSharing } from './routes/sharing.ts' // TES-556
import { registerNotes } from './routes/notes.ts' // TES-586
import { registerDiscussions } from './routes/discussions.ts' // TES-585
import { registerFiles } from './routes/files.ts' // TES-587: Other files
import { registerMentions } from './routes/mentions.ts' // TES-482 (N3)
import { registerSearch } from './routes/search.ts' // TES-432
import { registerPassages } from './routes/passages.ts' // TES-763
import { registerTranscripts } from './routes/transcripts.ts' // TES-457
import { levelCaller } from './routes/levels.ts' // TES-878
import { orgTokenView, organizationSuspended, quotaExceeded } from '../organizations/access.ts' // 0.18 (WS-O1)
import { countApiRequest, apiRequestsThisMonth } from '../organizations/usage.ts' // 0.18 (WS-O1)
import { orphanedInstanceScope, ORPHANED_SCOPE_HINT } from '../agent/credentials.ts' // WS-O3 (O3-02)
import { personalTokenFor } from '../mcp/credential.ts' // TES-344
import { partDenial, partUnavailable, personalAgentAccessAllowed } from '../agent/reach.ts' // TES-446
import { isEmptyPolicy } from '../mcp/policy.ts' // TES-344
import { settingsSections } from '../mcp/tools/settings.ts' // TES-894
import { hasSettingsTier, isAgentCaller, personApproved, routeIds, routeRule, studioOnly, studioUrl, areaOf } from '../auth/agent-boundaries.ts' // TES-856
import { holdApiCall } from '../mcp/server.ts' // TES-856: an agent's HTTP call of an approval-tier route is held as call_api
import { INSTANCE_TOKEN_PREFIX, instanceTokenStatus, instanceTokenView, ipAllowed, ipNotAllowed, recordInstanceTokenDenial } from '../identity/instance-tokens.ts' // TES-475
import { clientIp, geoCountry } from '../identity/request.ts'
import { noteTokenUse } from '../client-details/record.ts' // TES-700
import { cookieName } from '../auth/cookie-name.ts' // TES-746: the port in the cookie name on loopback hosts
import { boundaryAnswer, isPublicProject, projectNotFound, reachesProject } from '../auth/project-boundary.ts' // TES-743
/** 0.18 (WS-O1): the project id of a project route (/v1/projects/:pid/… or /p/:pid/…). */
const PROJECT_PATH = /^\/(?:v1\/projects|p)\/([^/]+)/

/**
 * TES-875: 401 token_requires_mcp: a valid personal agent token (tsu_…) or an OAuth token issued for the MCP server,
 * sent to the HTTP API. Both act only on /mcp; the hint names what works on the HTTP API.
 */
export function tokenRequiresMcp(publicUrl: string, personal: boolean): SepareError {
  const base = publicUrl.replace(/\/$/, '')
  return new SepareError(401, 'token_requires_mcp', `${personal ? 'Personal agent tokens (tsu_…)' : 'OAuth tokens issued for the MCP server'} work only on the MCP endpoint ${base}/mcp, not on the HTTP API`, {
    details: { mcpUrl: `${base}/mcp` },
    hint: `Use it over MCP (${base}/mcp; call_api there runs any HTTP route as this credential). For the HTTP API, sign in with \`npx separe login --url ${base}\` (an OAuth login for the API), or send a project token (tsk_…; Settings › API › Tokens)`,
  })
}

/**
 * TES-344: the principal of an OAuth access token for the HTTP API on a non-MCP route. One-project grants are their
 * project token; grants over several projects become the user's view of the project in the path (none elsewhere).
 * A grant with an agent policy is refused: approvals exist only on MCP, and the API must not bypass them.
 */
function apiGrantPrincipal(app: App, secret: string, path: string): Principal {
  const p = agents(app).resolveMcpSecret(secret)
  if (!p) return { kind: 'anonymous' }
  const policy = p.kind === 'token' ? p.token.agentPolicy : p.kind === 'personal' ? p.credential.policy : null
  if (!isEmptyPolicy(policy)) throw new SepareError(403, 'agent_policy_requires_mcp', 'This login has an agent policy (approvals), which only applies on MCP; the HTTP API refuses it', { hint: 'Remove the policy from the grant under Account › Connections, or use the MCP server for these changes' })
  const m = PROJECT_PATH.exec(path)
  const pid = m ? safeDecode(m[1]) : null
  // TES-446: the project's organization may have turned off personal agent access, or revoked this connection there.
  const oid = pid ? app.admin.project(pid)?.organizationId : undefined
  if (p.kind !== 'personal') {
    if (oid && p.kind === 'token' && p.token.projectId === pid && !personalAgentAccessAllowed(app, oid)) throw partUnavailable(app, oid, 'disabled', pid ?? undefined)
    return p
  }
  if (orphanedInstanceScope(p.credential, p.user)) throw new SepareError(401, 'invalid_token', 'This login is no longer valid: its user is not an instance admin any more', { hint: ORPHANED_SCOPE_HINT })
  const token = pid ? personalTokenFor(app, p.user, p.credential, pid) : null
  if (!token && oid && pid && app.identity.userAccess(pid, p.user)) {
    const why = partDenial(app, p.credential, oid)
    if (why === 'revoked' || why === 'disabled') throw partUnavailable(app, oid, why, pid)
  }
  return token ? { kind: 'token', token: { ...token, credential: 'personal' } } : p
}
const safeDecode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }

/** Read-only POSTs (long GROQ queries and validation): a token with an agent policy may still send them. */
const READ_POST_PATH = /^\/p\/[^/]+\/[^/]+\/data\/(query|validate)\//
/**
 * TES-528 (TES-465): a token that carries an agent policy (approvals) writes over MCP only, where the policy applies.
 * On the HTTP API it may read (GET, HEAD, OPTIONS and the read-only query and validation POSTs); every other request
 * is refused, so the API cannot be used to skip an approval. MCP's call_api runs in-process and never reaches this.
 */
export function policyWriteGuard(p: Principal, method: string, path: string): void {
  // TES-450 (R3): an organization token on organization routes (create projects, members, tokens, modules) too.
  // TES-551 (M3, security review): a token linked to a custom agent carries the agent's approvals and tool list, which
  // apply on MCP only: it writes over MCP too, whatever its own policy says.
  const linked = p.kind === 'token' && !!p.token.actsAsAgentId
  if ((p.kind !== 'token' && p.kind !== 'organization') || (isEmptyPolicy(p.token.agentPolicy) && !linked)) return
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS' || path === '/mcp' || (method === 'POST' && READ_POST_PATH.test(path))) return
  if (linked) {
    throw new SepareError(403, 'agent_policy_requires_mcp', 'This token acts as an AI agent, whose approvals and tools apply only on MCP; the HTTP API refuses its writes', {
      hint: 'Write over MCP, where the agent\'s ask-first list and tools apply, or remove the agent link from the token (PATCH /v1/projects/<project>/tokens/<token> { "agentId": null })' })
  }
  throw new SepareError(403, 'agent_policy_requires_mcp', 'This token has an agent policy (approvals), which only applies on MCP; the HTTP API refuses its writes', {
    hint: 'Write over MCP, where the policy applies (call_api reaches the same routes), or remove the policy from the token in Settings › API › Tokens',
  })
}

/**
 * TES-856: the agent boundaries (src/auth/agent-boundaries.ts) on every request of an agent: a token of any kind, a
 * personal agent credential or OAuth connection, and in-process dispatch of MCP tools, call_api, the assistant and the
 * project's AI agents. A Studio-only route answers 403 studio_only (with the Studio address); an approval-tier route
 * runs only inside a call a person approved, and an agent's HTTP call of one is held for a person as call_api (202 with
 * the approval), as the same call over MCP is. People signed in to the Studio are never stopped here.
 */
/** TES-856: a dry run of a route that declares one (`dryRun` in its facts): in the query and an object body, or (in-process) in either. */
function declaredDryRun(c: Context<Env>, query: string | undefined, body: unknown, either = false): boolean {
  const inQuery = query === 'true' || query === '1'
  const inBody = typeof body === 'object' && body !== null && !Array.isArray(body) && (body as { dryRun?: unknown }).dryRun === true
  // Over the network both (a route reads one of them); in-process, a tool's dispatch puts it where its route reads it.
  if (either ? !inQuery && !inBody : !inQuery || (body !== undefined && !inBody)) return false
  return !!routeOf(c)?.facts.dryRun
}

/** TES-856: the permission a refused hold names: the admin of the level the route acts at. */
const holdPermission = (path: string) => path.startsWith('/v1/instance') ? 'instance:admin' : path.startsWith('/v1/organizations') ? 'organization administrator' : 'admin'

/** TES-856: does the caller reach the project or organization of a route (any permission there)? */
function reachesTarget(app: App, p: Principal, path: string, params: Record<string, string>): boolean {
  // Account routes are a person's: a credential without a user (project, organization, instance tokens) is refused
  // by the route itself (401 not a person).
  if (path.startsWith('/v1/auth/')) return p.kind === 'user' || p.kind === 'personal'
  if (params.pid) return !!app.admin.project(params.pid) && app.identity.access(p, params.pid).perms.size > 0
  if (params.oid) {
    if (p.kind === 'organization') return p.token.organizationId === params.oid
    const user = p.kind === 'user' || p.kind === 'personal' ? p.user : null
    return !!user && (user.isInstanceAdmin || !!app.identity.orgs.role(params.oid, user.id))
  }
  return true
}

async function boundaryGuard(app: App, c: Context<Env>, p: Principal, internal: boolean): Promise<Response | null> {
  if (!isAgentCaller(p)) return null
  const method = c.req.method, path = c.req.path
  const rule = routeRule(method, path)
  // assertRouteFacts refuses to start with a write route no rule names; a request of one is refused here all the same.
  if (!rule) { if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && routeOf(c)) throw forbidden(holdPermission(path)); return null }
  const ct = c.req.header('content-type') ?? ''
  let parsed = false, body: unknown
  const readBody = async () => {
    if (parsed) return body
    parsed = true
    if (ct && !ct.includes('json') && !ct.startsWith('text/')) return body = undefined
    const text = await c.req.text() // cached by Hono: the route reads the same body
    try { body = text ? JSON.parse(text) : undefined } catch { body = undefined }
    return body
  }
  const b = typeof rule.boundary === 'function' ? rule.boundary({ body: await readBody(), params: rule.params, app }) : rule.boundary
  if (b.tier === 'agent') return null
  // A project or organization the caller does not reach is the route's to refuse (404 or 403, as without the
  // boundaries): the boundary's answer, with its Studio link, would tell an outsider that the project exists.
  if (!reachesTarget(app, p, path, rule.params)) return null
  if (b.tier === 'studio') throw studioOnly(app, b.area!, routeIds(path, rule.params), { read: method === 'GET' || method === 'HEAD' })
  if (personApproved()) return null
  // A declared dry run (`dryRun` in the route's facts: it reads it) changes nothing and needs no approval. It carries dryRun in
  // the query and, with a JSON object body, in the body too (as call_api sends it), so a route that reads either one checks.
  if (declaredDryRun(c, c.req.query('dryRun'), ct ? await readBody() : undefined)) return null
  const where = studioUrl(app, b.area!, routeIds(path, rule.params))
  const refuse = (why: string) => new SepareError(403, 'approval_required', `${areaOf(b.area!).label}: an agent's change waits for a person's approval, ${why}`, {
    details: { area: b.area, url: where },
    hint: `Make the call over MCP (its tool, or call_api), where it waits for a person in the project's Inbox or in Approvals, or ask a person to make it in the Studio: ${where}`,
  })
  // In-process: a tool's dry run reaches a route that declares one (promote_dataset, import_project_settings, …);
  // any other call that reached the route without being held is refused (its tool decides the tier first).
  if (internal && declaredDryRun(c, c.req.query('dryRun'), ct ? await readBody() : undefined, true)) return null
  if (internal) throw refuse('and this call was not held for one')
  if (ct && !ct.includes('json') && !ct.startsWith('text/')) throw refuse('and only a JSON request can be held')
  const out = await holdApiCall(app, p, { method, path, query: c.req.query(), body: await readBody() })
  if (!out) throw refuse('which this credential can only ask for over MCP')
  // A credential with no call_api here (an operations instance token) cannot ask: the route's own refusal.
  if (out.unknownTool || (!out.error && out.result === undefined)) throw forbidden(holdPermission(path))
  if (out.error) throw new SepareError(out.error.code === 'approval_unavailable' || out.error.code.startsWith('invalid') ? 400 : 403, out.error.code, out.error.message, { ...(out.error.details !== undefined ? { details: out.error.details } : {}), ...(out.error.hint ? { hint: out.error.hint } : {}) })
  return c.json(out.result as object, 202)
}

/** A request that cannot be read as 400 bad_request, or null: invalid JSON, a broken percent-escape, a body nested too deeply. */
function malformedRequest(err: unknown, c: Context<Env>): SepareError | null {
  if (err instanceof SyntaxError) return badRequest(`Invalid JSON: ${err.message}`)
  // A path with a broken percent-escape (/admin/%E0%A4%A) or a body nested deeper than the stack allows is the client's
  // error: 400 without an internal-error entry in the server log (anyone can send them, signed in or not).
  if (err instanceof URIError) return badRequest('The URL has an invalid percent-encoding', undefined, 'Encode path segments with encodeURIComponent')
  if (err instanceof RangeError && /call stack/i.test(err.message)) {
    console.warn(`[separe] stack overflow on ${c.req.method} ${c.req.path} (answered 400: input nested too deeply)`)
    return badRequest('The request is nested too deeply', undefined, 'Send flatter JSON: documents hold at most 64 levels of objects and arrays')
  }
  return null
}

export function createHttpApp(app: App) {
  // TES-417 (0.44): project hosts. With a base domain, `<projectId>.<base>/v1/…` (or /vYYYY-MM-DD/…) is routed as
  // /p/<projectId>/v1/…, before routing: every middleware (access, CORS, rate limits, firewall, analytics, the request
  // log, caching) sees the normal form in c.req.path. Unknown project ids and other paths keep their path and are refused
  // by the project-host branch of the authentication middleware below. c.req.url keeps the address the client used.
  const badBase = baseDomainProblem(app.config.baseDomain)
  if (badBase) throw new SepareError(500, 'invalid_base_domain', `The base domain of project hosts: ${badBase}`, { hint: 'Set a domain such as api.example.com (with a wildcard DNS record *.api.example.com) in Server admin › Site address, or turn project hosts off: separe-server instance base-domain off' })
  // TES-464: the host is X-Forwarded-Host only from a trusted proxy (SEPARE_TRUSTED_PROXIES), else the Host header.
  const peerOf = (env: unknown) => (env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress
  const http = new Hono<Env>({
    getPath: (req, opts?: { env?: unknown }) => {
      const path = urlPath(req)
      if (!app.config.baseDomain || !PROJECT_HOST_PATH.test(path)) return path
      const label = projectHostLabel(app, hostOfRequest(req, peerOf(opts?.env), true))
      return label && app.admin.project(label) ? `/p/${label}${path}` : path
    },
  })

  // ---------------------------------------------------------------- errors & principal
  http.onError(async (err, c) => {
    // WS-D: 401s from the MCP endpoint point clients at OAuth discovery (MCP authorization spec, RFC 9728).
    if (err instanceof SepareError && err.status === 401 && c.req.path === '/mcp') {
      c.header('WWW-Authenticate', agents(app).oauth.challenge(err.code === 'invalid_token' ? { code: 'invalid_token', description: err.message } : undefined))
      // TES-747: one shape for every 401 of a JSON-RPC call: the envelope of a missing token (routes/delivery.ts), with
      // the reason in data.code and a hint, whether the token is missing, unknown, expired or no longer valid.
      if (c.req.method === 'POST') {
        noteError(c, { code: err.code, message: err.message, hint: err.hint })
        const rpc = await c.req.json().catch(() => null) as { id?: unknown } | unknown[] | null
        const id = Array.isArray(rpc) ? null : rpc?.id ?? null
        const modern = !!rpc && !Array.isArray(rpc) && declaresVersion(rpc as never)
        return c.json({ jsonrpc: '2.0', id, error: { code: refusalCode(modern, 'unauthorized'), message: err.message, data: { code: err.code, hint: err.hint ?? MCP_UNAUTHORIZED_HINT } } }, 401)
      }
    }
    err = malformedRequest(err, c) ?? err
    if (err instanceof SepareError) {
      // TES-743 (F3): a caller without access to the project learns no more than about an unknown one.
      let ds: string | undefined
      try { ds = c.req.param('dataset') } catch { ds = undefined }
      const outside = boundaryAnswer(app, c.get('principal'), c.req.method, c.req.path, err, ds)
      if (outside) {
        // TES-902: a refusal (401, 403) answered as an unknown project is still a refused request for the activity log.
        if (err.status === 401 || err.status === 403) c.set('refusedAs', err.status)
        // TES-915: nor by a header the route set before it refused (Cache-Control). Cookies are the session's, not the route's.
        for (const k of [...c.res.headers.keys()]) if (k !== 'set-cookie') c.header(k, undefined)
        err = outside
      }
    }
    // TES-429: "sign in" answers to a request whose session cookie ended say why, so the Studio can explain it.
    const ended = c.get('sessionEnded')
    if (ended && err instanceof SepareError && err.status === 401 && err.code === 'unauthorized') {
      err = sessionEndedError(ended, app.admin.sessionLimits())
      deleteCookie(c, cookieName(c, 'separe_session'), { path: '/' })
    }
    // TES-934: people who may change the AI settings read why the AI provider failed; everyone else what to do next.
    err = providerErrorFor(err, c.get('principal'))
    if (err instanceof SepareError) {
      // TES-357: the request log keeps what the client was told (and, for 5xx, the server stack).
      noteError(c, { code: err.code, message: err.message, hint: err.hint, details: err.details, stack: err.status >= 500 ? err.stack : undefined })
      for (const [k, v] of Object.entries(err.headers ?? {})) c.header(k, v)
      return c.json(err.toJSON(), err.status as any)
    }
    // TES-460: a write that found the SQLite file locked: 503 with Retry-After, never a 500.
    if (isSqliteBusy(err)) {
      const p = writePause(app)
      if (p?.database !== 'main') logBusy(err, `${c.req.method} ${c.req.path}`)
      const e = p?.database === 'main' ? maintenanceInProgress(p, { anonymous: (c.get('principal')?.kind ?? 'anonymous') === 'anonymous' }) : databaseBusy()
      noteError(c, { code: e.code, message: e.message, hint: e.hint })
      for (const [k, v] of Object.entries(e.headers ?? {})) c.header(k, v)
      return c.json(e.toJSON(), e.status as any)
    }
    // WS-S (TES-218): internal messages (paths, SQL, stack details) stay in the log; the client gets a reference.
    const errorId = randomSecret(6)
    console.error(`[separe] internal error ${errorId} on ${c.req.method} ${c.req.path}`, err)
    // TES-357: the request log (admins only) keeps the real message and stack with the errorId the client can quote.
    noteError(c, { code: 'internal_error', message: err instanceof Error ? err.message : String(err), hint: 'The server log has the details for this errorId', details: { errorId }, stack: err instanceof Error ? err.stack : undefined, errorId })
    return c.json({ error: { code: 'internal_error', message: 'Internal server error', details: { errorId }, hint: 'The server log has the details for this errorId' } }, 500)
  })
  /**
   * TES-747: a guessed API path (GET /v1/projects/<id>/query/production) names the routes with the same words, as
   * call_api does for agents (nearRoutes), and the reference. Only for /v1/ and /p/ paths; the routes are documented.
   */
  const nearRouteHint = (method: string, path: string): string | undefined => {
    if (!/^\/(v1|p)\//.test(path)) return undefined
    const api = http.routes.filter((r) => r.method !== 'ALL' && /^\/(v1|p)\//.test(r.path)).map((r) => ({ method: r.method, path: r.path.replace(/\/$/, '') }))
    // The routes as a person writes them: v1 for the version, and the project id of the guess when it named one.
    const pid = /\/(?:projects|p)\/([\w-]+)/.exec(path)?.[1]
    const near = nearRoutes(api as RouteInfo[], method, path).map((r) => r.replace('/:ver/', '/v1/').replace(/:pid\b|:projectId\b/, pid ?? ':projectId'))
    return `${near.length ? `Did you mean ${near.slice(0, 3).join(' or ')}? ` : ''}The HTTP API reference lists every route: https://separe.dev/docs/reference/http-api`
  }
  http.notFound((c) => {
    // TES-417: on a project host, name the path the client sent and where everything else lives.
    const ph = c.get('projectHost')
    const message = ph ? `No route for ${c.req.method} ${urlPath(c.req.raw)} on the project host of ${ph}` : `No route for ${c.req.method} ${c.req.path}`
    // TES-915: a path no route has says nothing about the project either (a module or archive guard may have answered it).
    const outside = boundaryAnswer(app, c.get('principal'), c.req.method, c.req.path, new SepareError(404, 'not_found', message))
    if (outside) throw outside
    const hint = ph ? `This host serves the project API: /v1/<route> here is /p/${ph}/v1/<route> on the site address. The Studio, MCP, sign-in and the instance API are at ${app.config.publicUrl}` : internalPrincipal(c.env) ? undefined : nearRouteHint(c.req.method, c.req.path) // call_api adds its own (describe_api)
    noteError(c, { code: 'not_found', message, hint })
    return c.json({ error: { code: 'not_found', message, ...(hint ? { hint } : {}) } }, 404)
  })

  // WS-S (TES-218): HSTS for one year when the public URL is https.
  const hstsAge = 31536000
  // TES-396: the site address can change at runtime (Server admin › Site address), so everything derived from it is computed per request.
  const hstsFor = () => app.config.publicUrl.startsWith('https://') ? `max-age=${hstsAge}` : null

  // ---------------------------------------------------------------- WS-S (TES-214): Host and Origin validation
  const publicOrigin = () => new URL(app.config.publicUrl).origin
  const extraHosts = env.list('SEPARE_ALLOWED_HOSTS').map((h) => h.toLowerCase())
  const hostName = (host: string) => host.toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
  // H (0.15): the media host (SEPARE_MEDIA_URL's host, plus SEPARE_MEDIA_HOSTS) serves only public asset URLs, like
  // Sanity's cdn.sanity.io: no Studio, API, MCP or auth there, no credentials read and no cookies set.
  const mediaProblem = mediaUrlProblem(app.config)
  if (mediaProblem) throw new SepareError(500, 'media_url_invalid', mediaProblem, { hint: 'Set SEPARE_MEDIA_URL to the origin of the media host, e.g. https://cdn.example.com, or unset it to serve media from SEPARE_PUBLIC_URL' })
  let mediaMemo = { publicUrl: '', hosts: [] as string[] }
  const mediaHostsNow = () => {
    if (mediaMemo.publicUrl !== app.config.publicUrl) mediaMemo = { publicUrl: app.config.publicUrl, hosts: mediaOnlyHosts(app.config) }
    return mediaMemo.hosts
  }
  const isMediaHost = (host: string | undefined) => { const m = host ? mediaHostsNow() : []; return m.length > 0 && m.includes(hostName(host!)) }
  /** Public asset paths: /images|files|thumbs/<projectId>/<dataset>/<file>. Signed private files (/files/private/…) are not media-host paths. */
  const MEDIA_PATH = /^\/(images|files|thumbs)\/(?!private\/)[^/]+\/[^/]+\/[^/]+$/
  /** Host names this instance answers to: loopback, SEPARE_PUBLIC_URL's host, SEPARE_ALLOWED_HOSTS, the media hosts and (TES-417) project hosts. */
  const hostAllowed = (host: string | undefined) => {
    if (!host) return false
    const name = hostName(host)
    return name === 'localhost' || name.endsWith('.localhost') || name === '127.0.0.1' || name === '::1'
      || name === hostOf(app.config.publicUrl) || extraHosts.includes(name) || mediaHostsNow().includes(name) || projectHostLabel(app, name) !== null
  }
  /**
   * Same origin as this request (any scheme: TLS may end at a proxy) or SEPARE_PUBLIC_URL's origin. On a project host
   * (TES-417) only the host itself: the Studio's origin is a foreign origin there, subject to the project's CORS list.
   */
  const isSelfOrigin = (c: Context<Env>, origin: string | undefined): boolean => {
    if (!origin) return true
    if (origin === publicOrigin() && !c.get('projectHost')) return true
    try { return new URL(origin).host.toLowerCase() === (requestHost(c) ?? '') } catch { return false }
  }
  // Public sign-in endpoints a foreign page must not drive (login CSRF, session swapping).
  const AUTH_FORMS = /^\/v1\/auth\/(login|login\/2fa|handoff|setup|setup\/check|accept-invite|accept-invite\/check|reset-password|reset-password\/check|forgot-password|confirm-email|magic-link|magic-link\/verify)$/ // TES-537: sign-in links

  // TES-357: X-Request-Id on every response (before analytics, which records the id).
  http.use('*', requestIdMiddleware())
  // TES-765: /robots.txt on every host and X-Robots-Tag on every response (Server admin › Site address › Search engines). Outside
  // everything else, so errors, redirects, maintenance answers and the Studio's files carry the header too.
  http.use('*', searchEnginesMiddleware(app))
  // TES-396 (0.42): infrastructure answered on any host, before analytics, the firewall and authentication.
  //  - GET /internal/tls/ask?domain=: Caddy's on-demand TLS asks before it gets a certificate. Only direct requests from
  //    loopback or a private network without proxy headers get an answer; everything else is a plain 404.
  //  - GET /.well-known/separe-check/<token>: the reachability round-trip (the token while it is valid, else 404).
  //  - The previous site address answers 301 (GET, HEAD) or 308 (other methods) to the new one during the grace period.
  http.use('*', async (c, next) => {
    const path = c.req.path
    if (path === ASK_PATH) {
      const peer = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress
      const forwarded = ['x-forwarded-for', 'forwarded', 'x-forwarded-host', 'x-real-ip', ...PLATFORM_CLIENT_HEADERS].some((k) => c.req.header(k) !== undefined)
      const ok = c.req.method === 'GET' ? askAnswer(app, c.req.query('domain'), { peer, forwarded }) : null
      if (ok === null) return c.json({ error: { code: 'not_found', message: `No route for ${c.req.method} ${path}` } }, 404)
      return c.text(ok ? 'ok' : 'not a host of this instance', ok ? 200 : 404, { 'cache-control': 'no-store' })
    }
    if (path.startsWith(CHECK_PATH) && (c.req.method === 'GET' || c.req.method === 'HEAD')) {
      const token = path.slice(CHECK_PATH.length)
      if (checkTokenValid(app, token)) return c.text(token, 200, { 'cache-control': 'no-store' })
      return c.text('', 404, { 'cache-control': 'no-store' })
    }
    if (path !== '/healthz') {
      const url = new URL(c.req.url)
      const to = previousRedirect(app, requestHost(c) ?? undefined, `${url.pathname}${url.search}`)
      if (to) return c.body(null, c.req.method === 'GET' || c.req.method === 'HEAD' ? 301 : 308, { location: to, 'cache-control': 'no-store' })
    }
    await next()
  })
  // TES-441: maintenance mode while a Studio restore runs (src/backups/studio-restore.ts). Still answered: /healthz (it
  // reports the maintenance), the Studio's files, sign-in and the restore status, so the admin's Studio can follow it.
  http.use('*', async (c, next) => {
    const m = app.maintenance
    if (!m) return next()
    const path = c.req.path
    if (path === '/healthz' || path === '/admin' || path.startsWith('/admin/') || path.startsWith('/v1/auth/') || path === '/v1/instance/backups/restore' || path.startsWith('/v1/instance/backups/restore/')) return next()
    throw new SepareError(503, 'maintenance', m.message, { details: { reason: m.reason, since: m.since, restoreId: m.restoreId }, headers: { 'Retry-After': String(m.retryAfter), 'Cache-Control': 'no-store' },
      hint: `Try again in ${m.retryAfter} seconds; GET /healthz says when the server is back` })
  })
  // TES-460: keep the server's busy_timeout in step with a write pause before anything (the session touch) writes.
  http.use('*', (c, next) => { writePause(app); return next() })
  // WS-N: analytics is the outermost middleware (N/W contract): it times every request, including rejected ones.
  installAnalytics(app, http)
  // TES-767: security-related traffic (firewall decisions, probes of secret paths, refused anonymous requests) into the
  // security log, with the firewall module on. It reads the answer, so it sits outside the firewall and the routes.
  http.use('*', async (c, next) => {
    const started = performance.now()
    await next()
    securityLog(app).observe(c, started)
  })
  // WS-Y (Y-04): bounded request bodies (SEPARE_MAX_BODY_MB; uploads and streaming imports have their own limits).
  http.use('*', bodyLimit(app.config))
  // TES-477: a write that changed who may read documents answers once their files have followed (src/media/follow.ts).
  // 0.63 review: only the jobs this request's own writes started; requests that changed nothing never wait.
  http.use('*', (c, next) => (c.req.method === 'GET' || c.req.method === 'HEAD' ? next() : fileFollow(app).settle(next)))
  // WS-W (TES-260): firewall, first pass. Requests without credentials are evaluated here, before authentication.
  const fw = firewall(app)
  http.use('*', fw.pre())

  http.use('*', async (c, next) => {
    const authStart = performance.now() // TES-357: the "auth" phase of the request log's timing
    // SEPARE_ALLOWED_HOSTS: only the listed host names (and loopback, the public URL's host, media and project hosts)
    // get in, so a DNS-rebound name (evil.example → 127.0.0.1) does not.
    const host = requestHost(c) ?? undefined // TES-464
    if (extraHosts.length && !hostAllowed(host)) {
      throw new SepareError(403, 'host_not_allowed', `Host ${host ?? '(none)'} is not allowed`, { hint: 'Open the Studio on localhost, or list the host name in SEPARE_ALLOWED_HOSTS' })
    }
    if (isMediaHost(host)) {
      // H (0.15): media host. Only GET/HEAD of public asset URLs; everything else is a 404 (nothing reveals the Studio or API).
      const method = c.req.method
      if (!(method === 'GET' || method === 'HEAD' || method === 'OPTIONS') || !MEDIA_PATH.test(c.req.path)) {
        throw new SepareError(404, 'not_found', `No route for ${method} ${c.req.path} on the media host`, { hint: 'This host serves only /images/, /files/ and /thumbs/ asset URLs; the API, MCP and Studio are on the CMS address (SEPARE_PUBLIC_URL)' })
      }
      if (method === 'OPTIONS') return c.body(null, 204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, HEAD, OPTIONS', 'access-control-max-age': '86400' })
      // Credentials are never read here: cookies and Authorization headers are ignored, every request is anonymous.
      c.set('principal', { kind: 'anonymous' })
      await next()
      finish(c, 'media')
      return
    }
    // TES-417 (0.44): a project host (<projectId>.<base>) serves the project API (rewritten to /p/<projectId>/v1/… by
    // getPath above) and the public asset URLs of its own project, nothing else. Bearer tokens and anonymous access
    // only: session cookies are never read or set here (like the media host).
    const ph = projectHostLabel(app, host ?? hostOfRequest(c.req.raw, undefined, true))
    if (ph !== null) {
      const method = c.req.method
      const raw = urlPath(c.req.raw)
      if (!app.admin.project(ph)) throw new SepareError(404, 'not_found', `No project ${ph} on this server`, { hint: `Project hosts are <projectId>.${app.config.baseDomain}; check the project id (Studio: Settings › General), or use ${app.config.publicUrl}/p/<projectId>/v1` })
      const media = PROJECT_HOST_MEDIA.exec(raw)
      if (media && safeDecode(media[1]) === ph && (method === 'GET' || method === 'HEAD' || method === 'OPTIONS')) {
        if (method === 'OPTIONS') return c.body(null, 204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, HEAD, OPTIONS', 'access-control-max-age': '86400' })
        c.set('principal', { kind: 'anonymous' })
        await next()
        finish(c, 'media')
        return
      }
      if (!PROJECT_HOST_PATH.test(raw) || !c.req.path.startsWith(`/p/${ph}/`)) {
        throw new SepareError(404, 'not_found', `No route for ${method} ${raw} on the project host of ${ph}`, { hint: `This host serves only the project API (/v1/… and /vYYYY-MM-DD/…) and the project's public media. The Studio, MCP, sign-in and the instance API are at ${app.config.publicUrl}` })
      }
      c.set('projectHost', ph)
    }
    const origin = c.req.header('origin')
    const foreign = origin !== undefined && !isSelfOrigin(c, origin)
    if (foreign && c.req.method === 'POST' && AUTH_FORMS.test(c.req.path)) throw new SepareError(403, 'cross_origin', 'Sign-in requests must come from the Studio')
    let principal: Principal = { kind: 'anonymous' }
    const authz = c.req.header('authorization')
    // WS-O: in-process dispatch from an MCP management tool carries its principal in the env (never from the network).
    const internal = internalPrincipal(c.env)
    if (internal) {
      seeAsGuard(app, internal, c.req.method, c.req.path, clientIp(c)) // TES-493: the limits of the mode hold for in-process dispatch too
      await boundaryGuard(app, c, internal, true) // TES-856: the agent boundaries hold for in-process dispatch too
      c.set('principal', internal)
      c.set('internal', true)
      return next()
    }
    if (authz?.startsWith('Bearer ') && c.req.path === '/v1/instance/metrics' && isMetricsToken(authz)) {
      // WS-M: the metrics scrape token is not an API token; the route checks it again.
    } else if (authz?.startsWith('Bearer ') && routeOf(c)?.facts.ownCredential) {
      // TES-833: the bearer is another service's own token (a chat platform's signed event): the route verifies it, and
      // the request stays anonymous here.
    } else if (authz?.startsWith('Bearer ')) {
      const secret = authz.slice(7).trim()
      const token = app.admin.tokenBySecret(secret)
      if (token) principal = { kind: 'token', token }
      else if (secret.startsWith(INSTANCE_TOKEN_PREFIX)) principal = instanceTokenPrincipal(c, secret) // TES-475
      else if (secret.startsWith('tsg_')) {
        // 0.18 (WS-O1): organization tokens work on the HTTP API and on /mcp. On a project route they act as a token of
        // that project (admin or developer), but only when the project belongs to their organization.
        const ot = app.identity.orgs.tokenBySecret(secret)
        if (ot) {
          principal = { kind: 'organization', token: ot }
          const pm = PROJECT_PATH.exec(c.req.path)
          const pid = pm ? safeDecode(pm[1]) : null
          if (pid && app.identity.orgs.ofProject(pid) === ot.organizationId) principal = { kind: 'token', token: orgTokenView(ot, pid) }
        }
      }
      // TES-344: OAuth access tokens issued for the HTTP API (separe login) work on project routes too: as the grant's
      // project token, or (grants over several projects) as the user's per-project view, like on /mcp.
      else if (c.req.path !== '/mcp' && secret.startsWith('tso_') && agents(app).oauth.accessTokenResource(secret) === agents(app).oauth.apiResource) {
        principal = apiGrantPrincipal(app, secret, c.req.path)
      }
      // WS-D/WS-O: OAuth access tokens (tso_…) and personal agent tokens (tsu_…) are only valid on the MCP endpoint.
      else if (c.req.path === '/mcp') {
        principal = agents(app).resolveMcpSecret(secret) ?? principal
        // WS-O3 (O3-02): an instance-scope credential of a user who is no longer an instance admin is refused outright.
        if (principal.kind === 'personal' && orphanedInstanceScope(principal.credential, principal.user)) throw new SepareError(401, 'invalid_token', 'This agent credential is no longer valid: its user is not an instance admin any more', { hint: ORPHANED_SCOPE_HINT })
      }
      // TES-875: a valid personal agent token (tsu_…) or an OAuth token issued for MCP, on the HTTP API: say why it is
      // refused here and what works, rather than "unknown or expired".
      else if ((secret.startsWith('tsu_') || secret.startsWith('tso_')) && agents(app).resolveMcpSecret(secret)) throw tokenRequiresMcp(app.config.publicUrl, secret.startsWith('tsu_'))
      if (principal.kind === 'anonymous') throw new SepareError(401, 'invalid_token', 'Unknown or expired API token', { hint: 'The token is mistyped, expired or revoked. Settings › API › Tokens lists the project tokens and makes new ones (or separe-server tokens create --project <id>); MCP clients can connect with OAuth instead' })
    } else {
      // TES-214: the session cookie only counts for requests from the Studio's own origin.
      // Other origins, even ones in the CORS list with "allow credentials", are anonymous: they use bearer tokens.
      // TES-417: never on a project host (token and anonymous access only).
      const cookie = foreign || ph !== null ? undefined : getCookie(c, cookieName(c, 'separe_session'))
      // TES-429: background requests (the Studio sends X-Separe-Passive: 1 while its user is idle) and live streams
      // do not count as activity, so an open but unattended tab still reaches the idle timeout. /v1/auth/session decides
      // itself: GET never counts, POST always does.
      const passive = c.req.header('x-separe-passive') === '1' || c.req.path === '/v1/auth/session' ||
        (c.req.method === 'GET' && (c.req.header('accept') ?? '').includes('text/event-stream'))
      const s = cookie ? app.admin.session(cookie, { touch: !passive }) : undefined
      if (s) {
        c.set('session', s.session)
        // TES-493: a session that sees Separe as another user acts as that user (with the limits of the mode) on every
        // route. Past the time limit this throws see_as_expired once and the session is the admin again.
        principal = seeAsPrincipal(app, s, clientIp(c)) ?? { kind: 'user', user: s.user, csrf: s.csrf }
        // TES-835: past the deadline of a required two-factor authentication, the session opens the setup and sign-out only.
        twoFactorGate(app, s.user, c.req.method, c.req.path)
        if (s.touched && s.session.remember) setSessionCookie(c, cookie!, s.session) // a remembered cookie slides with the session
      }
      else if (cookie) {
        // TES-429: an ended session: the request goes on anonymously (public reads work, a sign-in replaces the
        // cookie); a 401 names the reason and drops the cookie (onError: session_expired / session_revoked).
        c.set('sessionEnded', app.admin.sessionEnd(cookie))
      }
      // Cookie-authenticated writes must carry the CSRF token from /v1/auth/me.
      if (principal.kind === 'user' && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && !c.req.path.startsWith('/v1/auth/login') && !c.req.path.startsWith('/v1/auth/setup') && !c.req.path.startsWith('/oauth/') && !/^\/p\/[^/]+\/[^/]+\/data\/(query|validate)\//.test(c.req.path) && !FORM_INTAKE_PATH.test(c.req.path) /* WS-I: forms ignore cookies */ && !c.req.path.startsWith(UNSUBSCRIBE_PATH) /* TES-530: the signed link is the authority */) {
        // (read-only POSTs for long queries/validation are exempt)
        if (!safeEqual(c.req.header('x-csrf-token'), principal.csrf)) throw new SepareError(403, 'csrf', 'Missing or invalid X-CSRF-Token header')
      }
    }
    seeAsGuard(app, principal, c.req.method, c.req.path, clientIp(c)) // TES-493: read-only unless allowed; the account and credentials never
    c.set('principal', principal)
    const held = await boundaryGuard(app, c, principal, false) // TES-856: before the policy guard (a held call waits for a person, not for MCP)
    if (held) { c.res = held; finish(c, ph !== null ? 'project' : null); return c.res }
    policyWriteGuard(principal, c.req.method, c.req.path) // TES-528: approvals exist only on MCP
    // TES-700: the client of a token's use (client details); never for in-process dispatch (returned above).
    if (principal.kind === 'token' || principal.kind === 'personal') noteTokenUse(app, principal, { ip: clientIp(c), userAgent: c.req.header('user-agent') ?? null, country: geoCountry(c) })
    phase(c, 'auth', authStart)
    await next()
    finish(c, ph !== null ? 'project' : null)
  })
  /**
   * TES-475: an instance token (tsi_…). Expired and revoked tokens get 401 invalid_token, a request from outside the
   * token's IP allowlist 403 ip_not_allowed; both are recorded in the activity log (instance_token.denied, at most once a
   * minute per token and reason). On a project route a `read` token in reach acts as that project's read token; anything
   * else keeps the instance principal, which Identity.access gives no project permission (src/identity/service.ts).
   */
  function instanceTokenPrincipal(c: Context<Env>, secret: string): Principal {
    const t = app.identity.instanceTokens.bySecret(secret)
    if (!t) return { kind: 'anonymous' } // 401 invalid_token below
    const status = instanceTokenStatus(t)
    const ip = clientIp(c)
    if (status !== 'active') {
      recordInstanceTokenDenial(app, t, status, c.req.path, ip)
      throw new SepareError(401, 'invalid_token', status === 'expired' ? 'This instance token has expired' : 'This instance token was revoked', {
        hint: 'An instance admin creates a new one under Server admin › Security › API (or `separe-server tokens create --instance`)' })
    }
    if (!ipAllowed(t, ip)) { recordInstanceTokenDenial(app, t, 'ip_not_allowed', c.req.path, ip); throw ipNotAllowed() }
    app.identity.instanceTokens.touch(t, app.activity.maskIp(ip)) // TES-528: stored as the activity log's IP setting says
    const pm = PROJECT_PATH.exec(c.req.path)
    const pid = pm ? safeDecode(pm[1]) : null
    const view = pid && app.admin.project(pid) ? instanceTokenView(t, pid, app.identity.orgs.ofProject(pid) ?? null) : null
    return view ? { kind: 'token', token: view } : { kind: 'instance', token: t }
  }

  /**
   * WS-S (TES-218): baseline security headers on every response (routes may set stricter ones).
   * TES-256: write into the finished response's headers directly. c.header() after the handler returned rebuilds the
   * whole Response (and makes @hono/node-server leave its fast path) on every call, which cost about a third of the
   * CPU of a cached query. Responses with immutable headers (e.g. a proxied fetch) fall back to c.header().
   * H (0.15): media-host responses never carry cookies and may be read cross-origin (public, immutable assets).
   * TES-417: project-host responses never carry cookies either.
   */
  function finish(c: Context<Env>, kind: 'media' | 'project' | null) {
    const media = kind === 'media'
    const headers = c.res.headers
    const set = (k: string, v: string) => {
      if (headers.has(k)) return
      try { headers.set(k, v) } catch { c.header(k, v) }
    }
    set('X-Content-Type-Options', 'nosniff')
    set('Referrer-Policy', 'strict-origin-when-cross-origin')
    if (!media && !/^\/(images|files)\//.test(c.req.path)) set('X-Frame-Options', 'DENY') // assets may be framed by websites
    const hsts = hstsFor()
    if (hsts) set('Strict-Transport-Security', hsts)
    if (media) set('Access-Control-Allow-Origin', '*')
    if (kind !== null && headers.has('set-cookie')) {
      try { headers.delete('set-cookie') } catch { c.res = new Response(c.res.body, { status: c.res.status, headers: [...c.res.headers].filter(([k]) => k.toLowerCase() !== 'set-cookie') }) }
    }
  }

  // WS-W: firewall, second pass for requests with a session or token (principal known; instance admins exempt).
  http.use('*', fw.post())

  // TES-022: asset URLs of private datasets in JSON responses (queries, documents, the media library, MCP results) are
  // signed for the caller when it can read the dataset. Anonymous callers and projects without a private dataset skip
  // this before the body is read. The ETag gets the expiry, so a client never revalidates into expired URLs.
  http.use('*', async (c, next) => {
    await next()
    const principal = c.get('principal')
    if (!principal || principal.kind === 'anonymous' || c.res.status >= 300) return
    if (!(c.res.headers.get('content-type') ?? '').startsWith('application/json')) return
    const pm = PROJECT_PATH.exec(c.req.path)
    if (pm ? !hasPrivateDataset(app, safeDecode(pm[1])) : c.req.path !== '/mcp') return
    const text = await c.res.clone().text()
    const signed = signMediaUrlsIn(app, principal, text)
    if (!signed) return
    const headers = new Headers(c.res.headers)
    headers.delete('content-length')
    const etag = headers.get('etag')
    if (etag) headers.set('etag', etag.replace(/"$/, `.s${signed.exp}"`))
    const status = c.res.status
    c.res = undefined // Hono's setter would copy the old headers (Content-Length, ETag) over the new ones
    c.res = new Response(signed.text, { status, headers })
  })

  // 0.17 (WS-C): routes of optional modules that are off answer 404 module_disabled (the route's facts: src/server/route-facts.ts).
  http.use('*', async (c, next) => {
    const facts = routeOf(c)?.facts
    if (facts && facts.module !== 'core' && facts.moduleCheck !== 'route') {
      const pid = PROJECT_PATH.exec(c.req.path)?.[1]
      const projectId = pid === undefined ? undefined : safeDecode(pid)
      if (!moduleEnabled(app, facts.module, projectId) && !facts.openedBy?.some((x) => moduleEnabled(app, x, projectId))) throw moduleOff(app, facts.module, projectId)
    }
    await next()
  })

  // 0.18 (WS-O1): API requests to project routes count toward the organization's monthly usage; past the
  // apiRequestsPerMonth quota they get 429 quota_exceeded (instance admins are never locked out).
  http.use('*', async (c, next) => {
    const pm = c.get('internal') ? null : PROJECT_PATH.exec(c.req.path)
    const oid = pm ? app.identity.orgs.ofProject(safeDecode(pm[1])) : null
    if (oid) {
      const limit = app.identity.orgs.get(oid)?.quotas.apiRequestsPerMonth
      const p = c.get('principal')
      // WS-O3 (O3-04): people signed in (not agents) are not locked out either: public traffic over the quota must not
      // stop the organization from working in the Studio. Their requests still count.
      if (limit !== undefined && limit !== null && !(p.kind === 'user' && (p.user.isInstanceAdmin || !p.agent))) {
        const used = apiRequestsThisMonth(app, oid)
        if (used >= limit) throw quotaExceeded('apiRequestsPerMonth', limit, used, 429)
      }
    }
    await next()
    // WS-O3 (O3-04): only requests the project served count. Refused ones (401, 403, 404, 429) are not the
    // organization's usage: otherwise anyone, another organization included, could use up its monthly quota and lock
    // its website out with 429s by sending requests that are turned away.
    // TES-434: presence (heartbeats, carets, the lists' re-reads) is the Studio's housekeeping, not API usage: a person
    // typing must not use up the quota the website's delivery API lives on.
    if (oid && ![401, 403, 404, 429].includes(c.res.status) && !routeOf(c)?.facts.uncounted) countApiRequest(app, oid)
  })

  // WS-G (TES-209): archived projects are read-only. Reads and delivery keep working; writes get 409 project_archived.
  // 0.18 (WS-O1): the projects of a suspended organization are read-only too (423 organization_suspended).
  const archiveGuard = async (c: Context<Env>, next: () => Promise<void>) => {
    const pid = c.req.param('pid')
    const route = pid && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) ? routeOf(c) : null
    if (pid && route && !route.facts.whileReadOnly) {
      if (app.admin.isArchived(pid)) throw projectArchived(pid)
      const suspended = app.admin.suspendedOrganization(pid)
      // WS-O3 (O3-16): anonymous callers (form posts, hooks) learn that the project is read-only, not the organization's name or id.
      if (suspended) throw c.get('principal').kind === 'anonymous' ? new SepareError(423, 'organization_suspended', 'This project is read-only for now', { hint: 'Try again later' }) : organizationSuspended(suspended)
    }
    await next()
  }
  http.use('/v1/projects/:pid', archiveGuard)
  http.use('/v1/projects/:pid/*', archiveGuard)
  http.use('/p/:pid/*', archiveGuard)

  const userOf = (c: Context<Env>) => {
    const p = c.get('principal')
    if (p.kind !== 'user') throw unauthorized()
    return p.user
  }
  const access = (c: Context<Env>, pid: string): Access => {
    app.project(pid)
    return app.identity.access(c.get('principal'), pid)
  }
  const accessInside = (c: Context<Env>, pid: string): Access => {
    const p = c.get('principal')
    if (p.kind === 'anonymous') throw unauthorized()
    if (!reachesProject(app, p, pid)) { c.set('refusedAs', 403); throw projectNotFound(pid) } // recorded as a refused request (TES-902)
    return access(c, pid)
  }
  const need = (a: Access, perm: Permission, dataset?: string) => {
    if (a.principal.kind === 'anonymous') throw unauthorized()
    assertCan(a, perm, dataset)
  }
  const pctx = (c: Context<Env>, dsName?: string): Ctx => {
    checkApiVersion(c.req.param('ver'))
    const project = app.project(c.req.param('pid')!)
    const ds = app.dataset(project, dsName ?? c.req.param('dataset'))
    return { project, ds, access: app.identity.access(c.get('principal'), project.id) }
  }
  const body = async <T = any>(c: Context<Env>, opts: { nullable?: boolean } = {}): Promise<T> => {
    const text = await c.req.text()
    if (!text) return {} as T
    const v = JSON.parse(text)
    // TES-509: U+0000 is refused in names, ids, emails and labels (every request body of the management API under
    // /v1, and every object key). Postgres cannot store the character: a lookup with it finds nothing, the write that
    // followed stored the value without it, and so missed a duplicate (a second user or invitation with the same
    // email). Content (/p/:project/…) keeps it inside documents: they are stored as JSON, where it is an escape.
    if (text.includes('\\u0000') && holdsNul(v, c.req.path.startsWith('/p/'))) {
      throw new SepareError(400, 'invalid_text', 'The request contains the character U+0000, which names, ids, emails and labels cannot hold', { hint: 'Remove the character U+0000 (a NUL, %00) from the value and send the request again' })
    }
    if (v === null && opts.nullable) return v
    // Routes read fields of the body (`b.mutations`): a JSON `null`, number or string is a client error, not a TypeError (500).
    if (v === null || typeof v !== 'object') throw new SepareError(400, 'bad_request', 'The request body must be a JSON object', { hint: 'Send a JSON object such as {"query": "*[0]"}; the route\'s reference page lists its fields' })
    return v
  }
  const bool = (v: string | undefined) => v === 'true' || v === '1'

  // ---------------------------------------------------------------- CORS for the delivery API
  http.use('/p/:pid/*', async (c, next) => {
    const origin = c.req.header('origin')
    const pid = c.req.param('pid')
    // WS-I: public form intake applies its own per-form origin allow-list (src/server/routes/forms.ts).
    if (origin && app.admin.project(pid) && !FORM_INTAKE_PATH.test(c.req.path)) {
      if (!isSelfOrigin(c, origin)) {
        const rules = app.admin.cors(pid)
        const rule = rules.find((r) => r.origin === origin) ?? rules.find((r) => r.origin === '*')
        if (!rule) {
          if (c.req.method === 'OPTIONS') {
            // TES-915: a preflight carries no credential, so it learns no more than about an unknown project.
            if (!isPublicProject(app, pid)) throw projectNotFound(pid)
            return c.body(null, 403)
          }
          throw new SepareError(403, 'cors', `Origin ${origin} is not allowed`, { hint: 'Add it under Settings › API › CORS origins' })
        }
        if (rule.origin === '*' && c.req.header('authorization')) throw new SepareError(403, 'cors', 'Wildcard origins only allow anonymous reads')
        const allow: Record<string, string> = { 'Access-Control-Allow-Origin': rule.origin === '*' ? '*' : origin }
        if (rule.allowCredentials) allow['Access-Control-Allow-Credentials'] = 'true'
        for (const [k, v] of Object.entries(allow)) c.header(k, v)
        c.header('Vary', 'Origin')
        if (c.req.method === 'OPTIONS') {
          c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
          c.header('Access-Control-Allow-Headers', 'Authorization, Content-Type, Last-Event-ID, X-Separe-Tag, X-Separe-Client') // TES-008: live resume; TES-361: request tags and clients
          c.header('Access-Control-Max-Age', '600')
          return c.body(null, 204)
        }
        await next()
        // TES-334: a route that returns its own Response (the live SSE stream, proxied files) does not get the headers
        // set above (Hono keeps them for responses it builds itself), and browsers then block it whatever the CORS
        // list says. Write them into the final response, and keep Origin in its Vary.
        corsOnResponse(c, allow)
        return
      }
    }
    await next()
  })
  // TES-460: heavy maintenance of the main SQLite file (full vacuum, rebuild indexes) holds its write lock: changes are
  // refused at once with 503 maintenance_in_progress, reads go on (src/store/maintenance/pause.ts). Here, after CORS,
  // analytics and authentication, so a refused cross-origin request is readable and logged. Routes declared with
  // `whilePaused` (src/server/route-facts.ts: reads that take a body, MCP, the maintenance route, Stay signed in) pass.
  http.use('*', async (c, next) => {
    const m = c.req.method
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next()
    const p = writePause(app)
    if (p?.database !== 'main' || routeOf(c)?.facts.whilePaused) return next()
    const anonymous = (c.get('principal')?.kind ?? 'anonymous') === 'anonymous'
    const e = maintenanceInProgress(p, { anonymous })
    if (c.req.path === '/oauth/token') { // RFC 6749 § 5.2 error shape
      for (const [k, v] of Object.entries(e.headers ?? {})) c.header(k, v)
      return c.json({ error: 'temporarily_unavailable', error_description: e.message }, 503)
    }
    throw e
  })
  function corsOnResponse(c: Context<Env>, allow: Record<string, string>) {
    const headers = c.res.headers
    const set = (k: string, v: string) => { try { headers.set(k, v) } catch { c.header(k, v) } }
    for (const [k, v] of Object.entries(allow)) if (headers.get(k) !== v) set(k, v)
    const vary = headers.get('vary')
    if (!vary) set('Vary', 'Origin')
    else if (!vary.split(',').some((v) => v.trim().toLowerCase() === 'origin' || v.trim() === '*')) set('Vary', `${vary}, Origin`)
  }

  /** TES-429: Remember me: a persistent cookie until the session's deadline; otherwise a browser-session cookie. */
  function setSessionCookie(c: Context<Env>, value: string, session: SessionRow) {
    const maxAge = cookieMaxAge(session, app.admin.sessionLimits())
    setCookie(c, cookieName(c, 'separe_session'), value, { httpOnly: true, sameSite: 'Lax', path: '/', secure: app.config.publicUrl.startsWith('https'), ...(maxAge !== undefined ? { maxAge } : {}) })
  }
  /** TES-475: read-only instance operations (health, metrics, database statistics, backup status, updates): the instance admin or an `ops` instance token. */
  const instanceOps = (c: Context<Env>): Principal => {
    const p = c.get('principal')
    if (instancePermissions(p).has('instance:ops')) return p
    // As instanceAdmin: anonymous callers get 401, every valid credential that is not enough 403 (TES-749).
    if (p.kind === 'anonymous') throw unauthorized()
    throw forbidden('instance:admin')
  }
  const instanceAdmin = (c: Context<Env>) => {
    // TES-475, TES-749: a valid credential that is not a person (an instance, organization, project or personal token) is
    // authenticated, but not the instance admin: 403. Only anonymous callers get 401.
    const k = c.get('principal').kind
    if (k !== 'user' && k !== 'anonymous') throw forbidden('instance:admin')
    const u = userOf(c)
    if (!u.isInstanceAdmin) throw forbidden('instance:admin')
    // WS-O3: an instance admin's credential scoped to one organization is not the superadmin (defence in depth: such
    // principals only arrive through internal dispatch).
    const p = c.get('principal')
    if (p.kind === 'user' && (p.organizationScope || p.organizationProjects)) throw forbidden('instance:admin') // TES-717: nor one limited to some projects
    return u
  }
  const h: Helpers = { userOf, access, accessInside, need, pctx, body, bool, instanceAdmin, instanceOps, setSessionCookie, isSelfOrigin, levelCaller: levelCaller(app, { access, need, instanceAdmin }) }
  // TES-894: each area registers in the scope of its module; what a route file does not say about a route comes from here.
  const core = new Routes(http).scope({ module: 'core' })
  registerIdentity(core, app, h) // WS-B: first, so its request context + audit middleware wrap the other routes
  registerAgents(core, app, h) // WS-D: before the other routes, so its per-token rate limiter runs before every route
  registerAuth(core, app, h)
  registerSignIn(core, app, h) // TES-537: sign-in methods and the magic link
  registerTwoFactor(core, app, h) // TES-835: required two-factor authentication
  registerDocs(core, app, h) // built-in documentation for the Studio's Help page
  registerSkills(core, app, h) // TES-270: agent skills (public)
  registerProjects(core, app, h)
  registerData(core, app, h)
  registerLive(core, app, h) // TES-008: live content (SSE)
  registerMedia(core, app, h) // WS-P: media library (after data: uploads and DELETE stay there)
  registerForms(core.scope({ module: 'forms' }), app, h) // WS-I (before delivery: /files/private/* must win over /files/:pid/:dataset/:file)
  registerStructure(core, app, h)
  registerPlugins(core, app, h) // WS-A: before delivery (its /admin/* SPA fallback would shadow /admin/plugins/*)
  registerDataops(core, app, h) // WS-E: export/import, snapshots, backups, deploy
  registerDelivery(core, app, h)
  registerTaxonomy(core, app, h)
  registerTree(core, app, h) // 0.37 (K1)
  registerViews(core, app, h) // 0.54 (TES-448)
  registerTemplates(core, app, h) // TES-482 (N1)
  registerI18n(core, app, h)
  registerRoutes(core, app, h) // WS-K
  registerFeeds(core.scope({ module: 'feeds' }), app, h) // 0.99 (TES-557)
  registerRedirects(core, app, h) // WS-K 0.5: redirect manager
  registerDictionary(core, app, h) // WS-K 0.5: UI dictionary
  registerFields(core, app, h) // WS-L
  registerAgentAccess(core, app, h) // WS-O: personal agent tokens, agent policies, approval requests
  registerInternalHttp(app, http) // WS-O: MCP management tools dispatch to these routes in-process
  registerCache(core, app, h) // WS-M: metrics, cache status and invalidation
  registerAnalytics(core.scope({ module: 'analytics' }), app, h) // WS-N: analytics API (project and instance)
  registerActivity(core, app, h) // 0.34 (TES-365): the activity log (project, organization, instance)
  registerClientDetails(core, app, h) // TES-700: the client details settings (instance, organization, project)
  registerNotificationChannels(core.scope({ module: 'notifications' }), app, h) // the notifications module: channels, rules and deliveries (instance, organization, project)
  registerDigests(core.scope({ module: 'digests' }), app, h) // TES-819: the digests module: digests of a project or organization, and a person's subscriptions
  registerChat(core.scope({ module: 'chat' }), app, h) // TES-833: chat channels: connections, the platform's events, a person's chat accounts
  registerSavedViews(core, app, h) // TES-517 (B8): saved views of every kind (documents, calendar, activity and analytics filters)
  registerDashboards(core, app, h) // TES-518: the instance, organization and project dashboards
  registerFirewall(core.scope({ module: 'firewall' }), app, h) // WS-W: firewall settings, test console, events, bans, website snapshot
  registerSecurity(core, app, h) // TES-767: Security › Sign-ins (core) and Live traffic (firewall module)
  registerTranslation(core.scope({ module: 'translation' }), app, h) // WS-T: glossary, providers, bulk jobs, review
  registerReleases(core, app, h) // TES-010: releases, release versions, scheduled publishing
  registerHistory(core, app, h) // WS-R (TES-014): revision retention
  registerRetention(core, app, h) // TES-517 (B14): every log's retention in one list
  registerTrash(core, app, h) // 0.40 (TES-387): the Trash (deleted documents and media)
  registerStorage(core, app, h) // P (TES-013): database and media backends (instance admins)
  registerDatabase(core, app, h) // Server admin › Database & storage: read-only statistics (sizes by area and table) and maintenance (instance admins)
  registerBackups(core, app, h) // TES-430: server backups (instance admins)
  registerOrganizationBackups(core, app, h) // TES-925: the organization's backup policy
  registerPreview(core, app, h) // TES-009: preview origins, document preview targets, draft-mode tokens
  registerAutomations(core.scope({ module: 'automations' }), app, h) // TES-281 (WS-M): automations API and incoming hooks
  registerAutomationSecrets(core.scope({ module: 'automations' }), app, h) // TES-281: automation secrets (write-only values)
  registerAutomationAlerts(core.scope({ module: 'automations' }), app, h) // TES-281 (0.10, WS-K): automation failure alerts
  registerEmail(core, app, h) // WS-N: email settings, log, test, suppressions, delivery events
  registerInstanceAi(core.scope({ module: 'ai' }), app, h) // 0.21 (WS-W): the server's LLM
  registerAssistant(core.scope({ module: 'ai' }), app, h) // 0.37 (A1, TES-373): the AI assistant and its conversations
  registerProjectAi(core.scope({ module: 'ai' }), app, h) // 0.37 (TES-372): AI governance per project and the AI log
  registerAiInstructions(core.scope({ module: 'ai' }), app, h) // TES-551: instructions at every level, the prompt preview
  registerAiAgents(core.scope({ module: 'ai' }), app, h) // TES-551: agents (custom agents with the agents module), runs, approvals, revert, kill switches
  registerAiGoals(core.scope({ module: 'ai' }), app, h) // TES-773: standing goals
  registerAiPersonas(core.scope({ module: 'ai' }), app, h) // TES-777
  registerAiMemory(core.scope({ module: 'ai' }), app, h) // TES-551 (M4): your AI preferences, proposed instructions and their review
  registerAiEvals(core.scope({ module: 'ai' }), app, h) // TES-551 (M5): feedback on answers, eval cases and runs, usage per agent, the OTLP trace export
  registerModules(core, app, h) // 0.17 (WS-C): optional modules (instance switch)
  registerTypeLocks(core, app, h) // TES-684: type locks
  registerTasks(core, app, h) // 0.17 (WS-C): the Tasks queue (agent drafts, tool calls, automation approvals)
  registerInbox(core, app, h) // TES-771: the one Inbox
  registerApprovals(core, app, h) // TES-694: agent calls held outside projects (the instance's and each organization's approvals)
  registerOnboarding(core, app, h) // WS-O: GET /v1/instance/doctor, project onboarding checklist
  registerFileMoves(core, app, h) // TES-509: GET /v1/instance/file-moves, POST /v1/instance/file-moves/retry
  registerUpdates(core, app, h) // TES-355: GET /v1/instance/updates
  registerSiteAddress(core, app, h) // TES-396: the site address and the first-run wizard's progress
  registerSearchEngines(core, app, h) // TES-765: GET/PATCH /v1/instance/search-engines
  registerReachProbe(core, app) // TES-399: the reachability probe for other servers (Server admin › Site address, off by default)
  registerDeletedProjects(core, app, h) // TES-925
  registerProjectSnapshots(core, app, h) // TES-925
  registerOrganizations(core, app, h) // 0.18 (WS-O1): organizations, members, tokens, quotas, usage, transfer
  registerMembersBulk(core, app, h) // feat/org-roles: organization roles, bulk role changes (bulk invitations: the invitation routes)
  registerMemberDetail(core, app, h) // 2026-12-04: GET …/members/export and GET …/members/:uid
  registerInstanceTokens(core, app, h) // TES-475: instance tokens (Server admin › Security › API)
  registerSeeAs(core, app, h) // TES-493: See as another user
  registerProfiles(core.scope({ module: 'profiles' }), app, h) // TES-483: user profiles (the profiles module)
  registerBrand(core, app, h) // TES-830: brand images of organizations and projects
  registerCalendar(core, app, h) // TES-501: the publishing calendar
  registerPreviewLinks(core, app, h) // TES-561: preview links hosted by this server and their public page /preview/<token>
  registerComments(core.scope({ module: 'comments', openedBy: ['notes'] }), app, h) // TES-521: comments (the comments module)
  registerSharing(core, app, h) // TES-556: restricted documents, who has access to a document
  registerNotes(core.scope({ module: 'notes' }), app, h) // TES-586: project notes (the notes module)
  registerDiscussions(core.scope({ module: 'discussions' }), app, h) // TES-585: project discussions (the discussions module)
  registerFiles(core, app, h) // TES-587: Other files (files:manage), the orphans report, storage by source
  registerMentions(core, app, h) // TES-482 (N3): who may be mentioned in page text
  registerSearch(core, app, h) // TES-432: full-text search and the search index
  registerPassages(core, app, h) // TES-763: passages of documents and the text of files
  registerTranscripts(core, app, h) // TES-457: transcribe audio and video, transcripts as WebVTT

  assertRouteFacts(http, (method, path) => routeRule(method, path) !== null) // TES-894: a route without facts, or a write route without an agent tier, does not start the server
  const untiered = settingsSections().filter((x) => !hasSettingsTier(x.scope, x.section)) // TES-894: the same for the sections of update_settings
  if (untiered.length) throw new Error(`Settings sections without an agent tier (SETTINGS_SECTIONS, src/auth/agent-boundaries.ts): ${untiered.map((x) => `${x.scope}/${x.section}`).join(', ')}`)
  return http
}
