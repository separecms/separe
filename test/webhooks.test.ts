// TES-147: `separe-dataset` header, deliveries enqueued inside the commit transaction (outbox), camelCase delivery log.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { deliver, pruneDeliveries, DELIVERY_RETENTION_DAYS } from '../src/webhooks/worker.ts'
import { signBody } from '../src/channels/transport.ts'

// The receiver below listens on 127.0.0.1; webhooks to private addresses need the explicit opt-in (TES-212).
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
const dir = mkdtempSync(join(tmpdir(), 'separe-webhooks-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-wh'
const http = createHttpApp(app)
let cookie = '', csrf = '', pid = ''

// A local receiver that records requests.
const received: { headers: IncomingHttpHeaders; body: string }[] = []
const receiver = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => { received.push({ headers: req.headers, body }); res.writeHead(200).end('ok') })
})
await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r))
const hookUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`
test.after(() => { receiver.close(); rmSync(dir, { recursive: true, force: true }) })

async function call(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { cookie, 'x-csrf-token': csrf }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json }
}
const actions = (list: unknown[]) => call('POST', `/p/${pid}/v1/data/actions/production`, { actions: list })
const deliveryRows = (hookId: string) => app.admin.db.prepare('SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY created_at, rowid').all(hookId) as Record<string, any>[]

test('setup: project, schema and a webhook with a dereferencing projection', async () => {
  const s = await call('POST', '/v1/auth/setup', { setupToken: 'setup-wh', email: 'owner@test.dev', password: 'password1234', projectName: 'Hooks' })
  assert.equal(s.status, 201)
  csrf = s.json.csrfToken
  pid = s.json.project.id
  const schema = await call('POST', `/v1/projects/${pid}/schema/deploy`, { schema: { types: [
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'author', type: 'reference', to: [{ type: 'author' }] }] },
  ] } })
  assert.equal(schema.status, 200, JSON.stringify(schema.json))
})

test('deliveries carry separe-dataset and are enqueued in the commit transaction', async () => {
  const created = (await call('POST', `/v1/projects/${pid}/hooks`, { name: 'site', url: hookUrl, filter: '_type == "post"', projection: '{_id, title, "author": author->name}' })).json
  const hook = { ...created.hook, secret: created.secret as string } // the secret once, next to the webhook
  // Observe the outbox: the insert must run inside the open transaction of the content commit.
  const enqueue = app.admin.enqueueDelivery.bind(app.admin)
  const seen: boolean[] = []
  app.admin.enqueueDelivery = (d) => { seen.push(app.admin.db.isTransaction); enqueue(d) }
  try {
    // Author and post are published in one transaction: the projection's `->` must see the author (overlay).
    const r = await actions([
      { actionType: 'sanity.action.document.create', publishedId: 'ada', attributes: { _type: 'author', name: 'Ada' } },
      { actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'Hello', author: 'ada' } },
      { actionType: 'sanity.action.document.publish', publishedId: 'ada' }, { actionType: 'sanity.action.document.publish', publishedId: 'p1' },
    ])
    assert.equal(r.status, 200, JSON.stringify(r.json))
  } finally {
    app.admin.enqueueDelivery = enqueue
  }
  assert.deepEqual(seen, [true], 'one delivery, enqueued inside the transaction')
  const rows = deliveryRows(hook.id)
  assert.equal(rows.length, 1)
  assert.deepEqual(JSON.parse(rows[0].body), { _id: 'p1', title: 'Hello', author: 'Ada', _operation: 'published' })
  const tx = app.admin.db.prepare('SELECT id FROM transactions WHERE id = ?').get(rows[0].transaction_id)
  assert.ok(tx, 'delivery points at the committed transaction')

  // Send it and check the headers.
  const due = app.admin.dueDeliveries().find((d) => d.id === rows[0].id)!
  await deliver(app.admin, due)
  const got = received.at(-1)!
  assert.equal(got.headers['separe-dataset'], 'production')
  assert.equal(got.headers['separe-project-id'], pid)
  assert.equal(got.headers['separe-operation'], 'published')
  const t = /t=(\d+)/.exec(String(got.headers['separe-signature']))![1]
  assert.equal(got.headers['separe-signature'], signBody(hook.secret, got.body, Number(t)))

  // The test endpoint sends the dataset too.
  const before = received.length
  assert.equal((await call('POST', `/v1/projects/${pid}/hooks/${hook.id}/test`)).json.status, 200)
  assert.equal(received.length, before + 1)
  assert.equal(received.at(-1)!.headers['separe-dataset'], 'production')
})

test('a failing outbox rolls the content write back (no published change without its delivery)', async () => {
  const hook = app.admin.hooks(pid).find((h) => h.name === 'site')!
  const n = deliveryRows(hook.id).length
  const enqueue = app.admin.enqueueDelivery.bind(app.admin)
  app.admin.enqueueDelivery = () => { throw new Error('disk full') }
  try {
    const r = await actions([{ actionType: 'sanity.action.document.create', publishedId: 'p2', attributes: { _type: 'post', title: 'Lost?' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' }])
    assert.equal(r.status, 500)
  } finally {
    app.admin.enqueueDelivery = enqueue
  }
  assert.equal(deliveryRows(hook.id).length, n)
  assert.equal(app.store.load(app.dataset(app.project(pid))).has('p2'), false, 'in-memory state unchanged')
  assert.equal(app.admin.db.prepare("SELECT count(*) AS n FROM documents WHERE id = 'p2'").get()!.n, 0, 'no row committed')
  // The same write succeeds once the outbox works again.
  const ok = await actions([{ actionType: 'sanity.action.document.create', publishedId: 'p2', attributes: { _type: 'post', title: 'Saved' } }, { actionType: 'sanity.action.document.publish', publishedId: 'p2' }])
  assert.equal(ok.status, 200)
  assert.equal(deliveryRows(hook.id).length, n + 1)
})

test('unpublish keeps its event type when computed before the commit', async () => {
  const hook = (await call('POST', `/v1/projects/${pid}/hooks`, { name: 'ops', url: hookUrl, events: ['unpublished', 'deleted'] })).json.hook
  assert.equal((await actions([{ actionType: 'sanity.action.document.unpublish', publishedId: 'p2' }])).status, 200)
  assert.equal((await actions([{ actionType: 'sanity.action.document.delete', publishedId: 'p1' }])).status, 200)
  assert.deepEqual(deliveryRows(hook.id).map((r) => [r.operation, r.document_id]), [['unpublished', 'p2'], ['deleted', 'p1']])
})

test('delivery log uses camelCase and shows the receiver\'s last answer', async () => {
  const hook = app.admin.hooks(pid).find((h) => h.name === 'site')!
  const r = await call('GET', `/v1/projects/${pid}/hooks/${hook.id}/deliveries`)
  assert.equal(r.status, 200)
  const d = r.json.deliveries.find((x: any) => x.status === 'succeeded')
  assert.ok(d, JSON.stringify(r.json.deliveries))
  for (const k of ['id', 'transactionId', 'documentId', 'operation', 'status', 'attempts', 'lastStatus', 'lastError', 'createdAt', 'completedAt']) assert.ok(k in d, k)
  assert.equal(d.documentId, 'p1')
  assert.equal(d.lastStatus, 200)
  assert.equal(d.lastResponse, 'ok')
  assert.equal('transaction_id' in d, false, 'the 0.1 snake_case names are gone')
})

test('webhook fields are validated on create and PATCH; PATCH changes only the editable fields', async () => {
  const bad = async (method: string, path: string, body: unknown, re: RegExp) => {
    const r = await call(method, path, body)
    assert.equal(r.status, 400, JSON.stringify(r.json))
    assert.match(r.json.error.message, re)
  }
  const base = `/v1/projects/${pid}/hooks`
  await bad('POST', base, { url: hookUrl, headers: 'Authorization: x' }, /headers must be an object/)
  await bad('POST', base, { url: hookUrl, headers: { 'Bad Name': 'x' } }, /not a valid header name/)
  await bad('POST', base, { url: hookUrl, headers: { 'X-A': 'a\r\nX-B: b' } }, /single-line/)
  await bad('POST', base, { url: hookUrl, headers: { 'X-A': 1 } }, /single-line string/)
  await bad('POST', base, { url: hookUrl, includePrivate: 'yes' }, /includePrivate must be true or false/)
  await bad('POST', base, { url: hookUrl, name: 7 }, /name must be a string/)
  await bad('POST', base, { url: hookUrl, secret: 'short' }, /16 to 256/)
  const hook = (await call('POST', base, { name: 'edit me', url: hookUrl, headers: { 'X-Token': 'abc' } })).json.hook
  assert.deepEqual(hook.headers, ['X-Token'], 'TES-450: names only')
  await bad('PATCH', `${base}/${hook.id}`, { events: [] }, /at least one event/)
  await bad('PATCH', `${base}/${hook.id}`, { enabled: 'false' }, /enabled must be true or false/)
  await bad('PATCH', `${base}/${hook.id}`, { dataset: 'staging' }, /dataset it was created for/)
  const r = await call('PATCH', `${base}/${hook.id}`, { name: 'edited', events: ['published', 'release.published'], filter: '_type == "post"', headers: { 'X-Other': 'y' }, projectId: 'other', consecutiveFailures: 99 })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.hook.name, 'edited')
  assert.deepEqual(r.json.hook.events, ['published', 'release.published'])
  assert.deepEqual(r.json.hook.headers, ['X-Token', 'X-Other'], 'TES-450: PATCH merges headers')
  assert.deepEqual(app.admin.hook(pid, hook.id)!.headers, { 'X-Token': 'abc', 'X-Other': 'y' })
  assert.equal(r.json.hook.consecutiveFailures, 0)
  // null removes one header (case-insensitively), a new value replaces it, headers: null removes all.
  const m = await call('PATCH', `${base}/${hook.id}`, { headers: { 'x-token': null, 'X-OTHER': 'z' } })
  assert.deepEqual(m.json.hook.headers, ['X-OTHER'])
  assert.deepEqual(app.admin.hook(pid, hook.id)!.headers, { 'X-OTHER': 'z' })
  assert.deepEqual((await call('PATCH', `${base}/${hook.id}`, { headers: null })).json.hook.headers, [])
  // An empty filter clears it.
  assert.equal((await call('PATCH', `${base}/${hook.id}`, { filter: '' })).json.hook.filter, null)
  // Deleting an unknown webhook is a 404, a known one goes.
  assert.equal((await call('DELETE', `${base}/whk_missing`)).status, 404)
  assert.equal((await call('DELETE', `${base}/${hook.id}`)).status, 200)
  assert.equal((await call('DELETE', `${base}/${hook.id}`)).status, 404)
})

test('webhook changes are in the activity log under the webhook\'s name, the secret rotation too', async () => {
  const hook = (await call('POST', `/v1/projects/${pid}/hooks`, { name: 'audited', url: `${hookUrl}?key=secret-in-query`, includePrivate: true })).json.hook
  assert.equal((await call('POST', `/v1/projects/${pid}/hooks/${hook.id}/secret`, {})).status, 200)
  assert.equal((await call('DELETE', `/v1/projects/${pid}/hooks/${hook.id}`)).status, 200)
  ;(app.admin.db as unknown as { flush?: () => void }).flush?.()
  const events = (await call('GET', `/v1/projects/${pid}/activity?targetType=webhook&pageSize=20`)).json.events.filter((e: any) => e.target.id === hook.id)
  assert.deepEqual(events.map((e: any) => e.action).sort(), ['webhook.created', 'webhook.deleted', 'webhook.secret_rotated'])
  for (const e of events) assert.equal(e.target.label, 'audited', e.action)
  const created = events.find((e: any) => e.action === 'webhook.created')
  assert.equal(created.details.includePrivate, true)
  assert.ok(!JSON.stringify(created.details).includes('secret-in-query'), 'the URL is logged without its query')
})

test('a disabled webhook\'s pending deliveries wait until it is enabled again', async () => {
  const hook = (await call('POST', `/v1/projects/${pid}/hooks`, { name: 'paused', url: hookUrl, filter: '_type == "post"' })).json.hook
  assert.equal((await call('PATCH', `/v1/projects/${pid}/hooks/${hook.id}`, { enabled: false })).status, 200)
  // Queued while disabled (a retry of an old delivery, say): not sent.
  app.admin.enqueueDelivery({ webhookId: hook.id, transactionId: 'tx', documentId: 'p9', operation: 'published', body: '{}' })
  assert.equal(app.admin.dueDeliveries().some((d) => d.webhook_id === hook.id), false)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/hooks/${hook.id}`, { enabled: true })).status, 200)
  assert.equal(app.admin.dueDeliveries().some((d) => d.webhook_id === hook.id), true)
})

test('finished deliveries are deleted after the retention; pending ones stay', async () => {
  const hook = app.admin.hooks(pid).find((h) => h.name === 'paused')!
  const rows = deliveryRows(hook.id)
  assert.equal(rows.length, 1)
  const old = new Date(Date.now() - (DELIVERY_RETENTION_DAYS + 1) * 86_400_000).toISOString()
  app.admin.enqueueDelivery({ webhookId: hook.id, transactionId: 'tx2', documentId: 'old', operation: 'published', body: '{"secret":"lead"}' })
  app.admin.db.prepare("UPDATE webhook_deliveries SET status = 'succeeded', completed_at = ? WHERE webhook_id = ? AND document_id = 'old'").run(old, hook.id)
  app.admin.db.prepare("UPDATE webhook_deliveries SET created_at = ? WHERE webhook_id = ?").run(old, hook.id)
  assert.equal(pruneDeliveries(app.admin), 1)
  assert.deepEqual(deliveryRows(hook.id).map((r) => r.document_id), ['p9'], 'the pending one is kept, however old')
})

test('TES-450: webhook headers are sealed at rest and write-only; plain rows from older versions are sealed at startup', async () => {
  const prev = process.env.SEPARE_SECRET_KEY
  process.env.SEPARE_SECRET_KEY = 'webhook-header-test-key-0123456789abcdef'
  try {
    const hook = (await call('POST', `/v1/projects/${pid}/hooks`, { name: 'sealed', url: hookUrl, headers: { Authorization: 'Bearer very-secret-token' } })).json.hook
    const raw = (app.admin.db.prepare('SELECT headers FROM webhooks WHERE id = ?').get(hook.id) as { headers: string }).headers
    assert.match(raw, /^enc:v1:/)
    assert.ok(!raw.includes('very-secret-token'))
    // The API never returns the value: the list and the hook show names only.
    const list = await call('GET', `/v1/projects/${pid}/hooks`)
    assert.ok(!JSON.stringify(list.json).includes('very-secret-token'))
    assert.deepEqual(list.json.hooks.find((h: any) => h.id === hook.id).headers, ['Authorization'])
    // Deliveries still carry the plain value.
    const t = await call('POST', `/v1/projects/${pid}/hooks/${hook.id}/test`)
    assert.equal(t.json.status, 200)
    assert.equal(received.at(-1)!.headers.authorization, 'Bearer very-secret-token')
    // A row written before sealing (plain JSON) is sealed by the startup pass and still readable.
    app.admin.db.prepare('UPDATE webhooks SET headers = ? WHERE id = ?').run(JSON.stringify({ 'X-Legacy': 'old-value' }), hook.id)
    assert.ok(app.admin.sealWebhookSecrets() >= 1)
    const after = (app.admin.db.prepare('SELECT headers FROM webhooks WHERE id = ?').get(hook.id) as { headers: string }).headers
    assert.match(after, /^enc:v1:/)
    assert.deepEqual(app.admin.hook(pid, hook.id)!.headers, { 'X-Legacy': 'old-value' })
    // Sealed with another key: unreadable, reported, deliveries go without them; setting them again fixes it.
    process.env.SEPARE_SECRET_KEY = 'another-key-0123456789abcdef-0123456789'
    const h = (await call('GET', `/v1/projects/${pid}/hooks`)).json.hooks.find((x: any) => x.id === hook.id)
    assert.deepEqual(h.headers, [])
    assert.match(h.headersError, /cannot be decrypted/)
    await call('PATCH', `/v1/projects/${pid}/hooks/${hook.id}`, { headers: { 'X-New': 'v' } })
    assert.deepEqual(app.admin.hook(pid, hook.id)!.headers, { 'X-New': 'v' })
  } finally {
    if (prev === undefined) delete process.env.SEPARE_SECRET_KEY; else process.env.SEPARE_SECRET_KEY = prev
  }
})
