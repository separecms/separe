// SEPARE_SECRET_KEY generated when unset: the key file next to the data (created once, reused, 0600), the variable
// winning over it, one-shot CLI commands reading it, and the doctor check `secret_key`.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureSecretKey, adoptSecretKeyFile } from '../src/setup/secret-key.ts'
import { runDoctor } from '../src/setup/doctor.ts'

const tmp = mkdtempSync(join(tmpdir(), 'separe-secret-key-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
const mode = (p: string) => (statSync(p).mode & 0o777).toString(8)

test('created once with mode 0600, then reused; one log line when created', () => {
  const dataDir = join(tmp, 'hosted', 'data')
  const logs: string[] = []
  const env1: NodeJS.ProcessEnv = {}
  const first = ensureSecretKey({ dataDir }, env1, (l) => logs.push(l))
  const file = join(dataDir, 'secret.key')
  assert.deepEqual(first, { source: 'created', file })
  assert.equal(mode(file), '600')
  assert.match(env1.SEPARE_SECRET_KEY!, /^[A-Za-z0-9_-]{43}$/, '32 random bytes, base64url')
  assert.equal(readFileSync(file, 'utf8').trim(), env1.SEPARE_SECRET_KEY)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /generated .*secret\.key/)
  const env2: NodeJS.ProcessEnv = {}
  assert.deepEqual(ensureSecretKey({ dataDir }, env2, (l) => logs.push(l)), { source: 'file', file })
  assert.equal(env2.SEPARE_SECRET_KEY, env1.SEPARE_SECRET_KEY, 'the same key after a restart')
  assert.equal(logs.length, 1, 'no second log line')
})

test('the variable wins: no file is read or created', () => {
  const dataDir = join(tmp, 'env-wins')
  const env: NodeJS.ProcessEnv = { SEPARE_SECRET_KEY: 'from-the-environment-0123456789abcdef' }
  assert.deepEqual(ensureSecretKey({ dataDir }, env, () => {}), { source: 'env' })
  assert.equal(env.SEPARE_SECRET_KEY, 'from-the-environment-0123456789abcdef')
  assert.equal(existsSync(join(dataDir, 'secret.key')), false)
  // Also when a file exists.
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(join(dataDir, 'secret.key'), 'file-key\n', { mode: 0o600 })
  ensureSecretKey({ dataDir }, env, () => {})
  assert.equal(env.SEPARE_SECRET_KEY, 'from-the-environment-0123456789abcdef')
  assert.equal(adoptSecretKeyFile({ dataDir }, env), false)
})

test('one-shot commands read the file but never create it', () => {
  const missing = join(tmp, 'no-key')
  const env: NodeJS.ProcessEnv = {}
  assert.equal(adoptSecretKeyFile({ dataDir: missing }, env), false)
  assert.equal(env.SEPARE_SECRET_KEY, undefined)
  assert.equal(existsSync(join(missing, 'secret.key')), false)
  const dataDir = join(tmp, 'hosted', 'data')
  assert.equal(adoptSecretKeyFile({ dataDir }, env), true)
  assert.equal(env.SEPARE_SECRET_KEY, readFileSync(join(dataDir, 'secret.key'), 'utf8').trim())
})

test('doctor: ok with the variable or the file, never fail because the variable is unset', async () => {
  const check = async (dir: string, env: NodeJS.ProcessEnv) => (await runDoctor({ env: { SEPARE_DATA_DIR: dir, ...env }, offline: true, only: ['secret_key'], cwd: tmp })).checks[0]
  const empty = join(tmp, 'doctor-empty')
  const local = await check(empty, {})
  assert.equal(local.status, 'ok')
  assert.match(local.message, /generates .*secret\.key on first start/)
  const pub = await check(empty, { SEPARE_PUBLIC_URL: 'https://cms.example.com' })
  assert.equal(pub.status, 'warn')
  assert.match(pub.hint!, /SEPARE_SECRET_KEY/)
  const withFile = join(tmp, 'hosted', 'data')
  for (const env of [{}, { SEPARE_PUBLIC_URL: 'https://cms.example.com' }]) {
    const r = await check(withFile, env)
    assert.equal(r.status, 'ok', JSON.stringify(r))
    assert.match(r.message, /backup of the data directory contains the key/)
    assert.match(r.hint!, /environment/)
  }
  // The server set the variable from the file: still reported as the file.
  const same = await check(withFile, { SEPARE_SECRET_KEY: readFileSync(join(withFile, 'secret.key'), 'utf8').trim() })
  assert.match(same.message, /Generated key in/)
  const own = await check(withFile, { SEPARE_SECRET_KEY: 'a-strong-key-from-the-environment-Zq8xKp2mVt9rLw4n' })
  assert.equal(own.status, 'ok')
  assert.match(own.message, /^Set \(/)
  assert.equal((await check(withFile, { SEPARE_SECRET_KEY: 'short', SEPARE_PUBLIC_URL: 'https://cms.example.com' })).status, 'fail', 'a weak key still fails on a server')
})
