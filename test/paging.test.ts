// TES-364: the paging contract on the Studio's growing lists (page, pageSize, sort, order → page, pageSize, total,
// pages, sort, order), backward compatible (no paging parameter: the answer as before), bad values answered with a
// hint, and the permission checks of each route unchanged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readPaging, pageArray, pageInfo } from '../src/lib/paging.ts'
import { securityHarness } from './security-helpers.ts'
import { emailService } from '../src/email/service.ts'

test('readPaging: always a page (TES-517: no unpaged answer); defaults, caps and errors with hints', () => {
  const o = { sorts: ['time', 'name'] as const, defaultSort: 'time' as const }
  assert.deepEqual(readPaging({}, o), { page: 1, pageSize: 50, sort: 'time', order: 'desc', offset: 0 })
  assert.deepEqual(readPaging({ limit: '10' }, o), { page: 1, pageSize: 50, sort: 'time', order: 'desc', offset: 0 }, 'limit is not a paging parameter')
  assert.equal(readPaging({}, { ...o, defaultPageSize: 500 }).pageSize, 500, 'small lists default to the maximum')
  assert.deepEqual(readPaging({ page: 2, pageSize: 10 }, o), { page: 2, pageSize: 10, sort: 'time', order: 'desc', offset: 10 }, 'numbers (MCP arguments) count too')
  assert.deepEqual(readPaging({ page: '2' }, o), { page: 2, pageSize: 50, sort: 'time', order: 'desc', offset: 50 })
  assert.deepEqual(readPaging({ sort: 'name', order: 'asc' }, o), { page: 1, pageSize: 50, sort: 'name', order: 'asc', offset: 0 })
  assert.equal(readPaging({ pageSize: '9999' }, o)!.pageSize, 500, 'capped at the maximum')
  for (const [q, re] of [[{ page: '0' }, /page must be an integer/], [{ page: 'x' }, /page must be/], [{ pageSize: '-1' }, /pageSize/], [{ sort: 'nope' }, /Unknown sort/], [{ order: 'up' }, /order must be asc or desc/]] as const) {
    assert.throws(() => readPaging(q as Record<string, string>, o), (e: any) => re.test(e.message) && e.status === 400 && !!e.hint, JSON.stringify(q))
  }
})

test('pageArray: sorts (empty values last, stable ties), cuts and counts', () => {
  const rows = [{ n: 'b', v: 2 }, { n: 'a', v: null }, { n: 'C', v: 1 }, { n: 'd', v: 2 }]
  const p = (sort: 'n' | 'v', order: 'asc' | 'desc', page = 1, pageSize = 2) => pageArray(rows, { page, pageSize, sort, order, offset: (page - 1) * pageSize }, { n: (r) => r.n, v: (r) => r.v })
  assert.deepEqual(p('n', 'asc').rows.map((r) => r.n), ['a', 'b'])
  assert.deepEqual(p('n', 'asc', 2).rows.map((r) => r.n), ['C', 'd'], 'case-insensitive')
  assert.deepEqual(p('v', 'desc', 1, 4).rows.map((r) => r.n), ['b', 'd', 'C', 'a'], 'ties keep order; null last')
  assert.deepEqual(p('v', 'asc', 1, 4).rows.map((r) => r.n), ['C', 'b', 'd', 'a'], 'null last in both orders')
  const info = p('n', 'asc')
  assert.equal(info.total, 4); assert.equal(info.pages, 2); assert.equal(info.page, 1)
  assert.equal(pageInfo({ page: 1, pageSize: 50, sort: 'x', order: 'desc', offset: 0 }, 0).pages, 1, 'an empty list has one page')
})

const h = await securityHarness()
test.after(() => h.cleanup())
const pid = h.pid
const P = `/v1/projects/${pid}`
for (let i = 0; i < 5; i++) await h.member(`m${i}@paging.test`, i % 2 ? 'editor' : 'viewer')
const reader = await h.token(['content:read'])
const viewer = await h.member('plain@paging.test', 'viewer')

const page = (r: { json: any }) => ({ page: r.json.page, pageSize: r.json.pageSize, total: r.json.total, pages: r.json.pages, sort: r.json.sort, order: r.json.order })

test('Server admin › Users: page, sort, search; always a page; instance admins only', async () => {
  const all = await h.call('GET', '/v1/instance/users')
  assert.equal(all.status, 200)
  assert.equal(all.json.users.length, 7)
  assert.deepEqual(page(all), { page: 1, pageSize: 50, total: 7, pages: 1, sort: 'name', order: 'asc' }, 'a page without paging parameters')
  assert.equal((await h.call('GET', '/v1/instance/users?limit=2&offset=2')).json.users.length, 7, 'limit and offset are gone')
  const r = await h.call('GET', '/v1/instance/users?page=2&pageSize=3&sort=email&order=asc')
  assert.equal(r.status, 200)
  assert.deepEqual(page(r), { page: 2, pageSize: 3, total: 7, pages: 3, sort: 'email', order: 'asc' })
  const emails = (await h.call('GET', '/v1/instance/users?pageSize=500&sort=email&order=asc')).json.users.map((u: any) => u.email)
  assert.deepEqual(r.json.users.map((u: any) => u.email), emails.slice(3, 6))
  assert.deepEqual(emails, [...emails].sort())
  const q = await h.call('GET', '/v1/instance/users?q=m1@&page=1')
  assert.equal(q.json.total, 1)
  assert.equal((await h.call('GET', '/v1/instance/users?sort=password')).status, 400)
  assert.equal((await h.call('GET', '/v1/instance/users?page=1', { cookie: viewer.cookie, csrf: viewer.csrf })).status, 403, 'not an instance admin')
})

test('Activity log (project and instance): pages with a total; admins only', async () => {
  const r = await h.call('GET', `${P}/activity?page=1&pageSize=2`)
  assert.equal(r.status, 200)
  assert.equal(r.json.events.length, 2)
  assert.ok(r.json.total > 2)
  assert.equal(r.json.pages, Math.ceil(r.json.total / 2))
  const p2 = await h.call('GET', `${P}/activity?page=2&pageSize=2`)
  assert.notEqual(p2.json.events[0].id, r.json.events[0].id)
  const asc = await h.call('GET', `${P}/activity?pageSize=500&sort=time&order=asc`)
  const ts = asc.json.events.map((e: any) => e.ts)
  assert.deepEqual(ts, [...ts].sort())
  assert.equal((await h.call('GET', '/v1/instance/activity?page=1&pageSize=1')).json.pageSize, 1)
  assert.equal((await h.call('GET', `${P}/activity?page=1`, { token: reader })).status, 403)
  assert.equal((await h.call('GET', '/v1/instance/activity?page=1', { cookie: viewer.cookie, csrf: viewer.csrf })).status, 403)
})

test('Members: page and sort; every member by default; tokens need admin', async () => {
  const all = await h.call('GET', `${P}/members`)
  assert.equal(all.json.members.length, 7)
  assert.deepEqual(page(all), { page: 1, pageSize: 500, total: 7, pages: 1, sort: 'name', order: 'asc' })
  const r = await h.call('GET', `${P}/members?page=1&pageSize=4&sort=email&order=desc`)
  assert.deepEqual(page(r), { page: 1, pageSize: 4, total: 7, pages: 2, sort: 'email', order: 'desc' })
  const emails = r.json.members.map((m: any) => m.email)
  assert.deepEqual(emails, [...emails].sort().reverse())
  assert.equal((await h.call('GET', `${P}/members?page=1`, { token: reader })).status, 403, 'API tokens need admin to list members')
})

test('Tokens: page and sort; admins only', async () => {
  for (let i = 0; i < 3; i++) await h.token(['content:read'], { label: `t${i}` })
  const r = await h.call('GET', `${P}/tokens?page=1&pageSize=2&sort=label&order=asc`)
  assert.equal(r.status, 200)
  assert.equal(r.json.tokens.length, 2)
  assert.equal(r.json.total, 4)
  assert.ok(r.json.defaults, 'the rest of the answer is kept')
  assert.deepEqual([(await h.call('GET', `${P}/tokens`)).json.page, (await h.call('GET', `${P}/tokens`)).json.tokens.length], [1, 4], 'every token by default, as a page')
  assert.equal((await h.call('GET', `${P}/tokens?page=1`, { token: reader })).status, 403)
})

test('Webhook deliveries: page with a total; admins only', async () => {
  const hook = await h.call('POST', `${P}/hooks`, { body: { name: 'Site', url: 'https://example.com/hook', events: ['published'], dataset: 'production' } })
  assert.equal(hook.status, 201, hook.text)
  const hid = hook.json.hook?.id ?? hook.json.id
  for (let i = 0; i < 5; i++) h.app.admin.enqueueDelivery({ webhookId: hid, transactionId: `tx${i}`, documentId: `doc${i}`, operation: 'published', body: '{}' })
  assert.equal((await h.call('GET', `${P}/hooks/${hid}/deliveries`)).json.deliveries.length, 5)
  const r = await h.call('GET', `${P}/hooks/${hid}/deliveries?page=2&pageSize=2&sort=document&order=asc`)
  assert.deepEqual(page(r), { page: 2, pageSize: 2, total: 5, pages: 3, sort: 'document', order: 'asc' })
  assert.deepEqual(r.json.deliveries.map((d: any) => d.documentId), ['doc2', 'doc3'])
  assert.equal((await h.call('GET', `${P}/hooks/${hid}/deliveries?page=1`, { token: reader })).status, 403)
})

test('Email log (instance): page with a total; no cursor; instance admins only', async () => {
  const store = emailService(h.app).store
  // TES-597: the setup's tokens sent their creator security notices (account mail): this page counts its own messages only.
  await new Promise((r) => setTimeout(r, 50))
  h.app.admin.db.prepare('DELETE FROM email_messages WHERE project_id IS NULL').run()
  const at = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString()
  for (let i = 0; i < 4; i++) {
    store.insertMessage({ id: `eml_p${i}`, projectId: null, status: 'sent', source: 'account', ref: null, tag: null, idempotencyKey: null, from: 'cms@x.test', replyTo: null, to: [`u${i}@x.test`], originalTo: null,
      subject: `Subject ${i}`, body: null, provider: 'log', providerMessageId: null, attempts: 1, nextAttemptAt: null, leaseUntil: null, error: null, transcript: null, sensitive: false, createdAt: at(i), sentAt: at(i), level: null, organizationId: null } as never)
  }
  const r = await h.call('GET', '/v1/instance/email/messages?page=1&pageSize=3&sort=subject&order=asc')
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.total, 4)
  assert.equal(r.json.pages, 2)
  assert.deepEqual(r.json.messages.map((m: any) => m.subject), ['Subject 0', 'Subject 1', 'Subject 2'])
  assert.ok(r.json.counts, 'the 30-day counts stay')
  const plain = await h.call('GET', '/v1/instance/email/messages')
  assert.deepEqual([plain.json.page, plain.json.pageSize, plain.json.total, plain.json.nextCursor], [1, 50, 4, undefined], 'a page by default; limit and cursor are gone')
  assert.equal((await h.call('GET', '/v1/instance/email/messages?page=1', { cookie: viewer.cookie, csrf: viewer.csrf })).status, 403)
})

test('Releases: page with counts per state; readers need content:read', async () => {
  const api = `/p/${pid}/v1`
  for (const title of ['B', 'A', 'C']) await h.call('POST', `${api}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title, releaseType: 'asap' } }] } })
  const r = await h.call('GET', `${api}/releases/production?state=active&page=1&pageSize=2&sort=title&order=asc`)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.releases.map((x: any) => x.title), ['A', 'B'])
  assert.equal(r.json.total, 3)
  assert.equal(r.json.counts.active, 3)
  assert.equal((await h.call('GET', `${api}/releases/production`)).json.releases.length, 3, 'whole list without paging')
  assert.equal((await h.call('GET', `${api}/releases/production?page=1`, { anonymous: true })).status, 401)
})

test('Tasks, automation runs and snapshots answer the paging fields; bad sorts are 400', async () => {
  const t = await h.call('GET', `${P}/tasks?status=all&page=1&pageSize=10`)
  assert.equal(t.status, 200, t.text)
  assert.equal(t.json.page, 1); assert.equal(typeof t.json.total, 'number'); assert.equal(typeof t.json.open, 'number')
  assert.equal((await h.call('GET', `${P}/tasks?sort=nope`)).status, 400)
  const runs = await h.call('GET', `${P}/automation-runs?page=1&pageSize=5&sort=status`)
  if (runs.status !== 404) { // the automations module may be off on this instance
    assert.equal(runs.status, 200, runs.text)
    assert.deepEqual(page(runs), { page: 1, pageSize: 5, total: 0, pages: 1, sort: 'status', order: 'desc' })
    assert.equal((await h.call('GET', `${P}/automation-runs?page=1`, { token: reader })).status, 403)
  }
  const snaps = await h.call('GET', `${P}/snapshots?page=1&pageSize=5`)
  assert.equal(snaps.status, 200, snaps.text)
  assert.equal(snaps.json.page, 1)
  assert.equal((await h.call('GET', `${P}/snapshots?page=1`, { token: reader })).status, 403)
})

test('Organizations: the admin list, members, projects and tokens page; search with q', async () => {
  const orgs = await h.call('GET', '/v1/organizations?page=1&pageSize=10&sort=name&order=asc')
  assert.equal(orgs.status, 200, orgs.text)
  assert.equal(orgs.json.page, 1)
  assert.ok(orgs.json.total >= 1)
  const oid = orgs.json.organizations[0].id
  const members = await h.call('GET', `/v1/organizations/${oid}/members?page=1&pageSize=2&sort=email&order=asc`)
  assert.equal(members.status, 200, members.text)
  assert.equal(members.json.members.length, 2)
  assert.ok(members.json.total >= 2)
  assert.ok(Array.isArray(members.json.invitations))
  const found = await h.call('GET', `/v1/organizations/${oid}/members?q=m3@&page=1`)
  assert.equal(found.json.total, 1)
  const projects = await h.call('GET', `/v1/organizations/${oid}/projects?page=1&q=secur`)
  assert.equal(projects.json.total, 1)
  const tokens = await h.call('GET', `/v1/organizations/${oid}/tokens?page=1`)
  assert.equal(tokens.status, 200, tokens.text)
  assert.equal(tokens.json.total, 0)
  assert.ok(tokens.json.roles)
  assert.equal((await h.call('GET', `/v1/organizations/${oid}/tokens?page=1`, { cookie: viewer.cookie, csrf: viewer.csrf })).status, 403, 'tokens: administrators only')
})

test('Form submissions: page, counts per status, search, one by id; readers without the private grant are refused', async () => {
  const deploy = await h.call('POST', `${P}/schema/deploy`, { body: { schema: { types: [
    { name: 'note', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'email' }, { name: 'message', type: 'text' }], form: { enabled: true } },
  ] } } })
  assert.equal(deploy.status, 200, deploy.text)
  for (let i = 0; i < 5; i++) {
    const r = await h.call('POST', `/p/${pid}/v1/forms/production/note`, { anonymous: true, body: { email: `n${i}@paging.test`, message: i === 2 ? 'needle' : 'hay' }, headers: { 'x-forwarded-for': `10.9.0.${i + 1}` } })
    assert.ok(r.status < 300, r.text)
  }
  const base = `/p/${pid}/v1/forms/production/note/submissions`
  const r = await h.call('GET', `${base}?page=2&pageSize=2`)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(page(r), { page: 2, pageSize: 2, total: 5, pages: 3, sort: 'received', order: 'desc' })
  assert.equal(r.json.submissions.length, 2)
  assert.equal(r.json.counts.new, 5)
  const found = await h.call('GET', `${base}?page=1&q=needle`)
  assert.equal(found.json.total, 1)
  const one = await h.call('GET', `${base}?id=${found.json.submissions[0]._id}&limit=1`)
  assert.equal(one.json.submissions[0]._id, found.json.submissions[0]._id)
  assert.equal((await h.call('GET', `${base}?page=1`, { token: reader })).status, 403, 'private submissions are refused without the private grant (TES-697: 403 private_type_not_granted)')
})
