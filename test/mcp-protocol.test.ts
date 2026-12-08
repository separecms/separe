// TES-726: the MCP protocol revisions. 2026-07-28 (no handshake, the version and the client's capabilities in every
// request's _meta, server/discover, resultType and the server's identity on every result, cache hints, the
// MCP-Protocol-Version, Mcp-Method and Mcp-Name headers, the Tasks extension, subscriptions/listen, the renumbered
// error codes) next to the handshake revisions, which behave as before. Access, denials and the audit are the same in
// both shapes.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import { handleMcp } from '../src/mcp/server.ts'
import { headerValue, SUPPORTED } from '../src/mcp/protocol.ts'
import { LISTEN } from '../src/mcp/subscriptions.ts'
import { live } from '../src/live/index.ts'
import type { ChatEvent, LlmProvider } from '../src/ai/provider.ts'

class Fake implements LlmProvider {
  name = 'fake'
  model = 'fake-protocol-1'
  async complete(): Promise<never> { throw new Error('not used') }
  async *chat(): AsyncGenerator<ChatEvent> {
    yield { type: 'text', text: 'Report.' }
    yield { type: 'done', result: { stopReason: 'end', model: this.model, provider: this.name, message: { role: 'assistant', content: 'Report.' }, usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, costUsd: 0 }, raw: { stopReason: 'stub', usage: {} } } }
  }
}

const h = await securityHarness()
const { app, call, pid } = h
agents(app).setProvider(new Fake())
after(() => { agents(app).resetProvider(); h.cleanup() })
await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'name', type: 'string' }] }] } } })
await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'p1', _type: 'post', title: 'One' } }] } })

const MODERN = '2026-07-28'
const TASKS = { extensions: { 'io.modelcontextprotocol/tasks': {} } }
const metaOf = (caps: Record<string, unknown> = {}) => ({ 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientInfo': { name: 'protocol-test', version: '1.0.0' }, 'io.modelcontextprotocol/clientCapabilities': caps })
let n = 0
/** A 2026-07-28 request with its headers, as a conforming client sends it. */
async function modern(token: string | null, method: string, params: Record<string, unknown> = {}, o: { caps?: Record<string, unknown>; headers?: Record<string, string>; omit?: string[]; path?: string } = {}) {
  const name = method === 'resources/read' ? params.uri : method.startsWith('tasks/') ? params.taskId : method === 'tools/call' || method === 'prompts/get' ? params.name : undefined
  const headers: Record<string, string> = { 'mcp-protocol-version': MODERN, 'mcp-method': method, ...(typeof name === 'string' ? { 'mcp-name': name } : {}), ...o.headers }
  for (const k of o.omit ?? []) delete headers[k]
  return call('POST', o.path ?? '/mcp', { ...(token ? { token } : { anonymous: true }), headers, body: { jsonrpc: '2.0', id: ++n, method, params: { ...params, _meta: metaOf(o.caps) } } })
}
/** A request of the handshake revisions (no _meta), as clients send it today. */
const legacy = (token: string, method: string, params?: unknown, path = '/mcp') => call('POST', path, { token, body: { jsonrpc: '2.0', id: ++n, method, ...(params ? { params } : {}) } })
const sse = (text: string) => text.split('\n\n').filter((b) => b.includes('data: ')).map((b) => JSON.parse(/^data: (.*)$/m.exec(b)![1]))

const admin = await h.token(['admin'])

test('server/discover: the revisions, the 2026-07-28 capabilities with the Tasks extension, the instructions, cache hints', async () => {
  const r = await modern(admin, 'server/discover')
  assert.equal(r.status, 200, r.text)
  const d = r.json.result
  assert.equal(d.resultType, 'complete')
  assert.deepEqual(d.supportedVersions, [...SUPPORTED])
  assert.deepEqual(d.supportedVersions.slice(0, 2), [MODERN, '2025-11-25'])
  assert.deepEqual(d.capabilities.extensions, { 'io.modelcontextprotocol/tasks': {} })
  assert.deepEqual(d.capabilities.resources, { subscribe: true, listChanged: true })
  assert.deepEqual([d.capabilities.tools, d.capabilities.prompts], [{ listChanged: true }, { listChanged: true }])
  assert.match(d.instructions, /Separe CMS project "Security"/)
  assert.ok(Number.isInteger(d.ttlMs) && d.ttlMs >= 0)
  assert.equal(d.cacheScope, 'private', 'the instructions are this credential\'s')
  assert.equal(d._meta['io.modelcontextprotocol/serverInfo'].name, 'separe')
  assert.equal(r.headers.get('mcp-session-id'), null, 'no session is minted')
  // A write-only token: the tools capability only, and the instructions say why.
  const writeOnly = await h.token(['content:create'], { types: { write: ['lead'] } })
  const w = (await modern(writeOnly, 'server/discover')).json.result
  assert.deepEqual(w.capabilities, { tools: { listChanged: true } })
  assert.match(w.instructions, /write-only/)
})

test('stateless: tools/list and tools/call without initialize; resultType and serverInfo on every result; cache hints on lists', async () => {
  const list = await modern(admin, 'tools/list')
  assert.equal(list.status, 200, list.text)
  const tl = list.json.result
  assert.equal(tl.resultType, 'complete')
  assert.equal(tl.cacheScope, 'private')
  assert.equal(tl.ttlMs, 60_000)
  assert.ok(tl.tools.some((t: any) => t.name === 'query'))
  assert.ok(tl.tools.every((t: any) => t.execution === undefined), '2026-07-28 tools have no execution.taskSupport')
  const r = await modern(admin, 'tools/call', { name: 'query', arguments: { query: 'count(*[_type == "post"])' } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.result.resultType, 'complete')
  assert.equal(r.json.result.isError, false)
  assert.equal(r.json.result._meta['io.modelcontextprotocol/serverInfo'].name, 'separe')
  assert.equal(r.json.result.ttlMs, undefined, 'a tool result is not cacheable')
  // The same without any header (an embedder calling handleMcp): the body decides the revision.
  const direct = await handleMcp(app, app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never, pid), { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: metaOf() } })
  assert.equal((direct.json as any).result.resultType, 'complete')
})

test('resources and prompts: cache hints; resource not found is -32602 in 2026-07-28 and -32002 before', async () => {
  const rl = (await modern(admin, 'resources/list')).json.result
  assert.equal(rl.resultType, 'complete')
  assert.equal(rl.cacheScope, 'private')
  const tpl = (await modern(admin, 'resources/templates/list')).json.result
  assert.equal(tpl.cacheScope, 'public', 'the templates are the same for everyone')
  assert.ok(tpl.ttlMs > 0)
  const read = (await modern(admin, 'resources/read', { uri: 'separe://schema' })).json.result
  assert.equal(read.resultType, 'complete')
  assert.deepEqual([read.ttlMs, read.cacheScope], [0, 'private'])
  assert.equal((await modern(admin, 'resources/read', { uri: 'separe://doc/missing' })).json.error.code, -32602)
  assert.equal((await modern(admin, 'resources/read', { uri: 'separe://nope/schema' })).json.error.code, -32602, 'another project looks like a missing one')
  assert.equal((await legacy(admin, 'resources/read', { uri: 'separe://doc/missing' })).json.error.code, -32002)
  const pl = (await modern(admin, 'prompts/list')).json.result
  assert.equal(pl.resultType, 'complete')
  assert.equal(pl.cacheScope, 'private')
})

test('versions and malformed requests: -32022 with the supported list, -32602 for a missing _meta field, 400', async () => {
  const bad = await call('POST', '/mcp', { token: admin, headers: { 'mcp-protocol-version': '1900-01-01', 'mcp-method': 'tools/list' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { ...metaOf(), 'io.modelcontextprotocol/protocolVersion': '1900-01-01' } } } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, -32022)
  assert.deepEqual(bad.json.error.data, { supported: [...SUPPORTED], requested: '1900-01-01' })
  const noCaps = await call('POST', '/mcp', { token: admin, headers: { 'mcp-protocol-version': MODERN, 'mcp-method': 'tools/list' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } } } })
  assert.equal(noCaps.status, 400)
  assert.equal(noCaps.json.error.code, -32602)
  assert.equal(noCaps.json.error.data.field, 'io.modelcontextprotocol/clientCapabilities')
  const level = await call('POST', '/mcp', { token: admin, headers: { 'mcp-protocol-version': MODERN, 'mcp-method': 'tools/list' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { ...metaOf(), 'io.modelcontextprotocol/logLevel': 'loud' } } } })
  assert.equal(level.json.error.code, -32602)
  // One JSON-RPC message per POST.
  const batch = await call('POST', '/mcp', { token: admin, body: [{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: metaOf() } }] })
  assert.equal(batch.status, 400)
  assert.equal(batch.json.error.code, -32600)
})

test('headers: MCP-Protocol-Version, Mcp-Method and Mcp-Name must match the body (-32020, 400); Base64 names decode', async () => {
  const mismatch = async (o: Parameters<typeof modern>[3], method = 'tools/call', params: Record<string, unknown> = { name: 'query', arguments: { query: 'count(*)' } }) => {
    const r = await modern(admin, method, params, o)
    assert.equal(r.status, 400, r.text)
    assert.equal(r.json.error.code, -32020, r.text)
  }
  await mismatch({ omit: ['mcp-protocol-version'] })
  await mismatch({ headers: { 'mcp-protocol-version': '2025-11-25' } })
  await mismatch({ omit: ['mcp-method'] })
  await mismatch({ headers: { 'mcp-method': 'tools/list' } })
  await mismatch({ omit: ['mcp-name'] })
  await mismatch({ headers: { 'mcp-name': 'publish' } }, 'tools/call')
  await mismatch({ headers: { 'mcp-name': 'separe://llms.txt' } }, 'resources/read', { uri: 'separe://schema' })
  // A modern header on a body without _meta.
  const r = await call('POST', '/mcp', { token: admin, headers: { 'mcp-protocol-version': MODERN }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.deepEqual([r.status, r.json.error.code], [400, -32020])
  // The Base64 sentinel.
  const b64 = `=?base64?${Buffer.from('query').toString('base64')}?=`
  const ok = await modern(admin, 'tools/call', { name: 'query', arguments: { query: 'count(*)' } }, { headers: { 'mcp-name': b64 } })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(headerValue('=?base64?SGVsbG8sIOS4lueVjA==?='), 'Hello, 世界')
  assert.equal(headerValue('line\nbreak'), null)
})

test('removed methods: ping, initialize, logging/setLevel, resources/subscribe, tasks/list, tasks/result are 404 -32601 in 2026-07-28', async () => {
  for (const m of ['ping', 'initialize', 'logging/setLevel', 'resources/subscribe', 'tasks/list', 'tasks/result', 'no/such']) {
    const r = await modern(admin, m, m === 'tasks/result' ? { taskId: 'run_x' } : {})
    assert.equal(r.status, 404, `${m}: ${r.text}`)
    assert.equal(r.json.error.code, -32601, m)
  }
  assert.equal((await modern(admin, 'initialize')).json.error.data.code, 'method_not_in_revision')
})

test('subscriptions/listen: a filter the server honours nothing of is acknowledged empty and ended at once; task ids need the extension', async () => {
  const r = await modern(admin, 'subscriptions/listen', { notifications: { toolsListChanged: false, resourceSubscriptions: ['separe://llms.txt', 'separe://skill/separe-admin', 'https://example.com/x'] } })
  assert.equal(r.status, 200)
  assert.match(r.headers.get('content-type') ?? '', /text\/event-stream/)
  const [ack, end] = sse(r.text)
  assert.equal(ack.method, 'notifications/subscriptions/acknowledged')
  assert.equal(ack.id, undefined)
  assert.deepEqual(ack.params.notifications, {})
  assert.equal(ack.params._meta['io.modelcontextprotocol/subscriptionId'], n)
  assert.equal(end.id, n)
  assert.equal(end.result.resultType, 'complete')
  assert.equal(end.result._meta['io.modelcontextprotocol/subscriptionId'], n)
  const tasks = await modern(admin, 'subscriptions/listen', { notifications: { taskIds: ['run_x'] } })
  assert.deepEqual([tasks.status, tasks.json.error.code], [400, -32021])
  assert.deepEqual(tasks.json.error.data.requiredCapabilities, TASKS)
  assert.equal((await modern(admin, 'subscriptions/listen', {})).json.error.code, -32602)
  for (const notifications of [{ toolsListChanged: 'yes' }, { resourceSubscriptions: 'separe://schema' }, { resourceSubscriptions: Array.from({ length: 101 }, (_, i) => `separe://doc/d${i}`) }]) {
    const bad = await modern(admin, 'subscriptions/listen', { notifications })
    assert.deepEqual([bad.status, bad.json.error.code], [400, -32602], JSON.stringify(notifications))
  }
  assert.equal(live(app).connections().open, 0, 'none of these held a connection slot')
  // The handshake revisions do not have it.
  assert.equal((await legacy(admin, 'subscriptions/listen', { notifications: {} })).json.error.code, -32601)
})

/** Open a subscription and read its messages as they arrive. */
async function listen(token: string, notifications: Record<string, unknown>) {
  const id = ++n
  const res = await h.http.request('http://cms.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'mcp-protocol-version': MODERN, 'mcp-method': 'subscriptions/listen' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'subscriptions/listen', params: { notifications, _meta: metaOf() } }) })
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  let done = false
  const queue: any[] = []
  let pending: ReturnType<typeof reader.read> | null = null
  /** The next message, or null when the stream ended (or nothing came in `ms`). */
  const next = async (ms = 3000): Promise<any> => {
    const until = Date.now() + ms
    for (;;) {
      if (queue.length) return queue.shift()
      if (done || Date.now() > until) return null
      // One read at a time: a read that outlives its wait is the next call's.
      pending ??= reader.read()
      const chunk = await Promise.race([pending, new Promise<null>((r) => setTimeout(() => r(null), Math.max(1, until - Date.now())))])
      if (!chunk) return null
      pending = null
      if (chunk.done) { done = true; continue }
      buf += dec.decode(chunk.value, { stream: true })
      let i
      while ((i = buf.indexOf('\n\n')) >= 0) { const frame = buf.slice(0, i); buf = buf.slice(i + 2); const m = /^data: (.*)$/m.exec(frame); if (m) queue.push(JSON.parse(m[1])) }
    }
  }
  return { id, res, next, ended: () => done, close: () => reader.cancel() }
}

test('subscriptions/listen: an open stream reports document, schema and list changes with the subscription id, to what the credential may read', async () => {
  const before = { ...LISTEN }
  LISTEN.checkMs = 20
  const other = (await call('POST', '/v1/projects', { body: { name: 'Elsewhere' } })).json.project?.id as string
  const reader = await h.token(['content:read'], { types: { read: ['post'] } })
  try {
    const s = await listen(admin, { toolsListChanged: true, promptsListChanged: true, resourcesListChanged: true,
      resourceSubscriptions: ['separe://schema', 'separe://doc/p1', 'separe://doc/drafts.p2', 'separe://llms.txt', `separe://${other}/schema`, 'separe://doc/p1?dataset=nope'] })
    assert.equal(s.res.status, 200)
    assert.match(s.res.headers.get('content-type') ?? '', /text\/event-stream/)
    assert.equal(s.res.headers.get('x-accel-buffering'), 'no')
    const ack = await s.next()
    assert.equal(ack.method, 'notifications/subscriptions/acknowledged')
    assert.deepEqual(ack.params.notifications, { toolsListChanged: true, promptsListChanged: true, resourcesListChanged: true, resourceSubscriptions: ['separe://schema', 'separe://doc/p1', 'separe://doc/drafts.p2'] },
      'the guide, another project and an unknown dataset are not honoured')
    assert.equal(ack.params._meta['io.modelcontextprotocol/subscriptionId'], s.id)
    assert.equal(live(app).connections().open, 1, 'the stream holds a live connection slot')
    assert.equal(await s.next(150), null, 'nothing changed, nothing is sent')

    // A document: the draft and the published version are the same resource; another document is not reported.
    await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'drafts.p1', _type: 'post', title: 'One, edited' } }, { createOrReplace: { _id: 'p3', _type: 'post', title: 'Three' } }] } })
    const first: any[] = []
    for (let m = await s.next(); m; m = await s.next(300)) first.push(m)
    const updated = first.filter((m) => m.method === 'notifications/resources/updated')
    assert.deepEqual(updated.map((m) => [m.params.uri, m.params._meta['io.modelcontextprotocol/subscriptionId'], m.id]), [['separe://doc/p1', s.id, undefined]])
    // The new document is in resources/list.
    const listed = first.filter((m) => m.method === 'notifications/resources/list_changed')
    assert.deepEqual(listed.map((m) => Object.keys(m.params)), [['_meta']])
    assert.equal(first.length, 2, JSON.stringify(first))

    // The schema: its resource, and the tool list (the tools name the project's types).
    await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
      { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'name', type: 'string' }] }, { name: 'event', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
    const got: string[] = []
    for (let m = await s.next(); m; m = await s.next(300)) got.push(m.method === 'notifications/resources/updated' ? `updated ${m.params.uri}` : m.method)
    assert.ok(got.includes('updated separe://schema'), got.join(', '))
    assert.ok(got.includes('notifications/tools/list_changed'), got.join(', '))
    assert.ok(!got.some((g) => g.startsWith('updated separe://doc/')), 'a schema deploy changes no document')

    // What the credential may not read is never reported: a private type's document for a token scoped to posts.
    await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'l1', _type: 'lead', name: 'Secret' } }] } })
    const scoped = await listen(reader, { resourceSubscriptions: ['separe://doc/l1', 'separe://doc/p1'] })
    await scoped.next()
    await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'l1', _type: 'lead', name: 'Secret 2' } }] } })
    assert.equal(await scoped.next(200), null, 'a document of a type outside the token\'s scope')
    await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'p1', _type: 'post', title: 'One again' } }] } })
    assert.equal((await scoped.next()).params.uri, 'separe://doc/p1')

    // Closing the stream is the cancellation: the slot is free again.
    await scoped.close(); await s.close()
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(live(app).connections().open, 0)

    // A write-only token subscribes to nothing it cannot read.
    const writeOnly = await h.token(['content:create'], { types: { write: ['lead'] } })
    const w = await modern(writeOnly, 'subscriptions/listen', { notifications: { resourceSubscriptions: ['separe://schema', 'separe://doc/p1'] } })
    assert.deepEqual(sse(w.text)[0].params.notifications, {})
  } finally { Object.assign(LISTEN, before) }
})

test('subscriptions/listen: the server ends a subscription with the completion result; a revoked credential ends it without one; the connection cap answers 429', async () => {
  const before = { ...LISTEN }
  const hub = live(app)
  const cap = hub.options.maxPerClient
  try {
    LISTEN.checkMs = 20
    LISTEN.maxAgeMs = 120
    const aged = await listen(admin, { toolsListChanged: true })
    await aged.next()
    const end = await aged.next()
    assert.deepEqual([end.id, end.result.resultType, end.result._meta['io.modelcontextprotocol/subscriptionId']], [aged.id, 'complete', aged.id])
    assert.equal(await aged.next(), null)
    assert.ok(aged.ended())

    LISTEN.maxAgeMs = before.maxAgeMs
    const made = await call('POST', `/v1/projects/${pid}/tokens`, { body: { label: 'short-lived', permissions: ['content:read'] } })
    const gone = await listen(made.json.secret, { resourcesListChanged: true })
    await gone.next()
    assert.equal((await call('DELETE', `/v1/projects/${pid}/tokens/${made.json.token.id}`)).status, 200)
    assert.equal(await gone.next(), null, 'no completion result for a credential that is gone')
    assert.ok(gone.ended())
    assert.equal(hub.connections().open, 0)

    hub.options.maxPerClient = 1
    const first = await listen(admin, { toolsListChanged: true })
    await first.next()
    const second = await modern(admin, 'subscriptions/listen', { notifications: { toolsListChanged: true } })
    assert.deepEqual([second.status, second.json.error.code, second.json.error.data.code, second.headers.get('retry-after')], [429, -31029, 'too_many_connections', '10'])
    await first.close()
  } finally { Object.assign(LISTEN, before); hub.options.maxPerClient = cap }
})

test('the handshake revisions behave as before: initialize, ping, no resultType, execution.taskSupport, batches, 202 for notifications', async () => {
  const init = (await legacy(admin, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'old', version: '1' } })).json.result
  assert.equal(init.protocolVersion, '2025-06-18')
  assert.equal(init.resultType, undefined)
  assert.equal((await legacy(admin, 'initialize', { protocolVersion: MODERN })).json.result.protocolVersion, '2025-11-25', 'initialize negotiates a handshake revision')
  assert.deepEqual((await legacy(admin, 'ping')).json.result, {})
  const list = await call('POST', '/mcp?toolsets=core,ai', { token: admin, headers: { 'mcp-protocol-version': '2025-11-25' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.equal(list.json.result.resultType, undefined)
  assert.equal(list.json.result.ttlMs, undefined)
  assert.deepEqual(list.json.result.tools.find((t: any) => t.name === 'start_ai_run').execution, { taskSupport: 'optional' })
  const batch = await call('POST', '/mcp', { token: admin, body: [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }] })
  assert.equal(batch.status, 200)
  assert.equal(batch.json.length, 2)
  assert.equal((await call('POST', '/mcp', { token: admin, body: { jsonrpc: '2.0', method: 'notifications/initialized' } })).status, 202)
  // A handshake revision named in _meta is served like a legacy request.
  const named = await call('POST', '/mcp', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'ping', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2025-11-25' } } } })
  assert.deepEqual(named.json.result, {})
})

test('security in the 2026-07-28 shape: 401 without a token, the same permission checks, write-only tokens, the audit of calls', async () => {
  const anon = await modern(null, 'tools/list')
  assert.equal(anon.status, 401)
  assert.ok(anon.headers.get('www-authenticate'))
  const reader = await h.token(['content:read'])
  const denied = await modern(reader, 'tools/call', { name: 'create_document', arguments: { type: 'post', document: { title: 'No' } } })
  assert.equal(denied.status, 200)
  assert.equal(denied.json.result.isError, true)
  assert.equal(denied.json.result.resultType, 'complete')
  const events: any[] = []
  app.activity.onEntry = (e) => events.push(e)
  try {
    await modern(reader, 'tools/call', { name: 'publish', arguments: { id: 'p1' } })
    assert.ok(events.some((e) => e.action === 'mcp.tool' && e.outcome === 'denied' && e.details?.tool === 'publish'), 'a denied call is audited')
  } finally { app.activity.onEntry = undefined }
  const writeOnly = await h.token(['content:create'], { types: { write: ['lead'] } })
  // TES-728: Separe's own codes of a 2026-07-28 request are outside the JSON-RPC reserved range; the handshake revisions keep theirs.
  assert.equal(anon.json.error.code, -31001)
  assert.equal((await call('POST', '/mcp', { anonymous: true, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.error.code, -32001)
  assert.equal((await modern(writeOnly, 'resources/read', { uri: 'separe://schema' })).json.error.code, -31003)
  assert.equal((await legacy(writeOnly, 'resources/read', { uri: 'separe://schema' })).json.error.code, -32003)
  const outside = await modern(reader, 'tools/list', {}, { path: '/mcp?project=nope' })
  assert.deepEqual([outside.status, outside.json.error.code], [403, -31003])
  // A project the credential does not reach: as if it did not exist.
  const other = (await call('POST', '/v1/projects', { body: { name: 'Other' } })).json.project?.id as string
  assert.ok(other)
  const notMine = await modern(reader, 'resources/read', { uri: `separe://${other}/schema` })
  assert.equal(notMine.json.error.code, -32602)
})

test('Tasks extension: start_ai_run answers a task to a client that declares it, tasks/get polls it, update and cancel acknowledge', async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor', 'contributor', 'viewer'] } } } as never)
  const agent = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { enabled: true, name: 'Reader', slug: 'reader', role: 'contributor', tools: { toolsets: ['core'] } } })
  assert.equal(agent.status, 201, agent.text)
  const token = await h.token(['admin', 'content:read', 'content:write', 'content:publish', 'ai:use'])
  const other = await h.token(['content:read', 'ai:use'])
  const path = '/mcp?toolsets=core,ai'
  const created = await modern(token, 'tools/call', { name: 'start_ai_run', arguments: { agent: 'reader', task: 'Report' } }, { caps: TASKS, path })
  assert.equal(created.status, 200, created.text)
  const task = created.json.result
  assert.equal(task.resultType, 'task')
  assert.match(task.taskId, /^run_/)
  assert.equal(task.status, 'working')
  assert.equal(task.ttlMs, null)
  assert.ok(task.pollIntervalMs > 0)
  // Without the extension: the tool's own result (the run), never a task.
  const plain = await modern(token, 'tools/call', { name: 'start_ai_run', arguments: { agent: 'reader', task: 'Report' } }, { path })
  assert.equal(plain.json.result.resultType, 'complete')
  assert.match(plain.json.result.structuredContent.run.id, /^run_/)
  // The tasks methods need the extension (-32021) and the task id in Mcp-Name.
  const noExt = await modern(token, 'tasks/get', { taskId: task.taskId }, { path })
  assert.deepEqual([noExt.status, noExt.json.error.code], [400, -32021])
  assert.equal((await modern(token, 'tasks/get', { taskId: task.taskId }, { caps: TASKS, path, omit: ['mcp-name'] })).json.error.code, -32020)
  const working = (await modern(token, 'tasks/get', { taskId: task.taskId }, { caps: TASKS, path })).json.result
  assert.deepEqual([working.resultType, working.status, working.result], ['complete', 'working', undefined])
  await agentRunner(app).runToEnd(task.taskId)
  const done = (await modern(token, 'tasks/get', { taskId: task.taskId }, { caps: TASKS, path })).json.result
  assert.equal(done.status, 'completed')
  assert.equal(done.result.resultType, 'complete')
  assert.equal(done.result.isError, false)
  assert.equal(done.result.structuredContent.run.result.answer, 'Report.')
  const upd = await modern(token, 'tasks/update', { taskId: task.taskId, inputResponses: {} }, { caps: TASKS, path })
  assert.equal(upd.json.result.resultType, 'complete')
  assert.equal((await modern(token, 'tasks/update', { taskId: task.taskId }, { caps: TASKS, path })).json.error.code, -32602)
  const cancel = await modern(token, 'tasks/cancel', { taskId: task.taskId }, { caps: TASKS, path })
  assert.equal(cancel.json.result.resultType, 'complete', 'cancelling an ended task is acknowledged')
  // Another credential: the task does not exist (-32602).
  const theirs = await modern(other, 'tasks/get', { taskId: task.taskId }, { caps: TASKS, path })
  assert.equal(theirs.json.error.code, -32602)
  assert.equal(theirs.json.error.data.code, 'ai_run_not_found')
  // Cancelling a running task: acknowledged, and it ends cancelled.
  const second = (await modern(token, 'tools/call', { name: 'start_ai_run', arguments: { agent: 'reader', task: 'Again' } }, { caps: TASKS, path })).json.result
  assert.equal((await modern(token, 'tasks/cancel', { taskId: second.taskId }, { caps: TASKS, path })).json.result.resultType, 'complete')
  assert.equal((await modern(token, 'tasks/get', { taskId: second.taskId }, { caps: TASKS, path })).json.result.status, 'cancelled')
})
