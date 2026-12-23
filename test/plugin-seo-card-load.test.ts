// Share cards under load (plugins/seo/cards/queue.js, cache.js): how many are drawn at once and wait, who goes first,
// the longest wait, one project's burst, the 503 with Retry-After, and the disk cache's limits by least recent use.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const { BACKGROUND, PREVIEW, WEBSITE, renderQueue } = await import('../plugins/seo/cards/queue.js' as string)
const cache = await import('../plugins/seo/cards/cache.js' as string)
const { RENDER_LIMITS, inTurn } = await import('../plugins/seo/cards/draw.js' as string)

const tick = () => new Promise((r) => setImmediate(r))
/** A queue whose tasks end when the test says so: `start(name, opts)`, `done` in the order they began. */
function bench(limits: { max: number; maxWaiting: number; maxWaitMs?: number }) {
  const run = renderQueue({ maxWaitMs: 60_000, ...limits, busy: () => Object.assign(new Error('busy'), { code: 'seo_card_busy' }) })
  const began: string[] = [], open: (() => void)[] = [], refused: string[] = []
  const start = (name: string, opts = {}) => run(() => { began.push(name); return new Promise<void>((r) => open.push(r)) }, opts).catch((e: any) => { assert.equal(e.code, 'seo_card_busy'); refused.push(name) })
  const finish = async () => { open.shift()!(); await tick(); await tick() }
  return { run, start, finish, began, refused }
}

test('queue: a few at once, the rest in line; a failing card frees its place', async () => {
  const q = bench({ max: 2, maxWaiting: 1 })
  const all = [q.start('a'), q.start('b'), q.start('c')]
  await tick()
  assert.deepEqual([q.run.state(), q.began], [{ running: 2, waiting: 1 }, ['a', 'b']])
  await q.start('d')
  assert.deepEqual(q.refused, ['d'])
  await q.finish()
  assert.deepEqual([q.run.state(), q.began], [{ running: 2, waiting: 0 }, ['a', 'b', 'c']])
  await q.finish(); await q.finish(); await Promise.all(all)
  assert.deepEqual(q.run.state(), { running: 0, waiting: 0 })
  await assert.rejects(q.run(() => Promise.reject(new Error('boom'))), /boom/)
  assert.deepEqual(q.run.state(), { running: 0, waiting: 0 })
})

test('queue: previews go first, projects take turns, cards drawn ahead come last and are never refused', async () => {
  const q = bench({ max: 1, maxWaiting: 6 })
  const all = [q.start('first')]
  for (const n of ['a1', 'a2', 'a3']) all.push(q.start(n, { group: 'a' }))
  all.push(q.start('b1', { group: 'b' }), q.start('warm', { group: 'a', lane: BACKGROUND, key: 'warm' }), q.start('warm2', { group: 'a', lane: BACKGROUND, key: 'warm2' }))
  all.push(q.start('preview', { group: 'a', lane: PREVIEW }))
  await tick()
  q.run.hurry('warm2', WEBSITE) // a website asks for the card that is drawn ahead
  for (let i = 0; i < 8; i++) await q.finish()
  await Promise.all(all)
  assert.deepEqual(q.began, ['first', 'preview', 'a1', 'b1', 'a2', 'a3', 'warm2', 'warm'])
  assert.deepEqual(q.refused, [])
})

test('queue: a full line makes room for a project with fewer places and for a preview, by the newest of the project with the most', async () => {
  const q = bench({ max: 1, maxWaiting: 4 })
  const all = [q.start('first')]
  for (const n of ['a1', 'a2', 'a3', 'a4']) all.push(q.start(n, { group: 'a' }))
  all.push(q.start('b1', { group: 'b' }), q.start('a5', { group: 'a' }))
  await tick()
  assert.deepEqual(q.refused, ['a4', 'a5'])
  all.push(q.start('p', { group: 'a', lane: PREVIEW }))
  await tick()
  assert.equal(q.refused.length, 3)
  assert.equal(q.run.state().waiting, 4)
  for (let i = 0; i < 5; i++) await q.finish()
  await Promise.all(all)
  assert.equal(q.began[1], 'p')
  assert.ok(q.began.includes('a1') || q.began.includes('b1'))
})

test('queue: nobody waits longer than the limit', async () => {
  const q = bench({ max: 1, maxWaiting: 4, maxWaitMs: 30 })
  const first = q.start('first'), ahead = q.start('ahead', { lane: BACKGROUND })
  const t = performance.now()
  await q.start('late')
  assert.ok(performance.now() - t >= 25)
  assert.deepEqual([q.refused, q.run.state()], [['late'], { running: 1, waiting: 1 }]) // the one drawn ahead still waits
  await q.finish(); await q.finish(); await Promise.all([first, ahead])
  assert.deepEqual(RENDER_LIMITS, { atOnce: 2, waiting: 64, waitMs: 8000, retryAfter: 2 })
})

// ---------------------------------------------------------------- the disk cache

const DAY = 24 * 60 * 60 * 1000
/** Puts limits in place for a test and takes them away again. */
async function within(limits: Record<string, number>, fn: (root: string) => Promise<void>) {
  const before = { ...cache.CACHE_LIMITS }, root = mkdtempSync(join(tmpdir(), 'separe-card-cache-'))
  Object.assign(cache.CACHE_LIMITS, limits)
  try { await fn(root) } finally { Object.assign(cache.CACHE_LIMITS, before); cache.forgetIndex(); rmSync(root, { recursive: true, force: true }) }
}
const bytes = (n: number) => Buffer.alloc(n, 1)
const age = (dir: string, name: string, days: number) => { const t = new Date(Date.now() - days * DAY); utimesSync(join(dir, `${name}.jpg`), t, t) }

test('disk cache: over the limit of a project the cards nobody asked for go first, also after a restart', async () => {
  assert.deepEqual(cache.CACHE_LIMITS, { projectFiles: 5000, serverBytes: 2 * 1024 ** 3 })
  await within({ projectFiles: 10 }, async (root) => {
    const dir = join(root, 'p1')
    mkdirSync(dir)
    for (let i = 0; i < 10; i++) { writeFileSync(join(dir, `c${i}.jpg`), bytes(10)); age(dir, `c${i}`, 20 - i) }
    writeFileSync(join(dir, 'left.jpg.1.tmp'), bytes(10)); utimesSync(join(dir, 'left.jpg.1.tmp'), new Date(Date.now() - 2 * DAY), new Date(Date.now() - 2 * DAY))
    assert.ok(cache.readCached(dir, 'c0', 'jpg')) // the oldest is still asked for: its time stamp says so on the disk
    assert.ok(Date.now() - statSync(join(dir, 'c0.jpg')).mtimeMs < 60_000)
    cache.writeCached(dir, 'new', 'jpg', bytes(10))
    await cache.cacheSettled(dir)
    const left = readdirSync(dir).sort()
    assert.deepEqual(left, ['c0', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'new'].map((n) => `${n}.jpg`)) // 90 % stay, so the next card does not clean up again
    assert.deepEqual(cache.stats(dir), { count: 9, bytes: 90 })
  })
})

test('disk cache: the limit of the server counts every project; a new card does not list the folders', async () => {
  await within({ serverBytes: 1000 }, async (root) => {
    const [a, b] = [join(root, 'a'), join(root, 'b')]
    for (let i = 0; i < 6; i++) cache.writeCached(a, `a${i}`, 'jpg', bytes(100))
    await cache.cacheSettled(a)
    for (let i = 0; i < 6; i++) { age(a, `a${i}`, 5); }
    cache.forgetIndex()
    for (let i = 0; i < 4; i++) cache.writeCached(b, `b${i}`, 'jpg', bytes(100))
    await cache.cacheSettled(b)
    assert.deepEqual([readdirSync(a).length, readdirSync(b).length], [6, 4])
    // A file somebody else puts there is not seen by a write: the folders are read once.
    writeFileSync(join(b, 'x.jpg'), bytes(500))
    cache.writeCached(b, 'b4', 'jpg', bytes(100)) // 1,100 bytes: down to 900, from the project that is older
    await cache.cacheSettled(b)
    assert.deepEqual([readdirSync(a).length, readdirSync(b).length], [4, 6])
    assert.equal(cache.clear(b, new Set(['b0'])), 1)
    assert.deepEqual(cache.stats(b).count, 4)
    assert.equal(cache.clear(a), 4)
    assert.deepEqual(cache.stats(a), { count: 0, bytes: 0 })
  })
})

// ---------------------------------------------------------------- the routes

test('a full line answers 503 with Retry-After, the preview goes first, and 50 cards at once are all drawn', async () => {
  delete process.env.SEPARE_CONFIG
  const dir = mkdtempSync(join(tmpdir(), 'separe-card-load-'))
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
  app.setupToken = 'setup-load'
  await app.plugins.loadFromEnv()
  const http = createHttpApp(app)
  try {
    let cookie = '', csrf = ''
    const call = async (method: string, path: string, body?: unknown, anonymous = false) => {
      const res = await http.request(`http://cms.test${path}`, { method, headers: { ...(anonymous ? {} : { cookie, 'x-csrf-token': csrf }), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
      const set = res.headers.get('set-cookie')
      if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]!
      return res
    }
    const s: any = await (await call('POST', '/v1/auth/setup', { setupToken: 'setup-load', email: 'o@test.dev', password: 'password1234', projectName: 'Load' }))
      .json()
    csrf = s.csrfToken
    const pid = s.project.id
    assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }], options: { og: true } }] } })).status, 200)
    assert.equal((await call('PATCH', `/v1/projects/${pid}/plugins`, { plugins: { 'seo.images': true } })).status, 200)
    const ids = Array.from({ length: 50 }, (_, i) => `d${i}`)
    assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { mutations: ids.map((_id, i) => ({ create: { _id, _type: 'post', title: `Card number ${i}` } })) })).status, 200)
    await app.plugins.idle()
    cache.clear(join(dir, 'cache', 'plugins', 'seo', pid))
    const answers = await Promise.all(ids.map((id) => call('GET', `/plugins/seo/${pid}/card/production/${id}.jpg`, undefined, true)))
    assert.deepEqual([...new Set(answers.map((r) => r.status))], [200])
    // Now every place is taken by another project, and the line is full.
    cache.clear(join(dir, 'cache', 'plugins', 'seo', pid))
    const open: (() => void)[] = []
    const held = Array.from({ length: RENDER_LIMITS.atOnce + RENDER_LIMITS.waiting }, (_, i) => inTurn({ project: { id: `other${i}` } }, WEBSITE, () => new Promise<void>((r) => open.push(r))).catch(() => {}))
    const refused = await call('GET', `/plugins/seo/${pid}/card/production/d1.jpg`, undefined, true)
    assert.equal(refused.status, 503)
    assert.equal(refused.headers.get('retry-after'), '2')
    assert.match(refused.headers.get('cache-control')!, /no-store/)
    assert.equal(refused.headers.get('etag'), null)
    assert.equal(((await refused.json()) as any).error.code, 'seo_card_busy')
    const preview = call('GET', `/plugins/seo/${pid}/cards/preview?id=d2`)
    await tick()
    open.shift()!()
    assert.equal((await preview).status, 200)
    const drain = setInterval(() => { for (const r of open.splice(0)) r() }, 1)
    await Promise.all(held)
    clearInterval(drain)
    assert.ok(existsSync(dir))
  } finally { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) }
})
