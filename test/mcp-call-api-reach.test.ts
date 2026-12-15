// TES-712 (TES-719): what call_api and describe_api reach. The instance routes for an instance admin's agent credential
// (refused for a project token, a non-admin's agent and an organization token, before any approval); the project's saved
// views, dashboards and plugin routes in describe_api; the live streams refused at once (stream_not_supported) and marked
// callable: false; and describe_api { route } giving the body, an example and the docs for the routes of removed tools.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { routeTable } from '../src/mcp/dispatch.ts'
import { ROUTE_SHAPES, STREAM_ROUTES } from '../src/mcp/api.ts'

const h = await securityHarness({}, { rich: true })
after(() => h.cleanup())

let id = 0
async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json?.result
  let data: any = null
  try { data = JSON.parse(res?.content?.[0]?.text) } catch { /* not JSON */ }
  return { ok: !!res && !res.isError, data, code: res?.isError ? data?.error?.code ?? data?.code : r.json?.error ? `jsonrpc_${r.json.error.code}` : undefined, raw: r.json }
}
const routeKeys = new Set(routeTable(h.app).map((r) => `${r.method} ${r.path.replace(/\/$/, '')}`))
const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'instance agent' } })).json.secret as string
const projectToken = await h.token(['admin'])

test('call_api reaches the instance routes for an instance admin\'s agent, with the route\'s own checks', async () => {
  const users = await tool(pat, 'call_api', { path: '/v1/instance/users' })
  assert.ok(users.ok, JSON.stringify(users.raw))
  assert.ok(users.data.users.some((u: { email: string }) => u.email === 'owner@sec.test'))
  // confirm: true for instance writes, a dry run where the route takes one, people-only routes stay people-only.
  assert.equal((await tool(pat, 'call_api', { method: 'PUT', path: '/v1/instance/site-address/base-domain', body: { baseDomain: 'api.example.com' } })).code, 'confirmation_required')
  assert.equal((await tool(pat, 'call_api', { method: 'PUT', path: '/v1/instance/site-address/base-domain', body: { baseDomain: 'api.example.com' }, dryRun: true })).ok, true)
  assert.equal((await tool(pat, 'call_api', { method: 'POST', path: '/v1/instance/site-address/reach-probe', dryRun: true })).code, 'dry_run_unsupported')
  const minted = await tool(pat, 'call_api', { method: 'POST', path: '/v1/instance/tokens', body: { scope: 'ops', expiresInDays: 7 }, confirm: true })
  assert.equal(minted.ok, false, 'instance tokens are minted by people')
})

test('denials: a project token, a non-admin\'s agent and an organization token never reach the instance routes', async () => {
  const member = await h.member('reach-member@sec.test', 'admin')
  const memberPat = (await h.call('POST', '/v1/auth/agent-tokens', { cookie: member.cookie, csrf: member.csrf, body: { label: 'member agent', currentPassword: 'member-password-1' } })).json.secret as string
  assert.ok(memberPat)
  const org = h.app.project(h.pid).organizationId!
  const orgToken = (await h.call('POST', `/v1/organizations/${org}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'org bot', role: 'administrator' } })).json.secret as string
  for (const [who, token] of [['project token', projectToken], ['non-admin agent', memberPat], ['organization token', orgToken]] as const) {
    for (const call of [{ path: '/v1/instance/users' }, { method: 'POST', path: '/v1/instance/invitations', body: { email: 'x@reach.test' } }, { method: 'PUT', path: '/v1/instance/site-address', body: { url: 'cms.example.com' }, confirm: true }]) {
      const r = await tool(token, 'call_api', call)
      assert.equal(r.code, 'path_not_allowed', `${who} ${call.path}: ${JSON.stringify(r.raw)}`)
    }
    // describe_api lists no instance route for them either.
    const listed = await tool(token, 'describe_api', { filter: '/v1/instance' })
    assert.deepEqual(listed.data?.routes ?? [], [], who)
  }
  assert.ok(!h.app.identity.store.invitations(null).some((i) => i.email === 'x@reach.test'), 'nothing was invited')
  // Refused before a held call: a connection that asks before every change gets the refusal, not an approval.
  const careful = (await h.call('POST', '/v1/auth/agent-tokens', { cookie: member.cookie, csrf: member.csrf, body: { label: 'careful', currentPassword: 'member-password-1', policy: { requireApproval: ['writes'] } } })).json.secret as string
  const held = await tool(careful, 'call_api', { method: 'POST', path: '/v1/instance/invitations', body: { email: 'y@reach.test' } })
  assert.equal(held.code, 'path_not_allowed', JSON.stringify(held.raw))
})

test('a held instance call of a project credential waits at the instance and runs there once approved', async () => {
  const careful = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'careful admin', policy: { requireApproval: ['writes'] } } })).json.secret as string
  const r = await tool(careful, 'call_api', { project: h.pid, method: 'POST', path: '/v1/instance/invitations', body: { email: 'held@reach.test' } })
  assert.equal(r.data?.status, 'approval_required', JSON.stringify(r.raw))
  assert.equal(r.data.approval.scope, 'instance')
  const decided = await h.call('POST', `/v1/instance/approvals/${r.data.approval.id}/decide`, { body: { decision: 'approve' } })
  assert.equal(decided.json.approval.status, 'approved', decided.text)
  assert.ok(h.app.identity.store.invitations(null).some((i) => i.email === 'held@reach.test'), 'it ran as the agent')
  const seen = await tool(careful, 'list_approvals', { id: r.data.approval.id })
  assert.equal(seen.data.approval.status, 'approved')
  assert.ok(!JSON.stringify(seen.data).includes('inviteUrl'), 'the invite link stays hidden in the result')
})

test('describe_api lists and describes a saved view, a dashboard and a plugin route of the project', async () => {
  const views = await tool(projectToken, 'describe_api', { filter: '/v1/views' })
  const v = views.data.routes.find((x: { method: string; path: string }) => x.method === 'GET' && x.path === '/v1/views/:kind')
  assert.ok(v, JSON.stringify(views.data))
  assert.deepEqual(v.query, { scope: `project:${h.pid}` })
  const vd = await tool(projectToken, 'describe_api', { route: 'GET /v1/views/:kind' })
  assert.deepEqual(vd.data.requiredQuery, { scope: `project:${h.pid}` })
  assert.match(vd.data.hint, /query: \{"scope":"project:/)
  const boards = await tool(projectToken, 'describe_api', { filter: '/v1/dashboards' })
  assert.ok(boards.data.routes.some((x: { path: string }) => x.path === `/v1/dashboards/project/${h.pid}`), JSON.stringify(boards.data))
  const bd = await tool(projectToken, 'describe_api', { route: 'GET /v1/dashboards/:scope/:id' })
  assert.equal(bd.data.path, `/v1/dashboards/project/${h.pid}`)
  assert.equal(bd.data.readOnly, true)
  const plugins = await tool(projectToken, 'describe_api', { filter: '/plugins/' })
  const pr = plugins.data.routes.find((x: { method: string; path: string }) => x.method === 'GET' && x.path.startsWith(`/plugins/`) && x.path.includes(`/${h.pid}/`))
  assert.ok(pr, JSON.stringify(plugins.data).slice(0, 500))
  const pd = await tool(projectToken, 'describe_api', { route: `GET ${pr.path}` })
  assert.ok(pd.ok, JSON.stringify(pd.raw))
  assert.ok(pd.data.docs.plugin, JSON.stringify(pd.data.docs))
  assert.match(pd.data.hint, /list_plugin_catalog/)
  // They are callable as listed.
  assert.ok((await tool(projectToken, 'call_api', { path: '/v1/views/activity', query: v.query })).ok)
})

test('live streams: call_api answers at once with stream_not_supported and a hint; describe_api marks them not callable', async () => {
  for (const key of Object.keys(STREAM_ROUTES)) assert.ok(routeKeys.has(key), `${key} is a route`)
  const started = Date.now()
  const live = await tool(projectToken, 'call_api', { path: `/p/${h.pid}/v1/data/live/production` })
  assert.equal(live.code, 'stream_not_supported', JSON.stringify(live.raw))
  assert.match(live.data.error.hint, /wait_for_changes/)
  const act = await tool(pat, 'call_api', { path: '/v1/instance/activity/live' })
  assert.equal(act.code, 'stream_not_supported')
  assert.match(act.data.error.hint, /list_activity/)
  assert.ok(Date.now() - started < 5000, 'no call waited for a stream')
  const listed = await tool(projectToken, 'describe_api', { filter: 'live' })
  const entry = listed.data.routes.find((r: { path: string }) => r.path === `/p/${h.pid}/v1/data/live/:dataset`)
  assert.deepEqual([entry?.stream, entry?.callable], [true, false], JSON.stringify(listed.data.routes))
  const one = await tool(projectToken, 'describe_api', { route: 'GET /v1/projects/:pid/activity/live' })
  assert.deepEqual([one.data?.stream, one.data?.callable], [true, false], JSON.stringify(one.raw).slice(0, 600))
  assert.match(one.data.hint, /stream_not_supported.*list_activity/s)
  // The route itself is a stream (what the refusal protects against).
  const ac = new AbortController()
  const res = await h.http.request(`http://cms.test/p/${h.pid}/v1/data/live/production`, { headers: { authorization: `Bearer ${projectToken}` }, signal: ac.signal })
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)
  ac.abort()
})

test('every route file that streams server-sent events has its routes in STREAM_ROUTES', () => {
  const dir = join(import.meta.dirname, '../src/server/routes')
  const streaming = readdirSync(dir).filter((f) => f.endsWith('.ts') && /sseStream\(|text\/event-stream/.test(readFileSync(join(dir, f), 'utf8'))).sort()
  // A new streaming route file adds its routes to STREAM_ROUTES (src/mcp/api.ts) and its name here.
  assert.deepEqual(streaming, ['activity.ts', 'ai-agents.ts', 'analytics-live.ts', 'assistant.ts', 'inbox.ts', 'live.ts', 'security.ts'])
  const keys = Object.keys(STREAM_ROUTES)
  for (const word of ['/data/live/', '/activity/live', '/analytics/live', '/events', '/ai/assistant/']) assert.ok(keys.some((k) => k.includes(word)), word)
})

test('describe_api { route } gives what a removed tool\'s description gave: what it does, the body, an example and the docs', async () => {
  for (const key of Object.keys(ROUTE_SHAPES)) assert.ok(routeKeys.has(key), `ROUTE_SHAPES: ${key} is a route`)
  const site = await tool(pat, 'describe_api', { route: 'PUT /v1/instance/site-address' })
  assert.ok(site.ok, JSON.stringify(site.raw))
  assert.match(site.data.about, /dryRun: true first/)
  assert.match(site.data.body, /graceDays/)
  assert.deepEqual(site.data.example, { url: 'cms.example.com', dryRun: true })
  assert.equal(site.data.confirm, true)
  assert.equal(site.data.dryRun, true)
  assert.match(site.data.docs.path, /^reference\/http-api\//)
  const warm = await tool(projectToken, 'describe_api', { route: 'POST /p/:pid/:ver/assets/:dataset/warm' })
  assert.match(warm.data.about, /image sizes/)
  assert.equal(warm.data.dryRun, true)
  const exp = await tool(projectToken, 'describe_api', { route: 'GET /v1/projects/:pid/settings-file' })
  assert.match(exp.data.about, /import_project_settings/)
})

test('TES-715: an agent that creates a webhook gets its signing secret once, as a person in the Studio does; reads show secretSet only', async () => {
  const hooks = `/v1/projects/${h.pid}/hooks`
  const created = await tool(projectToken, 'call_api', { method: 'POST', path: hooks, body: { name: 'agent hook', url: 'https://1.1.1.1/agent-hook', headers: { authorization: 'Bearer abc' } }, confirm: true })
  assert.ok(created.ok, JSON.stringify(created.raw))
  assert.match(created.data.secret, /^.{16,}$/, 'the creator gets the secret, to hand to the receiver')
  assert.notEqual(created.data.hook.secret, created.data.secret, 'the hook object never carries it')
  const id = created.data.hook.id as string
  const text = JSON.stringify((await tool(projectToken, 'call_api', { path: hooks })).data)
  assert.ok(!text.includes(created.data.secret) && !text.includes('Bearer abc'), 'the list never shows the secret or a header value')
  const listed = (await tool(projectToken, 'call_api', { path: hooks })).data.hooks.find((x: { id: string }) => x.id === id)
  assert.equal(listed.secretSet, true)
  assert.ok(!('secret' in listed), 'a webhook object says only that a secret is set')
  assert.deepEqual(listed.headers, ['authorization'], 'header names only')
  // Rotating answers the new secret once too (a destructive POST: confirm).
  const rotated = await tool(projectToken, 'call_api', { method: 'POST', path: `${hooks}/${id}/secret`, body: {}, confirm: true })
  assert.ok(rotated.ok, JSON.stringify(rotated.raw))
  assert.ok(rotated.data.secret && rotated.data.secret !== created.data.secret)
  assert.ok(!('secret' in rotated.data.hook))
})

test('TES-715 (FAM-9): the instance level\'s roles and invitations, as at the other levels, for instance admins only', async () => {
  // An instance admin's agent: the roles, the invitations by status, and a closed invitation cannot be revoked.
  const roles = await tool(pat, 'call_api', { path: '/v1/instance/roles' })
  assert.ok(roles.ok, JSON.stringify(roles.raw))
  assert.deepEqual(roles.data.roles.map((r: { id: string }) => r.id), ['instance-admin', 'user'])
  assert.ok(roles.data.roles[0].users >= 1, 'the owner is an instance admin')
  const invited = await tool(pat, 'call_api', { method: 'POST', path: '/v1/instance/invitations', body: { email: 'fam9@reach.test' }, confirm: true })
  assert.ok(invited.ok, JSON.stringify(invited.raw))
  const invId = invited.data.invitation.id as string
  const pending = await tool(pat, 'call_api', { path: '/v1/instance/invitations', query: { status: 'pending' } })
  assert.ok(pending.data.invitations.some((i: { id: string }) => i.id === invId))
  assert.ok(pending.data.invitations.every((i: { status: string }) => i.status === 'pending'))
  assert.ok((await tool(pat, 'call_api', { method: 'DELETE', path: `/v1/instance/invitations/${invId}`, confirm: true })).ok)
  const again = await tool(pat, 'call_api', { method: 'DELETE', path: `/v1/instance/invitations/${invId}`, confirm: true })
  assert.equal(again.code, 'invitation_closed', JSON.stringify(again.raw))
  assert.equal((await tool(pat, 'call_api', { path: '/v1/instance/invitations', query: { status: 'pending' } })).data.invitations.some((i: { id: string }) => i.id === invId), false)
  // A project invitation's id is not an instance invitation (404 with the list to look at).
  const projectInv = (await h.call('POST', `/v1/projects/${h.pid}/invitations`, { body: { email: 'fam9-project@reach.test', role: 'editor' } })).json.invitation.id as string
  const wrong = await h.call('DELETE', `/v1/instance/invitations/${projectInv}`)
  assert.equal(wrong.status, 404)
  assert.match(wrong.json.error.hint, /GET \/v1\/instance\/invitations/)
  // Denials: a project admin's session over HTTP, and a project token, a non-admin's agent and an organization token through call_api.
  const member = await h.member('fam9-member@sec.test', 'admin')
  for (const [method, path] of [['GET', '/v1/instance/roles'], ['GET', '/v1/instance/invitations'], ['DELETE', `/v1/instance/invitations/${invId}`]] as const) {
    assert.equal((await h.call(method, path, { cookie: member.cookie, csrf: member.csrf })).status, 403, `${method} ${path}: a project admin is not an instance admin`)
  }
  const memberPat = (await h.call('POST', '/v1/auth/agent-tokens', { cookie: member.cookie, csrf: member.csrf, body: { label: 'fam9 agent', currentPassword: 'member-password-1' } })).json.secret as string
  const org = h.app.project(h.pid).organizationId!
  const orgToken = (await h.call('POST', `/v1/organizations/${org}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'fam9 org bot', role: 'administrator' } })).json.secret as string
  for (const [who, token] of [['project token', projectToken], ['non-admin agent', memberPat], ['organization token', orgToken]] as const) {
    for (const path of ['/v1/instance/roles', '/v1/instance/invitations']) assert.equal((await tool(token, 'call_api', { path })).code, 'path_not_allowed', `${who} ${path}`)
  }
})

test('TES-715: the instance level\'s bulk PATCH of users and bulk and dry-run invitations, as at the other levels', async () => {
  const a = await h.member('bulk-a@sec.test', 'editor')
  const b = await h.member('bulk-b@sec.test', 'viewer')
  const ids = [a.user.id, b.user.id]
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  const users = '/v1/instance/users'
  // A dry run lists each account with from and to, and changes nothing.
  const dry = await tool(pat, 'call_api', { method: 'PATCH', path: users, body: { userIds: ids, status: 'disabled' }, dryRun: true })
  assert.ok(dry.ok, JSON.stringify(dry.raw))
  assert.deepEqual([dry.data.dryRun, dry.data.changed, dry.data.ok, dry.data.counts], [true, false, true, { change: 2, unchanged: 0 }])
  assert.deepEqual(dry.data.changes[0].from, { role: 'user', status: 'active' })
  assert.deepEqual(dry.data.changes[0].to, { role: 'user', status: 'disabled' })
  assert.ok(ids.every((uid) => h.app.admin.userById(uid)!.status === 'active'))
  // All or nothing: an unknown id, your own account, and instance admin rights from an agent block the whole change.
  const blocked = await tool(pat, 'call_api', { method: 'PATCH', path: users, body: { userIds: [...ids, 'usr_nobody', owner.id], status: 'disabled' }, dryRun: true })
  assert.deepEqual(blocked.data.problems.map((p: { message: string }) => p.message), ['User usr_nobody not found', 'You cannot disable or demote yourself', 'The instance needs at least one active instance admin'])
  assert.equal(blocked.data.ok, false)
  const refused = await tool(pat, 'call_api', { method: 'PATCH', path: users, body: { userIds: [...ids, 'usr_nobody'], status: 'disabled' }, confirm: true })
  assert.equal(refused.code, 'not_found', JSON.stringify(refused.raw))
  assert.ok(ids.every((uid) => h.app.admin.userById(uid)!.status === 'active'), 'nobody changed')
  const promote = await tool(pat, 'call_api', { method: 'PATCH', path: users, body: { userIds: ids, role: 'instance-admin' }, confirm: true })
  assert.equal(promote.code, 'human_required', JSON.stringify(promote.raw))
  assert.ok(ids.every((uid) => !h.app.admin.userById(uid)!.isInstanceAdmin))
  // The change: both disabled and signed out; enabled again; an unknown role is refused.
  const done = await tool(pat, 'call_api', { method: 'PATCH', path: users, body: { userIds: ids, status: 'disabled' }, confirm: true })
  assert.ok(done.ok, JSON.stringify(done.raw))
  assert.equal(done.data.changed, true)
  assert.ok(ids.every((uid) => h.app.admin.userById(uid)!.status === 'disabled'))
  assert.equal((await h.call('GET', '/v1/auth/me', { cookie: a.cookie, csrf: a.csrf })).status, 401, 'signed out')
  assert.equal((await tool(pat, 'call_api', { method: 'PATCH', path: users, body: { userIds: ids, status: 'disabled' }, confirm: true })).data.changed, false, 'again: unchanged')
  assert.ok((await tool(pat, 'call_api', { method: 'PATCH', path: users, body: { userIds: ids, status: 'active' }, confirm: true })).ok)
  assert.equal((await tool(pat, 'call_api', { method: 'PATCH', path: users, body: { userIds: ids, role: 'owner' }, dryRun: true })).code, 'unknown_role')
  // A person makes instance admins, with the step-up confirmation, and takes the rights back; the last admin stays.
  const noStepUp = await h.call('PATCH', users, { body: { userIds: [a.user.id], role: 'instance-admin' } })
  assert.equal(noStepUp.status, 403, noStepUp.text)
  const made = await h.call('PATCH', users, { body: { userIds: [a.user.id], role: 'instance-admin', currentPassword: 'owner-password-1' } })
  assert.equal(made.status, 200, made.text)
  assert.equal(h.app.admin.userById(a.user.id)!.isInstanceAdmin, true)
  assert.equal((await h.call('PATCH', users, { body: { userIds: [a.user.id], role: 'user' } })).status, 200)
  const last = await h.call('PATCH', users, { body: { userIds: [owner.id], role: 'user', dryRun: true } })
  assert.match(JSON.stringify(last.json.problems), /yourself/)

  // Invitations: several addresses, and a dry run of one; the plan names what each address gets.
  const inv = '/v1/instance/invitations'
  const plan = await tool(pat, 'call_api', { method: 'POST', path: inv, body: { emails: ['bulk-new@sec.test', 'owner@sec.test', 'not an address', 'BULK-NEW@sec.test'] }, dryRun: true })
  assert.ok(plan.ok, JSON.stringify(plan.raw))
  assert.deepEqual(plan.data.results.map((l: { email: string; status: string }) => [l.email, l.status]), [['bulk-new@sec.test', 'invite'], ['owner@sec.test', 'member'], ['not', 'invalid'], ['an', 'invalid'], ['address', 'invalid']])
  assert.equal(plan.data.summary.invite, 1)
  assert.equal(h.app.identity.store.pendingInvitation(null, 'bulk-new@sec.test'), undefined, 'a dry run sends nothing')
  const one = await tool(pat, 'call_api', { method: 'POST', path: inv, body: { email: 'bulk-one@sec.test' }, dryRun: true })
  assert.deepEqual([one.data.dryRun, one.data.results.length, one.data.results[0].status], [true, 1, 'invite'])
  assert.equal(h.app.identity.store.pendingInvitation(null, 'bulk-one@sec.test'), undefined)
  const sent = await tool(pat, 'call_api', { method: 'POST', path: inv, body: { emails: ['bulk-new@sec.test', 'bulk-two@sec.test', 'owner@sec.test'] }, confirm: true })
  assert.ok(sent.ok, JSON.stringify(sent.raw))
  assert.deepEqual([sent.data.summary.sent, sent.data.role.id], [2, 'user'])
  assert.ok(sent.data.results.every((r: { inviteUrl?: string }) => !r.inviteUrl), 'no invite links for agents')
  assert.equal((await tool(pat, 'call_api', { method: 'POST', path: inv, body: { emails: ['bulk-new@sec.test'] }, dryRun: true })).data.results[0].status, 'invited')
  // Instance admin invitations: the plan for an agent, the links for a person who confirms.
  const adminPlan = await tool(pat, 'call_api', { method: 'POST', path: inv, body: { emails: ['bulk-admin@sec.test'], isInstanceAdmin: true }, dryRun: true })
  assert.equal(adminPlan.data.role.id, 'instance-admin')
  assert.equal((await tool(pat, 'call_api', { method: 'POST', path: inv, body: { emails: ['bulk-admin@sec.test'], isInstanceAdmin: true }, confirm: true })).ok, false)
  assert.equal(h.app.identity.store.pendingInvitation(null, 'bulk-admin@sec.test'), undefined)

  // Denials: a project admin's session over HTTP; a project token, a non-admin's agent and an organization token through call_api.
  const member = await h.member('bulk-member@sec.test', 'admin')
  assert.equal((await h.call('PATCH', users, { cookie: member.cookie, csrf: member.csrf, body: { userIds: ids, status: 'disabled' } })).status, 403)
  assert.equal((await h.call('POST', inv, { cookie: member.cookie, csrf: member.csrf, body: { emails: ['x@sec.test'], dryRun: true } })).status, 403)
  const memberPat = (await h.call('POST', '/v1/auth/agent-tokens', { cookie: member.cookie, csrf: member.csrf, body: { label: 'bulk agent', currentPassword: 'member-password-1' } })).json.secret as string
  for (const [who, token] of [['project token', projectToken], ['non-admin agent', memberPat]] as const) {
    assert.equal((await tool(token, 'call_api', { method: 'PATCH', path: users, body: { userIds: ids, status: 'disabled' }, dryRun: true })).code, 'path_not_allowed', who)
    assert.equal((await tool(token, 'call_api', { method: 'POST', path: inv, body: { emails: ['x@sec.test'] }, dryRun: true })).code, 'path_not_allowed', who)
  }
  assert.ok(ids.every((uid) => h.app.admin.userById(uid)!.status === 'active'))
})
