// TES-446: one agent connection across organizations. A personal agent token or OAuth grant reaches every organization
// of its person (or the chosen ones, one part each); each organization's administrators see the connections that reach
// it and revoke them there, and can turn personal agent access off; /mcp?project= gives a connection a default project.
// Denial paths: a revoked or disabled organization, a project outside the grant, ?project= outside the grant, an
// administrator of another organization, and permissions above the person's role.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call } = h
const PW = 'member-password-1'
const pwHash = await hashPassword(PW)
const person = async (email: string) => {
  const user = app.admin.createUser({ email, name: email.split('@')[0], passwordHash: pwHash, status: 'active' })
  const s = await h.login(email, PW)
  return { user, opts: { cookie: s.cookie, csrf: s.csrf } as CallOpts }
}
const A = app.admin.project(h.pid)!.organizationId
const PA = h.pid
const B = (await call('POST', '/v1/organizations', { body: { name: 'Client Co', slug: 'client-co' } })).json.organization.id as string
const bAdmin = await person('boss@client.test')
await call('POST', `/v1/organizations/${B}/members`, { body: { currentPassword: 'owner-password-1', email: 'boss@client.test', role: 'administrator' } })
const PB = (await call('POST', `/v1/organizations/${B}/projects`, { ...bAdmin.opts, body: { name: 'Client site' } })).json.project.id as string
const PA2 = (await call('POST', `/v1/organizations/${A}/projects`, { body: { name: 'Agency internal' } })).json.project.id as string
const aAdmin = await person('admin@agency.test')
await call('POST', `/v1/organizations/${A}/members`, { body: { currentPassword: 'owner-password-1', email: 'admin@agency.test', role: 'administrator' } })
// The freelancer: an editor in the agency's site, a contributor in the client's site (two organizations).
const free = await person('free@agency.test')
assert.equal((await call('POST', `/v1/projects/${PA}/members`, { body: { email: 'free@agency.test', role: 'editor' } })).status < 300, true)
const joinB = await call('POST', `/v1/organizations/${B}/members`, { body: { email: 'free@agency.test', role: 'member' } }) // the superadmin adds them directly
assert.ok(joinB.status < 300, joinB.text)
const memberB = await call('POST', `/v1/projects/${PB}/members`, { ...bAdmin.opts, body: { email: 'free@agency.test', role: 'contributor' } })
assert.ok(memberB.status < 300, memberB.text)
assert.ok(app.admin.membership(PB, free.user.id), 'a contributor in the client site')

const rpc = async (token: string, method: string, params?: unknown, path = '/mcp', headers?: Record<string, string>) => call('POST', path, { token, headers, body: { jsonrpc: '2.0', id: 1, method, params } })
const tool = async (token: string, name: string, args: Record<string, unknown> = {}, path = '/mcp', headers?: Record<string, string>) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args }, path, headers)
  const text = r.json.result?.content?.[0]?.text ?? ''
  let data: any
  try { data = JSON.parse(text) } catch { data = text }
  return { ok: r.json.result?.isError === false, data, raw: r.json, status: r.status }
}
/** TES-712: an organization route through call_api. */
const orgApi = (token: string, method: string, path: string, more: Record<string, unknown> = {}) => tool(token, 'call_api', { method, path, ...more }, '/mcp?toolsets=organizations')
const pat = async (opts: CallOpts, body: Record<string, unknown>) => {
  const r = await call('POST', '/v1/auth/agent-tokens', { ...opts, body: { label: 'agent', currentPassword: opts.cookie ? PW : 'owner-password-1', ...body } }) // TES-596: step-up for admin-capable tokens
  assert.equal(r.status, 201, r.text)
  return r.json as { secret: string; token: { id: string; scope: string; organizations: { id: string; status: string }[] } }
}

test('one token reaches every organization of its person; each project tool names its project', async () => {
  const t = await pat(free.opts, {})
  assert.equal(t.token.scope, 'all')
  assert.deepEqual(t.token.organizations.map((o) => o.id).sort(), [A, B].sort())
  const orgs = await tool(t.secret, 'list_organizations')
  assert.deepEqual(orgs.data.organizations.map((o: any) => o.id).sort(), [A, B].sort())
  const projects = await tool(t.secret, 'list_projects')
  const byId = new Map(projects.data.projects.map((p: any) => [p.id, p]))
  assert.equal((byId.get(PA) as any).organization.id, A)
  assert.equal((byId.get(PB) as any).organization.id, B)
  assert.ok(!byId.has(PA2), 'only projects the person can open')
  // No implicit project for a multi-project credential.
  const none = await tool(t.secret, 'query', { query: 'count(*)' })
  assert.equal(none.data.error.code, 'project_required')
  assert.ok((await tool(t.secret, 'query', { project: PB, query: 'count(*)' })).ok)
  // Outside the grant: a project the person cannot open.
  assert.equal((await tool(t.secret, 'query', { project: PA2, query: 'count(*)' })).data.error.code, 'project_not_allowed')
  // whoami describes every organization of the connection.
  const me = await tool(t.secret, 'whoami')
  assert.equal(me.data.scope, 'all')
  assert.deepEqual(me.data.organizations.map((o: any) => o.status), ['active', 'active'])
  assert.equal(me.data.organization, null, 'several organizations: no single one')
})

test('permissions never exceed the role, and a part may cap them further', async () => {
  const t = await pat(free.opts, {})
  // A contributor in the client's site: no publishing there, even with a token of "same as my role".
  const pub = await tool(t.secret, 'publish', { project: PB, ids: ['x'] })
  assert.equal(pub.data.error.code, 'forbidden')
  // A part with a read-only cap in the agency: no draft writes there; the client's site is not part of the grant.
  const capped = await pat(free.opts, { organizations: [{ id: A, permissions: ['content:read'] }] })
  const access = (await import('../src/agent/index.ts')).agents(app).credentials.personal(capped.token.id)!
  const { fromPersonal } = await import('../src/mcp/credential.ts')
  const cred = fromPersonal(app, app.admin.userById(free.user.id)!, access, null)
  assert.deepEqual([...cred.access(PA)!.perms].filter((p) => p.startsWith('content:')), ['content:read'])
  assert.equal(cred.access(PB), null)
  assert.equal((await tool(capped.secret, 'list_projects')).data.projects.length, 1)
  // Asking for a project of another organization in a part is refused.
  const bad = await call('POST', '/v1/auth/agent-tokens', { ...free.opts, body: { label: 'x', organizations: [{ id: B, projects: [PA] }] } })
  assert.equal(bad.status, 400)
  // The 0.18 single organizationId is refused (it would otherwise quietly mean every organization).
  const old = await call('POST', '/v1/auth/agent-tokens', { ...free.opts, body: { label: 'x', organizationId: B } })
  assert.equal(old.status, 400)
  assert.match(old.json.error.hint, /organizations/)
})

test('/mcp?project= makes a project the default; outside the grant it is refused with a hint', async () => {
  const t = await pat(free.opts, {})
  const list = await rpc(t.secret, 'tools/list', undefined, `/mcp?project=${PA}`)
  const create = list.json.result.tools.find((x: any) => x.name === 'create_document')
  assert.ok(create.inputSchema.properties.project, 'project is still offered')
  assert.ok(!create.inputSchema.required.includes('project'), 'but optional')
  const ctx = await tool(t.secret, 'get_project_context', {}, `/mcp?project=${PA}`)
  assert.equal(ctx.data.project.id, PA)
  // Other projects stay reachable with "project".
  assert.ok((await tool(t.secret, 'query', { project: PB, query: 'count(*)' }, `/mcp?project=${PA}`)).ok)
  // The same with the header.
  assert.equal((await tool(t.secret, 'get_project_context', {}, '/mcp', { 'x-mcp-project': PB })).data.project.id, PB)
  const init = await rpc(t.secret, 'initialize', { protocolVersion: '2025-06-18' }, `/mcp?project=${PA}`)
  assert.match(init.json.result.instructions, new RegExp(`This connection's project is .*${PA}`))
  const me = await tool(t.secret, 'whoami', {}, `/mcp?project=${PA}`)
  assert.equal(me.data.defaultProject, PA)
  // A default outside the credential: refused on connect, with the projects it can use.
  const out = await rpc(t.secret, 'initialize', { protocolVersion: '2025-06-18' }, `/mcp?project=${PA2}`)
  assert.equal(out.status, 403)
  assert.equal(out.json.error.data.code, 'project_not_allowed')
  assert.ok(out.json.error.data.hint)
  // A project token with its own project as the default works; another project does not.
  const pt = await h.token(['content:read'])
  assert.equal((await rpc(pt, 'tools/list', undefined, `/mcp?project=${PA}`)).status, 200)
  assert.equal((await rpc(pt, 'tools/list', undefined, `/mcp?project=${PB}`)).status, 403)
})

test('organization administrators see the connections that reach their organization and revoke them there only', async () => {
  const t = await pat(free.opts, { label: 'Freelancer laptop' })
  const list = await call('GET', `/v1/organizations/${A}/agent-connections`, aAdmin.opts)
  assert.equal(list.status, 200, list.text)
  const mine = list.json.connections.find((c: any) => c.id === t.token.id)
  assert.ok(mine, 'the freelancer\'s token reaches the agency')
  assert.equal(mine.user.email, 'free@agency.test')
  assert.equal(mine.status, 'active')
  assert.equal(list.json.personalAgentAccess, true)
  // Another organization's administrator sees nothing of it and cannot revoke it.
  assert.equal((await call('GET', `/v1/organizations/${B}/agent-connections`, aAdmin.opts)).status, 404)
  assert.equal((await call('DELETE', `/v1/organizations/${A}/agent-connections/${t.token.id}`, bAdmin.opts)).status, 404)
  // A member is not an administrator.
  assert.equal((await call('GET', `/v1/organizations/${A}/agent-connections`, free.opts)).status, 403)
  // The client's administrator revokes it in the client organization: the agency keeps working.
  const rev = await call('DELETE', `/v1/organizations/${B}/agent-connections/${t.token.id}`, bAdmin.opts)
  assert.equal(rev.status, 200, rev.text)
  const denied = await tool(t.secret, 'query', { project: PB, query: 'count(*)' })
  assert.equal(denied.data.error.code, 'agent_access_revoked')
  assert.ok(denied.data.error.hint)
  assert.ok((await tool(t.secret, 'query', { project: PA, query: 'count(*)' })).ok)
  const orgs = await tool(t.secret, 'list_organizations')
  assert.deepEqual(orgs.data.unavailable.map((o: any) => [o.id, o.reason]), [[B, 'agent_access_revoked']])
  // The person sees it, and cannot undo the revocation on the same credential.
  const access = await call('GET', '/v1/auth/agent-access', free.opts)
  const row = access.json.tokens.find((x: any) => x.id === t.token.id)
  assert.equal(row.organizations.find((o: any) => o.id === B).status, 'revoked')
  await call('PATCH', `/v1/auth/agent-tokens/${t.token.id}`, { ...free.opts, body: { organizations: '*' } })
  assert.equal((await tool(t.secret, 'query', { project: PB, query: 'count(*)' })).data.error.code, 'agent_access_revoked')
  assert.equal((await call('DELETE', `/v1/organizations/${B}/agent-connections/${t.token.id}`, bAdmin.opts)).status, 409, 'already revoked')
  // Approval requests are rebuilt from the credential: the revoked organization stays out of reach.
  const { credentialFromRef } = await import('../src/mcp/credential.ts')
  assert.equal(credentialFromRef(app, { kind: 'personal', id: t.token.id }, PB)!.access(PB), null)
})

test('an organization can turn off personal agent access; only a person turns it off and on (organization settings are Studio only)', async () => {
  const t = await pat(free.opts, {})
  assert.ok((await tool(t.secret, 'query', { project: PB, query: 'count(*)' })).ok)
  const off = await call('PATCH', `/v1/organizations/${B}`, { ...bAdmin.opts, body: { settings: { personalAgentAccess: false } } })
  assert.equal(off.status, 200, off.text)
  assert.equal(off.json.organization.settings.personalAgentAccess, false)
  const denied = await tool(t.secret, 'query', { project: PB, query: 'count(*)' })
  assert.equal(denied.data.error.code, 'personal_agent_access_disabled')
  assert.match(denied.data.error.hint, /project agent token|organization token/)
  assert.ok((await tool(t.secret, 'query', { project: PA, query: 'count(*)' })).ok, 'the agency is not affected')
  // Project tokens keep working.
  const pt = (await call('POST', `/v1/projects/${PB}/tokens`, { ...bAdmin.opts, body: { label: 'ci', permissions: ['content:read'] } })).json.secret
  assert.equal((await call('GET', `/p/${PB}/v1/data/query/production?query=count(*)`, { token: pt })).status, 200)
  // An organization token (an agent) may not turn it back on: TES-856, the organization's settings are Studio only.
  const ot = (await call('POST', `/v1/organizations/${B}/tokens`, { ...bAdmin.opts, body: { label: 'ops', role: 'administrator', currentPassword: PW } })).json.secret as string
  const agentOn = await orgApi(ot, 'PATCH', `/v1/organizations/${B}`, { body: { settings: { personalAgentAccess: true } }, confirm: true })
  assert.equal(agentOn.data.error.code, 'studio_only', JSON.stringify(agentOn.raw))
  assert.match(agentOn.data.error.details.url, new RegExp(`/admin/organizations/${B}/settings/general$`))
  assert.equal((await tool(t.secret, 'query', { project: PB, query: 'count(*)' })).data.error.code, 'personal_agent_access_disabled', 'still off')
  // The connections list says why they are off.
  const list = await call('GET', `/v1/organizations/${B}/agent-connections`, bAdmin.opts)
  assert.equal(list.json.personalAgentAccess, false)
  assert.equal(list.json.connections.find((c: any) => c.id === t.token.id).status, 'disabled')
  assert.equal((await call('PATCH', `/v1/organizations/${B}`, { ...bAdmin.opts, body: { settings: { personalAgentAccess: true } } })).status, 200)
  assert.ok((await tool(t.secret, 'query', { project: PB, query: 'count(*)' })).ok)
  // An agent cannot turn it off either (call_api, with or without confirm); a person does it in the Studio.
  for (const more of [{}, { confirm: true }]) {
    const agentOff = await orgApi(ot, 'PATCH', `/v1/organizations/${B}`, { body: { settings: { personalAgentAccess: false } }, ...more })
    assert.equal(agentOff.data.error.code, 'studio_only', JSON.stringify(agentOff.raw))
  }
  assert.ok((await tool(t.secret, 'query', { project: PB, query: 'count(*)' })).ok, 'still on')
  assert.equal((await call('PATCH', `/v1/organizations/${B}`, { ...bAdmin.opts, body: { settings: { personalAgentAccess: false } } })).status, 200)
  assert.equal((await tool(t.secret, 'query', { project: PB, query: 'count(*)' })).data.error.code, 'personal_agent_access_disabled')
  assert.equal((await call('PATCH', `/v1/organizations/${B}`, { ...bAdmin.opts, body: { settings: { personalAgentAccess: true } } })).status, 200)
})

test('MCP call_api: list agent connections within the organization; revoking one is a person\'s, in the Studio', async () => {
  const t = await pat(free.opts, { label: 'via mcp' })
  const ot = (await call('POST', `/v1/organizations/${B}/tokens`, { ...bAdmin.opts, body: { label: 'ops2', role: 'administrator', currentPassword: PW } })).json.secret as string
  const list = await orgApi(ot, 'GET', `/v1/organizations/${B}/agent-connections`)
  assert.ok(list.ok, JSON.stringify(list.raw))
  assert.ok(list.data.connections.some((c: any) => c.id === t.token.id))
  // An organization token of another organization cannot look.
  const otA = (await call('POST', `/v1/organizations/${A}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'opsA', role: 'administrator' } })).json.secret as string
  const other = await orgApi(otA, 'GET', `/v1/organizations/${B}/agent-connections`)
  assert.ok(['organization_not_found', 'path_not_allowed'].includes(other.data.error?.code), JSON.stringify(other.raw))
  // A developer token is not an administrator.
  const dev = (await call('POST', `/v1/organizations/${B}/tokens`, { ...bAdmin.opts, body: { label: 'dev', role: 'developer' } })).json.secret as string
  assert.equal((await orgApi(dev, 'GET', `/v1/organizations/${B}/agent-connections`)).data.error.code, 'forbidden')
  // An administrator's own connection without admin may look but not revoke (TES-856: no agent revokes; studio_only).
  const readOnly = await pat(aAdmin.opts, { permissions: ['content:read'], organizations: [{ id: A }] })
  assert.ok((await orgApi(readOnly.secret, 'GET', `/v1/organizations/${A}/agent-connections`)).ok)
  assert.equal((await orgApi(readOnly.secret, 'DELETE', `/v1/organizations/${A}/agent-connections/${t.token.id}`, { confirm: true })).data.error.code, 'studio_only')
  // The organization's administrator token is an agent too: refused with the Studio address, with or without confirm.
  for (const more of [{}, { confirm: true }]) {
    const r = await orgApi(ot, 'DELETE', `/v1/organizations/${B}/agent-connections/${t.token.id}`, more)
    assert.equal(r.data.error.code, 'studio_only', JSON.stringify(r.raw))
    assert.match(r.data.error.details.url, new RegExp(`/admin/organizations/${B}/settings/tokens$`))
  }
  assert.ok((await tool(t.secret, 'query', { project: PB, query: 'count(*)' })).ok, 'the connection still works')
  // The organization's administrator revokes it in the Studio.
  const revoked = await call('DELETE', `/v1/organizations/${B}/agent-connections/${t.token.id}`, bAdmin.opts)
  assert.equal(revoked.status, 200, revoked.text)
  assert.equal((await tool(t.secret, 'query', { project: PB, query: 'count(*)' })).data.error.code, 'agent_access_revoked')
})

// ------------------------------------------------------------------------------------------------ OAuth
const REDIRECT = 'http://127.0.0.1:43110/callback'
const clientId = (await call('POST', '/oauth/register', { anonymous: true, body: { client_name: 'Claude Code', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })).json.client_id as string
async function connect(who: CallOpts, choice: Record<string, unknown>, scope = 'content:read content:write content:publish') {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', scope, resource: `http://cms.test/mcp?project=${PA}` })
  const a = await call('GET', `/oauth/authorize?${q}`, { anonymous: true })
  assert.equal(a.status, 302, a.text)
  const requestId = new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  const info = await call('GET', `/v1/oauth/requests/${encodeURIComponent(requestId)}`, who)
  const ok = await call('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { ...who, body: { currentPassword: (who as CallOpts).cookie ? PW : 'owner-password-1', ...choice } })
  if (ok.status !== 200) return { info: info.json, approve: ok }
  const code = new URL(ok.json.redirectTo).searchParams.get('code')!
  const tok = await h.http.request('http://cms.test/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId }).toString() })
  const json = await tok.json() as { access_token: string }
  return { info: info.json, approve: ok, access: json.access_token }
}

test('OAuth: one consent spans organizations (no organization_required); read and drafts are preselected', async () => {
  const all = await connect(free.opts, { organizations: '*', permissions: ['content:write'] })
  assert.deepEqual(all.info.organizations.map((o: any) => o.id).sort(), [A, B].sort())
  assert.deepEqual(all.info.defaults.sort(), ['content:read', 'content:write'], 'publish is never preselected')
  assert.ok(all.access, all.approve.text)
  const orgs = await tool(all.access!, 'list_organizations')
  assert.deepEqual(orgs.data.organizations.map((o: any) => o.id).sort(), [A, B].sort())
  // Several projects in two organizations: one part per organization.
  const two = await connect(free.opts, { projects: [PA, PB], permissions: ['content:write'] })
  assert.ok(two.access, two.approve.text)
  assert.deepEqual((await tool(two.access!, 'list_projects')).data.projects.map((p: any) => p.id).sort(), [PA, PB].sort())
  // Parts: a project of another organization, or an organization the person is not in, are refused.
  assert.equal((await connect(free.opts, { organizations: [{ id: B, projects: [PA] }], permissions: [] })).approve.status, 403)
  const C = (await call('POST', '/v1/organizations', { body: { name: 'Elsewhere', slug: 'elsewhere' } })).json.organization.id as string
  assert.equal((await connect(free.opts, { organizations: [{ id: C }], permissions: [] })).approve.status, 403)
  // The resource may carry ?project= (a repository's URL): it is the MCP resource all the same.
  const repo = await connect(free.opts, { organizations: [{ id: A }], permissions: [] })
  assert.ok(repo.access)
  assert.equal((await tool(repo.access!, 'get_project_context', {}, `/mcp?project=${PA}`)).data.project.id, PA)
})

test('OAuth: a one-project grant stops where personal agent access is off; consent does not offer that organization', async () => {
  const one = await connect(free.opts, { projectId: PB, permissions: [] })
  assert.ok(one.access, one.approve.text)
  assert.ok((await tool(one.access!, 'query', { query: 'count(*)' })).ok)
  // TES-900: a tool outside the project says to connect again with "All my projects" (and admin to create projects).
  const create = JSON.stringify((await tool(one.access!, 'create_project', { name: 'Elsewhere site' })).raw)
  assert.match(create, /tool_not_granted/)
  assert.match(create, /create_project exists, but not for a connection to one project/)
  assert.match(create, /All my projects/)
  assert.match(create, /Manage the project/)
  await call('PATCH', `/v1/organizations/${B}`, { ...bAdmin.opts, body: { settings: { personalAgentAccess: false } } })
  const r = await rpc(one.access!, 'tools/list')
  assert.equal(r.status, 403)
  assert.equal(r.json.error.data.code, 'personal_agent_access_disabled')
  const next = await connect(free.opts, { projectId: PB, permissions: [] })
  assert.equal(next.info.organizations.find((o: any) => o.id === B).personalAgentAccess, false)
  assert.ok(!next.info.projects.some((p: any) => p.id === PB), 'its projects are not offered')
  assert.equal(next.approve.status, 403)
  // The organization view lists the one-project grant too.
  const list = await call('GET', `/v1/organizations/${B}/agent-connections`, bAdmin.opts)
  assert.ok(list.json.connections.some((c: any) => c.kind === 'project_grant' && c.status === 'disabled'))
  await call('PATCH', `/v1/organizations/${B}`, { ...bAdmin.opts, body: { settings: { personalAgentAccess: true } } })
})
