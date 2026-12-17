// TES-714: a personal agent connection of an organization administrator, limited to some projects of the organization.
// Organization reads (the organization, its home, projects, members, roles, the activity log, usage, the list of
// organizations) return only the data of those projects: no rows, counts, names or totals of the others. Routes that
// cover the whole organization (tokens, connections, email, settings, switches, member and role changes) answer 403
// limited_to_projects, and so does any organization route that does not declare it filters (orgCaller's `limited`).
// The Studio-only changes among them (TES-856: settings, members, roles, connections, transfers) answer studio_only.
// The same connection without a limit sees everything as before.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'
import { agents } from '../src/agent/index.ts'
import { fromPersonal } from '../src/mcp/credential.ts'
import { callApi } from '../src/mcp/dispatch.ts'
import { orgCaller } from '../src/organizations/access.ts'
import { SepareError } from '../src/lib/errors.ts'
import type { Principal } from '../src/auth/permissions.ts'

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
const PA2 = (await call('POST', `/v1/organizations/${A}/projects`, { body: { name: 'Hidden client site' } })).json.project.id as string
const admin = await person('admin@agency.test')
assert.ok((await call('POST', `/v1/organizations/${A}/members`, { body: { currentPassword: 'owner-password-1', email: 'admin@agency.test', role: 'administrator' } })).status < 300)
// People and events in both projects, an invitation of the organization and its own events.
const inPA = await person('editor@agency.test')
const inPA2 = await person('secret-client@agency.test')
for (const [pid, email] of [[PA, 'editor@agency.test'], [PA2, 'secret-client@agency.test']] as const) {
  const r = await call('POST', `/v1/projects/${pid}/members`, { body: { email, role: 'editor' } })
  assert.ok(r.status < 300, r.text)
}
assert.ok(app.admin.membership(PA2, inPA2.user.id) && app.admin.membership(PA, inPA.user.id))
assert.ok((await call('POST', `/v1/organizations/${A}/members`, { body: { email: 'invited@elsewhere.test', role: 'member' } })).status < 300)
const role = await call('POST', `/v1/organizations/${A}/roles`, { body: { name: 'Reviewer', permissions: ['content:read'] } })
assert.equal(role.status, 201, role.text)
const RID = role.json.role.id as string
for (const [u, pid] of [[inPA, PA], [inPA2, PA2]] as const) assert.ok((await call('PATCH', `/v1/organizations/${A}/members`, { body: { userIds: [u.user.id], role: RID, projectIds: [pid] } })).status < 300)

const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? ''
  let data: any
  try { data = JSON.parse(text) } catch { data = text }
  return { ok: r.json.result?.isError === false, data }
}
const pat = async (body: Record<string, unknown>) => {
  const r = await call('POST', '/v1/auth/agent-tokens', { ...admin.opts, body: { label: 'agent', currentPassword: PW, ...body } })
  assert.equal(r.status, 201, r.text)
  return r.json as { secret: string; token: { id: string } }
}
const limited = await pat({ organizations: [{ id: A, projects: [PA] }] })
const full = await pat({})
const principalOf = (id: string): Principal => fromPersonal(app, app.admin.userById(admin.user.id)!, agents(app).credentials.personal(id)!, null).organizationPrincipal()!
const asLimited = principalOf(limited.token.id)
const asFull = principalOf(full.token.id)
const get = (p: Principal, path: string, query?: Record<string, string>) => callApi<any>(app, p, { method: 'GET', path, query })
const refusal = async (fn: () => Promise<unknown>): Promise<SepareError> => {
  try { await fn() } catch (e) { if (e instanceof SepareError) return e; throw e }
  assert.fail('expected a refusal')
}

test('the organization principal carries the project limit; project access follows it', () => {
  assert.deepEqual(asLimited.kind === 'user' && asLimited.organizationProjects, { [A]: [PA] })
  assert.equal(asFull.kind === 'user' && asFull.organizationProjects, undefined)
  assert.ok(app.identity.access(asLimited, PA).perms.size > 0)
  assert.equal(app.identity.access(asLimited, PA2).perms.size, 0, 'the organization principal does not reach a project outside the limit')
  assert.ok(app.identity.access(asFull, PA2).perms.size > 0)
  assert.deepEqual(orgCaller(app, asLimited, A, 'read', { limited: true }).projects, [PA])
  assert.equal(orgCaller(app, asFull, A).projects, null)
})

test('a route that does not declare it filters refuses a limited caller (fail closed)', () => {
  assert.throws(() => orgCaller(app, asLimited, A), (e: SepareError) => e.code === 'limited_to_projects' && e.status === 403 && !!e.hint && (e.details as { projects: string[] }).projects[0] === PA)
  assert.doesNotThrow(() => orgCaller(app, asFull, A))
})

test('the organization and the list of organizations count only the limited projects', async () => {
  const one = await get(asLimited, `/v1/organizations/${A}`)
  assert.equal(one.organization.projectCount, 1)
  assert.deepEqual(one.limitedTo, [PA])
  assert.equal(one.usage.projects, 1)
  assert.equal(one.usage.apiRequestsThisMonth, null, 'requests are counted per organization only')
  assert.equal(one.usage.scope, 'projects')
  assert.ok(one.organization.memberCount < (await get(asFull, `/v1/organizations/${A}`)).organization.memberCount)
  const all = await get(asFull, `/v1/organizations/${A}`)
  assert.equal(all.organization.projectCount, 2)
  assert.equal(typeof all.usage.apiRequestsThisMonth, 'number')
  assert.equal(all.limitedTo, undefined)
  // The MCP tools: list_organizations and get_organization.
  const listed = await tool(limited.secret, 'list_organizations')
  assert.equal(listed.data.organizations.find((o: any) => o.id === A).projectCount, 1)
  assert.equal((await tool(full.secret, 'list_organizations')).data.organizations.find((o: any) => o.id === A).projectCount, 2)
  const viaTool = await tool(limited.secret, 'get_organization', { organizationId: A })
  assert.ok(viaTool.ok, JSON.stringify(viaTool.data))
  assert.equal(viaTool.data.organization.projectCount, 1)
})

test('the organization home shows only the limited projects, their activity and members', async () => {
  const home = await tool(limited.secret, 'get_organization', { organizationId: A, overview: true })
  assert.ok(home.ok, JSON.stringify(home.data))
  assert.deepEqual(home.data.projects.items.map((x: any) => x.id), [PA])
  assert.equal(home.data.projects.total, 1)
  assert.equal(home.data.members.pendingInvitations, null)
  assert.equal(home.data.can.invite, false)
  assert.equal(home.data.can.manageSettings, false)
  assert.equal(home.data.usage.apiRequestsThisMonth, null)
  const raw = await get(asLimited, `/v1/organizations/${A}/overview`)
  assert.ok(raw.activity.events.length > 0)
  assert.ok(raw.activity.events.every((e: any) => e.projectId === PA), 'no event of another project or of the organization itself')
  assert.ok(!JSON.stringify(raw).includes(PA2) && !JSON.stringify(raw).includes('Hidden client site'))
  // The organization dashboard's widgets read the same filtered home.
  const widget = await get(asLimited, `/v1/dashboards/organization/${A}/widgets/projects/data`)
  assert.ok(!JSON.stringify(widget).includes(PA2) && JSON.stringify(widget).includes(PA), JSON.stringify(widget).slice(0, 300))
  const recent = await get(asLimited, `/v1/dashboards/organization/${A}/widgets/activity/data`)
  assert.ok(!JSON.stringify(recent).includes(PA2))
  // Without a limit: every project and the organization's log.
  const whole = await get(asFull, `/v1/organizations/${A}/overview`)
  assert.equal(whole.projects.total, 2)
  assert.equal(whole.activity.scope, 'organization')
  assert.equal(typeof whole.members.pendingInvitations, 'number')
})

test('projects, members and roles are filtered to the limited projects', async () => {
  const projects = await get(asLimited, `/v1/organizations/${A}/projects`)
  assert.deepEqual(projects.projects.map((x: any) => x.id), [PA])
  assert.equal((await get(asFull, `/v1/organizations/${A}/projects`)).projects.length, 2)
  const members = await get(asLimited, `/v1/organizations/${A}/members`)
  const emails = members.members.map((m: any) => m.email)
  assert.ok(emails.includes('editor@agency.test'))
  assert.ok(!emails.includes('secret-client@agency.test'), 'a member of another project only')
  assert.deepEqual(members.invitations, [])
  assert.equal(members.visibility, 'limited-projects')
  const everyone = await get(asFull, `/v1/organizations/${A}/members`)
  assert.ok(everyone.members.some((m: any) => m.email === 'secret-client@agency.test'))
  assert.equal(everyone.invitations.length, 1)
  const roles = await get(asLimited, `/v1/organizations/${A}/roles`)
  const r = roles.roles.find((x: any) => x.id === RID)
  assert.deepEqual([r.members, r.projects], [1, 1])
  const fullRole = (await get(asFull, `/v1/organizations/${A}/roles`)).roles.find((x: any) => x.id === RID)
  assert.deepEqual([fullRole.members, fullRole.projects], [2, 2])
  const one = await get(asLimited, `/v1/organizations/${A}/roles/${RID}`)
  assert.deepEqual(one.assignments.map((x: any) => x.projectId), [PA])
  assert.equal(one.role.members, 1)
  // GET /v1/projects (the organization principal) lists the limited projects only.
  assert.deepEqual((await get(asLimited, '/v1/projects', { organizationId: A })).projects.map((x: any) => x.id), [PA])
})

test('the organization activity log holds only the limited projects\' events (list, facets, detail, call_api)', async () => {
  const mine = await get(asLimited, `/v1/organizations/${A}/activity`, { pageSize: '200' })
  assert.ok(mine.events.length > 0)
  assert.ok(mine.events.every((e: any) => e.projectId === PA))
  const all = await get(asFull, `/v1/organizations/${A}/activity`, { pageSize: '200' })
  assert.ok(all.total > mine.total, 'the totals do not include other projects either')
  const other = all.events.find((e: any) => e.projectId === PA2)
  const own = all.events.find((e: any) => !e.projectId)
  assert.ok(other && own, 'the whole log has events of the other project and of the organization')
  const facets = await get(asLimited, `/v1/organizations/${A}/activity/facets`, { dim: 'project' })
  assert.deepEqual(facets.facets.project.map((f: any) => f.value), [PA])
  for (const e of [other, own]) assert.equal((await refusal(() => get(asLimited, `/v1/organizations/${A}/activity/${e.id}`))).status, 404)
  assert.equal((await get(asFull, `/v1/organizations/${A}/activity/${other.id}`)).event.id, other.id)
  const settings = await get(asLimited, `/v1/organizations/${A}/activity/settings`)
  assert.equal(settings.canManage, false)
  assert.equal((await refusal(() => callApi(app, asLimited, { method: 'PATCH', path: `/v1/organizations/${A}/activity/settings`, body: { retentionDays: 30 } }))).code, 'limited_to_projects')
  assert.deepEqual((await get(asLimited, `/v1/organizations/${A}/activity/archives`)).archives, [])
  // The agent's own path: list_activity { scope: "organization" } and call_api.
  const listed = await tool(limited.secret, 'list_activity', { scope: 'organization', organizationId: A, project: PA })
  assert.ok(listed.ok, JSON.stringify(listed.data))
  assert.ok(listed.data.events.every((e: any) => e.projectId === PA))
  const api = await tool(limited.secret, 'call_api', { project: PA, path: `/v1/organizations/${A}/activity` })
  assert.ok(api.ok, JSON.stringify(api.data))
  assert.ok(api.data.events.length > 0 && api.data.events.every((e: any) => e.projectId === PA))
})

test('organization-wide reads and changes answer limited_to_projects; the whole-organization connection keeps them', async () => {
  // TES-856: changes of a Studio-only area answer studio_only to every agent (the organization's name, members, roles,
  // connections), and the approval-tier switches refuse an in-process call nobody held (approval_required); the rest
  // answers limited_to_projects.
  const refused: ['GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', string, unknown?, string?][] = [
    ['GET', `/v1/organizations/${A}/tokens`], ['GET', `/v1/organizations/${A}/agent-connections`], ['GET', `/v1/organizations/${A}/email`],
    ['GET', `/v1/organizations/${A}/email/messages`], ['PATCH', `/v1/organizations/${A}`, { name: 'Renamed' }, 'studio_only'],
    ['PATCH', `/v1/organizations/${A}/modules`, { modules: { forms: false } }, 'approval_required'], ['PATCH', `/v1/organizations/${A}/plugins`, { plugins: {} }, 'approval_required'],
    ['POST', `/v1/organizations/${A}/members`, { email: 'x@agency.test' }, 'studio_only'], ['POST', `/v1/organizations/${A}/roles`, { name: 'X', permissions: ['content:read'] }, 'studio_only'],
    ['PUT', `/v1/organizations/${A}/ai/agents/pause`, { paused: true }],
    ['DELETE', `/v1/organizations/${A}/agent-connections/${full.token.id}`, undefined, 'studio_only'],
  ]
  for (const [method, path, body, code = 'limited_to_projects'] of refused) {
    const e = await refusal(() => callApi(app, asLimited, { method, path, body }))
    assert.equal(e.status, 403, `${method} ${path}: ${e.status}`)
    assert.equal(e.code, code, `${method} ${path}: ${e.code} ${e.message}`)
    assert.ok(e.hint)
  }
  assert.ok((await get(asFull, `/v1/organizations/${A}/tokens`)).tokens)
  assert.ok((await get(asFull, `/v1/organizations/${A}/agent-connections`)).connections.length > 0)
  // Organization settings without project data stay readable.
  assert.equal((await get(asLimited, `/v1/organizations/${A}/ai/agents/pause`)).paused, false)
  assert.ok(Array.isArray((await get(asLimited, `/v1/organizations/${A}/ai/instructions`)).instructions))
  assert.equal(app.identity.orgs.get(A)!.name !== 'Renamed', true)
})

test('writes that act in projects stay inside the limit', async () => {
  // TES-856: role changes in projects are Studio only for every agent, inside the limit and outside it (the same
  // answer either way, so it says nothing about the other project).
  for (const [u, projectIds] of [[inPA2, [PA2]], [inPA, 'all']] as const) {
    const e = await refusal(() => callApi(app, asLimited, { method: 'PATCH', path: `/v1/organizations/${A}/members`, body: { userIds: [u.user.id], role: 'viewer', projectIds, dryRun: true } }))
    assert.equal(e.status, 403)
    assert.equal(e.code, 'studio_only', e.message)
    assert.match(String((e.details as any)?.url), new RegExp(`/admin/organizations/${A}/settings/members$`))
  }
  // A transfer moves only a limited project.
  const B = (await call('POST', '/v1/organizations', { body: { name: 'Other Co', slug: 'other-co', administratorEmail: 'admin@agency.test', currentPassword: 'owner-password-1' } })).json.organization.id as string
  const hidden = await refusal(() => callApi(app, asLimited, { method: 'POST', path: `/v1/projects/${PA2}/transfer`, body: { organizationId: B, dryRun: true } }))
  assert.equal(hidden.status, 404)
  assert.match(hidden.message, new RegExp(`Project ${PA2}`), 'refused for the project, before the target is looked at')
  // Its own project: a transfer is Studio only for an agent (TES-856).
  assert.equal((await refusal(() => callApi(app, asLimited, { method: 'POST', path: `/v1/projects/${PA}/transfer`, body: { organizationId: B, dryRun: true } }))).code, 'studio_only')
  // TES-712: through call_api, from its own project, the path of another project is refused before the route.
  const moved = await tool(limited.secret, 'call_api', { project: PA, method: 'POST', path: `/v1/projects/${PA2}/transfer`, body: { organizationId: B }, dryRun: true })
  assert.equal(moved.ok, false)
  assert.equal(moved.data.error.code, 'project_not_allowed')
  assert.equal((await tool(limited.secret, 'call_api', { project: PA2, method: 'POST', path: `/v1/projects/${PA2}/transfer`, body: { organizationId: B }, dryRun: true })).ok, false, 'a project outside the limit')
  // The whole-organization connection reaches the project, and hears that a transfer is the Studio's.
  const dry = await refusal(() => callApi(app, principalOf(full.token.id), { method: 'POST', path: `/v1/projects/${PA2}/transfer`, body: { organizationId: B, dryRun: true } }))
  assert.equal(dry.code, 'studio_only')
  assert.match(String((dry.details as any)?.url), new RegExp(`/admin/p/${PA2}/production/settings/data/transfer$`))
  // Creating a project stays allowed (the new project joins the connection's limit).
  const made = await tool(limited.secret, 'create_project', { name: 'New for the agent', organizationId: A })
  assert.ok(made.ok, JSON.stringify(made.data))
  const again = principalOf(limited.token.id)
  assert.deepEqual(again.kind === 'user' && again.organizationProjects?.[A], [PA, made.data.project.id])
  // The same through call_api (the route itself adds it to the connection's limit).
  const viaApi = await tool(limited.secret, 'call_api', { project: PA, method: 'POST', path: `/v1/organizations/${A}/projects`, body: { name: 'Made over call_api' } })
  assert.ok(viaApi.ok, JSON.stringify(viaApi.data))
  const third = principalOf(limited.token.id)
  assert.deepEqual(third.kind === 'user' && third.organizationProjects?.[A], [PA, made.data.project.id, viaApi.data.project.id])
  assert.ok((await get(third, `/v1/organizations/${A}/projects`)).projects.some((x: any) => x.id === viaApi.data.project.id))
})

test('whoami shows the limit', async () => {
  const me = await tool(limited.secret, 'whoami')
  const limit = me.data.organizations.find((o: any) => o.id === A).projects
  assert.ok(Array.isArray(limit) && limit.includes(PA) && !limit.includes(PA2), JSON.stringify(limit))
  assert.equal((await tool(full.secret, 'whoami')).data.organizations.find((o: any) => o.id === A).projects, 'all')
  assert.ok(me.data.troubleshooting.some((l: string) => l.includes('limited_to_projects')))
})

test('TES-717: an instance-wide connection limited to some projects is not the instance admin', async () => {
  const owner = app.admin.userByEmail('owner@sec.test')!
  const make = async (body: Record<string, unknown>) => {
    const r = await call('POST', '/v1/auth/agent-tokens', { body: { label: 'instance agent', currentPassword: 'owner-password-1', scope: 'instance', ...body } })
    assert.equal(r.status, 201, r.text)
    return r.json as { secret: string; token: { id: string } }
  }
  const wide = await make({})
  const narrow = await make({ organizations: [{ id: A, projects: [PA] }] })
  const cred = (id: string) => fromPersonal(app, owner, agents(app).credentials.personal(id)!, null)
  assert.ok(cred(wide.token.id).instancePrincipal(), 'the unlimited instance-wide connection acts at the instance')
  assert.equal(cred(narrow.token.id).instancePrincipal(), null)
  assert.equal((await tool(wide.secret, 'call_api', { project: PA, method: 'GET', path: '/v1/instance/email' })).ok, true)
  const refused = await tool(narrow.secret, 'call_api', { project: PA, method: 'GET', path: '/v1/instance/email' })
  assert.equal(refused.ok, false)
  assert.match(JSON.stringify(refused.data), /path_not_allowed/)
  const status = await tool(narrow.secret, 'get_instance_status')
  assert.equal(status.ok, false)
})

test('TES-718: a connection with a dataset scope in a project reads that project by its scope in organization reads', async () => {
  const dsName = app.admin.project(PA)!.settings.defaultDataset ?? 'production'
  const scoped = await pat({ datasets: { [PA]: [dsName] } })
  const asScoped = principalOf(scoped.token.id)
  const { connectionAccess } = await import('../src/mcp/credential.ts')
  assert.equal(connectionAccess(app, asScoped, PA).narrowed, true)
  assert.deepEqual(connectionAccess(app, asScoped, PA).access.datasets, [dsName])
  assert.equal(connectionAccess(app, asScoped, PA2).narrowed, false)
  assert.equal(connectionAccess(app, asFull, PA).narrowed, false)
  // The organization home reads project by project (each with the connection's scope), not the whole organization's log.
  const home = await get(asScoped, `/v1/organizations/${A}/overview`)
  assert.equal(home.activity.scope, 'projects')
  // The organization's activity log leaves out the project the connection is scoped in.
  const log = await get(asScoped, `/v1/organizations/${A}/activity`)
  assert.ok(log.events.every((e: any) => e.projectId !== PA), 'no event of the scoped project')
  const whole = await get(asFull, `/v1/organizations/${A}/activity`)
  assert.ok(whole.events.some((e: any) => e.projectId === PA))
})

// TES-831: the usage page's read (GET /v1/organizations/:oid?usage=detail, get_organization { usage: true }).
test('TES-831: the usage detail: per project storage and AI spend, members by role, a year of API requests', async () => {
  const r0 = await get(asFull, `/v1/organizations/${A}`, { usage: 'detail' })
  const d = { ...r0.usageDetail, usage: r0.usage }
  assert.ok([PA, PA2].every((id) => d.projects.some((p: any) => p.id === id)))
  assert.equal(d.projects.length, d.usage.projects)
  for (const p of d.projects) {
    assert.equal(p.storageBytes, Object.values(p.storageBySource as Record<string, number>).reduce((a, b) => a + b, 0))
    assert.ok('ai' in p, 'an administrator sees the AI spend of each project (null where AI is off)')
  }
  assert.equal(d.usage.storageBytes, d.projects.reduce((n: number, p: any) => n + p.storageBytes, 0), 'the projects add up to the total')
  assert.equal(d.apiRequestsByMonth.length, 12)
  assert.equal(d.apiRequestsByMonth.at(-1).month, new Date().toISOString().slice(0, 7))
  assert.equal(d.apiRequestsByMonth.at(-1).requests, d.usage.apiRequestsThisMonth)
  assert.ok(d.members.byRole.administrator >= 2 && d.members.pendingInvitations >= 1)
  assert.equal(typeof d.ai.monthUsd, 'number')
  const viaTool = await tool(full.secret, 'get_organization', { organizationId: A, usage: true })
  assert.ok(viaTool.ok, JSON.stringify(viaTool.data))
  assert.equal(viaTool.data.usageDetail.apiRequestsByMonth.length, 12)
  assert.equal((await get(asFull, `/v1/organizations/${A}`)).usageDetail, undefined, 'only on request')
})

test('TES-831: a limited caller gets its projects only, without the request history, AI spend or invitations', async () => {
  const r0 = await get(asLimited, `/v1/organizations/${A}`, { usage: 'detail' })
  const d = { ...r0.usageDetail, limitedTo: r0.limitedTo }
  assert.deepEqual(d.projects.map((p: any) => p.id), [PA])
  assert.deepEqual(d.limitedTo, [PA])
  assert.equal(d.apiRequestsByMonth, null)
  assert.equal(d.ai, null)
  assert.equal(d.members.pendingInvitations, null)
  assert.ok(d.projects.every((p: any) => !('ai' in p)))
  assert.ok(!JSON.stringify(d).includes(PA2) && !JSON.stringify(d).includes('Hidden client site'))
})

test('TES-831: a member reads the usage without AI spend; an outsider gets 404', async () => {
  const r = await call('GET', `/v1/organizations/${A}?usage=detail`, inPA.opts)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.usageDetail.ai, null)
  assert.equal(r.json.usageDetail.members.pendingInvitations, null)
  assert.ok(r.json.usageDetail.projects.every((p: any) => !('ai' in p)))
  const stranger = await person('stranger@elsewhere.test')
  const out = await call('GET', `/v1/organizations/${A}?usage=detail`, stranger.opts)
  assert.equal(out.status, 404)
  assert.equal(out.json.error.code, 'organization_not_found')
})
