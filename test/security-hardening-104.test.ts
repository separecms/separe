// 0.104 WS-A: TES-667 snapshot passphrases (scrypt, random salt, the earlier format still read), TES-668 the AI
// provider guard at connect time (private allowed, link-local refused in every form), TES-666 the keyed IP hash.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import dns from 'node:dns'
import { syncBuiltinESMExports } from 'node:module'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createCipheriv, createHmac, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { encryptObject, decryptObject, resetSnapshotKeys } from '../src/dataops/crypto.ts'
import { deriveKey } from '../src/lib/secrets.ts'
import { guardedFetch, isLinkLocalAddress, outboundRequest } from '../src/lib/outbound.ts'
import { llmFetch } from '../src/ai/instance.ts'
import { ActivityLog } from '../src/activity/log.ts'
import { privateIp } from '../src/lib/ip-privacy.ts'

const withKey = <T>(key: string | undefined, fn: () => T): T => {
  const prev = process.env.SEPARE_SECRET_KEY
  if (key === undefined) delete process.env.SEPARE_SECRET_KEY; else process.env.SEPARE_SECRET_KEY = key
  try { return fn() } finally { if (prev === undefined) delete process.env.SEPARE_SECRET_KEY; else process.env.SEPARE_SECRET_KEY = prev }
}

// ------------------------------------------------------------------ TES-667
const PASS = 'correct horse battery staple'

test('TES-667: a passphrase encrypts with scrypt and a random salt in the header', () => {
  resetSnapshotKeys()
  const a = encryptObject(Buffer.from('snapshot bytes'), PASS)
  assert.equal(a.subarray(0, 6).toString(), 'TSENC2')
  assert.deepEqual([...a.subarray(6, 9)], [15, 8, 1])
  assert.equal(decryptObject(a, PASS).toString(), 'snapshot bytes')
  // One process writes with one salt (one key derivation for a whole snapshot); another process has another.
  const salt = a.subarray(9, 25)
  assert.ok(encryptObject(Buffer.from('x'), PASS).subarray(9, 25).equals(salt))
  resetSnapshotKeys()
  const b = encryptObject(Buffer.from('snapshot bytes'), PASS)
  assert.ok(!b.subarray(9, 25).equals(salt))
  // An object of another process (its salt comes from the header) still decrypts.
  assert.equal(decryptObject(a, PASS).toString(), 'snapshot bytes')
  assert.throws(() => encryptObject(Buffer.from('x'), 'short'), (e: any) => e.code === 'weak_passphrase' && !!e.hint)
})

test('TES-667: a wrong or missing passphrase and damaged headers fail with snapshot_decrypt_failed and a hint', () => {
  const obj = encryptObject(Buffer.from('secret'), PASS)
  const failed = (e: any) => e.code === 'snapshot_decrypt_failed' && typeof e.hint === 'string' && e.hint.length > 0
  assert.throws(() => decryptObject(obj, 'another passphrase entirely'), failed)
  assert.throws(() => withKey('instance-key-0123456789abcdef', () => decryptObject(obj)), failed)
  const tampered = Buffer.from(obj); tampered[tampered.length - 1] ^= 1
  assert.throws(() => decryptObject(tampered, PASS), failed)
  const params = Buffer.from(obj); params[6] = 31 // an absurd work factor is refused, not computed
  assert.throws(() => decryptObject(params, PASS), failed)
})

test('TES-667: an object of the earlier format (HKDF of the passphrase) still decrypts; the instance key keeps HKDF', () => {
  // The earlier write path: MAGIC | iv | tag | ciphertext, the key from HKDF with a fixed salt.
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', deriveKey('snapshots', PASS, 'separe-snapshots'), iv)
  const ct = Buffer.concat([c.update('old snapshot'), c.final()])
  const old = Buffer.concat([Buffer.from('TSENC1'), iv, c.getAuthTag(), ct])
  assert.equal(decryptObject(old, PASS).toString(), 'old snapshot')
  assert.throws(() => decryptObject(old, 'another passphrase entirely'), (e: any) => e.code === 'snapshot_decrypt_failed' && !!e.hint)
  withKey('instance-key-0123456789abcdef', () => {
    const obj = encryptObject(Buffer.from('machine key'))
    assert.equal(obj.subarray(0, 6).toString(), 'TSENC1')
    assert.equal(decryptObject(obj).toString(), 'machine key')
  })
  assert.equal(decryptObject(Buffer.from('plain')).toString(), 'plain')
})

// ------------------------------------------------------------------ TES-668
const NAMES: Record<string, string> = { 'metadata.rebind.test': '169.254.169.254', 'mapped.rebind.test': '::ffff:169.254.169.254', 'ollama.rebind.test': '127.0.0.1' }
const realLookup = dns.lookup
function stubDns() {
  (dns as any).lookup = (host: string, options: any, cb: any) => {
    if (typeof options === 'function') { cb = options; options = {} }
    const address = NAMES[host]
    if (!address) return (realLookup as any)(host, options, cb)
    const family = address.includes(':') ? 6 : 4
    process.nextTick(() => (options?.all ? cb(null, [{ address, family }]) : cb(null, address, family)))
  }
  syncBuiltinESMExports()
  return () => { (dns as any).lookup = realLookup; syncBuiltinESMExports() }
}

test('TES-668: link-local addresses in every form; private and loopback ones are not link-local', () => {
  for (const ip of ['169.254.169.254', '169.254.0.1', '0.0.0.0', '::', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '::169.254.169.254', '64:ff9b::169.254.169.254', '64:ff9b::a9fe:a9fe',
    '2002:a9fe:a9fe::1', 'fe80::1', 'fe80::1%eth0', '[fe80::1]', 'fd00:ec2::254', 'not-an-ip']) assert.equal(isLinkLocalAddress(ip), true, ip)
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.10', '172.16.0.1', '100.64.0.1', '::1', '::ffff:10.0.0.1', 'fd12:3456::1', '93.184.216.34', '2606:4700::1']) assert.equal(isLinkLocalAddress(ip), false, ip)
})

test('TES-668: AI provider calls reach private addresses, never link-local ones, checked at connect time', async () => {
  const seen: string[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      seen.push(`${req.method} ${req.url}`)
      if (req.url === '/moved') { res.writeHead(302, { location: '/v1/models' }); return res.end() }
      if (req.url === '/away') { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }); return res.end() }
      if (req.url === '/elsewhere') { res.writeHead(307, { location: 'http://127.0.0.1:1/steal' }); return res.end() }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: req.headers['content-type'] ?? null, size: Buffer.concat(chunks).length }))
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  const restore = stubDns()
  try {
    const refused = (e: any) => e.code === 'invalid_llm_settings' && e.details?.field === 'baseUrl' && /link-local/.test(e.message) && !!e.hint
    for (const url of ['http://169.254.169.254/v1/models', 'http://[::ffff:169.254.169.254]/v1/models', 'http://[64:ff9b::a9fe:a9fe]/v1/models', 'http://[fe80::1]/v1/models', 'http://0.0.0.0/v1/models',
      'http://metadata.rebind.test/v1/models', 'http://mapped.rebind.test/v1/models']) await assert.rejects(llmFetch(url), refused, url)
    // The policy itself, without the AI wrapper.
    await assert.rejects(guardedFetch('http://metadata.rebind.test/', {}, { allowPrivate: true, denyLinkLocal: true }), (e: any) => e.code === 'private_address' && !!e.hint)
    // Loopback and private names work as before (a local model server).
    assert.equal((await llmFetch(`http://127.0.0.1:${port}/v1/models`)).status, 200)
    assert.equal((await llmFetch(`http://ollama.rebind.test:${port}/v1/models`)).status, 200)
    const post = await llmFetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' })
    assert.deepEqual(await post.json(), { type: 'application/json', size: 7 })
    const form = new FormData(); form.set('file', new Blob(['audio']), 'a.wav')
    const upload = await (await llmFetch(`http://127.0.0.1:${port}/v1/audio/transcriptions`, { method: 'POST', body: form })).json() as { type: string; size: number }
    assert.match(upload.type, /^multipart\/form-data; boundary=/)
    assert.ok(upload.size > 5)
    // A redirect within the origin is followed (and checked); one to another host is returned, never followed.
    assert.equal((await llmFetch(`http://127.0.0.1:${port}/moved`)).status, 200)
    assert.equal((await llmFetch(`http://127.0.0.1:${port}/away`)).status, 302)
    assert.equal((await llmFetch(`http://127.0.0.1:${port}/elsewhere`, { method: 'POST', body: '{}' })).status, 307)
    assert.ok(!seen.some((s) => s.includes('steal')))
  } finally { restore(); server.close() }
})

// ------------------------------------------------------------------ TES-666
test('TES-666: the IP hash is keyed by the instance secret, never by a constant', () => {
  const hashOf = () => { const log = new ActivityLog(new DatabaseSync(':memory:')); log.ipMode = () => 'hash'; return log.maskIp('203.0.113.77')! }
  const day = new Date().toISOString().slice(0, 10)
  const a = withKey('server-a-secret-0123456789abcdef0123', hashOf)
  const b = withKey('server-b-secret-0123456789abcdef0123', hashOf)
  assert.match(a, /^h:[\w-]{12}$/)
  assert.notEqual(a, b)
  assert.equal(withKey('server-a-secret-0123456789abcdef0123', hashOf), a) // stable within a day on one server
  // The key is a sub-key, not the secret itself.
  assert.notEqual(a, privateIp('203.0.113.77', 'hash', 'server-a-secret-0123456789abcdef0123', day))
  // Without SEPARE_SECRET_KEY: the key of this process (the server's secret.key file in an app), not a known string.
  const keyless = withKey(undefined, hashOf)
  for (const constant of ['separe-activity', 'null', 'undefined', '']) {
    assert.notEqual(keyless, 'h:' + createHmac('sha256', `${constant}:${day}`).update('203.0.113.77').digest('base64url').slice(0, 12))
  }
  assert.equal(privateIp('203.0.113.77', 'hash', null), null)
  assert.equal(privateIp('203.0.113.77', 'hash', ''), null)
})

// ------------------------------------------------------------------ the address check and kept connections
test('a guarded request never goes out on a connection that was opened without the address check', async () => {
  const server = createServer((_req, res) => res.end('internal'))
  await new Promise<void>((r) => server.listen(0, 'localhost', r))
  const url = `http://localhost:${(server.address() as AddressInfo).port}/`
  const refused = (e: any) => e.code === 'private_address'
  try {
    // A caller that may reach private networks (an AI provider next to the server), then one that may not.
    assert.equal(await (await guardedFetch(url, {}, true)).text(), 'internal')
    await new Promise((r) => setImmediate(r)) // where a shared agent would take the free connection back
    await assert.rejects(guardedFetch(url), refused)
    assert.equal((await outboundRequest(url, { allowPrivate: true })).status, 200)
    await new Promise((r) => setImmediate(r))
    await assert.rejects(outboundRequest(url), refused)
  } finally { server.closeAllConnections(); server.close() }
})
