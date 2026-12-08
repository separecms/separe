// TES-295: separe/live — startLive and liveTagsFor without React, and the tag-based query cache.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startLive, liveTagsFor, createQueryCache } from '../sdk/live.js'
import * as nextLiveCore from '../sdk/next/live-core.js'

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

/** A client whose live stream yields the events pushed with `emit`, and whose fetch answers from `answer`. */
function fakeClient(answer: (query: string) => { result: unknown; cacheTags: string[] } = () => ({ result: null, cacheTags: [] })) {
  const queue: unknown[] = []
  let wake: (() => void) | null = null
  const opened: Record<string, unknown>[] = []
  let fetches = 0
  const client = {
    config: () => ({ projectId: 'p1', dataset: 'production' }),
    async fetch(query: string, _params: unknown, options: { filterResponse?: boolean }) {
      fetches++
      const r = answer(query)
      return options?.filterResponse === false ? { query, ms: 1, ...r } : r.result
    },
    live: {
      events(options: Record<string, unknown>) {
        opened.push(options)
        const signal = options.signal as AbortSignal
        return (async function* () {
          while (!signal.aborted) {
            if (queue.length) { yield queue.shift(); continue }
            await new Promise<void>((r) => { wake = r; signal.addEventListener('abort', () => r(), { once: true }) })
          }
        })()
      },
    },
  }
  return { client, emit: (e: unknown) => { queue.push(e); wake?.() }, opened, fetches: () => fetches }
}

test('liveTagsFor: event tags without dataset tags, prefix mapping, dataset-wide changes', () => {
  const e = { type: 'change', tags: ['separe:p1:ds:production', 'separe:p1:untyped', 'separe:p1:type:post', 'separe:p1:doc:a'] }
  assert.deepEqual(liveTagsFor(e), ['separe:p1:untyped', 'separe:p1:type:post', 'separe:p1:doc:a'])
  assert.deepEqual(liveTagsFor(e, 'site'), ['site:untyped', 'site:type:post', 'site:doc:a'])
  assert.deepEqual(liveTagsFor({ type: 'change', scope: 'dataset', tags: ['separe:p1', 'separe:p1:ds:production', 'separe:p1:untyped'] }), ['separe:p1'])
  assert.deepEqual(liveTagsFor({ type: 'restart', tags: ['separe:p1'] }, 'site'), ['site'])
  assert.deepEqual(liveTagsFor({ type: 'welcome' }), [])
})

test('startLive without React: one revalidate + refresh per burst, restart revalidates everything, stop()', async () => {
  const f = fakeClient()
  const rounds: string[][] = []
  let refreshed = 0
  const changes: unknown[] = []
  const stop = startLive({ client: f.client as any, debounceMs: 20, revalidate: (tags) => { rounds.push(tags) }, refresh: () => { refreshed++ }, onChange: (e) => changes.push(e) })
  assert.equal(f.opened[0].tag, 'live')
  assert.equal(f.opened[0].includeDrafts, false)
  f.emit({ type: 'welcome' })
  f.emit({ type: 'change', tags: ['separe:p1:type:post', 'separe:p1:doc:a'] })
  f.emit({ type: 'change', tags: ['separe:p1:type:page'] })
  await tick(60)
  assert.equal(refreshed, 1)
  assert.deepEqual(rounds, [['separe:p1:type:post', 'separe:p1:doc:a', 'separe:p1:type:page']])
  assert.equal(changes.length, 2)
  f.emit({ type: 'restart', tags: ['separe:p1'] })
  await tick(60)
  assert.deepEqual(rounds[1], ['separe:p1'], 'a restart revalidates the project root tag')
  stop()
  f.emit({ type: 'change', tags: ['separe:p1:type:post'] })
  await tick(60)
  assert.equal(rounds.length, 2, 'nothing after stop()')
})

test('startLive reports goaway and revalidate errors', async () => {
  const f = fakeClient()
  const errors: string[] = []
  const stop = startLive({ client: f.client as any, debounceMs: 5, revalidate: () => { throw new Error('boom') }, onError: (e) => errors.push((e as Error).message) })
  f.emit({ type: 'change', tags: ['separe:p1:type:post'] })
  await tick(30)
  f.emit({ type: 'goaway', reason: 'token_revoked' })
  await tick(10)
  stop()
  assert.deepEqual(errors, ['boom', 'Live stream closed: token_revoked'])
  assert.throws(() => startLive({} as any), /client/)
  assert.throws(() => startLive({ client: { config: () => ({}), live: f.client.live } as any }), /project id/)
})

test('separe/next/live keeps startLive (tagged next-live) and liveTagsFor', () => {
  assert.equal(nextLiveCore.liveTagsFor, liveTagsFor)
  const f = fakeClient()
  const stop = nextLiveCore.startLive({ client: f.client as any })
  stop()
  assert.equal(f.opened[0].tag, 'next-live')
})

test('createQueryCache.fetch caches published reads under the response cacheTags; invalidate drops matches', async () => {
  const f = fakeClient((q) => q.includes('post')
    ? { result: [{ _id: 'a' }], cacheTags: ['separe:p1:type:post', 'separe:p1:doc:a'] }
    : { result: { site: 'x' }, cacheTags: ['separe:p1:untyped'] })
  const cache = createQueryCache()
  const posts = '*[_type == "post"]'
  assert.deepEqual(await cache.fetch(f.client as any, posts), [{ _id: 'a' }])
  await cache.fetch(f.client as any, posts)
  await cache.fetch(f.client as any, '*[_id == "settings"][0]', {}, { tags: ['settings'] })
  assert.equal(f.fetches(), 2, 'second post read is a hit')
  assert.equal(cache.size, 2)
  assert.equal(cache.invalidate(['separe:p1:type:page']), 0)
  assert.equal(cache.invalidate(['separe:p2:doc:a']), 0, 'another project\'s tag drops nothing')
  assert.equal(cache.invalidate(['separe:p1:doc:a']), 1)
  assert.equal(cache.size, 1)
  assert.equal(cache.invalidate(['settings']), 1, 'extra tags from options')
  await cache.fetch(f.client as any, posts)
  await cache.fetch(f.client as any, posts, { x: 1 })
  assert.equal(cache.invalidate('separe'), 0, 'the bare product name is no tag')
  assert.equal(cache.invalidate('separe:p1'), 2, 'the project root tag drops everything')
  // Live events drive the cache: a change to post `a` drops the post query.
  await cache.fetch(f.client as any, posts)
  const stop = startLive({ client: f.client as any, debounceMs: 5, revalidate: (tags) => cache.invalidate(tags) })
  f.emit({ type: 'change', tags: ['separe:p1:ds:production', 'separe:p1:untyped', 'separe:p1:type:post', 'separe:p1:doc:a'] })
  await tick(30)
  stop()
  assert.equal(cache.size, 0)

  // A custom prefix replaces `separe:<projectId>` in the stored tags and is the tag that drops everything.
  const site = createQueryCache({ tagPrefix: 'site' })
  await site.fetch(f.client as any, posts)
  assert.equal(site.invalidate('separe:p1:type:post'), 0)
  assert.equal(site.invalidate('site:type:post'), 1)
  await site.fetch(f.client as any, posts)
  assert.equal(site.invalidate('site'), 1)
})

test('createQueryCache: LRU limit, maxAge, failures are not cached, in-flight entries are dropped', async () => {
  const cache = createQueryCache({ max: 2 })
  let loads = 0
  const load = (tags: string[]) => async () => { loads++; return { result: loads, tags } }
  await cache.get('a', load(['t:a']))
  await cache.get('b', load(['t:b']))
  await cache.get('a', load(['t:a'])) // a is now the most recent
  await cache.get('c', load(['t:c'])) // evicts b
  assert.equal(cache.size, 2)
  assert.equal(loads, 3)
  await cache.get('b', load(['t:b']))
  assert.equal(loads, 4, 'b was evicted')

  await assert.rejects(cache.get('x', async () => { throw new Error('down') }), /down/)
  assert.equal(await cache.get('x', async () => ({ result: 'ok', tags: [] })), 'ok', 'a failure is not cached')

  let release!: () => void
  const pending = cache.get<number>('slow', () => new Promise((r) => { release = () => r({ result: 1, tags: ['t:slow'] }) }))
  await tick()
  assert.ok(cache.invalidate(['unrelated']) >= 1, 'an in-flight query may be stale')
  release()
  assert.equal(await pending, 1)

  const aged = createQueryCache({ maxAge: 0.02 })
  let n = 0
  await aged.get('k', async () => ({ result: ++n, tags: [] }))
  await tick(40)
  assert.equal(await aged.get('k', async () => ({ result: ++n, tags: [] })), 2, 'expired by maxAge')
  assert.equal(aged.clear(), 1)
})
