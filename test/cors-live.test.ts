// TES-334: CORS origins added or removed through `POST/DELETE /v1/projects/:pid/cors` apply at once to every
// delivery route, the live content stream (SSE) included. The live route returns its own Response object; the CORS
// headers set by the middleware before it ran used to be dropped, so browsers blocked the stream for every origin.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { live } from '../src/live/index.ts'

const h = await securityHarness()
test.after(() => { live(h.app).close(); h.cleanup() })
const P = `/p/${h.pid}/v1`
const SITE = 'http://localhost:3999'
const OTHER = 'http://other.example'

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
] } } })

/** An anonymous request from a website origin (the response body is cancelled: a live stream never ends). */
async function fromSite(path: string, origin: string, init: { method?: string; headers?: Record<string, string> } = {}) {
  const res = await h.http.request(`http://cms.test${path}`, { method: init.method ?? 'GET', headers: { origin, ...init.headers } })
  const status = res.status
  const headers = res.headers
  const type = headers.get('content-type') ?? ''
  if (type.startsWith('text/event-stream')) await res.body?.cancel().catch(() => {})
  else await res.text()
  return { status, headers, type }
}

const LIVE = `${P}/data/live/production`
const QUERY = `${P}/data/query/production?query=${encodeURIComponent('*[_type == "page"]')}`

test('an origin not in the list is refused on the live stream and on queries', async () => {
  for (const path of [LIVE, QUERY]) {
    const r = await fromSite(path, SITE)
    assert.equal(r.status, 403, path)
    assert.equal(r.headers.get('access-control-allow-origin'), null)
  }
})

test('adding an origin through the API allows it at once on the live stream, queries and preflights', async () => {
  // Warm every path first: whatever is cached must not outlive the change.
  await fromSite(LIVE, SITE)
  await fromSite(QUERY, SITE)
  const add = await h.call('POST', `/v1/projects/${h.pid}/cors`, { body: { origin: SITE } })
  assert.equal(add.status, 201)

  const stream = await fromSite(LIVE, SITE)
  assert.equal(stream.status, 200)
  assert.ok(stream.type.startsWith('text/event-stream'))
  assert.equal(stream.headers.get('access-control-allow-origin'), SITE, 'the live stream carries the CORS header')
  assert.match(stream.headers.get('vary') ?? '', /Origin/, 'Vary keeps Origin next to the stream\'s own values')
  assert.match(stream.headers.get('vary') ?? '', /Authorization/)

  const q = await fromSite(QUERY, SITE)
  assert.equal(q.status, 200)
  assert.equal(q.headers.get('access-control-allow-origin'), SITE)

  const pre = await fromSite(LIVE, SITE, { method: 'OPTIONS', headers: { 'access-control-request-method': 'GET', 'access-control-request-headers': 'last-event-id' } })
  assert.equal(pre.status, 204)
  assert.equal(pre.headers.get('access-control-allow-origin'), SITE)
  assert.match(pre.headers.get('access-control-allow-headers') ?? '', /Last-Event-ID/)
  // TES-361: the SDK's client name and the request tag header are allowed cross-origin.
  assert.match(pre.headers.get('access-control-allow-headers') ?? '', /X-Separe-Client/)
  assert.match(pre.headers.get('access-control-allow-headers') ?? '', /X-Separe-Tag/)

  // Another origin is still refused.
  assert.equal((await fromSite(LIVE, OTHER)).status, 403)
})

test('"allow credentials" applies to the live stream', async () => {
  const add = await h.call('POST', `/v1/projects/${h.pid}/cors`, { body: { origin: SITE, allowCredentials: true } })
  assert.equal(add.status, 201)
  const stream = await fromSite(LIVE, SITE)
  assert.equal(stream.status, 200)
  assert.equal(stream.headers.get('access-control-allow-credentials'), 'true')
})

test('removing an origin through the API refuses it at once on the live stream and queries', async () => {
  const list = await h.call('GET', `/v1/projects/${h.pid}/cors`)
  const rule = list.json.origins.find((o: { origin: string }) => o.origin === SITE)
  assert.ok(rule)
  // Warm the cache with the allowed origin first.
  assert.equal((await fromSite(LIVE, SITE)).status, 200)
  const del = await h.call('DELETE', `/v1/projects/${h.pid}/cors/${rule.id}`)
  assert.equal(del.status, 200)

  const stream = await fromSite(LIVE, SITE)
  assert.equal(stream.status, 403)
  assert.equal(stream.headers.get('access-control-allow-origin'), null)
  assert.equal((await fromSite(QUERY, SITE)).status, 403)
  const pre = await fromSite(LIVE, SITE, { method: 'OPTIONS', headers: { 'access-control-request-method': 'GET' } })
  assert.equal(pre.status, 403)
})

test('a wildcard origin applies to anonymous live streams', async () => {
  const add = await h.call('POST', `/v1/projects/${h.pid}/cors`, { body: { origin: '*' } })
  assert.equal(add.status, 201)
  const stream = await fromSite(LIVE, OTHER)
  assert.equal(stream.status, 200)
  assert.equal(stream.headers.get('access-control-allow-origin'), '*')
  const rule = add.json.origins.find((o: { origin: string }) => o.origin === '*')
  await h.call('DELETE', `/v1/projects/${h.pid}/cors/${rule.id}`)
  assert.equal((await fromSite(LIVE, OTHER)).status, 403)
})
