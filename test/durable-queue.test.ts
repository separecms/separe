// C16 (TES-517): one helper for durable queues (src/lib/queue.ts), used by webhook deliveries, the email outbox and
// file moves. Two App instances on one data directory stand for two server processes on one database (the same
// SQLite file, or the same Postgres schema: SEPARE_DATABASE_SCHEMA=t_* hashes the data directory): every row is
// claimed, and sent, by exactly one of them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { DurableQueue } from '../src/lib/queue.ts'
import { deliverDue } from '../src/webhooks/worker.ts'
import { WEBHOOK_BACKOFF_S } from '../src/store/sqlite/admin-store.ts'

process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' // the receiver is on 127.0.0.1
const dir = mkdtempSync(join(tmpdir(), 'separe-durable-queue-'))
const one = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const two = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))

const received: string[] = []
const receiver = createServer((req, res) => {
  req.resume()
  req.on('end', () => { received.push(String(req.headers['separe-delivery-id'])); setTimeout(() => res.writeHead(200).end('ok'), 5) })
})
await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r))
const url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}/hook`
test.after(() => { receiver.close(); rmSync(dir, { recursive: true, force: true }) })

const project = one.admin.createProject({ name: 'Queue', datasets: [{ name: 'production', visibility: 'public' }] })
const ds = one.admin.datasets(project.id)[0]
const hookA = one.admin.createHook({ projectId: project.id, datasetId: ds.id, name: 'A', url, events: ['published'], filter: null, projection: null, headers: {} })
const hookB = one.admin.createHook({ projectId: project.id, datasetId: ds.id, name: 'B', url, events: ['published'], filter: null, projection: null, headers: {} })

test('failure(): the backoff table, then give up; a permanent error gives up at once', () => {
  const q = new DurableQueue(() => one.admin.db, { table: 'webhook_deliveries', waiting: "status = 'pending'", backoffMs: [1000, 5000], leaseMs: 1000, live: () => '1 = 1' })
  assert.equal(q.maxAttempts, 3)
  assert.deepEqual(q.failure(0, 0), { attempts: 1, gaveUp: false, nextAttemptAt: new Date(1000).toISOString() })
  assert.deepEqual(q.failure(1, 0), { attempts: 2, gaveUp: false, nextAttemptAt: new Date(5000).toISOString() })
  assert.deepEqual(q.failure(2, 0), { attempts: 3, gaveUp: true, nextAttemptAt: null })
  assert.equal(q.failure(0, 0, true).gaveUp, true)
  assert.equal(one.admin.deliveryQueue.maxAttempts, WEBHOOK_BACKOFF_S.length + 1)
})

test('two processes claim the same due deliveries: each one exactly once; a lease that ran out is taken again', () => {
  for (let i = 0; i < 10; i++) one.admin.enqueueDelivery({ webhookId: hookA.id, transactionId: `t${i}`, documentId: `d${i}`, operation: 'published', body: '{}' })
  const now = Date.now()
  const due = one.admin.dueDeliveries(50, now).map((d) => d.id as string)
  assert.equal(due.length, 10)
  assert.deepEqual(two.admin.dueDeliveries(50, now).map((d) => d.id).sort(), [...due].sort(), 'both processes see the same rows')
  const byOne = due.filter((id, i) => i % 2 === 0 && one.admin.claimDelivery(id, now))
  const byTwo = due.filter((id) => two.admin.claimDelivery(id, now))
  const late = due.filter((id) => one.admin.claimDelivery(id, now))
  assert.equal(byOne.length, 5)
  assert.equal(byTwo.length, 5, 'the second process gets only the rows the first did not claim')
  assert.deepEqual(late, [], 'nothing is claimed twice')
  assert.deepEqual(one.admin.dueDeliveries(50, now), [], 'claimed rows are not due')
  // A process that died: its lease runs out, then another one takes the row.
  const after = now + one.admin.deliveryQueue.spec.leaseMs + 1
  assert.equal(two.admin.dueDeliveries(50, after).length, 10)
  assert.equal(two.admin.claimDelivery(byOne[0], after), true)
  one.admin.db.prepare("UPDATE webhook_deliveries SET status = 'succeeded', lease_until = NULL, completed_at = ?").run(new Date().toISOString())
})

test('two workers deliver at the same time: every delivery reaches the receiver once', async () => {
  received.length = 0
  for (let i = 0; i < 12; i++) one.admin.enqueueDelivery({ webhookId: i % 2 ? hookA.id : hookB.id, transactionId: `x${i}`, documentId: `e${i}`, operation: 'published', body: '{}' })
  const ids = (one.admin.db.prepare("SELECT id FROM webhook_deliveries WHERE status = 'pending'").all() as { id: string }[]).map((r) => r.id)
  assert.equal(ids.length, 12)
  const [a, b] = await Promise.all([deliverDue(one.admin, { allowPrivate: true }), deliverDue(two.admin, { allowPrivate: true })])
  assert.equal(a + b, 12, 'the two passes split the work')
  assert.deepEqual([...received].sort(), [...ids].sort(), 'each delivery was sent exactly once')
  const left = one.admin.db.prepare("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE status = 'pending' OR lease_until IS NOT NULL").get() as { n: number }
  assert.equal(Number(left.n), 0, 'finished and released')
})

test('the email outbox: one claim per queued message across processes', () => {
  const now = Date.now()
  const id = 'msg_queue_test'
  one.admin.db.prepare(`INSERT INTO email_messages (id, project_id, source, sender, recipients, subject, provider, status, attempts, next_attempt_at, created_at, updated_at)
    VALUES (?, NULL, 'account', 'cms@test.dev', '["a@test.dev"]', 'Hi', 'log', 'queued', 0, ?, ?, ?)`).run(id, new Date(now - 1000).toISOString(), new Date(now).toISOString(), new Date(now).toISOString())
  assert.ok(one.email.store.due(now).some((m) => m.id === id))
  assert.equal(one.email.store.claim(id, now), true)
  assert.equal(two.email.store.claim(id, now), false)
  assert.ok(!two.email.store.due(now).some((m) => m.id === id), 'a held message is not due')
  assert.equal(two.email.store.claim(id, now + 61_000), true, 'after the lease')
})
