// TES-442, TES-531: the backup targets against real servers. Skipped unless SEPARE_LIVE_TARGETS=1; `npm test` stays
// offline. `scripts/live-targets.sh` starts the servers in throwaway Docker containers (pinned images, ports on
// 127.0.0.1 only), runs this file and removes the containers again:
//
//   SFTP   atmoz/sftp                    127.0.0.1:2222   (also the server behind the rclone SFTP remote)
//   FTPS   delfer/alpine-ftp-server      127.0.0.1:2121   explicit TLS with a self-signed certificate
//   S3     chrislusf/seaweedfs (S3 API)  127.0.0.1:18333  SEPARE_LIVE_S3_ACCESS_KEY, SEPARE_LIVE_S3_SECRET_KEY, bucket separe-live
//   rclone a local remote and an SFTP remote from SEPARE_LIVE_RCLONE_CONFIG (rclone on the PATH)
//
// For each kind: the connection test (SFTP: confirm the host key first); project snapshots written, listed from the
// target (rescan), restored, and a retention policy applied (keep the last one, blobs pruned); server backups written,
// listed, verified (read back), restored into a fresh data directory from the target, and a retention policy applied;
// then the named errors (wrong password, wrong host key, untrusted certificate, closed port).
//
// TES-925: and the backups of an organization on SFTP, FTPS and S3, encrypted, with two projects on one target: the
// policy, scheduled and manual backups, the retention, a dataset restored, a new project from a snapshot (of a live, a
// deleted and a gone project), delete for good, and what stays afterwards: wrong credentials, a server that goes away
// in the middle of a delete (a proxy of this test in front of it cuts the connection), and the other project's files.
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { dataops } from '../src/dataops/service.ts'
import { serverBackups } from '../src/backups/service.ts'
import { restoreServer } from '../src/backups/restore.ts'
import { scanHostKey } from '../src/dataops/targets/ssh-hostkey.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { ORGANIZATION_SCHEDULE, organizationBackups } from '../src/backups/organization.ts'
import { keepKept, keptProjects } from '../src/backups/kept.ts'
import { deleteProject, purgeProject } from '../src/projects/trash.ts'
import { newProjectFromSnapshot, sourceProject, sourceSnapshots } from '../src/projects/from-snapshot.ts'
import { hostedApp, seedProject, docsOf, tmp } from './dataops-helpers.ts'

const LIVE = process.env.SEPARE_LIVE_TARGETS === '1'
process.env.SEPARE_SECRET_KEY ??= 'live-targets-test-key-0123456789'
process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1' // the servers listen on 127.0.0.1
const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

const pw = process.env.SEPARE_LIVE_PASSWORD ?? 'secret123'
const run = `r${Date.now().toString(36)}`
const rcloneConfig = process.env.SEPARE_LIVE_RCLONE_CONFIG
const rcloneLocal = process.env.SEPARE_LIVE_RCLONE_LOCAL
const s3 = process.env.SEPARE_LIVE_S3_ACCESS_KEY ? { endpoint: process.env.SEPARE_LIVE_S3_ENDPOINT ?? 'http://127.0.0.1:18333', region: 'us-east-1', bucket: 'separe-live', forcePathStyle: true,
  accessKeyId: process.env.SEPARE_LIVE_S3_ACCESS_KEY, secretAccessKey: process.env.SEPARE_LIVE_S3_SECRET_KEY } : null
/** [label, kind, project target config, server target config] */
const KINDS: [string, string, Record<string, unknown>, Record<string, unknown>][] = [
  ['sftp', 'sftp', { host: '127.0.0.1', port: 2222, user: 'bk', password: pw, path: `backups/${run}` }, { host: '127.0.0.1', port: 2222, user: 'bk', password: pw, path: `backups/${run}-server` }],
  ['ftp', 'ftp', { host: '127.0.0.1', port: 2121, user: 'bk', password: pw, tls: 'explicit', selfSigned: true, path: run }, { host: '127.0.0.1', port: 2121, user: 'bk', password: pw, tls: 'explicit', selfSigned: true, path: `${run}-server` }],
  ...(s3 ? [['s3', 's3', { ...s3, prefix: run }, { ...s3, prefix: `${run}-server` }] as [string, string, Record<string, unknown>, Record<string, unknown>]] : []),
  ...(rcloneConfig && rcloneLocal ? [
    ['rclone (local remote)', 'rclone', { remote: `t531local:${rcloneLocal}/${run}`, configFile: rcloneConfig }, { remote: `t531local:${rcloneLocal}/${run}-server`, configFile: rcloneConfig }],
    ['rclone (SFTP remote)', 'rclone', { remote: `t531sftp:backups/${run}-rc`, configFile: rcloneConfig }, { remote: `t531sftp:backups/${run}-rc-server`, configFile: rcloneConfig }],
  ] as [string, string, Record<string, unknown>, Record<string, unknown>][] : []),
]

describe('backup targets against real servers', { skip: !LIVE && 'set SEPARE_LIVE_TARGETS=1 (scripts/live-targets.sh)' }, () => {
  const app = LIVE ? hostedApp(mk('live')) : null!
  let pid = ''
  const ops = () => dataops(app)

  for (const [label, kind, config, serverConfig] of KINDS) {
    test(`${label}: test; snapshots write / list / restore / retention; server backups write / list / verify / restore / retention`, { timeout: 300_000 }, async () => {
      if (!pid) pid = (await seedProject(app)).project.id
      const t = ops().createTarget(pid, { name: `live-${label.replace(/[()]/g, '')}`, kind, encrypt: kind === 'ftp', config })
      let r = await ops().testTarget(pid, t.id)
      if (kind === 'sftp') {
        assert.equal(r.code, 'host_key_unconfirmed', r.message)
        const hostKey = (r.details as { hostKey: string }).hostKey
        ops().updateTarget(pid, t.id, { config: { hostKey } })
        r = await ops().testTarget(pid, t.id)
      }
      assert.equal(r.ok, true, `${r.message} ${r.hint ?? ''}`)
      // Project snapshots: two scheduled ones, listed from the target, the older restored, then keep the last one.
      const older = await ops().snapshots.create(pid, { target: t.id, label: `live ${label} 1`, kind: 'scheduled' })
      const newer = await ops().snapshots.create(pid, { target: t.id, label: `live ${label} 2`, kind: 'scheduled' })
      const listed = await ops().snapshots.list(pid, { target: t.id, rescan: true })
      assert.ok(listed.some((s) => s.id === older.id) && listed.some((s) => s.id === newer.id), 'listed from the target')
      const before = docsOf(app, pid, 'production').map((d) => d._id).sort()
      await ops().restore(pid, older.id, { target: t.id, author: 'live' })
      assert.deepEqual(docsOf(app, pid, 'production').map((d) => d._id).sort(), before)
      const kept = await ops().snapshots.enforceRetention(pid, t.id, { keepLast: 1 })
      assert.deepEqual(kept.deleted, [older.id])
      const after = await ops().snapshots.list(pid, { target: t.id, rescan: true })
      assert.ok(!after.some((s) => s.id === older.id) && after.some((s) => s.id === newer.id), `retention removed ${older.id} from the target`)
      await ops().restore(pid, newer.id, { target: t.id, author: 'live' }) // what is left still restores (no blob it needs was pruned)

      // Server backups: two archives on this target only, listed, verified, restored from the target, then keep the last one.
      process.env.SEPARE_BACKUP_DIR ??= mk('live-backupdir')
      const svc = serverBackups(app)
      const st = svc.createTarget({ name: `srv-${label.replace(/[()]/g, '')}`, kind, config: serverConfig })
      if (kind === 'sftp') svc.updateTarget(st.id, { config: { hostKey: ops().listTargets(pid).find((x) => x.id === t.id)!.config.hostKey as string } })
      assert.equal((await svc.testTarget(st.id)).ok, true)
      const prev = svc.settings().retention
      svc.updateSettings({ localEnabled: false, media: false } as never)
      for (const o of svc.publicTargets()) if (o.id !== st.id && o.id !== 'local') svc.updateTarget(o.id, { enabled: false })
      try {
        const first = await (await svc.run({ source: 'manual' })).done
        assert.equal(first.status, 'ok', first.error ?? '')
        const second = await (await svc.run({ source: 'manual' })).done
        assert.equal(second.status, 'ok', second.error ?? '')
        const firstFile = String(svc.archiveRun(first.id).details.file), secondFile = String(svc.archiveRun(second.id).details.file)
        const ids = svc.archives().map((a) => a.id)
        assert.ok(ids.includes(first.id) && ids.includes(second.id), 'both archives are listed')
        const v = await svc.verify(second.id)
        assert.equal(v.ok, true, v.problems.join('; '))
        // Restore from the target into a fresh data directory (a server that is not running on its port).
        const copy = await svc.localCopy(svc.archiveRun(second.id), mk('live-download'))
        assert.equal(copy.target, st.id, 'read from the target, not a local copy')
        const fresh = mk('live-restored')
        const restored = await restoreServer(loadConfig({ dataDir: fresh, port: 47_931 }), copy.file, { passphrase: svc.passphrase() ?? undefined })
        assert.ok(restored, 'restored')
        const back = new App(loadConfig({ dataDir: fresh, port: 47_931 }))
        assert.ok(back.admin.project(pid), 'the restored server has the project')
        // Retention: keep the last one; the older archive leaves the target.
        svc.updateSettings({ retention: { keepLast: 1 } } as never)
        const pruned = await svc.prune()
        assert.ok(pruned.removed >= 1, JSON.stringify(pruned))
        const onTarget = async () => (await svc.openTarget(svc.settings().targets.find((x) => x.id === st.id)!).list('')).map((i) => i.key)
        const keys = await onTarget()
        assert.ok(!keys.some((k) => k.endsWith(firstFile)), `the pruned archive left the target: ${keys.join(', ')}`)
        assert.ok(keys.some((k) => k.endsWith(secondFile)), 'the kept archive stays')
        await svc.delete(second.id)
      } finally {
        svc.updateSettings({ localEnabled: true, retention: prev } as never)
        svc.updateTarget(st.id, { enabled: false })
      }
      // Named errors
      if (kind === 'sftp' || kind === 'ftp') {
        ops().updateTarget(pid, t.id, { config: { password: 'wrong-password' } })
        const bad = await ops().testTarget(pid, t.id)
        assert.equal(bad.code, 'target_auth_failed', `${kind}: ${bad.message}`)
        assert.ok(bad.hint)
      }
      if (kind === 's3') {
        ops().updateTarget(pid, t.id, { config: { secretAccessKey: 'wrong-secret-key' } })
        const bad = await ops().testTarget(pid, t.id)
        assert.equal(bad.ok, false, 'a wrong secret key fails the test')
      }
    })
  }

  test('sftp: key sign-in (OpenSSH key, no passphrase), a changed host key, a closed port', { timeout: 120_000 }, async () => {
    if (!pid) pid = (await seedProject(app)).project.id
    const keyFile = process.env.SEPARE_LIVE_SSH_KEY
    const base = ops().listTargets(pid).find((x) => x.name === 'live-sftp')
    const hostKey = (base?.config.hostKey as string | undefined) ?? await scanHostKey('127.0.0.1', 2222).then((k) => `${k.type} ${k.key}`)
    if (keyFile) {
      const k = ops().createTarget(pid, { name: 'live-sftp-key', kind: 'sftp', config: { host: '127.0.0.1', port: 2222, user: 'bk', auth: 'key', privateKey: readFileSync(keyFile, 'utf8'), hostKey, path: `backups/${run}-key` } })
      const r = await ops().testTarget(pid, k.id)
      assert.equal(r.ok, true, `${r.message} ${r.hint ?? ''}`)
    }
    // An encrypted key in PEM format with its passphrase (ssh-keygen -t rsa -m PEM -N <passphrase>).
    const pemFile = process.env.SEPARE_LIVE_SSH_PEM_KEY
    if (pemFile) {
      const k = ops().createTarget(pid, { name: 'live-sftp-pem', kind: 'sftp', config: { host: '127.0.0.1', port: 2222, user: 'bk', auth: 'key', privateKey: readFileSync(pemFile, 'utf8'), keyPassphrase: process.env.SEPARE_LIVE_SSH_PEM_PASSPHRASE ?? '', hostKey, path: `backups/${run}-pem` } })
      const r = await ops().testTarget(pid, k.id)
      assert.equal(r.ok, true, `${r.message} ${r.hint ?? ''}`)
    }
    const wrongKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl'
    const mm = ops().createTarget(pid, { name: 'live-sftp-mm', kind: 'sftp', config: { host: '127.0.0.1', port: 2222, user: 'bk', password: pw, hostKey: wrongKey, path: 'backups' } })
    const r = await ops().testTarget(pid, mm.id)
    assert.equal(r.code, 'host_key_mismatch', r.message)
    const closed = ops().createTarget(pid, { name: 'live-sftp-closed', kind: 'sftp', config: { host: '127.0.0.1', port: 2299, user: 'bk', password: pw, path: 'backups' } })
    assert.equal((await ops().testTarget(pid, closed.id)).code, 'target_connection_refused')
  })

  test('ftp: an untrusted certificate is named; plain FTP against a TLS-only server is named', { timeout: 60_000 }, async () => {
    if (!pid) pid = (await seedProject(app)).project.id
    const strict = ops().createTarget(pid, { name: 'live-ftp-strict', kind: 'ftp', config: { host: '127.0.0.1', port: 2121, user: 'bk', password: pw, tls: 'explicit', path: run } })
    const r = await ops().testTarget(pid, strict.id)
    assert.equal(r.code, 'target_tls_error', r.message)
    const plain = ops().createTarget(pid, { name: 'live-ftp-plain', kind: 'ftp', config: { host: '127.0.0.1', port: 2121, user: 'bk', password: pw, tls: 'none', path: run } })
    assert.equal((await ops().testTarget(pid, plain.id)).code, 'target_tls_error')
  })
})

/** A TCP proxy in front of a server: down() cuts every connection and refuses new ones, as a server that goes away. */
async function proxy(to: number) {
  const open = new Set<Socket>()
  const server = createServer((a) => {
    const b = connect(to, '127.0.0.1')
    for (const x of [a, b]) { open.add(x); x.on('error', () => {}); x.on('close', () => { open.delete(x); a.destroy(); b.destroy() }) }
    a.pipe(b); b.pipe(a)
  })
  const listen = (port: number) => new Promise<void>((done) => server.listen(port, '127.0.0.1', done))
  await listen(0)
  const { port } = server.address() as AddressInfo
  return { port, up: () => listen(port), down: () => new Promise<void>((done) => { server.close(() => done()); for (const s of open) s.destroy() }) }
}

describe('the backups of an organization on real servers', { skip: !LIVE && 'set SEPARE_LIVE_TARGETS=1 (scripts/live-targets.sh)' }, () => {
  const real: [string, number, (port: number) => Record<string, unknown>, Record<string, unknown>][] = [
    ['sftp', 2222, (port) => ({ host: '127.0.0.1', port, user: 'bk', password: pw, path: `backups/${run}-org` }), { password: 'wrong-password' }],
    ['ftp', 2121, () => ({ host: '127.0.0.1', port: 2121, user: 'bk', password: pw, tls: 'explicit', selfSigned: true, path: `${run}-org` }), { password: 'wrong-password' }], // no proxy: its data connections have ports of their own
    ...(s3 ? [['s3', 18333, (port) => ({ ...s3, endpoint: `http://127.0.0.1:${port}`, prefix: `${run}-org` }), { secretAccessKey: 'wrong-secret-key' }] as (typeof real)[number]] : []),
  ]
  for (const [kind, port, config, wrong] of real) {
    test(`${kind}: policy, backups, retention, restores, delete for good, what stays`, { timeout: 600_000 }, async () => {
      const app = hostedApp(mk(`live-org-${kind}`))
      const { dataops: ops, policies } = { dataops: dataops(app), policies: organizationBackups(app) }
      const { snapshots } = ops
      const shop = (await seedProject(app, { name: 'Shop' })).project, blog = (await seedProject(app, { name: 'Blog' })).project
      const org = shop.organizationId
      assert.equal(blog.organizationId, org)
      const by = { organizationId: org, instanceAdmin: false }, actor = { kind: 'system', id: 'live', label: 'live' } as const
      const line = await proxy(port)
      const quietly = async <T>(fn: () => Promise<T>) => { const { warn, error } = console; console.warn = console.error = () => {}; try { return await fn() } finally { console.warn = warn; console.error = error } }
      try {
        const t = policies.createTarget(org, { name: 'offsite', kind, encrypt: true, passphrase: 'a passphrase kept elsewhere', config: config(line.port) } as never, { instanceAdmin: true })
        const set = (c: Record<string, unknown>) => policies.updateTarget(org, t.id, { config: c } as never, { instanceAdmin: true })
        let tested = await ops.testOrganizationTarget(org, t.id)
        if (kind === 'sftp') { set({ hostKey: (tested.details as { hostKey: string }).hostKey }); tested = await ops.testOrganizationTarget(org, t.id) }
        assert.equal(tested.ok, true, `${tested.message} ${tested.hint ?? ''}`)
        policies.save(org, { enabled: true, cron: '0 3 * * *', targets: [t.id], retention: { keepLast: 2 } }, null)
        // The scheduler, then Run now twice: the retention keeps two of three.
        for (const s of policies.store.states()) policies.store.setNextRun(s.projectId, new Date(Date.now() - 1000).toISOString())
        await ops.tick()
        for (const p of [shop, blog]) assert.deepEqual([policies.store.state(p.id)?.lastStatus, policies.store.state(p.id)?.lastError], ['ok', null])
        const [first] = await snapshots.list(shop.id, { target: t.id })
        assert.equal(first.scheduleId, ORGANIZATION_SCHEDULE)
        for (let i = 0; i < 2; i++) assert.equal((await policies.run(shop.id, snapshots))?.lastStatus, 'ok')
        const own = await snapshots.list(shop.id, { target: t.id, rescan: true })
        assert.equal(own.length, 2)
        assert.ok(!own.some((s) => s.id === first.id), 'the oldest left the target')
        const filesOf = async (id: string) => (await snapshots.part(snapshots.targetRecord(blog.id, t.id), id).list('')).map((i) => `${i.key} ${i.size}`).sort()
        const neighbour = await filesOf(blog.id)
        assert.ok(neighbour.some((f) => f.includes('manifest.json')) && neighbour.some((f) => f.startsWith('blobs/')))

        // A dataset restored; a new project from a snapshot of the live one, of the one in the trash, and of the one that is gone.
        const ids = (id: string) => docsOf(app, id, 'production').map((d) => d._id).sort()
        const was = ids(shop.id)
        await ops.restore(shop.id, own[0].id, { target: t.id, datasets: ['production'], author: 'live' })
        assert.deepEqual(ids(shop.id), was)
        const copy = async () => {
          const r = await newProjectFromSnapshot(app, by, { projectId: shop.id, snapshotId: own[0].id, target: t.id, owner: null, author: 'live', actor })
          assert.deepEqual([ids(r.project!.id), r.filesMissing], [was, 0])
          policies.save(org, { leftOut: [...policies.store.policy(org)!.leftOut, { projectId: r.project!.id, reason: 'a copy' }] }, null)
          return r.source.state
        }
        assert.equal(await copy(), 'live')
        await deleteProject(app, shop.id, { userId: null, actor })
        assert.equal(await copy(), 'deleted')
        await purgeProject(app, shop.id, { actor })
        // On the target; the safety snapshot of the restore above is on the server disk and has no date.
        const project = () => keptProjects(app, org).find((p) => p.projectId === shop.id)
        const kept = () => project()?.targets.find((x) => x.targetId === t.id)
        assert.deepEqual([kept()!.snapshots.length, kept()!.state, project()!.withoutDate], [2, 'ok', 1])
        assert.ok(kept()!.bytes > 0)
        assert.equal((await sourceSnapshots(app, by, await sourceProject(app, by, shop.id))).snapshots.length, 3)
        assert.equal(await copy(), 'gone')

        // Due, and the credentials do not work: nothing is lost, and the reason shows.
        const due = Date.parse(project()!.lastAt!) + 1000
        set(wrong)
        const refused = await quietly(() => keepKept(app, due))
        assert.deepEqual([refused.deleted, refused.failed, kept()!.snapshots.length, kept()!.state], [0, [shop.id], 2, 'failing'])
        assert.ok(kept()!.error)
        set(Object.fromEntries(Object.keys(wrong).map((k) => [k, config(line.port)[k]])))
        // The server goes away after the first file.
        if (kind !== 'ftp') {
          const part = snapshots.part.bind(snapshots)
          let cut = false
          snapshots.part = ((rec: never, id: never) => { const x = part(rec, id), del = x.delete.bind(x); x.delete = async (k: string) => { await del(k); if (!cut) { cut = true; await line.down() } }; return x }) as never
          const broken = await quietly(() => keepKept(app, due))
          snapshots.part = part
          assert.deepEqual([cut, broken.deleted, kept()!.snapshots.length, kept()!.state], [true, 0, 2, 'failing'])
          assert.equal((await policies.run(blog.id, snapshots))?.lastStatus, 'error', 'a backup says so too')
          await line.up()
        }
        assert.deepEqual([(await keepKept(app, due)).deleted, kept()], [2, undefined])
        assert.deepEqual(await filesOf(shop.id), [], 'nothing of it is left on the server')
        assert.deepEqual(await filesOf(blog.id), neighbour, 'the other project keeps every file')
        await ops.restore(blog.id, (await snapshots.list(blog.id, { target: t.id }))[0].id, { target: t.id, author: 'live' })

        // Delete for good with the snapshots, asked for by a person.
        assert.equal((await policies.run(blog.id, snapshots))?.lastStatus, 'ok')
        await deleteProject(app, blog.id, { userId: null, actor })
        await purgeProject(app, blog.id, { actor, snapshots: true })
        assert.deepEqual([await snapshots.part(snapshots.targetRecord((await seedProject(app, { name: 'Other' })).project.id, t.id), blog.id).list(''), keptProjects(app, org).some((p) => p.projectId === blog.id)], [[], false])
      } finally { await line.down() }
    })
  }
})
