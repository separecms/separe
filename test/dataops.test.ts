// WS-E data ops: tar, secrets, schedules/retention, export/import (Separe + Sanity), snapshots, restore,
// promote, migrations as code, field rename, REST + MCP surface.
import '../src/cli/local-server.ts' // TES-818: the data commands (sdk/cli/dataops.ts) run locally through it
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { gzipSync } from 'node:zlib'
import { TarWriter, readTar, maybeGunzip, readTarToMap, createTarGz } from '../src/dataops/tar.ts'
import { sealSecret, openSecret, describeSecret } from '../src/lib/secrets.ts'
import { encryptObject, decryptObject } from '../src/dataops/crypto.ts'
import { parseSchedule, applyRetention, checkRetention } from '../src/dataops/retention.ts'
import { dataops, SCHEDULE_LEASE } from '../src/dataops/service.ts'
import { readLease } from '../src/store/leases.ts'
import { replaceDataset, systemCtx, captureProject, blobPath } from '../src/dataops/core.ts'
import { loadMigration, runMigration, localAdapter, renameField } from '../src/dataops/migrate.ts'
import { createHttpApp } from '../src/server/http.ts'
import { handleMcp } from '../src/mcp/server.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { SqliteContentStore } from '../src/store/sqlite/content-store.ts'
import { hostedApp, seedProject, docsOf, withoutRev, tmp, collect, chunks } from './dataops-helpers.ts'
import type { ImportArchiveOptions } from '../src/dataops/import.ts'
import type { App } from '../src/server/context.ts'
import { activityEvents } from './activity-helpers.ts'
import { flat } from './cli-helpers.ts'

const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

async function tarBytes(entries: [string, string | Uint8Array][]): Promise<Buffer> {
  const { tar, stream, close } = createTarGz()
  const out = collect(stream)
  for (const [n, b] of entries) await tar.addBuffer(n, b)
  await close()
  return out
}

// ------------------------------------------------------------------ tar
/** TES-622: the one archive import into a dataset, as the CLI runs it (a system context with every permission). */
const importInto = (app: App, pid: string, body: Uint8Array | Buffer, opts: Omit<ImportArchiveOptions, 'beforeOverwrite'>, dataset = 'production') =>
  dataops(app).import(systemCtx(app, app.project(pid), app.dataset(app.project(pid), dataset), 'test'), chunks(body), opts)

describe('tar', () => {
  test('round-trips ustar and PAX long names, empty and binary files', async () => {
    const long = `deep/${'a'.repeat(120)}/${'b'.repeat(90)}.json`
    const huge = `x/${'c'.repeat(300)}`
    const bin = new Uint8Array(70_001).map((_, i) => (i * 31) % 256)
    const gz = await tarBytes([['short.txt', 'hi'], [long, '{"ok":true}'], [huge, 'pax'], ['empty', ''], ['bin/data.bin', bin], ['unicode/žluťoučký.txt', 'kůň']])
    const files = await readTarToMap(chunks(gz, 333))
    assert.equal(files.get('short.txt')!.toString(), 'hi')
    assert.equal(files.get(long)!.toString(), '{"ok":true}')
    assert.equal(files.get(huge)!.toString(), 'pax')
    assert.equal(files.get('empty')!.length, 0)
    assert.deepEqual(new Uint8Array(files.get('bin/data.bin')!), bin)
    assert.equal(files.get('unicode/žluťoučký.txt')!.toString(), 'kůň')
  })

  test('interoperates with the system tar in both directions', async () => {
    const d = mk('tar')
    const gz = await tarBytes([['dir/hello.txt', 'hello'], [`dir/${'n'.repeat(130)}.txt`, 'long']])
    writeFileSync(join(d, 'a.tar.gz'), gz)
    const listed = execFileSync('tar', ['tzf', join(d, 'a.tar.gz')], { encoding: 'utf8' }).split('\n').filter(Boolean)
    assert.ok(listed.includes('dir/hello.txt') && listed.includes(`dir/${'n'.repeat(130)}.txt`))
    mkdirSync(join(d, 'src', 'sub'), { recursive: true })
    writeFileSync(join(d, 'src', 'sub', 'f.txt'), 'from system tar')
    writeFileSync(join(d, 'src', `${'L'.repeat(150)}.txt`), 'long name')
    execFileSync('tar', ['czf', join(d, 'b.tar.gz'), '-C', join(d, 'src'), '.'])
    const files = await readTarToMap(chunks(readFileSync(join(d, 'b.tar.gz'))))
    assert.equal(files.get('sub/f.txt')!.toString(), 'from system tar')
    assert.equal(files.get(`${'L'.repeat(150)}.txt`)!.toString(), 'long name')
  })

  test('rejects path traversal, bad checksums and truncated archives', async () => {
    const evil = Buffer.alloc(1024)
    const parts: Buffer[] = []
    await new TarWriter({ write: (c) => { parts.push(Buffer.from(c)) } }).addBuffer('ok.txt', 'x')
    const header = Buffer.concat(parts).subarray(0, 512)
    // Rewrite the name to ../evil and fix the checksum: the reader must still refuse it.
    const h = Buffer.from(header); h.fill(0, 0, 100); h.write('../evil', 0); h.write('        ', 148)
    let sum = 0; for (const b of h) sum += b
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
    await assert.rejects(readTarToMap(chunks(Buffer.concat([h, Buffer.alloc(512, 120), evil]))), /Unsafe path/)
    const bad = Buffer.from(header); bad[0] ^= 1
    await assert.rejects(readTarToMap(chunks(Buffer.concat([bad, evil]))), /checksum/)
    const gz = await tarBytes([['a.txt', 'x'.repeat(5000)]])
    const raw = Buffer.concat(await (async () => { const o: Buffer[] = []; for await (const c of maybeGunzip(chunks(gz))) o.push(c); return o })())
    await assert.rejects(readTarToMap(chunks(raw.subarray(0, 2000))), /truncated/)
  })

  test('skips unread bodies when iterating entries', async () => {
    const gz = await tarBytes([['a', 'A'.repeat(3000)], ['b', 'B'], ['c', 'C'.repeat(600)]])
    const seen: string[] = []
    for await (const e of readTar(maybeGunzip(chunks(gz, 100)))) { if (e.name === 'b') assert.equal((await e.buffer()).toString(), 'B'); seen.push(e.name) }
    assert.deepEqual(seen, ['a', 'b', 'c'])
  })
})

// ------------------------------------------------------------------ secrets
describe('secrets', () => {
  test('refuses plain credentials without SEPARE_SECRET_KEY, accepts env references', () => {
    const prev = process.env.SEPARE_SECRET_KEY
    delete process.env.SEPARE_SECRET_KEY
    try {
      assert.throws(() => sealSecret('hunter2'), (e: any) => e.code === 'secret_key_missing' && /env:AWS_SECRET_ACCESS_KEY/.test(e.hint))
      assert.equal(sealSecret('env:MY_SECRET'), 'env:MY_SECRET')
      process.env.MY_SECRET = 'from-env'
      assert.equal(openSecret('env:MY_SECRET'), 'from-env')
      assert.throws(() => openSecret('env:NOT_SET_ANYWHERE'), /not set/)
      assert.deepEqual(describeSecret('env:MY_SECRET'), { set: true, source: 'env', env: 'MY_SECRET' })
    } finally { if (prev !== undefined) process.env.SEPARE_SECRET_KEY = prev }
  })

  test('encrypts with AES-256-GCM and detects a wrong key', () => {
    const prev = process.env.SEPARE_SECRET_KEY
    process.env.SEPARE_SECRET_KEY = 'test-key-0123456789abcdef'
    try {
      const sealed = sealSecret('hunter2')
      assert.match(sealed, /^enc:v1:/)
      assert.ok(!sealed.includes('hunter2'))
      assert.equal(openSecret(sealed), 'hunter2')
      assert.notEqual(sealSecret('hunter2'), sealed) // random IV
      const obj = encryptObject(Buffer.from('snapshot bytes'))
      assert.equal(decryptObject(obj).toString(), 'snapshot bytes')
      assert.equal(decryptObject(Buffer.from('plain')).toString(), 'plain')
      process.env.SEPARE_SECRET_KEY = 'another-key-0123456789abc'
      assert.throws(() => openSecret(sealed), /SEPARE_SECRET_KEY/)
      assert.throws(() => decryptObject(obj), /decrypt/)
      assert.equal(decryptObject(encryptObject(Buffer.from('p'), 'passphrase-1234567'), 'passphrase-1234567').toString(), 'p')
    } finally { if (prev === undefined) delete process.env.SEPARE_SECRET_KEY; else process.env.SEPARE_SECRET_KEY = prev }
  })

  test('targets store sealed secrets and never return them', async () => {
    const app = hostedApp(mk('sec'))
    const { project } = await seedProject(app)
    const ops = dataops(app)
    const prev = process.env.SEPARE_SECRET_KEY
    delete process.env.SEPARE_SECRET_KEY
    try {
      assert.throws(() => ops.createTarget(project.id, { name: 's3', kind: 's3', config: { bucket: 'b', accessKeyId: 'AKID', secretAccessKey: 'plain' } }), (e: any) => e.code === 'secret_key_missing')
      const t = ops.createTarget(project.id, { name: 's3', kind: 's3', config: { bucket: 'b', accessKeyId: 'AKID', secretAccessKey: 'env:AWS_SECRET_ACCESS_KEY' } })
      assert.deepEqual(t.secrets.secretAccessKey, { set: true, source: 'env', env: 'AWS_SECRET_ACCESS_KEY' })
      process.env.SEPARE_SECRET_KEY = 'test-key-0123456789abcdef'
      const w = ops.createTarget(project.id, { name: 'dav', kind: 'separe', config: { url: 'https://cms.test', projectId: 'p1', token: 'pw-123' } })
      assert.deepEqual(w.secrets.token, { set: true, source: 'encrypted' })
      assert.ok(!JSON.stringify(ops.listTargets(project.id)).includes('pw-123'))
      const raw = app.admin.db.prepare('SELECT secrets FROM backup_targets WHERE name = ?').get('dav') as { secrets: string }
      assert.ok(!raw.secrets.includes('pw-123') && raw.secrets.includes('enc:v1:'))
      // Updating without resending the secret keeps it.
      const u = ops.updateTarget(project.id, w.id, { config: { projectId: 'p2', token: { set: true } as never } })
      assert.equal(u.config.projectId, 'p2')
      assert.deepEqual(u.secrets.token, { set: true, source: 'encrypted' })
      assert.throws(() => ops.createTarget(project.id, { name: 'bad', kind: 's3', config: { bucket: 'b', secretAccessKey: 'env:X', accessKeyId: 'A', nope: 1 } }), /Unknown field "nope"/)
    } finally { if (prev === undefined) delete process.env.SEPARE_SECRET_KEY; else process.env.SEPARE_SECRET_KEY = prev }
  })
})

// ------------------------------------------------------------------ schedules + retention
describe('schedules and retention', () => {
  test('cron-like expressions (UTC)', () => {
    const from = new Date('2026-11-06T10:17:30Z')
    assert.equal(parseSchedule('0 3 * * *').next(from).toISOString(), '2026-11-07T03:00:00.000Z')
    assert.equal(parseSchedule('*/15 * * * *').next(from).toISOString(), '2026-11-06T10:30:00.000Z')
    assert.equal(parseSchedule('@every 6h').next(from).toISOString(), '2026-11-06T16:17:30.000Z')
    assert.equal(parseSchedule('30 2 * * 1').next(from).toISOString(), '2026-11-09T02:30:00.000Z') // next Monday
    assert.equal(parseSchedule('0 0 1 1 *').next(from).toISOString(), '2027-01-01T00:00:00.000Z')
    assert.equal(parseSchedule('@weekly').next(from).toISOString(), '2026-11-08T00:00:00.000Z') // Sunday 00:00 (standard cron)
    assert.throws(() => parseSchedule('61 * * * *'), /out of range/)
    assert.throws(() => parseSchedule('@every 1m'), /at least 5 minutes/)
    assert.throws(() => parseSchedule('daily'), /Invalid schedule/)
  })

  test('grandfather-father-son retention', () => {
    const snaps = Array.from({ length: 60 }, (_, i) => ({ id: `s${i}`, createdAt: new Date(Date.UTC(2026, 0, 1) + i * 12 * 3600e3).toISOString() }))
    const { keep, remove } = applyRetention(snaps, { keepLast: 3, keepDaily: 5, keepWeekly: 2 })
    assert.equal(keep.length + remove.length, 60)
    assert.deepEqual(keep.slice(0, 3).map((s) => s.id), ['s59', 's58', 's57'])
    const days = new Set(keep.map((s) => s.createdAt.slice(0, 10)))
    assert.ok(days.size >= 5)
    assert.equal(applyRetention(snaps, {}).remove.length, 0)
    assert.throws(() => checkRetention({ keepForever: 1 }), /Unknown retention rule/)
  })
})

// ------------------------------------------------------------------ export / import
describe('export and import', () => {
  test('dataset export → import into a fresh instance is identical (assets, unknown fields; TES-610: new revisions)', async () => {
    const a = hostedApp(mk('exp-a'))
    const { project } = await seedProject(a, { id: 'proja001' })
    const { stream, done } = dataops(a).export(project.id, { datasets: ['production'], kind: 'dataset' })
    const gz = await collect(stream)
    const manifest = await done
    assert.equal(manifest.kind, 'dataset')
    assert.equal(manifest.assets.length, 2)
    const files = await readTarToMap(chunks(gz))
    assert.ok(files.has('data.ndjson') && files.has('schema.json') && files.has('project.json') && files.has('manifest.json'))
    const projectJson = JSON.parse(files.get('project.json')!.toString())
    assert.equal(projectJson.settings.preview.url, 'https://site.test/preview?p={path}')
    assert.equal(projectJson.settings.preview.secret, undefined, 'secrets never leave the server')

    const b = hostedApp(mk('exp-b'))
    const target = b.admin.createProject({ id: 'proja001', name: 'Copy' })
    // TES-622: the archive's schema first (admin), then each version as the archive has it.
    const r = await importInto(b, target.id, gz, { schema: true, settings: true, as: 'archive' })
    assert.equal(r.format, 'separe')
    assert.equal(r.schema.applied, 'applied')
    assert.equal(r.items.filter((i) => i.kind === 'asset' && i.status === 'create').length, 2)
    assert.equal(r.counts.error, 0, JSON.stringify(r.items.filter((i) => i.status === 'error')))
    const plain = (docs: Record<string, unknown>[]) => withoutRev(docs as never).map(({ _updatedAt: _u, _createdAt: _c, _ai: _a, ...d }: any) => d).filter((d: any) => d._type !== 'separe.imageAsset')
    assert.deepEqual(plain(docsOf(b, target.id, 'production')), plain(docsOf(a, project.id, 'production')))
    const post = docsOf(b, target.id, 'production').find((d) => d._id === 'post-1')!
    assert.deepEqual(post._sites, ['main', 'blog'])
    assert.equal(post._lang, 'en')
    assert.equal(docsOf(b, target.id, 'production').find((d) => d._id === 'post-1-sk')!._translationOf, 'post-1')
    assert.equal((post as any).extra.nested[0]._hidden, true)
    assert.equal((post as any).extra.nested[0]._visibleFrom, '2026-01-01T00:00:00.000Z')
    assert.deepEqual(projectJson.sites.map((x: any) => x.id), ['main', 'blog'])
    assert.deepEqual(projectJson.settings.i18n.fallbacks, { sk: ['en'] })
    for (const d of docsOf(b, target.id, 'production').filter((x) => x._type === 'separe.imageAsset')) assert.ok(existsSync(blobPath(b, target.id, String(d.path))))
    assert.deepEqual(b.schemas.get(target.id).def, a.schemas.get(project.id).def)

    // conflict skip (the default) keeps local edits, overwrite replaces them after a safety snapshot.
    const ctxB = systemCtx(b, b.project(target.id), b.dataset(b.project(target.id), 'production'))
    b.content.mutate(ctxB, [{ patch: { id: 'post-1', set: { title: 'Local edit' } } }])
    const skip = await importInto(b, target.id, gz, { as: 'archive' })
    assert.equal(skip.counts.create, 0)
    assert.equal(docsOf(b, target.id, 'production').find((d) => d._id === 'post-1')!.title, 'Local edit')
    const rep = await importInto(b, target.id, gz, { as: 'archive', conflict: 'overwrite' })
    assert.ok(rep.safetySnapshot, 'an overwrite takes a safety snapshot')
    assert.equal(docsOf(b, target.id, 'production').find((d) => d._id === 'post-1')!.title, 'First')
  })

  test('project export carries every dataset; NDJSON and gzip-less archives import too', async () => {
    const a = hostedApp(mk('pexp-a'))
    const { project } = await seedProject(a)
    const gz = await collect(dataops(a).export(project.id).stream)
    const files = await readTarToMap(chunks(gz))
    assert.ok(files.has('datasets/production/data.ndjson') && files.has('datasets/staging/data.ndjson'))
    const b = hostedApp(mk('pexp-b'))
    const p2 = b.admin.createProject({ name: 'Target', datasets: [{ name: 'production', visibility: 'public' }, { name: 'staging', visibility: 'private' }] })
    // TES-622: one dataset per import: a project archive names the one to take.
    await assert.rejects(importInto(b, p2.id, gz, {}, 'staging'), (e: any) => e.status === 400 && e.details?.datasets?.length === 2)
    const r = await importInto(b, p2.id, gz, { sourceDataset: 'staging', schema: true, as: 'archive' }, 'staging')
    assert.deepEqual(r.source, { projectId: project.id, dataset: 'staging' })
    assert.equal(docsOf(b, p2.id, 'staging').find((d) => d._id === 'post-s')!.title, 'Staging post')
    assert.equal(docsOf(b, p2.id, 'production').length, 0, 'the other dataset is left alone')
    // Plain NDJSON into a chosen dataset.
    const nd = Buffer.from(JSON.stringify({ _id: 'n1', _type: 'category', title: 'From NDJSON' }) + '\n')
    const r2 = await importInto(b, p2.id, gzipSync(nd), { as: 'published' }, 'staging')
    assert.equal(r2.format, 'ndjson')
    assert.equal(docsOf(b, p2.id, 'staging').find((d) => d._id === 'n1')!.title, 'From NDJSON')
    await assert.rejects(importInto(b, p2.id, Buffer.from('not an archive at all, definitely'), {}), /Could not read archive|not a tar/i)
  })

  test('imports a Sanity export (assets, drafts, dotted ids, system docs)', async () => {
    const root = join(import.meta.dirname, 'fixtures', 'sanity-export')
    const d = mk('sanity')
    execFileSync('tar', ['czf', join(d, 'production.tar.gz'), '-C', root, 'production-export-2026-11-01t00-00-00-000z'])
    const app = hostedApp(mk('sanity-app'))
    const project = app.admin.createProject({ name: 'From Sanity' })
    app.schemas.save(project.id, { types: [
      { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'photo', type: 'image' }] },
      { name: 'category', type: 'document', fields: [{ name: 'title', type: 'string' }] },
      { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'author', type: 'reference', to: [{ type: 'author' }] },
        { name: 'categories', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }] }, { name: 'mainImage', type: 'image' }, { name: 'attachment', type: 'file' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
    ] } as never, { via: 'code', author: 't', force: true })
    // TES-622: a Sanity export goes through the one import (the write pipeline), each version as the export has it.
    const r = await importInto(app, project.id, readFileSync(join(d, 'production.tar.gz')), { as: 'archive' })
    assert.equal(r.format, 'sanity')
    assert.deepEqual(r.renamedIds, { 'category.news': 'category-news' })
    assert.deepEqual(r.skipped!.map((s) => s.id).sort(), ['_.groups.administrator', 'versions.rABC123.post-1'])
    const docs = new Map(docsOf(app, project.id, 'production').map((x) => [x._id, x]))
    const imageId = 'image-abb71154ef8bf0f12716ef97c219b9504e1275ee-4x3-png'
    const post = docs.get('post-1') as any
    assert.equal(post.mainImage.asset._ref, imageId)
    assert.equal(post.mainImage._sanityAsset, undefined)
    assert.equal(post.mainImage.alt, 'Blue')
    assert.equal(post.categories[0]._ref, 'category-news')
    assert.equal(post.seo.metaTitle, 'Hello', 'unknown fields survive')
    assert.notEqual(post._rev, 'r-post-1', 'TES-610: an import writes new revisions')
    assert.equal(post._createdAt, '2026-01-04T10:00:00.000Z', 'the exported creation time (admins)')
    assert.match(post.attachment.asset._ref, /^file-b45f1ca45448eecea3a443b9632eed878b67e427-pdf$/)
    assert.equal(docs.get('drafts.post-1')!.title, 'Hello from Sanity (edited)')
    const asset = docs.get(imageId) as any
    assert.equal(asset._type, 'separe.imageAsset')
    assert.equal(asset.altText, 'A blue rectangle')
    assert.equal(asset.originalFilename, 'cover.png')
    assert.equal(asset.metadata.dimensions.width, 4)
    assert.match(asset.url, new RegExp(`/images/${project.id}/production/abb71154`))
    assert.ok(existsSync(blobPath(app, project.id, asset.path)))
    assert.equal((docs.get('author-jane') as any).photo.asset._ref, imageId)
    const q = app.content.query(systemCtx(app, project, app.dataset(project, 'production')), '*[_id == "post-1"][0]{ "img": mainImage.asset->url, "author": author->name }', {}, 'published').result as any
    assert.equal(q.author, 'Jane Doe')
    assert.match(q.img, /abb71154/)
  })
})

// ------------------------------------------------------------------ snapshots
describe('snapshots', () => {
  test('are consistent: writes after the call never leak into the snapshot', async () => {
    const app = hostedApp(mk('snap-c'))
    const { project, ctx } = await seedProject(app)
    const before = docsOf(app, project.id, 'production')
    const pending = dataops(app).snapshots.create(project.id, { label: 'consistency' })
    app.content.mutate(ctx, [{ createOrReplace: { _id: 'late', _type: 'category', title: 'Late' } }, { patch: { id: 'post-1', set: { title: 'Changed later' } } }])
    const snap = await pending
    const ops = dataops(app)
    const m = await ops.snapshots.manifest(project.id, snap.id)
    const docs = await ops.snapshots.datasetDocs(ops.snapshots.open(project.id).target, m, 'production')
    assert.deepEqual(docs.sort((a, b) => (a._id < b._id ? -1 : 1)), before)
    assert.equal(m.schema.version, app.schemas.get(project.id).version)
    assert.equal(m.settings.preview && (m.settings.preview as any).secret, undefined)
    assert.equal(snap.summary.datasets.find((d) => d.name === 'production')!.drafts, 2)
  })

  test('are incremental: blobs are uploaded once per target', async () => {
    const app = hostedApp(mk('snap-i'))
    const { project } = await seedProject(app)
    const s1 = await dataops(app).snapshots.create(project.id)
    const s2 = await dataops(app).snapshots.create(project.id)
    assert.equal(s1.uploadedAssets, 2)
    assert.equal(s2.uploadedAssets, 0)
    assert.equal(s2.reusedAssets, 2)
    const blobs = readdirSync(join(dataops(app).snapshots.localRoot(project.id), 'blobs', 'images'))
    assert.equal(blobs.length, 2)
  })

  test('list, inspect, diff (vs live and vs snapshot), delete, prune and rescan', async () => {
    const app = hostedApp(mk('snap-l'))
    const { project, ctx } = await seedProject(app)
    const ops = dataops(app).snapshots
    const s1 = await ops.create(project.id, { label: 'one' })
    app.content.mutate(ctx, [{ patch: { id: 'post-1', set: { title: 'Edited' } } }, { delete: { id: 'post-2' } }, { createOrReplace: { _id: 'cat-2', _type: 'category', title: 'New' } }])
    const s2 = await ops.create(project.id, { label: 'two', datasets: ['production'] })
    assert.deepEqual((await ops.list(project.id)).map((s) => s.id), [s2.id, s1.id])
    const info = await ops.inspect(project.id, s1.id)
    assert.deepEqual((info as any).schema.types, ['author', 'category', 'post'])
    const live = await ops.diff(project.id, s1.id)
    const prod = live.datasets.find((d) => d.name === 'production')!
    assert.equal(prod.added, 1)
    assert.equal(prod.removed, 1)
    assert.equal(prod.changed, 1)
    assert.deepEqual(prod.changes.find((c) => c.id === 'post-1')!.fields, ['title'])
    const between = await ops.diff(project.id, s1.id, { against: s2.id })
    assert.equal(between.datasets.find((d) => d.name === 'production')!.changed, 1)
    // Index loss (fresh server on the same snapshot dir) → rescan rebuilds it.
    app.admin.db.prepare('DELETE FROM snapshots').run()
    assert.equal((await ops.list(project.id)).length, 0)
    assert.equal((await ops.rescan(project.id, 'local')).added, 2)
    await ops.delete(project.id, s1.id)
    await ops.delete(project.id, s2.id)
    const pr = await ops.prune(project.id)
    assert.equal(pr.deletedBlobs, 2)
    assert.equal((await ops.list(project.id, { rescan: true })).length, 0)
  })

  test('restore is atomic per dataset, takes a safety snapshot first, supports dry run and selected documents', async () => {
    const app = hostedApp(mk('snap-r'))
    const { project, ctx } = await seedProject(app)
    const ops = dataops(app)
    const original = docsOf(app, project.id, 'production')
    const snap = await ops.snapshots.create(project.id)
    app.content.mutate(ctx, [{ patch: { id: 'post-1', set: { title: 'Broken' } } }, { delete: { id: 'drafts.post-3' } }, { createOrReplace: { _id: 'cat-9', _type: 'category', title: 'Extra' } }])
    const changed = docsOf(app, project.id, 'production')

    const dry = await ops.restore(project.id, snap.id, { datasets: ['production'], dryRun: true, author: 't' })
    assert.equal(dry.datasets[0].diff!.changed, 1)
    assert.deepEqual(docsOf(app, project.id, 'production'), changed, 'dry run writes nothing')

    // Selected documents only.
    const sel = await ops.restore(project.id, snap.id, { datasets: ['production'], ids: ['post-1'], author: 't' })
    assert.ok(sel.safetySnapshot)
    assert.equal(sel.schema, 'skipped')
    assert.equal(docsOf(app, project.id, 'production').find((d) => d._id === 'post-1')!.title, 'First')
    assert.ok(docsOf(app, project.id, 'production').some((d) => d._id === 'cat-9'))

    // Atomicity: make the SQLite write fail half way; nothing may change (DB or in-memory mirror).
    const store = app.store as SqliteContentStore
    const db = store.db
    // Fail on the first history row, i.e. after a document row was already written inside the transaction. WS-X: a
    // trigger, because the commit sends its statements as one batch (no per-statement prepare to intercept).
    const pg = (db as any).dialect === 'postgres'
    db.exec(pg
      ? `CREATE FUNCTION x_disk_full() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'disk full'; END $$; CREATE TRIGGER x_disk_full BEFORE INSERT ON revisions FOR EACH ROW EXECUTE FUNCTION x_disk_full()`
      : `CREATE TEMP TRIGGER x_disk_full BEFORE INSERT ON main.revisions BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
    const beforeFail = docsOf(app, project.id, 'production')
    await assert.rejects(ops.restore(project.id, snap.id, { datasets: ['production'], author: 't' }), /disk full/)
    db.exec(pg ? 'DROP TRIGGER x_disk_full ON revisions; DROP FUNCTION x_disk_full()' : 'DROP TRIGGER x_disk_full')
    assert.deepEqual(docsOf(app, project.id, 'production'), beforeFail)
    const fresh = new SqliteContentStore(db).load(app.dataset(app.project(project.id), 'production'))
    assert.deepEqual([...fresh.values()].sort((a, b) => (a._id < b._id ? -1 : 1)), beforeFail, 'database unchanged too')

    // Full restore.
    const res = await ops.restore(project.id, snap.id, { datasets: ['production'], author: 't' })
    assert.deepEqual(withoutRev(docsOf(app, project.id, 'production')), withoutRev(original))
    const safety = (await ops.snapshots.list(project.id)).find((s) => s.id === res.safetySnapshot)!
    assert.equal(safety.kind, 'safety')
    // The safety snapshot holds the pre-restore state: restoring it brings the edits back.
    await ops.restore(project.id, res.safetySnapshot!, { author: 't' })
    assert.ok(docsOf(app, project.id, 'production').some((d) => d._id === 'cat-9'))
    // History records the restore.
    assert.equal(app.store.history(app.dataset(app.project(project.id), 'production'), 'cat-9', 5)[0].kind, 'restore')
  })

  test('2026-12-02: a restore of selected documents leaves each one and its draft as the snapshot has them, and counts the draft', async () => {
    const app = hostedApp(mk('snap-ids'))
    const { project, ctx } = await seedProject(app)
    const ops = dataops(app)
    const snap = await ops.snapshots.create(project.id) // post-1 without a draft, post-2 with one
    app.content.mutate(ctx, [{ patch: { id: 'post-1', set: { title: 'RESTORE TEST' } } }])
    const docs = () => new Map(docsOf(app, project.id, 'production').map((d) => [d._id, d]))
    assert.ok(!docs().has('drafts.post-1'), 'a patch of a published id writes that version only, no draft')
    app.content.actions(ctx, [{ actionType: 'edit', id: 'post-1', patch: { set: { subtitle: 'stray' } } }]) // a draft the snapshot does not have
    app.content.mutate(ctx, [{ patch: { id: 'drafts.post-2', set: { title: 'Changed draft' } } }])

    const dry = await ops.restore(project.id, snap.id, { datasets: ['production'], ids: ['post-1', 'post-2'], dryRun: true, author: 't' })
    assert.deepEqual(dry.datasets[0].diff!.changes.map((c) => [c.id, c.op]), [['drafts.post-1', 'removed'], ['drafts.post-2', 'changed'], ['post-1', 'changed']])
    const res = await ops.restore(project.id, snap.id, { datasets: ['production'], ids: ['post-1', 'post-2'], author: 't' })
    assert.equal(res.datasets[0].deleted, 1, 'the stray draft is counted')
    assert.equal(res.datasets[0].upserted, 2)
    const after = docs()
    assert.ok(!after.has('drafts.post-1'), 'the draft the snapshot does not have is gone')
    assert.equal(after.get('post-1')!.title, 'First')
    assert.equal(after.get('drafts.post-2')!.title, 'Second (draft)', 'a draft the snapshot has comes back as it was')
    // The restore's own write creates no draft, and a later edit starts from the restored version.
    app.content.actions(ctx, [{ actionType: 'edit', id: 'post-1', patch: { set: { views: 4 } } }])
    assert.equal(docs().get('drafts.post-1')!.title, 'First')
    // A publish names the fields it changes on the website, so a caller sees edits in the draft that are not its own.
    app.content.mutate(ctx, [{ patch: { id: 'drafts.post-1', set: { subtitle: 'someone else' } } }])
    const preview = app.content.actions(ctx, [{ actionType: 'edit', id: 'post-1', patch: { set: { views: 5 } } }, { actionType: 'publish', id: 'post-1' }], { dryRun: true })
    assert.deepEqual(preview.published, [{ id: 'post-1', created: false, fields: ['subtitle', 'views'] }])
    assert.deepEqual(app.content.actions(ctx, [{ actionType: 'publish', id: 'post-3' }]).published, [{ id: 'post-3', created: true, fields: [] }])
  })

  test('restores the schema, into another dataset (mapDatasets), and downloads as an export', async () => {
    const app = hostedApp(mk('snap-s'))
    const { project } = await seedProject(app)
    const ops = dataops(app)
    const snap = await ops.snapshots.create(project.id)
    app.schemas.save(project.id, { types: [{ name: 'note', type: 'document', fields: [{ name: 'x', type: 'string' }] }] } as never, { via: 'code', author: 't', force: true })
    const r = await ops.restore(project.id, snap.id, { datasets: ['production'], mapDatasets: { production: 'restored' }, author: 't' })
    assert.equal(r.schema, 'restored')
    assert.deepEqual(app.schemas.get(project.id).def.types.map((t) => t.name), ['author', 'category', 'post'])
    assert.equal(docsOf(app, project.id, 'restored').length, docsOf(app, project.id, 'production').length)
    const { source, cleanup } = await ops.snapshots.exportSource(project.id, snap.id)
    const { stream } = (await import('../src/dataops/archive.ts')).streamExport(source)
    const files = await readTarToMap(chunks(await collect(stream)))
    cleanup()
    assert.ok(files.has('datasets/production/data.ndjson') && [...files.keys()].some((k) => k.startsWith('assets/images/')))
  })

  test('scheduled snapshots run in-process and apply retention', async () => {
    const app = hostedApp(mk('snap-sched'))
    const { project } = await seedProject(app)
    const ops = dataops(app)
    const s = ops.createSchedule(project.id, { name: 'hourly', cron: '@every 1h', retention: { keepLast: 2 } })
    assert.ok(Date.parse(s.nextRunAt!) > Date.now())
    for (let i = 0; i < 3; i++) await ops.runSchedule(ops.store.schedule(project.id, s.id)!)
    const scheduled = (await ops.snapshots.list(project.id)).filter((x) => x.kind === 'scheduled')
    assert.equal(scheduled.length, 2)
    assert.equal(ops.store.schedule(project.id, s.id)!.lastStatus, 'ok')
    // The scheduler loop picks up due schedules.
    app.admin.db.prepare('UPDATE backup_schedules SET next_run_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', s.id)
    const stop = ops.startScheduler(20)
    for (let i = 0; i < 100 && ops.store.schedule(project.id, s.id)!.nextRunAt! < '2001'; i++) await new Promise((r) => setTimeout(r, 20))
    stop()
    assert.ok(ops.store.schedule(project.id, s.id)!.nextRunAt! > new Date().toISOString())
    assert.throws(() => ops.createSchedule(project.id, { cron: 'whenever' }), /Invalid schedule/)
  })

  test('TES-665: two processes on one database run a due schedule once (the snapshot-schedules lease)', async () => {
    const dir = mk('snap-lease')
    const app = hostedApp(dir)
    const { project } = await seedProject(app)
    const a = dataops(app), b = dataops(hostedApp(dir)) // two server processes sharing the database
    const s = a.createSchedule(project.id, { name: 'hourly', cron: '@every 1h' })
    const due = () => app.admin.db.prepare('UPDATE backup_schedules SET next_run_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', s.id)
    const scheduled = async () => (await a.snapshots.list(project.id)).filter((x) => x.kind === 'scheduled').length
    due()
    assert.deepEqual(b.store.dueSchedules(new Date().toISOString()).map((x) => x.id), [s.id], 'both processes see it due')
    const [ra, rb] = await Promise.all([a.tick(), b.tick()])
    assert.deepEqual(ra, [s.id])
    assert.equal(rb, null, 'the other process does not hold the lease: it runs nothing')
    assert.equal(await scheduled(), 1)
    assert.equal(readLease(app.admin.db, SCHEDULE_LEASE), undefined, 'the lease is given up after the pass')
    // The next pass of the other process: the schedule moved on, nothing is due.
    assert.deepEqual(await b.tick(), [])
    assert.equal(await scheduled(), 1)
    // The other process takes the next due slot; a pass that starts meanwhile runs nothing.
    due()
    const [rb2, ra2] = await Promise.all([b.tick(), a.tick()])
    assert.deepEqual([rb2, ra2], [[s.id], null])
    assert.equal(await scheduled(), 2)
    // A holder on another host keeps the lease until its expiry, then the schedule runs.
    due()
    app.admin.db.prepare('INSERT INTO scheduler_leases (name, holder, expires_at) VALUES (?,?,?)').run(SCHEDULE_LEASE, 'other-host:1:snap-x::1', Date.now() + 60_000)
    assert.equal(await a.tick(), null)
    assert.equal(await scheduled(), 2)
    app.admin.db.prepare('UPDATE scheduler_leases SET expires_at = ? WHERE name = ?').run(Date.now() - 1, SCHEDULE_LEASE)
    assert.deepEqual(await a.tick(), [s.id])
    assert.equal(await scheduled(), 3)
  })

})

// ------------------------------------------------------------------ promote
describe('promote', () => {
  test('staging → production with diff preview, keeping target drafts', async () => {
    const app = hostedApp(mk('promote'))
    const { project } = await seedProject(app)
    const ops = dataops(app)
    const prodDrafts = docsOf(app, project.id, 'production').filter((d) => d._id.startsWith('drafts.'))
    const dry = await ops.promote(project.id, 'staging', 'production', { dryRun: true, author: 't' })
    assert.equal(dry.diff.added, 1) // post-s
    assert.equal(dry.diff.removed, 0)
    const res = await ops.promote(project.id, 'staging', 'production', { author: 't' })
    assert.ok((res as any).safetySnapshot)
    const prod = docsOf(app, project.id, 'production')
    assert.ok(prod.some((d) => d._id === 'post-s'))
    assert.ok(prod.some((d) => d._id === 'post-1'), 'without deleteMissing published docs stay')
    assert.deepEqual(prod.filter((d) => d._id.startsWith('drafts.')), prodDrafts)
    const mirror = await ops.promote(project.id, 'staging', 'production', { deleteMissing: true, dryRun: true, author: 't' })
    assert.ok(mirror.diff.removed >= 3)
    const all = await ops.promote(project.id, 'production', 'copy', { mode: 'all', createTarget: true, author: 't' })
    assert.equal((all as any).result.upserted, prod.length)
    // Asset URLs carry the dataset name, so they are recomputed for the copy; everything else is identical.
    const noUrl = (docs: any[]) => docs.map(({ url: _u, ...d }) => d)
    assert.deepEqual(noUrl(withoutRev(docsOf(app, project.id, 'copy'))), noUrl(withoutRev(prod)))
    assert.match(String(docsOf(app, project.id, 'copy').find((d) => d._type === 'separe.imageAsset')!.url), /\/copy\//)
  })
})

// ------------------------------------------------------------------ migrations as code
describe('migrations as code', () => {
  test('defineMigration file runs through the mutation pipeline with a snapshot first', async () => {
    const app = hostedApp(mk('mig-code'))
    const { project, ctx } = await seedProject(app)
    app.content.mutate(ctx, [{ patch: { id: 'post-2', set: { legacy: 'old' } } }])
    const def = await loadMigration(join(import.meta.dirname, 'fixtures', 'migrations', 'shout-titles.js'))
    const adapter = localAdapter(app, project.id)
    const before = docsOf(app, project.id, 'production')
    const dry = await runMigration(def, adapter, { dataset: 'production', dryRun: true })
    assert.equal(dry.scanned, 5) // post-1, post-1-sk, post-2, drafts.post-2, drafts.post-3
    assert.equal(dry.changed, 5)
    assert.deepEqual(docsOf(app, project.id, 'production'), before)
    const res = await runMigration(def, adapter, { dataset: 'production' })
    assert.equal(res.errors.length, 0, JSON.stringify(res.errors))
    assert.ok(res.snapshot)
    assert.equal(res.transactions, 1)
    const docs = new Map(docsOf(app, project.id, 'production').map((d) => [d._id, d]))
    assert.equal(docs.get('post-1')!.title, 'FIRST')
    assert.equal(docs.get('post-1')!.subtitle, '(no subtitle)')
    assert.equal(docs.get('post-1')!.views, 13)
    assert.deepEqual(docs.get('post-1')!._sites, ['main', 'blog'], 'untouched fields stay')
    assert.equal(docs.get('post-2')!.legacy, undefined)
    assert.equal(docs.get('drafts.post-3')!.title, 'ONLY A DRAFT')
    assert.equal(app.store.history(ctx.ds, 'post-1', 1)[0].kind, 'edit')
    // Rollback with the snapshot the runner took.
    await dataops(app).restore(project.id, res.snapshot!, { datasets: ['production'], author: 't' })
    assert.deepEqual(withoutRev(docsOf(app, project.id, 'production')).map((d) => d.title), withoutRev(before).map((d) => d.title))
  })

  test('node visitors, at() paths, mutations and validation errors', async () => {
    const app = hostedApp(mk('mig-nodes'))
    const { project } = await seedProject(app)
    const adapter = localAdapter(app, project.id)
    const m = await import('../sdk/migrate.js')
    const res = await runMigration(m.defineMigration({
      title: 'mixed',
      documentTypes: ['post', 'category'],
      migrate: {
        document(doc: any) {
          if (doc._id === 'cat-1') return [m.createIfNotExists({ _id: 'cat-new', _type: 'category', title: 'Created' }), m.at('title', m.set('Renamed'))]
          if (doc._id === 'post-1') return m.at(['categories', { _key: 'k1' }], m.unset())
          return undefined
        },
        // Not the fractions: an image's focal point and crop are numbers from 0 to 1, and doubling them is refused.
        number(n: number) { return n > 1 ? n * 2 : n },
      },
    }) as never, adapter, { dataset: 'production' })
    assert.equal(res.errors.length, 0, JSON.stringify(res.errors))
    const docs = new Map(docsOf(app, project.id, 'production').map((d) => [d._id, d]))
    assert.equal(docs.get('cat-new')!.title, 'Created')
    assert.equal(docs.get('cat-1')!.title, 'Renamed')
    assert.deepEqual(docs.get('post-1')!.categories, [])
    assert.equal(docs.get('post-1')!.views, 6)
    assert.equal(res.created, 1)
    // A migration producing invalid published documents is rejected by validation.
    const bad = await runMigration(m.defineMigration({ title: 'break', documentTypes: ['post'], migrate: { document: () => m.at('title', m.unset()) } }) as never, adapter, { dataset: 'production' })
    assert.equal(bad.errors.length, 1)
    assert.match(bad.errors[0].message, /error/)
    assert.equal(docsOf(app, project.id, 'production').find((d) => d._id === 'post-1')!.title, 'First', 'nothing applied (single transaction)')
    assert.throws(() => m.defineMigration({ migrate: {} } as never), /title/)
  })

  test('field rename helper updates schema and content in every dataset', async () => {
    const app = hostedApp(mk('rename'))
    const { project } = await seedProject(app)
    // 0.17: the schema is managed in code by default: renaming it live is refused (rename it in code, move values with schema: false).
    await assert.rejects(renameField(app, project.id, { type: 'post', from: 'title', to: 'headline', author: 't' }), (e: any) => e.code === 'schema_managed_in_code')
    app.schemas.setOwner(project.id, 'live')
    const r = await renameField(app, project.id, { type: 'post', from: 'title', to: 'headline', author: 't' })
    assert.ok(r.snapshot)
    assert.ok(r.schemaUpdated)
    const post = app.schemas.get(project.id).get('post')!
    assert.ok(post.fields!.some((f) => f.name === 'headline' && (f.validation as any)?.required))
    assert.ok(!post.fields!.some((f) => f.name === 'title'))
    assert.equal((post as any).preview.select.title, 'headline')
    const p1 = docsOf(app, project.id, 'production').find((d) => d._id === 'post-1')!
    assert.equal(p1.headline, 'First')
    assert.equal(p1.title, undefined)
    assert.equal(docsOf(app, project.id, 'staging').find((d) => d._id === 'post-s')!.headline, 'Staging post')
    assert.equal(app.content.issues(systemCtx(app, project, app.dataset(project, 'production'))).documents.length, 0)
    await assert.rejects(renameField(app, project.id, { type: 'post', from: 'nope', to: 'x', author: 't' }), /not found/)
  })
})

// ------------------------------------------------------------------ REST + MCP
describe('HTTP API and MCP', () => {
  test('export download, import upload, targets, snapshots, permissions', async () => {
    const app = hostedApp(mk('http'))
    const { project } = await seedProject(app)
    const http = createHttpApp(app)
    const admin = app.admin.createToken({ projectId: project.id, label: 'admin', permissions: ['admin'] }).secret
    const editor = app.admin.createToken({ projectId: project.id, label: 'ed', permissions: ['content:read', 'content:write', 'content:publish'] }).secret
    // A project admin in the Studio (a person, not an instance admin): backup targets, deleting snapshots and dataset
    // promotion are people's (TES-856: tokens are agents; targets and deletes are Studio only, a promotion waits for approval).
    const padmin = app.admin.createUser({ email: 'padmin@test.dev', name: 'PA', passwordHash: 'x', status: 'active' })
    app.admin.setMember(project.id, padmin.id, 'admin')
    const person = app.admin.createSession(padmin.id)
    const call = (method: string, path: string, token: string | typeof person, body?: unknown, raw?: Uint8Array) => http.request(`http://cms.test${path}`, {
      method, headers: { ...(typeof token === 'string' ? { authorization: `Bearer ${token}` } : { cookie: `separe_session=${token.cookie}`, 'x-csrf-token': token.csrf }), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: (raw as BodyInit | undefined) ?? (body !== undefined ? JSON.stringify(body) : undefined),
    })
    const exp = await call('GET', `/v1/projects/${project.id}/export?dataset=production`, editor)
    assert.equal(exp.status, 200)
    assert.match(exp.headers.get('content-disposition')!, /attachment; filename=".*production.*\.tar\.gz"/)
    const gz = new Uint8Array(await exp.arrayBuffer())
    assert.equal((await call('GET', `/v1/projects/${project.id}/export`, editor)).status, 403, 'project exports need admin')

    const other = app.admin.createProject({ name: 'Other' })
    const otherAdmin = app.admin.createToken({ projectId: other.id, label: 'a', permissions: ['admin'] }).secret
    // TES-622: the one import route, through the write pipeline; the schema needs admin.
    const imp = await call('POST', `/p/${other.id}/v1/import/production?schema=1&settings=1&as=archive`, otherAdmin, undefined, gz)
    assert.equal(imp.status, 201, await imp.clone().text())
    assert.equal(docsOf(app, other.id, 'production').length, docsOf(app, project.id, 'production').length)
    assert.equal((await call('POST', `/p/${project.id}/v1/import/production?schema=1`, editor, undefined, gz)).status, 403, 'the schema needs admin')
    assert.equal((await call('POST', `/v1/projects/${project.id}/import`, admin, undefined, gz)).status, 404, 'one import route')

    const kinds = await (await call('GET', `/v1/projects/${project.id}/backup/kinds`, admin)).json() as any
    assert.ok(kinds.kinds.some((k: any) => k.kind === 's3') && !kinds.kinds.some((k: any) => k.kind === 'git'))
    // TES-213: project admins may only use local directories under SEPARE_BACKUP_ROOTS/<projectId>.
    const roots = mk('backup-roots')
    assert.equal((await call('POST', `/v1/projects/${project.id}/backup/targets`, person, { name: 'disk', kind: 'local', config: { path: mk('http-target') } })).status, 403)
    process.env.SEPARE_BACKUP_ROOTS = roots
    assert.equal((await call('POST', `/v1/projects/${project.id}/backup/targets`, person, { name: 'disk', kind: 'local', config: { path: `${roots}/${other.id}/x` } })).status, 403)
    // Backup targets hold credentials: Studio only for agents.
    const byToken = await call('POST', `/v1/projects/${project.id}/backup/targets`, admin, { name: 'disk', kind: 'local', config: { path: `${roots}/${project.id}/disk` } })
    assert.equal(byToken.status, 403)
    assert.equal(((await byToken.json()) as any).error.code, 'studio_only')
    const created = await call('POST', `/v1/projects/${project.id}/backup/targets`, person, { name: 'disk', kind: 'local', config: { path: `${roots}/${project.id}/disk` } })
    assert.equal(created.status, 201)
    const tid = ((await created.json()) as any).target.id
    assert.equal(((await (await call('POST', `/v1/projects/${project.id}/backup/targets/${tid}/test`, person)).json()) as any).ok, true)
    const snap = await call('POST', `/v1/projects/${project.id}/snapshots`, admin, { target: 'disk', label: 'api' })
    assert.equal(snap.status, 201)
    const sid = ((await snap.json()) as any).snapshot.id
    const listed = (await (await call('GET', `/v1/projects/${project.id}/snapshots?target=disk`, admin)).json()) as any
    assert.equal(listed.snapshots[0].id, sid)
    const diff = (await (await call('GET', `/v1/projects/${project.id}/snapshots/${sid}/diff?target=disk`, admin)).json()) as any
    assert.equal(diff.datasets[0].changed, 0)
    const dry = (await (await call('POST', `/v1/projects/${project.id}/snapshots/${sid}/restore`, admin, { target: 'disk', dryRun: true })).json()) as any
    assert.equal(dry.dryRun, true)
    assert.equal((await call('POST', `/v1/projects/${project.id}/snapshots/${sid}/restore`, editor, { target: 'disk' })).status, 403)
    const dl = await call('GET', `/v1/projects/${project.id}/snapshots/${sid}/download?target=disk`, admin)
    assert.equal(dl.status, 200)
    assert.ok((await readTarToMap(chunks(new Uint8Array(await dl.arrayBuffer())))).has('manifest.json'))
    const heldPromote = await call('POST', `/v1/projects/${project.id}/datasets/staging/promote`, admin, { to: 'production', dryRun: true })
    assert.equal(heldPromote.status, 202, 'a token\'s promotion (its dry run too) waits for a person')
    const pr = (await (await call('POST', `/v1/projects/${project.id}/datasets/staging/promote`, person, { to: 'production', dryRun: true })).json()) as any
    assert.equal(pr.diff.added, 1)
    const sched = await call('POST', `/v1/projects/${project.id}/backup/schedules`, admin, { name: 'nightly', cron: '0 2 * * *', target: 'disk', retention: { keepDaily: 7 } })
    assert.equal(sched.status, 201)
    assert.equal((await call('DELETE', `/v1/projects/${project.id}/snapshots/${sid}?target=disk`, admin)).status, 403, 'deleting a snapshot is Studio only')
    assert.equal((await call('DELETE', `/v1/projects/${project.id}/snapshots/${sid}?target=disk`, person)).status, 200)
    assert.equal((await call('DELETE', `/v1/projects/${project.id}/backup/targets/${tid}`, person)).status, 200)
    // Object store used by remote deploys: keys are validated.
    assert.equal((await call('PUT', `/v1/projects/${project.id}/backup/store/blobs/images/x.jpg`, admin, undefined, new Uint8Array([1, 2]))).status, 201)
    assert.equal((await call('GET', `/v1/projects/${project.id}/backup/store/blobs/images/x.jpg`, admin)).status, 200)
    assert.equal((await call('PUT', `/v1/projects/${project.id}/backup/store/..%2Fevil`, admin, undefined, new Uint8Array([1]))).status, 400)
    assert.equal((await call('GET', `/v1/projects/${project.id}/backup/store?prefix=blobs/`, editor)).status, 403)
    // TES-450: pushes count against the organization's storage quota (assets + every project's store).
    const orgId = app.project(project.id)!.organizationId!
    const before = app.identity.orgs.get(orgId)!.quotas
    app.identity.orgs.update(orgId, { quotas: { ...before, storageBytes: 1 } })
    const over = await call('PUT', `/v1/projects/${project.id}/backup/store/blobs/images/y.jpg`, admin, undefined, new Uint8Array([1, 2, 3]))
    assert.equal(over.status, 409)
    assert.equal(((await over.json()) as any).error.code, 'quota_exceeded')
    app.identity.orgs.update(orgId, { quotas: before })
    const codeOwned = await call('POST', `/v1/projects/${project.id}/migrate/rename-field`, admin, { type: 'post', from: 'views', to: 'viewCount', dryRun: true })
    assert.equal(codeOwned.status, 409)
    app.schemas.setOwner(project.id, 'live')
    const ren = await call('POST', `/v1/projects/${project.id}/migrate/rename-field`, admin, { type: 'post', from: 'views', to: 'viewCount', dryRun: true })
    assert.equal(ren.status, 200)
    assert.equal(((await ren.json()) as any).datasets[0].changed, 2) // post-1 and post-2 have views
  })

  test('MCP tools: create and list snapshots (admin), a restore\'s dry run through call_api (the restore is a person\'s), and export_dataset', async () => {
    const app = hostedApp(mk('mcp'))
    const http = createHttpApp(app) // MCP tools that run an HTTP route in-process need the route table (as in a running server)
    const { project } = await seedProject(app)
    const adminTok = app.admin.createToken({ projectId: project.id, label: 'a', permissions: ['admin'] }).token
    const readTok = app.admin.createToken({ projectId: project.id, label: 'r', permissions: ['content:read'] }).token
    const acc = (t: typeof adminTok) => resolveAccess({ kind: 'token', token: t }, project.id, () => undefined)
    const call = async (t: typeof adminTok, name: string, args: unknown = {}) => {
      const r = await handleMcp(app, acc(t), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { toolsets: 'all' }) as any
      return { error: r.json.result.isError, data: JSON.parse(r.json.result.content[0].text) }
    }
    const names = async (t: typeof adminTok) => ((await handleMcp(app, acc(t), { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { toolsets: 'all' })) as any).json.result.tools.map((x: any) => x.name)
    // TES-856: restoring a snapshot is Studio only: no restore_snapshot tool.
    assert.ok(!(await names(adminTok)).includes('restore_snapshot'))
    assert.ok((await names(adminTok)).includes('create_snapshot'))
    assert.ok(!(await names(readTok)).includes('create_snapshot'))
    assert.ok((await names(readTok)).includes('export_dataset'))
    const snap = await call(adminTok, 'create_snapshot', { label: 'agent' })
    assert.equal(snap.error, false)
    assert.equal((await call(adminTok, 'list_snapshots')).data.snapshots[0].label, 'agent')
    const gone = await handleMcp(app, acc(adminTok), { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'restore_snapshot', arguments: { id: snap.data.id } } }, { toolsets: 'all' }) as any
    assert.equal(gone.json.error?.data?.code, 'unknown_tool')
    // A restore's dry run is a read: the agent runs it through call_api. The restore itself is refused with the Studio address.
    const restorePath = `/v1/projects/${project.id}/snapshots/${snap.data.id}/restore`
    const dry = await call(adminTok, 'call_api', { method: 'POST', path: restorePath, body: { dryRun: true }, dryRun: true })
    assert.equal(dry.data.dryRun, true, JSON.stringify(dry).slice(0, 400))
    const refused = await call(adminTok, 'call_api', { method: 'POST', path: restorePath, body: {}, confirm: true })
    assert.equal(refused.error, true)
    assert.equal(refused.data.error.code, 'studio_only', JSON.stringify(refused.data))
    assert.match(refused.data.error.details.url, /\/settings\/data\/backups$/)
    // A person (a project admin in the Studio) restores it, with a safety snapshot first.
    const padmin = app.admin.createUser({ email: 'restorer@test.dev', name: 'R', passwordHash: 'x', status: 'active' })
    app.admin.setMember(project.id, padmin.id, 'admin')
    const person = app.admin.createSession(padmin.id)
    const ok = await http.request(`http://cms.test${restorePath}`, { method: 'POST', headers: { cookie: `separe_session=${person.cookie}`, 'x-csrf-token': person.csrf, 'content-type': 'application/json' }, body: '{}' })
    assert.equal(ok.status, 200, await ok.clone().text())
    assert.ok(((await ok.json()) as any).safetySnapshot)
    const exp = await call(readTok, 'export_dataset', { inline: true })
    assert.equal(exp.data.documents, 7)
    assert.match(exp.data.downloadUrl, /\/export\?dataset=production/)
    assert.equal(exp.data.ndjson.split('\n').length, 9)
    assert.equal((await call(readTok, 'create_snapshot')).error, true)
  })
})

// ------------------------------------------------------------------ WS-A / WS-B integration
describe('identity and plugin data', () => {
  test('exports carry custom roles and plugin options but never secrets; restore/promote are audited; type scopes limit exports', async () => {
    const app = hostedApp(mk('ident'))
    const { project } = await seedProject(app)
    app.admin.updateProject(project.id, { settings: { plugins: { 'seo-insights': { enabled: true, options: { minTitle: 30, apiToken: 'plugin-opt-token-xyz' } } } } as never })
    app.identity.store.createRole(project.id, { name: 'Category editor', permissions: ['content:read', 'content:write'], types: { read: ['category'], write: ['category'] } })
    const user = app.admin.createUser({ email: 'cat@test.dev', name: 'Cat', passwordHash: 'x', status: 'active' })
    app.admin.setMember(project.id, user.id, 'viewer')
    const role = app.identity.store.roleByName(project.id, 'Category editor')!
    app.admin.db.prepare('UPDATE memberships SET role_id = ? WHERE project_id = ? AND user_id = ?').run(role.id, project.id, user.id)
    const now = new Date().toISOString()
    app.admin.db.prepare('INSERT INTO plugin_secrets (project_id, plugin, name, value, updated_at) VALUES (?,?,?,?,?)').run(project.id, 'deploy-hooks', 'vercelToken', 'PLUGIN-SECRET-VALUE-123', now)
    app.admin.db.prepare('INSERT INTO user_totp (user_id, secret, created_at) VALUES (?,?,?)').run(user.id, 'TOTP-SECRET-VALUE-456', now)

    const gz = await collect(dataops(app).export(project.id).stream)
    const files = await readTarToMap(chunks(gz))
    const all = [...files.values()].map((b) => b.toString('latin1')).join('\n')
    for (const secret of ['PLUGIN-SECRET-VALUE-123', 'TOTP-SECRET-VALUE-456', 'super-secret', 'plugin-opt-token-xyz', 'cat@test.dev']) assert.ok(!all.includes(secret), `${secret} must not be exported`)
    const pj = JSON.parse(files.get('project.json')!.toString())
    assert.equal(pj.settings.plugins['seo-insights'].options.minTitle, 30)
    assert.deepEqual(pj.roles.map((r: any) => [r.name, r.types]), [['Category editor', { read: ['category'], write: ['category'] }]])

    // Settings + roles apply on import into another project; the destination keeps its own secrets.
    const b = hostedApp(mk('ident-b'))
    const p2 = b.admin.createProject({ name: 'Dest', settings: { preview: { url: 'https://dest.test', secret: 'dest-secret' } } as never })
    const r = await importInto(b, p2.id, gz, { settings: true, sourceDataset: 'production' })
    assert.equal(r.roles, 1)
    assert.equal(b.identity.store.roleByName(p2.id, 'Category editor')!.types.read![0], 'category')
    assert.equal(b.project(p2.id).settings.preview?.secret, 'dest-secret')
    assert.equal(b.project(p2.id).settings.preview?.url, 'https://site.test/preview?p={path}')
    assert.deepEqual(b.project(p2.id).settings.sites?.map((s) => s.id), ['main', 'blog'])

    // The type scope: the category editor's export only contains categories and the media they use (0.121: none here).
    const http = createHttpApp(app)
    const { cookie } = app.admin.createSession(user.id)
    const res = await http.request(`http://cms.test/v1/projects/${project.id}/export?dataset=production`, { headers: { cookie: `separe_session=${cookie}` } })
    assert.equal(res.status, 200)
    const nd = (await readTarToMap(chunks(new Uint8Array(await res.arrayBuffer())))).get('data.ndjson')!.toString()
    const types = new Set(nd.trim().split('\n').map((l) => JSON.parse(l)._type))
    assert.deepEqual([...types].sort(), ['category'])
    assert.equal((await http.request(`http://cms.test/v1/projects/${project.id}/snapshots`, { headers: { cookie: `separe_session=${cookie}` } })).status, 403)

    // Audit log entries for restore and promote via the API. A token takes the snapshot; the restore and the promotion
    // are a person's (TES-856: a token's restore is Studio only, its promotion waits for a person's approval).
    const tok = app.admin.createToken({ projectId: project.id, label: 'ops', permissions: ['admin'] }).secret
    const padmin = app.admin.createUser({ email: 'ops@test.dev', name: 'Ops', passwordHash: 'x', status: 'active' })
    app.admin.setMember(project.id, padmin.id, 'admin')
    const person = app.admin.createSession(padmin.id)
    const post = (path: string, body: unknown, as: 'token' | 'person' = 'token') => http.request(`http://cms.test/v1/projects/${project.id}${path}`, { method: 'POST',
      headers: { ...(as === 'token' ? { authorization: `Bearer ${tok}` } : { cookie: `separe_session=${person.cookie}`, 'x-csrf-token': person.csrf }), 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const snap = (await (await post('/snapshots', { label: 'audit' })).json() as any).snapshot
    assert.equal((await post(`/snapshots/${snap.id}/restore`, { datasets: ['production'] })).status, 403, 'a token never restores')
    assert.equal((await post('/datasets/staging/promote', { to: 'production' })).status, 202, 'a token\'s promotion waits for a person')
    assert.equal((await post(`/snapshots/${snap.id}/restore`, { datasets: ['production'] }, 'person')).status, 200)
    assert.equal((await post('/datasets/staging/promote', { to: 'production' }, 'person')).status, 200)
    const actions = activityEvents(app, { projectId: project.id }).map((e) => e.action)
    for (const a of ['snapshot.create', 'snapshot.restore', 'dataset.promote']) assert.ok(actions.includes(a), `audit ${a}`)
    assert.ok(activityEvents(app, { projectId: project.id, action: 'snapshot.create' }).some((e) => e.actor.kind === 'token'), 'the token\'s snapshot')
    const restoreEntry = activityEvents(app, { projectId: project.id, action: 'snapshot.restore' })[0]
    assert.equal(restoreEntry.actor.kind, 'user')
  })
})

// ------------------------------------------------------------------ CLI
describe('CLI', () => {
  test('dataset, backup, migration and instance move in local mode', async () => {
    const { dataopsCli } = await import('../sdk/cli/dataops.ts')
    const { instanceCli } = await import('../src/cli/instance.ts')
    const dir = mk('cli')
    const seeded = hostedApp(dir)
    const { project } = await seedProject(seeded)
    const prev = process.env.SEPARE_DATA_DIR
    const log = console.log, err = console.error
    const out: string[] = []
    console.log = (...a: unknown[]) => { out.push(a.join(' ')) }
    console.error = (...a: unknown[]) => { out.push(a.join(' ')) }
    try {
      process.env.SEPARE_DATA_DIR = dir
      const work = mk('cli-out')
      assert.equal(await dataopsCli('dataset', ['export', '--project', project.id, '--dataset', 'production', '--out', join(work, 'p.tar.gz')]), 0)
      assert.ok(existsSync(join(work, 'p.tar.gz')))
      if (process.platform !== 'win32') assert.equal(statSync(join(work, 'p.tar.gz')).mode & 0o777, 0o600, 'an export holds drafts and private types: owner only')
      // TES-473: --out into a folder that does not exist yet creates it; a path ending in / gets the default name.
      assert.equal(await dataopsCli('dataset', ['export', '--project', project.id, '--dataset', 'production', '--out', join(work, 'new', 'deeper', 'p.tar.gz')]), 0)
      assert.ok(existsSync(join(work, 'new', 'deeper', 'p.tar.gz')))
      assert.equal(await dataopsCli('dataset', ['export', '--project', project.id, '--dataset', 'production', '--out', `${join(work, 'folder')}/`]), 0)
      assert.ok(readdirSync(join(work, 'folder')).some((f) => /^separe-production-\d{4}-\d{2}-\d{2}\.tar\.gz$/.test(f)))
      assert.equal(await dataopsCli('backup', ['create', '--project', project.id, '--label', 'cli']), 0)
      assert.equal(await dataopsCli('backup', ['list', '--project', project.id, '--json']), 0)
      const id = JSON.parse(out.filter((l) => l.startsWith('[')).pop()!)[0].id
      assert.equal(await dataopsCli('backup', ['restore', id, '--project', project.id]), 1, 'restore needs --dry-run or --yes without a terminal (TES-467: exit 1)')
      assert.equal(await dataopsCli('backup', ['restore', id, '--project', project.id, '--dry-run']), 0)
      assert.equal(await dataopsCli('dataset', ['promote', '--project', project.id, '--from', 'staging', '--to', 'production', '--dry-run']), 0)
      assert.equal(await dataopsCli('dataset', ['import', join(work, 'p.tar.gz'), '--project', project.id, '--dataset', 'staging', '--source-dataset', 'staging']), 0)
      assert.equal(await dataopsCli('migration', ['run', join(import.meta.dirname, 'fixtures', 'migrations', 'shout-titles.js'), '--project', project.id, '--dry-run']), 0)
      assert.equal(await instanceCli(['move', '--to', 'files']), 1, 'file mode is gone: --to files is unknown')
      assert.equal(await dataopsCli('dataset', ['import', join(work, 'missing.tar.gz'), '--project', project.id]), 1)
      assert.equal(await dataopsCli('backup', ['targets', 'test', 'local', '--project', project.id]), 0)
      assert.ok(out.some((l) => /✓ The target local works: Write, read, list and delete succeeded/.test(l)))
    } finally {
      console.log = log; console.error = err
      if (prev === undefined) delete process.env.SEPARE_DATA_DIR; else process.env.SEPARE_DATA_DIR = prev
    }
  })

  test('2026-12-02: a local restore validates with the plugins of the server (no "unknown type" for a plugin type)', async () => {
    const { dataopsCli } = await import('../sdk/cli/dataops.ts')
    const dir = mk('cli-plugins')
    const seeded = hostedApp(dir)
    await seeded.plugins.loadFromEnv()
    const project = seeded.admin.createProject({ name: 'Plugin types', datasets: [{ name: 'production', visibility: 'public' }] })
    seeded.schemas.save(project.id, { types: [{ name: 'siteSettings', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'seo', type: 'seoSite' }] }] } as never, { via: 'code', author: 'test', force: true })
    const ds = seeded.dataset(project, 'production')
    const ctx = systemCtx(seeded, project, ds, 'test')
    seeded.content.mutate(ctx, [{ createOrReplace: { _id: 'siteSettings', _type: 'siteSettings', title: 'Site', seo: { _type: 'seoSite', siteName: { en: 'Site' } } } }])
    await seeded.content.validationIdle()
    assert.deepEqual(seeded.content.issues(ctx).documents, [], 'valid on the server')
    const prev = process.env.SEPARE_DATA_DIR
    const log = console.log, err = console.error
    const out: string[] = []
    console.log = (...a: unknown[]) => { out.push(a.join(' ')) }
    console.error = (...a: unknown[]) => { out.push(a.join(' ')) }
    try {
      process.env.SEPARE_DATA_DIR = dir
      assert.equal(await dataopsCli('backup', ['create', '--project', project.id, '--label', 'plugins']), 0)
      assert.equal(await dataopsCli('backup', ['list', '--project', project.id, '--json']), 0)
      const id = JSON.parse(out.filter((l) => l.startsWith('[')).pop()!)[0].id
      assert.equal(await dataopsCli('backup', ['restore', id, '--project', project.id, '--yes']), 0, out.join('\n'))
    } finally {
      console.log = log; console.error = err
      if (prev === undefined) delete process.env.SEPARE_DATA_DIR; else process.env.SEPARE_DATA_DIR = prev
    }
    const after = hostedApp(dir)
    await after.plugins.loadFromEnv()
    const p2 = after.project(project.id)
    assert.deepEqual(after.content.issues(systemCtx(after, p2, after.dataset(p2, 'production'), 'test')).documents, [], 'the restore stored no false errors')
  })

  test('2026-12-02: local commands that write content run next to a server, which serves their result', async () => {
    const { dataopsCli } = await import('../sdk/cli/dataops.ts')
    const { acquireLease, releaseLease, holderId } = await import('../src/store/leases.ts')
    const dir = mk('cli-running')
    const server = hostedApp(dir)
    const { project } = await seedProject(server)
    const ds = server.dataset(server.project(project.id), 'production')
    const snap = await dataops(server).snapshots.create(project.id)
    const before = server.store.load(ds).get('post-1')!
    // The server changes the document after the snapshot; its mirror holds the change.
    replaceDataset(server, server.project(project.id), ds, [...server.store.load(ds).values()].map((d) => (d._id === 'post-1' ? { ...d, title: 'Changed on the server' } : d)) as never, { author: 'test', kind: 'import' })
    assert.equal(server.store.load(ds).get('post-1')!.title, 'Changed on the server')
    const prev = process.env.SEPARE_DATA_DIR
    const log = console.log, err = console.error
    console.log = () => {}
    console.error = () => {}
    // A running server holds the release scheduler's lease (a live holder: this process).
    const holder = holderId('release-test')
    assert.ok(acquireLease(server.admin.db, 'releases', holder, 60_000))
    try {
      process.env.SEPARE_DATA_DIR = dir
      assert.equal(await dataopsCli('backup', ['restore', snap.id, '--project', project.id, '--ids', 'post-1', '--yes']), 0)
    } finally {
      releaseLease(server.admin.db, 'releases', holder)
      console.log = log; console.error = err
      if (prev === undefined) delete process.env.SEPARE_DATA_DIR; else process.env.SEPARE_DATA_DIR = prev
    }
    // The CLI wrote through its own connection; the server sees the restored version from its next event-loop turn on.
    await new Promise((r) => setImmediate(r))
    assert.equal(server.store.load(ds).get('post-1')!.title, before.title)
  })

  test('TES-541: a local promotion of more than 500 documents returns when their validation is complete', async () => {
    const { dataopsCli } = await import('../sdk/cli/dataops.ts')
    const dir = mk('cli-validate')
    const seeded = hostedApp(dir)
    const { project } = await seedProject(seeded)
    // 700 authors in staging, every second one without its required name.
    const posts = Array.from({ length: 700 }, (_, i) => ({ _id: `bulk-${i}`, _type: 'author', ...(i % 2 ? { name: `Author ${i}` } : {}) }))
    replaceDataset(seeded, seeded.project(project.id), seeded.dataset(seeded.project(project.id), 'staging'), posts as never, { author: 'test', kind: 'import' })
    const prev = process.env.SEPARE_DATA_DIR
    const log = console.log
    console.log = () => {}
    try {
      process.env.SEPARE_DATA_DIR = dir
      assert.equal(await dataopsCli('dataset', ['promote', '--project', project.id, '--from', 'staging', '--to', 'production']), 0)
    } finally {
      console.log = log
      if (prev === undefined) delete process.env.SEPARE_DATA_DIR; else process.env.SEPARE_DATA_DIR = prev
    }
    // Read at once by another process: the results are stored (the CLI exits right after it returns).
    const reader = hostedApp(dir)
    const p = reader.project(project.id)
    const bad = reader.content.issues(systemCtx(reader, p, reader.dataset(p, 'production'), 'test')).documents.map((d) => d.id).filter((id) => id.startsWith('bulk-'))
    assert.equal(bad.length, 350)
  })

  test('TES-467: destructive commands need --yes without a terminal, ask on one, and change nothing when declined', async () => {
    const { dataopsCli } = await import('../sdk/cli/dataops.ts')
    const { setConfirmIo } = await import('../sdk/cli/confirm.ts')
    const dir = mk('cli-confirm')
    const seeded = hostedApp(dir)
    const { project } = await seedProject(seeded)
    const prev = process.env.SEPARE_DATA_DIR
    const log = console.log, err = console.error
    const out: string[] = []
    const questions: string[] = []
    console.log = (...a: unknown[]) => { out.push(a.join(' ')) }
    console.error = (...a: unknown[]) => { out.push(a.join(' ')) }
    const terminal = (answer: string) => setConfirmIo({ tty: true, ask: async (q) => { questions.push(q); return answer } })
    const snapshots = async () => { out.length = 0; await dataopsCli('backup', ['list', '--project', project.id, '--json']); return JSON.parse(out.filter((l) => l.startsWith('[')).pop()!) as { id: string }[] }
    try {
      process.env.SEPARE_DATA_DIR = dir
      const work = mk('cli-confirm-out')
      assert.equal(await dataopsCli('backup', ['create', '--project', project.id]), 0)
      assert.equal(await dataopsCli('dataset', ['export', '--project', project.id, '--dataset', 'production', '--out', join(work, 'p.tar.gz')]), 0)
      const [snap] = await snapshots()
      // No terminal (cron, CI, an agent) and no --yes: exit 1 with the hint, nothing deleted, nothing asked.
      setConfirmIo({ tty: false, ask: async () => { throw new Error('never asked') } })
      const cases: [string, () => Promise<number>][] = [
        ['backup delete', () => dataopsCli('backup', ['delete', snap.id, '--project', project.id])],
        ['backup prune', () => dataopsCli('backup', ['prune', '--project', project.id, '--keep-last', '0'])],
        ['dataset import --conflict overwrite', () => dataopsCli('dataset', ['import', join(work, 'p.tar.gz'), '--project', project.id, '--dataset', 'staging', '--source-dataset', 'staging', '--conflict', 'overwrite'])],
        ['dataset promote --delete-missing', () => dataopsCli('dataset', ['promote', '--project', project.id, '--from', 'staging', '--to', 'production', '--delete-missing'])],
        ['backup restore', () => dataopsCli('backup', ['restore', snap.id, '--project', project.id])],
      ]
      for (const [name, run] of cases) {
        out.length = 0
        assert.equal(await run(), 1, name)
        assert.match(flat(out.join('\n')), /needs confirmation[\s\S]*Next: Add --yes/, name)
      }
      assert.equal((await snapshots()).length, 1, 'the snapshot is still there')
      // Dry runs never ask.
      assert.equal(await dataopsCli('dataset', ['promote', '--project', project.id, '--from', 'staging', '--to', 'production', '--delete-missing', '--dry-run']), 0)
      // On a terminal: the question names what goes; "no" changes nothing and exits 1, "yes" goes ahead.
      terminal('n')
      out.length = 0
      assert.equal(await dataopsCli('backup', ['delete', snap.id, '--project', project.id]), 1)
      assert.match(questions.at(-1)!, new RegExp(`snapshot ${snap.id} on target local.*\\[y/N\\]`))
      assert.ok(out.includes('Cancelled; nothing was changed.'))
      assert.equal((await snapshots()).length, 1)
      terminal('y')
      assert.equal(await dataopsCli('backup', ['delete', snap.id, '--project', project.id]), 0)
      assert.equal((await snapshots()).length, 0)
      // --json never asks, even on a terminal: machine output needs --yes.
      assert.equal(await dataopsCli('backup', ['create', '--project', project.id]), 0)
      const [again] = await snapshots()
      assert.equal(await dataopsCli('backup', ['delete', again.id, '--project', project.id, '--json']), 1)
      // --yes without a terminal: done.
      setConfirmIo({ tty: false, ask: async () => { throw new Error('never asked') } })
      assert.equal(await dataopsCli('backup', ['delete', again.id, '--project', project.id, '--yes']), 0)
      assert.equal(await dataopsCli('backup', ['prune', '--project', project.id, '--yes']), 0)
    } finally {
      setConfirmIo(null)
      console.log = log; console.error = err
      if (prev === undefined) delete process.env.SEPARE_DATA_DIR; else process.env.SEPARE_DATA_DIR = prev
    }
  })
})

// keep imports used (helpers referenced in some environments only)
void relative; void sep; void statSync; void captureProject; void replaceDataset
