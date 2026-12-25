// TES-442: the typed SFTP and FTP/FTPS targets. No network: a fake rclone binary records the arguments
// and environment it is called with (and stores objects in a directory), a fake SSH server answers the host key scan.
// The same kinds against real servers in Docker: test/backup-targets-live.test.ts (SEPARE_LIVE_TARGETS=1).
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Socket } from 'node:net'
import { createDecipheriv, createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { writeFileSync, readFileSync, chmodSync, rmSync, mkdirSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { obscure, checkPrivateKey, TypedRcloneTarget, assertPublicHost, remoteFolder } from '../src/dataops/targets/remotes.ts'
import { scanHostKey, findHostKey, parseHostKey, fingerprint, hostKeySetting } from '../src/dataops/targets/ssh-hostkey.ts'
import { rcloneFailure, resetRcloneVersionCache } from '../src/dataops/targets/rclone.ts'
import { prepareTarget, kindsFor, OPERATOR, type SaveContext } from '../src/dataops/targets/index.ts'
import { dataops } from '../src/dataops/service.ts'
import { serverBackups } from '../src/backups/service.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import { hostedApp, seedProject, docsOf, tmp } from './dataops-helpers.ts'

process.env.SEPARE_SECRET_KEY = 'typed-targets-test-key-0123456789'
delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK

const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
const closers: (() => unknown)[] = []
after(async () => { for (const c of closers) await c(); for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

// ------------------------------------------------------------------ a fake rclone
/**
 * "separe:<path>" maps to <root>/<path>. Every call appends {args, env (RCLONE_* and SSH_AUTH_SOCK), knownHosts} to
 * calls.jsonl. FAKE_RCLONE_STDERR makes every call fail with that message (exit 1).
 */
function fakeRclone(): { bin: string; dir: string; root: string; calls: () => { args: string[]; env: Record<string, string>; knownHosts: string | null }[] } {
  const dir = mk('fake-rclone')
  const root = join(dir, 'remote')
  mkdirSync(root)
  const bin = join(dir, 'rclone')
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path')
const args = process.argv.slice(2)
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('RCLONE_') || k === 'SSH_AUTH_SOCK'))
const kh = env.RCLONE_CONFIG_SEPARE_KNOWN_HOSTS_FILE
fs.appendFileSync(${JSON.stringify(join(dir, 'calls.jsonl'))}, JSON.stringify({ args, env, knownHosts: kh && fs.existsSync(kh) ? fs.readFileSync(kh, 'utf8') : null }) + '\\n')
if (args[0] === 'version') { console.log('rclone v1.75.2'); process.exit(0) }
if (process.env.FAKE_RCLONE_STDERR) { console.error(process.env.FAKE_RCLONE_STDERR); process.exit(1) }
const a = args.slice()
while (a[0] && a[0].startsWith('--') && a[0] !== '--') a.splice(0, 2)
const cmd = a.shift()
const rest = a.filter((x) => x !== '--')
const root = ${JSON.stringify(root)}
const local = (r) => r.startsWith('separe:') ? path.join(root, r.slice(7)) : null
if (cmd === 'copyto') {
  const [src, dst] = rest
  const from = local(src) ?? src, to = local(dst) ?? dst
  if (!fs.existsSync(from)) { console.error('object not found'); process.exit(4) }
  fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to)
} else if (cmd === 'lsf') {
  const target = local(rest[rest.length - 1])
  if (!fs.existsSync(target)) { console.error('directory not found'); process.exit(3) }
  if (fs.statSync(target).isFile()) { console.log(path.basename(target)); process.exit(0) }
  const walk = (d, pre) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) walk(path.join(d, e.name), pre + e.name + '/'); else console.log(fs.statSync(path.join(d, e.name)).size + ';' + pre + e.name) } }
  walk(target, '')
} else if (cmd === 'deletefile') {
  const t = local(rest[0]); if (!fs.existsSync(t)) { console.error('object not found'); process.exit(4) } fs.rmSync(t)
} else { console.error('unknown ' + cmd); process.exit(1) }
`)
  chmodSync(bin, 0o755)
  return { bin, dir, root, calls: () => existsSync(join(dir, 'calls.jsonl')) ? readFileSync(join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [] }
}

/** rclone's `reveal`, to check obscure() without the binary. */
function reveal(s: string): string {
  const b = Buffer.from(s, 'base64url')
  const d = createDecipheriv('aes-256-ctr', Buffer.from('9c935b48730a554d6bfd7c63c886a92bd390198eb8128afbf4de162b8b95f638', 'hex'), b.subarray(0, 16))
  return Buffer.concat([d.update(b.subarray(16)), d.final()]).toString('utf8')
}

// ------------------------------------------------------------------ a fake SSH server (up to the key exchange reply)
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const str = (b: Buffer | string) => { const x = Buffer.from(b); return Buffer.concat([u32(x.length), x]) }
const packet = (p: Buffer) => { let pad = 8 - ((5 + p.length) % 8); if (pad < 4) pad += 8; return Buffer.concat([u32(1 + p.length + pad), Buffer.from([pad]), p, Buffer.alloc(pad)]) }
function ed25519Blob(): Buffer {
  const raw = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)
  return Buffer.concat([str('ssh-ed25519'), str(raw)])
}
async function fakeSsh(blob: Buffer): Promise<number> {
  const srv = createServer((sock: Socket) => {
    sock.write('SSH-2.0-FakeSSH_1.0\r\n')
    const kexinit = Buffer.concat([Buffer.from([20]), randomBytes(16), str('curve25519-sha256,ecdh-sha2-nistp256'), str('ssh-ed25519'), str('aes128-ctr'), str('aes128-ctr'), str('hmac-sha2-256'), str('hmac-sha2-256'), str('none'), str('none'), str(''), str(''), Buffer.from([0]), u32(0)])
    sock.write(packet(kexinit))
    let buf = Buffer.alloc(0)
    let version = false
    sock.on('data', (c: Buffer) => {
      buf = Buffer.concat([buf, c])
      if (!version) { const nl = buf.indexOf(10); if (nl < 0) return; buf = buf.subarray(nl + 1); version = true }
      while (buf.length >= 5) {
        const len = buf.readUInt32BE(0)
        if (buf.length < 4 + len) return
        const type = buf[5]
        buf = buf.subarray(4 + len)
        if (type === 30) sock.write(packet(Buffer.concat([Buffer.from([31]), str(blob), str(randomBytes(32)), str(randomBytes(64))])))
      }
    })
    sock.on('error', () => {})
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  closers.push(() => new Promise((r) => srv.close(() => r(undefined))))
  return (srv.address() as { port: number }).port
}

// ------------------------------------------------------------------ unit
describe('building blocks', () => {
  test('obscure() is what rclone reveals', () => {
    for (const s of ['secret', 'pä$$ "word"; rm -rf /', '']) assert.equal(reveal(obscure(s)), s)
    assert.notEqual(obscure('x'), obscure('x'), 'random IV')
  })

  test('host keys: parsing, fingerprints, settings', () => {
    const blob = ed25519Blob().toString('base64')
    const k = parseHostKey(`[u1.your-storagebox.de]:23 ssh-ed25519 ${blob} comment`)!
    assert.equal(k.type, 'ssh-ed25519')
    assert.equal(k.fingerprint, `SHA256:${createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/, '')}`)
    assert.equal(parseHostKey(`ssh-rsa ${blob}`), null, 'the blob must match the type')
    assert.equal(parseHostKey('SHA256:abc'), null)
    assert.deepEqual(hostKeySetting(k.fingerprint), { fingerprint: k.fingerprint })
    assert.equal((hostKeySetting(`ssh-ed25519 ${blob}`) as { key: { key: string } }).key.key, blob)
    assert.equal(hostKeySetting('nonsense'), null)
    assert.equal(hostKeySetting(''), null)
  })

  test('the host key scan reads the key from the key exchange reply', async () => {
    const blob = ed25519Blob()
    const port = await fakeSsh(blob)
    const k = await scanHostKey('127.0.0.1', port)
    assert.equal(k.key, blob.toString('base64'))
    assert.equal(k.fingerprint, fingerprint(blob.toString('base64')))
    assert.equal((await findHostKey('127.0.0.1', port, k.fingerprint))?.key, k.key)
    assert.equal(await findHostKey('127.0.0.1', port, fingerprint(ed25519Blob().toString('base64'))), null)
    // Nothing listening / not SSH
    const closed = createServer(); await new Promise<void>((r) => closed.listen(0, '127.0.0.1', () => r())); const cport = (closed.address() as { port: number }).port; closed.close()
    await assert.rejects(scanHostKey('127.0.0.1', cport), (e: any) => e.code === 'connection_refused')
  })

  test('private keys: PEM and unencrypted OpenSSH pass; an encrypted OpenSSH key gets a named error', () => {
    const pem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    checkPrivateKey(pem, false)
    const openssh = (cipher: string) => {
      const body = Buffer.concat([Buffer.from('openssh-key-v1\0'), str(cipher), str(cipher === 'none' ? 'none' : 'bcrypt'), str(''), u32(1)])
      return `-----BEGIN OPENSSH PRIVATE KEY-----\n${body.toString('base64')}\n-----END OPENSSH PRIVATE KEY-----\n`
    }
    checkPrivateKey(openssh('none'), false)
    assert.throws(() => checkPrivateKey(openssh('aes256-ctr'), true), (e: any) => e.code === 'ssh_key_unsupported' && /ssh-keygen/.test(e.hint))
    assert.throws(() => checkPrivateKey('ssh-ed25519 AAAA… the public key', false), (e: any) => e.code === 'ssh_key_invalid')
    assert.throws(() => checkPrivateKey('-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----', false), (e: any) => e.code === 'ssh_key_unsupported')
  })

  test('rclone errors become named errors with hints; paths are confined', () => {
    const cases: [string, string][] = [
      ['NewFs: couldn\'t connect SSH: ssh: handshake failed: ssh: unable to authenticate, attempted methods [none password]', 'target_auth_failed'],
      ['ssh: handshake failed: knownhosts: key mismatch', 'host_key_mismatch'],
      ['dial tcp 10.0.0.1:22: connect: connection refused', 'target_connection_refused'],
      ['dial tcp 10.255.255.1:22: i/o timeout', 'target_timeout'],
      ['dial tcp: lookup nas.invalid: no such host', 'target_host_not_found'],
      ['tls: failed to verify certificate: x509: certificate signed by unknown authority', 'target_tls_error'],
      ['couldn\'t list files: 401 Unauthorized', 'target_auth_failed'],
      ['response error: The attempted logon is invalid.', 'target_auth_failed'],
      ['{Network Name Not Found} The specified share name cannot be found on the remote server.', 'target_share_not_found'],
      ['mkdir "/etc" failed: permission denied', 'target_permission_denied'],
      ['something else', 'target_error'],
    ]
    for (const [stderr, code] of cases) {
      const e = rcloneFailure('sftp', 'copyto', stderr)
      assert.equal(e.code, code, stderr)
      if (code !== 'target_error') assert.ok(e.hint, code)
    }
    // An address in stderr loses its user name and password, in named errors and in the general one.
    for (const [stderr, code] of [
      ['Failed to copyto: Put "https://backup:s3cret@dav.example.test/separe/a.tar": 401 Unauthorized', 'target_auth_failed'],
      ['Failed to create file system for "x:": parse "https://backup:s3@cret@dav.example.test": odd', 'target_error'],
    ]) {
      const e = rcloneFailure('rclone', 'copyto', stderr)
      assert.equal(e.code, code)
      const all = JSON.stringify([e.message, e.hint, e.details])
      assert.ok(!/s3|cret|backup:/.test(all), all)
      assert.match(e.message, /https:\/\/\*\*\*@dav\.example\.test/)
    }
    assert.equal(remoteFolder('sftp', '~/backups/x/'), 'backups/x')
    assert.equal(remoteFolder('sftp', '/srv/backups'), '/srv/backups')
    assert.equal(remoteFolder('ftp', '/backups'), 'backups')
    assert.throws(() => remoteFolder('sftp', 'a/../../etc'), /\.\./)
    assert.throws(() => remoteFolder('sftp', 'a;rm -rf /'), /path may only/)
  })

  test('private hosts are refused for targets that may not reach them', async () => {
    for (const h of ['127.0.0.1', '10.1.2.3', '[::1]', '169.254.169.254', 'localhost', 'nas.localhost']) await assert.rejects(assertPublicHost(h), (e: any) => e.code === 'private_address', h)
    await assertPublicHost('203.0.113.9'.replace('203.0.113', '93.184.216')) // a public literal: no DNS needed
  })
})

// ------------------------------------------------------------------ the typed targets through a fake rclone
describe('typed targets', () => {
  const ctx = (o: Partial<SaveContext> = {}): SaveContext => ({ scope: 'project', projectId: 'p1', actor: OPERATOR, forbiddenRoots: [], allowPrivate: true, ...o })

  test('every kind: an on-the-fly remote in the environment, secrets obscured, never in argv; inherited RCLONE_* and ssh-agent are dropped', async () => {
    const f = fakeRclone()
    process.env.RCLONE_CONFIG_SEPARE_PASS = 'from-the-host'
    process.env.RCLONE_SFTP_KEY_FILE = '/root/.ssh/id_rsa'
    process.env.SSH_AUTH_SOCK = '/tmp/agent.sock'
    try {
      const blob = ed25519Blob().toString('base64')
      const kinds: [string, Record<string, unknown>, Record<string, string>, Record<string, string>][] = [
        ['sftp', { host: 'u12345.your-storagebox.de', port: 23, user: 'u12345', auth: 'password', hostKey: `ssh-ed25519 ${blob}`, path: 'backups/separe' }, { password: 'pw-sftp' }, { TYPE: 'sftp', HOST: 'u12345.your-storagebox.de', PORT: '23', USER: 'u12345' }],
        ['ftp', { host: 'ftp.example.com', user: 'bk', tls: 'explicit', selfSigned: true, path: 'b' }, { password: 'pw-ftp' }, { TYPE: 'ftp', PORT: '21', EXPLICIT_TLS: 'true', NO_CHECK_CERTIFICATE: 'true' }],
        ['ftp', { host: 'ftp.example.com', user: 'bk', tls: 'implicit', path: 'b' }, { password: 'pw-ftps' }, { TYPE: 'ftp', PORT: '990', TLS: 'true' }],
      ]
      for (const [kind, cfg, sec, want] of kinds) {
        const before = f.calls().length
        const t = new TypedRcloneTarget(kind as never, cfg, (k) => sec[k], { allowPrivate: true, binary: f.bin })
        await t.put('snapshots/x/manifest.json', Buffer.from('{}'))
        assert.equal(Buffer.from((await t.get('snapshots/x/manifest.json'))!).toString(), '{}')
        assert.deepEqual((await t.list('snapshots/')).map((i) => i.key), ['snapshots/x/manifest.json'])
        await t.delete('snapshots/x/manifest.json')
        assert.equal(await t.exists('snapshots/x/manifest.json'), false)
        const calls = f.calls().slice(before)
        for (const c of calls) {
          assert.deepEqual(c.args.slice(0, 2), ['--config', '/dev/null'], 'never the host\'s rclone.conf')
          assert.ok(!c.args.join(' ').includes(sec.password), 'no secret on the command line')
          assert.ok(!('SSH_AUTH_SOCK' in c.env) && !('RCLONE_SFTP_KEY_FILE' in c.env), 'nothing inherited')
          for (const [k, v] of Object.entries(want)) assert.equal(c.env[`RCLONE_CONFIG_SEPARE_${k}`], v, `${kind} ${k}`)
          assert.equal(reveal(c.env.RCLONE_CONFIG_SEPARE_PASS), sec.password)
        }
        const path = `separe:${cfg.path}`
        assert.ok(calls[0].args.some((a) => a.startsWith(`${path}/snapshots/`)), `${kind}: ${calls[0].args.join(' ')}`)
        if (kind === 'sftp') {
          assert.equal(calls[0].knownHosts, `[u12345.your-storagebox.de]:23 ssh-ed25519 ${blob}\n`)
          assert.equal(calls[0].env.RCLONE_CONFIG_SEPARE_KEY_USE_AGENT, 'false')
          assert.equal(calls[0].env.RCLONE_CONFIG_SEPARE_HOST_KEY_ALGORITHMS, 'ssh-ed25519', 'only the pinned key type is negotiated')
          assert.ok(!existsSync(calls[0].env.RCLONE_CONFIG_SEPARE_KNOWN_HOSTS_FILE), 'the known_hosts file is removed after the call')
        }
      }
      // SFTP with a pasted key: KEY_PEM on one line, no password.
      const pem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
      const before = f.calls().length
      const t = new TypedRcloneTarget('sftp', { host: 'h.example.com', user: 'u', auth: 'key', hostKey: `ssh-ed25519 ${blob}` }, (k) => (k === 'privateKey' ? pem : k === 'password' ? 'stale' : undefined), { allowPrivate: true, binary: f.bin })
      await t.exists('x')
      const c = f.calls()[before]
      assert.equal(c.env.RCLONE_CONFIG_SEPARE_KEY_PEM, pem.trim().replace(/\n/g, '\\n'))
      assert.equal(c.env.RCLONE_CONFIG_SEPARE_PASS, undefined)
      assert.equal(c.knownHosts, `h.example.com ssh-ed25519 ${blob}\n`)
    } finally {
      delete process.env.RCLONE_CONFIG_SEPARE_PASS; delete process.env.RCLONE_SFTP_KEY_FILE; delete process.env.SSH_AUTH_SOCK
    }
  })

  test('SFTP host keys: the test shows the fingerprint to confirm; a fingerprint setting is matched; a mismatch is named', async () => {
    const f = fakeRclone()
    const blob = ed25519Blob()
    const port = await fakeSsh(blob)
    const cfg = { host: '127.0.0.1', port, user: 'u', auth: 'password' }
    const t = new TypedRcloneTarget('sftp', cfg, () => 'pw', { allowPrivate: true, binary: f.bin })
    const r = await t.test()
    assert.equal(r.ok, false)
    assert.equal(r.code, 'host_key_unconfirmed')
    const d = r.details as { hostKey: string; fingerprint: string }
    assert.equal(d.hostKey, `ssh-ed25519 ${blob.toString('base64')}`)
    assert.match(r.message, new RegExp(d.fingerprint.replace(/[+/]/g, '.')))
    assert.match(r.hint!, /Trust/)
    assert.equal(f.calls().length, 0, 'rclone never ran with an unconfirmed key')
    await assert.rejects(t.put('a', Buffer.from('x')), (e: any) => e.code === 'host_key_unconfirmed')
    // Confirmed (the Studio's Trust button saves details.hostKey): the round trip runs.
    assert.equal((await new TypedRcloneTarget('sftp', { ...cfg, hostKey: d.hostKey }, () => 'pw', { allowPrivate: true, binary: f.bin }).test()).ok, true)
    // A fingerprint: matched against the server at connect time.
    assert.equal((await new TypedRcloneTarget('sftp', { ...cfg, hostKey: d.fingerprint }, () => 'pw', { allowPrivate: true, binary: f.bin }).test()).ok, true)
    const other = fingerprint(ed25519Blob().toString('base64'))
    const mm = await new TypedRcloneTarget('sftp', { ...cfg, hostKey: other }, () => 'pw', { allowPrivate: true, binary: f.bin }).test()
    assert.equal(mm.code, 'host_key_mismatch')
    // rclone's own verification failing (the server changed its key after it was pinned)
    process.env.FAKE_RCLONE_STDERR = 'ssh: handshake failed: knownhosts: key mismatch'
    try {
      const pinned = await new TypedRcloneTarget('sftp', { ...cfg, hostKey: d.hostKey }, () => 'pw', { allowPrivate: true, binary: f.bin }).test()
      assert.equal(pinned.code, 'host_key_mismatch')
      assert.match(pinned.hint!, /intercept/)
    } finally { delete process.env.FAKE_RCLONE_STDERR }
    // Not allowed to reach private addresses: refused before any connection.
    const priv = await new TypedRcloneTarget('sftp', cfg, () => 'pw', { allowPrivate: false, binary: f.bin }).test()
    assert.equal(priv.code, 'private_address')
  })

  test('rclone missing: a named error with a hint', async () => {
    const t = new TypedRcloneTarget('ftp', { host: 'ftp.example.com', user: 'u', tls: 'explicit' }, () => 'pw', { allowPrivate: true, binary: join(mk('nobin'), 'rclone') })
    const r = await t.test()
    assert.equal(r.code, 'rclone_missing')
    assert.match(r.hint!, /rclone\.org\/install/)
  })

  test('validation and policy (one registry for project and server targets)', () => {
    const ok = prepareTarget('sftp', { host: 'u1.your-storagebox.de', port: 23, user: 'u1', password: 'pw' }, ctx())
    assert.equal(ok.config.auth, 'password', 'defaults are stored')
    assert.match(ok.secrets.password, /^enc:v1:/, 'sealed')
    assert.throws(() => prepareTarget('sftp', { host: 'h.example.com', user: 'u' }, ctx()), /Password \(password\) is required/)
    assert.throws(() => prepareTarget('sftp', { host: 'h.example.com', user: 'u', auth: 'key' }, ctx()), /Private key/)
    assert.throws(() => prepareTarget('sftp', { host: 'bad host', user: 'u', password: 'x' }, ctx()), /Invalid host/)
    assert.throws(() => prepareTarget('sftp', { host: 'h.example.com', user: 'u', password: 'x', hostKey: 'nope' }, ctx()), /hostKey must be/)
    assert.throws(() => prepareTarget('ftp', { host: 'h.example.com', user: 'u', password: 'x', tls: 'ssl3' }, ctx()), /tls must be one of/)
    // TES-517: WebDAV and SMB are rclone recipes now, not kinds of their own.
    for (const kind of ['webdav', 'smb']) assert.throws(() => prepareTarget(kind, { host: 'nas.example.com', user: 'u', password: 'x' }, ctx()), (e: any) => e.code === 'bad_request' && /Unknown target kind/.test(e.message) && /rclone/.test(e.hint), kind)
    // Updating keeps unchanged secrets (the form leaves them empty).
    const rec = { id: 't', projectId: 'p1', name: 'n', kind: 'sftp', config: ok.config, secrets: ok.secrets, encrypt: false, createdAt: '', updatedAt: '' }
    const upd = prepareTarget('sftp', { port: 2222 }, ctx(), rec)
    assert.equal(upd.config.port, 2222)
    assert.equal(upd.secrets.password, ok.secrets.password)
    // Project admins: no private hosts (unless SEPARE_ALLOW_PRIVATE_NETWORK), no key files on the server, no rclone remotes.
    const padmin = { instanceAdmin: false }
    for (const host of ['127.0.0.1', '192.168.1.10', 'localhost']) {
      assert.throws(() => prepareTarget('sftp', { host, user: 'u', password: 'x' }, ctx({ actor: padmin, allowPrivate: false })), (e: any) => e.code === 'private_address', host)
    }
    assert.throws(() => prepareTarget('ftp', { host: '10.0.0.5', user: 'u', password: 'x' }, ctx({ actor: padmin, allowPrivate: false })), (e: any) => e.code === 'private_address')
    assert.throws(() => prepareTarget('sftp', { host: 'h.example.com', user: 'u', auth: 'key', keyFile: '/root/.ssh/id_ed25519' }, ctx({ actor: padmin })), (e: any) => e.code === 'instance_admin_required')
    assert.throws(() => prepareTarget('rclone', { remote: 'x:y' }, ctx({ actor: padmin })), (e: any) => e.code === 'instance_admin_required')
    prepareTarget('sftp', { host: '192.168.1.10', user: 'u', password: 'x' }, ctx({ scope: 'server', projectId: '_instance', allowPrivate: true })) // server backups: a NAS on the LAN
    // Scopes: git and separe are project-only.
    assert.deepEqual(kindsFor('server').map((k) => k.kind), ['local', 's3', 'sftp', 'ftp', 'rclone'])
    assert.throws(() => prepareTarget('separe', { url: 'https://x.example', projectId: 'p', token: 't' }, ctx({ scope: 'server' })), /cannot be used for server backups/)
  })
})

// ------------------------------------------------------------------ end to end: snapshots and server backups through SFTP
describe('services', () => {
  test('a project snapshot to SFTP and back; a server backup to SFTP, verified', async () => {
    const f = fakeRclone()
    const oldPath = process.env.PATH
    process.env.PATH = `${f.dir}:${oldPath}`
    process.env.SEPARE_BACKUP_DIR = mk('typed-backupdir')
    resetRcloneVersionCache()
    try {
      const app = hostedApp(mk('typed-svc'))
      const { project } = await seedProject(app)
      const ops = dataops(app)
      const blob = ed25519Blob().toString('base64')
      const tgt = ops.createTarget(project.id, { name: 'box', kind: 'sftp', encrypt: true, config: { host: 'u1.your-storagebox.de', port: 23, user: 'u1', password: 'pw', hostKey: `ssh-ed25519 ${blob}`, path: 'separe/site' } })
      assert.equal(tgt.secrets.password.set, true)
      assert.ok(!JSON.stringify(tgt).includes('"pw"'), 'the API never shows the password')
      assert.ok(ops.kinds().some((k) => k.kind === 'sftp'))
      // The fake reaches "u1.your-storagebox.de" without DNS; the private-address guard resolves it, so allow private here.
      process.env.SEPARE_ALLOW_PRIVATE_NETWORK = '1'
      assert.equal((await ops.testTarget(project.id, tgt.id)).ok, true)
      const snap = await ops.snapshots.create(project.id, { target: 'box' })
      assert.ok(existsSync(join(f.root, 'separe/site/snapshots', snap.id, 'manifest.json')))
      const before = docsOf(app, project.id, 'production')
      const r = await ops.restore(project.id, snap.id, { target: 'box', author: 't' })
      assert.ok(r)
      assert.deepEqual(docsOf(app, project.id, 'production').map((d) => d._id).sort(), before.map((d) => d._id).sort())
      // Server backups use the same kind, the same code.
      const svc = serverBackups(app)
      svc.updateSettings({ media: false } as never)
      const st = svc.createTarget({ name: 'storagebox', kind: 'sftp', config: { host: 'u1.your-storagebox.de', port: 23, user: 'u1', password: 'pw', hostKey: `ssh-ed25519 ${blob}`, path: 'server' } })
      assert.equal(st.kind, 'sftp')
      svc.updateSettings({ localEnabled: false } as never) // so verify has to read the archive back through SFTP
      const run = await (await svc.run({ source: 'manual' })).done
      assert.equal(run.status, 'ok', run.error ?? '')
      const archive = svc.archives()[0]
      assert.ok(existsSync(join(f.root, 'server', 'server')), 'archives under <path>/server/')
      const v = await svc.verify(archive.id)
      assert.equal(v.ok, true, v.problems.join('; '))
      await svc.delete(archive.id)
      assert.deepEqual(readdirSync(join(f.root, 'server', 'server')), [], 'deleted from the SFTP target')
      const doc = await runDoctor({ app, offline: true, only: ['rclone'] })
      assert.equal(doc.checks[0].status, 'ok')
      assert.match(doc.checks[0].message, /rclone 1\.75\.2 \(used by sftp targets\)/)
    } finally {
      process.env.PATH = oldPath
      delete process.env.SEPARE_ALLOW_PRIVATE_NETWORK
      delete process.env.SEPARE_BACKUP_DIR
      resetRcloneVersionCache()
    }
  })

})
