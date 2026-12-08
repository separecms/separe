// TES-008: live content API. The SSE stream (welcome, change events, pings), Last-Event-ID resume, perspective and
// type scoping (private types, read scopes, anonymous callers), the connection cap and the MCP long poll.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { live } from '../src/live/index.ts'
import { anonymousCap } from '../src/live/hub.ts'

const h = await securityHarness()
test.after(() => { live(h.app).close(); h.cleanup() })
const P = `/p/${h.pid}/v1`
const hub = live(h.app)

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
] } } })

interface Frame { event: string; id?: string; data: any }
interface Stream { status: number; headers: Headers; json?: any; next(ms?: number): Promise<Frame>; nextChange(ms?: number): Promise<Frame>; none(ms?: number): Promise<void>; close(): Promise<void> }

/** Open a live stream and read SSE frames from it. */
async function open(path: string, opts: { token?: string; cookie?: string; anonymous?: boolean; headers?: Record<string, string> } = {}): Promise<Stream> {
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.anonymous) headers.cookie = opts.cookie ?? h.owner.cookie
  const res = await h.http.request(`http://cms.test${path}`, { headers })
  if (res.status !== 200) {
    const text = await res.text()
    return { status: res.status, headers: res.headers, json: JSON.parse(text), next: async () => { throw new Error('no stream') }, nextChange: async () => { throw new Error('no stream') }, none: async () => {}, close: async () => {} }
  }
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const frames: Frame[] = []
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null
  const pull = async (ms: number): Promise<boolean> => {
    pending ??= reader.read()
    const timeout = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), ms).unref())
    const r = await Promise.race([pending, timeout])
    if (r === 'timeout') return false
    pending = null
    if (r.done) throw new Error('stream ended')
    buf += dec.decode(r.value, { stream: true })
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i)
      buf = buf.slice(i + 2)
      const f: Partial<Frame> & { lines: string[] } = { event: 'message', lines: [] }
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) f.event = line.slice(7)
        else if (line.startsWith('id: ')) f.id = line.slice(4)
        else if (line.startsWith('data: ')) f.lines.push(line.slice(6))
      }
      if (f.lines.length) frames.push({ event: f.event!, id: f.id, data: JSON.parse(f.lines.join('\n')) })
    }
    return true
  }
  const next = async (ms = 2000): Promise<Frame> => {
    const until = Date.now() + ms
    while (!frames.length) {
      if (!(await pull(Math.max(1, until - Date.now())))) throw new Error('timed out waiting for a frame')
    }
    return frames.shift()!
  }
  return {
    status: res.status, headers: res.headers, next,
    async nextChange(ms = 2000) { for (;;) { const f = await next(ms); if (f.event === 'message') return f } },
    async none(ms = 150) {
      const until = Date.now() + ms
      while (Date.now() < until) {
        if (frames.some((f) => f.event === 'message')) assert.fail(`unexpected event ${JSON.stringify(frames.find((f) => f.event === 'message'))}`)
        await pull(Math.max(1, until - Date.now())).catch(() => false)
      }
      assert.ok(!frames.some((f) => f.event === 'message'), `unexpected event ${JSON.stringify(frames)}`)
    },
    async close() { await reader.cancel().catch(() => {}) },
  }
}

const mutate = async (mutations: unknown[], auth: { token?: string } = {}) => {
  const r = await h.call('POST', `${P}/data/mutate/production`, { ...auth, body: { mutations } })
  assert.equal(r.status, 200, r.text)
  return r.json
}

test('anonymous stream: welcome, then published changes with cache tags; draft edits stay invisible', async () => {
  const s = await open(`${P}/data/live/production`, { anonymous: true })
  assert.equal(s.status, 200)
  assert.match(s.headers.get('content-type')!, /^text\/event-stream/)
  assert.match(s.headers.get('cache-control')!, /no-cache/)
  const w = await s.next()
  assert.equal(w.event, 'welcome')
  assert.equal(w.data.perspective, 'published')
  assert.match(w.data.lastEventId, /^[a-z0-9]+-\d+$/)

  await mutate([{ create: { _id: 'drafts.home', _type: 'page', title: 'Draft' } }])
  await s.none()
  await mutate([{ createOrReplace: { _id: 'home', _type: 'page', title: 'Home' } }])
  const ev = await s.nextChange()
  assert.equal(ev.id, ev.data.id)
  assert.equal(ev.data.type, 'change')
  assert.equal(ev.data.perspective, 'published')
  assert.deepEqual(ev.data.documentIds, ['home'])
  for (const t of ['type:page', 'doc:home', 'ds:production', 'untyped', 'routes'].map((x) => `separe:${h.pid}:${x}`)) assert.ok(ev.data.tags.includes(t), t)
  // Anonymous listeners never learn who wrote or the transaction id.
  assert.equal(ev.data.author, undefined)
  assert.equal(ev.data.transactionId, undefined)
  await s.close()
})

test('drafts need a token; private datasets need one too', async () => {
  const d = await open(`${P}/data/live/production?includeDrafts=true`, { anonymous: true })
  assert.equal(d.status, 401)
  assert.ok(d.json.error.hint)
  const bad = await open(`${P}/data/live/production?perspective=nope`)
  assert.equal(bad.status, 400)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'secret', visibility: 'private' } })).status < 300, true)
  const priv = await open(`${P}/data/live/secret`, { anonymous: true })
  assert.equal(priv.status, 404) // TES-743: like a missing dataset
  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  const wo = await open(`${P}/data/live/production`, { token: writeOnly })
  assert.equal(wo.status, 403)
  assert.equal(wo.json.error.code, 'write_only_token')
})

test('readers on drafts see draft edits with the author; private types reach only those who may read them', async () => {
  const owner = await open(`${P}/data/live/production?includeDrafts=true`)
  const anon = await open(`${P}/data/live/production`, { anonymous: true })
  const noPrivate = await h.token(['content:read'])
  const tok = await open(`${P}/data/live/production?perspective=drafts`, { token: noPrivate })
  for (const s of [owner, anon, tok]) assert.equal((await s.next()).event, 'welcome')

  await mutate([{ patch: { id: 'drafts.home', set: { title: 'Draft 2' } } }])
  const ev = await owner.nextChange()
  assert.equal(ev.data.perspective, 'drafts')
  assert.deepEqual(ev.data.documentIds, ['drafts.home'])
  assert.ok(ev.data.tags.includes(`separe:${h.pid}:doc:home`))
  assert.ok(!ev.data.tags.includes(`separe:${h.pid}:routes`), 'draft-only changes do not touch routes')
  assert.equal(ev.data.author.kind, 'user')
  assert.ok(ev.data.author.name)
  assert.match(ev.data.transactionId, /\w/)
  assert.equal((await tok.nextChange()).data.documentIds[0], 'drafts.home')

  // A private form submission: the owner hears about it, anonymous listeners and tokens without the private grant do not.
  await mutate([{ create: { _id: 'lead1', _type: 'lead', email: 'jane@example.com' } }])
  const lead = await owner.nextChange()
  assert.deepEqual(lead.data.documentIds, ['lead1'])
  await anon.none()
  await tok.none()
  for (const s of [owner, anon, tok]) await s.close()
})

test('scoped roles only hear about the types they may read, on every perspective', async () => {
  const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Pages only', permissions: ['content:read', 'content:write'], types: { read: ['page'], write: ['page'] } } })
  assert.equal(role.status, 201, role.text)
  const m = await h.member('pages@live.test', role.json.role.id)
  const drafts = await open(`${P}/data/live/production?includeDrafts=true`, { cookie: m.cookie })
  const published = await open(`${P}/data/live/production`, { cookie: m.cookie })
  for (const s of [drafts, published]) assert.equal((await s.next()).event, 'welcome')
  await mutate([{ createOrReplace: { _id: 'post1', _type: 'post', title: 'Post' } }])
  await drafts.none()
  await published.none()
  await mutate([{ createOrReplace: { _id: 'about', _type: 'page', title: 'About' } }])
  assert.deepEqual((await drafts.nextChange()).data.documentIds, ['about'])
  assert.deepEqual((await published.nextChange()).data.documentIds, ['about'])
  for (const s of [drafts, published]) await s.close()
})

test('Last-Event-ID resumes missed events; unknown or too old ids get a restart event', async () => {
  const s = await open(`${P}/data/live/production`, { anonymous: true })
  await s.next()
  await mutate([{ createOrReplace: { _id: 'r1', _type: 'page', title: 'One' } }])
  const first = await s.nextChange()
  await s.close()
  // Missed while disconnected: one public change, one private one.
  await mutate([{ createOrReplace: { _id: 'r2', _type: 'page', title: 'Two' } }])
  await mutate([{ create: { _id: 'lead2', _type: 'lead', email: 'x@example.com' } }])
  await mutate([{ createOrReplace: { _id: 'r3', _type: 'page', title: 'Three' } }])
  await new Promise((r) => setImmediate(r))
  const again = await open(`${P}/data/live/production`, { anonymous: true, headers: { 'last-event-id': first.id! } })
  assert.equal((await again.next()).event, 'welcome')
  assert.deepEqual((await again.nextChange()).data.documentIds, ['r2'])
  assert.deepEqual((await again.nextChange()).data.documentIds, ['r3'])
  await again.close()

  // The query parameter works too (EventSource cannot send headers on the first connection).
  const viaQuery = await open(`${P}/data/live/production?lastEventId=${encodeURIComponent(first.id!)}`, { anonymous: true })
  await viaQuery.next()
  assert.deepEqual((await viaQuery.nextChange()).data.documentIds, ['r2'])
  await viaQuery.close()

  const other = await open(`${P}/data/live/production`, { anonymous: true, headers: { 'last-event-id': 'zzzz-1' } })
  await other.next()
  const restart = await other.next()
  assert.equal(restart.event, 'restart')
  assert.equal(restart.data.reason, 'server_restarted')
  await other.close()

  const size = hub.options.bufferSize
  hub.options.bufferSize = 2
  try {
    for (const id of ['o1', 'o2', 'o3', 'o4']) await mutate([{ createOrReplace: { _id: id, _type: 'page', title: id } }])
    await new Promise((r) => setImmediate(r))
    const old = await open(`${P}/data/live/production`, { anonymous: true, headers: { 'last-event-id': first.id! } })
    await old.next()
    const r = await old.next()
    assert.equal(r.event, 'restart')
    assert.equal(r.data.reason, 'history_too_old')
    await old.close()
  } finally { hub.options.bufferSize = size }
})

test('connections are capped per client and released on close', async () => {
  const max = hub.options.maxPerClient
  hub.options.maxPerClient = 2
  try {
    const tok = await h.token(['content:read'])
    const a = await open(`${P}/data/live/production`, { token: tok })
    const b = await open(`${P}/data/live/production`, { token: tok })
    assert.equal(a.status, 200)
    assert.equal(b.status, 200)
    const c = await open(`${P}/data/live/production`, { token: tok })
    assert.equal(c.status, 429)
    assert.equal(c.json.error.code, 'too_many_connections')
    assert.equal(c.headers.get('retry-after'), '10')
    // Another client is not affected.
    const other = await open(`${P}/data/live/production`, { anonymous: true })
    assert.equal(other.status, 200)
    await other.close()
    await a.next(); await a.close()
    await new Promise((r) => setTimeout(r, 20))
    const d = await open(`${P}/data/live/production`, { token: tok })
    assert.equal(d.status, 200, 'a closed stream frees its slot')
    await b.close(); await d.close()
  } finally { hub.options.maxPerClient = max }
})

test('TES-598: anonymous streams from one IPv6 /64 share one connection cap', async () => {
  const max = hub.options.maxPerClient
  hub.options.maxPerClient = 1
  // The socket peer is the client address (no trusted proxy in front).
  const from = (address: string) => h.http.request(`http://cms.test${P}/data/live/production`, {}, { incoming: { socket: { remoteAddress: address } } })
  const open: Response[] = []
  try {
    const a = await from('2001:db8:5:6::1'); open.push(a)
    assert.equal(a.status, 200)
    const b = await from('2001:db8:5:6:ffff::2'); open.push(b)
    assert.equal(b.status, 429, 'another address of the same /64 is the same client')
    const c = await from('2001:db8:5:7::1'); open.push(c)
    assert.equal(c.status, 200, 'the next /64 is another client')
  } finally {
    for (const r of open) await r.body?.cancel().catch(() => {})
    await new Promise((r) => setTimeout(r, 20))
    hub.options.maxPerClient = max
  }
})

test('TES-598: anonymous streams fill at most their share of the pool; members keep slots', async () => {
  const max = hub.options.maxConnections
  const from = (n: number) => h.http.request(`http://cms.test${P}/data/live/production`, {}, { incoming: { socket: { remoteAddress: `2001:db8:${n}::1` } } })
  const held: { close: () => Promise<void> }[] = []
  const anon: Response[] = []
  try {
    const { open: busy, anonymous: anonBusy } = hub.connections()
    hub.options.maxConnections = busy + 10
    const cap = anonymousCap(hub.options.maxConnections)
    assert.ok(cap < hub.options.maxConnections, 'the pool keeps a slot outside the anonymous share')
    let refused: Response | null = null
    for (let n = 1; n <= 20 && !refused; n++) {
      const r = await from(n); anon.push(r)
      if (r.status !== 200) refused = r
    }
    assert.ok(refused, 'anonymous streams are refused before the pool is full')
    assert.equal(refused.status, 429)
    assert.equal((await refused.json()).error.code, 'too_many_connections')
    assert.equal(hub.connections().anonymous, cap, 'anonymous readers hold exactly their share')
    assert.ok(anonBusy <= cap)
    // A member's stream and its presence still get a slot.
    const tok = await h.token(['content:read'])
    const m = await open(`${P}/data/live/production`, { token: tok }); held.push(m)
    assert.equal(m.status, 200, 'a token is admitted while anonymous streams hold their share')
  } finally {
    for (const r of anon) await r.body?.cancel().catch(() => {})
    for (const x of held) await x.close()
    await new Promise((r) => setTimeout(r, 20))
    hub.options.maxConnections = max
  }
})

test('TES-598: the anonymous share of a pool', () => {
  assert.equal(anonymousCap(2000), 1800)
  assert.equal(anonymousCap(10), 9)
  assert.equal(anonymousCap(2), 1)
  assert.equal(anonymousCap(1), 1, 'a pool of one is not reserved')
})

test('pings keep the stream alive; a revoked token is told to go away', async () => {
  const ping = hub.options.pingMs
  hub.options.pingMs = 40
  try {
    const r = await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'revoke-me', permissions: ['content:read'] } })
    const s = await open(`${P}/data/live/production?includeDrafts=true`, { token: r.json.secret })
    assert.equal((await s.next()).event, 'welcome')
    assert.equal((await s.next()).event, 'ping')
    assert.equal((await h.call('DELETE', `/v1/projects/${h.pid}/tokens/${r.json.token.id}`)).status < 300, true)
    let f = await s.next()
    while (f.event === 'ping') f = await s.next()
    assert.equal(f.event, 'goaway')
    assert.equal(f.data.reason, 'unauthorized')
    await s.close()
  } finally { hub.options.pingMs = ping }
})

test('changes made without commit events (bulk import) arrive as one dataset-wide event', async () => {
  const s = await open(`${P}/data/live/production?includeDrafts=true`)
  await s.next()
  await new Promise((r) => setTimeout(r, 1100)) // the poller records the current state first
  const ds = h.app.dataset(h.app.project(h.pid))
  h.app.store.commit(ds, { transactionId: 'bulk1', author: 'system', upserts: [{ _id: 'bulk', _type: 'page', title: 'Bulk', _rev: 'bulk1', _createdAt: '', _updatedAt: '' } as any], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 0 })
  const ev = await s.nextChange(3000)
  assert.equal(ev.data.scope, 'dataset')
  assert.ok(ev.data.tags.includes(`separe:${h.pid}`))
  assert.deepEqual(ev.data.documentIds, [])
  await s.close()
})

test('MCP wait_for_changes long-polls the same events (read-only, annotated)', async () => {
  const tok = await h.token(['content:read', 'content:write'])
  const rpc = async (method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const tools = await rpc('tools/list')
  const tool = tools.result.tools.find((t: any) => t.name === 'wait_for_changes')
  assert.ok(tool, 'listed')
  assert.equal(tool.annotations.readOnlyHint, true)
  assert.equal(tool.annotations.destructiveHint, false)

  const empty = await rpc('tools/call', { name: 'wait_for_changes', arguments: { timeoutSeconds: 1 } })
  const e = JSON.parse(empty.result.content[0].text)
  assert.equal(e.timedOut, true)
  assert.deepEqual(e.events, [])

  const waiting = rpc('tools/call', { name: 'wait_for_changes', arguments: { since: e.cursor, timeoutSeconds: 5, types: ['page'] } })
  await new Promise((r) => setTimeout(r, 50))
  await mutate([{ createOrReplace: { _id: 'drafts.mcp', _type: 'page', title: 'From a person' } }])
  const got = JSON.parse((await waiting).result.content[0].text)
  assert.equal(got.timedOut, false)
  assert.deepEqual(got.events[0].documentIds, ['drafts.mcp'])
  assert.equal(got.events[0].author.kind, 'user')

  // A change made between calls is returned at once when the cursor is passed back.
  await mutate([{ createOrReplace: { _id: 'drafts.mcp', _type: 'page', title: 'Again' } }])
  await new Promise((r) => setImmediate(r))
  const t0 = Date.now()
  const later = JSON.parse((await rpc('tools/call', { name: 'wait_for_changes', arguments: { since: got.cursor, timeoutSeconds: 5 } })).result.content[0].text)
  assert.ok(Date.now() - t0 < 1000)
  assert.deepEqual(later.events[0].documentIds, ['drafts.mcp'])

  const stale = JSON.parse((await rpc('tools/call', { name: 'wait_for_changes', arguments: { since: 'zzzz-1', timeoutSeconds: 1 } })).result.content[0].text)
  assert.equal(stale.restart, 'server_restarted')
})

test('TES-284: wait_for_changes long polls count against the per-credential live cap', async () => {
  const max = hub.options.maxPerClient
  hub.options.maxPerClient = 2
  try {
    const tok = await h.token(['content:read'])
    const rpc = async (args: Record<string, unknown>) => (await h.call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wait_for_changes', arguments: args } } })).json.result
    // One SSE stream and one waiting call fill the cap of 2 for this token.
    const stream = await open(`${P}/data/live/production`, { token: tok })
    assert.equal(stream.status, 200)
    const waiting = rpc({ timeoutSeconds: 2 })
    await new Promise((r) => setTimeout(r, 50))
    const denied = await rpc({ timeoutSeconds: 1 })
    assert.equal(denied.isError, true)
    const err = JSON.parse(denied.content[0].text).error
    assert.equal(err.code, 'too_many_connections')
    assert.match(err.hint, /since/)
    // Streams are refused too while the waiter holds its slot.
    const third = await open(`${P}/data/live/production`, { token: tok })
    assert.equal(third.status, 429)
    // Another credential is not affected.
    const other = await h.token(['content:read'])
    const free = (await h.call('POST', '/mcp?toolsets=all', { token: other, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wait_for_changes', arguments: { timeoutSeconds: 1 } } } })).json.result
    assert.equal(free.isError, false)
    // A call with events ready returns them without needing a slot.
    const head = JSON.parse((await waiting).content[0].text)
    assert.equal(head.timedOut, true)
    await mutate([{ createOrReplace: { _id: 'drafts.capped', _type: 'page', title: 'Capped' } }])
    await new Promise((r) => setImmediate(r))
    const ready = JSON.parse((await rpc({ since: head.cursor, timeoutSeconds: 1 })).content[0].text)
    assert.deepEqual(ready.events[0].documentIds, ['drafts.capped'])
    // The finished poll released its slot.
    const again = await rpc({ timeoutSeconds: 1 })
    assert.equal(again.isError, false)
    await stream.close()
  } finally { hub.options.maxPerClient = max }
})

test('SDK client.live.events(): async iterator, tag filter, reconnects with Last-Event-ID', async () => {
  const { createClient } = await import('../sdk/index.js')
  const tok = await h.token(['content:read'])
  const fetchIn = (url: string, init: RequestInit) => h.http.request(url, init)
  const client = createClient({ apiHost: 'http://cms.test', projectId: h.pid, dataset: 'production', token: tok, fetch: fetchIn as any })
  const stream = client.live.events({ includeDrafts: true, tags: [`separe:${h.pid}:type:page`] })
  const it = stream[Symbol.asyncIterator]()
  const welcome = (await it.next()).value
  assert.equal(welcome.type, 'welcome')
  assert.equal(welcome.perspective, 'drafts')
  await mutate([{ createOrReplace: { _id: 'drafts.p2', _type: 'post', title: 'filtered out' } }])
  await mutate([{ createOrReplace: { _id: 'drafts.sdk', _type: 'page', title: 'SDK' } }])
  const ev = (await it.next()).value
  assert.equal(ev.type, 'change')
  assert.deepEqual(ev.documentIds, ['drafts.sdk'])
  assert.equal(stream.lastEventId, ev.id)
  // The server ends every stream (e.g. a restart of the listener); a change made meanwhile still arrives.
  hub.close('test')
  await mutate([{ createOrReplace: { _id: 'drafts.sdk2', _type: 'page', title: 'While reconnecting' } }])
  let next = (await it.next()).value
  if (next.type === 'welcome') next = (await it.next()).value
  assert.equal(next.type, 'change')
  assert.deepEqual(next.documentIds, ['drafts.sdk2'])
  stream.close()
  assert.equal((await it.next()).done, true)

  // Fatal errors (no permission for drafts) are thrown, not retried.
  const anon = createClient({ apiHost: 'http://cms.test', projectId: h.pid, dataset: 'production', fetch: fetchIn as any })
  await assert.rejects(async () => { for await (const _ of anon.live.events({ includeDrafts: true })) break }, (e: any) => e.status === 401)
})

test('TES-283: live events are signed with the preview secret; the revalidation action accepts only proven tags', async () => {
  const { liveSignature } = await import('../src/live/index.ts')
  const { verifiedLiveTags, proofOf, startLive } = await import('../sdk/next/live-core.js')
  const { revalidateSepareTags } = await import('../sdk/next/live-actions.js')
  const { createClient } = await import('../sdk/index.js')
  const secret = 'live-preview-secret-283'
  const setSecret = async (v: string | null) => assert.ok((await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { preview: v ? { secret: v } : null } } })).status < 300)

  // Without a preview secret events carry no signature.
  const plain = await open(`${P}/data/live/production`, { anonymous: true })
  await plain.next()
  await mutate([{ createOrReplace: { _id: 'sig0', _type: 'page', title: 'unsigned' } }])
  assert.equal((await plain.nextChange()).data.sig, undefined)
  await plain.close()

  await setSecret(secret)
  try {
    const s = await open(`${P}/data/live/production`, { anonymous: true })
    await s.next()
    await mutate([{ createOrReplace: { _id: 'sig1', _type: 'page', title: 'signed' } }])
    const ev = (await s.nextChange()).data
    assert.equal(typeof ev.sig, 'string')
    assert.equal(ev.sig, liveSignature(secret, ev))
    await s.close()

    // The action side: the right secret proves the event's tags (with the app prefix), once.
    const tags = await verifiedLiveTags([proofOf(ev)], secret, { prefix: 'site' })
    assert.ok(tags.has('site:doc:sig1') && tags.has('site:type:page'), [...tags].join())
    assert.equal((await verifiedLiveTags([proofOf(ev)], secret, { prefix: 'site' })).size, 0, 'a replayed event proves nothing')
    // A wrong secret, a changed tag list, a widened scope or an old event prove nothing.
    await mutate([{ createOrReplace: { _id: 'sig2', _type: 'post', title: 'x' } }])
    const s2 = await open(`${P}/data/live/production`, { anonymous: true, headers: { 'last-event-id': ev.id } })
    await s2.next()
    const ev2 = (await s2.nextChange()).data
    await s2.close()
    assert.equal((await verifiedLiveTags([proofOf(ev2)], 'other-secret')).size, 0)
    assert.equal((await verifiedLiveTags([{ ...proofOf(ev2), tags: [...ev2.tags, `separe:${h.pid}:type:secret`] }], secret)).size, 0)
    assert.equal((await verifiedLiveTags([{ ...proofOf(ev2), scope: 'dataset' }], secret)).size, 0)
    assert.equal((await verifiedLiveTags([proofOf(ev2)], secret, { now: Date.parse(ev2.at) + 6 * 60_000 })).size, 0)
    assert.ok((await verifiedLiveTags([proofOf(ev2)], secret)).has(`separe:${h.pid}:type:post`))

    // A signed restart proves "everything" once per stream position.
    const r = await open(`${P}/data/live/production`, { anonymous: true, headers: { 'last-event-id': 'zzzz-1' } })
    await r.next()
    const restart = (await r.next()).data
    await r.close()
    assert.equal(restart.type, 'restart')
    assert.deepEqual(restart.tags, [`separe:${h.pid}`], 'a restart names the project root tag')
    assert.equal(restart.sig, liveSignature(secret, restart))
    assert.equal((await verifiedLiveTags([{ ...proofOf(restart), tags: ['separe:other'] }], secret)).size, 0, 'the root tag is signed')
    assert.deepEqual([...(await verifiedLiveTags([proofOf(restart)], secret))], [`separe:${h.pid}`])
    assert.equal((await verifiedLiveTags([proofOf({ ...restart })], secret)).size, 0)

    // The public server action: with the secret configured, unsigned or forged tags are refused.
    const env = { live: process.env.SEPARE_LIVE_SECRET, preview: process.env.SEPARE_PREVIEW_SECRET }
    process.env.SEPARE_PREVIEW_SECRET = secret
    delete process.env.SEPARE_LIVE_SECRET
    try {
      assert.deepEqual(await revalidateSepareTags([`separe:${h.pid}`, `separe:${h.pid}:type:page`]), { revalidated: [], rejected: 2 })
      const forged = { type: 'change', id: 'x-1', at: new Date().toISOString(), tags: [`separe:${h.pid}:type:page`], sig: 'AAAA' }
      assert.deepEqual(await revalidateSepareTags([`separe:${h.pid}:type:page`], { events: [forged] } as any), { revalidated: [], rejected: 1 })
      // A valid event expires all of its tags even when the caller asks for none (a replay cannot use it up silently):
      // the action reaches next/cache, which this test environment does not have.
      const fresh = { type: 'change' as const, id: 'x-283', at: new Date().toISOString(), tags: [`separe:${h.pid}:type:page`] }
      await assert.rejects(revalidateSepareTags([], { events: [{ ...fresh, sig: liveSignature(secret, fresh) }] }), (e: any) => /next\/cache|next/.test(String(e?.message)))
      assert.deepEqual(await revalidateSepareTags([], { events: [{ ...fresh, sig: liveSignature(secret, fresh) }] }), { revalidated: [] }, 'used once')
    } finally {
      for (const [k, v] of [['SEPARE_LIVE_SECRET', env.live], ['SEPARE_PREVIEW_SECRET', env.preview]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    }

    // <SepareLive/>'s core hands the signed events to the action with the tags.
    const client = createClient({ apiHost: 'http://cms.test', projectId: h.pid, dataset: 'production', fetch: ((u: string, i: RequestInit) => h.http.request(u, i)) as any })
    const calls: any[] = []
    const stop = startLive({ client, debounceMs: 20, revalidate: async (t: string[], proof: any) => { calls.push({ t, proof }) }, refresh: () => {} })
    await new Promise((r) => setTimeout(r, 50))
    await mutate([{ createOrReplace: { _id: 'sig3', _type: 'page', title: 'y' } }])
    for (let i = 0; i < 50 && !calls.length; i++) await new Promise((r) => setTimeout(r, 20))
    stop()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].proof.events.length, 1)
    assert.ok((await verifiedLiveTags(calls[0].proof.events, secret)).has(`separe:${h.pid}:doc:sig3`))
  } finally { await setSecret(null) }
})

test('Next live core: revalidates the event tags (app prefix) once per burst, then refreshes', async () => {
  const { createClient } = await import('../sdk/index.js')
  const { startLive, liveTagsFor } = await import('../sdk/next/live-core.js')
  const { createFetchHelpers } = await import('../sdk/next/fetch.js') // what defineLive() returns, minus <SepareLive/> (react)
  const client = createClient({ apiHost: 'http://cms.test', projectId: h.pid, dataset: 'production', fetch: ((u: string, i: RequestInit) => h.http.request(u, i)) as any })
  const revalidated: string[][] = []
  let refreshed = 0
  const stop = startLive({ client, tagPrefix: 'site', debounceMs: 30, revalidate: async (tags: string[]) => { revalidated.push(tags) }, refresh: () => { refreshed++ } })
  await new Promise((r) => setTimeout(r, 50))
  await mutate([{ createOrReplace: { _id: 'n1', _type: 'page', title: 'A' } }, { createOrReplace: { _id: 'n2', _type: 'post', title: 'B' } }])
  await mutate([{ createOrReplace: { _id: 'n3', _type: 'page', title: 'C' } }])
  for (let i = 0; i < 50 && !refreshed; i++) await new Promise((r) => setTimeout(r, 20))
  stop()
  assert.equal(refreshed, 1, 'one refresh for the burst')
  const tags = revalidated.flat()
  for (const t of ['site:type:page', 'site:type:post', 'site:doc:n1', 'site:doc:n3', 'site:untyped']) assert.ok(tags.includes(t), t)
  assert.ok(!tags.some((t) => t.startsWith('separe') || t.includes(':ds:')), tags.join())
  assert.deepEqual(liveTagsFor({ type: 'change', scope: 'dataset', tags: ['separe:p1', 'separe:p1:ds:production', 'separe:p1:untyped'] } as any, 'site'), ['site'])
  assert.deepEqual(liveTagsFor({ type: 'change', scope: 'dataset', tags: ['separe:p1', 'separe:p1:ds:production', 'separe:p1:untyped'] } as any), ['separe:p1'])
  assert.deepEqual(liveTagsFor({ type: 'change', tags: ['separe:p1:ds:production', 'separe:p1:type:post'] } as any), ['separe:p1:type:post'])

  // separeFetch tags untyped queries so they match every change event.
  const calls: any[] = []
  const { separeFetch } = createFetchHelpers({ client: { config: () => ({ projectId: 'p1' }), fetch: async (_q: string, _p: unknown, o: unknown) => { calls.push(o); return null } } as any, draftMode: async () => ({ isEnabled: false }) as any })
  await separeFetch({ query: '*[slug.current == $s][0]', params: { s: 'x' } })
  assert.deepEqual(calls[0].next.tags, ['separe:p1', 'separe:p1:untyped'])
})

test('OO: asset uploads, metadata edits and deletes reach the Studio stream with the asset type tag', async () => {
  const sharp = (await import('sharp')).default
  const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#3366cc' } }).png().toBuffer()
  const s = await open(`${P}/data/live/production?perspective=raw`)
  assert.equal((await s.next()).event, 'welcome')
  const tag = (t: string) => `separe:${h.pid}:type:${t}`

  const up = await h.call('POST', `${P}/assets/images/production?filename=live.png`, { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, up.text)
  const id = up.json.document._id as string
  let ev = await s.nextChange()
  assert.deepEqual(ev.data.documentIds, [id])
  assert.ok(ev.data.tags.includes(tag('separe.imageAsset')), ev.data.tags.join())

  const patch = await h.call('PATCH', `${P}/assets/production/${id}`, { body: { altText: 'A blue rectangle' } })
  assert.equal(patch.status, 200, patch.text)
  ev = await s.nextChange()
  assert.deepEqual(ev.data.documentIds, [id])
  assert.ok(ev.data.tags.includes(tag('separe.imageAsset')))
  assert.ok(ev.data.transactionId, 'the Studio uses it to tell its own writes from others')

  const del = await h.call('DELETE', `${P}/assets/production/${id}`)
  assert.equal(del.status, 200, del.text)
  ev = await s.nextChange()
  assert.ok(ev.data.tags.includes(tag('separe.imageAsset')))
  await s.close()
})
