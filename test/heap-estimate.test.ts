// TES-570 (0.137): the heap estimate of the in-memory datasets (src/setup/heap-estimate.ts): the model (sizes in, MB
// out, thresholds), the sizes read from the database on the engine under test (exact and sampled), the start warning
// (src/main.ts) over and under the limit, and the `memory` check of `separe doctor` in each state, for instance
// admins only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import {
  estimateHeap, heapAdvice, heapStartWarning, heapLimitFromNodeOptions, readDatasetSizes, sizeDbOf, warnHeapAtStart, formatMb,
  HEAP_MODEL, HEAP_WARN_SHARE, type DatasetSize,
} from '../src/setup/heap-estimate.ts'

const MB = 1024 ** 2
const ds = (rows: number, jsonBytes: number, urls = 0, name = 'production'): DatasetSize => ({ id: `dst_${name}`, project: 'p1', name, rows, jsonBytes, urls, sampled: false })

test('the model: sizes in, MB out', () => {
  // No data: the idle server and the query cache budget.
  const empty = estimateHeap([], { limitBytes: 4096 * MB, memoryBytes: 16384 * MB })
  assert.equal(empty.estimateMb, 128)
  assert.deepEqual(empty.parts, { baseMb: 64, queryCacheMb: 64, documentsMb: 0, viewsMb: 0, urlsMb: 0 })
  assert.equal(estimateHeap([], { limitBytes: 4096 * MB, queryCacheMb: 0 }).estimateMb, 64)
  // 200,000 news articles of 5.8 KB: 1.6 bytes of heap per byte of JSON, 160 per row, 20 % for views and indexes.
  const news = estimateHeap([ds(200_000, 200_000 * 5800)], { limitBytes: 4288 * MB, memoryBytes: 24576 * MB })
  const docs = 200_000 * HEAP_MODEL.perRow + 200_000 * 5800 * HEAP_MODEL.perJsonByte
  assert.equal(news.estimateMb, Math.ceil((128 * MB + docs * 1.2) / MB))
  assert.ok(news.estimateMb > 2100 && news.estimateMb < 2400, String(news.estimateMb)) // measured 1,927 MB after reads
  assert.equal(news.status, 'ok')
  // URLs: about 1.1 KB each.
  assert.equal(estimateHeap([ds(0, 0, 100_000)], { limitBytes: 4096 * MB }).parts.urlsMb, Math.ceil(100_000 * 1100 / MB))
  // Several datasets add up; the largest come first.
  const two = estimateHeap([ds(1000, 1e6, 0, 'small'), ds(50_000, 3e8, 0, 'big')], { limitBytes: 4096 * MB })
  assert.equal(two.rows, 51_000)
  assert.deepEqual(two.datasets.map((d) => d.name), ['big', 'small'])
})

test('the thresholds: ok, warn above 75 % of the limit, fail above it; the value to set', () => {
  const at = (limitMb: number) => estimateHeap([ds(500_000, 500_000 * 5800)], { limitBytes: limitMb * MB, memoryBytes: 32768 * MB })
  const e = at(4288).estimateMb // 500,000 articles: the default heap of a 24 GB machine does not hold them (measured)
  assert.equal(at(4288).status, 'fail')
  assert.equal(at(e).status, 'warn')
  assert.equal(at(Math.ceil(e / HEAP_WARN_SHARE)).status, 'ok')
  const r = at(4288).recommendMb
  assert.equal(r % 512, 0)
  assert.ok(r >= e / HEAP_WARN_SHARE && r < e / HEAP_WARN_SHARE + 512)
  assert.equal(at(r).status, 'ok')
  assert.equal(estimateHeap([], { limitBytes: 4096 * MB }).recommendMb, 1024) // never below 1 GB
  assert.equal(formatMb(800), '800 MB')
  assert.equal(formatMb(1536), '1.5 GB')
  assert.equal(formatMb(20480), '20 GB')
})

test('the advice: the message, the setting, the machine memory', () => {
  const fail = estimateHeap([ds(500_000, 500_000 * 5800)], { limitBytes: 4288 * MB, memoryBytes: 32768 * MB })
  const a = heapAdvice(fail)
  assert.match(a.message, /^The datasets need about \d+\.\d GB of heap with everything loaded \(500,000 stored documents, 2\.\d GB of JSON\), more than the server's heap limit of 4\.2 GB: the server runs out of memory/)
  assert.equal(a.setting, `NODE_OPTIONS=--max-old-space-size=${fail.recommendMb}`)
  assert.match(a.hint!, /Start the server with NODE_OPTIONS=--max-old-space-size=\d+ in its environment/)
  assert.match(a.hint!, /performance-and-caching#heap-size-and-large-datasets/)
  assert.doesNotMatch(a.hint!, /This machine has/)
  // A machine too small for the recommended heap says so.
  assert.match(heapAdvice({ ...fail, memoryMb: 4096 }).hint!, /This machine has 4\.0 GB of memory, too little for that heap/)
  assert.match(heapAdvice(fail, 'node_options').message, /the heap limit of 4\.2 GB that NODE_OPTIONS sets/)
  assert.match(heapAdvice(fail, 'process').message, /Node's default on this machine/)
  const ok = estimateHeap([ds(10, 5000)], { limitBytes: 4096 * MB })
  assert.equal(heapAdvice(ok).hint, undefined)
  assert.match(heapAdvice(ok).message, /^The datasets need about \d+ MB of heap with everything loaded \(10 stored documents, 1 MB of JSON\), within the server's heap limit of 4\.0 GB$/)
  // The start log: one warning over the threshold, nothing under it.
  assert.equal(heapStartWarning(ok), null)
  const w = heapStartWarning(fail)!
  assert.match(w, /⚠ {2}Memory: the datasets need about .* more than this process's limit of 4\.2 GB/)
  assert.match(w, /JavaScript heap out of memory/)
  assert.match(w, /Start the server with NODE_OPTIONS=--max-old-space-size=\d+\./)
  assert.match(w, /Sizing guide: https:\/\/separe\.dev\/docs\//)
  assert.match(heapStartWarning(estimateHeap([ds(10, 5000)], { limitBytes: 150 * MB }))!, /close to this process's limit of 150 MB/)
})

test('NODE_OPTIONS: the heap limit --max-old-space-size sets', () => {
  assert.equal(heapLimitFromNodeOptions('--max-old-space-size=8192'), 8192 * MB)
  assert.equal(heapLimitFromNodeOptions('--enable-source-maps --max_old_space_size=3072'), 3072 * MB)
  assert.equal(heapLimitFromNodeOptions('--max-old-space-size 2048'), 2048 * MB)
  assert.equal(heapLimitFromNodeOptions('--enable-source-maps'), null)
  assert.equal(heapLimitFromNodeOptions(undefined), null)
})

// ------------------------------------------------------------------------------------------------ the database (both engines)

const h = await securityHarness()
test.after(() => h.cleanup())
const deployed = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }] }] } } })
assert.equal(deployed.status < 300, true, deployed.text)
const body = (i: number) => `Paragraph ${i} ${'lorem ipsum dolor sit amet '.repeat(20)}`
const res = await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations: Array.from({ length: 60 }, (_, i) => ({ createOrReplace: { _id: `heap-${i}`, _type: 'post', title: `Post ${i}`, body: body(i) } })) } })
assert.equal(res.status, 200, res.text)
const dataset = h.app.admin.dataset(h.pid, 'production')!
const stored = () => [...h.app.store.load(dataset).values()].reduce((s, d) => s + Buffer.byteLength(JSON.stringify(d)), 0)

test('sizes from the database: rows, exact JSON bytes and URLs, without loading the mirror', () => {
  const sizes = readDatasetSizes(sizeDbOf(h.app.admin.db))
  const mine = sizes.find((s) => s.id === dataset.id)!
  assert.equal(mine.name, 'production')
  assert.equal(mine.project, h.pid)
  assert.equal(mine.rows, h.app.store.load(dataset).size)
  assert.equal(mine.sampled, false)
  assert.equal(mine.jsonBytes, stored())
  assert.equal(mine.urls, 0)
})

test('sizes of a large dataset come from a sample', () => {
  let seed = 7
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  const mine = readDatasetSizes(sizeDbOf(h.app.admin.db), { exactRows: 10, sample: 30, random }).find((s) => s.id === dataset.id)!
  const exact = stored()
  // Postgres samples whole pages at random: on a table this small a draw can hold too few rows, and the dataset is
  // then summed exactly (sampled: false), which is the documented fallback.
  if (mine.sampled === false) { assert.equal(sizeDbOf(h.app.admin.db).kind, 'postgres', 'SQLite samples by rowid from the seeded generator'); assert.equal(mine.jsonBytes, exact); return }
  assert.equal(typeof mine.sampled, 'number')
  assert.ok((mine.sampled as number) >= 15, String(mine.sampled))
  assert.ok(Math.abs(mine.jsonBytes - exact) / exact < 0.25, `${mine.jsonBytes} vs ${exact}`)
})

test('the start warning: logged over the limit, silent under it, and an error never stops the start', () => {
  const lines: string[] = []
  const log = { warn: (m: string) => { lines.push(m) } }
  const ok = warnHeapAtStart(h.app.admin.db, { log })
  assert.equal(ok?.status, 'ok')
  assert.deepEqual(lines, [])
  const over = warnHeapAtStart(h.app.admin.db, { log, limitBytes: 100 * MB })
  assert.equal(over?.status, 'fail')
  assert.equal(lines.length, 1)
  assert.match(lines[0], /Memory: the datasets need about 1\d\d MB of heap, more than this process's limit of 100 MB/)
  assert.match(lines[0], /NODE_OPTIONS=--max-old-space-size=1024/)
  lines.length = 0
  assert.equal(warnHeapAtStart({ prepare: () => { throw new Error('no such table: datasets') } }, { log }), null)
  assert.deepEqual(lines, ['  Heap estimate skipped: no such table: datasets'])
})

test('doctor: the memory check in the server, ok against its own limit', async () => {
  const c = (await runDoctor({ app: h.app, where: 'server', offline: true, only: ['memory'] })).checks
  assert.equal(c.length, 1)
  assert.equal(c[0].id, 'memory')
  assert.equal(c[0].title, 'Memory')
  assert.equal(c[0].status, 'ok')
  assert.match(c[0].message, /within the server's heap limit/)
  const d = c[0].details as Record<string, any>
  assert.equal(d.limitSource, 'server')
  assert.ok(d.estimateMb >= 128 && d.limitMb > 0)
  assert.ok(d.datasets.some((x: { dataset: string; rows: number }) => x.dataset === 'production' && x.rows >= 60))
})

test('doctor CLI: ok, warn and fail against the NODE_OPTIONS the server gets, skip without a database', async () => {
  const env = (nodeOptions?: string) => {
    const e: NodeJS.ProcessEnv = { ...process.env, SEPARE_DATA_DIR: h.app.config.dataDir, SEPARE_PUBLIC_URL: 'http://localhost:4498', SEPARE_QUERY_CACHE_MAX_MB: '64' }
    delete e.NODE_OPTIONS
    if (nodeOptions) e.NODE_OPTIONS = nodeOptions
    return e
  }
  const check = async (e: NodeJS.ProcessEnv) => (await runDoctor({ offline: true, only: ['memory'], env: e })).checks[0]
  const ok = await check(env())
  assert.equal(ok.status, 'ok')
  assert.equal((ok.details as Record<string, unknown>).limitSource, 'process')
  const warn = await check(env('--max-old-space-size=150'))
  assert.equal(warn.status, 'warn', warn.message)
  assert.match(warn.message, /close to the heap limit of 150 MB that NODE_OPTIONS sets/)
  assert.match(warn.hint!, /NODE_OPTIONS=--max-old-space-size=1024/)
  const fail = await check(env('--max-old-space-size=100'))
  assert.equal(fail.status, 'fail')
  assert.match(fail.message, /JavaScript heap out of memory/)
  const empty = mkdtempSync(join(tmpdir(), 'separe-heap-'))
  try {
    const skip = await check({ PATH: process.env.PATH, SEPARE_DATA_DIR: empty, SEPARE_ENV_FILE: 'none' })
    assert.equal(skip.status, 'skip')
    assert.equal(skip.message, 'No database yet')
  } finally { rmSync(empty, { recursive: true, force: true }) }
})

test('GET /v1/instance/doctor?only=memory: instance admins only', async () => {
  const r = await h.call('GET', '/v1/instance/doctor?only=memory&offline=1')
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.checks[0].id, 'memory')
  assert.equal((await h.call('GET', '/v1/instance/doctor?only=memory', { anonymous: true })).status, 401)
  const editor = await h.member('heap-editor@sec.test', 'editor')
  const denied = await h.call('GET', '/v1/instance/doctor?only=memory', { cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(denied.status, 403)
  const tok = await h.token(['admin'])
  assert.notEqual((await h.call('GET', '/v1/instance/doctor?only=memory', { token: tok })).status, 200) // a project token is not an instance admin
})

// ------------------------------------------------------------------------------------------------ the real start

/**
 * start() in a child with this heap limit; its output until the server listens. V8 adds the young generation (about
 * 190 MB) to --max-old-space-size, so an empty server always fits: a query cache budget of 400 MB makes the estimate
 * larger than a 100 MB old space (about 290 MB in all) and smaller than Node's default.
 */
function startWith(maxOldSpaceMb?: number): Promise<{ code: number | null; err: string; out: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'separe-heap-start-'))
  const main = resolve(import.meta.dirname, '..', 'src', 'main.ts')
  const script = `const { start } = await import(${JSON.stringify(main)}); const s = await start({ dataDir: ${JSON.stringify(dir)}, port: 0, host: '127.0.0.1', publicUrl: 'http://localhost:4499' }); await new Promise((r) => setTimeout(r, 50)); s.stop(); process.exit(0)`
  const args = [...(maxOldSpaceMb ? [`--max-old-space-size=${maxOldSpaceMb}`] : []), '--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script]
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? dir, SEPARE_ENV_FILE: 'none', SEPARE_SECRET_KEY: Buffer.alloc(32, 9).toString('base64'), SEPARE_UPDATE_CHECK: '0', SEPARE_QUERY_CACHE_MAX_MB: '400' } })
    let err = '', out = ''
    child.stderr.on('data', (b) => { err += b })
    child.stdout.on('data', (b) => { out += b })
    child.on('exit', (code) => { rmSync(dir, { recursive: true, force: true }); done({ code, err, out }) })
  })
}

test('start(): one warning when the heap limit is too small for the datasets, none when there is room', async () => {
  const [small, room] = await Promise.all([startWith(100), startWith()])
  assert.equal(small.code, 0, small.err)
  assert.match(small.err, /Memory: the datasets need about 4\d\d MB of heap, more than this process's limit of 2\d\d MB/)
  assert.equal(small.err.match(/Memory: the datasets need/g)?.length, 1)
  assert.match(small.err, /NODE_OPTIONS=--max-old-space-size=1024/)
  assert.match(small.out, /Separe on http/)
  assert.equal(room.code, 0, room.err)
  assert.doesNotMatch(room.err, /Memory:|Heap estimate/)
  assert.match(room.out, /Separe on http/)
})
