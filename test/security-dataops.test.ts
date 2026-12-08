// WS-S TES-212/TES-213: backup targets. A project admin is a tenant: it cannot point a target at server directories,
// use the server's SSH keys or rclone remotes, read server environment variables, or reach private addresses.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { securityHarness } from './security-helpers.ts'
import { openSecret } from '../src/lib/secrets.ts'

process.env.SEPARE_SECRET_KEY = 'unit-test-secret-key-0123456789'
const h = await securityHarness()
test.after(() => h.cleanup())
const padmin = await h.member('padmin@sec.test', 'admin')
const asPadmin = { cookie: padmin.cookie, csrf: padmin.csrf }
const T = `/v1/projects/${h.pid}/backup/targets`

test('project admins cannot use local directories outside SEPARE_BACKUP_ROOTS/<projectId>', async () => {
  delete process.env.SEPARE_BACKUP_ROOTS
  const r = await h.call('POST', T, { ...asPadmin, body: { name: 'steal', kind: 'local', config: { path: '/etc/separe-steal' } } })
  assert.equal(r.status, 403)
  assert.equal(r.json.error.code, 'instance_admin_required')
  const roots = mkdtempSync(join(tmpdir(), 'separe-roots-'))
  process.env.SEPARE_BACKUP_ROOTS = roots
  assert.equal((await h.call('POST', T, { ...asPadmin, body: { name: 'other', kind: 'local', config: { path: join(roots, 'p_other', 'x') } } })).status, 403)
  assert.equal((await h.call('POST', T, { ...asPadmin, body: { name: 'dots', kind: 'local', config: { path: `${roots}/${h.pid}/../p_other` } } })).status, 403)
  assert.equal((await h.call('POST', T, { ...asPadmin, body: { name: 'mine', kind: 'local', config: { path: join(roots, h.pid, 'nightly') } } })).status, 201)
  delete process.env.SEPARE_BACKUP_ROOTS
})

test('nobody can use the data directory as a target; the built-in path is not shown', async () => {
  const r = await h.call('POST', T, { body: { name: 'db', kind: 'local', config: { path: h.dir } } }) // instance admin
  assert.equal(r.status, 400)
  assert.equal(r.json.error.code, 'path_not_allowed')
  assert.equal((await h.call('POST', T, { body: { name: 'blobs', kind: 'local', config: { path: join(h.dir, 'blobs') } } })).status, 400)
  const list = await h.call('GET', T, asPadmin)
  assert.equal(list.json.targets.find((t: any) => t.builtin).config.path, undefined)
})

test('rclone targets (server remotes) are for instance admins', async () => {
  for (const [kind, config] of [['rclone', { remote: 'gdrive:x' }]] as const) {
    const r = await h.call('POST', T, { ...asPadmin, body: { name: `t-${kind}`, kind, config } })
    assert.equal(r.status, 403, kind)
    assert.equal(r.json.error.code, 'instance_admin_required')
  }
})

test('env: references are for instance admins, and never resolve Separe secrets', async () => {
  const leak = { name: 'leak', kind: 'separe', config: { url: 'https://attacker.example', projectId: 'p', token: 'env:SEPARE_SECRET_KEY' } }
  const r = await h.call('POST', T, { ...asPadmin, body: leak })
  assert.equal(r.status, 403)
  assert.equal((await h.call('POST', T, { ...asPadmin, body: { name: 's3', kind: 's3', config: { bucket: 'b', accessKeyId: 'env:AWS_ACCESS_KEY_ID', secretAccessKey: 'x' } } })).status, 403)
  assert.throws(() => openSecret('env:SEPARE_SECRET_KEY', 'header'), (e: any) => e.code === 'secret_env_forbidden')
  assert.throws(() => openSecret('env:SEPARE_EMAIL_URL', 'header'), (e: any) => e.code === 'secret_env_forbidden')
  assert.throws(() => openSecret('env:SEPARE_S3_URL', 'header'), (e: any) => e.code === 'secret_env_forbidden')
  process.env.SEC_TEST_VALUE = 'v'
  assert.equal(openSecret('env:SEC_TEST_VALUE'), 'v')
  process.env.SEPARE_TARGET_ENV_ALLOW = 'AWS_*'
  assert.throws(() => openSecret('env:SEC_TEST_VALUE'), (e: any) => e.code === 'secret_env_forbidden')
  delete process.env.SEPARE_TARGET_ENV_ALLOW
})

test('HTTP-based targets cannot reach private addresses (cloud metadata, localhost)', async () => {
  const r = await h.call('POST', T, { ...asPadmin, body: { name: 'meta', kind: 's3', config: { endpoint: 'http://169.254.169.254', bucket: 'latest', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'x', forcePathStyle: true } } })
  assert.equal(r.status, 201)
  const t = await h.call('POST', `${T}/${r.json.target.id}/test`, { ...asPadmin, body: {} })
  assert.equal(t.json.ok, false)
  assert.match(t.json.message, /private/)
})

// TES-442: the typed network targets. Project admins reach public hosts only; key files on the server are for instance admins.
test('SFTP and FTP targets: no private hosts and no server key files for project admins', async () => {
  const cases: [string, Record<string, unknown>][] = [
    ['sftp', { host: '127.0.0.1', user: 'u', password: 'x' }],
    ['ftp', { host: '10.0.0.8', user: 'u', password: 'x' }],
    ['ftp', { host: '169.254.169.254', user: 'u', password: 'x' }],
    ['sftp', { host: 'localhost', user: 'u', password: 'x' }],
  ]
  for (const [kind, config] of cases) {
    const r = await h.call('POST', T, { ...asPadmin, body: { name: `p-${kind}`, kind, config } })
    assert.equal(r.status, 400, kind)
    assert.equal(r.json.error.code, 'private_address', kind)
    assert.match(r.json.error.hint, /SEPARE_ALLOW_PRIVATE_NETWORK/)
  }
  const key = await h.call('POST', T, { ...asPadmin, body: { name: 'p-key', kind: 'sftp', config: { host: 'u1.your-storagebox.de', user: 'u1', auth: 'key', keyFile: '/root/.ssh/id_ed25519' } } })
  assert.equal(key.status, 403)
  assert.equal(key.json.error.code, 'instance_admin_required')
  const ok = await h.call('POST', T, { ...asPadmin, body: { name: 'p-box', kind: 'sftp', config: { host: 'u1.your-storagebox.de', port: 23, user: 'u1', password: 'pw' } } })
  assert.equal(ok.status, 201)
  assert.equal(ok.json.target.secrets.password.set, true)
  assert.ok(!JSON.stringify(ok.json).includes('"pw"'))
  // Nor can a project admin point an existing target at a private host.
  const moved = await h.call('PATCH', `${T}/${ok.json.target.id}`, { ...asPadmin, body: { config: { host: '192.168.1.2' } } })
  assert.equal(moved.status, 400)
  assert.equal(moved.json.error.code, 'private_address')
})
