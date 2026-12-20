// TES-518, TES-640: the built-in widgets of the instance, organization and project dashboards, and the marketing
// widgets of the seo, seo-insights and geo plugins. Each widget's data provider answers what its card shows, and never
// more than the viewer could read directly: instance widgets are the superadmin's, technical project widgets need
// their permission or module. A widget the viewer may not see answers 403 dashboard_widget_hidden.
import './all-modules.ts' // every optional module on (calendar, analytics, comments, forms)
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { resolve } from 'node:path'

process.env.SEPARE_UPDATE_CHECK = '0' // the Updates widget must not ask the npm registry
const h = await securityHarness({}, { plugins: ['builtin:geo', 'builtin:seo', resolve(import.meta.dirname, '../plugins/seo-insights/index.js')] })
after(() => h.cleanup())
const { app, call, pid } = h
const P = `/v1/dashboards/project/${pid}`
const I = '/v1/dashboards/instance/server'
const oid = app.admin.project(pid)!.organizationId
const O = `/v1/dashboards/organization/${oid}`
const ids = (r: { json: any }) => r.json.widgets.map((w: any) => w.id)
const as = (s: { cookie: string; csrf: string }) => ({ cookie: s.cookie, csrf: s.csrf })
const data = async (path: string, widget: string, who: Record<string, unknown> = {}, settings?: unknown) => {
  const q = settings === undefined ? '' : `?settings=${encodeURIComponent(JSON.stringify(settings))}`
  return call('GET', `${path}/widgets/${widget}/data${q}`, who)
}
const hidden = (r: { status: number; json: any; text: string }) => {
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'dashboard_widget_hidden')
  assert.ok(r.json.error.hint)
}

const editor = await h.member('editor@cat.test', 'editor')
const viewer = await h.member('viewer@cat.test', 'viewer')
const orgAdmin = await h.member('orgadmin@cat.test', 'viewer')

test('setup: posts, a draft of the editor and one of the owner, an organization administrator, an open invitation', async () => {
  const s = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] }] } } })
  assert.ok(s.status < 300, s.text)
  const m = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'post', title: 'Published one' } }, { create: { _id: 'drafts.p2', _type: 'post', title: 'Owner draft' } }] } })
  assert.ok(m.status < 300, m.text)
  const e = await call('POST', `/p/${pid}/v1/data/mutate/production`, { ...as(editor), body: { mutations: [{ create: { _id: 'drafts.e1', _type: 'post', title: 'Editor draft' } }, { create: { _id: 'drafts.p1', _type: 'post', title: 'Published one, edited' } }] } })
  assert.ok(e.status < 300, e.text)
  const a = await call('PATCH', `/v1/organizations/${oid}/members/${orgAdmin.user.id}`, { body: { currentPassword: 'owner-password-1', role: 'administrator' } })
  assert.ok(a.status < 300, a.text)
  const inv = await call('POST', `/v1/organizations/${oid}/members`, { body: { email: 'newcomer@cat.test', role: 'member' } })
  assert.ok(inv.status < 300, inv.text)
})

// ------------------------------------------------------------------------------------------------ instance

test('instance: the checklist, health, backups, disk and storage, and updates', async () => {
  const r = await call('GET', I)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(ids(r), ['server-setup', 'instance-health', 'backups', 'storage', 'updates'])
  assert.ok(r.json.widgets.every((w: any) => w.description.length > 40), 'every widget says what it shows, for people and agents')
})

test('instance: each widget\'s data', async () => {
  const health = await data(I, 'instance-health')
  assert.equal(health.status, 200, health.text)
  assert.equal(typeof health.json.data.ok, 'boolean')
  assert.ok(health.json.data.summary && Array.isArray(health.json.data.problems))
  assert.ok(health.json.data.problems.every((p: any) => p.status === 'warn' || p.status === 'fail'))

  const up = await data(I, 'updates')
  assert.equal(up.status, 200, up.text)
  assert.equal(up.json.data.status, 'off', 'SEPARE_UPDATE_CHECK=0: no request, the running version only')
  assert.ok(up.json.data.current)
  assert.equal(up.json.data.updateAvailable, false)

  const b = await data(I, 'backups')
  assert.equal(b.status, 200, b.text)
  assert.ok('server' in b.json.data && 'projects' in b.json.data)
  assert.equal(typeof b.json.data.server.failingStreak, 'number')

  // TES-661: Disk and storage.
  const st = await data(I, 'storage')
  assert.equal(st.status, 200, st.text)
  assert.equal(st.json.data.database.kind, app.database)
  assert.equal(typeof st.json.data.mediaBytes, 'number')
  assert.ok(st.json.data.data.path)
  assert.equal(typeof st.json.data.organizations, 'number')

  const setup = await data(I, 'server-setup')
  assert.equal(setup.status, 200, setup.text)
  assert.ok(Array.isArray(setup.json.data.items))
})

test('instance widgets are the superadmin\'s: an organization administrator, an editor and a token are refused', async () => {
  for (const who of [as(orgAdmin), as(editor)]) {
    assert.equal((await call('GET', I, who)).status, 403)
    assert.equal((await data(I, 'instance-health', who)).status, 403)
    assert.equal((await data(I, 'backups', who)).status, 403)
    assert.equal((await data(I, 'storage', who)).status, 403)
  }
  const token = await h.token(['content:read', 'admin'])
  assert.equal((await data(I, 'backups', { token })).status, 403)
  assert.equal((await data(I, 'storage', { token })).status, 403)
  assert.equal((await data(I, 'updates', { anonymous: true })).status, 401)
  // TES-823: the server checklist is not an organization widget at all (Server admin › Health has it).
  assert.equal((await data(O, 'server-setup')).status, 404)
})

// ------------------------------------------------------------------------------------------------ organization

test('organization: projects, attention, usage and activity; no server widget', async () => {
  const r = await call('GET', O, as(orgAdmin))
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(ids(r), ['projects', 'attention', 'usage', 'activity'])
  assert.deepEqual(ids(await call('GET', O)), ['projects', 'attention', 'usage', 'activity'])
  const e = await call('GET', O, as(editor))
  assert.deepEqual(ids(e), ['projects', 'attention'], 'an editor reads no project\'s activity, nor the organization\'s usage (TES-820)')
  hidden(await data(O, 'usage', as(editor)))
})

// ------------------------------------------------------------------------------------------------ project

test('project: a website nobody arranged shows the Website template (TES-817), each widget with its category', async () => {
  const r = await call('GET', P)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.dashboard.custom, false)
  assert.deepEqual(r.json.sections.map((s: any) => s.title), ['Today', 'Content', 'Website', 'Team'])
  assert.deepEqual(ids(r).filter((x: string) => !x.includes('.')), ['tasks', 'recently-edited', 'upcoming', 'publish-blockers', 'getting-started', 'content-stats', 'site-status', 'api', 'webhook-deliveries', 'activity', 'health', 'backups'])
  const byId = new Map(r.json.widgets.map((w: any) => [w.id, w]))
  const expect: Record<string, string> = { tasks: 'editorial', api: 'technical', health: 'technical', backups: 'technical', 'webhook-deliveries': 'technical', 'seo.score': 'marketing', 'geo.ai-visibility': 'marketing' }
  for (const [id, category] of Object.entries(expect)) assert.equal((byId.get(id) as any)?.category, category, id)
  // An editor: no analytics, no activity, no project health, backups or webhook deliveries.
  assert.deepEqual(ids(await call('GET', P, as(editor))).filter((x: string) => !x.includes('.')), ['tasks', 'recently-edited', 'upcoming', 'publish-blockers', 'getting-started', 'content-stats', 'site-status'])
})

test('project: Project health and Backups (TES-661) are for project admins', async () => {
  const hh = await data(P, 'health')
  assert.equal(hh.status, 200, hh.text)
  assert.ok(['ok', 'warning', 'error'].includes(hh.json.data.status))
  assert.ok(Array.isArray(hh.json.data.issues))
  const b = await data(P, 'backups')
  assert.equal(b.status, 200, b.text)
  assert.equal(b.json.data.enabled, true)
  assert.equal(typeof b.json.data.snapshots, 'number')
  assert.ok(Array.isArray(b.json.data.schedules))
  for (const w of ['health', 'backups']) {
    hidden(await data(P, w, as(editor)))
    hidden(await data(P, w, as(viewer)))
    hidden(await data(P, w, { token: await h.token(['content:read', 'content:write']) }))
  }
})

test('project: API traffic for another period (the analytics module, analytics:read); Needs you', async () => {
  const a = await data(P, 'api', {}, { period: '24h' })
  assert.equal(a.status, 200, a.text)
  assert.equal(a.json.data.period, '24h')
  assert.equal((await data(P, 'api', {}, { period: 'next_year' })).json.error.code, 'invalid_widget_settings')
  hidden(await data(P, 'api', { token: await h.token(['content:read']) }))
  // TES-879: the widget is the person's Needs you: the Inbox's count and list (a token has no Inbox: hidden).
  const t = await data(P, 'tasks', as(editor))
  assert.equal(t.status, 200, t.text)
  const counts = (await call('GET', `/v1/projects/${pid}/inbox/counts`, as(editor))).json
  assert.equal(t.json.data.needs, counts.needs, 'the same count as the bell')
  assert.equal(t.json.data.items.length, Math.min(counts.needs, 200))
  assert.ok(t.json.data.items.every((x: any) => x.id && x.kind && x.title && typeof x.path === 'string'))
  hidden(await data(P, 'tasks', { token: await h.token(['content:read']) }))
})

test('project: a module that is off hides its widgets', async () => {
  const off = await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { forms: false } } })
  assert.ok(off.status < 300, off.text)
  hidden(await data(P, 'submissions'))
  assert.ok(!ids(await call('GET', P)).includes('submissions'))
  assert.ok((await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { forms: true } } })).status < 300)
  assert.equal((await data(P, 'submissions')).status, 200)
})

// ------------------------------------------------------------------------------------------------ plugin widgets

test('plugins: SEO score and AI visibility where their plugins are on; search insights once it is turned on', async () => {
  const seo = await data(P, 'seo.score', as(viewer))
  assert.equal(seo.status, 200, seo.text)
  assert.ok('averageScore' in seo.json.data && 'byRating' in seo.json.data && Array.isArray(seo.json.data.weakest))
  assert.equal(seo.json.widget.plugin, 'seo')
  const geo = await data(P, 'geo.ai-visibility', as(viewer), { period: '7d' })
  assert.equal(geo.status, 200, geo.text)
  assert.equal(geo.json.data.period, '7d')
  assert.equal(typeof geo.json.data.crawlers.total, 'number')
  assert.equal(typeof geo.json.data.readiness.averageScore, 'number')

  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo-insights': false } } })).status, 200)
  hidden(await data(P, 'seo-insights.search'))
  assert.ok(!ids(await call('GET', P)).includes('seo-insights.search'), 'a plugin that is off: its widget is not there')
  const on = await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { 'seo-insights': true } } })
  assert.equal(on.status, 200, on.text)
  const si = await data(P, 'seo-insights.search', as(editor))
  assert.equal(si.status, 200, si.text)
  assert.equal(si.json.data.connected, false, 'no service account key: not connected, nothing synced')
  assert.equal(si.json.data.synced, false)

  const off = await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { geo: false } } })
  assert.equal(off.status, 200, off.text)
  hidden(await data(P, 'geo.ai-visibility'))
  assert.ok(!ids(await call('GET', P)).includes('geo.ai-visibility'))
  assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { body: { plugins: { geo: true } } })).status, 200)
})

test('plugins: the widgets are in the plugin catalog (provides.dashboardWidgets)', async () => {
  const r = await call('GET', `/v1/projects/${pid}/plugins`)
  const of = (name: string) => r.json.plugins.find((x: any) => x.name === name)?.provides?.dashboardWidgets?.map((w: any) => w.id)
  assert.deepEqual(of('seo'), ['seo.score'])
  assert.deepEqual(of('geo'), ['geo.ai-visibility'])
  assert.deepEqual(of('seo-insights'), ['seo-insights.search'])
})

test('MCP: get_widget_data reads a widget for the person', async () => {
  const secret = (await call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'cat agent', permissions: ['content:read', 'content:write'] } })).json.secret as string
  const r = await call('POST', '/mcp?toolsets=core', { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_widget_data', arguments: { widget: 'recently-edited' } } } })
  const res = r.json.result
  assert.ok(!res.isError, JSON.stringify(r.json))
  const out = JSON.parse(res.content[0].text)
  assert.ok(out.data.documents.some((d: any) => d.id === 'e1'))
  const denied = await call('POST', '/mcp?toolsets=core', { token: secret, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_widget_data', arguments: { widget: 'webhook-deliveries' } } } })
  assert.ok(denied.json.result.isError)
  assert.match(denied.json.result.content[0].text, /dashboard_widget_hidden/)
})

// ------------------------------------------------------------------------------------------------ review of W-N

test('review: Server health runs only the quick checks, never the data integrity scan of every document', async () => {
  let scans = 0
  const orig = app.content.integrityEnvOf
  app.content.integrityEnvOf = function (this: unknown, ...a: unknown[]) { scans++; return (orig as any).apply(this, a) } as typeof orig
  try {
    const r = await data(I, 'instance-health')
    assert.equal(r.status, 200, r.text)
    assert.equal(scans, 0, 'no integrity scan on a dashboard read')
    const { HEALTH_WIDGET_CHECKS } = await import('../src/dashboards/widgets/instance.ts')
    for (const id of ['data_integrity', 'rclone', 'version', 'email_send', 'public_url']) assert.ok(!(HEALTH_WIDGET_CHECKS as readonly string[]).includes(id), id)
  } finally { app.content.integrityEnvOf = orig }
  // The full run (Server admin › Health) still scans: the spy sees it.
  app.content.integrityEnvOf = function (this: unknown, ...a: unknown[]) { scans++; return (orig as any).apply(this, a) } as typeof orig
  try { await call('GET', '/v1/instance/doctor?offline=1&only=data_integrity'); assert.ok(scans > 0, 'the spy works') } finally { app.content.integrityEnvOf = orig }
})

test('review: Updates reads the cached check only; with nothing cached it says so and makes no request', async () => {
  const before = { check: process.env.SEPARE_UPDATE_CHECK, url: process.env.SEPARE_UPDATE_URL }
  delete process.env.SEPARE_UPDATE_CHECK
  process.env.SEPARE_UPDATE_URL = 'http://127.0.0.1:9/never'
  const orig = globalThis.fetch
  let fetched = 0
  globalThis.fetch = (async (...a: Parameters<typeof fetch>) => { fetched++; return orig(...a) }) as typeof fetch
  try {
    const r = await data(I, 'updates')
    assert.equal(r.status, 200, r.text)
    assert.equal(fetched, 0, 'the widget never asks the update source')
    assert.equal(r.json.data.checked, false)
    assert.equal(r.json.data.checkedAt, null)
    assert.equal(r.json.data.message, 'Not checked yet.')
    assert.ok('nextCheckAt' in r.json.data)
  } finally {
    globalThis.fetch = orig
    process.env.SEPARE_UPDATE_CHECK = before.check ?? '0'
    if (before.url === undefined) delete process.env.SEPARE_UPDATE_URL; else process.env.SEPARE_UPDATE_URL = before.url
  }
})

