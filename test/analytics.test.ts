// WS-N (TES-250..259): analytics: recording middleware, rollups, query fingerprints, MCP usage, privacy settings,
// API (project and instance), exports, MCP tools, retention, and the denial paths.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { analytics } from '../src/analytics/index.ts'
import { fingerprint, normalize } from '../src/analytics/fingerprint.ts'
import { groupOf } from '../src/analytics/collector.ts'
import { privateIp } from '../src/lib/ip-privacy.ts'
import { normalizeAnalyticsSettings } from '../src/analytics/settings.ts'
import { quantiles, add } from '../src/analytics/hist.ts'
import { parseRange } from '../src/analytics/report.ts'
import { generateDemoHistory } from '../src/analytics/demo.ts'
import { AnalyticsStore } from '../src/analytics/sqlite/store.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

process.env.SEPARE_TRUSTED_PROXIES = 'loopback'
const dir = mkdtempSync(join(tmpdir(), 'separe-analytics-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-n'
const http = createHttpApp(app)
test.after(() => { analytics(app).close(); rmSync(dir, { recursive: true, force: true }) })

interface Session { cookie: string; csrf: string }
async function call(method: string, path: string, opts: { body?: unknown; token?: string; session?: Session; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { 'x-forwarded-for': '203.0.113.77', 'user-agent': 'analytics-test/1.0', ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.session) { headers.cookie = opts.session.cookie; headers['x-csrf-token'] = opts.session.csrf }
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined })
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, text, headers: res.headers }
}
async function login(email: string, password: string): Promise<Session> {
  const res = await http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const body = await res.json() as any
  return { cookie: res.headers.get('set-cookie')!.split(';')[0], csrf: body.csrfToken }
}
const flush = () => analytics(app).flush()

let owner: Session
let pid = ''
let other = ''
const tokens: Record<string, string> = {}
const tokenIds: Record<string, string> = {}

test('setup: project, content, tokens and users', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-n', email: 'owner@n.test', password: 'password1234', projectName: 'Analytics' } })
  assert.equal(s.status, 201)
  pid = s.json.project.id
  owner = await login('owner@n.test', 'password1234')
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { session: owner, body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] }] } } })).status, 200)
  for (const [i, slug] of ['a', 'b', 'c'].entries()) {
    const r = await call('POST', `/p/${pid}/v1/data/actions/production`, { session: owner, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: `p${i}`, attributes: { _type: 'post', title: `Post ${slug}`, slug: { current: slug } } }, { actionType: 'sanity.action.document.publish', publishedId: `p${i}` }] } })
    assert.equal(r.status, 200, JSON.stringify(r.json))
  }
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { session: owner, body: { name: 'staging', visibility: 'public' } })).status, 201)
  const mk = async (label: string, permissions: string[], extra: Record<string, unknown> = {}) => {
    const r = await call('POST', `/v1/projects/${pid}/tokens`, { session: owner, body: { currentPassword: 'password1234', label, permissions, ...extra } })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    tokens[label] = r.json.secret; tokenIds[label] = r.json.token.id
  }
  await mk('reader', ['content:read'])
  await mk('agent', ['content:read', 'content:write'])
  await mk('analyst', ['analytics:read'])
  await mk('scoped-analyst', ['analytics:read'], { datasets: ['staging'] })
  await mk('admin', ['admin'])
  const p2 = await call('POST', '/v1/projects', { session: owner, body: { name: 'Other' } })
  other = p2.json.project.id
  const editor = app.admin.createUser({ email: 'editor@n.test', name: 'Ed', passwordHash: await hashPassword('password1234'), status: 'active' })
  app.admin.setMember(pid, editor.id, 'editor')
  const viewer = app.admin.createUser({ email: 'outsider@n.test', name: 'Out', passwordHash: await hashPassword('password1234'), status: 'active' })
  app.admin.setMember(other, viewer.id, 'admin')
})

test('requests are recorded with route templates, actor, cache status and a truncated IP', async () => {
  flush()
  const q = (slug: string) => `/p/${pid}/v1/data/query/production?query=${encodeURIComponent(`*[_type == "post" && slug.current == "${slug}"][0]{title}`)}`
  for (const slug of ['a', 'b', 'c', 'a']) assert.equal((await call('GET', q(slug))).status, 200)
  assert.equal((await call('GET', q('a'), { token: tokens.reader })).status, 200)
  assert.equal((await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[')}`)).status, 400)
  assert.equal((await call('GET', `/p/${pid}/v1/data/doc/production/p0,p1`)).status, 200)
  assert.equal((await call('GET', '/wp-login.php')).status, 404)
  const mcp = await call('POST', '/mcp?toolsets=all', { token: tokens.agent, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'query', arguments: { query: 'count(*[_type == "post"])' } } } })
  assert.equal(mcp.status, 200)
  // A tool the token may not use: denied by permissions (outcome "denied").
  const denied = await call('POST', '/mcp?toolsets=all', { token: tokens.agent, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'publish', arguments: { ids: ['p0'] } } } })
  assert.equal(denied.json.result.isError, true)
  flush()
  const log = await call('GET', `/v1/projects/${pid}/analytics/requests?pageSize=50`, { session: owner })
  assert.equal(log.status, 200)
  const rows = log.json.items as any[]
  const queryRows = rows.filter((r) => r.route === '/p/:pid/:ver/data/query/:dataset')
  assert.equal(queryRows.length, 6)
  assert.ok(rows.every((r) => !r.route.includes('slug') && !r.route.includes('?')), 'route templates only, never raw paths')
  const anon = queryRows.find((r) => r.actorKind === 'anonymous' && r.status === 200)!
  assert.equal(anon.ip, '203.0.113.0')
  assert.equal(anon.dataset, 'production')
  assert.equal(anon.group, 'query')
  assert.equal(anon.userAgent, 'analytics-test/1.0')
  assert.equal(anon.params, null)
  assert.ok(['hit', 'miss'].includes(anon.cache))
  assert.ok(queryRows.some((r) => r.cache === 'hit'), JSON.stringify(queryRows.map((r) => [r.cache, r.status, r.actorKind])))
  const tok = queryRows.find((r) => r.actorKind === 'token')!
  assert.equal(tok.actor, tokenIds.reader)
  assert.equal(tok.actorLabel, 'reader')
  assert.equal(queryRows.find((r) => r.status === 400)!.error, 'query_parse_error')
  const m = rows.find((r) => r.route === '/mcp' && r.tool === 'query')!
  assert.equal(m.actorKind, 'agent')
  assert.equal(m.project, pid)
  // Unknown paths are instance traffic, recorded as "(unmatched)" without the path.
  const inst = await call('GET', '/v1/instance/analytics/requests?project=-&status=404', { session: owner })
  assert.ok(inst.json.items.some((r: any) => r.route === '(unmatched)' && r.project === ''))
  // Analytics reads are not recorded (the live log would record itself).
  assert.ok(!rows.some((r) => r.route.includes('/analytics')))
})

test('query fingerprints group literal variants and keep their actors', async () => {
  const r = await call('GET', `/v1/projects/${pid}/analytics/queries?range=1h`, { session: owner })
  assert.equal(r.status, 200)
  const q = r.json.items.find((x: any) => x.text === '*[_type == "post" && slug.current == ?][?]{title}')
  assert.ok(q, JSON.stringify(r.json.items.map((x: any) => x.text)))
  assert.equal(q.count, 5)
  assert.equal(q.cacheHits + q.cacheMisses, 5)
  assert.ok(q.p95 >= 0 && q.avgMs >= 0)
  assert.equal(q.actors, 2)
  const failed = r.json.items.find((x: any) => x.errors > 0)
  assert.ok(failed, 'parse errors are counted per fingerprint')
  const d = await call('GET', `/v1/projects/${pid}/analytics/queries/${q.fingerprint}?range=24h`, { session: owner })
  assert.equal(d.status, 200)
  assert.deepEqual(d.json.actors.map((c: any) => c.actorKind).sort(), ['anonymous', 'token'])
  assert.ok(d.json.series.reduce((a: number, p: any) => a + p.count, 0) === 5)
  assert.ok(d.json.recent.length >= 1)
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/queries/0000000000000000`, { session: owner })).status, 404)
  const sorted = await call('GET', `/v1/projects/${pid}/analytics/queries?sort=expensive`, { session: owner })
  assert.equal(sorted.status, 200)
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/queries?sort=nope`, { session: owner })).json.error.code, 'bad_request')
})

test('overview, timeseries, routes and agents', async () => {
  const o = await call('GET', `/v1/projects/${pid}/analytics/overview?range=1h`, { session: owner })
  assert.equal(o.status, 200)
  assert.ok(o.json.totals.requests >= 10)
  assert.ok(o.json.totals.s4 >= 1)
  assert.ok(o.json.groups.some((g: any) => g.key === 'query'), JSON.stringify(o.json.groups))
  assert.ok(o.json.actorKinds.some((g: any) => g.key === 'anonymous'))
  assert.equal(o.json.range.resolution, 'minute')
  assert.ok(Array.isArray(o.json.insights))
  assert.ok(o.json.queries.top.length >= 1)
  const ts = await call('GET', `/v1/projects/${pid}/analytics/timeseries?range=1h`, { session: owner })
  assert.ok(ts.json.points.length >= 60 && ts.json.points.length <= 61) // aligned to whole minutes
  assert.ok(ts.json.points.reduce((a: number, p: any) => a + p.requests, 0) >= 10)
  const routes = await call('GET', `/v1/projects/${pid}/analytics/routes?range=1h&sort=p95`, { session: owner })
  assert.ok(routes.json.items.some((r: any) => r.route === '/p/:pid/:ver/data/query/:dataset' && r.method === 'GET' && r.requests === 6))
  const ag = await call('GET', `/v1/projects/${pid}/analytics/agents?range=1h`, { session: owner })
  assert.equal(ag.json.totals.calls, 2)
  assert.equal(ag.json.totals.denied, 1)
  assert.deepEqual(ag.json.tools.map((t: any) => t.tool).sort(), ['publish', 'query'])
  assert.equal(ag.json.credentials[0].label, 'agent')
  // Filters: group and actorKind narrow the rollups; dataset narrows too.
  const g = await call('GET', `/v1/projects/${pid}/analytics/overview?range=1h&group=query&actorKind=anonymous`, { session: owner })
  assert.equal(g.json.totals.requests, 5)
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/overview?range=2w`, { session: owner })).status, 400)
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/overview?group=bogus`, { session: owner })).status, 400)
})

test('exports: CSV and NDJSON', async () => {
  const csv = await call('GET', `/v1/projects/${pid}/analytics/export?view=requests&format=csv`, { session: owner })
  assert.equal(csv.status, 200)
  assert.match(csv.headers.get('content-type')!, /text\/csv/)
  assert.match(csv.text.split('\r\n')[0], /^id,time,project,dataset,method,route/)
  const nd = await call('GET', `/v1/projects/${pid}/analytics/export?view=queries&format=ndjson&range=1h`, { session: owner })
  assert.match(nd.headers.get('content-type')!, /ndjson/)
  assert.ok(nd.text.trim().split('\n').every((l) => JSON.parse(l).fingerprint))
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/export?view=routes&format=xml`, { session: owner })).status, 400)
})

test('denials: anonymous, tokens without analytics:read, editors, other projects, dataset scopes, instance views', async () => {
  const base = `/v1/projects/${pid}/analytics`
  assert.equal((await call('GET', `${base}/overview`)).status, 401)
  assert.equal((await call('GET', `${base}/requests`, { token: tokens.reader })).status, 403)
  assert.equal((await call('GET', `${base}/queries`, { token: tokens.agent })).json.error.details.required, 'analytics:read')
  const editor = await login('editor@n.test', 'password1234')
  assert.equal((await call('GET', `${base}/overview`, { session: editor })).status, 403)
  const outsider = await login('outsider@n.test', 'password1234')
  assert.equal((await call('GET', `${base}/overview`, { session: outsider })).status, 404) // TES-902: a member of the organization outside the project: as for an unknown project
  // A token of this project cannot read another project's analytics.
  assert.equal((await call('GET', `/v1/projects/${other}/analytics/overview`, { token: tokens.analyst })).status, 404) // TES-743: as for an unknown project
  // analytics:read works; dataset-scoped readers only see their datasets.
  assert.equal((await call('GET', `${base}/overview`, { token: tokens.analyst })).status, 200)
  const scoped = await call('GET', `${base}/requests`, { token: tokens['scoped-analyst'] })
  assert.equal(scoped.status, 200)
  assert.ok(scoped.json.items.every((r: any) => r.dataset === 'staging'))
  assert.equal((await call('GET', `${base}/overview?dataset=production`, { token: tokens['scoped-analyst'] })).status, 403)
  assert.equal((await call('GET', `${base}/overview`, { token: tokens['scoped-analyst'] })).json.totals.requests, 0)
  // Instance views: instance admins only (project admins and tokens are refused).
  assert.equal((await call('GET', '/v1/instance/analytics/overview', { session: outsider })).status, 403)
  assert.equal((await call('GET', '/v1/instance/analytics/overview', { token: tokens.admin })).status, 403) // TES-749
  const inst = await call('GET', '/v1/instance/analytics/overview?range=1h', { session: owner })
  assert.equal(inst.status, 200)
  assert.ok(inst.json.projects.some((p: any) => p.key === pid && p.name === 'Analytics'))
  // Settings: readers may read, only admins change them.
  assert.equal((await call('GET', `${base}/settings`, { token: tokens.analyst })).status, 200)
  assert.equal((await call('PATCH', `${base}/settings`, { token: tokens.analyst, body: { sampleRate: 0.5 } })).status, 403)
  assert.equal((await call('GET', `${base}/settings`, { token: tokens.reader })).status, 403)
})

test('settings: validation, sampling, IP modes, parameter logging and the off switch', async () => {
  const base = `/v1/projects/${pid}/analytics/settings`
  const bad = await call('PATCH', base, { session: owner, body: { sampleRate: 2 } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'invalid_analytics_settings')
  assert.ok(bad.json.error.hint)
  // TES-823: the request log keeps addresses as the client details policy says; ip here is refused with where it went.
  const ipHere = await call('PATCH', base, { session: owner, body: { ip: 'hash' } })
  assert.equal(ipHere.status, 400)
  assert.match(ipHere.json.error.hint, /client-details/)
  assert.equal((await call('PATCH', `/v1/projects/${pid}`, { session: owner, body: { settings: { analytics: { retentionDays: 365 } } } })).status, 400)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/client-details`, { session: owner, body: { ip: 'hashed' } })).status, 200)
  const ok = await call('PATCH', base, { session: owner, body: { logParams: true } })
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.json.ip, { mode: 'hashed', follows: 'client_details' })
  assert.equal(ok.json.settings.sampleRate, 1)
  flush()
  const q = `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_type == "post" && slug.current == $s][0]')}&%24s=%22b%22`
  await call('GET', q)
  flush()
  const [row] = (await call('GET', `/v1/projects/${pid}/analytics/requests?pageSize=1`, { session: owner })).json.items
  assert.match(row.ip, /^h:[\w-]{12}$/)
  assert.deepEqual(row.params, { s: 'b' })
  // sampleRate 0: nothing in the raw log, but the rollups still count the request.
  await call('PATCH', `/v1/projects/${pid}/client-details`, { session: owner, body: { ip: 'none' } })
  await call('PATCH', base, { session: owner, body: { sampleRate: 0, logParams: false } })
  const before = (await call('GET', `/v1/projects/${pid}/analytics/overview?range=1h`, { session: owner })).json.totals.requests
  const lastId = row.id
  await call('GET', q)
  flush()
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/requests?after=${lastId}`, { session: owner })).json.items.length, 0)
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/overview?range=1h`, { session: owner })).json.totals.requests, before + 1)
  // Off: nothing is recorded for the project.
  await call('PATCH', base, { session: owner, body: { enabled: false } })
  await call('GET', q)
  flush()
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/overview?range=1h`, { session: owner })).json.totals.requests, before + 1)
  await call('PATCH', `/v1/projects/${pid}/client-details`, { session: owner, body: { ip: null } })
  await call('PATCH', base, { session: owner, body: { enabled: true, sampleRate: 1 } })
  const s = await call('GET', base, { session: owner })
  assert.deepEqual(s.json.stored, { logParams: false, sampleRate: 1, enabled: true })
  assert.equal(s.json.ip.mode, 'truncated')
  assert.ok(s.json.storage.rows.requests > 0)
})

test('MCP tools: listed for analytics:read, read-only annotations, in the analytics policy group', async () => {
  const list = async (token: string) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as any[]
  const analyst = await list(tokens.admin)
  const ov = analyst.find((t) => t.name === 'get_analytics_overview')
  assert.ok(ov)
  assert.equal(ov.annotations.readOnlyHint, true)
  assert.equal(ov.annotations.destructiveHint, false)
  assert.match(ov.description, /why is my site slow/)
  assert.ok(analyst.some((t) => t.name === 'list_analytics_queries') && analyst.some((t) => t.name === 'list_analytics_requests'))
  assert.ok(!(await list(tokens.reader)).some((t) => t.name.startsWith('analytics_')), 'hidden without analytics:read')
  const r = await call('POST', '/mcp?toolsets=all', { token: tokens.admin, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_analytics_queries', arguments: { range: '1h', sort: 'slowest' } } } })
  assert.equal(r.json.result.isError, false, JSON.stringify(r.json.result))
  assert.ok(r.json.result.structuredContent.items.length >= 1)
  const reqs = await call('POST', '/mcp?toolsets=all', { token: tokens.admin, body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_analytics_requests', arguments: { filters: { status: '4xx' }, pageSize: 5 } } } })
  assert.ok(reqs.json.result.structuredContent.items.length && reqs.json.result.structuredContent.items.every((x: any) => x.status >= 400 && x.status < 500))
  // SIZE-8: the overview is a summary by default (three rows per top list); detail: true returns every row.
  const ovCall = async (args: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=all', { token: tokens.admin, body: { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_analytics_overview', arguments: args } } })).json.result
  const sum = await ovCall({ range: '1h' })
  const det = await ovCall({ range: '1h', detail: true })
  assert.equal(sum.isError, false, JSON.stringify(sum))
  for (const k of Object.keys(sum.structuredContent.routes ?? {})) assert.ok(sum.structuredContent.routes[k].length <= 3, k)
  assert.ok(JSON.stringify(det.structuredContent).length >= JSON.stringify(sum.structuredContent).length)
  const denied = await call('POST', '/mcp?toolsets=all', { token: tokens.reader, body: { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_analytics_overview', arguments: {} } } })
  assert.equal(denied.json.result.isError, true)
  // Agent policies can name the group.
  const groups = await call('GET', '/v1/agent/tool-groups', { session: owner })
  assert.ok(JSON.stringify(groups.json).includes('"analytics"'))
})

test('retention and compaction; deleted projects lose their data', async () => {
  const c = analytics(app)
  const store = c.store()
  const old = Date.now() - 10 * 86400_000
  store.write({ ...emptyBatch(), raw: [{ ts: old, project: pid, dataset: 'production', method: 'GET', route: '/x', grp: 'other', status: 200, ms: 1, bytes: 1, cache: null, principal: 'anonymous', actor: null, actorLabel: null, tool: null, fwAction: null, fwRule: null, ip: null, ua: null, fp: null, params: null, error: null }] })
  const count = () => (store.db.prepare('SELECT count(*) c FROM requests WHERE ts = ?').get(old) as any).c
  assert.equal(count(), 1)
  await c.compact()
  assert.equal(count(), 0, 'older than retentionDays (7)')
  // A deleted project's rows go at the next compaction.
  await call('GET', `/v1/projects/${other}`, { session: owner })
  store.write({ ...emptyBatch(), raw: [{ ts: Date.now(), project: other, dataset: null, method: 'GET', route: '/x', grp: 'other', status: 200, ms: 1, bytes: 1, cache: null, principal: 'user', actor: null, actorLabel: null, tool: null, fwAction: null, fwRule: null, ip: null, ua: null, fp: null, params: null, error: null }] })
  app.admin.deleteProject(other)
  await c.compact()
  assert.equal((store.db.prepare('SELECT count(*) c FROM requests WHERE project = ?').get(other) as any).c, 0)
})

test('firewall decisions (W contract) are logged and website reports are counted', async () => {
  // A stand-in for W's middleware: it runs inside analytics and puts its decision on the context.
  const { Hono } = await import('hono')
  const mini = new Hono<any>()
  mini.use('*', analytics(app).middleware())
  mini.use('*', async (c, next) => {
    c.set('principal', { kind: 'anonymous' })
    if (c.req.header('x-block')) { c.set('firewall', { action: 'block', ruleId: 'test-rule', reason: 'test' }); return c.json({ error: { code: 'firewall_blocked' } }, 403) }
    await next()
  })
  mini.get('/p/:pid/:ver/data/query/:dataset', (c) => c.json({ result: null }))
  assert.equal((await mini.request(`http://cms.test/p/${pid}/v1/data/query/production`, { headers: { 'x-block': '1' } })).status, 403)
  assert.equal((await mini.request(`http://cms.test/p/${pid}/v1/data/query/production`)).status, 200)
  analytics(app).firewallReport(pid, [{ action: 'block', rule: 'ai-training/ai-training', n: 7 }])
  flush()
  const o = await call('GET', `/v1/projects/${pid}/analytics/overview?range=1h`, { session: owner })
  assert.equal(o.json.totals.blocked, 1)
  assert.equal(o.json.firewall.website.blocked, 7)
  assert.ok(o.json.firewall.topRules.some((r: any) => r.rule === 'ai-training/ai-training' && r.source === 'website'))
  assert.ok(o.json.firewall.topRules.some((r: any) => r.rule === 'test-rule' && r.source === 'cms'))
  const blocked = await call('GET', `/v1/projects/${pid}/analytics/requests?firewall=blocked`, { session: owner })
  assert.equal(blocked.json.items.length, 1)
  assert.deepEqual(blocked.json.items[0].firewall, { action: 'block', rule: 'test-rule' })
  assert.equal(blocked.json.items[0].route, '(firewall)')
})

test('website firewall reports (withSepareFirewall) reach the analytics firewall table', async () => {
  const r = await call('POST', `/v1/projects/${pid}/firewall/report`, { token: tokens.reader, body: { counters: [{ ruleId: 'site-rule', action: 'block', count: 5 }, { ruleId: 'site-rule', action: 'block', count: 2, monitor: true }] } })
  assert.ok(r.status < 300, JSON.stringify(r.json))
  flush()
  const o = await call('GET', `/v1/projects/${pid}/analytics/overview?range=1h`, { session: owner })
  assert.ok(o.json.firewall.topRules.some((x: any) => x.rule === 'site-rule' && x.source === 'website' && x.action === 'block' && x.count === 5))
  assert.ok(o.json.firewall.topRules.some((x: any) => x.rule === 'site-rule' && x.action === 'log' && x.count === 2))
})

test('a flood of unknown project ids on one route is counted once each, as instance traffic', async () => {
  flush()
  const total = async () => (await call('GET', '/v1/instance/analytics/overview?range=1h&project=-', { session: owner })).json.totals.requests as number
  const before = await total()
  for (let i = 0; i < 80; i++) assert.equal((await call('GET', `/p/nope${i}/v1/data/query/production?query=count(*)`)).status, 404)
  flush()
  assert.equal(await total(), before + 80)
  const rows = (await call('GET', '/v1/instance/analytics/requests?project=-&status=404&pageSize=200', { session: owner })).json.items
  assert.ok(rows.filter((r: any) => r.route === '/p/:pid/:ver/data/query/:dataset').length >= 80)
})

test('the analytics file lives in the data dir', () => {
  assert.ok(existsSync(join(dir, 'analytics.db')))
})

// ------------------------------------------------------------------------------------------------ units
test('fingerprint: literals replaced, types, keys and params kept, lists collapsed', () => {
  assert.equal(normalize('*[_type == "post" && slug.current == "x"][0...10]{_id, "slug": slug.current}'), '*[_type == "post" && slug.current == ?][?...?]{_id, "slug": slug.current}')
  assert.equal(normalize('*[_type in ["a","b"] && _id in ["1", "2", "3"]]'), '*[_type in ["a", "b"] && _id in [?]]')
  assert.equal(fingerprint('*[a == 1]').id, fingerprint('*[a   ==   2]').id)
  assert.notEqual(fingerprint('*[_type == "post"]').id, fingerprint('*[_type == "page"]').id)
  assert.equal(normalize('*[slug.current == $slug]'), '*[slug.current == $slug]')
  assert.equal(normalize('*[_type == "post"'), '*[_type == "post"', 'unparsable text kept')
})

test('privateIp: truncate, hash, full, none', () => {
  assert.equal(privateIp('203.0.113.77', 'truncate', null, 'd'), '203.0.113.0')
  assert.equal(privateIp('::ffff:198.51.100.9', 'truncate', null, 'd'), '198.51.100.0')
  assert.equal(privateIp('2001:db8:85a3:8d3:1319:8a2e:370:7348', 'truncate', null, 'd'), '2001:db8:85a3::')
  assert.equal(privateIp('2001:db8::1', 'truncate', null, 'd'), '2001:db8:0::')
  assert.equal(privateIp('203.0.113.77', 'none', null, 'd'), null)
  assert.equal(privateIp('203.0.113.77', 'full', null, 'd'), '203.0.113.77')
  const h1 = privateIp('203.0.113.77', 'hash', 's', '2026-01-01'), h2 = privateIp('203.0.113.77', 'hash', 's', '2026-01-02')
  assert.match(h1!, /^h:/)
  assert.notEqual(h1, h2, 'the hash key rotates daily')
})

test('settings validation, route groups, ranges and histogram quantiles', () => {
  assert.deepEqual(normalizeAnalyticsSettings({ sampleRate: 0.25 }), { sampleRate: 0.25 })
  assert.throws(() => normalizeAnalyticsSettings({ ip: 'hash' }), /client details/)
  assert.throws(() => normalizeAnalyticsSettings({ foo: 1 }), /Unknown settings.analytics field/)
  assert.throws(() => normalizeAnalyticsSettings({ retentionDays: 0 }))
  assert.equal(groupOf('/p/:pid/:ver/data/query/:dataset'), 'query')
  assert.equal(groupOf('/images/:pid/:dataset/:file'), 'assets')
  assert.equal(groupOf('/mcp'), 'mcp')
  assert.equal(groupOf('/v1/auth/login'), 'auth')
  assert.equal(groupOf('/v1/projects/:pid/tokens'), 'admin')
  const r = parseRange({ range: '7d' }, 1_000_000_000_000)
  assert.equal(r.step, 3600)
  assert.equal(parseRange({ range: '1h' }).step, 60)
  assert.throws(() => parseRange({ range: '1h', interval: '7' }))
  const h = new Map()
  for (let i = 1; i <= 100; i++) add(h, i)
  const [p50, p99] = quantiles(h, [0.5, 0.99])
  assert.ok(p50! > 40 && p50! < 60, String(p50))
  assert.ok(p99! > 85 && p99! < 115, String(p99))
  // Interpolation inside a bucket can pass the slowest request; the measured max caps it.
  const few = new Map()
  for (const ms of [0.15, 0.2, 2.28]) add(few, ms)
  assert.ok(quantiles(few, [0.99])[0]! > 2.28, 'uncapped, the bucket edge is above the max')
  assert.deepEqual(quantiles(few, [0.99, 0.5], 2.28).map((v) => v! <= 2.28), [true, true])
  assert.equal(quantiles(few, [0.99], 2.28)[0], 2.28)
})

test('demo history generator: deterministic volume, idempotent per project', async () => {
  const s = new AnalyticsStore(':memory:')
  const now = Date.UTC(2026, 10, 7, 12)
  const n = await generateDemoHistory(s, { projectId: 'demo', now, days: 3, tokens: {} })
  assert.ok(n > 20_000, String(n))
  assert.equal(await generateDemoHistory(s, { projectId: 'demo', now, days: 3, tokens: {} }), 0)
  const t = await s.totals({ project: 'demo', scope: null }, { from: now - 3 * 86400_000, to: now }, 'rollup_hour')
  assert.equal(t.requests, n)
  assert.ok(t.s5 > 0 && t.blocked > 0 && t.cacheHitRatio! > 0.3)
  assert.ok((await s.queries({ project: 'demo', scope: null }, { from: now - 3 * 86400_000, to: now })).length >= 8)
  s.close()
})

function emptyBatch() {
  return { raw: [], minute: new Map(), hour: new Map(), route: new Map(), routeMinute: new Map(), query: new Map(), queryMinute: new Map(), queryMeta: new Map(), callers: new Map(), mcp: new Map(), firewall: new Map() } as any
}
