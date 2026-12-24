// TES-430: server backups. Encryption and compression round trips (every combination), the archive and its
// manifest, a consistent SQLite copy while writing, the server backup job (contents, secret key only when encrypted,
// retention, verify, a damaged archive), restore (dry run and real, into a fresh data directory), the per-project
// switch, project snapshot compression and history, the routes (module off, denials, re-auth for the secret key) and the MCP tools.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-server-backups-0123456789'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { onlyModules, setInstanceModules } from '../src/modules.ts'
import { test, after } from 'node:test'
import { SERVER_RESTORED_KEY } from '../src/store/live-projects.ts'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, statSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pipeline } from 'node:stream/promises'
import { Readable, Writable } from 'node:stream'
import { encryptStream, decryptStream, zstdAvailable, resolveCompression, compressBuffer, decompressBuffer, isEncryptedArchive, type Compression } from '../src/backups/codec.ts'
import { ArchiveWriter, readServerArchive, archiveIsEncrypted } from '../src/backups/archive.ts'
import { copySqlite, sqliteProblem, ALL_PAGES } from '../src/backups/database.ts'
import { serverBackups, normalizeSettings, cronOf, redactedEnv } from '../src/backups/service.ts'
import { restoreServer, findArchive } from '../src/backups/restore.ts'
import { historyPaging, STALE_RUN_MS } from '../src/backups/store.ts'
import { readTarToMap } from '../src/dataops/tar.ts'
import { dataops } from '../src/dataops/service.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { tmp, hostedApp, seedProject, png } from './dataops-helpers.ts'
import { securityHarness } from './security-helpers.ts'
import { PG_URL as PG, POSTGRES_ONLY, SQLITE_ONLY } from './engines.ts'

const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

async function collect(src: Readable): Promise<Buffer> {
  const parts: Buffer[] = []
  await pipeline(src, new Writable({ write(c, _e, cb) { parts.push(c); cb() } }))
  return Buffer.concat(parts)
}

test('encryption: round trip at chunk boundaries; a wrong passphrase, truncation and appended bytes fail', async () => {
  for (const size of [0, 1, 65535, 65536, 65537, 300_000]) {
    const plain = Buffer.alloc(size, 7)
    for (let i = 0; i < size; i += 997) plain[i] = i % 251
    const enc = await collect(Readable.from([plain.subarray(0, Math.floor(size / 3)), plain.subarray(Math.floor(size / 3))]).pipe(encryptStream('correct horse battery')))
    assert.ok(isEncryptedArchive(enc.subarray(0, 8)))
    const dec = await collect(Readable.from([enc]).pipe(decryptStream('correct horse battery')))
    assert.ok(dec.equals(plain), `size ${size}`)
    if (size === 300_000) {
      await assert.rejects(collect(Readable.from([enc]).pipe(decryptStream('wrong passphrase!!'))), (e: any) => e.code === 'backup_decrypt_failed')
      const cut = enc.subarray(0, enc.length - 100_000)
      await assert.rejects(collect(Readable.from([cut]).pipe(decryptStream('correct horse battery'))), (e: any) => /decrypt|truncated/.test(e.message))
      const exactCut = enc.subarray(0, 36 + 2 * (4 + 65536 + 16)) // whole chunks only: the final flag is missing
      await assert.rejects(collect(Readable.from([exactCut]).pipe(decryptStream('correct horse battery'))))
      await assert.rejects(collect(Readable.from([Buffer.concat([enc, enc.subarray(36, 36 + 4 + 65536 + 16)])]).pipe(decryptStream('correct horse battery'))))
    }
  }
})

test('compression: auto prefers zstd; buffer round trips for every method', async () => {
  assert.equal(resolveCompression('auto'), zstdAvailable() ? 'zstd' : 'gzip')
  const data = Buffer.from('{"a":1}\n'.repeat(1000))
  for (const c of ['none', 'gzip', 'zstd'] as Compression[]) {
    if (c === 'zstd' && !zstdAvailable()) continue
    const z = await compressBuffer(c, data)
    if (c !== 'none') assert.ok(z.length < data.length / 5)
    assert.ok((await decompressBuffer(c, z)).equals(data))
  }
})

test('archive: every compression × encryption combination round-trips; media are stored; the manifest checks every entry', async () => {
  const d = mk('bk-archive')
  const dbFile = join(d, 'src.db')
  const db = new DatabaseSync(dbFile)
  db.exec('CREATE TABLE t (x TEXT)')
  for (let i = 0; i < 500; i++) db.prepare('INSERT INTO t VALUES (?)').run('row '.repeat(20) + i)
  db.close()
  const image = Buffer.from(await png('#123456', 40, 40))
  writeFileSync(join(d, 'pic.png'), image)
  const methods: Compression[] = ['none', 'gzip', ...(zstdAvailable() ? ['zstd' as Compression] : [])]
  for (const method of methods) for (const pass of [undefined, 'a long test passphrase']) {
    const file = join(d, `a-${method}-${pass ? 'enc' : 'plain'}.tar`)
    const w = new ArchiveWriter(file, { compression: method, passphrase: pass, tmpDir: join(d, 'tmp'), header: { id: 'x' } })
    const dbEntry = await w.add({ name: 'db/separe.db', file: dbFile })
    const imgEntry = await w.add({ name: 'media/blobs/images/p/production/pic.png', file: join(d, 'pic.png') })
    await w.add({ name: 'config/env.json', data: '{"env":{}}' })
    const { manifest, bytes } = await w.finish({ id: 'x', createdAt: 'now', finishedAt: 'now', separeVersion: '0', database: 'sqlite', media: { included: true, storage: 'local', s3: null, files: 1, bytes: image.length }, secretKey: false })
    assert.equal(statSync(file).size, bytes)
    assert.equal(manifest.compression.method, method)
    assert.equal(manifest.compression.level, method === 'zstd' ? 3 : method === 'gzip' ? 6 : null)
    assert.equal(imgEntry.compression, 'none', 'a png is stored, not compressed again')
    assert.equal(dbEntry.compression, method)
    if (method !== 'none') { assert.ok(dbEntry.storedSize < dbEntry.size); assert.ok(dbEntry.path.endsWith(method === 'zstd' ? '.zst' : '.gz')) }
    assert.equal(archiveIsEncrypted(file), !!pass)
    const r = await readServerArchive(file, { passphrase: pass, dir: join(d, `x-${method}-${!!pass}`), extract: (n) => n.startsWith('db/') || n.endsWith('.png') })
    assert.deepEqual(r.problems, [])
    assert.equal(sqliteProblem(r.files.get('db/separe.db')!), null)
    assert.ok(readFileSync(r.files.get('media/blobs/images/p/production/pic.png')!).equals(image))
    if (!pass) {
      // A plain archive is a normal tar.
      const entries = await readTarToMap(Readable.from([readFileSync(file)]))
      assert.ok(entries.has('separe-backup.json') && entries.has('manifest.json'))
    } else await assert.rejects(readServerArchive(file, { dir: join(d, 'np'), extract: () => false }), (e: any) => e.code === 'passphrase_required')
  }
  // A flipped byte in a stored entry is found.
  const plain = join(d, 'a-none-plain.tar')
  const buf = readFileSync(plain)
  const at = buf.indexOf(Buffer.from('row row'))
  buf[at] = buf[at] ^ 1
  writeFileSync(join(d, 'bad.tar'), buf)
  const bad = await readServerArchive(join(d, 'bad.tar'), { dir: join(d, 'bad'), extract: () => false })
  assert.ok(bad.problems.some((p) => /checksum/.test(p)), JSON.stringify(bad.problems))
})

test('SQLite: the online copy is consistent while another connection writes', async () => {
  // TES-441: Node 24.22 (the Docker image) refuses rate -1 with ERR_OUT_OF_RANGE; the rate must be a positive int32.
  assert.ok(Number.isInteger(ALL_PAGES) && ALL_PAGES > 0 && ALL_PAGES <= 2 ** 31 - 1)
  const d = mk('bk-sqlite')
  const src = join(d, 'live.db')
  const w = new DatabaseSync(src)
  w.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (n INTEGER, pad TEXT)')
  const ins = w.prepare('INSERT INTO t VALUES (?, ?)')
  w.exec('BEGIN'); for (let i = 0; i < 50_000; i++) ins.run(i, 'x'.repeat(100)); w.exec('COMMIT')
  let stop = false, n = 50_000
  const writer = (async () => { while (!stop) { w.exec('BEGIN'); ins.run(n++, 'a'); ins.run(n++, 'b'); w.exec('COMMIT'); await new Promise((r) => setImmediate(r)) } })()
  const copies = await Promise.all([copySqlite(src, join(d, 'c1.db')), new Promise((r) => setTimeout(r, 5)).then(() => copySqlite(src, join(d, 'c2.db')))])
  stop = true
  await writer
  assert.ok(copies.every((p) => p > 0))
  for (const f of ['c1.db', 'c2.db']) {
    const c = new DatabaseSync(join(d, f), { readOnly: true })
    const { cnt, mx } = c.prepare('SELECT COUNT(*) AS cnt, MAX(n) AS mx FROM t').get() as { cnt: number; mx: number }
    c.close()
    assert.equal(cnt, mx + 1, 'no torn transaction: every row up to the last is there')
    assert.equal(cnt % 2, 0, 'the two-row transactions are whole')
  }
  w.close()
})

test('settings: defaults, validation with clear errors, the schedule presets', () => {
  const s = normalizeSettings({})
  assert.equal(s.frequency, 'off') // TES-517: no schedule until an admin sets one
  assert.equal(s.retention.keepLast, 7)
  assert.equal(cronOf({ frequency: 'daily', time: '03:30', weekday: 0 }), '30 3 * * *')
  assert.equal(cronOf({ frequency: 'weekly', time: '04:05', weekday: 6 }), '5 4 * * 6')
  assert.equal(cronOf({ frequency: 'every6h', time: '01:15', weekday: 0 }), '15 1/6 * * *')
  assert.equal(cronOf({ frequency: 'off', time: '01:15', weekday: 0 }), null)
  assert.throws(() => normalizeSettings({}, { frequency: 'sometimes' }), (e: any) => e.code === 'invalid_backup_settings' && !!e.hint)
  assert.throws(() => normalizeSettings({}, { time: '25:00' }), /HH:MM/)
  assert.throws(() => normalizeSettings({}, { retention: { keepLast: 0 } }), /keepLast/)
  assert.throws(() => normalizeSettings({}, { media: 'yes' }), /true or false/)
  const env = redactedEnv({ SEPARE_SECRET_KEY: 'k', SEPARE_DATABASE_URL: 'postgres://u:pw@h/db', SEPARE_PUBLIC_URL: 'https://x.test', OTHER: 'x', SEPARE_BACKUP_PASSPHRASE: 'p' })
  assert.equal(env.SEPARE_SECRET_KEY, 'REDACTED')
  assert.equal(env.SEPARE_BACKUP_PASSPHRASE, 'REDACTED')
  assert.equal(env.SEPARE_DATABASE_URL, 'postgres://u:REDACTED@h/db')
  assert.equal(env.SEPARE_PUBLIC_URL, 'https://x.test')
  assert.ok(!('OTHER' in env))
})

// TES-469: the suite also runs on Postgres (SEPARE_DATABASE_URL); these tests read the SQLite file itself.
test('server backup: contents, encryption with the secret key, retention, verify, restore (dry run and real) into a fresh data directory', { skip: SQLITE_ONLY('the archive holds db/separe.db') }, async () => {
  const dir = mk('bk-server')
  const backupDir = mk('bk-server-out')
  process.env.SEPARE_BACKUP_DIR = backupDir
  try {
    const app = hostedApp(dir)
    const { project } = await seedProject(app)
    const svc = serverBackups(app)
    // Plain archive: no secret key.
    const r1 = await (await svc.run({ source: 'manual', actor: 'test' })).done
    assert.equal(r1.status, 'ok', r1.error ?? '')
    const list = svc.archives()
    assert.equal(list.length, 1)
    assert.equal(list[0].encrypted, false)
    assert.equal(list[0].secretKey, false)
    assert.ok(list[0].originalBytes! > list[0].bytes!, 'compressed')
    const file1 = join(backupDir, 'server', list[0].file)
    const entries = await readTarToMap(Readable.from([readFileSync(file1)]))
    const names = [...entries.keys()]
    assert.ok(names.some((n) => /^db\/separe\.db(\.zst|\.gz)?$/.test(n)), names.join(', '))
    assert.ok(names.some((n) => n.startsWith('media/blobs/') && n.endsWith('.png')), 'media')
    assert.ok(!names.some((n) => n.startsWith('secret/')), 'no secret key in a plain archive')
    assert.ok(!names.some((n) => n.startsWith('cache/') || n.startsWith('snapshots/')))
    const envEntry = names.find((n) => n.startsWith('config/env.json'))!
    const env = JSON.parse((await decompressBuffer(envEntry.endsWith('.zst') ? 'zstd' : envEntry.endsWith('.gz') ? 'gzip' : 'none', entries.get(envEntry)!)).toString())
    assert.ok(!JSON.stringify(env).includes(process.env.SEPARE_SECRET_KEY!), 'the secret key never appears in the config copy')
    assert.ok(svc.view().warnings.some((w) => w.code === 'not_encrypted'))

    // Encrypted archive: the secret key is inside.
    assert.throws(() => svc.updateSettings({ encrypt: true }), (e: any) => e.code === 'passphrase_required')
    const set = svc.updateSettings({ encrypt: true, encryption: { generate: true }, retention: { keepLast: 2 } })
    assert.ok(set.passphrase && set.passphrase.length >= 24, 'a generated passphrase is returned once')
    assert.ok(!JSON.stringify(svc.view()).includes(set.passphrase!), 'never shown again')
    assert.ok(!svc.runs.meta('instance.backups')!.includes(set.passphrase!), 'stored sealed')
    const r2 = await (await svc.run({ source: 'manual' })).done
    assert.equal(r2.status, 'ok', r2.error ?? '')
    const enc = svc.archives()[0]
    assert.equal(enc.encrypted, true)
    assert.equal(enc.secretKey, true)
    assert.ok(enc.file.endsWith('.tar.enc'))
    // One at a time.
    const running = await svc.run({ source: 'manual' })
    await assert.rejects(svc.run({ source: 'manual' }), (e: any) => e.code === 'backup_running')
    await running.done
    // Retention keepLast 2: three runs, two left (files too).
    assert.equal(svc.archives().length, 2)
    assert.equal(readdirSync(join(backupDir, 'server')).filter((f) => /\.tar(\.enc)?$/.test(f)).length, 2)
    const plan = svc.prunePlan({ keepLast: 1 }, true)
    assert.equal(plan.remove.length, 2)
    assert.ok(plan.freesBytes > 0)

    // Verify.
    const v = await svc.verify(enc.id)
    assert.equal(v.ok, true, JSON.stringify(v.problems))
    assert.ok(v.databases.some((d) => d.name === 'db/separe.db' && d.ok && d.tables! > 10))
    assert.equal(svc.archives().find((a) => a.id === enc.id)!.verify!.status, 'ok')

    // History has the server runs and the project snapshot rows.
    const hist = svc.history({ kind: 'server' })
    assert.equal(hist.total, 3)

    // Restore: a dry run changes nothing; a real restore into a fresh data directory brings the project back.
    const encFile = findArchive(enc.id, backupDir)
    const fresh = mk('bk-restore')
    const cfg = loadConfig({ dataDir: fresh, port: 1 })
    await assert.rejects(restoreServer(cfg, encFile, { dryRun: true }), (e: any) => e.code === 'passphrase_required')
    await assert.rejects(restoreServer(cfg, encFile, { dryRun: true, passphrase: 'wrong wrong wrong' }), (e: any) => e.code === 'backup_decrypt_failed')
    const dry = await restoreServer(cfg, encFile, { dryRun: true, passphrase: set.passphrase })
    assert.equal(dry.dryRun, true)
    assert.ok(dry.plan.some((p) => p.path.endsWith('separe.db')))
    assert.ok(!existsSync(join(fresh, 'separe.db')), 'dry run writes nothing')
    writeFileSync(join(fresh, 'secret.key'), 'old-key\n')
    const real = await restoreServer(cfg, encFile, { passphrase: set.passphrase })
    assert.ok(real.safetyDir && existsSync(join(real.safetyDir, 'secret.key')), 'the old files are kept aside')
    assert.equal(readFileSync(join(fresh, 'secret.key'), 'utf8').trim(), process.env.SEPARE_SECRET_KEY)
    const restored = new App(loadConfig({ dataDir: fresh, publicUrl: 'http://cms.test' }))
    assert.equal(restored.admin.project(project.id)?.name, project.name)
    assert.ok(restored.admin.settings.get(SERVER_RESTORED_KEY), 'TES-925: projects in the trash of the archive get time to be restored')
    assert.ok(readdirSync(join(fresh, 'blobs'), { recursive: true }).length > 0, 'media restored')
    assert.ok(restored.store.load(restored.dataset(restored.project(project.id), 'production')).has('post-1'))

    // Delete.
    await svc.delete(enc.id)
    assert.ok(!svc.archives().some((a) => a.id === enc.id))
    assert.ok(!existsSync(join(backupDir, 'server', enc.file)))
  } finally { delete process.env.SEPARE_BACKUP_DIR }
})

test('server backup: media off; a failing target does not lose the archive; all targets failing fails the run', async () => {
  const dir = mk('bk-media')
  const out = mk('bk-media-out')
  process.env.SEPARE_BACKUP_DIR = out
  try {
    const app = hostedApp(dir)
    await seedProject(app)
    const svc = serverBackups(app)
    svc.updateSettings({ media: false })
    const extra = mk('bk-media-extra')
    const t = svc.createTarget({ name: 'second disk', kind: 'local', config: { path: extra } })
    assert.equal((await svc.testTarget(t.id)).ok, true)
    assert.throws(() => svc.createTarget({ name: 'inside', kind: 'local', config: { path: join(dir, 'x') } }), (e: any) => e.code === 'path_not_allowed')
    const r = await (await svc.run({ source: 'manual' })).done
    assert.equal(r.status, 'ok')
    assert.equal(r.media, false)
    const a = svc.archives()[0]
    assert.equal(a.media, false)
    assert.deepEqual(a.targets.map((x) => x.ok), [true, true])
    assert.ok(existsSync(join(extra, 'server', a.file)) && existsSync(join(extra, 'server', `${a.file}.json`)))
    const names = [...(await readTarToMap(Readable.from([readFileSync(join(out, 'server', a.file))]))).keys()]
    assert.ok(!names.some((n) => n.startsWith('media/')), 'no media')
    // The built-in copy is gone: verify downloads from the other target.
    rmSync(join(out, 'server', a.file))
    const v = await svc.verify(a.id)
    assert.equal(v.ok, true)
    assert.equal(v.target, t.id)
    // Every target broken: the run fails with a hint, and the history keeps the error.
    svc.updateTarget(t.id, { enabled: false })
    svc.updateSettings({ localEnabled: true })
    rmSync(out, { recursive: true, force: true })
    writeFileSync(out, 'not a directory')
    await assert.rejects((await svc.run({ source: 'manual' })).done)
    const h = svc.history({ kind: 'server', status: 'error' })
    assert.equal(h.total, 1)
    assert.ok(h.items[0].hint)
  } finally { delete process.env.SEPARE_BACKUP_DIR }
})

test('projects: the per-project switch, snapshot compression, the history and the hub views', async () => {
  const out = mk('bk-proj-out')
  process.env.SEPARE_BACKUP_DIR = out
  try {
    const app = hostedApp(mk('bk-proj'))
    const { project } = await seedProject(app)
    const ops = dataops(app)
    const svc = serverBackups(app)
    svc.updateSettings({ projectCompression: 'none' })
    const s1 = await ops.snapshots.create(project.id, { label: 'plain', actor: 'me@test' })
    const m1 = await ops.snapshots.manifest(project.id, s1.id)
    assert.ok(m1.datasets.every((d) => d.compression === 'none' && d.key.endsWith('.ndjson')))
    if (zstdAvailable()) {
      svc.updateSettings({ projectCompression: 'zstd' })
      const s2 = await ops.snapshots.create(project.id, { label: 'zstd' })
      const m2 = await ops.snapshots.manifest(project.id, s2.id)
      assert.ok(m2.datasets.every((d) => d.compression === 'zstd' && d.key.endsWith('.ndjson.zst')))
      const diff = await ops.snapshots.diff(project.id, s2.id)
      assert.ok(diff.datasets.every((d) => d.added === 0 && d.removed === 0), 'readable again')
    }
    // Off for the project: manual snapshots refused with the reason; safety snapshots still run.
    svc.setProjectBackups(project.id, false, 'Archived client', 'admin@test')
    await assert.rejects(ops.snapshots.create(project.id, {}), (e: any) => e.code === 'project_backups_disabled' && /Archived client/.test(e.hint))
    await ops.snapshots.create(project.id, { kind: 'safety', label: 'before restore' })
    const overview = svc.overview()
    const row = overview.groups.flatMap((g) => g.projects).find((p) => p.id === project.id)!
    assert.equal(row.enabled, false)
    assert.equal(row.status, 'off')
    assert.ok(row.snapshots >= 2)
    // Scheduled slots pass quietly.
    const sched = ops.createSchedule(project.id, { name: 'nightly', cron: '@daily' })
    await ops.runSchedule({ ...sched, nextRunAt: new Date(0).toISOString() })
    assert.equal(ops.store.schedule(project.id, sched.id)!.lastStatus, null)
    svc.setProjectBackups(project.id, true, undefined, 'admin@test')
    await ops.snapshots.create(project.id, {})
    // TES-820: a schedule that exists but is turned off makes the project "paused", not "unscheduled" or struck through.
    const statusOf = () => svc.overview().groups.flatMap((g) => g.projects).find((p) => p.id === project.id)!.status
    assert.equal(statusOf(), 'ok')
    ops.updateSchedule(project.id, sched.id, { enabled: false })
    assert.equal(statusOf(), 'paused')
    assert.equal(svc.overview().summary.paused, 1)
    ops.updateSchedule(project.id, sched.id, { enabled: true })
    // History: project snapshots (ok and refused), with sizes and who made them.
    const h = svc.history({ kind: 'project', projectId: project.id })
    assert.ok(h.items.some((x) => x.status === 'skipped' && x.error && /turned project backups off/.test(x.error)))
    const mine = h.items.find((x) => x.snapshotId === s1.id)!
    assert.equal(mine.actor, 'me@test')
    assert.equal(mine.actorName, null, 'an email without an account stays as stored')
    assert.equal(mine.target, 'Local (server disk)', 'TES-472: the built-in target by its name, not "local"')
    // TES-472: people by name, whether the run stored their email or (older rows, the seed) their user id; tokens as stored.
    const ann = app.admin.createUser({ email: 'ann@test.dev', name: 'Ann Editor' })
    const byEmail = await ops.snapshots.create(project.id, { actor: 'ann@test.dev' })
    const byId = await ops.snapshots.create(project.id, { actor: ann.id })
    const byToken = await ops.snapshots.create(project.id, { actor: 'token:ci' })
    const named = svc.history({ kind: 'project', projectId: project.id }).items
    assert.equal(named.find((x) => x.snapshotId === byEmail.id)!.actorName, 'Ann Editor')
    assert.equal(named.find((x) => x.snapshotId === byId.id)!.actorName, 'Ann Editor')
    assert.equal(named.find((x) => x.snapshotId === byToken.id)!.actorName, null)
    assert.ok(mine.bytes! > 0 && mine.originalBytes! > 0)
    assert.equal(mine.available, true)
    await ops.snapshots.delete(project.id, s1.id)
    assert.equal(svc.history({ kind: 'project', projectId: project.id }).items.find((x) => x.snapshotId === s1.id)!.available, false)
    const page = svc.history({ paging: historyPaging({ pageSize: 1, page: 2 }) })
    assert.equal(page.items.length, 1)
    // Usage.
    const u = svc.usage()
    assert.ok(u.projects[0].bytes > 0)
    assert.ok(u.targets.some((t) => t.scope === 'project'))
    assert.ok(u.disk.freeBytes! > 0)
    assert.ok(u.trend.some((d) => d.kind === 'project'))
  } finally { delete process.env.SEPARE_BACKUP_DIR }
})

test('HTTP: always there for instance admins; non-admins are denied; download of an archive with the secret key needs the password', async () => {
  const out = mk('bk-http-out')
  process.env.SEPARE_BACKUP_DIR = out
  const h = await securityHarness()
  try {
    setInstanceModules(h.app, onlyModules(['analytics']), { replace: true }) // TES-517: not a module: no switch turns server backups off
    const view = await h.call('GET', '/v1/instance/backups')
    assert.equal(view.status, 200, view.text)
    assert.equal(view.json.settings.frequency, 'off')
    assert.equal(view.json.nextRunAt, null)
    assert.equal(view.json.schedule, 'Manual only')
    // Denials: a project admin, a project token, anonymous.
    const padmin = await h.member('padmin@sec.test', 'admin')
    for (const [who, opts] of [['project admin', { cookie: padmin.cookie, csrf: padmin.csrf }], ['token', { token: await h.token(['admin']) }], ['anonymous', { anonymous: true }]] as const) {
      for (const [m, p] of [['GET', '/v1/instance/backups'], ['POST', '/v1/instance/backups/run'], ['GET', '/v1/instance/backups/history'], ['PUT', `/v1/instance/backups/projects/${h.pid}`]] as const) {
        const r = await h.call(m, p, { ...opts, body: m === 'GET' ? undefined : { enabled: false } })
        assert.ok(r.status === 401 || r.status === 403, `${who} ${m} ${p}: ${r.status}`)
      }
    }
    // The project admin sees why backups are off.
    assert.equal((await h.call('PUT', `/v1/instance/backups/projects/${h.pid}`, { body: { enabled: false, reason: 'Moved away' } })).status, 200)
    const pol = await h.call('GET', `/v1/projects/${h.pid}/backup/policy`, { cookie: padmin.cookie, csrf: padmin.csrf })
    assert.equal(pol.json.enabled, false)
    assert.equal(pol.json.policy.reason, 'Moved away')
    const refused = await h.call('POST', `/v1/projects/${h.pid}/snapshots`, { cookie: padmin.cookie, csrf: padmin.csrf, body: {} })
    assert.equal(refused.status, 403)
    assert.equal(refused.json.error.code, 'project_backups_disabled')
    // Settings validation.
    const badSet = await h.call('PATCH', '/v1/instance/backups/settings', { body: { frequency: 'often' } })
    assert.equal(badSet.status, 400)
    assert.ok(badSet.json.error.hint)
    const prev2 = await h.call('POST', '/v1/instance/backups/settings/preview', { body: { retention: { keepLast: 3 } } })
    assert.equal(prev2.status, 200)
    assert.ok(Array.isArray(prev2.json.keep))
    // Encrypted run, then download: the password is required.
    const gen = await h.call('PATCH', '/v1/instance/backups/settings', { body: { encrypt: true, encryption: { generate: true }, currentPassword: 'owner-password-1' } }) // TES-537: a step-up confirmation
    assert.equal(gen.status, 200, gen.text)
    assert.ok(gen.json.passphrase)
    const run = await h.call('POST', '/v1/instance/backups/run', { body: {} })
    assert.equal(run.status, 202, run.text)
    for (let i = 0; i < 200 && (await h.call('GET', '/v1/instance/backups')).json.running; i++) await new Promise((r) => setTimeout(r, 25))
    const arch = (await h.call('GET', '/v1/instance/backups/archives')).json.archives
    assert.equal(arch.length, 1)
    assert.equal(arch[0].secretKey, true)
    // TES-537: a sign-in of the last 10 minutes confirms too; this session signed in earlier.
    h.app.admin.db.prepare('UPDATE sessions SET created_at = ?').run(new Date(Date.now() - 11 * 60e3).toISOString())
    const noPw = await h.call('POST', `/v1/instance/backups/archives/${arch[0].id}/download`, { body: {} })
    assert.equal(noPw.status, 403)
    assert.equal(noPw.json.error.code, 'reauth_required')
    const wrongPw = await h.call('POST', `/v1/instance/backups/archives/${arch[0].id}/download`, { body: { password: 'nope' } })
    assert.equal(wrongPw.status, 403)
    const ok = await h.call('POST', `/v1/instance/backups/archives/${arch[0].id}/download`, { body: { password: 'owner-password-1' } })
    assert.equal(ok.status, 200, ok.text)
    const other = await h.call('GET', ok.json.url, { cookie: padmin.cookie, csrf: padmin.csrf })
    assert.equal(other.status, 403, 'not for another user')
    const file = await h.http.request(`http://cms.test${ok.json.url}`, { headers: { cookie: h.owner.cookie } })
    assert.equal(file.status, 200)
    const bytes = Buffer.from(await file.arrayBuffer())
    assert.ok(isEncryptedArchive(bytes.subarray(0, 8)))
    assert.equal(bytes.length, arch[0].bytes)
    const again = await h.call('GET', ok.json.url)
    assert.equal(again.status, 403, 'a ticket works once')
    // Hub reads.
    for (const p of ['overview', 'usage', 'history?kind=server&pageSize=5']) assert.equal((await h.call('GET', `/v1/instance/backups/${p}`)).status, 200, p)
    assert.equal((await h.call('GET', '/v1/instance/backups/history?status=weird')).status, 400)
    // TES-539: the history pages like every list: page, pageSize (max 200), sort, order, with total and pages.
    const addRun = h.app.admin.db.prepare(`INSERT INTO backup_runs (id, kind, project_id, target_id, source, actor, status, started_at, duration_ms, bytes, details) VALUES (?, 'project', ?, 'local', 'manual', NULL, ?, ?, ?, ?, '{}')`)
    addRun.run('brun_539a', h.pid, 'ok', '2001-01-01T00:00:00.000Z', 10, 999_999_999)
    addRun.run('brun_539b', h.pid, 'running', '2001-01-02T00:00:00.000Z', null, null)
    const H = async (qs: string) => { const r = await h.call('GET', `/v1/instance/backups/history?kind=project&project=${h.pid}&${qs}`); assert.equal(r.status, 200, r.text); return r.json }
    const p1 = await H('pageSize=1')
    assert.deepEqual([p1.page, p1.pageSize, p1.sort, p1.order, p1.pages, p1.total, p1.limit, p1.offset], [1, 1, 'started', 'desc', p1.total, p1.total, undefined, undefined])
    assert.ok(p1.total >= 2)
    assert.equal((await H(`pageSize=1&page=${p1.total}`)).items[0].id, 'brun_539a', 'the oldest on the last page')
    assert.equal((await H('sort=size&pageSize=1')).items[0].id, 'brun_539a', 'the largest first')
    const bySize = await H('sort=size&order=asc&pageSize=200')
    const sizes = bySize.items.map((x: any) => x.bytes)
    assert.equal(sizes.indexOf(null) === -1 ? -1 : sizes.slice(sizes.indexOf(null)).some((b: any) => b !== null), false, 'no size sorts last, ascending too')
    assert.ok(sizes.includes(null))
    assert.equal((await H('pageSize=1000')).pageSize, 200)
    for (const bad of ['sort=bytes', 'order=up', 'page=0']) assert.equal((await h.call('GET', `/v1/instance/backups/history?${bad}`)).status, 400, bad)
    h.app.admin.db.prepare("DELETE FROM backup_runs WHERE id IN ('brun_539a', 'brun_539b')").run()

    // MCP: tools listed for an instance admin's agent token while the module is on; not for an organization token.
    const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'ops' } })).json.secret as string
    let id = 0
    const rpc = async (token: string, method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
    const tools = (await rpc(pat, 'tools/list')).result.tools as { name: string; annotations: any }[]
    for (const n of ['get_server_backups', 'run_server_backup', 'verify_server_backup', 'update_settings']) assert.ok(tools.some((t) => t.name === n), n)
    // TES-517: the per-project switch and the server backup settings are settings sections.
    const switched = await rpc(pat, 'tools/call', { name: 'update_settings', arguments: { section: 'backups', value: { enabled: false, reason: 'From MCP' } } })
    assert.equal(switched.result.isError, false, switched.result.content[0].text.slice(0, 300))
    assert.equal(JSON.parse((await rpc(pat, 'tools/call', { name: 'get_settings', arguments: { section: 'backups' } })).result.content[0].text).enabled, false)
    await rpc(pat, 'tools/call', { name: 'update_settings', arguments: { section: 'backups', value: { enabled: true } } })
    const srv = await rpc(pat, 'tools/call', { name: 'update_settings', arguments: { scope: 'instance', section: 'backups', value: { notify: false } } })
    assert.equal(srv.result.isError, false, srv.result.content[0].text.slice(0, 300))
    assert.equal(JSON.parse((await rpc(pat, 'tools/call', { name: 'get_settings', arguments: { scope: 'instance', section: 'backups' } })).result.content[0].text).notify, false, 'the section is the settings (DUP-1)')
    assert.equal(JSON.parse((await rpc(pat, 'tools/call', { name: 'get_settings', arguments: { scope: 'instance', section: 'backups' } })).result.content[0].text).warnings, undefined, 'the status is get_server_backups')
    assert.equal(tools.find((t) => t.name === 'run_server_backup')!.annotations.readOnlyHint, false)
    assert.equal(tools.find((t) => t.name === 'get_server_backups')!.annotations.readOnlyHint, true)
    for (const gone of ['list_server_backups', 'get_server_restore_status', 'get_backups_overview', 'list_backup_history', 'get_backup_usage']) assert.ok(!tools.some((t) => t.name === gone), `${gone}: get_server_backups { part } (0.121)`)
    assert.ok(!tools.some((t) => /restore_server/.test(t.name)), 'no restore over MCP')
    const call = await rpc(pat, 'tools/call', { name: 'get_server_backups', arguments: { part: 'archives' } })
    assert.equal(JSON.parse(call.result.content[0].text).archives.length, 1)
    const hist = await rpc(pat, 'tools/call', { name: 'get_server_backups', arguments: { part: 'history', kind: 'server', pageSize: 5, sort: 'size' } })
    assert.deepEqual((({ total, pageSize, sort }) => [total, pageSize, sort])(JSON.parse(hist.result.content[0].text)), [1, 5, 'size'])
    assert.equal((await rpc(pat, 'tools/call', { name: 'get_server_backups', arguments: { part: 'history', limit: 5 } })).result.isError, true, 'limit is an unknown argument')
    assert.equal(JSON.parse((await rpc(pat, 'tools/call', { name: 'get_server_backups', arguments: { kind: 'server' } })).result.content[0].text).error.code, 'bad_request', 'history filters need part history')
    for (const part of ['status', 'restore', 'projects', 'usage']) assert.equal((await rpc(pat, 'tools/call', { name: 'get_server_backups', arguments: { part } })).result.isError, false, part)
    const A = h.app.admin.project(h.pid)!.organizationId
    const orgToken = (await h.call('POST', `/v1/organizations/${A}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'robot', role: 'administrator' } })).json.secret as string
    assert.ok(!((await rpc(orgToken, 'tools/list')).result.tools as { name: string }[]).some((t) => t.name === 'get_server_backups'))
  } finally { delete process.env.SEPARE_BACKUP_DIR; h.cleanup() }
})

test('scheduler: a due slot runs once, the next run moves on, frequency off never runs', async () => {
  const out = mk('bk-sched-out')
  process.env.SEPARE_BACKUP_DIR = out
  try {
    const app = hostedApp(mk('bk-sched'))
    const svc = serverBackups(app)
    svc.updateSettings({ frequency: 'hourly', media: false })
    const next = svc.nextRunAt()!
    assert.ok(Date.parse(next) > Date.now())
    // not due yet: just before the next slot (Date.now() + 10 s failed when the gates ran in the last 10 s of an hour)
    await svc.tick(new Date(Math.min(Date.now() + 10_000, Date.parse(next) - 1)))
    assert.equal(svc.archives().length, 0)
    await svc.tick(new Date(Date.parse(next) + 1000))
    assert.equal(svc.archives().length, 1)
    assert.equal(svc.history({ kind: 'server' }).items[0].source, 'schedule')
    assert.ok(Date.parse(svc.nextRunAt()!) > Date.parse(next))
    const { runDoctor } = await import('../src/setup/doctor.ts')
    const ok = (await runDoctor({ app, offline: true, only: ['server_backups'] })).checks[0]
    assert.equal(ok.status, 'ok', ok.message)
    const stale = (await runDoctor({ app, offline: true, only: ['server_backups'], now: () => Date.now() + 5 * 36e5 })).checks[0]
    assert.equal(stale.status, 'warn', 'older than twice the interval')
    svc.updateSettings({ frequency: 'off' })
    assert.equal(svc.nextRunAt(), null)
    await svc.tick(new Date(Date.now() + 864e5))
    assert.equal(svc.archives().length, 1)
  } finally { delete process.env.SEPARE_BACKUP_DIR }
})

test('TES-435: two processes on one database: a starting process leaves a live run alone, shows and refuses it, and only a stale one is failed', async () => {
  const out = mk('bk-procs-out')
  process.env.SEPARE_BACKUP_DIR = out
  try {
    const dir = mk('bk-procs')
    const a = serverBackups(hostedApp(dir)), b = serverBackups(hostedApp(dir)) // two processes sharing the data directory
    a.updateSettings({ media: false })
    // Process A is running a backup (its heartbeat is fresh).
    const run = a.runs.start({ kind: 'server', source: 'manual', details: { heartbeatAt: new Date().toISOString(), progress: { phase: 'media', message: 'Adding media: 3 of 9' } } })
    // Process B starts: the old behaviour marked A's run failed here.
    b.startScheduler()()
    assert.equal(b.runs.get(run.id)!.status, 'running', 'a live run in another process is not interrupted')
    const shown = b.view().running as any
    assert.equal(shown?.runId, run.id)
    assert.equal(shown.otherProcess, true)
    assert.equal(shown.phase, 'media')
    await assert.rejects(b.run({ source: 'manual' }), (e: any) => e.code === 'backup_running' && e.details.otherProcess === true)
    // A tick in B before the heartbeat is stale changes nothing either.
    await b.tick()
    assert.equal(b.runs.get(run.id)!.status, 'running')
    // A stops without finishing: after STALE_RUN_MS without a heartbeat, any process marks it failed.
    assert.equal(b.runs.failInterrupted({ now: Date.now() + STALE_RUN_MS - 5000 }), 0)
    assert.equal(b.runs.failInterrupted({ now: Date.now() + STALE_RUN_MS + 1000 }), 1)
    const failed = b.runs.get(run.id)!
    assert.equal(failed.status, 'error')
    assert.match(failed.error ?? '', /Interrupted/)
    assert.equal(b.view().running, null)
    // A run of this process heartbeats while it works, so other processes see it alive.
    const mine = await b.run({ source: 'manual' })
    assert.ok(a.runs.get(mine.run.id)!.details.heartbeatAt)
    await mine.done
  } finally { delete process.env.SEPARE_BACKUP_DIR }
})

test('TES-435: `backup server create --upgrade` makes a databases-only archive marked as an upgrade backup and names a file on this machine', async () => {
  const dir = mk('bk-cli-upgrade')
  hostedApp(dir) // the database exists, as on a running server
  const { serverBackupCli } = await import('../src/cli/server-backup.ts')
  const lines: string[] = []
  const log = console.log
  const oldDir = process.env.SEPARE_DATA_DIR
  console.log = (l: string) => { lines.push(String(l)) }
  process.env.SEPARE_DATA_DIR = dir
  let code: number
  try { code = await serverBackupCli(['create', '--upgrade', '--json']) } finally { console.log = log; if (oldDir === undefined) delete process.env.SEPARE_DATA_DIR; else process.env.SEPARE_DATA_DIR = oldDir }
  assert.equal(code, 0, lines.join('\n'))
  const out = JSON.parse(lines.join('\n'))
  assert.equal(out.source, 'upgrade')
  assert.equal(out.media, false)
  assert.ok(existsSync(out.localFile), 'the installer restores this file on a rollback')
})

test('TES-745: `backup server create` names the archive and its path on the server disk; `list` shows where and marks the upgrade backups', async () => {
  const dir = mk('bk-cli-path')
  hostedApp(dir)
  const { serverBackupCli } = await import('../src/cli/server-backup.ts')
  const lines: string[] = []
  const log = console.log
  const oldDir = process.env.SEPARE_DATA_DIR
  const run = async (...a: string[]) => { lines.length = 0; const code = await serverBackupCli(a); assert.equal(code, 0, lines.join('\n')); return lines.join('\n') }
  console.log = (l: string) => { lines.push(String(l)) }
  process.env.SEPARE_DATA_DIR = dir
  try {
    const human = await run('create')
    const archives = join(dir, 'backups', 'server')
    const file = readdirSync(archives).find((f) => f.endsWith('.tar'))!
    assert.match(human, new RegExp(`\\n  file: ${file.replace(/\./g, '\\.')}\\n  path: ${join(archives, file).replace(/[./]/g, (c) => `\\${c}`)}`))
    const json = JSON.parse(await run('create', '--upgrade', '--json'))
    assert.equal(json.path, join(archives, json.file))
    assert.ok(existsSync(json.path))
    const list = await run('list')
    assert.match(list, new RegExp(`^Server disk: ${archives.replace(/[./]/g, (c) => `\\${c}`)}$`, 'm'))
    assert.match(list, new RegExp(`${json.file.replace(/\./g, '\\.')}  .*before upgrade`))
    assert.match(list, new RegExp(`${file.replace(/\./g, '\\.')}  [\\d.]+ [KM]B$`, 'm'), 'a manual backup has no mark')
    const listed = JSON.parse(await run('list', '--json'))
    assert.deepEqual(listed.map((a: { path: string }) => a.path).sort(), [join(archives, file), json.path].sort())
  } finally { console.log = log; if (oldDir === undefined) delete process.env.SEPARE_DATA_DIR; else process.env.SEPARE_DATA_DIR = oldDir }
})

test('Postgres: the logical copy is consistent and restores into the database', { skip: POSTGRES_ONLY }, async () => {
  const dir = mk('bk-pg')
  const out = mk('bk-pg-out')
  process.env.SEPARE_BACKUP_DIR = out
  const schema = `bk_${Date.now().toString(36)}`
  try {
    const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test', databaseUrl: PG, databaseSchema: schema }))
    const { project } = await seedProject(app)
    const svc = serverBackups(app)
    const r = await (await svc.run({ source: 'manual' })).done
    assert.equal(r.status, 'ok', r.error ?? '')
    const a = svc.archives()[0]
    assert.equal(a.database, 'postgres')
    const v = await svc.verify(a.id)
    assert.ok(v.ok && v.databases.some((d) => d.name === 'db/postgres.sqlite' && d.rows! > 0), JSON.stringify(v))
    app.admin.updateProject(project.id, { name: 'Changed after the backup' })
    ;(app.admin.db as unknown as { close(): void }).close()
    const cfg = loadConfig({ dataDir: dir, port: 1, databaseUrl: PG, databaseSchema: schema })
    const rep = await restoreServer(cfg, join(out, 'server', a.file))
    assert.ok(rep.safetyDir && existsSync(join(rep.safetyDir, 'postgres.sqlite')))
    const again = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test', databaseUrl: PG, databaseSchema: schema }))
    assert.equal(again.admin.project(project.id)!.name, project.name)
    // The copy was taken while this archive's own run was running: the restore records it as a successful backup.
    const svc2 = serverBackups(again)
    svc2.runs.failInterrupted({ now: Date.now() + STALE_RUN_MS + 1000 }) // a start later than a heartbeat could be
    assert.equal(svc2.runs.get(a.id)!.status, 'ok', svc2.runs.get(a.id)!.error ?? '')
    assert.equal(svc2.view().last?.status, 'ok')
    assert.equal(svc2.view().failingStreak, 0)
    const { runDoctor } = await import('../src/setup/doctor.ts')
    const check = (await runDoctor({ app: again, offline: true, only: ['server_backups'] })).checks[0]
    assert.doesNotMatch(check.message, /failed|Interrupted/)
  } finally { delete process.env.SEPARE_BACKUP_DIR }
})

test('restore refuses while a server answers on the port, and a damaged archive changes nothing', async () => {
  const { createServer } = await import('node:http')
  const srv = createServer((_q, s) => s.end('{}'))
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as { port: number }).port
  const d = mk('bk-running')
  try {
    writeFileSync(join(d, 'x.tar'), 'junk')
    await assert.rejects(restoreServer(loadConfig({ dataDir: d, port }), join(d, 'x.tar')), (e: any) => e.code === 'server_running')
    await assert.rejects(restoreServer(loadConfig({ dataDir: d, port: 1 }), join(d, 'x.tar')), (e: any) => e.code === 'invalid_backup')
    assert.deepEqual(readdirSync(d).sort(), ['x.tar'])
    mkdirSync(join(d, 'unused'))
  } finally { srv.close() }
})

test('findArchive: an unreadable file says how to fix it; a missing one names the Docker mount', () => {
  const d = mk('bk-find')
  const file = join(d, 'separe-20261201-030000-a1b2c3.tar')
  writeFileSync(file, 'x')
  assert.equal(findArchive(file, d), file)
  assert.throws(() => findArchive(join(d, 'nope.tar'), d), (e: any) => e.code === 'not_found' && /docker compose run --rm --no-deps -v/.test(e.hint))
  if (process.getuid?.() === 0) return // root reads every file
  chmodSync(file, 0o000)
  try { assert.throws(() => findArchive(file, d), (e: any) => e.code === 'archive_unreadable' && /chmod 644/.test(e.hint)) } finally { chmodSync(file, 0o600) }
})

test('TES-450: after `backup server restore` the archives on the server disk are listed again: the restored one is ok, newer ones are kept', { skip: SQLITE_ONLY('a restore of db/separe.db into the data directory') }, async () => {
  const dir = mk('bk-cli-restore')
  const out = mk('bk-cli-restore-out')
  const env = { SEPARE_DATA_DIR: process.env.SEPARE_DATA_DIR, SEPARE_BACKUP_DIR: process.env.SEPARE_BACKUP_DIR, SEPARE_PORT: process.env.SEPARE_PORT }
  Object.assign(process.env, { SEPARE_DATA_DIR: dir, SEPARE_BACKUP_DIR: out, SEPARE_PORT: '1' })
  const log = console.log
  try {
    const app = hostedApp(dir)
    const svc = serverBackups(app)
    const a = await (await svc.run({ source: 'manual', actor: 'test' })).done
    const b = await (await svc.run({ source: 'manual', actor: 'test' })).done
    assert.equal(b.status, 'ok', b.error ?? '')
    ;(app.admin.db as unknown as { close(): void }).close()
    const { serverBackupCli } = await import('../src/cli/server-backup.ts')
    const lines: string[] = []
    console.log = (l: string) => { lines.push(String(l)) }
    const code = await serverBackupCli(['restore', String(a.details.file), '--yes', '--json'])
    console.log = log
    assert.equal(code, 0, lines.join('\n'))
    const again = serverBackups(hostedApp(dir))
    again.runs.failInterrupted() // what the next start does with runs that have no heartbeat
    const ids = again.archives().map((x) => x.id)
    assert.ok(ids.includes(a.id), `the restored archive is listed (${ids.join(', ')})`)
    assert.ok(ids.includes(b.id), 'the newer archive on the disk is listed')
    assert.equal(again.runs.get(a.id)!.status, 'ok', 'the restored copy of its own run no longer says running')
    assert.deepEqual(again.archives().find((x) => x.id === a.id)!.targets.map((t) => t.id), ['local'], 'the server disk holds it (from the summary next to the file)')
    assert.equal(again.runs.failingStreak(), 0, 'no false failure')
  } finally {
    console.log = log
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  }
})

test('a restore on a new server: the restored archive\'s own run is not an interrupted one, and not this server\'s backup (status, list, history, doctor)', { skip: SQLITE_ONLY('a restore of db/separe.db into the data directory') }, async () => {
  // The disaster-recovery case: the archive comes from another server and is passed by path (a Docker mount), so the new
  // server's backup directory has neither the file nor its summary. The archive's database was copied while its own
  // run was still running; the next start must not call that run interrupted ("The last server backup failed").
  const old = mk('bk-dr-old')
  const oldOut = mk('bk-dr-old-out')
  const mount = mk('bk-dr-mount')
  const fresh = mk('bk-dr-new')
  const freshOut = mk('bk-dr-new-out')
  const env = { SEPARE_DATA_DIR: process.env.SEPARE_DATA_DIR, SEPARE_BACKUP_DIR: process.env.SEPARE_BACKUP_DIR, SEPARE_PORT: process.env.SEPARE_PORT }
  const log = console.log
  try {
    process.env.SEPARE_BACKUP_DIR = oldOut
    const app = hostedApp(old)
    const { project } = await seedProject(app)
    const svc = serverBackups(app)
    const earlier = await (await svc.run({ source: 'schedule' })).done
    const archive = await (await svc.run({ source: 'manual', actor: 'test' })).done
    assert.equal(archive.status, 'ok', archive.error ?? '')
    ;(app.admin.db as unknown as { close(): void }).close()
    const file = join(mount, 'prod-backup.tar') // renamed on the way, as copies often are
    writeFileSync(file, readFileSync(join(oldOut, 'server', String(archive.details.file))))

    Object.assign(process.env, { SEPARE_DATA_DIR: fresh, SEPARE_BACKUP_DIR: freshOut, SEPARE_PORT: '1' })
    const { serverBackupCli } = await import('../src/cli/server-backup.ts')
    const lines: string[] = []
    console.log = (l: string) => { lines.push(String(l)) }
    const code = await serverBackupCli(['restore', file, '--yes', '--json'])
    console.log = log
    assert.equal(code, 0, lines.join('\n'))

    const restored = hostedApp(fresh)
    assert.equal(restored.admin.project(project.id)?.name, project.name)
    const svc2 = serverBackups(restored)
    svc2.runs.failInterrupted({ now: Date.now() + STALE_RUN_MS + 1000 }) // the next start, later than any heartbeat
    const run = svc2.runs.get(archive.id)!
    assert.equal(run.status, 'ok', run.error ?? '')
    assert.equal(run.error, null)
    assert.equal(run.source, 'manual', 'the run keeps its record from the old server')
    assert.equal(run.bytes, statSync(file).size)
    assert.equal(run.details.file, archive.details.file, 'listed under its own name, not the name of the copy')
    assert.equal(svc2.runs.get(earlier.id)!.status, 'ok')
    // TES-745: neither archive is on this server (its disk has no file, it has no other target): they stay in the
    // history, marked, but they are not this server's archives nor its last backup.
    assert.equal(run.details.notOnThisServer, true)
    assert.equal(svc2.runs.get(earlier.id)!.details.notOnThisServer, true)
    // The Studio's Backups page (GET /v1/instance/backups) and `backup server status`.
    const view = svc2.view()
    assert.equal(view.last, null, 'not "Last: ok" because of an archive made elsewhere')
    assert.equal(view.lastSuccessAt, null)
    assert.equal(view.failingStreak, 0)
    assert.ok(!view.warnings.some((w) => w.code === 'failing'), JSON.stringify(view.warnings))
    assert.equal(svc2.history({ kind: 'server', status: 'error' }).total, 0, 'no failed run in the history')
    assert.ok(svc2.history({ kind: 'server' }).items.some((r) => r.id === archive.id), 'the history keeps what the data came from')
    assert.deepEqual(svc2.archives().map((a) => a.id), [], 'the mounted archive is not listed as this server\'s')
    // The CLI says the same: no archives, no last backup.
    lines.length = 0
    console.log = (l: string) => { lines.push(String(l)) }
    try {
      assert.equal(await serverBackupCli(['list']), 0)
      assert.equal(await serverBackupCli(['status']), 0)
    } finally { console.log = log }
    assert.match(lines.join('\n'), /No server backups yet/)
    assert.match(lines.join('\n'), /Last: never/)
    const { runDoctor } = await import('../src/setup/doctor.ts')
    const check = (await runDoctor({ app: restored, offline: true, only: ['server_backups'] })).checks[0]
    assert.notEqual(check.status, 'fail', check.message)
    assert.doesNotMatch(check.message, /failed|Interrupted|Last server backup/)
    // Its first own backup is the last one.
    const first = await (await svc2.run({ source: 'manual', actor: 'test' })).done
    assert.equal(svc2.view().last?.id, first.id)
    assert.deepEqual(svc2.archives().map((a) => a.id), [first.id])
  } finally {
    console.log = log
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  }
})

test('TES-750: a restore on the same server of an archive only another target holds (server disk off) keeps it as this server\'s', { skip: SQLITE_ONLY('a restore of db/separe.db into the data directory') }, async () => {
  const home = mk('bk-same')
  const out = mk('bk-same-out')
  const second = mk('bk-same-second')
  const download = mk('bk-same-download')
  const env = { SEPARE_DATA_DIR: process.env.SEPARE_DATA_DIR, SEPARE_BACKUP_DIR: process.env.SEPARE_BACKUP_DIR, SEPARE_PORT: process.env.SEPARE_PORT }
  const log = console.log
  try {
    Object.assign(process.env, { SEPARE_DATA_DIR: home, SEPARE_BACKUP_DIR: out, SEPARE_PORT: '1' })
    const app = hostedApp(home)
    await seedProject(app)
    const svc = serverBackups(app)
    svc.updateSettings({ media: false })
    const t = svc.createTarget({ name: 'second disk', kind: 'local', config: { path: second } })
    svc.updateSettings({ localEnabled: false })
    const earlier = await (await svc.run({ source: 'manual', actor: 'test' })).done
    const archive = await (await svc.run({ source: 'manual', actor: 'test' })).done
    assert.equal(archive.status, 'ok', archive.error ?? '')
    assert.deepEqual((archive.details.targets as { id: string }[]).map((x) => x.id), [t.id], 'only the second disk holds it')
    ;(app.admin.db as unknown as { close(): void }).close()
    // Downloaded from that target, then restored by path.
    const file = join(download, String(archive.details.file))
    writeFileSync(file, readFileSync(join(second, 'server', String(archive.details.file))))
    const { serverBackupCli } = await import('../src/cli/server-backup.ts')
    const lines: string[] = []
    console.log = (l: string) => { lines.push(String(l)) }
    const code = await serverBackupCli(['restore', file, '--yes', '--json'])
    console.log = log
    assert.equal(code, 0, lines.join('\n'))

    const svc2 = serverBackups(hostedApp(home))
    const run = svc2.runs.get(archive.id)!
    assert.equal(run.status, 'ok')
    assert.notEqual(run.details.notOnThisServer, true, 'the second disk of this server holds it')
    assert.equal(run.deletedAt, null)
    assert.notEqual(svc2.runs.get(earlier.id)!.details.notOnThisServer, true)
    assert.deepEqual(svc2.archives().map((a) => a.id).sort(), [archive.id, earlier.id].sort())
    assert.equal(svc2.view().last?.id, archive.id)
  } finally {
    console.log = log
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  }
})

test('TES-530: a failed server backup emails each instance admin once per failing streak, as a server notice, with the history link; the switch per person', async () => {
  const dir = mk('bk-mail')
  const out = mk('bk-mail-out')
  process.env.SEPARE_BACKUP_DIR = out
  try {
    const app = hostedApp(dir)
    const { MemoryTransport } = await import('../src/email/mailer.ts')
    const mail = new MemoryTransport()
    app.identity.mailer.transport = mail
    app.admin.createUser({ email: 'root1@bk.test', name: 'Root 1', status: 'active', isInstanceAdmin: true })
    const a2 = app.admin.createUser({ email: 'root2@bk.test', name: 'Root 2', status: 'active', isInstanceAdmin: true })
    app.admin.createUser({ email: 'gone@bk.test', name: 'Gone', status: 'disabled', isInstanceAdmin: true })
    app.admin.createUser({ email: 'plain@bk.test', name: 'Plain', status: 'active' })
    app.admin.settings.set(`notify:${a2.id}`, { email: { 'server.alerts': false } })
    const svc = serverBackups(app)
    svc.updateSettings({ media: false })
    rmSync(out, { recursive: true, force: true })
    writeFileSync(out, 'not a directory') // the backup folder cannot be written
    await assert.rejects((await svc.run({ source: 'manual' })).done)
    await assert.rejects((await svc.run({ source: 'manual' })).done) // the same streak: no second email
    await new Promise((r) => setTimeout(r, 50))
    const sent = mail.sent.filter((m) => m.tag === 'backups.failed')
    assert.deepEqual(sent.map((m) => m.to), ['root1@bk.test'], 'root2 turned server alerts off; disabled and non-admin accounts get nothing')
    assert.match(sent[0].subject, /^Server backup failed · cms\.test$/)
    assert.ok(sent[0].text.includes('http://cms.test/admin/instance/backups/history'))
    assert.ok(sent[0].text.includes('Server admin › Backups › Settings › Alerts'))
    const logged = app.email.store.listMessages({ projectId: null, source: ['system'], limit: 10 }) as unknown as { tag: string; sensitive: boolean }[]
    assert.ok(logged.some((m) => m.tag === 'backups.failed' && !m.sensitive), 'Server admin › Email shows it as a server notice')
  } finally { delete process.env.SEPARE_BACKUP_DIR }
})
