// TES-357: request analytics for technical people: request ids, the period filter of the request log, always-on safe
// fields (redacted path and query string, error details, timing), request detail and its denials. TES-517 (0.70):
// debug capture and replay are gone; their routes and tools answer 404 / are not listed.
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
import { REDACTED, isSecretName, redactPath, redactQuery, redactText, refererOrigin } from '../src/lib/redact.ts'
import { requestPeriod } from '../src/analytics/requests.ts'
import { callerRequestId, newRequestId } from '../src/server/request-id.ts'
import { AnalyticsStore } from '../src/analytics/sqlite/store.ts'
import { generateDemoHistory } from '../src/analytics/demo.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const dir = mkdtempSync(join(tmpdir(), 'separe-requests-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-k1'
const http = createHttpApp(app)
// A route that fails with an internal error (added before the first request builds the router).
http.get('/v1/__k1_boom', () => { throw new Error('database file /secret/path is locked') })
test.after(() => { analytics(app).close(); rmSync(dir, { recursive: true, force: true }) })

interface Session { cookie: string; csrf: string }
async function call(method: string, path: string, opts: { body?: unknown; raw?: string; token?: string; session?: Session; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { 'user-agent': 'k1-test/1.0', ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.session) { headers.cookie = opts.session.cookie; headers['x-csrf-token'] = opts.session.csrf }
  if (opts.body !== undefined) headers['content-type'] ??= 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) })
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
const col = () => analytics(app)
const settle = async () => { col().flush() }
const findByRid = async (rid: string, as: { token?: string; session?: Session }, base: string) => {
  await settle()
  const r = await call('GET', `${base}/requests?requestId=${encodeURIComponent(rid)}`, as)
  assert.equal(r.status, 200, r.text)
  return r.json.items[0]
}

let owner: Session
let pid = ''
let other = ''
const tokens: Record<string, string> = {}

test('setup', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-k1', email: 'owner@k1.test', password: 'password1234', projectName: 'Requests' } })
  assert.equal(s.status, 201)
  pid = s.json.project.id
  owner = await login('owner@k1.test', 'password1234')
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { session: owner, body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'password', type: 'string' }] }] } } })).status, 200)
  const r = await call('POST', `/p/${pid}/v1/data/actions/production`, { session: owner, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'One' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' }] } })
  assert.equal(r.status, 200, r.text)
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { session: owner, body: { name: 'vault', visibility: 'private' } })).status, 201)
  const mk = async (label: string, permissions: string[], extra: Record<string, unknown> = {}) => {
    const t = await call('POST', `/v1/projects/${pid}/tokens`, { session: owner, body: { currentPassword: 'password1234', label, permissions, ...extra } })
    assert.equal(t.status, 201, t.text)
    tokens[label] = t.json.secret
  }
  await mk('reader', ['content:read'])
  await mk('analyst', ['analytics:read'])
  await mk('admin', ['admin'])
  await mk('scoped', ['analytics:read'], { datasets: ['production'] })
  other = (await call('POST', '/v1/projects', { session: owner, body: { name: 'Other' } })).json.project.id
  const outsider = app.admin.createUser({ email: 'outsider@k1.test', name: 'Out', passwordHash: await hashPassword('password1234'), status: 'active' })
  app.admin.setMember(other, outsider.id, 'admin')
})

// ------------------------------------------------------------------------------------------------ redaction
test('redaction: query strings, paths and text', () => {
  assert.ok(isSecretName('csrfToken') && isSecretName('PASSWORD') && !isSecretName('_key') && !isSecretName('keyword') && !isSecretName('title'))

  assert.equal(redactQuery('query=*%5B_type%3D%3D%22post%22%5D&token=abc&sig=xyz&%24apiKey=%22k%22&code=123&perspective=raw'),
    `query=*%5B_type%3D%3D%22post%22%5D&token=${REDACTED}&sig=${REDACTED}&%24apiKey=${REDACTED}&code=${REDACTED}&perspective=raw`)
  assert.equal(redactPath('/p/:pid/:ver/automations/:id/hooks/:key', '/p/abc/v1/automations/a1/hooks/s3cr3t'), `/p/abc/v1/automations/a1/hooks/${REDACTED}`)
  assert.equal(redactPath('/v1/projects/:pid/i18n/dictionary/:key', '/v1/projects/abc/i18n/dictionary/hero.title'), '/v1/projects/abc/i18n/dictionary/hero.title')
  assert.equal(redactText('Authorization: Bearer abcdefghijklmnop and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.c2lnbmF0dXJlMTIz'), `Authorization: ${REDACTED} and ${REDACTED}`)
  assert.equal(refererOrigin('https://site.test/blog/post?utm=1'), 'https://site.test')
  assert.equal(refererOrigin('not a url'), null)
})

// ------------------------------------------------------------------------------------------------ request ids
test('request ids: generated when absent, the caller\'s when valid, on every response, stored in the log', async () => {
  assert.notEqual(newRequestId(), newRequestId())
  assert.equal(callerRequestId('abc-123.x:y_z'), 'abc-123.x:y_z')
  assert.equal(callerRequestId('bad id with spaces'), null)
  assert.equal(callerRequestId('x'.repeat(129)), null)
  const a = await call('GET', `/p/${pid}/v1/data/query/production?query=*[_type=="post"]`)
  assert.equal(a.status, 200)
  const rid = a.headers.get('x-request-id')!
  assert.ok(rid && /^[A-Za-z0-9._:-]+$/.test(rid))
  const b = await call('GET', `/p/${pid}/v1/data/query/production?query=*[_type=="post"]`, { headers: { 'x-request-id': 'edge-42' } })
  assert.equal(b.headers.get('x-request-id'), 'edge-42')
  const c = await call('GET', `/p/${pid}/v1/data/query/production?query=*`, { headers: { 'x-request-id': 'no good' } })
  assert.notEqual(c.headers.get('x-request-id'), 'no good')
  // Errors carry it too: 404 from the router, 401 from authentication, 500 with its errorId.
  assert.ok((await call('GET', '/nothing-here')).headers.get('x-request-id'))
  assert.ok((await call('GET', `/v1/projects/${pid}`, { token: 'tsk_wrong' })).headers.get('x-request-id'))
  const row = await findByRid('edge-42', { session: owner }, `/v1/projects/${pid}/analytics`)
  assert.equal(row.requestId, 'edge-42')
  assert.equal(row.path, `/p/${pid}/v1/data/query/production`)
  assert.match(row.query, /^query=/)
})

// ------------------------------------------------------------------------------------------------ always-on fields
test('always-on fields: redacted query string, referer origin, error code/message/hint, 5xx errorId and stack, timing phases', async () => {
  const q = await call('GET', `/p/${pid}/v1/data/query/production?query=*[_type=="post"]{title}&token=hunter2&%24sig=x`, { headers: { referer: 'https://site.test/blog/post?a=1', 'x-request-id': 'k1-fields' } })
  assert.equal(q.status, 200)
  const nf = await call('GET', `/p/${pid}/v1/data/query/missing-ds?query=*`, { token: tokens.reader, headers: { 'x-request-id': 'k1-404' } })
  assert.equal(nf.status, 404)
  const boom = await call('GET', '/v1/__k1_boom', { session: owner, headers: { 'x-request-id': 'k1-500' } })
  assert.equal(boom.status, 500)
  assert.match(boom.json.error.details.errorId, /^[A-Za-z0-9_-]+$/)
  assert.equal(boom.json.error.message, 'Internal server error') // the client never sees the internal message

  const base = `/v1/projects/${pid}/analytics`
  const row = await findByRid('k1-fields', { session: owner }, base)
  assert.equal(row.query, `query=*[_type==%22post%22]{title}&token=${REDACTED}&%24sig=${REDACTED}`)
  assert.equal(row.referer, 'https://site.test')
  const d = await call('GET', `${base}/requests/${row.id}`, { session: owner })
  assert.equal(d.status, 200, d.text)
  const names = d.json.request.timing.map((x: any) => x.name)
  assert.ok(names.includes('auth'), JSON.stringify(names))
  assert.ok(names.includes('query.parse') && (names.includes('query.evaluate') || names.includes('query.cache')), JSON.stringify(names))
  assert.equal(d.json.query.text, '*[_type=="post"]{title}')
  assert.match(d.json.query.fingerprint, /^[a-f0-9]{16}$/)

  const r404 = await findByRid('k1-404', { session: owner }, base)
  assert.equal(r404.status, 404)
  assert.equal(r404.error, 'not_found')
  assert.match(r404.errorMessage, /missing-ds|not found/i)

  // The 500 is instance traffic: instance admins see the internal message, the stack and the errorId the client got.
  const r500 = await findByRid('k1-500', { session: owner }, '/v1/instance/analytics')
  assert.equal(r500.error, 'internal_error')
  assert.equal(r500.errorId, boom.json.error.details.errorId)
  const d500 = await call('GET', `/v1/instance/analytics/requests/${r500.id}`, { session: owner })
  assert.match(d500.json.request.errorMessage, /locked/)
  assert.match(d500.json.request.stack, /Error: database file/)
  assert.equal(d500.json.request.errorHint, 'The server log has the details for this errorId')
  // Searching by the errorId finds it.
  const s = await call('GET', `/v1/instance/analytics/requests?q=${r500.errorId}`, { session: owner })
  assert.equal(s.json.items[0].id, r500.id)
})

// ------------------------------------------------------------------------------------------------ period filter
test('the request log honours the period: list, live tail (after) and load older (before); 24h by default', async () => {
  const store = col().store()
  const now = Date.now()
  const old = (days: number, rid: string) => ({ ts: now - days * 86400_000, project: pid, dataset: 'production', method: 'GET', route: '/p/:pid/:ver/data/query/:dataset', grp: 'query', status: 200, ms: 3, bytes: 10, cache: null,
    principal: 'anonymous', actor: null, actorLabel: null, tool: null, fwAction: null, fwRule: null, ip: null, ua: null, fp: null, params: null, error: null, rid })
  store.write({ ...emptyBatch(), raw: [old(3, 'k1-old3'), old(10, 'k1-old10')] })
  const base = `/v1/projects/${pid}/analytics/requests`
  const has = (rows: any[], rid: string) => rows.some((r) => r.requestId === rid)
  const day = (await call('GET', `${base}?range=24h&pageSize=1000`, { session: owner })).json.items
  assert.ok(!has(day, 'k1-old3') && !has(day, 'k1-old10'), 'Last 24 hours must not list older requests')
  const deflt = (await call('GET', `${base}?pageSize=1000`, { session: owner })).json.items
  assert.ok(!has(deflt, 'k1-old3'), 'the default period is 24h')
  const week = (await call('GET', `${base}?range=7d&pageSize=1000`, { session: owner })).json.items
  assert.ok(has(week, 'k1-old3') && !has(week, 'k1-old10'))
  // Load older: paging past the newest rows never leaves the period.
  const top = Math.max(...week.map((r: any) => r.id)) + 1
  const older = (await call('GET', `${base}?range=24h&before=${top}&pageSize=1000`, { session: owner })).json.items
  assert.ok(!has(older, 'k1-old3'))
  const olderWeek = (await call('GET', `${base}?range=7d&before=${top}&pageSize=1000`, { session: owner })).json.items
  assert.ok(has(olderWeek, 'k1-old3'))
  // Live tail: rows after an id, within the period.
  const tail = (await call('GET', `${base}?range=24h&after=1&pageSize=1000`, { session: owner })).json.items
  assert.ok(!has(tail, 'k1-old3'))
  assert.equal(requestPeriod({}, 1_000_000_000_000).since, 1_000_000_000_000 - 86400_000)
  assert.deepEqual(requestPeriod({ from: '1000000', to: '2000000' }), { since: 1_000_000, until: 2_000_000 })
  // TES-517 (B17): the old `since` is no period of the request log; from/to are.
  assert.equal(requestPeriod({ since: '1' }, 1_000_000_000_000).since, 1_000_000_000_000 - 86400_000)
})

// ------------------------------------------------------------------------------------------------ TES-517 (B17): one grammar
test('the request log filters with the one grammar: ms ranges, fingerprint, requestId, error, actor, actorKind; the old parameters are gone', async () => {
  const base = `/v1/projects/${pid}/analytics/requests`
  const get = async (qs: string) => { await settle(); const r = await call('GET', `${base}?range=24h&pageSize=1000&${qs}`, { session: owner }); assert.equal(r.status, 200, r.text); return r.json }
  const all = (await get('')).items as any[]
  assert.ok(all.length > 3)
  const slow = (await get('ms=1..')).items as any[]
  assert.ok(slow.every((r) => r.ms >= 1))
  assert.equal((await get('ms=..1000000')).items.length, all.length)
  assert.deepEqual((await get('ms=100000..')).items, [])
  assert.ok(((await get('not.ms=..0.5')).items as any[]).every((r) => r.ms > 0.5))
  // fingerprint, requestId and error code (with not. and lists like every dimension).
  const withFp = all.find((r) => r.fingerprint)!
  assert.ok(((await get(`fingerprint=${withFp.fingerprint}`)).items as any[]).every((r) => r.fingerprint === withFp.fingerprint))
  assert.deepEqual(((await get('requestId=k1-404,edge-42')).items as any[]).map((r) => r.requestId).sort(), ['edge-42', 'k1-404'])
  assert.ok(((await get('not.requestId=k1-404')).items as any[]).every((r) => r.requestId !== 'k1-404'))
  assert.ok(((await get('error=not_found')).items as any[]).every((r) => r.error === 'not_found'))
  assert.ok(((await get('error=(none)')).items as any[]).every((r) => !r.error))
  // Rows name the actor like activity events: actorKind and actor.
  assert.ok(all.every((r) => typeof r.actorKind === 'string' && !('principal' in r)))
  assert.ok(((await get('actorKind=token')).items as any[]).every((r) => r.actorKind === 'token'))
  const tok = all.find((r) => r.actorKind === 'token' && r.actor)!
  assert.ok(((await get(`actor=${tok.actor}`)).items as any[]).every((r) => r.actor === tok.actor))
  // Echoed in the one shape.
  assert.deepEqual((await get('ms=200..&not.firewall=allowed')).filters, { 'not.firewall': ['allowed'], ms: ['200..'] })
  // The old parameters: values the grammar refuses are 400 with a hint; names that are no dimension filter nothing.
  for (const qs of ['firewall=any', 'firewall=block', 'firewall=rate_limit', 'ms=200', 'not.principal=user', 'not.caller=x', 'not.minMs=1']) {
    const r = await call('GET', `${base}?${qs}`, { session: owner })
    assert.equal(r.status, 400, qs)
    assert.ok(r.json.error.hint, qs)
  }
  for (const qs of ['minMs=100000', 'principal=user', 'caller=nobody', 'rid=nothing', 'search=nothing']) assert.equal((await get(qs)).items.length, all.length, qs)
})

function emptyBatch() {
  return { raw: [], minute: new Map(), hour: new Map(), route: new Map(), routeMinute: new Map(), query: new Map(), queryMinute: new Map(), queryMeta: new Map(), callers: new Map(), mcp: new Map(), firewall: new Map() } as any
}

// ------------------------------------------------------------------------------------------------ detail: navigation, related, denials
test('detail: prev/next within the filter, related requests, and denials', async () => {
  for (const i of [1, 2, 3]) await call('GET', `/p/${pid}/v1/data/query/production?query=*[_id=="p1"]`, { headers: { 'x-request-id': `k1-nav-${i}` }, token: tokens.reader })
  const base = `/v1/projects/${pid}/analytics`
  const mid = await findByRid('k1-nav-2', { session: owner }, base)
  const d = await call('GET', `${base}/requests/${mid.id}?method=GET`, { session: owner })
  assert.equal(d.status, 200)
  const first = await findByRid('k1-nav-1', { session: owner }, base)
  const third = await findByRid('k1-nav-3', { session: owner }, base)
  assert.equal(d.json.navigation.older, first.id)
  assert.equal(d.json.navigation.newer, third.id)
  assert.ok(d.json.related.sameActor.some((r: any) => r.id === first.id), 'same token within 5 minutes')
  // Denials: anonymous, a token without analytics:read, another project's admin, a project id that is not theirs.
  assert.equal((await call('GET', `${base}/requests/${mid.id}`)).status, 401)
  assert.equal((await call('GET', `${base}/requests/${mid.id}`, { token: tokens.reader })).status, 403)
  const outsider = await login('outsider@k1.test', 'password1234')
  assert.equal((await call('GET', `${base}/requests/${mid.id}`, { session: outsider })).status, 404) // TES-902: a member of the organization outside the project: as for an unknown project
  assert.equal((await call('GET', `/v1/projects/${other}/analytics/requests/${mid.id}`, { session: outsider })).status, 404)
  assert.equal((await call('GET', `/v1/instance/analytics/requests/${mid.id}`, { session: outsider })).status, 403)
  assert.equal((await call('GET', `${base}/requests/abc`, { session: owner })).status, 404)
})

test('debug capture and replay are gone: the routes do not exist and the detail carries no capture', async () => {
  const base = `/v1/projects/${pid}/analytics`
  const mid = await findByRid('k1-nav-2', { session: owner }, base)
  const d = await call('GET', `${base}/requests/${mid.id}`, { session: owner })
  assert.equal(d.status, 200)
  for (const k of ['capture', 'replay', 'canManageCapture']) assert.ok(!(k in d.json), k)
  assert.ok(!('captured' in d.json.request))
  assert.equal((await call('GET', `${base}/capture`, { session: owner })).status, 404)
  assert.equal((await call('POST', `${base}/capture`, { session: owner, body: { minutes: 15 } })).status, 404)
  assert.equal((await call('POST', `${base}/requests/${mid.id}/replay`, { session: owner, body: {} })).status, 404)
  assert.equal((await call('GET', '/v1/instance/analytics/capture', { session: owner })).status, 404)
  // A GET query keeps its text in the detail; nothing else of the request is stored.
  assert.equal(d.json.query.source, 'request')
  assert.match(d.json.query.text, /_id=="p1"/)
})

test('demo history: request rows carry request ids, paths, query strings, timing and error details', async () => {
  const s = new AnalyticsStore(':memory:')
  const now = Date.UTC(2026, 10, 7, 12)
  await generateDemoHistory(s, { projectId: 'demo', now, days: 3, tokens: {} })
  const rows = await s.requests({ project: 'demo', scope: null }, { limit: 5000, since: now - 3 * 86400_000 })
  assert.ok(rows.length > 100)
  assert.ok(rows.every((r) => r.requestId && r.path && !r.path.includes(':pid')))
  assert.ok(rows.some((r) => r.route.includes('/data/query/') && r.method === 'GET' && r.query?.startsWith('query=')))
  const e5 = (await s.requests({ project: 'demo', scope: null, dims: { status: { in: ['5xx'], not: [] } } }, { limit: 1, since: now - 3 * 86400_000 }))[0]
  assert.equal(e5.error, 'internal_error'); assert.ok(e5.errorId && e5.errorMessage)
  const full = (await s.request({ project: 'demo', scope: null }, e5.id))!
  assert.ok(full.stack && full.timing?.some((t) => t.name === 'auth'))
  assert.ok(rows.filter((r) => r.status === 404).every((r) => r.error === 'not_found'))
  s.close()
})

test('MCP: the request detail tool is listed with annotations; the capture and replay tools are gone', async () => {
  const r = await call('POST', '/mcp?toolsets=all', { token: tokens.admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const tools = (r.json.result?.tools ?? []) as { name: string; annotations: Record<string, unknown>; description: string }[]
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
  // 0.121: one request in depth is list_analytics_requests { id | requestId }.
  for (const n of ['set_debug_capture', 'replay_analytics_request', 'get_analytics_request']) assert.ok(!byName[n], `${n} removed`)
  assert.equal(byName.list_analytics_requests.annotations.readOnlyHint, true)
  const call1 = await call('POST', '/mcp?toolsets=all', { token: tokens.admin, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_analytics_requests', arguments: { id: 'k1-nav-2' } } } })
  assert.ok(!call1.json.result.isError, JSON.stringify(call1.json))
  assert.match(call1.json.result.content[0].text, /k1-nav-2/)
  // TES-517 (B17): list_analytics_requests filters with the one grammar (filters / exclude), like list_activity.
  const list = async (args: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=all', { token: tokens.admin, body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_analytics_requests', arguments: args } } })).json.result
  const one = await list({ filters: { requestId: ['k1-nav-2'], ms: '0..' }, exclude: { actorKind: 'user' } })
  assert.ok(!one.isError, JSON.stringify(one))
  const items = JSON.parse(one.content[0].text).items
  assert.deepEqual(items.map((r: any) => r.requestId), ['k1-nav-2'])
  assert.equal(items[0].actorKind, 'token')
  // The old names are no dimensions (400 with the list of dimensions); the old top-level arguments are not in the schema.
  for (const bad of [{ filters: { minMs: 5 } }, { filters: { principal: 'user' } }, { exclude: { caller: 'x' } }, { filters: { firewall: 'any' } }]) {
    const r = await list(bad)
    assert.ok(r.isError, JSON.stringify(bad))
  }
  const schema = (await call('POST', '/mcp?toolsets=all', { token: tokens.admin, body: { jsonrpc: '2.0', id: 4, method: 'tools/list' } })).json.result.tools.find((t: any) => t.name === 'list_analytics_requests').inputSchema
  for (const old of ['minMs', 'principal', 'actor', 'firewall', 'fingerprint', 'requestId', 'error', 'search', 'status', 'dataset']) assert.ok(!(old in schema.properties), old)
})
