// WS-O (TES-201..204) routes: personal agent tokens and connected OAuth apps (Account → Connections), agent policies
// of project tokens (Settings › API › Connections), the tool catalog for policy editors, and approval requests (review queue).
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { assertKnownTypes, assertTypesWithin, cappedPermissions, inDatasetScope, isScopedAccess, parseTypeScope, reachOf, TOKEN_TYPES, type Access } from '../../auth/permissions.ts'
import { assertMayMint, credentialBeyond, everythingFor, metByProvider } from '../../auth/sso/reach.ts' // TES-582
import { assertWriteScopeAvailable, parseWriteScope, type WriteScope } from '../../auth/write-scope.ts' // TES-583
import { checkTokenWriteScope } from '../../auth/project-tokens.ts'
import { writeScopeWarnings } from '../../content/write-scope.ts'
import { SepareError, badRequest, notFound, unauthorized } from '../../lib/errors.ts'
import { PERMISSIONS, type Permission, type TypeScope, type User } from '../../store/types.ts'
import { agents } from '../../agent/index.ts'
import type { CredentialScope, PartInput, PersonalToken } from '../../agent/credentials.ts'
import { credentialReach, personalAgentAccessAllowed } from '../../agent/reach.ts' // TES-446
import { assertAgentCredentialsAllowed } from '../../auth/two-factor-policy.ts' // TES-835
import { EMPTY_POLICY, normalizePolicy, withCreator, describePolicy, storedPolicy, TOOL_GROUPS, POLICY_PRESETS } from '../../mcp/policy.ts'
import { describeOrigin } from '../../agent/origin.ts' // WS-G (TES-208)
import { catalogFor } from '../../mcp/server.ts'
import { toolsetCatalog } from '../../mcp/toolsets.ts' // TES-713
import { privateTypes } from '../../content/visibility.ts' // C15
import type { Env, Http, Helpers } from './shared.ts'
import { projectsForUser, organizationNotFound } from '../../organizations/access.ts' // 0.18 (WS-O1)
import { organizationsOf } from './organizations.ts' // 0.18 (WS-O1)
import { setTokenAgent } from '../../ai/agent-link.ts' // TES-551 (M3)
import { assertCallerLive } from '../../auth/credential-recovery.ts' // TES-597 (review M1)
import { derivedTokens, revocationOptions, revokeDerivedTokens } from '../../auth/derived-tokens.ts' // TES-976
import { STEP_UP_FIELDS, adminCapablePersonal, adminCapableProjectToken, confirmAdminCredential, fewerApprovals, listWidens, noticeAdminCredential, noticePersonalCredential, personalNoticeReach, reachText, reachWidens, type PersonalReach } from '../../auth/credential-power.ts' // TES-596 (review)
import { whenText } from '../../email/details.ts'
import { clientDetailsOf } from '../../client-details/record.ts' // TES-700

const strList = (v: unknown, field: string): string[] | null => {
  if (v === undefined || v === null) return null
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x)) throw badRequest(`${field} must be an array of strings or null`)
  return [...new Set(v as string[])]
}

export function registerAgentAccess(http: Http, app: App, h: Helpers) {
  const svc = agents(app)
  const store = svc.credentials
  const { access, need, body } = h

  /** A person signed in to the Studio (agents acting as their user never manage credentials or decide approvals). */
  const human = (c: Context<Env>, what: string): User => {
    const p = c.get('principal')
    if (p.kind !== 'user') throw new SepareError(p.kind === 'anonymous' ? 401 : 403, p.kind === 'anonymous' ? 'unauthorized' : 'human_required', `${what} needs a person signed in to the Studio`, { hint: 'Agents and API tokens cannot do this; ask a person' })
    if (p.agent) throw new SepareError(403, 'human_required', `${what} needs a person signed in to the Studio; agents cannot do this`)
    return p.user
  }
  /** TES-582: the organization whose provider asks for a second factor itself, in a session of its single sign-on. */
  const metIn = (c: Context<Env>) => { const s = c.get('session'); return s ? metByProvider(app, s) : null }
  /** The calling agent's own policy (a token principal carries it), to cap what it may grant to others. */
  const callerPolicy = (a: Access) => (a.principal.kind === 'token' ? a.principal.token.agentPolicy ?? EMPTY_POLICY : null)
  const callerTokenId = (a: Access) => (a.principal.kind === 'token' ? a.principal.token.id : null)

  // ---------------------------------------------------------------- catalog
  http.get('/v1/agent/tool-groups', (c) => {
    if (c.get('principal').kind === 'anonymous') throw unauthorized()
    return c.json({ groups: TOOL_GROUPS, toolsets: toolsetCatalog(app), presets: POLICY_PRESETS })
  })
  http.get('/v1/projects/:pid/agent/tools', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    return c.json({ groups: TOOL_GROUPS, toolsets: toolsetCatalog(app), presets: POLICY_PRESETS, tools: catalogFor(app, app.project(a.projectId), a) })
  })

  // ---------------------------------------------------------------- one project token (0.17: one endpoint shape)
  // GET /tokens/:id: the token with its governance, who created it (TES-208) and its policy (the tools that wait for approval).
  http.get('/v1/projects/:pid/tokens/:id', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const token = app.admin.tokens(a.projectId).find((t) => t.id === c.req.param('id'))
    if (!token) throw notFound('Token', 'list_tokens (GET /v1/projects/<project>/tokens) lists the project\'s tokens')
    const policy = storedPolicy(token.agentPolicy ?? null)
    return c.json({ token: { ...token, effectiveRateLimit: svc.tokenLimit(token) || null }, origin: token.origin ?? null, originSummary: describeOrigin(token.origin), policy, summary: describePolicy(policy) })
  })

  // PATCH /tokens/:id { rateLimit?, types?, writeScope?, policy? }: limits, the type scope (C15), the write scope (TES-583) and the agent policy
  // (which tools wait for a person) in one call. A credential never changes itself; an agent keeps at least its own approvals.
  http.patch('/v1/projects/:pid/tokens/:id', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const id = c.req.param('id')
    if (callerTokenId(a) === id) throw new SepareError(403, 'self_modification', 'A credential cannot change its own limits, type scope or agent policy', { hint: 'Ask a person to change them under Settings › API › Connections' })
    const token = app.admin.tokens(a.projectId).find((t) => t.id === id)
    if (!token) throw notFound('Token', 'list_tokens (GET /v1/projects/<project>/tokens) lists the project\'s tokens')
    // TES-551 (M2): an AI agent's credential is managed with its agent (role, scope), never as a token.
    if (token.agentId) throw new SepareError(409, 'agent_credential', 'This token is the credential of an AI agent', { details: { agentId: token.agentId }, hint: 'Change the agent instead (its role and scope: PUT /v1/projects/<project>/ai/agents/<agent>), or delete the agent' })
    const b = await body(c)
    const known = ['rateLimit', 'types', 'writeScope', 'policy', 'agentId']
    const extra = Object.keys(b).filter((k) => !known.includes(k) && !STEP_UP_FIELDS.includes(k)) // TES-596: the step-up's own fields
    if (extra.length) throw badRequest(`Unknown token fields: ${extra.join(', ')}`, { allowed: known })
    // Validate everything first, then write (a bad field never leaves a half-applied change).
    const patch: { rateLimit?: number | null; types?: TypeScope } = {}
    if ('rateLimit' in b) {
      if (b.rateLimit !== null && (!Number.isInteger(b.rateLimit) || b.rateLimit < 1 || b.rateLimit > 100_000)) throw badRequest('rateLimit must be an integer between 1 and 100000 (requests per minute) or null')
      patch.rateLimit = b.rateLimit
    }
    if ('types' in b) {
      // C15: a key left out keeps the token's current list; the result is normalized (write within read).
      const types = parseTypeScope(b.types, token.types ?? TOKEN_TYPES)
      const names = app.schemas.get(a.projectId).documentTypes().map((t) => t.name)
      assertKnownTypes(types, names)
      // WS-S (TES-211): a type-limited admin token would be project-wide anyway (admin needs an unscoped credential).
      if (token.permissions.includes('admin') && isScopedAccess({ datasets: null, types })) throw new SepareError(400, 'bad_request', 'admin tokens cannot be limited to document types', { hint: 'Create a token without "admin" for a type-limited agent (an admin token reads every type, private content included)' })
      assertTypesWithin(types, a, names, privateTypes(app.schemas.get(a.projectId))) // WS-S (TES-217 R-01): only what the caller reads itself
      patch.types = types
    }
    // TES-583: left out it stays, null removes it. A connected app keeps the permissions its person gave it, without the
    // ones that cannot go with a limit for as long as it has one.
    let writeScope: WriteScope | null | undefined
    if ('writeScope' in b) {
      writeScope = svc.oauth.clientNameForToken(id) ? parseWriteScope(b.writeScope) : checkTokenWriteScope(b.writeScope, token.permissions)
    }
    // 0.17: an agent setting the policy keeps at least its own approvals (no escalation).
    const policy = 'policy' in b ? withCreator(normalizePolicy(b.policy ?? null), callerPolicy(a)) : undefined
    // TES-596 (review): fewer approvals on an admin token is a wider credential: a person confirms it. Third review: so is
    // unlinking it from its agent (a linked token has at most the agent's role, never admin; unlinked it has admin again).
    const unlinks = 'agentId' in b && b.agentId === null && !!token.actsAsAgentId
    const unlimits = writeScope === null && !!token.writeScope // with a limit it cannot administer
    const widens = adminCapableProjectToken(token.permissions) && ((!!policy && fewerApprovals(storedPolicy(token.agentPolicy ?? null), policy)) || unlinks || unlimits)
    if (widens) await confirmAdminCredential(c, app, h, b, unlinks ? 'Unlinking an API token with admin from its agent' : unlimits ? 'Removing the write limit of an app with admin' : 'Fewer approvals for an API token with admin')
    // TES-551 (M3): link the token to a custom agent (it acts as the agent) or unlink it (null). A credential that acts
    // as an agent never changes links (an agent cannot move itself or another token onto an agent).
    if ('agentId' in b) {
      if (b.agentId !== null && (typeof b.agentId !== 'string' || !b.agentId)) throw badRequest('agentId must be a custom agent\'s id or slug, or null to remove the link')
      if (a.agent?.agentId || (a.principal.kind === 'token' && (a.principal.token.agentId || a.principal.token.actsAsAgentId))) throw new SepareError(403, 'self_modification', 'A credential that acts as an AI agent cannot link tokens to agents', { hint: 'Ask a person to link the token under Settings › API › Connections' })
    }
    if (Object.keys(patch).length) { svc.store.setTokenGovernance(a.projectId, id, patch); svc.limiter.reset(`tok:${id}`) }
    if (patch.types) app.activity.record({ action: 'token.types_changed', projectId: a.projectId, actor: a, target: { type: 'token', id }, details: { label: token.label, types: patch.types } })
    if (writeScope !== undefined) {
      app.admin.setTokenWriteScope(a.projectId, id, writeScope)
      app.activity.record({ action: 'token.write_scope_changed', projectId: a.projectId, actor: a, target: { type: 'token', id }, details: { label: token.label, writeScope, before: token.writeScope ?? null } })
    }
    if (widens) noticeAdminCredential(app, a.principal.kind === 'user' ? a.principal.user : null, `${unlinks ? 'admin power again (unlinked from its agent) for' : unlimits ? 'admin power again (its write limit was removed) for' : 'fewer approvals for'} the admin API token "${token.label}" in ${app.project(a.projectId).name}`, { projects: [a.projectId] })
    if (policy) {
      store.setTokenPolicy(a.projectId, id, policy)
      app.activity.record({ action: 'token.policy_changed', projectId: a.projectId, actor: a, target: { type: 'token', id }, details: { label: token.label, policy: describePolicy(policy) } })
    }
    if ('agentId' in b) {
      const agent = setTokenAgent(app, a.projectId, id, b.agentId as string | null)
      svc.limiter.reset(`tok:${id}`)
      app.activity.record({ action: 'token.agent_linked', category: 'agents', projectId: a.projectId, actor: a, target: { type: 'token', id }, summary: agent ? `Linked token ${token.label} to the ${agent.name} agent` : `Removed the agent link of token ${token.label}`,
        details: { label: token.label, agent: agent ? { id: agent.id, slug: agent.slug, name: agent.name } : null, before: token.actsAsAgentId ?? null } })
    }
    return c.json({ token: app.admin.tokens(a.projectId).find((t) => t.id === id), ...(writeScope ? { warnings: writeScopeWarnings(app.schemas.get(a.projectId), app.project(a.projectId), writeScope) } : {}) })
  })

  // ---------------------------------------------------------------- personal agent tokens (Account › Connections)
  // 0.18 (WS-O1): the user's projects include every project of the organizations they administer.
  // TES-446: one credential spans organizations: scope "all" (every organization of the user, now and later),
  // "organizations" (one part per chosen organization: its projects or all, an optional permission cap) or, for
  // instance admins, "instance" (every project and the instance tools).
  const projectsOf = (u: User, organizationId?: string | null) => new Set(projectsForUser(app, u, organizationId).map((p) => p.id))
  const out = (t: PersonalToken, u: User) => {
    const { policy, ...rest } = t
    const reach = credentialReach(app, u, t)
    const name = (pid: string) => app.admin.project(pid)?.name ?? pid
    return { ...rest, policy, policySummary: describePolicy(policy), oauth: t.kind === 'oauth' ? { client: svc.oauth.clientNameForPersonal(t.id) ?? null } : null,
      // TES-446: every organization the credential reaches, with the status of its part there (active, revoked by the organization, disabled there).
      organizations: reach.map((o) => ({ ...o, projectNames: o.projects?.map(name) ?? null, revokedBy: t.organizations.find((p) => p.organizationId === o.id)?.revokedBy ?? null })) }
  }
  /**
   * TES-446: the scope and parts of a credential from { organizations: "*" | [{ id, projects?, permissions? }] } or the
   * shortcut { projects: [ids] } (one part per organization of those projects). Neither: every organization ("*").
   */
  const scopeInput = (u: User, b: Record<string, unknown>): { scope: CredentialScope; organizations: PartInput[] } => {
    // The 0.18 single organizationId is gone; refusing it keeps an old client from silently getting every organization.
    if ('organizationId' in b) throw badRequest('organizationId was replaced by organizations', undefined, 'Send "organizations": [{ "id": "<organization>" }] (or "*" for all of them, the default)')
    if (b.organizations !== undefined && b.projects !== undefined && b.projects !== null) throw badRequest('Send organizations or projects, not both', undefined, 'organizations: [{ "id": "<org>", "projects": ["<project>"] }] names projects per organization')
    const mine = organizationsOf(app, { kind: 'user', user: u })
    const all = (): { scope: CredentialScope; organizations: PartInput[] } => everythingFor(app, u) // TES-582: never more than the session opens
    const checkPerms = (v: unknown, where: string): Permission[] | null => {
      const perms = strList(v, where) as Permission[] | null
      for (const p of perms ?? []) if (!PERMISSIONS.includes(p)) throw badRequest(`Unknown permission ${p} in ${where}`, { allowed: PERMISSIONS })
      if (perms && !perms.length) throw badRequest(`${where} must not be empty (null = no extra cap)`)
      return perms
    }
    if (b.organizations === undefined || b.organizations === null || b.organizations === '*') {
      if (!Array.isArray(b.projects)) return all()
      const projects = strList(b.projects, 'projects')!
      if (!projects.length) throw badRequest('projects must not be empty (leave it out for every project)')
      const minePids = projectsOf(u)
      const parts: PartInput[] = []
      for (const pid of projects) {
        if (!minePids.has(pid)) throw new SepareError(403, 'forbidden', `You are not a member of project ${pid}`)
        const oid = app.admin.project(pid)!.organizationId
        const part = parts.find((p) => p.organizationId === oid)
        if (part) part.projects!.push(pid)
        else parts.push({ organizationId: oid, projects: [pid], permissions: null })
      }
      return { scope: 'organizations', organizations: parts }
    }
    if (!Array.isArray(b.organizations) || !b.organizations.length) throw badRequest('organizations must be "*" or a non-empty array of { id, projects?, permissions? }', undefined, 'GET /v1/auth/agent-access lists your organizations')
    const parts: PartInput[] = []
    for (const raw of b.organizations as unknown[]) {
      const o = (raw && typeof raw === 'object' ? raw : { id: raw }) as Record<string, unknown>
      const oid = typeof o.id === 'string' ? o.id : ''
      if (!mine.some((m) => m.organization.id === oid)) throw organizationNotFound(oid)
      if (parts.some((p) => p.organizationId === oid)) throw badRequest(`Organization ${oid} is listed twice`)
      const projects = strList(o.projects, `organizations[${oid}].projects`)
      if (projects) {
        if (!projects.length) throw badRequest(`organizations[${oid}].projects must not be empty (null = every project there)`)
        const minePids = projectsOf(u, oid)
        for (const pid of projects) if (!minePids.has(pid)) throw badRequest(`Project ${pid} is not one of your projects in organization ${oid}`, { organizationId: oid })
      }
      parts.push({ organizationId: oid, projects, permissions: checkPerms(o.permissions, `organizations[${oid}].permissions`) })
    }
    return { scope: 'organizations', organizations: parts }
  }
  const parseInput = (u: User, b: Record<string, unknown>, partial: boolean, cur?: PersonalToken) => {
    const patch: Partial<Pick<PersonalToken, 'label' | 'permissions' | 'datasets' | 'projectDatasets' | 'types' | 'writeScope' | 'policy' | 'rateLimit' | 'expiresAt'>> = {}
    if (!partial || b.label !== undefined) {
      const label = String(b.label ?? '').trim()
      if (!label) throw badRequest('label is required')
      patch.label = label
    }
    if ('permissions' in b) {
      const perms = strList(b.permissions, 'permissions') as Permission[] | null
      for (const p of perms ?? []) if (!PERMISSIONS.includes(p)) throw badRequest(`Unknown permission ${p}`, { allowed: PERMISSIONS })
      if (perms && !perms.length) throw badRequest('permissions must not be empty (null = everything you have)')
      patch.permissions = perms
    }
    // WS-G (TES-206): `datasets` is a map { projectId: [names], "*": [names] } (null = every dataset);
    // `projectDatasets` sets only the per-project map. Names are checked against each project's datasets.
    if ('datasets' in b) {
      if (b.datasets === null) { patch.datasets = null; patch.projectDatasets = null }
      else if (typeof b.datasets === 'object' && !Array.isArray(b.datasets)) {
        const { '*': fallback, ...perProject } = b.datasets as Record<string, unknown>
        patch.datasets = strList(fallback ?? null, 'datasets["*"]')
        patch.projectDatasets = projectDatasetMap(u, perProject)
      } else throw badRequest('datasets must be an object { "<projectId>": ["<dataset>", …], "*": ["<dataset>", …] } or null', undefined, 'Use "*" for the datasets of every other project, for example { "*": ["production"] }')
    }
    if ('projectDatasets' in b) {
      if (b.projectDatasets !== null && (typeof b.projectDatasets !== 'object' || Array.isArray(b.projectDatasets))) throw badRequest('projectDatasets must be an object { "<projectId>": ["<dataset>", …] } or null')
      patch.projectDatasets = b.projectDatasets === null ? null : projectDatasetMap(u, b.projectDatasets as Record<string, unknown>)
    }
    if (patch.datasets && !patch.datasets.length) throw badRequest('datasets must not be empty (null = every dataset)')
    // C15: the type scope, always within the user's own (both apply). WS-S (TES-217 R-01): private content only of the
    // types named in types.read; read null = everything the user reads.
    if ('types' in b) patch.types = parseTypeScope(b.types, cur?.types ?? TOKEN_TYPES)
    // TES-583: a limit of its own, on top of the user's. Everything the user has goes without administration while there is one.
    if ('writeScope' in b) patch.writeScope = parseWriteScope(b.writeScope)
    const granted = patch.permissions !== undefined ? patch.permissions : cur?.granted
    if (granted && (cur?.kind ?? 'pat') === 'pat') assertWriteScopeAvailable(patch.writeScope !== undefined ? patch.writeScope : cur?.writeScope ?? null, granted)
    if ('policy' in b) patch.policy = normalizePolicy(b.policy)
    if ('rateLimit' in b) {
      if (b.rateLimit !== null && (!Number.isInteger(b.rateLimit) || (b.rateLimit as number) < 1 || (b.rateLimit as number) > 100_000)) throw badRequest('rateLimit must be an integer between 1 and 100000 (requests per minute) or null')
      patch.rateLimit = b.rateLimit as number | null
    }
    if ('expiresInDays' in b) {
      if (b.expiresInDays !== null && (!Number.isInteger(b.expiresInDays) || (b.expiresInDays as number) < 1 || (b.expiresInDays as number) > 3650)) throw badRequest('expiresInDays must be an integer between 1 and 3650, or null (never)')
      patch.expiresAt = b.expiresInDays === null ? null : new Date(Date.now() + (b.expiresInDays as number) * 864e5).toISOString()
    }
    return patch
  }
  /** WS-G (TES-206): validate a per-project dataset map against the user's projects and each project's datasets. */
  const projectDatasetMap = (u: User, raw: Record<string, unknown>): Record<string, string[]> | null => {
    const mine = projectsOf(u)
    const out: Record<string, string[]> = {}
    for (const [pid, v] of Object.entries(raw)) {
      if (!mine.has(pid)) throw new SepareError(403, 'forbidden', `You are not a member of project ${pid}`, { hint: 'Keys of projectDatasets are ids of your projects (GET /v1/auth/agent-access lists them)' })
      const names = strList(v, `projectDatasets.${pid}`)
      if (!names?.length) throw badRequest(`projectDatasets.${pid} must name at least one dataset`, undefined, 'Leave a project out of the token\'s projects to exclude it, or omit its key to use the default dataset scope')
      const known = new Set(app.admin.datasets(pid).map((d) => d.name))
      const unknown = names.filter((n) => !known.has(n))
      if (unknown.length) throw badRequest(`Unknown dataset(s) in project ${pid}: ${unknown.join(', ')}`, { datasets: [...known] })
      out[pid] = names
    }
    return Object.keys(out).length ? out : null
  }
  const own = (u: User, id: string) => {
    const t = store.personal(id)
    if (!t || t.userId !== u.id) throw notFound('Agent token', 'GET /v1/auth/agent-access lists your personal agent tokens and connected apps')
    return t
  }

  /** TES-582: credentialBeyond() for a connected app: its project, or the credential behind it. */
  const grantBeyond = (u: User, g: ReturnType<typeof svc.oauth.userGrants>[number]): SepareError | null => {
    if (g.scope.kind === 'project') { const oid = app.identity.orgs.ofProject(g.scope.projectId); return credentialBeyond(app, u, { scope: 'organizations', organizations: oid ? [{ organizationId: oid }] : [] }) }
    const t = g.personalTokenId ? store.personal(g.personalTokenId) : undefined
    return t ? credentialBeyond(app, u, t) : null
  }
  /** Taking access away is refused only to a session limited to one organization, for what reaches beyond it. */
  const assertInside = (u: User, beyond: SepareError | null) => { if (beyond && reachOf(u)?.only) throw beyond }

  http.get('/v1/auth/agent-access', (c) => {
    const u = human(c, 'Managing agent access')
    // TES-582: a session limited to one organization sees the credentials that stay inside it.
    const tokens = store.personalForUser(u.id).filter((t) => !reachOf(u)?.only || !credentialBeyond(app, u, t))
    const grants = svc.oauth.userGrants(u.id).filter((g) => !reachOf(u)?.only || !grantBeyond(u, g))
    // TES-700: the client of each credential's last use, while client details keeps it.
    const refOf = (g: { tokenId: string | null; personalTokenId: string | null }) => (g.tokenId ? `api:${g.tokenId}` : g.personalTokenId ? `personal:${g.personalTokenId}` : '')
    const used = clientDetailsOf(app, 'token', [...tokens.map((t) => `personal:${t.id}`), ...grants.map(refOf)])
    return c.json({
      tokens: tokens.map((t) => ({ ...out(t, u), lastUsedClient: used.get(`personal:${t.id}`) ?? null })),
      grants: grants.map((g) => ({ ...g, lastUsedClient: used.get(refOf(g)) ?? null })),
      // WS-G (TES-206): the datasets the user can use in each project, for per-project dataset scopes.
      projects: [...projectsOf(u)].map((id) => {
        const p = app.admin.project(id)
        const ua = app.identity.userAccess(id, u)
        return { id, name: p?.name ?? id, archived: !!p?.archivedAt, organizationId: p?.organizationId ?? null, datasets: app.admin.datasets(id).map((d) => d.name).filter((n) => inDatasetScope(ua, n)) }
      }),
      // TES-446: a credential reaches all of these, or the ones chosen (instance admins: the instance scope by default).
      organizations: organizationsOf(app, { kind: 'user', user: u }).map(({ organization: o, role }) => ({ id: o.id, name: o.name, slug: o.slug, role: u.isInstanceAdmin ? 'administrator' : role,
        personalAgentAccess: personalAgentAccessAllowed(app, o.id) })),
      instanceScope: u.isInstanceAdmin,
      mcpUrl: app.mcpUrl,
    })
  })
  http.post('/v1/auth/agent-tokens', async (c) => {
    const u = human(c, 'Creating a personal agent token')
    assertAgentCredentialsAllowed(app, u, 'Creating a personal agent token', metIn(c)) // TES-835
    assertMayMint(app, u) // TES-582
    const b = await body(c)
    const { organizations: _o, projects: _p, organizationId: _x, ...rest } = b
    const reach = scopeInput(u, b) // TES-446
    const input = parseInput(u, rest, false)
    // TES-596 (review): a credential that can administer (the instance scope, or admin within its cap where the person
    // has it) outlives the session that made it: "Confirm it's you" first (after the checks); its administrators hear about it.
    const power: PersonalReach = { scope: reach.scope, organizations: reach.organizations, permissions: cappedPermissions(input.permissions ?? null, input.writeScope) }
    const capable = adminCapablePersonal(app, u, power)
    if (capable) await confirmAdminCredential(c, app, h, b, 'A personal agent token that can administer', undefined, { always: reach.scope === 'instance' }) // TES-693: instance-wide always asks
    assertCallerLive(c, app) // TES-597 (review M1): no await from here to the insert
    const { token, secret } = store.createPersonal({ userId: u.id, kind: 'pat', scope: reach.scope, organizations: reach.organizations, label: input.label!, permissions: input.permissions ?? null,
      datasets: input.datasets ?? null, projectDatasets: input.projectDatasets ?? null, types: input.types ?? null, writeScope: input.writeScope ?? null, policy: input.policy ?? null, rateLimit: input.rateLimit ?? null, expiresAt: input.expiresAt ?? null })
    const orgIds = reach.organizations.map((p) => p.organizationId)
    app.activity.record({ action: 'agent_token.created', organizationId: orgIds.length === 1 ? orgIds[0] : null, actor: c.get('principal'), target: { type: 'agent_token', id: token.id }, details: { label: token.label, prefix: token.prefix, scope: reach.scope, organizations: reach.organizations, permissions: token.permissions, datasets: token.datasets, projectDatasets: token.projectDatasets, ...(token.writeScope ? { writeScope: token.writeScope } : {}), policy: describePolicy(token.policy) } })
    if (capable) noticeAdminCredential(app, u, `a personal agent token "${token.label}" that can administer`, personalNoticeReach(app, u, power), u.email)
    // TES-597: the person hears about every new token (a stolen session's token outlives the session).
    noticePersonalCredential(app, u, `A personal agent token "${token.label}"${capable ? ' that can administer' : ''} was created`, `A personal agent token "${token.label}" (${token.prefix}…) was created for your Separe account${capable ? '. It can administer' : ''}.`,
      [{ label: 'Token', value: `${token.label} (${token.prefix}…)` }, { label: 'Reach', value: reachText(app, power) }, { label: 'Can administer', value: capable ? 'Yes' : 'No' }, { label: 'Expires', value: token.expiresAt ? whenText(Date.parse(token.expiresAt)) : 'Never' }])
    return c.json({ token: out(token, u), secret, mcp: app.mcpSnippet(secret) }, 201)
  })
  http.patch('/v1/auth/agent-tokens/:id', async (c) => {
    const u = human(c, 'Changing a personal agent token')
    const cur = own(u, c.req.param('id'))
    assertMayMint(app, u) // TES-582: changing one is making one
    const beyond = credentialBeyond(app, u, cur)
    if (beyond) throw beyond
    const b = await body(c)
    const { organizations: _o, projects: _p, organizationId: _x, ...rest } = b
    const patch: Parameters<typeof store.updatePersonal>[1] = parseInput(u, rest, true, cur)
    // TES-446: organizations/projects replace the parts (an organization's revocation stays in force).
    if ('organizations' in b || 'projects' in b || 'organizationId' in b) Object.assign(patch, scopeInput(u, b))
    // TES-596 (review): a credential that can administer afterwards and gets more asks "Confirm it's you": the power to
    // administer itself, a wider reach, a later or no expiry, more permissions or datasets, fewer approvals, another type
    // scope or per-project datasets. Narrowing it, a label or a rate limit asks nothing.
    const before: PersonalReach = { scope: cur.scope, organizations: cur.organizations, permissions: cur.permissions }
    const after: PersonalReach = { scope: patch.scope ?? cur.scope, organizations: patch.organizations ?? cur.organizations, permissions: cappedPermissions(patch.permissions !== undefined ? patch.permissions : cur.granted, patch.writeScope !== undefined ? patch.writeScope : cur.writeScope) }
    const later = (a: string | null | undefined, b0: string | null) => a !== undefined && (a === null ? b0 !== null : b0 !== null && Date.parse(a) > Date.parse(b0))
    const capableAfter = adminCapablePersonal(app, u, after)
    const gainsPower = capableAfter && !adminCapablePersonal(app, u, before)
    const widens = gainsPower || reachWidens(before, after) || later(patch.expiresAt, cur.expiresAt) || listWidens(patch.datasets, cur.datasets)
      || (patch.policy !== undefined && fewerApprovals(cur.policy, patch.policy)) || ('types' in b && JSON.stringify(patch.types) !== JSON.stringify(cur.types))
      || (patch.projectDatasets !== undefined && JSON.stringify(patch.projectDatasets) !== JSON.stringify(cur.projectDatasets))
    if (capableAfter && widens) await confirmAdminCredential(c, app, h, b, 'Widening a personal agent token that can administer', undefined, { always: after.scope === 'instance' }) // TES-693
    assertCallerLive(c, app) // TES-597 (review M1)
    const token = store.updatePersonal(cur.id, patch)
    if (!token) throw notFound('Agent token', 'GET /v1/auth/agent-access lists your personal agent tokens and connected apps') // revoked while the request ran
    if (capableAfter && widens) noticeAdminCredential(app, u, `wider access for the personal agent token "${token.label}", which can administer`, personalNoticeReach(app, u, after))
    svc.limiter.reset(`pat:${cur.id}`)
    app.activity.record({ action: 'agent_token.updated', actor: c.get('principal'), target: { type: 'agent_token', id: cur.id }, details: { label: token.label, fields: Object.keys(b).filter((k) => !STEP_UP_FIELDS.includes(k)), scope: token.scope, ...('writeScope' in b ? { writeScope: token.writeScope, before: cur.writeScope } : {}), policy: describePolicy(token.policy) } })
    return c.json({ token: out(token, u) })
  })
  // TES-976: ?dryRun=true answers the live project tokens it created; ?derived=true revokes them with it.
  http.delete('/v1/auth/agent-tokens/:id', { dryRun: true }, (c) => {
    const u = human(c, 'Revoking a personal agent token')
    const cur = own(u, c.req.param('id'))
    assertInside(u, credentialBeyond(app, u, cur)) // TES-582
    const { dryRun, derived } = revocationOptions(c)
    if (dryRun) return c.json({ dryRun: true, ...derivedTokens(app, c.get('principal'), cur.id) })
    const revoked = derived ? revokeDerivedTokens(app, c.get('principal'), { type: 'agent_token', id: cur.id, label: cur.label }) : null
    // An OAuth-backed credential is revoked by disconnecting its grant (that also kills the access and refresh tokens).
    const grant = svc.oauth.userGrants(u.id).find((g) => g.personalTokenId === cur.id)
    if (grant) svc.oauth.revokeGrant(grant.id)
    else store.deletePersonal(u.id, cur.id)
    app.activity.record({ action: 'agent_token.revoked', actor: c.get('principal'), target: { type: 'agent_token', id: cur.id }, details: { label: cur.label, ...(revoked ? { derivedTokens: revoked.derivedTokens.map((t) => t.id) } : {}) } })
    return c.json({ ok: true, ...revoked })
  })
  const ownGrant = (u: User, id: string | undefined) => {
    const g = svc.oauth.userGrants(u.id).find((x) => x.id === id)
    if (!g) throw notFound('Connected app', 'GET /v1/auth/agent-access lists your connected apps (grants)')
    return g
  }
  // TES-583: { writeScope }: the documents, fields and languages the app may change, on top of the user's own limits (null removes it).
  http.patch('/v1/auth/agent-grants/:id', async (c) => {
    const u = human(c, 'Changing a connected app')
    const g = ownGrant(u, c.req.param('id'))
    assertMayMint(app, u) // TES-582: as for a personal agent token, changing one is making one
    const beyond = grantBeyond(u, g)
    if (beyond) throw beyond
    const b = await body(c)
    const extra = Object.keys(b).filter((k) => k !== 'writeScope' && !STEP_UP_FIELDS.includes(k))
    if (extra.length || !('writeScope' in b)) throw badRequest(extra.length ? `Unknown fields: ${extra.join(', ')}` : 'writeScope is required', { allowed: ['writeScope'] }, 'Send { "writeScope": { "filter", "fields", "locales" } }, or null to remove the limit')
    const writeScope = parseWriteScope(b.writeScope)
    // Without the limit the app has the permissions again that did not go with it: with admin among them that is a wider credential.
    const pat = g.personalTokenId ? store.personal(g.personalTokenId) : null
    const power: PersonalReach = pat ? { scope: pat.scope, organizations: pat.organizations, permissions: pat.granted }
      : { scope: 'organizations', organizations: g.scope.kind === 'project' && g.scope.organizationId ? [{ organizationId: g.scope.organizationId, projects: [g.scope.projectId] }] : [], permissions: g.permissions }
    const widens = writeScope === null && !!g.writeScope && adminCapablePersonal(app, u, power)
    if (widens) await confirmAdminCredential(c, app, h, b, 'Removing the write limit of an app that can administer', undefined, { always: power.scope === 'instance' })
    assertCallerLive(c, app)
    svc.oauth.setGrantWriteScope(ownGrant(u, g.id).id, writeScope)
    if (widens) noticeAdminCredential(app, u, `admin power again (its write limit was removed) for the connected app "${g.client.name}"`, personalNoticeReach(app, u, power))
    app.activity.record({ action: 'oauth.grant_updated', projectId: g.scope.kind === 'project' ? g.scope.projectId : null, actor: c.get('principal'), target: { type: 'oauth_grant', id: g.id, label: g.client.name }, details: { client: g.client.name, writeScope, before: g.writeScope } })
    return c.json({ grant: ownGrant(u, g.id) })
  })
  http.delete('/v1/auth/agent-grants/:id', { dryRun: true }, (c) => {
    const u = human(c, 'Disconnecting an app')
    const g = ownGrant(u, c.req.param('id'))
    assertInside(u, grantBeyond(u, g)) // TES-582
    // TES-976: the project tokens the app left behind, as for a token.
    const credential = g.personalTokenId ?? g.tokenId
    const { dryRun, derived } = revocationOptions(c)
    if (dryRun) return c.json({ dryRun: true, ...derivedTokens(app, c.get('principal'), credential) })
    const revoked = derived ? revokeDerivedTokens(app, c.get('principal'), { type: 'oauth_grant', id: credential, label: g.client.name }) : null
    svc.oauth.revokeGrant(g.id)
    app.activity.record({ action: 'oauth.grant_revoked', projectId: g.scope.kind === 'project' ? g.scope.projectId : null, actor: c.get('principal'), target: { type: 'oauth_grant', id: g.id }, details: { client: g.client.name, ...(revoked ? { derivedTokens: revoked.derivedTokens.map((t) => t.id) } : {}) } })
    return c.json({ ok: true, ...revoked })
  })

}
