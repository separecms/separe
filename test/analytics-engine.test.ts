// TES-361/362/363 (0.32, M1): request sources (tag, client, origin, source, types), the filter model (every dimension,
// not., multi-values, tz, calendar ranges, compare, approximate), paging, facets, explore, live (SSE), usage, export,
// the cardinality cap, the MCP tools and the denial paths of every new route and tool.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { analytics } from '../src/analytics/index.ts'
import { callApi } from '../src/mcp/dispatch.ts'
import { AnalyticsStore } from '../src/analytics/sqlite/store.ts'
import { SEP, newBatch } from '../src/analytics/batch.ts'
import { generateDemoHistory } from '../src/analytics/demo.ts'
import { DIM_CAP } from '../src/analytics/collector.ts'
import { LIVE } from '../src/analytics/live.ts'
import { normalizeClient, originOf, queryTypes, sourceOf, tagOf, uaClient } from '../src/analytics/dims.ts'
import { parseDims, parsePaging, parseRange, rowMatches, startOfDay, tzOffset } from '../src/analytics/filters.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const dir = mkdtempSync(join(tmpdir(), 'separe-engine-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-m1'
const http = createHttpApp(app)
test.after(() => { analytics(app).close(); rmSync(dir, { recursive: true, force: true }) })

interface Session { cookie: string; csrf: string }
async function call(method: string, path: string, opts: { body?: unknown; token?: string; session?: Session; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { 'user-agent': 'engine-test/1.0', ...opts.headers }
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
const rpc = async (token: string, name: string, args: Record<string, unknown>) =>
  (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result

let owner: Session
let pid = ''
const tokens: Record<string, string> = {}
const tokenIds: Record<string, string> = {}
const qpath = (query: string, ds = 'production') => `/p/${pid}/v1/data/query/${ds}?query=${encodeURIComponent(query)}`

// ------------------------------------------------------------------------------------------------ units
test('dims: tags, clients, User-Agent families, origins, sources and query types', () => {
  assert.equal(tagOf('website.blog.post', null), 'website.blog.post')
  assert.equal(tagOf(null, 'studio.desk'), 'studio.desk')
  assert.equal(tagOf(undefined, undefined), null)
  assert.throws(() => tagOf('bad tag', null), (e: any) => e.code === 'invalid_tag' && e.status === 400 && !!e.hint)
  assert.throws(() => tagOf('x'.repeat(76), null), /invalid/i)
  assert.equal(normalizeClient('separe-js/0.32.1'), 'separe-js/0.32') // 0.x keeps the minor
  assert.equal(normalizeClient('curl/8.7.1'), 'curl/8')
  assert.equal(normalizeClient('Claude-Code/2.1.4'), 'claude-code/2')
  assert.equal(normalizeClient('separe-studio'), 'separe-studio')
  assert.equal(normalizeClient('  '), null)
  assert.equal(uaClient('Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'), 'chrome/131')
  assert.equal(uaClient('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'), 'safari/18')
  assert.equal(uaClient('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0'), 'edge/130')
  assert.equal(uaClient('curl/8.7.1'), 'curl/8')
  assert.equal(uaClient('node'), 'node')
  assert.equal(uaClient('Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)'), 'gptbot/1')
  assert.equal(uaClient('my-tool/3.0 (+https://example.com)'), 'my-tool/3')
  assert.equal(uaClient(null), null)
  assert.equal(originOf('https://www.example.com', null), 'https://www.example.com')
  assert.equal(originOf(null, 'https://www.example.com/blog/post?x=1'), 'https://www.example.com')
  assert.equal(originOf('null', 'not a url'), null)
  const s = (o: Partial<Parameters<typeof sourceOf>[0]>) => sourceOf({ path: '/p/x/v1/data/query/production', client: null, origin: null, selfOrigin: false, internal: false, ua: 'x', ...o })
  assert.equal(s({ client: 'separe-studio/0.32' }), 'studio')
  assert.equal(s({ client: 'separe-cli/0.32' }), 'cli')
  assert.equal(s({ path: '/mcp', client: 'claude-code/2' }), 'mcp')
  assert.equal(s({ internal: true }), 'plugin')
  assert.equal(s({ client: 'separe-js/0.32', origin: 'https://www.example.com' }), 'website')
  assert.equal(s({ client: 'separe-js/0.32' }), 'server')
  assert.equal(s({ client: 'curl/8' }), 'server')
  assert.equal(s({ client: 'gptbot/1' }), 'other')
  assert.equal(s({ client: 'chrome/131', origin: 'http://cms.test', selfOrigin: true }), 'studio')
  assert.equal(s({ client: 'chrome/131' }), 'other')
  // Requests that cannot send X-Separe-Client: the Studio's EventSource (a studio.* tag on the CMS's own origin, or
  // a Studio page as Referer), and the browser SDK's simple reads (browser family, a website.* tag, a foreign origin).
  assert.equal(s({ client: 'chrome/131', origin: 'http://cms.test', selfOrigin: true, tag: 'studio.live' }), 'studio')
  assert.equal(s({ client: 'firefox/133', origin: 'http://cms.test', selfOrigin: true, studioReferer: true }), 'studio')
  assert.equal(s({ client: 'chrome/131', origin: 'https://www.example.com', tag: 'studio.live' }), 'website', 'a studio tag from another origin is not the Studio')
  assert.equal(s({ client: 'safari/18', origin: 'https://www.example.com', tag: 'website.blog.post' }), 'website')
  assert.deepEqual(queryTypes('*[_type == "post" && "page" == _type || _type in ["a", "b"]]', {}), ['post', 'page', 'a', 'b'])
  assert.deepEqual(queryTypes('*[_type == $t]{_id}', { t: 'author' }), ['author'])
  assert.deepEqual(queryTypes('*[_type in $ts]', { ts: ['x', 'y'] }), ['x', 'y'])
  assert.deepEqual(queryTypes('*[_type == "a" || _type == "b" || _type == "c" || _type == "d" || _type == "e" || _type == "f"]', {}).length, 5)
  assert.deepEqual(queryTypes('*[', {}), [])
  assert.deepEqual(queryTypes('*[slug.current == "x"]', {}), [])
})

test('filters: dimensions, not., values, ranges with time zones, compare and paging', () => {
  const d = parseDims({ source: 'website,server', 'not.tag': 'studio.*', status: '5xx', 'not.firewall': 'allowed', actor: 'tok_1', actorKind: 'token', ms: '200..', range: '7d' }, { instance: false, scope: null })
  assert.deepEqual(d.source, { in: ['website', 'server'], not: [] })
  assert.deepEqual(d.tag, { in: [], not: ['studio.*'] })
  assert.deepEqual(d.firewall, { in: [], not: ['allowed'] })
  assert.deepEqual(d.actor!.in, ['tok_1'])
  assert.deepEqual(d.actorKind!.in, ['token'])
  assert.deepEqual(d.ms!.in, ['200..'])
  // TES-517 (B17): the request log's old parameters are gone: the old names of values are 400, the old parameters no dimension.
  for (const bad of [{ 'not.colour': 'x' }, { source: 'mars' }, { status: '7xx' }, { method: 'FETCH' }, { cache: 'warm' }, { tag: 'a b' }, { project: 'x' },
    { firewall: 'any' }, { firewall: 'block' }, { 'not.principal': 'user' }, { 'not.caller': 'tok_1' }, { 'not.minMs': '200' }, { actorKind: 'system' }, { ms: '200' }, { ms: '500..100' }, { ms: '..' }, { fingerprint: 'xyz' }]) {
    assert.throws(() => parseDims(bad, { instance: false, scope: null }), (e: any) => e.status === 400 && !!e.hint, JSON.stringify(bad))
  }
  assert.throws(() => parseDims({ dataset: 'production' }, { instance: false, scope: ['staging'] }), (e: any) => e.status === 403)
  const row = { project: 'p', dataset: 'production', group: 'query', status: 503, tag: 'website.blog.post', source: 'website', types: ['post'], firewall: null, actor: null }
  assert.ok(rowMatches(row, parseDims({ tag: 'website.blog*', status: '5xx', type: 'post' }, { instance: false, scope: null })))
  assert.ok(!rowMatches(row, parseDims({ 'not.source': 'website' }, { instance: false, scope: null })))
  assert.ok(rowMatches(row, parseDims({ origin: '(none)', firewall: 'allowed' }, { instance: false, scope: null })))
  // Old parameters are no dimension: the parser leaves them alone (like paging), so they filter nothing.
  assert.deepEqual(parseDims({ principal: 'user', caller: 'tok_1', minMs: '200', rid: 'x', since: '1' }, { instance: false, scope: null }), {})
  // ms ranges, fingerprint, request id and error code as a predicate (the live stream).
  const timed = { ...row, ms: 250, actorKind: 'token', actor: 'tok_1', fingerprint: 'aaaaaaaaaaaaaaaa', requestId: 'req-1', error: 'not_found' }
  const m = (q: Record<string, string>) => rowMatches(timed, parseDims(q, { instance: false, scope: null }))
  assert.ok(m({ ms: '200..' }) && m({ ms: '..250' }) && m({ ms: '100..300' }) && !m({ ms: '..200' }) && !m({ 'not.ms': '200..' }) && m({ ms: '..50,200..' }))
  assert.ok(m({ actorKind: 'token', actor: 'tok_1' }) && !m({ actorKind: 'user' }) && !m({ 'not.actor': 'tok_1' }))
  assert.ok(m({ fingerprint: 'aaaaaaaaaaaaaaaa', requestId: 'req-1', error: 'not_found' }) && !m({ error: 'forbidden' }) && !m({ requestId: '(none)' }))
  // Calendar ranges in a time zone.
  const now = Date.UTC(2026, 10, 13, 10, 30) // 11:30 in Bratislava (UTC+1)
  const today = parseRange({ range: 'today', tz: 'Europe/Bratislava' }, now)
  assert.equal(new Date(today.from).toISOString(), '2026-11-12T23:00:00.000Z')
  const y = parseRange({ range: 'yesterday', tz: 'Europe/Bratislava' }, now)
  assert.equal(y.to - y.from, 86400_000)
  const lm = parseRange({ range: 'lastMonth', tz: 'UTC' }, now)
  assert.equal(new Date(lm.from).toISOString(), '2026-10-01T00:00:00.000Z')
  assert.equal(new Date(lm.to).toISOString(), '2026-11-01T00:00:00.000Z')
  assert.equal(tzOffset('America/New_York', now), -5 * 3600)
  assert.equal(startOfDay(now, 'UTC'), Date.UTC(2026, 10, 13))
  assert.throws(() => parseRange({ tz: 'Mars/Olympus' }), (e: any) => e.status === 400 && /time zone/.test(e.message))
  const c = parseRange({ range: '7d', compare: 'previous' }, now)
  assert.equal(c.compare!.to, c.from)
  assert.equal(parseRange({ range: '24h', compare: 'yearAgo' }, now).compare!.to, Date.UTC(2025, 10, 13, 10, 30))
  assert.throws(() => parseRange({ compare: 'sideways' }), /compare/)
  assert.throws(() => parseRange({ compareFrom: '2026-01-01' }), /compareTo/)
  const p = parsePaging({ page: '3', pageSize: '1000' }, { sorts: ['a', 'b'], sort: 'a' })
  assert.deepEqual([p.page, p.pageSize, p.offset, p.sort, p.order], [3, 500, 1000, 'a', 'desc'])
  assert.equal(parsePaging({ pageSize: '7' }, { sorts: ['a'], sort: 'a' }).pageSize, 7)
  assert.throws(() => parsePaging({ sort: 'z' }, { sorts: ['a'], sort: 'a' }), (e: any) => !!e.hint)
  assert.throws(() => parsePaging({ page: '0' }, { sorts: ['a'], sort: 'a' }))
})

// ------------------------------------------------------------------------------------------------ API
test('setup: project, content, datasets and tokens', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-m1', email: 'owner@m1.test', password: 'password1234', projectName: 'Engine' } })
  assert.equal(s.status, 201)
  pid = s.json.project.id
  owner = await login('owner@m1.test', 'password1234')
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { session: owner, body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }, { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] }] } } })).status, 200)
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { session: owner, body: { name: 'staging', visibility: 'public' } })).status, 201)
  for (const [ds, id, type] of [['production', 'p1', 'post'], ['production', 'a1', 'author'], ['staging', 's1', 'post']]) {
    const r = await call('POST', `/p/${pid}/v1/data/actions/${ds}`, { session: owner, headers: { 'x-separe-client': 'separe-studio/0.32.0', 'x-separe-tag': 'studio.document.publish', origin: 'http://cms.test' },
      body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, title: 'T', name: 'N' } }, { actionType: 'sanity.action.document.publish', publishedId: id }] } })
    assert.equal(r.status, 200, JSON.stringify(r.json))
  }
  assert.equal((await call('POST', `/v1/projects/${pid}/cors`, { session: owner, body: { origin: 'https://www.example.com' } })).status < 300, true)
  const mk = async (label: string, permissions: string[], extra: Record<string, unknown> = {}) => {
    const r = await call('POST', `/v1/projects/${pid}/tokens`, { session: owner, body: { label, permissions, ...extra } })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    tokens[label] = r.json.secret; tokenIds[label] = r.json.token.id
  }
  await mk('reader', ['content:read'])
  await mk('analyst', ['analytics:read'])
  await mk('scoped', ['analytics:read'], { datasets: ['staging'] })
})

test('recording: tag, client, origin, source and types on request rows; invalid tags are 400', async () => {
  flush()
  const site = { origin: 'https://www.example.com', 'x-separe-client': 'separe-js/0.32.1' }
  for (let i = 0; i < 3; i++) assert.equal((await call('GET', qpath('*[_type == "post"]{title}') + '&tag=website.blog.index', { headers: site })).status, 200)
  assert.equal((await call('GET', qpath('*[_type == $t]{name}') + `&$t=${encodeURIComponent('"author"')}&tag=website.authors`, { headers: { 'x-separe-client': 'separe-js/0.32.1' } })).status, 200)
  assert.equal((await call('GET', `/p/${pid}/v1/data/doc/production/p1`, { headers: { 'user-agent': 'curl/8.7.1', 'x-separe-tag': 'ops.check' } })).status, 200)
  assert.equal((await call('GET', qpath('*[_type == "post"]', 'staging'), { headers: { 'x-separe-client': 'separe-cli/0.32.0' } })).status, 200)
  const bad = await call('GET', qpath('*[_type == "post"]') + '&tag=' + encodeURIComponent('no spaces'))
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'invalid_tag')
  assert.ok(bad.json.error.hint)
  assert.equal((await call('GET', `/p/${pid}/v1/data/doc/production/p1`, { headers: { 'x-separe-tag': 'x'.repeat(80) } })).status, 400)
  // MCP: the clientInfo of initialize names the client of later calls by the same credential.
  await call('POST', '/mcp', { token: tokens.reader, body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-code', version: '2.1.4' }, capabilities: {} } } })
  await call('POST', '/mcp', { token: tokens.reader, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'query', arguments: { query: '*[_type == "post"][0]{title}' } } } })
  // No X-Separe-Client: an EventSource-like request from the Studio, a request with a Studio page as Referer, and the
  // browser SDK's simple read from a website (named by the browser family).
  const chrome = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
  await call('GET', `/p/${pid}/v1/data/doc/production/p1?tag=studio.live.probe`, { session: owner, headers: { origin: 'http://cms.test', 'user-agent': chrome } })
  await call('GET', `/p/${pid}/v1/data/doc/production/p1?tag=probe.referer`, { session: owner, headers: { referer: 'http://cms.test/admin/p/x/production/analytics/live', 'user-agent': chrome } })
  await call('GET', qpath('*[_type == "post"]{title}') + '&tag=probe.simple.read', { headers: { origin: 'https://www.example.com', 'user-agent': chrome } })
  // A plugin's or automation's job: an internal dispatch outside any request.
  await callApi(app, { kind: 'token', token: app.admin.tokenBySecret(tokens.reader)! }, { method: 'GET', path: `/p/${pid}/v1/data/doc/production/a1` })
  flush()
  const rows = (await call('GET', `/v1/projects/${pid}/analytics/requests?range=1h&pageSize=100`, { session: owner })).json.items as any[]
  const web = rows.find((r) => r.tag === 'website.blog.index')!
  assert.deepEqual([web.source, web.client, web.origin, web.types], ['website', 'separe-js/0.32', 'https://www.example.com', ['post']])
  const authors = rows.find((r) => r.tag === 'website.authors')!
  assert.deepEqual([authors.source, authors.types], ['server', ['author']])
  const doc = rows.find((r) => r.tag === 'ops.check')!
  assert.deepEqual([doc.source, doc.client, doc.types], ['server', 'curl/8', ['post']])
  assert.equal(rows.find((r) => r.client === 'separe-cli/0.32')!.source, 'cli')
  const studio = rows.find((r) => r.tag === 'studio.document.publish')!
  assert.deepEqual([studio.source, studio.client, studio.types], ['studio', 'separe-studio/0.32', ['post']])
  const mcp = rows.find((r) => r.route === '/mcp' && r.tool === 'query')!
  assert.deepEqual([mcp.source, mcp.client], ['mcp', 'claude-code/2'])
  assert.ok(rows.some((r) => r.source === 'plugin' && r.path === `/p/${pid}/v1/data/doc/production/a1`), 'plugin dispatches are recorded')
  assert.deepEqual([rows.find((r) => r.tag === 'studio.live.probe')?.source, rows.find((r) => r.tag === 'probe.referer')?.source, rows.find((r) => r.tag === 'probe.simple.read')?.source], ['studio', 'studio', 'website'])
  assert.ok(rows.some((r) => r.error === 'invalid_tag' && r.status === 400))
})

test('CORS preflights allow the tag and client headers', async () => {
  const r = await call('OPTIONS', qpath('*'), { headers: { origin: 'https://www.example.com', 'access-control-request-method': 'GET', 'access-control-request-headers': 'x-separe-tag, x-separe-client' } })
  assert.equal(r.status, 204)
  assert.match(r.headers.get('access-control-allow-headers')!, /X-Separe-Tag/)
  assert.match(r.headers.get('access-control-allow-headers')!, /X-Separe-Client/)
})

test('filters on every list and view: each dimension, multi-values, not., prefixes and (none)', async () => {
  const base = `/v1/projects/${pid}/analytics`
  const items = async (qs: string) => { const r = await call('GET', `${base}/requests?range=1h&pageSize=200&${qs}`, { session: owner }); assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json.items as any[] }
  assert.ok((await items('source=website')).every((r) => r.source === 'website'))
  assert.ok((await items('source=website,cli')).every((r) => ['website', 'cli'].includes(r.source)))
  assert.ok(!(await items('not.source=studio')).some((r) => r.source === 'studio'))
  assert.ok((await items('tag=website.*')).every((r) => r.tag.startsWith('website.')))
  assert.equal((await items('tag=website.*')).length, 4)
  assert.ok((await items('tag=(none)')).every((r) => r.tag === null))
  assert.ok((await items('client=separe-js/0')).every((r) => r.client === 'separe-js/0.32'))
  assert.ok((await items('origin=https://www.example.com')).every((r) => r.origin === 'https://www.example.com'))
  assert.ok((await items('type=author')).every((r) => r.types.includes('author')))
  assert.ok((await items('status=4xx')).every((r) => r.status >= 400 && r.status < 500))
  assert.ok((await items('not.status=4xx,5xx')).every((r) => r.status < 400))
  { const errs = await items('status=4xx,5xx'); assert.ok(errs.length > 0 && errs.every((r) => r.status >= 400)) } // the Overview's Recent errors (0.32: was 400 bad_request)
  assert.ok((await items('method=GET,POST')).every((r) => r.method === 'GET' || r.method === 'POST'))
  assert.ok((await items('method=POST')).every((r) => r.method === 'POST'))
  assert.ok((await items('route=/mcp')).every((r) => r.route === '/mcp'))
  assert.ok((await items('tool=query')).every((r) => r.tool === 'query'))
  assert.ok((await items(`actor=${tokenIds.reader}`)).every((r) => r.actor === tokenIds.reader))
  assert.ok((await items('actorKind=user,token')).every((r) => ['user', 'token'].includes(r.actorKind)))
  { const slow = await items('ms=0..'); assert.ok(slow.length > 0 && slow.every((r) => r.ms >= 0)) }
  assert.ok((await items('ms=100000..')).length === 0)
  assert.ok((await items('not.firewall=allowed')).every((r) => r.firewall !== null))
  assert.ok((await items('group=query')).every((r) => r.group === 'query'))
  assert.ok((await items('dataset=staging')).every((r) => r.dataset === 'staging'))
  assert.ok((await items('firewall=allowed')).every((r) => r.firewall === null))
  assert.ok((await items('q=authors')).every((r) => (r.tag ?? '').includes('authors') || (r.path ?? '').includes('authors')))
  // The same filters on rollup-backed views (filterable rollups).
  const ov = (await call('GET', `${base}/overview?range=1h&tag=website.*&source=website`, { session: owner })).json
  assert.equal(ov.totals.requests, 3)
  assert.deepEqual(ov.filters, { source: ['website'], tag: ['website.*'] })
  assert.deepEqual(ov.approximate.filter((a: any) => !a.section), [], 'the totals and charts apply every filter')
  assert.ok(ov.approximate.some((a: any) => a.section === 'agents' && a.filter === 'tag'))
  assert.ok(ov.sources.some((s: any) => s.key === 'website'))
  const ts = (await call('GET', `${base}/timeseries?range=1h&not.source=website`, { session: owner })).json
  assert.ok(ts.points.reduce((a: number, p: any) => a + p.requests, 0) >= 5)
  assert.equal(ts.resolution, 'minute')
  const routes = (await call('GET', `${base}/routes?range=1h&type=author`, { session: owner })).json
  assert.ok(routes.items.length >= 1 && routes.items.every((r: any) => r.route.includes('/data/')))
  const agents = (await call('GET', `${base}/agents?range=1h&tool=query&tag=website.*`, { session: owner })).json
  assert.ok(agents.approximate.some((a: any) => a.filter === 'tag'), 'filters the agent report cannot apply are reported')
  // Unknown dimensions and values: 400 with a hint; never ignored.
  for (const qs of ['not.colour=red', 'source=moon', 'status=6xx', 'firewall=maybe']) {
    const r = await call('GET', `${base}/overview?${qs}`, { session: owner })
    assert.equal(r.status, 400, qs)
    assert.ok(r.json.error.hint, qs)
  }
  // Instance: project filters (multi-values, not.).
  const inst = (await call('GET', `/v1/instance/analytics/requests?range=1h&project=${pid},-&pageSize=5`, { session: owner })).json
  assert.ok(inst.items.every((r: any) => r.project === pid || r.project === ''))
  assert.equal((await call('GET', `/v1/instance/analytics/overview?project=nope`, { session: owner })).status, 404)
  assert.equal((await call('GET', `${base}/overview?project=${pid}`, { session: owner })).status, 400, 'project is an instance filter')
})

test('approximate: text search applies to the request log only; other filters narrow the query list through it', async () => {
  const r = (await call('GET', `/v1/projects/${pid}/analytics/overview?range=24h&source=website&q=blog`, { session: owner })).json
  assert.ok(r.approximate.some((a: any) => a.filter === 'q' && !a.section))
  assert.equal(r.approximate.some((a: any) => /0\.32/.test(a.reason)), false, 'no range is older than the filterable rollups')
  assert.deepEqual((await call('GET', `/v1/projects/${pid}/analytics/facets?dim=origin&range=24h`, { session: owner })).json.approximate, [])
  const q = (await call('GET', `/v1/projects/${pid}/analytics/queries?range=1h&tag=website.*`, { session: owner })).json
  assert.ok(q.approximate.some((a: any) => a.filter === 'tag' && /request log/.test(a.reason)))
  assert.ok(q.items.length >= 1)
})

test('compare: previous period and custom compare ranges on overview, timeseries and explore', async () => {
  const base = `/v1/projects/${pid}/analytics`
  const ov = (await call('GET', `${base}/overview?range=1h&compare=previous`, { session: owner })).json
  assert.ok(ov.compare && 'totals' in ov.compare && ov.range.compare.range === 'previous')
  const ts = (await call('GET', `${base}/timeseries?range=1h&compareFrom=${Date.now() - 7200_000}&compareTo=${Date.now() - 3600_000}`, { session: owner })).json
  assert.equal(ts.compare.points.length, ts.points.length)
  const ex = (await call('GET', `${base}/explore?range=1h&groupBy=source&compare=yearAgo`, { session: owner })).json
  assert.ok(ex.compare && ex.compare.totals && typeof ex.compare.groups === 'object')
})

test('paging: page, pageSize, total, pages, sort, order and after on lists', async () => {
  const base = `/v1/projects/${pid}/analytics`
  const all = (await call('GET', `${base}/requests?range=1h&pageSize=500`, { session: owner })).json
  const p1 = (await call('GET', `${base}/requests?range=1h&pageSize=3`, { session: owner })).json
  assert.deepEqual([p1.page, p1.pageSize, p1.total, p1.pages, p1.sort, p1.order], [1, 3, all.total, Math.ceil(all.total / 3), 'time', 'desc'])
  const p2 = (await call('GET', `${base}/requests?range=1h&pageSize=3&page=2`, { session: owner })).json
  assert.deepEqual(p2.items.map((x: any) => x.id), all.items.slice(3, 6).map((x: any) => x.id))
  const slow = (await call('GET', `${base}/requests?range=1h&pageSize=50&sort=ms&order=asc`, { session: owner })).json.items.map((x: any) => x.ms)
  assert.deepEqual(slow, [...slow].sort((a, b) => a - b))
  assert.equal((await call('GET', `${base}/requests?range=1h&pageSize=2`, { session: owner })).json.items.length, 2, 'pageSize')
  const newest = all.items[0].id
  assert.deepEqual((await call('GET', `${base}/requests?range=1h&after=${newest}`, { session: owner })).json.items, [])
  assert.deepEqual((await call('GET', `${base}/requests?range=1h&after=${all.items[2].id}`, { session: owner })).json.items.map((x: any) => x.id), all.items.slice(0, 2).map((x: any) => x.id))
  const routes = (await call('GET', `${base}/routes?range=1h&pageSize=1&sort=route&order=asc`, { session: owner })).json
  assert.equal(routes.items.length, 1)
  assert.ok(routes.total >= 3 && routes.pages === routes.total)
  const queries = (await call('GET', `${base}/queries?range=1h&pageSize=1&page=2`, { session: owner })).json
  assert.equal(queries.page, 2)
  assert.ok(queries.total >= 2)
  const alerts = (await call('GET', `${base}/alerts?pageSize=5`, { session: owner })).json
  assert.deepEqual([alerts.page, alerts.pageSize], [1, 5])
  assert.equal((await call('GET', `${base}/requests?sort=nope`, { session: owner })).status, 400)
})

test('facets and explore: top values, labels, groups, series and the table', async () => {
  const base = `/v1/projects/${pid}/analytics`
  const f = (await call('GET', `${base}/facets?dim=tag&range=1h&tag=website.authors`, { session: owner })).json
  assert.equal(f.excluded, 'tag', 'the faceted dimension\'s own filter is left out')
  assert.ok(f.items.some((x: any) => x.value === 'website.blog.index' && x.count === 3))
  assert.ok(f.items.some((x: any) => x.value === '(none)'))
  const actors = (await call('GET', `${base}/facets?dim=actor&range=1h`, { session: owner })).json
  assert.ok(actors.items.some((x: any) => x.value === tokenIds.reader && x.label === 'reader'))
  assert.ok(actors.items.some((x: any) => x.value === '(none)' && x.label === 'Anonymous'))
  // The request log's own dimensions have no facets and cannot be grouped by (the rollups do not keep them).
  assert.equal((await call('GET', `${base}/facets?dim=ms&range=1h`, { session: owner })).status, 400)
  assert.equal((await call('GET', `${base}/explore?groupBy=fingerprint&range=1h`, { session: owner })).status, 400)
  // Every value has a label: humanized fixed values, the value itself otherwise.
  const label = async (dim: string) => Object.fromEntries((await call('GET', `${base}/facets?dim=${dim}&range=1h&limit=100`, { session: owner })).json.items.map((x: any) => [x.value, x.label]))
  const src = await label('source')
  assert.deepEqual([src.website, src.studio, src.mcp, src.plugin], ['Website', 'Studio', 'MCP (agents)', 'Plugins and automations'])
  assert.equal((await label('status'))['200'], '200 OK')
  assert.equal((await label('actorKind')).anonymous, 'Anonymous')
  assert.equal((await label('group')).mutations, 'Writes')
  assert.equal((await label('method')).GET, 'GET')
  const tags = await label('tag')
  assert.equal(tags['website.blog.index'], 'website.blog.index')
  assert.equal(tags['(none)'], 'Untagged')
  assert.ok(Object.values(await label('client')).every((x) => typeof x === 'string' && x.length > 0))
  const exl = (await call('GET', `${base}/explore?range=1h&groupBy=source,status`, { session: owner })).json.table.items[0].labels
  assert.ok(exl.source && exl.status && /^\d{3} /.test(exl.status))
  const fw = (await call('GET', `${base}/facets?dim=firewall&range=1h`, { session: owner })).json
  assert.equal(fw.items[0].value, 'allowed')
  assert.equal((await call('GET', `${base}/facets?range=1h`, { session: owner })).status, 400)
  assert.equal((await call('GET', `${base}/facets?dim=q`, { session: owner })).status, 400)
  const ex = (await call('GET', `${base}/explore?range=1h&groupBy=source,client&metrics=requests,p95,errorRate&sort=requests&pageSize=2`, { session: owner })).json
  assert.deepEqual(ex.metrics, ['requests', 'p95', 'errorRate'])
  assert.deepEqual(ex.groupBy, ['source', 'client'])
  assert.equal(ex.table.items.length, 2)
  assert.ok(ex.table.total >= 4)
  assert.ok('source' in ex.table.items[0].group && 'client' in ex.table.items[0].group)
  assert.ok(ex.series.length >= 2 && ex.series[0].points.length >= 60)
  assert.deepEqual(Object.keys(ex.series[0].points[0]).sort(), ['errorRate', 'p95', 'requests', 't'])
  const sum = ex.series.reduce((a: number, s: any) => a + s.points.reduce((b: number, p: any) => b + p.requests, 0), 0)
  assert.equal(sum, ex.totals.requests)
  const byType = (await call('GET', `${base}/explore?range=1h&groupBy=type`, { session: owner })).json
  assert.ok(byType.table.items.some((x: any) => x.group.type === 'author'))
  const flat = (await call('GET', `${base}/explore?range=1h`, { session: owner })).json
  assert.equal(flat.series[0].key, 'all')
  for (const qs of ['groupBy=a,b,c', 'groupBy=q', 'metrics=speed', 'groupBy=project']) assert.equal((await call('GET', `${base}/explore?${qs}`, { session: owner })).status, 400, qs)
  assert.equal((await call('GET', `/v1/instance/analytics/explore?range=1h&groupBy=project`, { session: owner })).status, 200)
})

test('usage: months with requests by source, cached share, bytes, MCP calls and a daily content snapshot', async () => {
  const u = (await call('GET', `/v1/projects/${pid}/analytics/usage?months=3&tz=Europe/Bratislava`, { session: owner })).json
  assert.equal(u.items.length, 3)
  const cur = u.items[2]
  assert.equal(cur.current, true)
  assert.ok(cur.requests > 0 && cur.bySource.website >= 3 && cur.mcpCalls >= 1)
  assert.ok(cur.content.some((x: any) => x.dataset === 'production' && x.documents === 2))
  assert.equal(u.current.documents, 3)
  const store = analytics(app).store()
  assert.ok(await store.hasContentDay(pid, new Date().toISOString().slice(0, 10)), 'the snapshot is stored in analytics.db')
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/usage?months=40`, { session: owner })).status, 400)
  const scoped = (await call('GET', `/v1/projects/${pid}/analytics/usage`, { token: tokens.scoped })).json
  assert.ok(scoped.current.datasets.every((x: any) => x.dataset === 'staging'))
})

test('export: every matching row as CSV, NDJSON and JSON, with a descriptive filename', async () => {
  // More rows than one streamed chunk (500).
  const store = analytics(app).store()
  const b = newBatch()
  const now = Date.now()
  for (let i = 0; i < 1200; i++) b.raw.push({ ts: now - 60_000 - i, project: pid, dataset: 'production', method: 'GET', route: '/p/:pid/:ver/data/query/:dataset', grp: 'query', status: 200, ms: 1, bytes: 10, cache: 'hit', principal: 'anonymous', actor: null, actorLabel: null, tool: null, fwAction: null, fwRule: null, ip: null, ua: null, fp: null, params: null, error: null, tag: 'bulk.export', source: 'server', client: 'node/22' })
  store.write(b)
  const base = `/v1/projects/${pid}/analytics/export?range=1h&tag=bulk.export`
  const csv = await call('GET', `${base}&view=requests&format=csv`, { session: owner })
  assert.equal(csv.status, 200)
  assert.match(csv.headers.get('content-type')!, /text\/csv/)
  assert.match(csv.headers.get('content-disposition')!, new RegExp(`separe-${pid}-requests-\\d{4}-\\d{2}-\\d{2}-\\d{4}_`))
  const lines = csv.text.trim().split('\r\n')
  assert.equal(lines.length, 1201)
  assert.ok(lines[0].startsWith('id,time,project,dataset'))
  const nd = await call('GET', `${base}&view=requests&format=ndjson`, { session: owner })
  assert.equal(nd.text.trim().split('\n').length, 1200)
  assert.equal(JSON.parse(nd.text.split('\n')[0]).tag, 'bulk.export')
  const js = await call('GET', `${base}&view=requests&format=json`, { session: owner })
  assert.equal(js.json.items.length, 1200)
  assert.deepEqual(js.json.filters, { tag: ['bulk.export'] })
  assert.ok(js.json.generatedAt && js.json.range.from)
  for (const view of ['routes', 'queries', 'agents', 'explore', 'timeseries', 'usage']) {
    const r = await call('GET', `/v1/projects/${pid}/analytics/export?range=1h&view=${view}&format=json${view === 'explore' ? '&groupBy=source' : ''}`, { session: owner })
    assert.equal(r.status, 200, `${view}: ${r.text.slice(0, 200)}`)
    assert.ok(Array.isArray(r.json.items), view)
  }
  const facets = await call('GET', `/v1/projects/${pid}/analytics/export?range=1h&view=facets&dim=source&format=csv`, { session: owner })
  assert.ok(facets.text.startsWith('value,label,count'))
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/export?view=nope`, { session: owner })).status, 400)
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/export?format=xml`, { session: owner })).status, 400)
  const all = await call('GET', `/v1/projects/${pid}/analytics/export?view=requests&range=1h&tag=bulk.export&format=ndjson`, { session: owner })
  assert.equal(all.text.trim().split('\n').length, 1200)
  // The list routes answer JSON pages only: exports go through …/analytics/export.
  assert.match((await call('GET', `/v1/projects/${pid}/analytics/requests?range=1h&format=csv`, { session: owner })).headers.get('content-type')!, /json/)
})

test('cardinality: at most 200 values per project and hour, the rest is (other)', async () => {
  const c = analytics(app)
  flush()
  for (let i = 0; i < DIM_CAP + 20; i++) await call('GET', `/p/${pid}/v1/data/doc/production/p1?tag=cap.t${i}`)
  flush()
  const f = (await call('GET', `/v1/projects/${pid}/analytics/facets?dim=tag&range=1h&limit=500&tag=cap.*`, { session: owner })).json
  const hourStart = Math.floor(Date.now() / 3600_000) * 3600
  const distinct = (c.store().db.prepare('SELECT count(DISTINCT tag) n FROM dim_hour WHERE project = ? AND bucket = ?').get(pid, hourStart) as any).n
  assert.ok(distinct <= DIM_CAP + 2, String(distinct)) // plus '' (untagged) and "(other)"
  assert.ok(f.items.some((x: any) => x.value === '(other)'))
  // The request log keeps the real value.
  const raw = (await call('GET', `/v1/projects/${pid}/analytics/requests?range=1h&tag=cap.t${DIM_CAP + 19}`, { session: owner })).json
  assert.equal(raw.items.length, 1)
})

/** Read SSE frames from a streamed response until `until` returns true (or the time runs out). */
async function readSse(res: Response, until: (events: { event: string; data: any; id?: string }[]) => boolean, ms = 3000) {
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const events: { event: string; data: any; id?: string }[] = []
  const deadline = Date.now() + ms
  while (Date.now() < deadline && !until(events)) {
    const r = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((ok) => setTimeout(() => ok({ done: true, value: undefined }), deadline - Date.now()))])
    if (r.done) break
    buf += dec.decode(r.value)
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2)
      const e: any = { event: 'message' }
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) e.event = line.slice(7)
        else if (line.startsWith('data: ')) e.data = JSON.parse(line.slice(6))
        else if (line.startsWith('id: ')) e.id = line.slice(4)
      }
      if (e.data !== undefined) events.push(e)
    }
  }
  await reader.cancel()
  return events
}
const openLive = (path: string, opts: { token?: string; session?: Session } = {}) => {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.session) headers.cookie = opts.session.cookie
  return http.request(`http://cms.test${path}`, { headers }) as Promise<Response>
}

test('live: SSE welcome, request rows after a flush, stats, filters and dataset scope', async () => {
  const live = await openLive(`/v1/projects/${pid}/analytics/live?source=server`, { session: owner })
  assert.equal(live.status, 200)
  assert.match(live.headers.get('content-type')!, /text\/event-stream/)
  const scoped = await openLive(`/v1/projects/${pid}/analytics/live`, { token: tokens.scoped })
  setTimeout(async () => {
    await call('GET', qpath('*[_type == "post"]{title}') + '&tag=live.server', { headers: { 'x-separe-client': 'separe-js/0.32.1' } })
    await call('GET', qpath('*[_type == "post"]{title}') + '&tag=live.website', { headers: { origin: 'https://www.example.com' } })
    await call('GET', qpath('*[_type == "post"]', 'staging') + '&tag=live.staging')
    flush()
  }, 50)
  const events = await readSse(live, (ev) => ev.some((e) => e.event === 'request' && e.data.tag === 'live.server') && ev.some((e) => e.event === 'stats' && e.data.items > 0))
  assert.equal(events[0].event, 'welcome')
  assert.deepEqual(events[0].data.filters, { source: ['server'] })
  const reqs = events.filter((e) => e.event === 'request')
  assert.ok(reqs.some((e) => e.data.tag === 'live.server' && Number(e.id) === e.data.id))
  assert.ok(!reqs.some((e) => e.data.source !== 'server'), 'the stream applies its filters')
  assert.ok(events.some((e) => e.event === 'stats' && 'rps' in e.data && 'p95' in e.data))
  const scopedEvents = await readSse(scoped, (ev) => ev.some((e) => e.event === 'request' && e.data.tag === 'live.staging'))
  const sreqs = scopedEvents.filter((e) => e.event === 'request')
  assert.ok(sreqs.length >= 1 && sreqs.every((e) => e.data.dataset === 'staging'), 'dataset scope')
  // Resume: after=<id> sends the newer logged requests first.
  const id = reqs[0].data.id
  const resumed = await readSse(await openLive(`/v1/projects/${pid}/analytics/live?after=${id - 1}`, { session: owner }), (ev) => ev.some((e) => e.event === 'request'))
  assert.ok(resumed.some((e) => e.event === 'request' && e.data.id === id))
  assert.equal(analytics(app).live.size, 0, 'cancelled streams unsubscribe')
})

test('live: at most 5 streams per user, then 429 too_many_connections; shutdown ends streams', async () => {
  const open: Response[] = []
  for (let i = 0; i < 5; i++) { const r = await openLive(`/v1/projects/${pid}/analytics/live`, { token: tokens.analyst }); assert.equal(r.status, 200); open.push(r) }
  const sixth = await openLive(`/v1/projects/${pid}/analytics/live`, { token: tokens.analyst })
  assert.equal(sixth.status, 429)
  assert.equal(((await sixth.json()) as any).error.code, 'too_many_connections')
  assert.equal((await openLive(`/v1/projects/${pid}/analytics/live`, { session: owner })).status, 200, 'the cap is per user or token')
  analytics(app).live.close()
  for (const r of open) {
    const text = await r.text() // ends: the stream was closed
    assert.match(text, /event: goaway/)
  }
  assert.equal(analytics(app).live.size, 0)
})

test('live: the heartbeat re-checks credentials; a revoked token ends the stream with goaway', async () => {
  const beat = LIVE.heartbeatMs
  LIVE.heartbeatMs = 60
  try {
    const r = await call('POST', `/v1/projects/${pid}/tokens`, { session: owner, body: { label: 'live-revoke', permissions: ['analytics:read'] } })
    const keep = await openLive(`/v1/projects/${pid}/analytics/live`, { session: owner })
    const res = await openLive(`/v1/projects/${pid}/analytics/live`, { token: r.json.secret })
    const pings = await readSse(keep, (ev) => ev.filter((e) => e.event === 'ping').length >= 2, 2000)
    assert.ok(pings.filter((e) => e.event === 'ping').length >= 2, 'a valid session keeps its stream through heartbeats')
    assert.equal((await call('DELETE', `/v1/projects/${pid}/tokens/${r.json.token.id}`, { session: owner })).status < 300, true)
    const events = await readSse(res, (ev) => ev.some((e) => e.event === 'goaway'), 2000)
    assert.ok(events.some((e) => e.event === 'goaway' && e.data.reason === 'unauthorized'))
  } finally { LIVE.heartbeatMs = beat }
})

test('denied: every new route without analytics:read, anonymously, and the instance views for non-admins', async () => {
  for (const sub of ['facets?dim=source', 'explore', 'usage', 'export?view=requests', 'live']) {
    assert.equal((await call('GET', `/v1/projects/${pid}/analytics/${sub}`)).status, 401, sub)
    const r = await call('GET', `/v1/projects/${pid}/analytics/${sub}`, { token: tokens.reader })
    assert.equal(r.status, 403, sub)
    assert.ok([401, 403].includes((await call('GET', `/v1/instance/analytics/${sub}`, { token: tokens.analyst })).status), `instance ${sub}`)
  }
  // Dataset scope: the scoped token cannot ask for another dataset, and sees only its own.
  assert.equal((await call('GET', `/v1/projects/${pid}/analytics/explore?dataset=production`, { token: tokens.scoped })).status, 403)
  const ex = (await call('GET', `/v1/projects/${pid}/analytics/explore?range=1h&groupBy=dataset`, { token: tokens.scoped })).json
  assert.ok(ex.table.items.every((x: any) => x.group.dataset === 'staging'))
  const csv = await call('GET', `/v1/projects/${pid}/analytics/export?range=1h&view=requests&format=ndjson`, { token: tokens.scoped })
  assert.ok(csv.text.trim().split('\n').filter(Boolean).every((l) => JSON.parse(l).dataset === 'staging'))
})

test('MCP: query_analytics, get_analytics_usage; filters and paging on list tools; denied without analytics:read', async () => {
  const list = (await call('POST', '/mcp?toolsets=all', { token: tokens.analyst, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools as any[]
  for (const name of ['query_analytics', 'get_analytics_usage']) {
    const t = list.find((x) => x.name === name)
    assert.ok(t, name)
    assert.equal(t.annotations.readOnlyHint, true, name)
    assert.ok(t.description.length > 200, name)
  }
  const ex = await rpc(tokens.analyst, 'query_analytics', { range: '1h', groupBy: ['source'], metrics: ['requests', 'p95'], filters: { tag: 'website.*' }, exclude: { client: 'curl/8' } })
  assert.equal(ex.isError, false, JSON.stringify(ex))
  assert.deepEqual(ex.structuredContent.filters, { tag: ['website.*'], 'not.client': ['curl/8'] })
  assert.ok(ex.structuredContent.table.items.length >= 1)
  // 0.121: the chart's points only on request (they are most of the answer).
  assert.equal(ex.structuredContent.series, undefined)
  const withSeries = await rpc(tokens.analyst, 'query_analytics', { range: '1h', groupBy: ['source'], metrics: ['requests'], series: true, seriesLimit: 1 })
  assert.ok(withSeries.structuredContent.series.length >= 1 && withSeries.structuredContent.series[0].points.length > 0)
  // FAM-11: the top values of a dimension are query_analytics { groupBy: [dim] } (list_analytics_facets is gone).
  const facets = await rpc(tokens.analyst, 'query_analytics', { groupBy: ['client'], range: '1h' })
  assert.ok(JSON.stringify(facets.structuredContent.table.items).includes('separe-js/0.32'))
  assert.equal((await rpc(tokens.analyst, 'list_analytics_facets', { dim: 'client' }))?.isError ?? true, true)
  // 0.121: the endpoints are query_analytics { groupBy: ["method", "route"] } (list_analytics_routes is gone).
  const routes = await rpc(tokens.analyst, 'query_analytics', { range: '1h', groupBy: ['method', 'route'], sort: 'p95', pageSize: 2 })
  assert.equal(routes.structuredContent.table.items.length, 2)
  assert.ok(routes.structuredContent.table.total >= 2)
  assert.equal((await rpc(tokens.analyst, 'list_analytics_routes', {}))?.isError ?? true, true, 'list_analytics_routes is no tool')
  const usage = await rpc(tokens.analyst, 'get_analytics_usage', { months: 2 })
  assert.equal(usage.structuredContent.items.length, 2)
  const reqs = await rpc(tokens.analyst, 'list_analytics_requests', { range: '1h', filters: { source: 'website' }, pageSize: 3 })
  assert.ok(reqs.structuredContent.items.every((x: any) => x.source === 'website'))
  assert.ok(reqs.structuredContent.total >= 1 && reqs.structuredContent.latestId)
  const after = await rpc(tokens.analyst, 'list_analytics_requests', { range: '1h', after: reqs.structuredContent.latestId })
  assert.ok(after.structuredContent.items.every((x: any) => x.id > reqs.structuredContent.latestId))
  const queries = await rpc(tokens.analyst, 'list_analytics_queries', { range: '1h', pageSize: 1, page: 1 })
  assert.equal(queries.structuredContent.items.length, 1)
  const bad = await rpc(tokens.analyst, 'query_analytics', { filters: { colour: 'red' } })
  assert.equal(bad.isError, true)
  for (const name of ['query_analytics', 'get_analytics_usage']) {
    const denied = await rpc(tokens.reader, name, {})
    assert.equal(denied?.isError ?? true, true, name)
  }
})

test('rollup keys: the filterable rollups are written per hour and per minute with every dimension', () => {
  const store = analytics(app).store()
  flush()
  const row = store.db.prepare(`SELECT * FROM dim_hour WHERE project = ? AND tag = 'website.blog.index' LIMIT 1`).get(pid) as any
  assert.ok(row)
  assert.deepEqual([row.source, row.client, row.origin, row.types, row.grp], ['website', 'separe-js/0.32', 'https://www.example.com', 'post', 'query'])
  assert.ok(store.db.prepare(`SELECT 1 FROM dim_minute WHERE project = ? AND tag = 'website.blog.index'`).get(pid))
  assert.ok(SEP)
})

test('demo history: the grouped rollups, caller labels and content snapshots cover the whole history like live recording', async () => {
  const s = new AnalyticsStore(':memory:')
  const now = Date.UTC(2026, 10, 13, 12)
  const n = await generateDemoHistory(s, { projectId: 'demo', now, days: 2, historyDays: 75, tokens: { read: { id: 'tok_r', label: 'Website build' } },
    content: [{ dataset: 'production', documents: 120, assets: 40, assetBytes: 9_000_000 }] })
  const f = { project: 'demo', scope: null }
  const all = { from: now - 78 * 86400_000, to: now }
  // Every request is in both the 0.31 rollups and the grouped ones, over the whole history.
  const legacy = await s.totals(f, all, 'rollup_hour'), grouped = await s.cubeTotals(f, all, 'dim_hour')
  assert.equal(grouped.requests, legacy.requests)
  assert.equal(legacy.requests, n)
  assert.equal(grouped.s5, legacy.s5)
  const old = { from: now - 77 * 86400_000, to: now - 60 * 86400_000 }
  const bySource = Object.fromEntries((await s.cubeGroup(f, old, 'dim_hour', ['source'])).map((x) => [x.key.source, x.metrics.requests]))
  for (const src of ['website', 'server', 'studio', 'mcp']) assert.ok(bySource[src] > 0, `${src} two months ago`)
  assert.ok((await s.cubeGroup(f, old, 'dim_hour', ['tag'])).some((x) => String(x.key.tag).startsWith('website.')))
  assert.equal((await s.actorLabels('demo', ['tok_r'])).get('tok_r')?.label, 'Website build')
  // Daily content snapshots growing to today's counts.
  const days = await s.contentDays('demo', '2026-01-01')
  assert.ok(days.length >= 70)
  assert.equal(days[days.length - 1].documents, 120)
  assert.ok(days[0].documents < 120 && days[0].documents > 0)
  // The per-minute tables only hold the detailed days.
  assert.equal((s.db.prepare('SELECT count(*) c FROM dim_minute WHERE bucket < ?').get((now - 3 * 86400_000) / 1000) as any).c, 0)
  s.close()
})
