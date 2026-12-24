// WS-A (TES-252, TES-253, TES-255): analytics alerts (rules, evaluation, cooldown, email and webhook notifications),
// erasing a project's analytics on demand, per-minute route and query statistics, MCP tools and the denial paths.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { analytics } from '../src/analytics/index.ts'
import { normalizeAnalyticsSettings } from '../src/analytics/settings.ts'
import { SEP, addTo, emptyRollup, newBatch } from '../src/analytics/batch.ts'
import { MemoryTransport } from '../src/email/mailer.ts'
import { ANALYTICS_TUNING } from '../src/analytics/settings.ts'
ANALYTICS_TUNING.alertMs = 3_600_000 // the tests evaluate explicitly, with simulated clocks
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const dir = mkdtempSync(join(tmpdir(), 'separe-analytics-ops-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.identity.mailer.configured = new MemoryTransport() // keep the mail in memory
app.setupToken = 'setup-a'
const http = createHttpApp(app)
test.after(() => { analytics(app).close(); rmSync(dir, { recursive: true, force: true }) })

interface Session { cookie: string; csrf: string }
async function call(method: string, path: string, opts: { body?: unknown; token?: string; session?: Session } = {}) {
  const headers: Record<string, string> = { 'user-agent': 'analytics-ops-test/1.0' }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.session) { headers.cookie = opts.session.cookie; headers['x-csrf-token'] = opts.session.csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
async function login(email: string, password: string): Promise<Session> {
  const res = await http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const body = await res.json() as any
  return { cookie: res.headers.get('set-cookie')!.split(';')[0], csrf: body.csrfToken }
}
const mcp = (token: string, name: string, args: Record<string, unknown> = {}) =>
  call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } }).then((r) => r.json.result)
const sent = () => (app.identity.mailer.transport as MemoryTransport).sent

/** Writes request counters for the current minute straight into the rollups (5xx responses are hard to provoke). */
function inject(project: string, rows: { status: number; ms: number; n: number; dataset?: string; grp?: string }[], at = Date.now()) {
  const b = newBatch()
  for (const r of rows) {
    const k = project + SEP + Math.floor(at / 60000) * 60 + SEP + (r.dataset ?? 'production') + SEP + (r.grp ?? 'query') + SEP + 'anonymous'
    let x = b.minute.get(k)
    if (!x) b.minute.set(k, (x = emptyRollup()))
    addTo(x, r.status, r.ms, 100, null, null, r.n)
  }
  analytics(app).store().write(b)
}

/** A webhook created in the store (the HTTP route resolves the host name, and tests stay offline). */
const mkHook = (project: string, name: string) => app.admin.createHook({ projectId: project, datasetId: app.dataset(app.project(project), 'production').id, name, url: 'https://hooks.example.com/separe',
  events: ['published'], filter: null, projection: null, headers: {} }).id

let owner: Session
let pid = ''
let other = ''
let hook = ''
const tokens: Record<string, string> = {}

test('setup: project, tokens, a webhook and an editor', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-a', email: 'owner@a.test', password: 'password1234', projectName: 'Alerts' } })
  assert.equal(s.status, 201)
  pid = s.json.project.id
  owner = await login('owner@a.test', 'password1234')
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { session: owner, body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })).status, 200)
  assert.equal((await call('POST', `/p/${pid}/v1/data/actions/production`, { session: owner, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'One' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }] } })).status, 200)
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { session: owner, body: { name: 'staging', visibility: 'public' } })).status, 201)
  const mk = async (label: string, permissions: string[], extra: Record<string, unknown> = {}) => {
    const r = await call('POST', `/v1/projects/${pid}/tokens`, { session: owner, body: { currentPassword: 'password1234', label, permissions, ...extra } })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    tokens[label] = r.json.secret
  }
  await mk('reader', ['content:read'])
  await mk('analyst', ['analytics:read'])
  await mk('scoped', ['analytics:read'], { datasets: ['staging'] })
  await mk('admin', ['admin'])
  hook = mkHook(pid, 'Ops pager')
  other = (await call('POST', '/v1/projects', { session: owner, body: { name: 'Other' } })).json.project.id
  const editor = app.admin.createUser({ email: 'editor@a.test', name: 'Ed', passwordHash: await hashPassword('password1234'), status: 'active' })
  app.admin.setMember(pid, editor.id, 'editor')
})

test('alert settings: validation with hints, webhook ids of this project only, replaced as a whole', async () => {
  const base = `/v1/projects/${pid}/analytics/settings`
  const bad = async (alerts: unknown, re: RegExp) => {
    const r = await call('PATCH', base, { session: owner, body: { alerts } })
    assert.equal(r.status, 400, JSON.stringify(alerts))
    assert.equal(r.json.error.code, 'invalid_analytics_settings')
    assert.match(r.json.error.message, re)
    assert.ok(r.json.error.hint)
  }
  await bad({ rules: [{ id: 'x', metric: 'cpu', threshold: 1 }] }, /metric must be one of/)
  await bad({ rules: [{ id: 'x', metric: 'error_rate', threshold: 5 }] }, /share for error_rate/)
  await bad({ rules: [{ id: 'x', metric: 'server_errors', threshold: 0.5 }] }, /count for server_errors/)
  await bad({ rules: [{ id: 'x', metric: 'p95', threshold: 100 }, { id: 'x', metric: 'p95', threshold: 200 }] }, /used twice/)
  await bad({ rules: [{ id: 'x', metric: 'p95', threshold: 100, windowMinutes: 5000 }] }, /windowMinutes/)
  await bad({ rules: [{ id: 'x', metric: 'p95', threshold: 100, group: 'everything' }] }, /group must be one of/)
  await bad({ email: ['not-an-address'] }, /not an email address/)
  await bad({ channels: [] }, /Unknown settings.analytics.alerts field/)
  await bad({ webhooks: ['wh_missing'] }, /no webhook wh_missing/)
  // The other project's webhook is not usable here.
  await bad({ webhooks: [mkHook(other, 'Elsewhere')] }, /no webhook/)
  // The project route validates the same shape.
  assert.equal((await call('PATCH', `/v1/projects/${pid}`, { session: owner, body: { settings: { analytics: { alerts: { rules: [{ id: 'x', metric: 'nope', threshold: 1 }] } } } } })).status, 400)
  const ok = await call('PATCH', base, { session: owner, body: { alerts: { rules: [
    { id: 'five-hundreds', metric: 'server_errors', threshold: 3, windowMinutes: 5, cooldownMinutes: 60, label: 'Server errors' },
    { id: 'errors', metric: 'error_rate', threshold: 0.2, minRequests: 10 },
    { id: 'slow', metric: 'p95', threshold: 500, enabled: false },
  ], email: ['ops@a.test', 'ops@a.test', 'dev@a.test'], webhooks: [hook] } } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.equal(ok.json.settings.alerts.rules.length, 3)
  assert.deepEqual(ok.json.settings.alerts.email, ['ops@a.test', 'dev@a.test'], 'deduplicated')
  assert.deepEqual(ok.json.webhooks.map((x: any) => x.name), ['Ops pager'])
  assert.equal(ok.json.instance.alertMs, 3600000)
  // Other settings are untouched by an alerts patch.
  assert.equal(ok.json.settings.sampleRate, 1)
  assert.deepEqual(normalizeAnalyticsSettings({ alerts: null }), { alerts: {} })
})

test('alerts fire once, respect the cooldown, resolve, and notify by email and webhook', async () => {
  const c = analytics(app)
  c.flush()
  const now = Date.now()
  sent().length = 0
  // Healthy traffic: nothing fires; the rules report ok, the disabled one "disabled".
  inject(pid, [{ status: 200, ms: 20, n: 50 }])
  assert.deepEqual(await c.alerts.evaluate(now), [])
  let st = (await call('GET', `/v1/projects/${pid}/analytics/alerts`, { session: owner })).json
  assert.deepEqual(Object.fromEntries(st.rules.map((r: any) => [r.id, r.state])), { 'five-hundreds': 'ok', errors: 'ok', slow: 'disabled' })
  // 5xx above the threshold and an error rate above 20%: both fire, one email per address and rule, one webhook delivery each.
  inject(pid, [{ status: 503, ms: 30, n: 20 }])
  const fired = await c.alerts.evaluate(now + 1000)
  assert.deepEqual(fired.map((e) => [e.rule, e.kind]).sort(), [['errors', 'fired'], ['five-hundreds', 'fired']])
  assert.equal(sent().length, 4)
  const mail = sent().find((m) => m.subject.includes('Server errors'))!
  assert.equal(mail.subject, 'Analytics alert: Server errors · Alerts') // TES-530: one subject style
  assert.match(mail.text, /Server errors \(5xx\) over the last 5 min: 20 \(threshold 3\)/)
  assert.match(mail.text, new RegExp(`http://cms.test/admin/p/${pid}/production/analytics/settings/alerts`))
  assert.equal(mail.tag, 'analytics.alert')
  const deliveries = app.admin.deliveries(hook)
  assert.equal(deliveries.length, 2)
  assert.ok(deliveries.every((d) => d.operation === 'alert.fired'))
  const due = app.admin.dueDeliveries().find((d: any) => d.webhook_id === hook)!
  assert.equal(JSON.parse(due.body).alert.rule.length > 0, true)
  // Still breached: no new event, no new notification.
  assert.deepEqual(await c.alerts.evaluate(now + 2000), [])
  assert.equal(sent().length, 4)
  st = (await call('GET', `/v1/projects/${pid}/analytics/alerts`, { session: owner })).json
  assert.equal(st.rules.find((r: any) => r.id === 'five-hundreds').state, 'firing')
  assert.equal(st.rules.find((r: any) => r.id === 'five-hundreds').value, 20)
  assert.equal(st.firing.length, 2)
  assert.equal(st.items.length, 2)
  assert.deepEqual(st.items[0].notified, { email: 2, emailFailed: 0, webhooks: 1 })
  assert.deepEqual(st.channels.webhooks, [{ id: hook, name: 'Ops pager', enabled: true }])
  // Ten minutes later the window is clean: both resolve and the resolution is sent.
  const later = now + 10 * 60_000
  const resolved = await c.alerts.evaluate(later)
  assert.deepEqual(resolved.map((e) => e.kind), ['resolved', 'resolved'])
  assert.equal(sent().length, 8)
  assert.ok(sent().slice(4).every((m) => m.subject.startsWith('Analytics alert resolved: ')))
  // Breached again within the cooldown: the alert fires (recorded) but nothing is sent.
  inject(pid, [{ status: 500, ms: 30, n: 5 }], later)
  const again = await c.alerts.evaluate(later + 1000)
  assert.ok(again.some((e) => e.rule === 'five-hundreds' && e.kind === 'fired'))
  assert.equal(sent().length, 8)
  const ev = (await call('GET', `/v1/projects/${pid}/analytics/alerts`, { session: owner })).json.items.find((e: any) => e.rule === 'five-hundreds' && e.kind === 'fired')
  assert.deepEqual(ev.notified, { suppressed: 'cooldown' })
  // The overview shows firing alerts and the recent events.
  const ov = (await call('GET', `/v1/projects/${pid}/analytics/overview?range=1h`, { session: owner })).json
  assert.ok(ov.alerts.firing.some((a: any) => a.id === 'five-hundreds'))
  assert.ok(ov.alerts.recent.length >= 1)
  // Instance view (instance admins): firing alerts across projects with names.
  const inst = (await call('GET', '/v1/instance/analytics/alerts', { session: owner })).json
  assert.ok(inst.firing.some((a: any) => a.project === pid && a.projectName === 'Alerts'))
  assert.ok(inst.items.every((e: any) => 'projectName' in e))
  // A suppressed firing resolves quietly.
  await c.alerts.evaluate(later + 20 * 60_000)
  assert.equal(sent().length, 8)
})

test('p95 and minRequests: quiet windows never fire', async () => {
  const c = analytics(app)
  await call('PATCH', `/v1/projects/${other}/analytics/settings`, { session: owner, body: { alerts: { rules: [{ id: 'slow', metric: 'p95', threshold: 200, minRequests: 30, windowMinutes: 1 }], email: ['ops@a.test'] } } })
  // An empty future minute of its own, 5 s into the minute: evaluating at t + 2 s must not cross into the next minute bucket.
  const t = Math.floor((Date.now() + 3 * 3600_000) / 60_000) * 60_000 + 5_000
  inject(other, [{ status: 200, ms: 900, n: 10 }], t)
  assert.equal(await c.alerts.measure(other, { id: 'slow', metric: 'p95', threshold: 200, minRequests: 30, windowMinutes: 1 }, t + 1000), null)
  assert.deepEqual((await c.alerts.evaluate(t + 1000)).filter((e) => e.project === other), [])
  inject(other, [{ status: 200, ms: 900, n: 30 }], t)
  const fired = (await c.alerts.evaluate(t + 2000)).filter((e) => e.project === other)
  assert.equal(fired.length, 1)
  assert.ok(fired[0].value! >= 800)
  // Removing the rules drops their state.
  await call('PATCH', `/v1/projects/${other}/analytics/settings`, { session: owner, body: { alerts: null } })
  await c.alerts.evaluate(t + 3000)
  assert.equal((await c.store().alertStates(other)).length, 0)
})

test('test notifications: admin only, need a channel', async () => {
  const base = `/v1/projects/${pid}/analytics/alerts/test`
  sent().length = 0
  const r = await call('POST', base, { session: owner, body: {} })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.deepEqual(r.json.email.map((x: any) => x.ok), [true, true])
  assert.deepEqual(r.json.webhooks, [{ id: hook, queued: true }])
  assert.equal(sent()[0].subject, 'Test analytics alert · Alerts')
  assert.equal(app.admin.deliveries(hook)[0].operation, 'alert.test')
  assert.equal((await call('POST', base, { token: tokens.analyst, body: {} })).status, 403)
  const none = await call('POST', `/v1/projects/${other}/analytics/alerts/test`, { session: owner, body: {} })
  assert.equal(none.status, 400)
  assert.equal(none.json.error.code, 'no_alert_channels')
})

test('alerts: denials and dataset scopes', async () => {
  const base = `/v1/projects/${pid}/analytics/alerts`
  assert.equal((await call('GET', base)).status, 401)
  assert.equal((await call('GET', base, { token: tokens.reader })).status, 403)
  const editor = await login('editor@a.test', 'password1234')
  assert.equal((await call('GET', base, { session: editor })).status, 403)
  assert.equal((await call('GET', base, { token: tokens.analyst })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/analytics/settings`, { token: tokens.analyst, body: { alerts: null } })).status, 403)
  // Dataset-scoped readers see only rules limited to their datasets, and no channels.
  const scoped = (await call('GET', base, { token: tokens.scoped })).json
  assert.deepEqual(scoped.rules, [])
  assert.equal(scoped.channels, null)
  assert.ok(scoped.items.every((e: any) => e.rule === 'never'))
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/overview`, { token: tokens.scoped })).json.alerts.firing.length, 0)
  // The settings show them the same: no other rules, no alert addresses, no webhooks.
  const full = (await call('GET', `/v1/projects/${pid}/analytics/settings`, { token: tokens.analyst })).json
  assert.ok(full.settings.alerts.rules.length > 0 && full.settings.alerts.email.length > 0, JSON.stringify(full.settings.alerts))
  const st = (await call('GET', `/v1/projects/${pid}/analytics/settings`, { token: tokens.scoped })).json
  assert.deepEqual(st.settings.alerts, { rules: [], email: [], webhooks: [] })
  assert.deepEqual(st.stored.alerts?.email ?? [], [])
  assert.deepEqual(st.webhooks, [])
  // Instance alerts: instance admins only.
  assert.equal((await call('GET', '/v1/instance/analytics/alerts', { session: editor })).status, 403)
  assert.equal((await call('GET', '/v1/instance/analytics/alerts', { token: tokens.admin })).status, 403) // TES-749: a valid credential, not enough
})

test('per-minute route and query statistics for ranges up to 6 hours (TES-255)', async () => {
  const c = analytics(app)
  const q = encodeURIComponent('*[_type == "post"]{title}')
  for (let i = 0; i < 3; i++) await call('GET', `/p/${pid}/v1/data/query/production?query=${q}`)
  c.flush()
  const minuteRows = (c.store().db.prepare('SELECT count(*) c FROM route_minute WHERE project = ?').get(pid) as any).c
  assert.ok(minuteRows >= 1)
  const short = (await call('GET', `/v1/projects/${pid}/analytics/routes?range=1h`, { session: owner })).json
  assert.equal(short.range.resolution, 'minute')
  assert.ok(short.items.some((r: any) => r.route === '/p/:pid/:ver/data/query/:dataset' && r.requests >= 3))
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/routes?range=24h`, { session: owner })).json.range.resolution, 'hour')
  const qs = (await call('GET', `/v1/projects/${pid}/analytics/queries?range=15m`, { session: owner })).json
  assert.equal(qs.range.resolution, 'minute')
  const fp = qs.items[0].fingerprint
  assert.ok(qs.items[0].count >= 3)
  const detail = (await call('GET', `/v1/projects/${pid}/analytics/queries/${fp}?range=1h`, { session: owner })).json
  assert.equal(detail.range.resolution, 'minute')
  assert.equal(detail.range.interval, 60)
  assert.ok(detail.series.length >= 60 && detail.series.length <= 61, String(detail.series.length))
  assert.equal(detail.series.reduce((a: number, x: any) => a + x.count, 0), qs.items[0].count)
  const day = (await call('GET', `/v1/projects/${pid}/analytics/queries/${fp}?range=24h`, { session: owner })).json
  assert.equal(day.range.interval, 3600)
  const ov = (await call('GET', `/v1/projects/${pid}/analytics/overview?range=6h`, { session: owner })).json
  assert.equal(ov.range.statsResolution, 'minute')
  // Hour and minute tables count the same requests (over the current hour).
  const hourStart = { from: Math.floor(Date.now() / 3600_000) * 3600_000, to: Date.now() + 1000 }
  const pick = async (t: 'hour' | 'minute') => (await c.store().routes({ project: pid, scope: null }, hourStart, t)).find((r) => r.route === '/p/:pid/:ver/data/query/:dataset')?.requests
  assert.equal(await pick('minute'), await pick('hour'))
  // Minute statistics are kept for ANALYTICS_TUNING.minuteStatsHours (48).
  c.store().db.prepare('INSERT INTO route_minute VALUES (?,?,?,?,?,?,1,0,0,1,1,1,0,0,?)').run(pid, Math.floor(Date.now() / 1000) - 50 * 3600, 'production', 'GET', '/old', 'other', '{}')
  await c.compact()
  assert.equal((c.store().db.prepare("SELECT count(*) c FROM route_minute WHERE route = '/old'").get() as any).c, 0)
})

test('erase a project\'s analytics: dry run, typed confirmation, audit, other projects untouched (TES-252)', async () => {
  const c = analytics(app)
  inject(other, [{ status: 200, ms: 5, n: 7 }])
  await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_type == "post"][0]')}`)
  const base = `/v1/projects/${pid}/analytics`
  // Denials first.
  assert.equal((await call('DELETE', `${base}?confirm=${pid}`)).status, 401)
  assert.equal((await call('DELETE', `${base}?confirm=${pid}`, { token: tokens.analyst })).status, 403)
  const editor = await login('editor@a.test', 'password1234')
  assert.equal((await call('DELETE', `${base}?confirm=${pid}`, { session: editor })).status, 403)
  // Dry run counts, including buffered requests (flushed first).
  const dry = await call('DELETE', `${base}?dryRun=1`, { session: owner })
  assert.equal(dry.status, 200)
  assert.equal(dry.json.dryRun, true)
  assert.ok(dry.json.rows.requests >= 1 && dry.json.rows.alert_events >= 1 && dry.json.total > 0)
  const missing = await call('DELETE', base, { session: owner })
  assert.equal(missing.status, 400)
  assert.equal(missing.json.error.code, 'confirmation_required')
  assert.match(missing.json.error.hint, new RegExp(`confirm=${pid}`))
  assert.equal((await call('DELETE', `${base}?confirm=${other}`, { session: owner })).status, 400)
  const otherBefore = await c.store().sizes(other)
  const r = await call('DELETE', `${base}?confirm=${pid}`, { session: owner })
  assert.equal(r.status, 200)
  assert.equal(r.json.erased, true)
  const after = await c.store().sizes(pid)
  assert.ok(Object.values(after.rows).every((n) => n === 0), JSON.stringify(after.rows))
  assert.equal((await c.store().alertStates(pid)).length, 0)
  assert.deepEqual(await c.store().sizes(other), otherBefore)
  // Settings and alert rules are kept.
  assert.equal((await call('GET', `${base}/settings`, { session: owner })).json.settings.alerts.rules.length, 3)
  const audit = await call('GET', `/v1/projects/${pid}/activity?action=analytics.erased`, { session: owner })
  assert.equal(audit.status, 200, JSON.stringify(audit.json))
  const entries = audit.json.events as any[]
  const entry = entries.find((e) => e.action === 'analytics.erased')
  assert.ok(entry, JSON.stringify(audit.json).slice(0, 300))
  assert.equal(entry.details.total, r.json.total)
})

test('MCP: alert and settings tools are annotated and admin-gated; the erase (call_api) is Studio only', async () => {
  const list = async (token: string) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as any[]
  const admin = await list(tokens.admin)
  const byName = (n: string) => admin.find((t) => t.name === n)
  for (const n of ['list_analytics_alerts']) assert.equal(byName(n).annotations.readOnlyHint, true, n)
  assert.equal(byName('update_settings').annotations.readOnlyHint, false) // analytics settings: update_settings { section: "analytics" }
  assert.equal(byName('update_settings').annotations.idempotentHint, true)
  // analytics:read only: the read tools, none of the admin ones.
  const analyst = (await list(tokens.analyst)).map((t) => t.name)
  assert.ok(analyst.includes('list_analytics_alerts') && analyst.includes('get_settings'))
  assert.ok(!analyst.includes('analytics_configure') && !analyst.includes('delete_analytics') && !analyst.includes('test_analytics_alert'))
  // Configure over MCP, then read the alerts.
  const conf = await mcp(tokens.admin, 'update_settings', { section: 'analytics', value: { alerts: { rules: [{ id: 'mcp-5xx', metric: 'server_errors', threshold: 1 }], email: ['ops@a.test'] } } })
  assert.equal(conf.isError, false, JSON.stringify(conf))
  assert.deepEqual(conf.structuredContent.settings.alerts.rules.map((r: any) => r.id), ['mcp-5xx'])
  const bad = await mcp(tokens.admin, 'update_settings', { section: 'analytics', value: { alerts: { rules: [{ id: 'x', metric: 'cpu', threshold: 1 }] } } })
  assert.equal(bad.isError, true)
  const alerts = await mcp(tokens.analyst, 'list_analytics_alerts', { range: '24h' })
  assert.equal(alerts.isError, false)
  assert.deepEqual(alerts.structuredContent.rules.map((r: any) => r.id), ['mcp-5xx'])
  // Erase (call_api DELETE …/analytics) is Studio only (TES-856): every agent call, the dry run too, gets studio_only
  // with the Studio address and erases nothing; a person erases in the Studio (the test above).
  const erase = (token: string, more: Record<string, unknown>) => mcp(token, 'call_api', { method: 'DELETE', path: `/v1/projects/${pid}/analytics`, ...more })
  inject(pid, [{ status: 200, ms: 5, n: 4 }])
  const rowsBefore = (await analytics(app).store().sizes(pid)).rows
  for (const more of [{ query: { confirm: pid } }, { dryRun: true }, { query: { confirm: pid }, confirm: true }]) {
    const refused = await erase(tokens.admin, more)
    assert.equal(refused.isError, true, JSON.stringify(refused))
    assert.equal(refused.structuredContent.error.code, 'studio_only', JSON.stringify(refused))
    assert.match(refused.structuredContent.error.details.url, new RegExp(`/admin/p/${pid}/production/analytics/settings$`))
  }
  assert.deepEqual((await analytics(app).store().sizes(pid)).rows, rowsBefore, 'nothing erased')
  const denied = await erase(tokens.analyst, { query: { confirm: pid }, confirm: true })
  assert.equal(denied.isError, true)
})
