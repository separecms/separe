// TES-1012: custom MCP servers (the mcp_servers module; src/mcp-servers/).
//
// Management (mcp:manage; a person who changes a server or makes a token has the access it gives themselves):
//   GET    /v1/projects/:pid/mcp-servers                 the servers with their state, tokens and calls of 7 days
//   POST   /v1/projects/:pid/mcp-servers                 { title, description?, instructions?, enabled?, definition, dryRun? } → 201
//   GET    /v1/projects/:pid/mcp-servers/:id             one server with its tokens and the people connected to it
//   PATCH  /v1/projects/:pid/mcp-servers/:id             the same fields, revision? (409 when somebody saved in between), takeOver?, dryRun?
//   DELETE /v1/projects/:pid/mcp-servers/:id             with its tokens and connections
//   POST   /v1/projects/:pid/mcp-servers/preview         { definition } what a definition shows: documents per type, samples, tools
//   POST   /v1/projects/:pid/mcp-servers/:id/tokens      { label, access?, expiresInDays?, allowedIps? } → 201 with the secret, once
//   DELETE /v1/projects/:pid/mcp-servers/:id/tokens/:token
//   DELETE /v1/projects/:pid/mcp-servers/:id/connections/:grant
//
// The servers themselves:
//   POST   /mcp/:address                                 MCP over Streamable HTTP, with a token of the server (tsm_…) or OAuth
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { dryRunOf, noStore, type Env, type Helpers, type Http } from './shared.ts'
import type { Access } from '../../auth/permissions.ts'
import { can, personOf } from '../../auth/permissions.ts'
import type { User } from '../../store/types.ts'
import { SepareError, badRequest, notFound } from '../../lib/errors.ts'
import { agents } from '../../agent/index.ts'
import { handleMcp, mcpLimits } from '../../mcp/server.ts'
import { declaresVersion, refusalCode, sseMessages, MCP_UNAUTHORIZED_HINT } from '../../mcp/protocol.ts'
import { mcpCredential } from '../../mcp/credential.ts'
import { noteMcpClient } from '../../analytics/collector.ts'
import type { ActivityAction } from '../../activity/actions.ts'
import { parseCidr } from '../../identity/instance-tokens.ts'
import { requireStepUp } from '../../auth/step-up.ts'
import { documentTitle } from '../../schema/title.ts'
import { assertWithinPerson, boundToken, liveServer, mcpServers, serverStop, serverToken, serverUrl } from '../../mcp-servers/access.ts'
import { checkDefinition, definitionProblems, describeServer, invalidServer, readDefinition, SERVER_LIMITS, type McpServer, type ServerDefinition } from '../../mcp-servers/model.ts'
import type { ServerFields, ServerToken } from '../../mcp-servers/store.ts'
import { offeredTools, SERVER_TOOL_GROUPS } from '../../mcp-servers/tool-names.ts'

const FIELDS = ['title', 'description', 'instructions', 'enabled', 'definition'] as const
const SAMPLES = 3

export function registerMcpServers(http: Http, app: App, h: Helpers) {
  const base = '/v1/projects/:pid/mcp-servers'
  const store = () => mcpServers(app)

  const caller = (c: Context<Env>): Access => { const a = h.access(c, c.req.param('pid')!); h.need(a, 'mcp:manage'); return a }
  /** The person behind the call: they own what they make, and their access bounds it. A project token is nobody. */
  const personBehind = (c: Context<Env>, a: Access): User => {
    const p = c.get('principal')
    const id = p.kind === 'user' ? (p.seeAs ? null : p.user.id) : a.principal.kind === 'token' ? a.principal.token.userId ?? null : null
    const u = id ? app.admin.userById(id) : undefined
    if (!u) throw new SepareError(403, 'person_required', 'An MCP server belongs to a person, whose access bounds it', { hint: 'Do it signed in to the Studio, or with a personal agent token or an OAuth connection: a project token is nobody' })
    return u
  }
  const one = (c: Context<Env>, a: Access): McpServer => {
    const s = store().get(a.projectId, c.req.param('id')!)
    if (!s) throw notFound('MCP server', `GET /v1/projects/${a.projectId}/mcp-servers lists the project's servers`)
    return s
  }
  const personOut = (id: string | null) => { const u = id ? app.admin.userById(id) : undefined; return u ? { id: u.id, name: u.name || u.email } : null }
  const tokenOut = (t: ServerToken) => ({ id: t.id, label: t.label, prefix: t.prefix, access: t.access, allowedIps: t.allowedIps, createdBy: personOut(t.createdBy), createdAt: t.createdAt, expiresAt: t.expiresAt, lastUsedAt: t.lastUsedAt, expired: t.expiresAt <= new Date().toISOString() })
  const serverOut = (s: McpServer, usage = store().usage(s.projectId)) => {
    const tokens = store().tokens(s.id), connections = agents(app).oauth.serverConnections(s)
    const stop = s.enabled ? serverStop(app, s) : null
    return {
      id: s.id, title: s.title, description: s.description, instructions: s.instructions, enabled: s.enabled, state: !s.enabled ? 'off' : stop ? 'stopped' : 'on', ...(stop ? { stopped: stop } : {}),
      url: serverUrl(app, s), summary: describeServer(s.definition), definition: s.definition, tools: offeredTools(s.definition), problems: definitionProblems(s.definition, app.project(s.projectId), app.schemas.get(s.projectId)),
      owner: personOut(s.ownerId), revision: s.revision, createdAt: s.createdAt, updatedAt: s.updatedAt,
      usage: { days: 7, ...(usage.get(s.id) ?? { calls: 0, errors: 0 }) },
      lastUsedAt: [...tokens.map((t) => t.lastUsedAt), ...connections.map((g) => g.lastUsedAt)].filter((x): x is string => !!x).sort().at(-1) ?? null,
      tokens: tokens.map(tokenOut), connections: connections.map((g) => ({ id: g.id, client: g.client.name, user: { id: g.user.id, name: g.user.name || g.user.email }, createdAt: g.createdAt, lastUsedAt: g.lastUsedAt })),
    }
  }

  const text = (b: Record<string, unknown>, k: 'title' | 'description' | 'instructions', was: string): string => {
    if (b[k] === undefined) return was
    if (typeof b[k] !== 'string') throw invalidServer(k, 'must be text', `Send ${k} as text`)
    const v = (b[k] as string).trim()
    if (v.length > SERVER_LIMITS[k]) throw invalidServer(k, `longer than ${SERVER_LIMITS[k]} characters`, 'Shorten it')
    if (k === 'title' && !v) throw invalidServer(k, 'a server needs a title', 'Say what it is for, such as "Website assistant"')
    return v
  }
  /** The fields of a request over what is stored, checked against the project and against the person who saves them. */
  const read = (a: Access, b: Record<string, unknown>, was?: McpServer): ServerFields => {
    const unknown = Object.keys(b).filter((k) => !(FIELDS as readonly string[]).includes(k))
    if (unknown.length) throw badRequest(`Unknown fields: ${unknown.join(', ')}`, { allowed: FIELDS }, `A server has ${FIELDS.join(', ')}; what it shows and does goes in definition`)
    if (b.enabled !== undefined && typeof b.enabled !== 'boolean') throw invalidServer('enabled', 'must be true or false', 'Send true or false')
    const enabled = (b.enabled as boolean | undefined) ?? was?.enabled ?? true
    let definition = was?.definition
    if (b.definition !== undefined || !definition) {
      const project = app.project(a.projectId)
      definition = checkDefinition(readDefinition(b.definition ?? {}, was?.definition), project, app.schemas.get(project.id), app.admin.datasets(project.id).map((d) => d.name))
      const opens = (id: string) => { const u = app.admin.userById(id); return !!u && !!app.identity.userAccess(project.id, u) }
      const stranger = definition.people === 'members' ? undefined : definition.people.find((id) => !opens(id))
      if (stranger) throw invalidServer('people', `${stranger} is not a member of the project`, 'Send user ids of people who can open the project')
    }
    // Turning a server off, and new words, need no more than mcp:manage: they give nobody anything.
    if (b.definition !== undefined || !was || (enabled && !was.enabled)) assertWithinPerson(app, a.projectId, definition, a)
    return { title: text(b, 'title', was?.title ?? ''), description: text(b, 'description', was?.description ?? ''), instructions: text(b, 'instructions', was?.instructions ?? ''), enabled, definition }
  }
  /** What a definition shows, as a caller of the server would see it: documents per type and a few titles. */
  const preview = (a: Access, definition: ServerDefinition, ownerId?: string | null) => {
    const project = app.project(a.projectId), schema = app.schemas.get(project.id), ds = app.dataset(project, definition.dataset)
    const draft: McpServer = { id: 'preview', projectId: project.id, address: 'preview', title: '', description: '', instructions: '', enabled: true, ownerId: ownerId ?? null, definition, revision: 0, createdAt: '', updatedAt: '' }
    const who = { id: 'preview', label: 'Preview', people: [], actsFor: null, readOnly: false }
    const token = ownerId === undefined ? boundToken(draft, who, [{ access: a, person: personOf(a) }]) : serverToken(app, draft, who)
    if (!token) throw new SepareError(409, 'mcp_server_stopped', 'The server would show nothing: its owner cannot read this content', { hint: 'Take the server over (PATCH with takeOver: true), or choose other content' })
    const access = app.identity.access({ kind: 'token', token, via: 'mcp' }, project.id)
    const perspective = definition.perspective
    const view = app.content.viewFor({ project, ds, access }, perspective), all = app.content.viewFor({ project, ds, access: a }, perspective)
    return {
      summary: describeServer(definition), tools: offeredTools(definition),
      types: Object.keys(definition.types).map((name) => {
        const docs = view.byType(name)
        return { type: name, documents: docs.length, of: all.byType(name).length, samples: docs.slice(0, SAMPLES).map((d) => ({ id: d._id.replace(/^drafts\./, ''), title: documentTitle(schema.get(name), d, project.settings.i18n.defaultLanguage, { max: 120 }) })) }
      }),
    }
  }
  const record = (c: Context<Env>, action: ActivityAction, s: McpServer, details: Record<string, unknown> = {}) =>
    app.activity.record({ action, projectId: s.projectId, actor: c.get('principal'), target: { type: 'mcp_server', id: s.id, label: s.title }, details: { title: s.title, ...details } })

  // ---------------------------------------------------------------- servers
  http.get(base, (c) => {
    const a = caller(c)
    const usage = store().usage(a.projectId)
    noStore(c)
    return c.json({ servers: store().list(a.projectId).map((s) => serverOut(s, usage)), global: { url: app.mcpUrl }, toolGroups: SERVER_TOOL_GROUPS, limits: SERVER_LIMITS })
  })
  http.post(base, { dryRun: true }, async (c) => {
    const a = caller(c), me = personBehind(c, a)
    const { dry, rest } = dryRunOf(c, await h.body<Record<string, unknown>>(c))
    const f = read(a, rest)
    if (store().count(a.projectId) >= SERVER_LIMITS.perProject) throw new SepareError(409, 'too_many_mcp_servers', `A project has at most ${SERVER_LIMITS.perProject} MCP servers`, { details: { max: SERVER_LIMITS.perProject }, hint: 'Delete one that is not used any more' })
    if (dry) return c.json({ dryRun: true, server: { title: f.title, description: f.description, instructions: f.instructions, enabled: f.enabled, definition: f.definition }, preview: preview(a, f.definition) })
    const s = store().create(a.projectId, me.id, f)
    record(c, 'mcp_server.created', s, { summary: describeServer(s.definition) })
    noStore(c)
    return c.json({ server: serverOut(s) }, 201)
  })
  http.post(`${base}/preview`, { reads: true }, async (c) => {
    const a = caller(c)
    const b = await h.body<Record<string, unknown>>(c)
    const f = read(a, { title: 'Preview', definition: b.definition })
    noStore(c)
    return c.json(preview(a, f.definition))
  })
  http.get(`${base}/:id`, (c) => { const a = caller(c); noStore(c); return c.json({ server: serverOut(one(c, a)) }) })
  http.patch(`${base}/:id`, { dryRun: true }, async (c) => {
    const a = caller(c), s = one(c, a)
    const { dry, rest: { revision, takeOver, ...b } } = dryRunOf(c, await h.body<Record<string, unknown>>(c))
    if (takeOver !== undefined && typeof takeOver !== 'boolean') throw badRequest('takeOver must be true or false')
    if (revision !== undefined && revision !== s.revision) throw changedMeanwhile(s)
    const f = read(a, b, s)
    const me = takeOver ? personBehind(c, a) : null
    if (me) assertWithinPerson(app, a.projectId, f.definition, a)
    if (dry) return c.json({ dryRun: true, server: { id: s.id, title: f.title, description: f.description, instructions: f.instructions, enabled: f.enabled, definition: f.definition }, preview: preview(a, f.definition, me?.id ?? s.ownerId) })
    const next = store().update(s, { ...f, ownerId: me?.id ?? s.ownerId })
    if (!next) throw changedMeanwhile(store().get(a.projectId, s.id) ?? s)
    if (me) store().adoptTokens(s.id, s.ownerId === me.id ? null : s.ownerId, me.id)
    const changed = [...FIELDS.filter((k) => JSON.stringify(s[k]) !== JSON.stringify(next[k])), ...(me && s.ownerId !== me.id ? ['owner'] : [])]
    if (changed.length) record(c, 'mcp_server.updated', next, { changed, summary: describeServer(next.definition), ...(s.enabled !== next.enabled ? { enabled: next.enabled } : {}) })
    noStore(c)
    return c.json({ server: serverOut(next) })
  })
  http.delete(`${base}/:id`, (c) => {
    const a = caller(c), s = one(c, a)
    for (const g of agents(app).oauth.serverConnections(s)) agents(app).oauth.revokeGrant(g.id)
    store().delete(s.id)
    record(c, 'mcp_server.deleted', s)
    return c.json({ deleted: s.id })
  })

  // ---------------------------------------------------------------- tokens and connections
  http.post(`${base}/:id/tokens`, async (c) => {
    const a = caller(c), s = one(c, a)
    const { currentPassword, code, recoveryCode, ...b } = await h.body<Record<string, unknown>>(c)
    const unknown = Object.keys(b).filter((k) => !['label', 'access', 'expiresInDays', 'allowedIps'].includes(k))
    if (unknown.length) throw badRequest(`Unknown fields: ${unknown.join(', ')}`, undefined, 'A token has label, access, expiresInDays and allowedIps')
    const label = typeof b.label === 'string' ? b.label.trim().slice(0, 100) : ''
    if (!label) throw badRequest('A token needs a label', undefined, 'Say where it is used, such as "Website chat"')
    const access = b.access ?? 'read'
    if (access !== 'read' && access !== 'server') throw badRequest('access must be "read" or "server"', { access }, '"read" never writes; "server" does what the server allows')
    const days = b.expiresInDays ?? SERVER_LIMITS.tokenDefaultDays
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > SERVER_LIMITS.tokenDays) throw badRequest(`expiresInDays must be a whole number from 1 to ${SERVER_LIMITS.tokenDays}`, { expiresInDays: days }, `Leave it out for ${SERVER_LIMITS.tokenDefaultDays} days`)
    if (b.allowedIps !== undefined && b.allowedIps !== null && (!Array.isArray(b.allowedIps) || b.allowedIps.length > SERVER_LIMITS.allowedIps || b.allowedIps.some((e) => typeof e !== 'string' || !parseCidr(e)))) {
      throw badRequest(`allowedIps must be a list of at most ${SERVER_LIMITS.allowedIps} IP addresses or CIDR ranges`, undefined, 'Use addresses and ranges such as 203.0.113.7 or 203.0.113.0/24, or leave it out for any address')
    }
    const p = c.get('principal')
    if (c.get('internal') || p.kind !== 'user' || p.agent) throw new SepareError(403, 'human_required', 'A token of an MCP server is made by a person signed in to the Studio', { hint: 'Ask a person to make it in Settings › API › MCP servers' })
    const me = personBehind(c, a)
    assertWithinPerson(app, a.projectId, s.definition, a)
    const writes = access === 'server' && s.definition.access !== 'read'
    // Somebody who manages servers without being an admin gives reading away, not writing. "server" follows the server when
    // it starts to write later, so it is an admin's word too, whatever the server does today.
    if (access === 'server' && !can(a, 'admin')) throw new SepareError(403, 'forbidden', 'A token that can write is made by a project admin', { details: { required: 'admin' }, hint: 'Make a token with access "read", or ask a project admin' })
    if (access === 'server') await requireStepUp(c, app, h, me, { currentPassword, code, recoveryCode })
    if (store().tokens(s.id).length >= SERVER_LIMITS.tokens) throw new SepareError(409, 'too_many_tokens', `A server has at most ${SERVER_LIMITS.tokens} tokens`, { hint: 'Delete the ones that are not used any more' })
    const { token, secret } = store().createToken(s.id, { label, access, allowedIps: (b.allowedIps as string[] | null | undefined)?.length ? b.allowedIps as string[] : null, expiresAt: new Date(Date.now() + days * 864e5).toISOString(), createdBy: me.id })
    record(c, 'mcp_server.token_created', s, { label, prefix: token.prefix, access, writes, expiresAt: token.expiresAt })
    noStore(c)
    return c.json({ token: tokenOut(token), secret, url: serverUrl(app, s) }, 201)
  })
  http.delete(`${base}/:id/tokens/:token`, { whileReadOnly: true }, (c) => {
    const a = caller(c), s = one(c, a)
    const t = store().token(c.req.param('token'))
    if (!t || t.serverId !== s.id) throw notFound('Token', `GET /v1/projects/${a.projectId}/mcp-servers/${s.id} lists the server's tokens`)
    store().deleteToken(t.id)
    record(c, 'mcp_server.token_deleted', s, { label: t.label, prefix: t.prefix })
    return c.json({ deleted: t.id })
  })
  http.delete(`${base}/:id/connections/:grant`, { whileReadOnly: true }, (c) => {
    const a = caller(c), s = one(c, a)
    const g = agents(app).oauth.serverConnections(s).find((x) => x.id === c.req.param('grant'))
    if (!g) throw notFound('Connection', `GET /v1/projects/${a.projectId}/mcp-servers/${s.id} lists who is connected`)
    agents(app).oauth.revokeGrant(g.id)
    record(c, 'mcp_server.disconnected', s, { client: g.client.name, user: g.user.name || g.user.email })
    return c.json({ deleted: g.id })
  })

  // ---------------------------------------------------------------- the address of a server
  http.post('/mcp/:address', { whilePaused: true, moduleCheck: 'route' }, async (c) => {
    const s = liveServer(app, store().byAddress(c.req.param('address')!))
    if (!s) throw new SepareError(404, 'mcp_server_not_found', 'There is no MCP server at this address', { hint: 'It was deleted or turned off, or the address is mistyped. Settings › API › MCP servers shows the addresses' })
    const p = c.get('principal')
    // Only a principal made for this very server (src/server/http.ts serverPrincipal): never a session cookie.
    const cred = p.kind === 'token' && p.token.mcpServer === s.id ? mcpCredential(app, p) : null
    const origin = c.req.header('origin')
    if (cred && origin && !h.isSelfOrigin(c, origin) && !app.admin.cors(s.projectId).some((r) => r.origin === origin && r.allowCredentials)) {
      throw new SepareError(403, 'cors', `Origin ${origin} may not call this MCP server`, { hint: 'A token in a web page can be read by every visitor: call the server from your backend. For a trusted page, add the origin under Settings › API › CORS origins with "allow credentials"' })
    }
    const rpc = await h.body(c)
    const id = Array.isArray(rpc) ? null : rpc?.id ?? null
    if (!cred) {
      c.header('WWW-Authenticate', agents(app).oauth.serverChallenge(s))
      return c.json({ jsonrpc: '2.0', id, error: { code: refusalCode(!Array.isArray(rpc) && declaresVersion(rpc), 'unauthorized'), message: 'Unauthorized: connect with OAuth or send Authorization: Bearer <token of this server>', data: { code: 'unauthorized', hint: MCP_UNAUTHORIZED_HINT } } }, 401)
    }
    noteMcpClient(c, `token:${cred.id}`, rpc)
    if (Array.isArray(rpc)) {
      if (rpc.length > mcpLimits.batch) return c.json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `A batch may hold at most ${mcpLimits.batch} requests (got ${rpc.length})`, data: { code: 'batch_too_large', max: mcpLimits.batch, hint: 'Send the requests in several batches, or one by one' } } }, 400)
      for (let i = 1; i < rpc.length; i++) { const r = agents(app).takeRequest(p); if (r && !r.decision.ok) throw r.refuse() }
    }
    const res = await handleMcp(app, cred, rpc, { http: { header: (n) => c.req.header(n) } })
    if (res.status === 202) return c.body(null, 202)
    if (res.sse) return sseMessages(res.sse)
    return c.json(res.json as object, res.status as 200, res.headers)
  })
  http.get('/mcp/:address', { moduleCheck: 'route' }, (c) => c.body('This MCP endpoint is stateless (POST JSON-RPC only)', 405))
  http.delete('/mcp/:address', { moduleCheck: 'route' }, (c) => c.body(null, 405))
}

const changedMeanwhile = (s: McpServer) => new SepareError(409, 'mcp_server_changed', `"${s.title}" was changed in the meantime`, { details: { revision: s.revision }, hint: 'Read the server again and repeat your change on what it is now' })
