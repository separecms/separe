// 0.18 (WS-O3): a suspended organization is read-only on every path, not only the HTTP project routes: MCP tools that
// write outside the content pipeline, plugin routes, scheduled automations and publishes, and the jobs that run for
// every project. Also: plugin routes count toward the API quota, plugin errors are filed only by callers with access,
// the default role cannot make people administrator, and anonymous callers do not learn the organization's name.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { definePlugin } from '../sdk/schema.js'
import { flushUsage, apiRequestsThisMonth } from '../src/organizations/usage.ts'
import { automations } from '../src/automations/service.ts'
import { runRetention } from '../src/forms/retention.ts'
import { live } from '../src/live/index.ts'
import { releases } from '../src/releases/service.ts'

const vault = definePlugin({
  name: 'vault', version: '1.0.0',
  routes(router: any, api: any) {
    router.get('/:pid/read', (c: any) => c.json({ entries: api.context(c).store.list() }))
    router.post('/:pid/write', (c: any) => { api.context(c, { permission: 'content:write' }).store.set('k', 'v'); return c.json({ ok: true }) })
    router.get('/:pid/crash', (c: any) => { api.context(c, { permission: null }); throw new Error('route exploded') })
  },
})
const h = await securityHarness({}, { plugins: [vault] })
after(() => h.cleanup())
const { app, call } = h
await call('PATCH', '/v1/instance/modules', { body: { modules: { ai: true, forms: true, automations: true, firewall: true, translation: true, analytics: true, profiles: false } } })
await call('PATCH', '/v1/instance/plugins', { body: { plugins: { vault: true } } })

const S = (await call('POST', '/v1/organizations', { body: { name: 'Sierra Suspended', slug: 'sierra' } })).json.organization.id as string
const PS = (await call('POST', `/v1/organizations/${S}/projects`, { body: { name: 'Sierra site' } })).json.project.id as string
await call('POST', `/v1/projects/${PS}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
] } } })
await call('PATCH', `/v1/projects/${PS}/plugins`, { body: { plugins: { vault: true } } })
const token = (await call('POST', `/v1/projects/${PS}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'agent', role: 'admin' } })).json.secret as string
const suspend = async (on: boolean) => assert.equal((await call('PATCH', `/v1/organizations/${S}`, { body: { suspended: on } })).status, 200)
let n = 0
const tool = async (name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++n, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? ''
  return { error: r.json.result?.isError ? JSON.parse(text).error : null, text }
}

test('O3-09: MCP tools that write outside the content pipeline refuse a suspended organization; reads and lifecycle tools work', async () => {
  await suspend(true)
  try {
    for (const [name, args] of [
      ['update_redirects', { upsert: [{ from: '/old', to: '/new' }] }],
      ['set_dictionary_entries', { entries: [{ key: 'hello', values: { en: 'Hello' } }] }],
      ['update_structure', { structure: { items: [] } }],
      ['create_document', { type: 'post', attributes: { title: 'x' } }],
    ] as const) {
      const r = await tool(name, args)
      assert.equal(r.error?.code, 'organization_suspended', `${name}: ${r.text.slice(0, 200)}`)
    }
    assert.equal((await tool('query', { query: 'count(*)' })).error, null)
    assert.notEqual((await tool('set_project_archived', { archived: true, dryRun: true })).error?.code, 'organization_suspended')
  } finally { await suspend(false) }
  assert.equal((await tool('update_redirects', { upsert: [{ from: '/old', to: '/new' }] })).error, null, 'works again once lifted')
})

test('O3-10: plugin routes: writes refuse a suspended organization, and every call counts toward the API quota', async () => {
  flushUsage(app)
  const before = apiRequestsThisMonth(app, S)
  assert.equal((await call('GET', `/plugins/vault/${PS}/read`)).status, 200)
  assert.equal(apiRequestsThisMonth(app, S), before + 1)
  await suspend(true)
  try {
    const w = await call('POST', `/plugins/vault/${PS}/write`, { token })
    assert.equal(w.status, 423, w.text)
    assert.equal((await call('GET', `/plugins/vault/${PS}/read`, { token })).status, 200)
  } finally { await suspend(false) }
  assert.equal((await call('POST', `/plugins/vault/${PS}/write`, { token })).status, 200)
  await call('PATCH', `/v1/organizations/${S}`, { body: { quotas: { apiRequestsPerMonth: 1 } } })
  try {
    assert.equal((await call('GET', `/plugins/vault/${PS}/read`, { token })).status, 429)
  } finally { await call('PATCH', `/v1/organizations/${S}`, { body: { quotas: null } }) }
})

test('O3-11: scheduled automations and single-document publishes wait while the organization is suspended', async () => {
  const svc = automations(app)
  const owner = app.admin.userByEmail('owner@sec.test')!
  const actx = { access: app.identity.access({ kind: 'user', user: owner }, PS), project: app.project(PS) }
  svc.save(actx, { id: 'nightly', title: 'Nightly', trigger: { type: 'schedule', cron: '0 3 * * *' }, steps: [{ id: 's', type: 'set', with: { x: 1 } }] } as never)
  svc.enable(actx, 'nightly')
  app.admin.db.prepare('UPDATE automations SET next_fire_at = ? WHERE project_id = ?').run('2000-01-01T00:00:00.000Z', PS)
  const due = () => svc.store.dueSchedules(new Date().toISOString()).filter((a) => a.projectId === PS).length
  assert.equal(due(), 1)
  await suspend(true)
  try { assert.equal(due(), 0) } finally { await suspend(false) }
  // A single-document schedule due now is not run (and so not failed) while suspended.
  const m = await call('POST', `/p/${PS}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.sched', _type: 'post', title: 'Later' } }] } })
  assert.equal(m.status, 200, m.text)
  const sch = await call('POST', `/p/${PS}/v1/schedules/production`, { body: { documentId: 'sched', action: 'publish', at: new Date(Date.now() + 60_000).toISOString() } })
  assert.ok(sch.status < 300, sch.text)
  await suspend(true)
  try {
    const r = releases(app).runDue(new Date(Date.now() + 120_000))
    assert.deepEqual(r.schedules.filter((x) => !x.ok), [], JSON.stringify(r))
  } finally { await suspend(false) }
  const after = releases(app).runDue(new Date(Date.now() + 120_000))
  assert.ok(after.schedules.some((x) => x.ok), JSON.stringify(after))
})

test('O3-12: the form retention job carries on past a suspended organization', async () => {
  const other = (await call('POST', `/v1/organizations/${app.admin.project(h.pid)!.organizationId}/projects`, { body: { name: 'Zulu forms' } })).json.project.id as string
  for (const pid of [PS, other]) {
    const d = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }, { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] }] } } })
    assert.equal(d.status, 200, d.text)
    const f = await call('PATCH', `/v1/projects/${pid}/forms/lead`, { body: { retentionDays: 1 } })
    assert.ok(f.status < 300, f.text)
    const m = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: `old-${pid}`, _type: 'lead', email: 'x@y.test' } }] } })
    assert.equal(m.status, 200, m.text)
  }
  await suspend(true)
  const quiet = console.error; console.error = () => {}
  try {
    const out = runRetention(app, Date.now() + 10 * 864e5)
    assert.ok(out.some((r) => r.project === other && r.deleted >= 1), JSON.stringify(out))
  } finally { console.error = quiet; await suspend(false) }
})

test('O3-13: plugin route errors are filed under a project only by callers with access to it', async () => {
  const lp = app.plugins.plugins.get('vault')!
  const before = lp.health.errors.filter((e: { projectId?: string }) => e.projectId === PS).length
  const quiet = console.error; console.error = () => {}
  try {
    assert.equal((await call('GET', `/plugins/vault/${PS}/crash`, { anonymous: true })).status, 500)
    assert.equal(lp.health.errors.filter((e: { projectId?: string }) => e.projectId === PS).length, before, 'anonymous: not filed under the project')
    assert.equal((await call('GET', `/plugins/vault/${PS}/crash`, { token })).status, 500)
    assert.equal(lp.health.errors.filter((e: { projectId?: string }) => e.projectId === PS).length, before + 1)
  } finally { console.error = quiet }
})

test('O3-14: the default role cannot be administrator; a stored one grants developer', async () => {
  const r = await call('PATCH', `/v1/organizations/${S}`, { body: { settings: { defaultRole: 'administrator' } } })
  assert.equal(r.status, 400, r.text)
  app.identity.orgs.update(S, { settings: { ...app.identity.orgs.get(S)!.settings, defaultRole: 'administrator' } }) // as 0.18.0 could store it
  const { hashPassword } = await import('../src/auth/password.ts')
  const u = app.admin.createUser({ email: 'sneaky@sierra.test', name: 's', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  app.identity.store.setMember(PS, u.id, 'viewer', null)
  assert.equal(app.identity.orgs.role(S, u.id), 'developer')
})

test('O3-16: anonymous callers of a suspended organization\'s project learn neither its name nor its id', async () => {
  await suspend(true)
  try {
    const r = await call('POST', `/p/${PS}/v1/forms/production/lead`, { anonymous: true, body: { email: 'a@b.test' } })
    assert.equal(r.status, 423, r.text)
    assert.ok(!r.text.includes('Sierra') && !r.text.includes(S), r.text)
    const member = await call('POST', `/p/${PS}/v1/data/mutate/production`, { token, body: { mutations: [{ create: { _type: 'post', title: 'x' } }] } })
    assert.equal(member.status, 423)
    assert.ok(member.text.includes('Sierra'), 'people of the organization get the full message')
  } finally { await suspend(false) }
})

test('O3-17: a live stream of an organization token survives its pings', async () => {
  const hub = live(app)
  const ping = hub.options.pingMs
  hub.options.pingMs = 30
  const orgToken = (await call('POST', `/v1/organizations/${S}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'live', role: 'developer' } })).json.secret as string
  try {
    const res = await h.http.request(`http://cms.test/p/${PS}/v1/data/live/production`, { headers: { authorization: `Bearer ${orgToken}` } })
    assert.equal(res.status, 200)
    const reader = res.body!.getReader()
    let text = ''
    const dec = new TextDecoder()
    while ((text.match(/event: ping/g) ?? []).length < 2 && !text.includes('goaway')) text += dec.decode((await reader.read()).value)
    assert.ok(!text.includes('goaway'), text)
    await reader.cancel()
    // Revoked: the next ping ends it.
    const id = (await call('GET', `/v1/organizations/${S}/tokens`)).json.tokens.find((t: { label: string }) => t.label === 'live').id
    const res2 = await h.http.request(`http://cms.test/p/${PS}/v1/data/live/production`, { headers: { authorization: `Bearer ${orgToken}` } })
    await call('DELETE', `/v1/organizations/${S}/tokens/${id}`)
    const r2 = res2.body!.getReader()
    let t2 = ''
    while (!t2.includes('goaway')) t2 += dec.decode((await r2.read()).value)
    await r2.cancel()
  } finally { hub.options.pingMs = ping }
})

test('TES-894: a suspended organization refuses its administrators every write of its own settings; reads and the instance admin work', async () => {
  const { hashPassword } = await import('../src/auth/password.ts')
  const user = app.admin.createUser({ email: 'org-admin@sierra.test', name: 'Org admin', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  app.identity.orgs.setMember(S, user.id, 'administrator')
  assert.equal((await call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: true, digests: true } } })).status, 200)
  const admin = await h.login('org-admin@sierra.test', 'member-password-1')
  const as = { cookie: admin.cookie, csrf: admin.csrf }
  const org = `/v1/organizations/${S}`
  // Every write route of an organization, from the router: a new one is covered when it is added. These POSTs store nothing.
  const READS = ['POST /v1/organizations/:oid/email/domain-check', 'POST /v1/organizations/:oid/digests/preview', 'POST /v1/organizations/:oid/digests/:id/preview',
    'POST /v1/organizations/:oid/activity/archive/run', // always 400: the archive runs for a project or the server
    'DELETE /v1/organizations/:oid'] // the instance admin only
  const writes = [...new Set(h.http.routes.filter((r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method) && r.path.startsWith('/v1/organizations/:oid')).map((r) => `${r.method} ${r.path}`))].filter((w) => !READS.includes(w))
  for (const area of ['notification-channels', 'notification-rules', 'notification-deliveries', 'digests', 'client-details', 'tokens', 'invitations']) assert.ok(writes.some((w) => w.includes(`/${area}`)), area)
  const wrong: string[] = []
  await suspend(true)
  try {
    for (const w of writes) {
      const [method, path] = w.split(' ')
      const url = path.replace(':oid', S).replace(/:[a-zA-Z]+/g, 'x')
      const r = await call(method, url, { ...as, body: path.endsWith('/decide') ? { decision: 'reject' } : {} })
      if (r.status !== 423 || r.json.error?.code !== 'organization_suspended') wrong.push(`${w}: ${r.status} ${r.text.slice(0, 160)}`)
    }
    assert.deepEqual(wrong, [])
    for (const path of ['notification-channels', 'digests', 'client-details']) {
      assert.equal((await call('GET', `${org}/${path}`, as)).status, 200, path)
    }
    assert.notEqual((await call('PATCH', `${org}/client-details`, { body: { dryRun: true } })).status, 423, 'the instance admin is not refused')
  } finally { await suspend(false) }
  assert.equal((await call('PATCH', `${org}/client-details`, { ...as, body: { dryRun: true } })).status, 200, 'works again once lifted')
})
