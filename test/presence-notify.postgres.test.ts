// TES-434: instant presence across server processes on one Postgres database (src/live/presence.ts PRESENCE_CHANNEL).
// Postgres only (npm run test:pg). A second process (test/fixtures/presence-peer.ts) on the same schema announces itself
// in a document; this process's stream hears it at once (well before the 15 s heartbeat), and hears it leave. The NOTIFY
// payload carries ids only; malformed payloads and other schemas' or unknown projects' notifications are ignored.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { securityHarness } from './security-helpers.ts'
import { live } from '../src/live/index.ts'
import { presence, PRESENCE, PRESENCE_CHANNEL } from '../src/live/presence.ts'
import { PgDatabase } from '../src/store/postgres/db.ts'
import { ENGINE } from './engines.ts'

const skip = ENGINE === 'postgres' ? false : 'Postgres only (npm run test:pg)'
const h = await securityHarness()
const pg = h.app.admin.db as unknown as PgDatabase
const others: PgDatabase[] = []
const children: ReturnType<typeof spawn>[] = []
after(() => { for (const c of children) c.kill(); for (const d of others) d.close(); live(h.app).close(); presence(h.app).close(); h.cleanup() })
const P = `/p/${h.pid}/v1`

/** A second server process on the same database and schema; `call` sends it one request. */
async function peer() {
  const child = spawn(process.execPath, ['test/fixtures/presence-peer.ts', h.dir, pg.schema ?? 'public'], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env })
  children.push(child)
  const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
  const first = await lines.next()
  assert.deepEqual(JSON.parse(first.value as string), { ready: true })
  return {
    call: async (method: string, path: string, token: string, body?: unknown) => {
      child.stdin!.write(JSON.stringify({ method, path, token, body }) + '\n')
      const r = JSON.parse((await lines.next()).value as string) as { status: number; text: string }
      return { status: r.status, json: JSON.parse(r.text) }
    },
  }
}

interface Frame { event: string; data: any }
async function stream(path: string) {
  const res = await h.http.request(`http://cms.test${path}`, { headers: { cookie: h.owner.cookie } })
  assert.equal(res.status, 200)
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const frames: Frame[] = []
  let pending: Promise<ReadableStreamReadResult<Uint8Array>> | null = null
  const next = async (event: string, ms: number, match: (d: any) => boolean = () => true): Promise<Frame | null> => {
    const until = Date.now() + ms
    for (;;) {
      const i = frames.findIndex((f) => f.event === event && match(f.data))
      if (i >= 0) return frames.splice(i, 1)[0]
      const left = until - Date.now()
      if (left <= 0) return null
      pending ??= reader.read()
      const r = await Promise.race([pending, new Promise<'t'>((ok) => setTimeout(() => ok('t'), left).unref())])
      if (r === 't') continue
      pending = null
      if (r.done) return null
      buf += dec.decode(r.value, { stream: true })
      let k
      while ((k = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, k); buf = buf.slice(k + 2)
        let ev = 'message'; const data: string[] = []
        for (const l of block.split('\n')) { if (l.startsWith('event: ')) ev = l.slice(7); else if (l.startsWith('data: ')) data.push(l.slice(6)) }
        if (data.length) frames.push({ event: ev, data: JSON.parse(data.join('\n')) })
      }
    }
  }
  return { next, close: () => reader.cancel().catch(() => {}) }
}

test('a presence change on another process reaches this process\'s streams at once, with ids only on the channel', { skip }, async () => {
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })).status, 200)
  assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.x1', _type: 'post', title: 'Across processes' } }] } })).status, 200)
  const token = await h.token(['content:read', 'content:write'], { label: 'Peer reader' })

  // What goes over the channel: ids only.
  const spy = new PgDatabase(pg.url, { schema: pg.schema })
  others.push(spy)
  const payloads: string[] = []
  spy.listen(PRESENCE_CHANNEL, (p) => payloads.push(p))

  // This process: the owner's tab is in the document (its stream hears that document's presence).
  const s = await stream(`${P}/data/live/production?perspective=raw&presence=1&session=parent-tab-001`)
  await s.next('welcome', 2000)
  assert.equal((await h.call('POST', `${P}/data/presence/production`, { body: { session: 'parent-tab-001', documentId: 'x1' } })).status, 200)
  await s.next('presence', 2000)

  const other = await peer()
  const t0 = Date.now()
  const hb = await other.call('POST', `${P}/data/presence/production`, token, { session: 'peer-tab-0001', documentId: 'x1', path: 'title', state: 'editing' })
  assert.equal(hb.status, 200, JSON.stringify(hb.json))
  const ev = await s.next('presence', 5000, (d) => d.documentId === 'x1' && d.presence.some((e: any) => e.name === 'Peer reader'))
  const ms = Date.now() - t0
  assert.ok(ev, 'the other process\'s heartbeat reached this stream')
  assert.ok(ms < PRESENCE.heartbeatSeconds * 1000 / 3, `within ${ms} ms, not the next heartbeat`)
  assert.equal(ev!.data.presence.find((e: any) => e.name === 'Peer reader').path, 'title')

  // Leaving on the other process: gone here too.
  assert.equal((await other.call('POST', `${P}/data/presence/production`, token, { session: 'peer-tab-0001', leave: true })).status, 200)
  assert.ok(await s.next('presence', 5000, (d) => d.documentId === 'x1' && !d.presence.some((e: any) => e.name === 'Peer reader')), 'the leave reached this stream')

  await new Promise((r) => setTimeout(r, 200))
  assert.ok(payloads.length >= 2, `${payloads.length} notifications`)
  for (const p of payloads) {
    const m = JSON.parse(p)
    assert.deepEqual(Object.keys(m).sort(), ['d', 'o', 'p', 's'], p)
    // Compare whole values: a random dataset id may end in "x1" (the document id).
    for (const v of Object.values(m) as string[]) assert.ok(v !== 'x1' && !/Peer reader|title|editing|tok_|user:/.test(v), `no document ids, names, paths or principals: ${p}`)
  }
  await s.close()
})

test('malformed, foreign and unknown notifications are ignored', { skip }, async () => {
  const s = await stream(`${P}/data/live/production?perspective=raw&presence=dataset&session=parent-tab-002`)
  await s.next('welcome', 2000)
  const ds = h.app.admin.datasets(h.pid).find((d) => d.name === 'production')!
  const sender = new PgDatabase(pg.url, { schema: pg.schema })
  others.push(sender)
  const stats = presence(h.app).stats
  const reads = stats.remoteReads
  for (const payload of ['not json', '[]', '{}', JSON.stringify({ o: 'x', s: pg.schema, p: 'nope', d: ds.id }), JSON.stringify({ o: 'x', s: 'another_schema', p: h.pid, d: ds.id }),
    JSON.stringify({ o: 'x', s: pg.schema, p: h.pid, d: 'x'.repeat(5000) })]) sender.notify(PRESENCE_CHANNEL, payload)
  sender.flush()
  assert.equal(await s.next('presence', 800), null, 'nothing reached the stream')
  assert.equal(stats.remoteReads, reads, 'nothing was re-read')
  // A flood of forged notifications for a real dataset: coalesced into a few re-reads, nothing published (no change).
  for (let i = 0; i < 300; i++) sender.notify(PRESENCE_CHANNEL, JSON.stringify({ o: `forged${i}`, s: pg.schema ?? '', p: h.pid, d: ds.id }))
  sender.flush()
  await new Promise((r) => setTimeout(r, 1200))
  assert.ok(stats.remoteReads - reads <= 6, `${stats.remoteReads - reads} re-reads for 300 notifications`)
  assert.equal(await s.next('presence', 300), null, 'no change, no event')
  // The process still works: a real change elsewhere is heard.
  const token = await h.token(['content:read'], { label: 'Second peer' })
  const other = await peer()
  assert.equal((await other.call('POST', `${P}/data/presence/production`, token, { session: 'peer-tab-0002', documentId: 'x1' })).status, 200)
  const ev = await s.next('presence', 5000, (d) => d.documentId === 'x1' && d.presence.some((e: any) => e.name === 'Second peer'))
  assert.ok(ev)
  assert.equal(ev!.data.scope, 'dataset')
  await s.close()
})
