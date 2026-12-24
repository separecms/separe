// TES-995: the analytics on Postgres where it differs from a file: a database that is away, a connection lost at the
// commit, several servers at once, partitions, and whose schema it is. The answers of the reads: analytics-contract.test.ts.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { randomBytes } from 'node:crypto'
import { AnalyticsDb, describeFailure } from '../src/analytics/postgres/db.ts'
import type { PostgresEngine } from '../src/analytics/postgres/engine.ts'
import { Outbox } from '../src/analytics/outbox.ts'
import { rowsOf } from '../src/analytics/tables.ts'
import { parseRange } from '../src/analytics/filters.ts'
import { partitionOf } from '../src/analytics/postgres/schema.ts'
import { rowBytes } from '../src/analytics/postgres/writer.ts'
import { closeAnalytics, pgEngine, pgTarget, policy, rawRow, requestBatch, until, wire } from './analytics-engines.ts'
import { readFilter } from './analytics-reads.ts'
import { PG_URL, POSTGRES_ONLY } from './engines.ts'
import { openPostgres } from '../src/store/postgres/db.ts'

const skip = POSTGRES_ONLY, DAY = 86400_000
after(closeAnalytics)
const day = (project: string | null) => ({ f: readFilter(project), r: parseRange({ range: '24h' }) })
const total = async (e: PostgresEngine, project: string | null = null) => (await e.read('totals', day(project))).requests
const logged = async (e: PostgresEngine, project: string) => (await e.read('storage', { project })).rows.requests
const code = (p: Promise<unknown>) => p.then(() => 'ok', (e: { code?: string }) => e.code)

// ------------------------------------------------------------------------------------------------ away
test('a start without the database, an outage and a recovery: nothing waits for it, and what was counted is stored later', { skip }, async () => {
  const w = await wire(), target = { ...pgTarget(), url: w.url }
  w.cut()
  const e = pgEngine(target)
  await e.write(requestBatch('p', 10))
  assert.deepEqual(await e.known({ hours: [{ project: 'p', hour: 0 }], days: [], secret: true }).then((k) => [k.hours[0].tag.size, k.secret]), [0, null])
  let h = e.health()
  assert.deepEqual([h.available, h.waiting, h.lost], [false, { requests: 10, logRows: 10 }, { requests: 0, logRows: 0 }])
  assert.ok(h.since! <= Date.now() && h.problem!.hint.includes('reaches its address and port'))
  assert.ok(!JSON.stringify(h).includes(new URL(w.url).password), 'no password')
  const at = Date.now()
  assert.deepEqual([await code(e.read('totals', day('p'))), await code(e.erase('p')), await code(e.mark('x'))], ['analytics_unavailable', 'analytics_unavailable', 'analytics_unavailable'])
  await e.retain(policy())
  assert.ok(Date.now() - at < 500, 'reads do not wait for a database that is known to be away')
  w.mend()
  await until(() => e.health().available)
  await until(() => e.health().waiting.requests === 0)
  assert.deepEqual([await total(e, 'p'), await logged(e, 'p')], [10, 10])
  // Again, in the middle of the work.
  w.cut()
  assert.equal(await code(e.read('totals', day('p'))), 'analytics_unavailable')
  for (let i = 0; i < 3; i++) await e.write(requestBatch('p', 5))
  h = e.health()
  assert.deepEqual(h.waiting, { requests: 15, logRows: 15 })
  w.mend()
  assert.equal(await e.probe(), true)
  assert.deepEqual([await total(e, 'p'), await logged(e, 'p')], [25, 25])
})

test('a connection lost at the commit: the flush is sent again and counted once', { skip }, async () => {
  const w = await wire(), e = pgEngine({ ...pgTarget(), url: w.url })
  await e.write(requestBatch('p', 1))
  const batch = requestBatch('p', 100)
  w.loseCommit()
  await e.write(batch)
  assert.equal(e.health().available, false)
  assert.deepEqual(e.health().waiting, { requests: 100, logRows: 100 })
  await e.write(requestBatch('p', 7)) // meanwhile
  assert.equal(await e.probe(), true)
  assert.deepEqual([await total(e, 'p'), await logged(e, 'p')], [108, 108])
  assert.equal(new Set(batch.raw.map((r) => r.id)).size, 100)
})

test('the outbox: log rows go first, then counters are refused; both are counted', () => {
  const box = new Outbox({ logSize: 2000, rows: 6, parcel: 3 })
  const add = (project: string, n: number) => { const b = requestBatch(project, n); box.add(rowsOf(b), b.raw) }
  add('a', 100)
  assert.ok(box.lost.logRows > 0 && box.lost.logRows < 100)
  assert.equal(box.lost.requests, 0)
  const parcel = box.next()!
  assert.equal(parcel.raw.length, 3)
  assert.equal(box.next(), parcel, 'the same parcel until it is stored')
  for (const p of ['a', 'a', 'b', 'c']) add(p, 1)
  assert.equal(box.lost.requests, 0)
  add('d', 5)
  assert.equal(box.lost.requests, 5, 'no room for another project')
  assert.deepEqual(box.waiting().requests, 104)
  box.stored()
  assert.equal(box.next()!.seq, 2)
  box.giveUp()
  assert.equal(box.lost.requests, 9)
})

test('a flush the database refuses is given up and counted; the next one is stored', { skip }, async () => {
  const target = pgTarget(), e = pgEngine(target)
  await e.write(requestBatch('p', 1))
  await e.db.query('ALTER TABLE rollup_hour ADD CONSTRAINT no_bad CHECK (project <> $$bad$$)')
  await e.write(requestBatch('bad', 3))
  assert.deepEqual([e.health().available, e.health().lost], [true, { requests: 3, logRows: 3 }])
  await e.write(requestBatch('p', 1))
  assert.deepEqual([await total(e), await logged(e, 'bad')], [2, 0])
})

// ------------------------------------------------------------------------------------------------ several servers
test('servers that write, roll up and trim at once: every request is counted once', { skip }, async () => {
  const target = pgTarget(), servers = [1, 2, 3].map(() => pgEngine(target))
  const now = Date.now(), at = Math.floor(now / 3600_000) * 3600_000
  await Promise.all(servers.flatMap((e, s) => [
    (async () => { for (let i = 0; i < 25; i++) await e.write(requestBatch(`p${i % 3}`, 4, at - ((i * 7 + s) % 60) * 3600_000)) })(),
    (async () => { for (let i = 0; i < 6; i++) { await e.retain(policy({ now: now - (6 - i) * 5 * 3600_000 })); await sleep(10) } })(),
  ]))
  for (const e of servers) assert.deepEqual([e.health().available, e.health().lost], [true, { requests: 0, logRows: 0 }])
  const [e] = servers
  await e.retain(policy({ now }))
  const sums = (await e.db.query('SELECT (SELECT sum(n) FROM rollup_hour) AS hour, (SELECT sum(n) FROM rollup_day) AS day, (SELECT sum(n) FROM rollup_month) AS month, (SELECT count(*) FROM requests) AS log, (SELECT sum(rows) FROM request_days) AS days')).rows[0]
  // The hour that runs is in no day row yet.
  const running = Number((await e.db.query('SELECT coalesce(sum(n), 0) AS n FROM rollup_hour WHERE bucket >= $1', [at / 1000])).rows[0].n)
  assert.deepEqual(sums, { hour: 300, day: 300 - running, month: 300 - running, log: 300, days: 300 })
  assert.equal((await e.db.query('SELECT count(DISTINCT id) AS n FROM requests')).rows[0].n, 300, 'a number of a request is given once')
})

test('an erase on one server: the others store nothing of the project until it is done, and any of them can finish it', { skip }, async () => {
  const target = pgTarget(), a = pgEngine(target), b = pgEngine(target)
  await a.write(requestBatch('gone', 20)); await b.write(requestBatch('gone', 20)); await b.write(requestBatch('stays', 5))
  // A server that stopped in the middle left its mark.
  await a.upkeep.markErase('gone')
  await b.write(requestBatch('gone', 9))
  assert.equal(b.erasing('gone'), true, 'the other server knows')
  const c = pgEngine(target)
  await c.read('log', { project: null }) // the first contact goes on with it
  await until(async () => (await c.db.query("SELECT 1 FROM meta WHERE k = 'erase:gone'")).rowCount === 0)
  assert.deepEqual([await logged(a, 'gone'), await total(a, 'gone'), await total(a, 'stays')], [0, 0, 5])
  await b.write(requestBatch('gone', 2)) // reads that the erase is done
  assert.equal(b.erasing('gone'), false)
  assert.equal(await a.erase('stays'), true)
  assert.equal(await total(b, 'stays'), 0)
})

// ------------------------------------------------------------------------------------------------ the request log
test('the request log: a partition per day, made ahead; whole days are dropped; the estimate of its size', { skip }, async () => {
  const e = pgEngine(), now = Date.now(), today = Math.floor(now / DAY) * 86400
  await e.write(requestBatch('p', 5))
  const tables = async () => (await e.db.query("SELECT tablename AS t FROM pg_tables WHERE schemaname = current_schema() AND tablename LIKE 'requests_%' ORDER BY 1")).rows.map((r) => r.t as string)
  assert.deepEqual(await tables(), [0, 1, 2, 3].map((d) => partitionOf(today + d * 86400)))
  for (let d = 1; d < 9; d++) { const b = requestBatch('p', 0, now - d * DAY); for (let i = 0; i < 2000; i++) b.raw.push(rawRow('p', now - d * DAY - i, { rid: randomBytes(12).toString('hex'), tag: 'website.page', client: 'separe-js/0.251', source: 'website', fp: randomBytes(8).toString('hex'), path: `/p/x/v1/data/query/production/${i}`, ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36', params: '{"slug":"a-page"}' })); await e.write(b) }
  const estimate = rowBytes(rawRow('p', now, { rid: 'x'.repeat(24), tag: 'website.page', client: 'separe-js/0.251', source: 'website', fp: 'x'.repeat(16), path: '/p/x/v1/data/query/production/1000', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36', params: '{"slug":"a-page"}' }))
  const real = (await e.db.query(`SELECT pg_total_relation_size('${partitionOf(today - 5 * 86400)}') / 2000 AS n`)).rows[0].n as number
  assert.ok(Math.abs(estimate / real - 1) < 0.35, `a row takes ${real} bytes, estimated ${estimate}`)
  await e.retain(policy({ requestDays: () => 4 }))
  const left = await tables()
  assert.equal(left[0], partitionOf(today - 4 * 86400), 'the day the limit is in stays, without its older rows')
  // The size limit: the oldest go, and the log says since when it is complete.
  const before = await e.read('log', { project: 'p' })
  assert.equal(before.cutBySize, null)
  await e.retain(policy({ requestDays: () => 4, log: { maxBytes: before.bytes / 2, chosen: true } }))
  const cut = await e.read('log', { project: 'p' })
  assert.ok(cut.bytes <= before.bytes / 2 && cut.bytes > before.bytes / 2 * 0.9, `${cut.bytes} of ${before.bytes}`)
  assert.ok(cut.cutBySize! < cut.oldest! && cut.oldest! - cut.cutBySize! < DAY)
  assert.equal((await e.db.query('SELECT sum(rows) AS n FROM request_days')).rows[0].n, (await e.db.query('SELECT count(*) AS n FROM requests')).rows[0].n)
})

// ------------------------------------------------------------------------------------------------ reports
test('a report over its time ends with 504, the small reads go on, and the same report is read once', { skip }, async () => {
  const e = pgEngine(undefined, {}, { read: { runMs: 300, queue: 1 } })
  await e.write(requestBatch('p', 5))
  const lock = pgEngine(e.db.target)
  let free!: () => void
  const held = lock.db.tx(async (c) => { await c.query('LOCK TABLE rollup_hour, rollup_minute, dim_hour, dim_minute IN ACCESS EXCLUSIVE MODE'); await new Promise<void>((r) => { free = r }) })
  await until(() => free)
  const slow = [1, 2, 3].map((d) => code(e.read('totals', { f: readFilter(`p${d}`), r: parseRange({ range: '24h' }) })))
  assert.equal(await code(e.read('totals', day('p4'))), 'analytics_busy')
  const at = Date.now()
  assert.equal((await e.read('log', { project: 'p' })).rows, 5)
  assert.ok(Date.now() - at < 200)
  assert.deepEqual(await Promise.all(slow), ['analytics_timeout', 'analytics_timeout', 'analytics_timeout'])
  free(); await held
  assert.equal(await total(e, 'p'), 5)
  assert.equal(e.health().available, true)
})

// ------------------------------------------------------------------------------------------------ whose schema it is
test('a schema of another instance, of the content or of a newer Separe is refused with the fix', { skip }, async () => {
  const target = pgTarget(), mine = pgEngine(target)
  await mine.write(requestBatch('p', 1))
  const other = pgEngine(target, { instance: () => 'another' })
  await other.write(requestBatch('p', 5))
  assert.deepEqual([other.health().problem?.code, other.health().waiting.requests], ['analytics_database_in_use', 5])
  assert.match(other.health().problem!.hint, /SEPARE_ANALYTICS_DATABASE_SCHEMA/)
  assert.equal(await total(mine, 'p'), 1)

  const content = pgTarget(), db = openPostgres(PG_URL!, { schema: content.schema })
  db.close()
  const wrong = pgEngine(content)
  assert.equal(await wrong.probe(), false)
  assert.equal(wrong.health().problem?.code, 'analytics_database_in_use')

  await mine.db.query("UPDATE meta SET v = '999' WHERE k = 'schema_version'")
  const old = pgEngine(target)
  assert.equal(await old.probe(), false)
  assert.equal(old.health().problem!.code, 'database_schema_unknown')
})

test('several servers make the schema at once; a user without the right to create one is told so', { skip }, async () => {
  const target = pgTarget(), all = [1, 2, 3, 4].map(() => pgEngine(target))
  assert.deepEqual(await Promise.all(all.map((e) => e.probe())), [true, true, true, true])
  const admin = new AnalyticsDb(pgTarget()), role = `ana_${randomBytes(4).toString('hex')}`
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'p%w'`)
  try {
    const url = new URL(PG_URL!); url.username = role; url.password = encodeURIComponent('p%w')
    const e = pgEngine({ ...pgTarget(), url: url.href })
    assert.equal(await e.probe(), false)
    assert.deepEqual([e.health().problem!.code, e.health().problem!.hint.includes('CREATE privilege')], ['42501', true])
    url.password = 'wrong'
    const bad = pgEngine({ ...pgTarget(), url: url.href })
    if (!await bad.probe()) assert.deepEqual([bad.health().problem!.code, JSON.stringify(bad.health()).includes('wrong')], ['28P01', false])
  } finally { await admin.query(`DROP ROLE ${role}`); await admin.close() }
  assert.equal(describeFailure(new Error('cannot use postgres://u:s3cret@h/db'), { url: 'postgres://u:s3cret@h/db', schema: 'x' }).message, 'cannot use ***')
})
