// TES-995: `separe-server analytics setup`: from SQLite to Postgres and back with the same numbers, what it asks before it
// replaces something, the .env file, and that no output has a password.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { analyticsCli } from '../src/cli/analytics.ts'
import { copyRows, countRows } from '../src/analytics/copy.ts'
import { generateDemoHistory } from '../src/analytics/demo.ts'
import { AnalyticsDb } from '../src/analytics/postgres/db.ts'
import { openSchema } from '../src/analytics/postgres/schema.ts'
import { setupAnalytics, type SetupRequest } from '../src/analytics/setup.ts'
import { TABLES, columnsOf, keysOf } from '../src/analytics/tables.ts'
import type { Config } from '../src/config.ts'
import { changeEnvFile } from '../src/setup/env-file.ts'
import { analyticsFolder, closeAnalytics, options, pgEngine, pgTarget, policy, requestBatch } from './analytics-engines.ts'
import { SqliteEngine } from '../src/analytics/sqlite/engine.ts'
import { ENGINE, PG_URL, POSTGRES_ONLY } from './engines.ts'
import { inProcess, withEnv } from './cli-helpers.ts'
import { securityHarness } from './security-helpers.ts'

const skip = POSTGRES_ONLY, URL_KEY = 'SEPARE_ANALYTICS_DATABASE_URL', SCHEMA_KEY = 'SEPARE_ANALYTICS_DATABASE_SCHEMA'
after(closeAnalytics)

/** Every row of a file, but the request log. */
function contents(file: string): Record<string, unknown[][]> {
  const db = new DatabaseSync(file, { readOnly: true })
  db.exec('PRAGMA busy_timeout = 2000') // the reader thread of the closed engine may still let go of the file
  try {
    const out: Record<string, unknown[][]> = {}
    for (const t of Object.keys(TABLES)) out[t] = db.prepare(`SELECT ${columnsOf(t).join(', ')} FROM ${t} ORDER BY ${keysOf(t).join(', ')}`).all().map((r) => Object.values(r))
    out.alert_events = db.prepare('SELECT ts, project, rule, label, metric, kind, value, threshold, "window", notified FROM alert_events ORDER BY ts, rule').all().map((r) => Object.values(r))
    out.meta = db.prepare("SELECT k, v FROM meta WHERE k = 'secret' OR k LIKE 'demo:%' ORDER BY k").all().map((r) => Object.values(r))
    return out
  } finally { db.close() }
}
/** A folder with a history in analytics.db. */
async function recorded(): Promise<string> {
  const dir = analyticsFolder(), e = new SqliteEngine(options({ dataDir: dir })), now = Date.now()
  e.write(requestBatch('own', 3))
  await generateDemoHistory(e, { projectId: 'demo', now, days: 2, historyDays: 35, tokens: { read: { id: 'tok_r', label: 'Website' }, agent: { id: 'tok_a', label: 'Agent' } },
    content: [{ dataset: 'production', documents: 9, assets: 2, assetBytes: 100 }], files: [{ hash: 'a'.repeat(40), dataset: 'production', kind: 'image', used: true, size: 90_000 }] })
  await e.claimAlert(null, { project: 'demo', rule: 'r', state: 'firing', since: now, value: 1.5, checked: now, notified: null }, { ts: now, project: 'demo', rule: 'r', label: 'R', metric: 'p95', kind: 'fired', value: 1.5, threshold: 1, window: 5, notified: null })
  await e.known({ hours: [], days: [], secret: true })
  await e.retain(policy())
  await e.close()
  return dir
}
/** A request with the answers a person gives, and what was asked. */
function request(dir: string, to: string, o: Partial<SetupRequest> & { url?: string; own?: string } = {}) {
  const asked: string[] = [], { url, own, ...rest } = o
  const r: SetupRequest = {
    config: { dataDir: dir, ...(url ? { analyticsDatabaseUrl: url } : {}), ...(own ? { analyticsDatabaseSchema: own } : {}) } as Config,
    to, instance: 'test', envFile: null, setOutside: false, confirm: async (what) => { asked.push(what); return true }, ...rest,
  }
  return { asked, run: () => setupAnalytics(r) }
}
const near = (a: unknown, b: unknown) => a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a)))

test('to Postgres and back: every counter, statistic and alert is the same, and the day and month rows are made again', { skip }, async () => {
  const dir = await recorded(), back = analyticsFolder(), { url, schema } = pgTarget()
  const before = contents(join(dir, 'analytics.db'))
  const there = await request(dir, url, { schema }).run()
  assert.equal(there.history.copied, true)
  assert.ok(there.history.requestsLeft > 0)
  assert.equal((await countRows({ engine: 'sqlite', file: join(dir, 'analytics.db') }))!.rows, there.history.rows)
  const here = await request(back, 'sqlite', { url, own: schema }).run()
  assert.equal(here.history.rows, there.history.rows)
  const now = contents(join(back, 'analytics.db'))
  for (const [t, rows] of Object.entries(before)) {
    assert.equal(now[t].length, rows.length, t)
    rows.forEach((r, i) => r.forEach((x, j) => assert.ok(near(x, now[t][i][j]), `${t} row ${i} column ${j}: ${x} and ${now[t][i][j]}`)))
  }
  assert.ok(before.rollup_day.length && before.dim_month.length && before.meta.length === 2)
  assert.match(here.next.join('\n'), new RegExp(`DROP SCHEMA "${schema}" CASCADE;`))
})

test('a dry run changes nothing; a repeated run replaces the numbers instead of adding them, and asks first', { skip }, async () => {
  const dir = await recorded(), { url, schema } = pgTarget(), envFile = join(dir, '.env')
  writeFileSync(envFile, 'A=1\n', { mode: 0o644 })
  const dry = request(dir, url, { schema, envFile, dryRun: true })
  const plan = await dry.run()
  assert.deepEqual([plan.dryRun, plan.history.copied, plan.setting.written, plan.steps.length], [true, false, false, 4])
  assert.equal(readFileSync(envFile, 'utf8'), 'A=1\n')
  const db = new AnalyticsDb({ url, schema })
  try {
    assert.equal(await countRows({ engine: 'postgres', db }), null)
    assert.equal((await db.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [schema])).rowCount, 0)
    const first = request(dir, url, { schema }), one = await first.run()
    assert.deepEqual(first.asked, [])
    const counted = await countRows({ engine: 'postgres', db })
    const no = await request(dir, url, { schema, confirm: async () => false }).run()
    assert.deepEqual([no.cancelled, no.steps], [true, []])
    const again = request(dir, url, { schema }), two = await again.run()
    assert.match(again.asked.join(), /counters and statistics in/)
    assert.equal(two.history.rows, one.history.rows)
    assert.deepEqual(await countRows({ engine: 'postgres', db }), counted)
    // The server uses it now: nothing to copy and nothing to ask.
    const used = request(dir, url, { url, own: schema, schema }), three = await used.run()
    assert.deepEqual([used.asked, three.history.copied, three.next, three.setting.set], [[], false, [], []])
    assert.match(three.history.reason!, /already/)
  } finally { await db.close() }
})

test('the variable was set before the history was copied: it still comes from the file, once', { skip }, async () => {
  const dir = await recorded(), { url, schema } = pgTarget()
  const r = await request(dir, url, { url, own: schema }).run()
  assert.equal(r.history.copied, true)
  assert.deepEqual(r.next, [])
  const again = await request(dir, url, { url, own: schema }).run()
  assert.equal(again.history.copied, false)
})

test('a schema of another instance is taken over only after a question, and a schema of a content never', { skip }, async () => {
  const dir = analyticsFolder(), target = pgTarget()
  const e = pgEngine(target, { instance: () => 'another' })
  await e.write(requestBatch('p', 2)); await e.close()
  const mine = request(dir, target.url, { schema: target.schema, confirm: async () => false })
  assert.equal((await mine.run()).cancelled, true)
  const yes = request(dir, target.url, { schema: target.schema })
  await yes.run()
  assert.match(yes.asked.join(), /another Separe instance/)
  const db = new AnalyticsDb(target)
  try {
    await openSchema(db, 'test') // it is this instance's now
    const content = pgTarget()
    await db.query(`CREATE SCHEMA "${content.schema}"`)
    await db.query(`CREATE TABLE "${content.schema}"._migrations_applied (name text)`)
    await assert.rejects(request(dir, content.url, { schema: content.schema }).run(), (x: any) => x.code === 'analytics_database_in_use')
  } finally { await db.close() }
})

test('a project that is being erased is not copied', { skip }, async () => {
  const dir = analyticsFolder(), file = join(dir, 'analytics.db'), e = new SqliteEngine(options({ dataDir: dir }))
  e.write(requestBatch('stays', 2)); e.write(requestBatch('goes', 2)); e.setMark('erase:goes', '1'); await e.close()
  const target = pgTarget(), db = new AnalyticsDb(target)
  try {
    await openSchema(db, 'test')
    await copyRows({ engine: 'sqlite', file }, { engine: 'postgres', db })
    assert.deepEqual((await db.query('SELECT DISTINCT project FROM rollup_hour')).rows, [{ project: 'stays' }])
    assert.equal((await db.query("SELECT 1 FROM meta WHERE k LIKE 'erase:%'")).rowCount, 0)
  } finally { await db.close() }
})

test('a missing database is made; a wrong password, a missing right and a server that is away are named without the password', { skip }, async () => {
  const dir = analyticsFolder(), name = `ana_db_${randomBytes(4).toString('hex')}`, role = `${name}_r`, u = new URL(PG_URL!)
  const admin = new AnalyticsDb({ url: PG_URL!, schema: 'public' })
  const { Client } = (await import('pg' as string)).default
  const own = new Client({ connectionString: PG_URL }); await own.connect()
  try {
    u.pathname = `/${name}`
    const plan = await request(dir, u.toString(), { dryRun: true }).run()
    assert.match(plan.steps[0], /^Create the database/)
    await request(dir, u.toString()).run()
    assert.equal((await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount, 1)
    await own.query(`CREATE ROLE ${role} LOGIN PASSWORD 'pw-of-the-role'`)
    u.username = role; u.password = 'pw-of-the-role'
    await assert.rejects(request(dir, u.toString(), { schema: 'fresh' }).run(), (x: any) => x.code === 'analytics_setup_refused' && x.hint.includes(`CREATE SCHEMA fresh AUTHORIZATION ${role}`))
    u.password = 'wrong-password'
    await assert.rejects(request(dir, u.toString()).run(), (x: any) => x.code === 'analytics_unavailable' && !JSON.stringify([x.message, x.hint, x.details]).includes('wrong-password'))
    await assert.rejects(request(dir, 'postgres://u:secret-word@127.0.0.1:1/x').run(), (x: any) => x.code === 'analytics_unavailable' && !JSON.stringify([x.message, x.hint]).includes('secret-word'))
    await assert.rejects(request(dir, 'main').run(), (x: any) => x.code === 'analytics_database_url_invalid')
  } finally {
    await admin.close()
    await own.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); await own.query(`DROP ROLE IF EXISTS ${role}`); await own.end()
  }
})

test('.env: only the two variables change, mode 0600; without a file that can be written the lines are printed without the password', { skip }, async () => {
  const dir = analyticsFolder(), target = pgTarget(), envFile = join(dir, '.env'), text = "# mine\nA=1\nB='two words'\n"
  writeFileSync(envFile, text, { mode: 0o644 })
  const to = (o: Parameters<typeof request>[2] = {}) => request(dir, target.url, { schema: target.schema, ...o }).run()
  assert.equal((await to({ envFile })).setting.written, true)
  const written = readFileSync(envFile, 'utf8')
  assert.ok(written.startsWith(text) && written.includes(`${URL_KEY}=${target.url}\n${SCHEMA_KEY}=${target.schema}\n`), written)
  assert.equal(statSync(envFile).mode & 0o777, 0o600)
  assert.equal((await request(dir, 'sqlite', { url: target.url, own: target.schema, envFile, history: false }).run()).setting.written, true)
  assert.equal(readFileSync(envFile, 'utf8'), text)
  // A variable that is there twice, and with `export`.
  writeFileSync(envFile, `A=1\nexport ${URL_KEY}=old\nB=2\n${URL_KEY}=older\n`)
  changeEnvFile(envFile, { [URL_KEY]: 'main' })
  assert.equal(readFileSync(envFile, 'utf8'), `A=1\n${URL_KEY}=main\nB=2\n`)

  const locked = join(dir, 'locked'); mkdirSync(locked); writeFileSync(join(locked, '.env'), text); chmodSync(locked, 0o500)
  try {
    for (const o of [{ envFile: null }, { envFile: join(dir, 'none') }, { envFile, setOutside: true }, ...(process.getuid?.() === 0 ? [] : [{ envFile: join(locked, '.env') }])]) {
      const r = await to(o)
      assert.equal(r.setting.written, false)
      assert.ok(r.setting.problem)
      assert.match(r.next[0], new RegExp(`^Set ${URL_KEY}=postgres://.*\\(with the password\\)$`))
      assert.ok(!JSON.stringify(r).includes(new URL(target.url).password + '@'))
    }
  } finally { chmodSync(locked, 0o700) }
})

test('the command: status and setup with a dry run, the URL from the environment, what it refuses', { skip }, async () => {
  const h = await securityHarness(), target = pgTarget(), envFile = join(h.dir, 'server.env')
  after(() => h.cleanup())
  writeFileSync(envFile, 'A=1\n')
  const run = (args: string[], vars: Record<string, string> = {}) => withEnv({ SEPARE_DATA_DIR: h.dir, SEPARE_ENV_FILE: envFile, [URL_KEY]: undefined, [SCHEMA_KEY]: undefined, ...vars }, () => inProcess(() => analyticsCli(args)))
  const status = await run(['status', '--json'])
  assert.deepEqual([status.code, JSON.parse(status.out).engine], [0, 'sqlite'], status.all)
  const inEnv = { [URL_KEY]: target.url }
  const dry = await run(['setup', '--to', 'postgres', '--schema', target.schema, '--dry-run', '--json'], inEnv)
  assert.equal(dry.code, 0, dry.all)
  assert.equal(readFileSync(envFile, 'utf8'), 'A=1\n')
  const done = await run(['setup', '--to', 'postgres', '--schema', target.schema], inEnv)
  assert.equal(done.code, 0, done.all)
  assert.ok(readFileSync(envFile, 'utf8').includes(`${URL_KEY}=${target.url}`))
  const there = await run(['status'], { ...inEnv, [SCHEMA_KEY]: target.schema })
  assert.equal(there.code, 0, there.all)
  assert.match(there.out, /Postgres \d+/)
  for (const r of [dry, done, there]) assert.ok(!r.all.includes(`:${new URL(target.url).password}@`), r.all)
  for (const [args, code] of [[['setup'], 1], [['setup', '--to', 'mysql://x'], 1], [['setup', '--to', 'postgres'], 1], [['status', '--to', 'main'], 2], [['nothing'], 1]] as const) assert.equal((await run([...args])).code, code, args.join(' '))
  const main = await run(['setup', '--to', 'main', '--schema', target.schema, '--dry-run', '--json'])
  if (ENGINE === 'sqlite') assert.match(main.all, /analytics_database_url_invalid/)
  else assert.deepEqual([main.code, JSON.parse(main.out).setting.set[0].value], [0, 'main'], main.all)
  assert.ok(!existsSync(join(h.dir, 'server.env.bak')))
})
