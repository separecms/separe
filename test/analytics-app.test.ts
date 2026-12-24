// TES-995: a whole server with its analytics on Postgres: the routes, the status, metrics, database pages, doctor and
// backups with the database there and with it away. The content must not notice.
import './all-modules.ts'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { analytics } from '../src/analytics/index.ts'
import { INSTANCE_KEY } from '../src/analytics/target.ts'
import { restoreServer } from '../src/backups/restore.ts'
import { serverBackups } from '../src/backups/service.ts'
import { loadConfig } from '../src/config.ts'
import { readTarToMap } from '../src/dataops/tar.ts'
import { deleteProject, purgeProject } from '../src/projects/trash.ts'
import { App } from '../src/server/context.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import { closeAnalytics, pgTarget, until, wire } from './analytics-engines.ts'
import { POSTGRES_ONLY, SQLITE_ONLY } from './engines.ts'
import { securityHarness } from './security-helpers.ts'

const skip = POSTGRES_ONLY, JOB = { kind: 'system', via: 'job' } as never
const cleanups: (() => unknown)[] = []
after(async () => { for (const f of cleanups.reverse()) await f(); await closeAnalytics() })

async function server(url: string, schema: string) {
  const h = await securityHarness({ analyticsDatabaseUrl: url, analyticsDatabaseSchema: schema })
  cleanups.push(async () => { await analytics(h.app).close(); h.cleanup() })
  return { ...h, get: (path: string, o: Parameters<typeof h.call>[2] = {}) => h.call('GET', path, o), collector: analytics(h.app) }
}
const requests = (json: { totals?: { requests: number } }) => json.totals?.requests

test('a server with its analytics on Postgres: reads, status, metrics, the database pages and an erase', { skip }, async () => {
  const { url, schema } = pgTarget(), s = await server(url, schema), pw = new URL(url).password
  for (let i = 0; i < 5; i++) await s.get(`/v1/projects/${s.pid}`)
  await s.collector.flush()
  const base = `/v1/projects/${s.pid}/analytics`
  assert.ok(requests((await s.get(`${base}/overview?range=1h`)).json)! >= 5)
  assert.ok((await s.get(`${base}/requests?range=1h`)).json.items.length >= 5)
  assert.equal((await s.get(`${base}/settings`)).json.engine, 'postgres')

  const storage = (await s.get('/v1/instance/storage')).json.analytics
  assert.deepEqual([storage.kind, storage.schema, storage.sharedWithContent, storage.available, storage.lost], ['postgres', schema, false, true, { requests: 0, logRows: 0 }])
  const db = await s.get('/v1/instance/database?refresh=1')
  const own = db.json.databases.find((d: { id: string }) => d.id === 'analytics')
  assert.deepEqual([own.engine, own.error, own.files], ['postgres', undefined, []])
  assert.ok(own.tables > 10 && own.bytes > 0 && db.json.analytics.available)
  assert.ok(!db.json.tables.some((t: { name: string }) => /^requests_\d/.test(t.name)), 'the partitions are one table')
  const plan = await s.get('/v1/instance/database/maintenance')
  assert.equal(plan.json.targets.find((t: { id: string }) => t.id === 'analytics').engine, 'postgres')
  const settings = await s.get('/v1/instance/backups')
  assert.equal(settings.json.environment.analytics, 'postgres')
  if (pw) for (const r of [db, plan]) assert.ok(!r.text.includes(`:${pw}@`), 'no password')

  // The same answers for people without the rights.
  const viewer = await s.member('viewer@sec.test', 'viewer')
  for (const path of ['/v1/instance/storage', '/v1/instance/database', '/v1/instance/database/maintenance']) assert.equal((await s.get(path, viewer)).status, 403, path)
  assert.equal((await s.get(`${base}/overview`, { token: await s.token(['content:read']) })).status, 403)

  const erased = await s.call('DELETE', `${base}?confirm=${s.pid}`)
  assert.equal(erased.status, 200, erased.text)
  assert.ok(erased.json.total > 0)
  const doc = (await runDoctor({ app: s.app, only: ['analytics'] })).checks[0]
  assert.equal(doc.status, 'ok', doc.message)
})

test('a server that starts without the analytics database says so before the first request', { skip }, async () => {
  const w = await wire(), { schema } = pgTarget()
  w.cut()
  const s = await server(w.url, schema)
  await until(() => !s.collector.engine.health().available)
  assert.match((await runDoctor({ app: s.app, only: ['analytics'] })).checks[0].message, /content is not affected/)
})

test('the analytics database is away: the content and its pages work, reports answer 503, and it recovers', { skip }, async () => {
  const w = await wire(), { schema } = pgTarget(), s = await server(w.url, schema)
  await s.get(`/v1/projects/${s.pid}`)
  await s.collector.flush()
  const other = await s.call('POST', '/v1/projects', { body: { name: 'To delete' } })
  w.cut()
  const base = `/v1/projects/${s.pid}/analytics`
  const away = await s.get(`${base}/overview?range=1h`)
  assert.deepEqual([away.status, away.json.error.code], [503, 'analytics_unavailable'])
  assert.ok(away.json.error.hint)
  assert.equal((await s.call('DELETE', `${base}?confirm=${s.pid}`)).status, 503)
  const settings = await s.get(`${base}/settings`)
  assert.deepEqual([settings.status, settings.json.storage], [200, null])
  assert.equal((await s.get('/v1/instance/logging')).json.requestLog, null)

  const made = await s.call('POST', `/v1/projects/${s.pid}/datasets`, { body: { name: 'extra' } })
  assert.ok(made.status < 300, made.text)
  for (let i = 0; i < 4; i++) assert.equal((await s.get(`/v1/projects/${s.pid}`)).status, 200)
  await s.collector.flush()
  const storage = (await s.get('/v1/instance/storage')).json.analytics
  assert.equal(storage.available, false)
  assert.ok(storage.since && storage.problem.message && storage.problem.hint)
  const db = (await s.get('/v1/instance/database?refresh=1')).json
  assert.ok(db.databases.find((d: { id: string }) => d.id === 'analytics').error)
  assert.ok(db.databases[0].tables > 10, 'the content is measured')
  assert.equal((await s.get('/v1/instance/database/maintenance')).status, 200)
  const health = await runDoctor({ app: s.app, only: ['analytics'] })
  assert.equal(health.checks[0].status, 'warn')
  assert.match(health.checks[0].message, /content is not affected/)
  const gone: string = other.json.id ?? other.json.project.id
  await deleteProject(s.app, gone, { userId: null, actor: JOB })
  await purgeProject(s.app, gone, { actor: JOB })
  assert.equal(s.app.admin.project(gone) ?? null, null, 'a project is deleted without its analytics')

  w.mend()
  await until(async () => { await s.collector.flush(); const x = s.collector.engine.health(); return x.available && !x.waiting.requests })
  const after = requests((await s.get(`${base}/overview?range=1h`)).json)!
  assert.ok(after >= 5, `${after} requests`)
  assert.equal((await runDoctor({ app: s.app, only: ['analytics'] })).checks[0].status, 'ok')
})

test('backups: analytics on Postgres are not in the archive, and a restore says so in both directions', { skip: skip || SQLITE_ONLY('the archive holds db/separe.db') }, async () => {
  const out = mkdtempSync(join(tmpdir(), 'separe-ana-bk-')), { url, schema } = pgTarget()
  cleanups.push(() => rmSync(out, { recursive: true, force: true }))
  process.env.SEPARE_BACKUP_DIR = out
  const archiveOf = async (app: App) => {
    const svc = serverBackups(app), r = await (await svc.run({ source: 'manual', actor: 'test' })).done
    assert.equal(r.status, 'ok', r.error ?? '')
    const file = join(out, 'server', svc.archives()[0].file)
    const files = await readTarToMap(Readable.from([readFileSync(file)]))
    return { file, names: [...files.keys()] }
  }
  try {
    const s = await server(url, schema)
    await s.get(`/v1/projects/${s.pid}`)
    await s.collector.flush()
    const id = s.app.admin.settings.raw(INSTANCE_KEY)
    assert.ok(id)
    // A file from the time before the move.
    new DatabaseSync(join(s.dir, 'analytics.db')).exec('CREATE TABLE old (x)')
    const pg = await archiveOf(s.app)
    assert.ok(!pg.names.some((n) => n.includes('analytics.db')), pg.names.join(', '))

    // Into a server with its analytics in SQLite: they stay as they are.
    const home = join(out, 'restored')
    mkdirSync(home)
    writeFileSync(join(home, 'analytics.db'), 'mine')
    const dry = await restoreServer(loadConfig({ dataDir: home, port: 1 }), pg.file, { dryRun: true })
    assert.ok(dry.warnings.some((x) => /has no analytics/.test(x)), dry.warnings.join('; '))
    await restoreServer(loadConfig({ dataDir: home, port: 1 }), pg.file)
    assert.equal(readFileSync(join(home, 'analytics.db'), 'utf8'), 'mine')

    // An archive of a server on SQLite into this one: its analytics stay in Postgres and still belong to it.
    const lite = await securityHarness()
    cleanups.push(async () => { await analytics(lite.app).close(); lite.cleanup() })
    await lite.call('GET', `/v1/projects/${lite.pid}`)
    await analytics(lite.app).flush()
    const old = await archiveOf(lite.app)
    assert.ok(old.names.some((n) => n.includes('analytics.db')))
    await analytics(s.app).close()
    s.app.admin.db.close()
    rmSync(join(s.dir, 'analytics.db'), { force: true })
    const config = loadConfig({ dataDir: s.dir, port: 1, analyticsDatabaseUrl: url, analyticsDatabaseSchema: schema })
    const rep = await restoreServer(config, old.file)
    assert.ok(rep.warnings.some((x) => /in the archive are not restored/.test(x)), rep.warnings.join('; '))
    assert.ok(!existsSync(join(s.dir, 'analytics.db')), readdirSync(s.dir).join(', '))
    const again = new App(config)
    assert.equal(again.admin.settings.raw(INSTANCE_KEY), id)
    again.admin.db.close()
  } finally { delete process.env.SEPARE_BACKUP_DIR }
})
