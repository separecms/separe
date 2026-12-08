// TES-517 (B6): the shared Server-Sent Events response (src/server/sse.ts) and hub (src/lib/stream-hub.ts) behind the
// content, analytics and activity live streams. The streams' own behaviour is covered in live.test.ts,
// analytics-engine.test.ts and activity.test.ts; this file covers the rules every stream shares.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Context } from 'hono'
import { sseStream, type SseSink } from '../src/server/sse.ts'
import { StreamHub } from '../src/lib/stream-hub.ts'
import type { Env } from '../src/server/routes/shared.ts'

const ctx = (signal?: AbortSignal) => ({ req: { raw: { signal } } }) as unknown as Context<Env>
const dec = new TextDecoder()

function open(o: { check?: () => boolean | string; maxBacklogBytes?: number; closeEvent?: 'goaway' | 'reconnect'; signal?: AbortSignal } = {}) {
  let released = 0, unsubscribed = 0
  let sink!: SseSink
  const res = sseStream(ctx(o.signal), {
    slot: { release: () => { released++ } }, maxAgeMs: 60_000, maxBacklogBytes: o.maxBacklogBytes, closeEvent: o.closeEvent,
    check: o.check ?? (() => true),
    open: (s) => { sink = s; s.send('welcome', { type: 'welcome' }); return () => { unsubscribed++ } },
  })
  const reader = res.body!.getReader()
  const readAll = async () => { let out = ''; for (;;) { const r = await reader.read(); if (r.done) return out; out += dec.decode(r.value) } }
  return { res, sink, reader, readAll, counts: () => ({ released, unsubscribed }) }
}

test('a stream starts with retry and the opener\'s frames, and has the event-stream headers', async () => {
  const s = open()
  assert.equal(s.res.headers.get('content-type'), 'text/event-stream; charset=utf-8')
  assert.equal(s.res.headers.get('x-accel-buffering'), 'no')
  s.sink.send(null, { n: 1 }, 'a-1')
  s.sink.end()
  assert.equal(await s.readAll(), 'retry: 3000\n\nevent: welcome\ndata: {"type":"welcome"}\n\nid: a-1\ndata: {"n":1}\n\n')
  assert.deepEqual(s.counts(), { released: 1, unsubscribed: 1 })
})

test('heartbeat: ping while the reader is allowed; goaway with the reason when not; the slot is released once', async () => {
  let allowed: boolean | string = true
  const s = open({ check: () => allowed })
  s.sink.beat()
  allowed = 'forbidden'
  s.sink.beat()
  s.sink.beat() // ended: nothing more
  const text = await s.readAll()
  assert.match(text, /event: ping\n/)
  assert.match(text, /event: goaway\ndata: \{"type":"goaway","at":"[^"]+","reason":"forbidden"\}\n\n$/)
  assert.deepEqual(s.counts(), { released: 1, unsubscribed: 1 })
  const gone = open({ check: () => false })
  gone.sink.beat()
  assert.match(await gone.readAll(), /"reason":"unauthorized"/)
  const broken = open({ check: () => { throw new Error('store closed') } })
  broken.sink.beat()
  assert.match(await broken.readAll(), /"reason":"unauthorized"/)
})

test('a reader that does not read is dropped with reconnect / slow_consumer instead of being buffered', async () => {
  const s = open({ maxBacklogBytes: 4096 })
  const big = 'x'.repeat(1000)
  for (let i = 0; i < 50; i++) s.sink.send('activity', { big })
  assert.deepEqual(s.counts(), { released: 1, unsubscribed: 1 })
  const text = await s.readAll()
  assert.match(text, /event: reconnect\ndata: \{"type":"reconnect","at":"[^"]+","reason":"slow_consumer"\}\n\n$/)
  assert.ok(text.length < 4096 + 16 * 1024 + 2000, 'the backlog stayed bounded')
})

test('a closing hub and an aborted request end the stream', async () => {
  const hub = new StreamHub({ maxPerKey: () => 5, heartbeatMs: () => 60_000 })
  const a = open()
  const b = open({ closeEvent: 'reconnect' })
  hub.subscribe({ beat: a.sink.beat, close: a.sink.close })
  hub.subscribe({ beat: b.sink.beat, close: b.sink.close })
  hub.heartbeat()
  hub.close()
  assert.equal(hub.size, 0)
  assert.match(await a.readAll(), /event: ping\n[^]*event: goaway\ndata: \{"type":"goaway","at":"[^"]+","reason":"shutdown"\}/)
  assert.match(await b.readAll(), /event: reconnect\ndata: \{"type":"reconnect","at":"[^"]+","reason":"shutdown"\}/)
  const ac = new AbortController()
  const c = open({ signal: ac.signal })
  ac.abort()
  assert.equal((await c.readAll()).includes('goaway'), false)
  assert.deepEqual(c.counts(), { released: 1, unsubscribed: 1 })
})

test('hub: caps per reader and in all; the timer and the idle hook follow the subscribers', () => {
  let first = 0, idle = 0
  const hub = new StreamHub({ maxPerKey: () => 2, maxTotal: () => 3, heartbeatMs: () => 60_000, onFirst: () => { first++ }, onIdle: () => { idle++ } })
  const s1 = hub.admit('a')!, s2 = hub.admit('a')!
  assert.equal(hub.admit('a'), null, 'per reader')
  const s3 = hub.admit('b')!
  assert.equal(hub.admit('c'), null, 'in all')
  assert.deepEqual(hub.slots(), { open: 3, clients: 2 })
  s1.release(); s1.release()
  assert.deepEqual(hub.slots(), { open: 2, clients: 2 })
  s2.release(); s3.release()
  assert.deepEqual(hub.slots(), { open: 0, clients: 0 })
  let beats = 0
  const leaveA = hub.subscribe({ beat: () => { beats++ }, close: () => {} })
  const leaveB = hub.subscribe({ beat: () => { throw new Error('broken subscriber') }, close: () => {} })
  hub.heartbeat()
  assert.equal(beats, 1)
  leaveA(); leaveA(); leaveB()
  assert.deepEqual([first, idle, hub.size], [1, 1, 0])
})
