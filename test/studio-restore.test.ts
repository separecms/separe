// TES-441: Restore from the Studio. Supervisor detection; the version check (a newer archive is refused, an older one
// migrated); the whole flow in one process (review, password and typed confirmation, maintenance mode, the protected
// safety backup, the pending marker without the plain passphrase, the exit code, the restore applied at the next start,
// the archives registered again, confirm); "on the next start" and cancel; failures (a damaged archive, a start that
// fails on the restored files) put the previous files back; the denials (people only, password, confirmation); the
// MCP status tool; and a real restore through a child server process that exits and is started again.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-studio-restore-0123456789'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync, rmSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { VERSION } from '../src/version.ts'
import { serverBackups } from '../src/backups/service.ts'
import { ArchiveWriter } from '../src/backups/archive.ts'
import { checkCompatibility, restoreServer } from '../src/backups/restore.ts'
import { detectSupervisor, studioRestore, openAppWithRestore, applyPendingRestore, PENDING_FILE, RESTORE_EXIT_CODE } from '../src/backups/studio-restore.ts'
import { hashPassword } from '../src/auth/password.ts'
import { callApi } from '../src/mcp/dispatch.ts'
import { tmp } from './dataops-helpers.ts'
import { securityHarness } from './security-helpers.ts'
import { SQLITE_ONLY } from './engines.ts'

const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const SUPERVISED = () => ({ supervised: true, kind: 'docker' as const, source: 'env' as const, detail: 'test', restartCommand: 'docker compose restart separe' })

test('supervisor: SEPARE_SUPERVISED decides; systemd Restart= is read; a terminal or a bare container is not supervised', () => {
  const none = () => ({ unit: null, restart: null })
  assert.equal(detectSupervisor({ SEPARE_SUPERVISED: 'docker' }, none).supervised, true)
  assert.equal(detectSupervisor({ SEPARE_SUPERVISED: 'docker' }, none).kind, 'docker')
  assert.equal(detectSupervisor({ SEPARE_SUPERVISED: '1', INVOCATION_ID: 'x' }, () => ({ unit: 'cms.service', restart: null })).restartCommand, 'sudo systemctl restart cms')
  assert.equal(detectSupervisor({ SEPARE_SUPERVISED: '0', INVOCATION_ID: 'x' }, () => ({ unit: 'separe.service', restart: 'always' })).supervised, false, '0 turns it off')
  assert.equal(detectSupervisor({ INVOCATION_ID: 'x' }, () => ({ unit: 'separe.service', restart: 'on-failure' })).supervised, true)
  assert.equal(detectSupervisor({ INVOCATION_ID: 'x' }, () => ({ unit: 'separe.service', restart: 'always' })).supervised, true)
  const no = detectSupervisor({ INVOCATION_ID: 'x' }, () => ({ unit: 'separe.service', restart: 'no' }))
  assert.equal(no.supervised, false)
  assert.match(no.detail, /Restart=no/)
  assert.equal(detectSupervisor({ INVOCATION_ID: 'x' }, () => ({ unit: 'separe.service', restart: 'on-abnormal' })).supervised, false, 'on-abnormal ignores exit codes')
  if (!existsSync('/.dockerenv') && !existsSync('/run/.containerenv')) {
    const term = detectSupervisor({}, none)
    assert.equal(term.supervised, false)
    assert.equal(term.restartCommand, null)
  }
})

test('compatibility: a newer archive is refused with a hint, an older one is migrated', () => {
  assert.deepEqual(checkCompatibility({ separeVersion: VERSION }), { migrate: false })
  assert.deepEqual(checkCompatibility({ separeVersion: '0.1.0' }), { migrate: true })
  assert.throws(() => checkCompatibility({ separeVersion: '99.0.0' }), (e: any) => e.code === 'backup_too_new' && /Upgrade/.test(e.hint))
})

test('restore refuses an archive from a newer Separe and changes nothing (CLI and Studio share the check)', async () => {
  const d = mk('rs-newer')
  const db = new DatabaseSync(join(d, 'src.db'))
  db.exec('CREATE TABLE projects (id TEXT)')
  db.close()
  const file = join(d, 'newer.tar')
  const w = new ArchiveWriter(file, { compression: 'gzip', tmpDir: join(d, 'tmp'), header: { id: 'bkr_new', createdAt: new Date().toISOString(), separeVersion: '99.0.0' } })
  await w.add({ name: 'db/separe.db', file: join(d, 'src.db') })
  await w.finish({ id: 'bkr_new', createdAt: new Date().toISOString(), finishedAt: new Date().toISOString(), separeVersion: '99.0.0', database: 'sqlite', media: { included: false, storage: 'local', s3: null, files: 0, bytes: 0 }, secretKey: false })
  const data = mk('rs-newer-data')
  writeFileSync(join(data, 'separe.db'), 'current')
  await assert.rejects(restoreServer(loadConfig({ dataDir: data, port: 1 }), file), (e: any) => e.code === 'backup_too_new')
  assert.equal(readFileSync(join(data, 'separe.db'), 'utf8'), 'current')
  assert.ok(!readdirSync(data).some((f) => f.startsWith('pre-restore-')), 'nothing moved aside')
})

async function harnessWithBackup(prefix: string) {
  const out = mk(`${prefix}-out`)
  process.env.SEPARE_BACKUP_DIR = out
  const h = await securityHarness()
  const svc = serverBackups(h.app)
  const archive = await (await svc.run({ source: 'manual', actor: 'test' })).done
  assert.equal(archive.status, 'ok', archive.error ?? '')
  // Changes after the backup: the restore takes them away.
  const later = await h.call('POST', '/v1/projects', { body: { name: 'Made after the backup' } })
  assert.equal(later.status, 201, later.text)
  return { h, svc, archive, out, laterId: later.json.project?.id ?? later.json.id }
}

// TES-469: the suite also runs on Postgres (SEPARE_DATABASE_URL); these tests read the SQLite file itself.
test('the flow: review, confirmation, maintenance, safety backup, exit 75; the next start restores, records and registers the archives', { skip: SQLITE_ONLY('the restore plan replaces separe.db') }, async () => {
  const { h, svc, archive, laterId } = await harnessWithBackup('rs-flow')
  try {
    const sr = studioRestore(h.app)
    sr.detect = SUPERVISED
    sr.restartDelayMs = 5
    let exitCode: number | null = null
    h.app.restartHandler = (code) => { exitCode = code }
    // Encrypt from now on: the safety backup is encrypted with the stored passphrase.
    assert.equal((await h.call('PATCH', '/v1/instance/backups/settings', { body: { encrypt: true, encryption: { passphrase: 'a long backup passphrase' }, currentPassword: 'owner-password-1' } })).status, 200) // TES-537: a step-up confirmation

    // Review: integrity, counts, compatibility, what is replaced.
    const review = await h.call('POST', `/v1/instance/backups/archives/${archive.id}/restore/review`, { body: {} })
    assert.equal(review.status, 200, review.text)
    assert.equal(review.json.ok, true)
    assert.equal(review.json.integrity.ok, true)
    assert.equal(review.json.compatibility.ok, true)
    assert.equal(review.json.compatibility.migrate, false)
    assert.equal(review.json.counts.archive.projects, 1)
    assert.equal(review.json.counts.current.projects, 2)
    assert.ok(review.json.plan.some((p: any) => p.path.endsWith('separe.db') && p.action === 'replace'))
    assert.equal(review.json.confirmText, 'cms.test')
    assert.equal(review.json.supervisor.canRestart, true)
    assert.equal(review.json.safetyBackup.encrypted, true)

    // Start: the typed confirmation and the step-up confirmation (TES-537: this session signed in more than 10 minutes ago).
    h.app.admin.db.prepare('UPDATE sessions SET created_at = ?').run(new Date(Date.now() - 11 * 60e3).toISOString())
    const go = (body: object) => h.call('POST', `/v1/instance/backups/archives/${archive.id}/restore`, { body })
    const noConfirm = await go({ currentPassword: 'owner-password-1' })
    assert.equal(noConfirm.status, 400)
    assert.equal(noConfirm.json.error.code, 'confirmation_required')
    assert.equal(noConfirm.json.error.details.expected, 'cms.test')
    assert.equal((await go({ currentPassword: 'owner-password-1', confirm: 'other.test' })).json.error.code, 'confirmation_required')
    assert.equal((await go({ confirm: 'cms.test' })).json.error.code, 'reauth_required')
    const wrong = await go({ confirm: 'cms.test', currentPassword: 'wrong' })
    assert.equal(wrong.status, 403)
    assert.equal(wrong.json.error.code, 'invalid_credentials')
    assert.equal(h.app.maintenance, null, 'nothing started')
    const started = await go({ confirm: ' CMS.test ', currentPassword: 'owner-password-1', mode: 'restart' })
    assert.equal(started.status, 202, started.text)
    assert.equal(started.json.job.phase, 'verifying')
    await sr.done
    const st = sr.status()
    assert.equal(st.job?.phase, 'restarting', JSON.stringify(st.job))
    await sleep(30)
    assert.equal(exitCode, RESTORE_EXIT_CODE)

    // Maintenance mode: 503 with Retry-After; /healthz, sign-in and the restore status still answer.
    const blocked = await h.call('GET', `/v1/projects/${h.pid}`)
    assert.equal(blocked.status, 503)
    assert.equal(blocked.json.error.code, 'maintenance')
    assert.ok(blocked.json.error.hint)
    assert.equal(blocked.headers.get('retry-after'), '30')
    const health = await h.call('GET', '/healthz', { anonymous: true })
    assert.equal(health.status, 200)
    assert.equal(health.json.maintenance.reason, 'restore')
    assert.equal((await h.call('GET', '/v1/instance/backups/restore')).status, 200)
    assert.equal((await h.call('GET', '/v1/auth/me')).status, 200)
    // Starting another one is refused while this one waits (maintenance blocks the route).
    assert.equal((await go({ confirm: 'cms.test', currentPassword: 'owner-password-1' })).json.error.code, 'maintenance')
    assert.throws(() => sr.start({ id: archive.id, user: h.app.admin.userByEmail('owner@sec.test')! }), (e: any) => e.code === 'restore_running')

    // The safety backup exists, is protected from retention, and the marker holds no plain passphrase.
    const safetyId = st.job!.safetyBackupId!
    const safety = svc.archives().find((a) => a.id === safetyId)!
    assert.ok(safety, 'the safety backup is listed')
    assert.equal(safety.protected?.reason, 'safety')
    assert.equal(safety.encrypted, true)
    svc.updateSettings({ retention: { keepLast: 1 } })
    await svc.prune()
    assert.ok(svc.archives().some((a) => a.id === safetyId), 'retention keeps the safety backup')
    assert.ok(svc.archives().some((a) => a.id === archive.id), 'and the archive being restored')
    const markerText = readFileSync(join(h.dir, PENDING_FILE), 'utf8')
    assert.ok(!markerText.includes('a long backup passphrase'))
    assert.match(JSON.parse(markerText).passphrase ?? 'enc:v1:', /^enc:v1:/)

    // The next start: apply before the stores open, then open, then record.
    const config = loadConfig({ dataDir: h.dir, publicUrl: 'http://cms.test' })
    const app2 = await openAppWithRestore(config, (c) => new App(c), { secretFromEnv: true, log: () => {} })
    assert.ok(!existsSync(join(h.dir, PENDING_FILE)), 'the marker is cleared')
    assert.ok(app2.admin.project(h.pid), 'the project from the backup is there')
    assert.equal(app2.admin.project(laterId), undefined, 'the project made after the backup is gone')
    assert.ok(readdirSync(h.dir).some((f) => f.startsWith('pre-restore-')), 'the previous files are kept')
    const sr2 = studioRestore(app2)
    const last = sr2.status().last!
    assert.equal(last.status, 'ok', last.error ?? '')
    assert.equal(last.safetyBackupId, safetyId)
    assert.equal(sr2.status().maintenance, null)
    const svc2 = serverBackups(app2)
    const arch2 = svc2.archives()
    assert.ok(arch2.some((a) => a.id === safetyId && a.protected?.reason === 'safety'), 'the restored database knows the safety backup')
    assert.ok(arch2.some((a) => a.id === archive.id), 'and the restored archive is listed as ok (its own row said "running")')
    svc2.runs.failInterrupted({ now: Date.now() + 10 * 60_000 }) // a later start: the restored archive's own run is not interrupted
    assert.equal(svc2.runs.get(archive.id)!.status, 'ok')
    assert.equal(svc2.view().failingStreak, 0)
    const actions = (app2.admin.db.prepare("SELECT action FROM audit_log WHERE action LIKE 'backups.server.restore.%'").all() as { action: string }[]).map((r) => r.action)
    assert.ok(actions.includes('backups.server.restore.finished'), actions.join(', '))
    // Confirm: the safety backup goes back under the retention.
    const conf = sr2.confirm(app2.admin.userByEmail('owner@sec.test')!)
    assert.ok(conf.last?.confirmedAt)
    assert.equal(svc2.archives().find((a) => a.id === safetyId)!.protected, null)
  } finally { delete process.env.SEPARE_BACKUP_DIR; h.cleanup() }
})

test('without a supervisor: restart is refused; "on the next start" waits in maintenance; cancel ends it', async () => {
  const { h, archive } = await harnessWithBackup('rs-next')
  try {
    const sr = studioRestore(h.app)
    sr.detect = () => ({ supervised: false, kind: null, source: 'none', detail: 'terminal', restartCommand: null })
    const go = (body: object) => h.call('POST', `/v1/instance/backups/archives/${archive.id}/restore`, { body: { confirm: 'cms.test', currentPassword: 'owner-password-1', ...body } })
    const refused = await go({ mode: 'restart' })
    assert.equal(refused.status, 409)
    assert.equal(refused.json.error.code, 'restart_unavailable')
    assert.ok(refused.json.error.hint.includes('SEPARE_SUPERVISED'))
    const ok = await go({})
    assert.equal(ok.status, 202, ok.text)
    assert.equal(ok.json.job.mode, 'next-start', 'the default without a supervisor')
    await sr.done
    assert.equal(sr.status().job?.phase, 'pending-restart')
    assert.ok(sr.status().pending)
    assert.ok(h.app.maintenance)
    assert.equal((await h.call('GET', `/v1/projects/${h.pid}`)).headers.get('retry-after'), '60')
    const cancel = await h.call('POST', '/v1/instance/backups/restore/cancel', { body: {} })
    assert.equal(cancel.status, 200, cancel.text)
    assert.equal(h.app.maintenance, null)
    assert.equal(cancel.json.pending, null)
    assert.ok(!existsSync(join(h.dir, PENDING_FILE)))
    assert.equal((await h.call('GET', `/v1/projects/${h.pid}`)).status, 200)
    assert.equal((await h.call('POST', '/v1/instance/backups/restore/cancel', { body: {} })).json.error.code, 'no_pending_restore')
  } finally { delete process.env.SEPARE_BACKUP_DIR; h.cleanup() }
})

test('denials: project admins, API tokens and agents (MCP) cannot restore; agents read the status', async () => {
  const { h, archive } = await harnessWithBackup('rs-deny')
  try {
    const padmin = await h.member('padmin@sec.test', 'admin')
    const token = await h.token(['admin'])
    const routes: [string, string, object][] = [
      ['POST', `/v1/instance/backups/archives/${archive.id}/restore/review`, {}],
      ['POST', `/v1/instance/backups/archives/${archive.id}/restore`, { confirm: 'cms.test', currentPassword: 'member-password-1' }],
      ['POST', '/v1/instance/backups/restore/cancel', {}],
      ['POST', '/v1/instance/backups/restore/confirm', {}],
      ['GET', '/v1/instance/backups/restore', {}],
    ]
    for (const [m, p, body] of routes) {
      for (const [who, opts] of [['project admin', { cookie: padmin.cookie, csrf: padmin.csrf }], ['token', { token }], ['anonymous', { anonymous: true }]] as const) {
        const r = await h.call(m, p, { ...opts, body: m === 'GET' ? undefined : body })
        assert.ok(r.status === 401 || r.status === 403, `${who} ${m} ${p}: ${r.status}`)
      }
    }
    // An instance admin's agent token: the status tool, no restore tool, and call_api cannot start one.
    const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'ops' } })).json.secret as string
    let id = 0
    const rpc = async (method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token: pat, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
    const tools = (await rpc('tools/list')).result.tools as { name: string; annotations: any }[]
    const status = tools.find((t) => t.name === 'get_server_backups')
    assert.ok(status, 'the status tool is listed')
    assert.equal(status!.annotations.readOnlyHint, true)
    assert.ok(!tools.some((t) => /restore_server|start_restore|server_restore$/.test(t.name)), 'no tool starts a restore')
    const read = await rpc('tools/call', { name: 'get_server_backups', arguments: { part: 'restore' } })
    const body = JSON.parse(read.result.content[0].text)
    assert.equal(body.job, null)
    assert.equal(typeof body.supervisor.supervised, 'boolean')
    // call_api does not reach backup routes; any in-process dispatch (as an MCP tool would) is refused as not a person.
    const viaApi = await rpc('tools/call', { name: 'call_api', arguments: { project: h.pid, method: 'POST', path: `/v1/instance/backups/archives/${archive.id}/restore`, body: { confirm: 'cms.test' } } })
    assert.equal(viaApi.result.isError, true)
    const owner = h.app.admin.userByEmail('owner@sec.test')!
    for (const path of [`/v1/instance/backups/archives/${archive.id}/restore`, `/v1/instance/backups/archives/${archive.id}/restore/review`, '/v1/instance/backups/restore/cancel'])
      await assert.rejects(callApi(h.app, { kind: 'user', user: owner }, { method: 'POST', path, body: { confirm: 'cms.test', currentPassword: 'owner-password-1' } }), (e: any) => e.code === 'people_only' && !!e.hint, path)
    assert.equal(h.app.maintenance, null)
  } finally { delete process.env.SEPARE_BACKUP_DIR; h.cleanup() }
})

test('failures: a damaged archive at the next start changes nothing; a start that fails on the restored files puts the previous ones back', async () => {
  const { h, archive, laterId } = await harnessWithBackup('rs-fail')
  try {
    const sr = studioRestore(h.app)
    sr.detect = SUPERVISED
    sr.restartDelayMs = 60_000
    h.app.restartHandler = () => {}
    const r = await h.call('POST', `/v1/instance/backups/archives/${archive.id}/restore`, { body: { confirm: 'cms.test', currentPassword: 'owner-password-1' } })
    assert.equal(r.status, 202, r.text)
    await sr.done
    assert.equal(sr.status().job?.phase, 'restarting')
    const marker = JSON.parse(readFileSync(join(h.dir, PENDING_FILE), 'utf8'))
    const config = loadConfig({ dataDir: h.dir, publicUrl: 'http://cms.test' })

    // 1. The start fails on the restored files (a migration, say): the previous files go back and the server starts.
    let calls = 0
    const app2 = await openAppWithRestore(config, (c) => { if (++calls === 1) throw new Error('migration 9999 failed'); return new App(c) }, { secretFromEnv: true, log: () => {} })
    assert.equal(calls, 2)
    assert.ok(app2.admin.project(laterId), 'the previous state is back')
    const last = studioRestore(app2).status().last!
    assert.equal(last.status, 'failed')
    assert.equal(last.code, 'restore_start_failed')
    assert.match(last.error!, /migration 9999/)
    assert.ok(last.hint)

    // 2. A damaged archive: the restore fails before anything moves.
    const bad = join(h.dir, 'damaged.tar')
    writeFileSync(bad, 'not an archive')
    writeFileSync(join(h.dir, PENDING_FILE), JSON.stringify({ ...marker, restoreId: 'rst_damaged', archive: bad, tempArchive: false, attempts: 0 }))
    const before = readdirSync(h.dir).filter((f) => f.startsWith('pre-restore-')).length
    const app3 = await openAppWithRestore(config, (c) => new App(c), { secretFromEnv: true, log: () => {} })
    assert.ok(app3.admin.project(laterId))
    assert.equal(readdirSync(h.dir).filter((f) => f.startsWith('pre-restore-')).length, before, 'nothing moved')
    const l3 = studioRestore(app3).status().last!
    assert.equal(l3.restoreId, 'rst_damaged')
    assert.equal(l3.status, 'failed')
    assert.equal(l3.code, 'invalid_backup')
    assert.ok(!existsSync(join(h.dir, PENDING_FILE)))
    // No marker: nothing to apply.
    assert.equal(await applyPendingRestore(config, { secretFromEnv: true, log: () => {} }), null)
  } finally { delete process.env.SEPARE_BACKUP_DIR; h.cleanup() }
})

// ------------------------------------------------------------------ a real server process

const freePort = () => new Promise<number>((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)) }) })

test('end to end: a server process restores from the Studio API, exits 75, starts again on the restored data', { timeout: 120_000 }, async () => {
  const data = mk('rs-e2e')
  const backups = mk('rs-e2e-backups')
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  // The data: an instance admin and one project, a backup, then a second project.
  const env = { ...process.env, SEPARE_DATA_DIR: data, SEPARE_PORT: String(port), SEPARE_HOST: '127.0.0.1', SEPARE_PUBLIC_URL: base, SEPARE_BACKUP_DIR: backups, SEPARE_MODULES: 'all', SEPARE_SUPERVISED: '1', SEPARE_UPDATE_CHECK: '0', SEPARE_CONFIG: '' }
  {
    process.env.SEPARE_BACKUP_DIR = backups
    const app = new App(loadConfig({ dataDir: data, publicUrl: base }))
    app.admin.createUser({ email: 'admin@e2e.test', name: 'Admin', passwordHash: await hashPassword('admin-password-1'), isInstanceAdmin: true, status: 'active' })
    app.admin.createProject({ name: 'Kept' })
    const run = await (await serverBackups(app).run({ source: 'manual' })).done
    assert.equal(run.status, 'ok', run.error ?? '')
    app.admin.createProject({ name: 'Made after the backup' })
    delete process.env.SEPARE_BACKUP_DIR
  }
  const cli = join(import.meta.dirname, '..', 'src', 'cli.ts')
  const startServer = () => spawn(process.execPath, ['--disable-warning=ExperimentalWarning', cli, 'serve'], { cwd: data, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const waitUp = async (ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const r = await fetch(`${base}/healthz`); if (r.ok) return await r.json() as any } catch { /* not yet */ } await sleep(150) } throw new Error('the server did not come up') }
  const exited = (p: ChildProcess) => new Promise<number | null>((resolve) => p.once('exit', (code) => resolve(code)))
  const login = async () => {
    const r = await fetch(`${base}/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@e2e.test', password: 'admin-password-1' }) })
    assert.equal(r.status, 200, await r.clone().text())
    return { cookie: r.headers.get('set-cookie')!.split(';')[0], csrf: (await r.json() as any).csrfToken as string }
  }
  const req = async (s: { cookie: string; csrf: string }, method: string, path: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, { method, headers: { cookie: s.cookie, 'x-csrf-token': s.csrf, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined })
    return { status: r.status, json: await r.json().catch(() => null) as any }
  }
  let proc = startServer()
  let log = ''
  const collect = (p: ChildProcess) => { p.stdout!.on('data', (d) => { log += d }); p.stderr!.on('data', (d) => { log += d }) }
  collect(proc)
  try {
    await waitUp()
    const s = await login()
    assert.equal((await req(s, 'GET', '/v1/projects')).json.projects.length, 2)
    const status = await req(s, 'GET', '/v1/instance/backups/restore')
    assert.equal(status.json.supervisor.canRestart, true, JSON.stringify(status.json.supervisor))
    const id = (await req(s, 'GET', '/v1/instance/backups/archives')).json.archives[0].id
    const exit = exited(proc)
    const go = await req(s, 'POST', `/v1/instance/backups/archives/${id}/restore`, { confirm: `127.0.0.1:${port}`, currentPassword: 'admin-password-1' })
    assert.equal(go.status, 202, JSON.stringify(go.json))
    assert.equal(go.json.job.mode, 'restart')
    // The supervisor's part: the process exits with 75 and is started again.
    assert.equal(await exit, RESTORE_EXIT_CODE, log)
    proc = startServer()
    collect(proc)
    const h = await waitUp()
    assert.equal(h.maintenance, null)
    const s2 = await login()
    const projects = (await req(s2, 'GET', '/v1/projects')).json.projects as { name: string }[]
    assert.deepEqual(projects.map((p) => p.name), ['Kept'], log)
    const after = (await req(s2, 'GET', '/v1/instance/backups/restore')).json
    assert.equal(after.last.status, 'ok', JSON.stringify(after.last))
    assert.ok(after.last.safetyBackupId)
    assert.ok((await req(s2, 'GET', '/v1/instance/backups/archives')).json.archives.some((a: any) => a.id === after.last.safetyBackupId && a.protected))
    assert.match(log, /Restore: done/)
  } finally {
    proc.kill('SIGTERM')
    await sleep(200)
    mkdirSync(data, { recursive: true })
  }
})
