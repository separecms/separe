// TES-706: a server backup of an S3 install whose bucket is on the same server (the installer's `--with storage`)
// must not leave the media without a second copy. The endpoint detection, the `auto` default (a full copy for a
// local bucket, a list for a remote one; an explicit setting wins), the warnings of the status (Studio, MCP, HTTP)
// and of `separe doctor`, and the restore plan of a list-only archive.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-server-backups-0123456789'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { isLocalEndpoint, s3MediaInUse, mediaCopyWarning } from '../src/backups/media-copy.ts'
import { serverBackups, normalizeSettings } from '../src/backups/service.ts'
import { restorePlan } from '../src/backups/restore.ts'
import type { ServerManifest } from '../src/backups/archive.ts'
import { S3BlobStorage } from '../src/media/s3-blobs.ts'
import { readTarToMap } from '../src/dataops/tar.ts'
import { loadConfig } from '../src/config.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import { tmp, hostedApp } from './dataops-helpers.ts'

const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

test('isLocalEndpoint: loopback, private, link-local and single-label hosts are local; public names and AWS are not', () => {
  for (const e of ['http://s3:9000', 'http://rustfs:9000', 'http://minio', 'http://localhost:9000', 'http://minio.localhost', 'http://host.docker.internal:9000',
    'http://127.0.0.1:9000', 'http://10.0.0.5:9000', 'http://192.168.1.20', 'http://172.18.0.3:9000', 'http://169.254.10.1', 'http://[::1]:9000', 'http://[fd12::5]:9000', 'http://[fe80::1]', 'http://s3.:9000']) {
    assert.equal(isLocalEndpoint(e), true, e)
  }
  for (const e of [undefined, null, '', 'https://fsn1.your-objectstorage.com', 'https://acct.r2.cloudflarestorage.com', 'https://s3.eu-west-1.amazonaws.com', 'http://8.8.8.8:9000', 'http://[2a01:4f8::1]', 'not a url']) {
    assert.equal(isLocalEndpoint(e), false, String(e))
  }
})

test('s3MediaInUse: auto copies for a local bucket and lists a remote one; an explicit choice wins', () => {
  assert.equal(s3MediaInUse('auto', 'http://s3:9000'), 'copy')
  assert.equal(s3MediaInUse(undefined, 'http://s3:9000'), 'copy', 'unset is auto')
  assert.equal(s3MediaInUse('auto', 'https://fsn1.your-objectstorage.com'), 'manifest')
  assert.equal(s3MediaInUse('auto', undefined), 'manifest', 'AWS')
  assert.equal(s3MediaInUse('manifest', 'http://s3:9000'), 'manifest')
  assert.equal(s3MediaInUse('copy', 'https://fsn1.your-objectstorage.com'), 'copy')
})

test('mediaCopyWarning: only a local bucket without a copy off the server warns, with a hint naming the fix', () => {
  const local = { endpoint: 'http://s3:9000' }
  const off = [{ enabled: true }]
  assert.equal(mediaCopyWarning({ s3: undefined, settings: {} }), null, 'media in the data directory')
  assert.equal(mediaCopyWarning({ s3: { endpoint: 'https://fsn1.your-objectstorage.com' }, settings: { s3Media: 'manifest' } }), null, 'a remote bucket is its own copy')
  const list = mediaCopyWarning({ s3: local, settings: { s3Media: 'manifest' } })!
  assert.equal(list.code, 'media_no_copy')
  assert.match(list.message, /s3:9000/)
  assert.match(list.hint, /s3Media: "auto" or "copy"/)
  assert.match(list.hint, /target off this server/)
  assert.equal(mediaCopyWarning({ s3: local, settings: { s3Media: 'manifest', targets: off } })!.code, 'media_no_copy', 'a target off the server holds only the list')
  assert.doesNotMatch(mediaCopyWarning({ s3: local, settings: { s3Media: 'manifest', targets: off } })!.hint, /target off this server/)
  const noMedia = mediaCopyWarning({ s3: local, settings: { media: false } })!
  assert.equal(noMedia.code, 'media_no_copy')
  assert.match(noMedia.hint, /media: true/)
  assert.equal(mediaCopyWarning({ s3: local, settings: {} })!.code, 'media_copy_same_disk', 'auto copies, but only onto the server disk')
  assert.equal(mediaCopyWarning({ s3: local, settings: { targets: [{ enabled: false }] } })!.code, 'media_copy_same_disk', 'a target that is off does not count')
  assert.equal(mediaCopyWarning({ s3: local, settings: { targets: off } }), null)
  assert.equal(mediaCopyWarning({ s3: local, settings: { s3Media: 'copy', targets: off } }), null)
})

test('settings: s3Media defaults to auto and accepts auto, manifest and copy', () => {
  assert.equal(normalizeSettings({}).s3Media, 'auto')
  assert.equal(normalizeSettings({}, { s3Media: 'manifest' }).s3Media, 'manifest')
  assert.equal(normalizeSettings({ s3Media: 'copy' }, { s3Media: 'auto' }).s3Media, 'auto')
  assert.throws(() => normalizeSettings({}, { s3Media: 'mirror' }), (e: any) => e.code === 'invalid_backup_settings' && /auto/.test(e.message) && !!e.hint)
})

/** An app whose media are in a (fake) S3 bucket at `endpoint`: list and localPath answer from a local file, nothing goes over the network. */
function s3App(endpoint: string) {
  const dir = mk('bk-s3')
  const app = hostedApp(dir)
  const blobs = new S3BlobStorage({ endpoint, bucket: 'separe', accessKeyId: 'test-access', secretAccessKey: 'test-secret-value' }, join(dir, 's3-cache'))
  const file = join(dir, 'object.png')
  writeFileSync(file, 'image bytes')
  blobs.list = async () => [{ key: 'p1/images/a.png', size: 11 }]
  blobs.localPath = async () => file
  app.blobs = blobs
  return app
}

test('server backup of a bucket on this server: auto puts the files in the archive; an explicit list wins and warns (status and doctor)', async () => {
  const out = mk('bk-s3-out')
  process.env.SEPARE_BACKUP_DIR = out
  try {
    const app = s3App('http://s3:9000')
    const svc = serverBackups(app)
    let view = svc.view()
    assert.deepEqual([view.settings.s3Media, view.environment.s3Local, view.environment.s3MediaInUse], ['auto', true, 'copy'])
    // A full copy only on the server disk: the existing same_disk warning says it; no second warning for the same thing.
    assert.ok(view.warnings.some((w) => w.code === 'same_disk'))
    assert.ok(!view.warnings.some((w) => w.code.startsWith('media_')), JSON.stringify(view.warnings))
    const r = await (await svc.run({ source: 'manual' })).done
    assert.equal(r.status, 'ok')
    const a = svc.archives()[0]
    const names = [...(await readTarToMap(Readable.from([readFileSync(join(out, 'server', a.file))]))).keys()]
    assert.ok(names.some((n) => n.startsWith('media/s3/p1/images/a.png')), names.join(', '))
    assert.equal((svc.runs.lastServer('ok')!.details.mediaInfo as ServerManifest['media']).s3, 'copy')
    // Doctor: the full copy is only on the server disk.
    let check = (await runDoctor({ app, offline: true, only: ['server_backups'] })).checks[0]
    assert.equal(check.status, 'warn', check.message)
    assert.match(check.message, /server disk, next to their S3 bucket/)
    assert.match(check.hint!, /target off this server/)
    // The admin chooses a list: it is kept, and both the status and doctor say the files have no second copy.
    svc.updateSettings({ s3Media: 'manifest' })
    view = svc.view()
    assert.equal(view.environment.s3MediaInUse, 'manifest')
    const w = view.warnings.find((x) => x.code === 'media_no_copy')
    assert.ok(w && w.hint, JSON.stringify(view.warnings))
    await (await svc.run({ source: 'manual' })).done
    const b = svc.archives()[0]
    const names2 = [...(await readTarToMap(Readable.from([readFileSync(join(out, 'server', b.file))]))).keys()]
    assert.ok(names2.some((n) => n.startsWith('media/s3-manifest.json')) && !names2.some((n) => n.startsWith('media/s3/')), names2.join(', '))
    check = (await runDoctor({ app, offline: true, only: ['server_backups'] })).checks[0]
    assert.equal(check.status, 'warn')
    assert.match(check.message, /list them only/)
    assert.match(check.hint!, /s3Media/)
    assert.equal(check.details?.media, 'media_no_copy')
  } finally { delete process.env.SEPARE_BACKUP_DIR }
})

test('server backup of a remote bucket: auto keeps the list and nothing warns about media', async () => {
  const out = mk('bk-s3-remote-out')
  process.env.SEPARE_BACKUP_DIR = out
  try {
    const app = s3App('https://fsn1.your-objectstorage.com')
    const svc = serverBackups(app)
    const view = svc.view()
    assert.deepEqual([view.environment.s3Local, view.environment.s3MediaInUse], [false, 'manifest'])
    assert.ok(!view.warnings.some((w) => w.code.startsWith('media_')))
    await (await svc.run({ source: 'manual' })).done
    assert.equal((svc.runs.lastServer('ok')!.details.mediaInfo as ServerManifest['media']).s3, 'manifest')
    const check = (await runDoctor({ app, offline: true, only: ['server_backups'] })).checks[0]
    assert.equal(check.status, 'ok', check.message)
  } finally { delete process.env.SEPARE_BACKUP_DIR }
})

test('restore of a list-only archive says plainly that the files are not in it', () => {
  const config = loadConfig({ dataDir: mk('bk-plan') })
  const m = { media: { included: true, storage: 's3', s3: 'manifest', files: 12, bytes: 1 }, secretKey: true } as unknown as ServerManifest
  const { plan, warnings } = restorePlan(config, m, ['db/separe.db', 'media/s3-manifest.json'])
  const item = plan.find((p) => p.action === 'check')!
  assert.match(item.detail!, /media files are not in this archive/)
  assert.ok(warnings.some((w) => /media files are not in this archive/.test(w) && /12 S3 object/.test(w)), warnings.join('\n'))
})
