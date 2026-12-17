// TES-775 (step 2): the opt-in updater. The daemon on its socket (the secret, the one request it takes, downgrades, the
// daily limit, a job with its rollback and its resume after a restart) with a fake runner; the release checks against
// a fake official channel; the server's client; the routes (instance admins, people only, step-up; Studio only for
// agents, with no start_update tool), the activity and the email of a finished job, and doctor's `updater` check. No
// network, no Docker.
import { test, describe, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, statSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { request, createServer } from 'node:http'
import { Updater } from '../src/updater/daemon.ts'
import { verifyRelease, provenanceStatement, OFFICIAL } from '../src/updater/channel.ts'
import { parseUpdateRequest, stableVersion, UpdaterError, type ReleaseCheck } from '../src/updater/protocol.ts'
import type { Runner, RunResult } from '../src/updater/runner.ts'
import { demux, dockerRunner, helperName, logsSince } from '../src/updater/runner.ts'
import { updaterStatus, updaterUpdate } from '../src/updater/client.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { VERSION } from '../src/version.ts'
import { recordUpdaterResults, updaterView, forgetUpdaterView, startUpdate, updateNotice } from '../src/updates/updater.ts'
import { upgradeNotesOf } from '../src/updates/notes.ts'
import { runDoctor } from '../src/setup/doctor.ts'
import { resetUpdateCache } from '../src/updates/check.ts'

const ROOT = resolve(import.meta.dirname, '..')
const tmp = mkdtempSync(join(tmpdir(), 'separe-updater-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
const dirFor = (name: string) => { const d = join(tmp, `${name}-${++n}`); mkdirSync(d, { recursive: true }); return d }
// Unix socket paths are limited to about 100 bytes, and the test runner's temp folder can be longer: sockets go to a
// short folder of their own (/tmp on Unix).
const socks = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'su-'))
after(() => rmSync(socks, { recursive: true, force: true }))
const sockFor = (name: string) => join(socks, `${name}${++n}.sock`)
const SECRET = 'a'.repeat(64)

const bump = (v: string, minor = 1) => { const [a, b] = v.split('.').map(Number); return `${a}.${b + minor}.0` }
const NEXT = bump(VERSION)

// ------------------------------------------------------------------------------------------------ a fake channel

const INSTALLER = '#!/usr/bin/env bash\necho installer\n'
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const INTEGRITY = `sha512-${createHash('sha512').update('tarball').digest('base64')}`

/** The answers of the official channel for `versions` (latest: the last), each overridable per URL. */
function channel(versions: string[], o: { workflow?: string; repository?: string; digest?: string; installer?: string; pinned?: string; noTag?: string; latest?: string } = {}) {
  const latest = o.latest ?? versions[versions.length - 1]
  const pkg = '@separecms%2Fserver'
  const routes = new Map<string, () => Response>()
  const j = (v: unknown, status = 200) => () => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } })
  const statement = {
    _type: 'https://in-toto.io/Statement/v1',
    subject: [{ name: 'pkg:npm/%40separecms/server', digest: { sha512: o.digest ?? Buffer.from(INTEGRITY.slice(7), 'base64').toString('hex') } }],
    predicateType: 'https://slsa.dev/provenance/v1',
    predicate: { buildDefinition: { externalParameters: { workflow: { ref: 'refs/heads/main', repository: o.repository ?? OFFICIAL.repository, path: o.workflow ?? OFFICIAL.workflow } } } },
  }
  for (const v of versions) {
    routes.set(`${OFFICIAL.registry}/${pkg}/${v}`, j({ name: '@separecms/server', version: v, dist: { integrity: INTEGRITY, attestations: { url: `${OFFICIAL.registry}/-/npm/v1/attestations/@separecms%2fserver@${v}` } } }))
    routes.set(`${OFFICIAL.registry}/-/npm/v1/attestations/@separecms%2fserver@${v}`, j({ attestations: [
      { predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1', bundle: { dsseEnvelope: { payload: Buffer.from('{}').toString('base64') } } },
      { predicateType: 'https://slsa.dev/provenance/v1', bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify(statement)).toString('base64') } } },
    ] }))
    if (o.noTag !== v) routes.set(`${OFFICIAL.githubApi}/git/ref/tags/v${v}`, j({ ref: `refs/tags/v${v}` }))
  }
  routes.set(`${OFFICIAL.registry}/-/package/${pkg}/dist-tags`, j({ latest }))
  const script = o.installer ?? INSTALLER
  routes.set(OFFICIAL.installer, () => new Response(script))
  routes.set(`${OFFICIAL.installer}.sha256`, () => new Response(`${sha256(script)}  install.sh\n`))
  routes.set(`${OFFICIAL.raw}/v${latest}/scripts/install.sh`, () => new Response(o.pinned ?? script))
  const seen: string[] = []
  const f = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    seen.push(url)
    const r = routes.get(url)
    return r ? r() : new Response('not found', { status: 404 })
  }) as typeof fetch
  return { fetch: f, seen }
}

describe('the release checks (official channel)', () => {
  test('a published release with provenance, its tag and the installer pass', async () => {
    const c = channel(['0.1.0', '0.2.0'])
    const r = await verifyRelease('0.2.0', '0.1.0', { fetch: c.fetch })
    assert.equal(r.version, '0.2.0')
    assert.equal(r.tag, 'v0.2.0')
    assert.equal(r.npm.provenance, true)
    assert.equal(r.npm.repository, OFFICIAL.repository)
    assert.equal(r.npm.workflow, OFFICIAL.workflow)
    assert.equal(r.installer.sha256, sha256(INSTALLER))
    assert.equal(r.installer.tag, 'v0.2.0')
    // Only the official hosts are asked.
    for (const u of c.seen) assert.ok(['registry.npmjs.org', 'api.github.com', 'raw.githubusercontent.com', 'separe.dev'].includes(new URL(u).host), u)
  })

  test('refused: a downgrade or the same version before any request; a bad version', async () => {
    const c = channel(['0.1.0', '0.2.0'])
    for (const [v, cur] of [['0.1.0', '0.2.0'], ['0.2.0', '0.2.0']]) {
      await assert.rejects(verifyRelease(v, cur, { fetch: c.fetch }), (e: UpdaterError) => e.code === 'update_not_newer' && e.status === 409 && !!e.hint)
    }
    assert.equal(c.seen.length, 0)
    await assert.rejects(verifyRelease('latest', '0.1.0', { fetch: c.fetch }), (e: UpdaterError) => e.code === 'invalid_version')
    await assert.rejects(verifyRelease('0.3.0-beta.1', '0.1.0', { fetch: c.fetch }), (e: UpdaterError) => e.code === 'invalid_version')
  })

  test('refused: a version not from the official channel', async () => {
    const at = (o: Parameters<typeof channel>[1], v = '0.2.0') => verifyRelease(v, '0.1.0', { fetch: channel(['0.1.0', '0.2.0'], o).fetch })
    await assert.rejects(verifyRelease('0.9.0', '0.1.0', { fetch: channel(['0.1.0', '0.2.0']).fetch }), (e: UpdaterError) => e.code === 'release_not_found' && e.status === 422)
    await assert.rejects(at({ repository: 'https://github.com/someone/fork' }), (e: UpdaterError) => e.code === 'release_unverified' && /someone\/fork/.test(e.message))
    await assert.rejects(at({ workflow: '.github/workflows/other.yml' }), (e: UpdaterError) => e.code === 'release_unverified' && /other\.yml/.test(e.message))
    await assert.rejects(at({ digest: 'ab'.repeat(64) }), (e: UpdaterError) => e.code === 'release_unverified' && /another tarball/.test(e.message))
    await assert.rejects(at({ noTag: '0.2.0' }), (e: UpdaterError) => e.code === 'release_unverified' && /tag v0\.2\.0/.test(e.message))
    await assert.rejects(at({ pinned: '#!/bin/sh\nevil\n' }), (e: UpdaterError) => e.code === 'release_unverified' && /not the one in the tag/.test(e.message))
    await assert.rejects(at({ latest: '0.1.0' }), (e: UpdaterError) => e.code === 'release_unverified' && /newer than the latest/.test(e.message))
    const offline = (async () => { throw new Error('ENOTFOUND') }) as unknown as typeof fetch
    await assert.rejects(verifyRelease('0.2.0', '0.1.0', { fetch: offline }), (e: UpdaterError) => e.code === 'channel_unreachable' && e.status === 503)
    assert.equal(provenanceStatement({ attestations: [{ predicateType: 'x' }] }), null)
  })
})

describe('the protocol', () => {
  test('only version, dryRun and requestedBy; stable versions only', () => {
    assert.deepEqual(parseUpdateRequest({ version: 'v0.2.0' }), { version: '0.2.0', dryRun: false, requestedBy: null })
    assert.throws(() => parseUpdateRequest({ version: '0.2.0', command: 'rm -rf /' }), (e: UpdaterError) => e.code === 'bad_request' && e.status === 400)
    assert.throws(() => parseUpdateRequest({ version: '0.2.0; reboot' }), (e: UpdaterError) => e.code === 'invalid_version')
    assert.throws(() => parseUpdateRequest(['0.2.0']), (e: UpdaterError) => e.code === 'bad_request')
    assert.equal(stableVersion('1.2.3'), '1.2.3')
    assert.equal(stableVersion('1.2'), null)
    assert.equal(parseUpdateRequest({ version: '0.2.0', requestedBy: 'x'.repeat(500) }).requestedBy!.length, 200)
  })

  test('the Docker log stream is demultiplexed; helper names are safe', () => {
    const out: string[] = [], err: string[] = []
    const push = demux((s) => out.push(s), (s) => err.push(s))
    const frame = (kind: number, text: string) => { const b = Buffer.from(text); const h = Buffer.alloc(8); h[0] = kind; h.writeUInt32BE(b.length, 4); return Buffer.concat([h, b]) }
    const all = Buffer.concat([frame(1, '{"ok":true}'), frame(2, 'progress\n')])
    push(all.subarray(0, 5)); push(all.subarray(5))
    assert.equal(out.join(''), '{"ok":true}')
    assert.equal(err.join(''), 'progress\n')
    assert.equal(helperName('upd_1/../x y'), 'separe-update-upd_1-..-x-y')
    // A resumed step follows the helper's log after the job's last line (Docker's seconds.nanoseconds), not from the start.
    assert.equal(logsSince('2026-12-17T19:07:21.500Z'), `&since=${Date.parse('2026-12-17T19:07:21Z') / 1000}.500000000`)
    assert.equal(logsSince('2026-12-17T19:07:21.007Z'), `&since=${Date.parse('2026-12-17T19:07:21Z') / 1000}.007000000`)
    assert.equal(logsSince(null), '')
    assert.equal(logsSince('not a date'), '')
  })
})

describe('the Docker runner (a fake Docker Engine on a socket)', () => {
  const frame = (kind: number, text: string) => { const b = Buffer.from(text); const h = Buffer.alloc(8); h[0] = kind; h.writeUInt32BE(b.length, 4); return Buffer.concat([h, b]) }
  /** Docker's API for one helper `h1`: the updater's own container runs `own.Image`, which may be gone. */
  async function engine(own: { Image: string; Config: { Image: string } }, images: string[]) {
    const seen: { created: string[]; logs: string[]; cmd: string[] | null } = { created: [], logs: [], cmd: null }
    const socket = sockFor('docker')
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (b) => chunks.push(b))
      req.on('end', () => {
        const url = new URL(req.url ?? '/', 'http://docker')
        const json = (status: number, body?: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)) }
        if (req.method === 'DELETE') return json(204)
        if (req.method === 'POST' && url.pathname === '/containers/create') {
          const body = JSON.parse(Buffer.concat(chunks).toString())
          seen.created.push(body.Image); seen.cmd = body.Cmd
          return images.includes(body.Image) ? json(201, { Id: 'h1' }) : json(404, { message: `No such image: ${body.Image}` })
        }
        if (req.method === 'POST' && url.pathname === '/containers/h1/start') return json(204)
        if (req.method === 'POST' && url.pathname === '/containers/h1/wait') return json(200, { StatusCode: 0 })
        if (req.method === 'GET' && url.pathname === '/containers/h1/logs') {
          seen.logs.push(url.search)
          res.writeHead(200); res.end(Buffer.concat([frame(2, '[6/7] Starting Separe\n'), frame(1, '{"ok":true,"backup":"/b"}\n')])); return
        }
        if (req.method === 'GET' && url.pathname.startsWith('/containers/separe-update-')) return json(200, { Id: 'h1' })
        if (req.method === 'GET' && url.pathname.startsWith('/containers/')) return json(200, own)
        json(404, { message: 'not found' })
      })
    })
    await new Promise<void>((r) => server.listen(socket, () => r()))
    return { socket, seen, close: () => new Promise<void>((r) => server.close(() => r())) }
  }

  test('a helper runs the host command from the updater\'s image; when its ID is gone (a rebuild of the same release), from its name', async () => {
    const d = await engine({ Image: 'sha256:gone', Config: { Image: 'separe:local' } }, ['separe:local'])
    try {
      const lines: string[] = []
      const r = await dockerRunner({ socket: d.socket }).run('upd_1-doctor-after', ['doctor', '--json', '--offline'], (l) => lines.push(l))
      assert.deepEqual(r, { code: 0, stdout: '{"ok":true,"backup":"/b"}\n' })
      assert.deepEqual(d.seen.created, ['sha256:gone', 'separe:local'])
      assert.deepEqual(d.seen.cmd, ['/usr/local/bin/separe-server', 'doctor', '--json', '--offline'])
      assert.deepEqual(lines, ['[6/7] Starting Separe'])
      assert.equal(d.seen.logs[0].includes('since='), false) // a new step follows its whole log
    } finally { await d.close() }
    const ok = await engine({ Image: 'sha256:abc', Config: { Image: 'separe:local' } }, ['sha256:abc'])
    try {
      assert.equal((await dockerRunner({ socket: ok.socket }).run('upd_1-upgrade', ['upgrade'], () => undefined)).code, 0)
      assert.deepEqual(ok.seen.created, ['sha256:abc']) // the ID first, when it is there
    } finally { await ok.close() }
    const none = await engine({ Image: 'sha256:gone', Config: { Image: 'sha256:gone' } }, [])
    try {
      const lines: string[] = []
      assert.equal((await dockerRunner({ socket: none.socket }).run('upd_1-upgrade', ['upgrade'], (l) => lines.push(l))).code, 125)
      assert.match(lines[0], /could not create the helper container: No such image/)
    } finally { await none.close() }
  })

  test('a resumed step follows the helper from the job\'s last line on', async () => {
    const d = await engine({ Image: 'sha256:abc', Config: { Image: 'separe:local' } }, ['sha256:abc'])
    try {
      const r = await dockerRunner({ socket: d.socket }).resume('upd_1-upgrade', () => undefined, '2026-12-17T19:07:21.500Z')
      assert.equal(r?.code, 0)
      assert.match(d.seen.logs[0], new RegExp(`since=${Date.parse('2026-12-17T19:07:21Z') / 1000}\\.500000000`))
    } finally { await d.close() }
  })
})

// ------------------------------------------------------------------------------------------------ the daemon

interface Script { [step: string]: (args: string[]) => RunResult | Promise<RunResult> }
function fakeRunner(script: Script, resume?: Runner['resume']) {
  const calls: { name: string; args: string[] }[] = []
  const runner: Runner = {
    kind: 'docker',
    async run(name, args, onLine) { calls.push({ name, args }); onLine(`ran ${args.join(' ')}`); const step = name.replace(/^upd_[0-9a-f]+-/, ''); return (script[step] ?? (() => ({ code: 0, stdout: '' })))(args) },
    resume: resume ?? (async () => null),
  }
  return { runner, calls }
}
const doctorReport = (fail: string[] = []) => ({ code: fail.length ? 1 : 0, stdout: JSON.stringify({ checks: [{ id: 'database', status: 'ok' }, ...fail.map((id) => ({ id, status: 'fail' }))] }) })
const release = (version: string): ReleaseCheck => ({ version, tag: `v${version}`, npm: { integrity: INTEGRITY, provenance: true, repository: OFFICIAL.repository, workflow: OFFICIAL.workflow, ref: 'refs/heads/main' }, installer: { url: OFFICIAL.installer, sha256: sha256(INSTALLER), tag: `v${version}` }, checkedAt: new Date().toISOString() })

/** A daemon with a fake server (its /healthz version is `server.version`) and a fake runner. */
function daemon(script: Script, o: { verify?: (v: string, c: string | null) => Promise<ReleaseCheck>; stateDir?: string; now?: () => number; resume?: Runner['resume'] } = {}) {
  const server = { version: '0.1.0' as string | null }
  const f = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url.endsWith('/healthz')) return server.version ? new Response(JSON.stringify({ ok: true, version: server.version })) : new Response('{}', { status: 503 })
    return new Response('', { status: 404 })
  }) as typeof fetch
  const { runner, calls } = fakeRunner(script, o.resume)
  const stateDir = o.stateDir ?? dirFor('state')
  const socket = sockFor('u')
  const lines: string[] = []
  const u = new Updater({ secret: SECRET, socket, stateDir, runner, serverUrl: 'http://separe.test', version: '0.1.0', fetch: f, verify: o.verify ?? (async (v) => release(v)),
    healthTimeoutMs: 200, healthIntervalMs: 10, log: (l) => lines.push(l), now: o.now })
  return { u, server, calls, socket, stateDir, lines }
}

/** A raw request on the socket (any path, method, body and authorization). */
function raw(socket: string, method: string, path: string, o: { auth?: string | null; body?: string } = {}): Promise<{ status: number; json: any }> {
  return new Promise((resolveP, reject) => {
    const headers: Record<string, string> = {}
    if (o.auth !== null) headers.authorization = o.auth ?? `Bearer ${SECRET}`
    const req = request({ socketPath: socket, method, path, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (b) => chunks.push(b))
      res.on('end', () => { const t = Buffer.concat(chunks).toString(); let json: any; try { json = JSON.parse(t) } catch { json = t }; resolveP({ status: res.statusCode ?? 0, json }) })
    })
    req.on('error', reject)
    if (o.body !== undefined) req.write(o.body)
    req.end()
  })
}

describe('the updater daemon', () => {
  test('a wrong or missing secret is 401 on every path; the socket is 0600; short secrets are refused', async () => {
    const d = daemon({})
    await d.u.listen()
    try {
      assert.equal(statSync(d.socket).mode & 0o777, 0o600)
      for (const [method, path] of [['GET', '/v1/status'], ['POST', '/v1/update'], ['GET', '/v1/exec'], ['DELETE', '/']]) {
        for (const auth of [null, 'Bearer wrong', `Bearer ${SECRET}x`, `Basic ${SECRET}`]) {
          const r = await raw(d.socket, method, path, { auth, body: method === 'POST' ? JSON.stringify({ version: NEXT }) : undefined })
          assert.equal(r.status, 401, `${method} ${path} ${auth}`)
          assert.equal(r.json.error.code, 'updater_unauthorized')
          assert.ok(r.json.error.hint)
        }
      }
      assert.equal(d.calls.length, 0, 'nothing ran')
      // The server's client with a wrong secret gets the same code.
      await assert.rejects(updaterStatus({ socket: d.socket, secret: 'b'.repeat(64) }), (e: any) => e.code === 'updater_unauthorized' && e.status === 401)
    } finally { await d.u.close() }
    assert.throws(() => new Updater({ secret: 'short', socket: sockFor('s'), stateDir: dirFor('s'), runner: fakeRunner({}).runner, serverUrl: 'http://x', version: '0' }), /at least 32/)
  })

  test('anything but status and update is refused: other paths, methods, fields, big bodies', async () => {
    const d = daemon({})
    await d.u.listen()
    try {
      assert.equal((await raw(d.socket, 'GET', '/v1/exec')).status, 404)
      assert.equal((await raw(d.socket, 'GET', '/v1/update')).status, 405)
      assert.equal((await raw(d.socket, 'POST', '/v1/status')).status, 405)
      const extra = await raw(d.socket, 'POST', '/v1/update', { body: JSON.stringify({ version: '0.2.0', args: ['--source', '/tmp/evil'] }) })
      assert.equal(extra.status, 400)
      assert.equal(extra.json.error.code, 'bad_request')
      const cmd = await raw(d.socket, 'POST', '/v1/update', { body: JSON.stringify({ version: '0.2.0 --source /tmp' }) })
      assert.equal(cmd.json.error.code, 'invalid_version')
      assert.equal((await raw(d.socket, 'POST', '/v1/update', { body: '{"version":"' + 'x'.repeat(5000) + '"}' })).status, 413)
      assert.equal((await raw(d.socket, 'POST', '/v1/update', { body: 'not json' })).status, 400)
      assert.equal(d.calls.length, 0)
    } finally { await d.u.close() }
  })

  test('a downgrade and an unverified release are refused before anything runs; a dry run only checks', async () => {
    const c = channel(['0.1.0', '0.2.0', '0.3.0'], { repository: 'https://github.com/someone/fork' })
    const d = daemon({}, { verify: (v, cur) => verifyRelease(v, cur, { fetch: c.fetch }) })
    d.server.version = '0.2.0'
    await d.u.listen()
    try {
      const ep = { socket: d.socket, secret: SECRET }
      await assert.rejects(updaterUpdate(ep, { version: '0.1.0' }), (e: any) => e.code === 'update_not_newer' && e.status === 409)
      await assert.rejects(updaterUpdate(ep, { version: '0.3.0' }), (e: any) => e.code === 'release_unverified' && e.status === 422)
      assert.equal(d.calls.length, 0)
    } finally { await d.u.close() }
    const ok = daemon({})
    await ok.u.listen()
    try {
      const plan = await updaterUpdate({ socket: ok.socket, secret: SECRET }, { version: '0.2.0', dryRun: true }) as any
      assert.equal(plan.dryRun, true)
      assert.equal(plan.from, '0.1.0')
      assert.equal(plan.release.tag, 'v0.2.0')
      assert.ok(plan.steps.length >= 3)
      assert.equal(ok.calls.length, 0)
      assert.equal(ok.u.status().job, null)
      // The server does not answer: no update.
      ok.server.version = null
      await assert.rejects(updaterUpdate({ socket: ok.socket, secret: SECRET }, { version: '0.2.0' }), (e: any) => e.code === 'server_unreachable')
    } finally { await ok.u.close() }
  })

  test('an update: doctor, the installer with the pinned checksum, healthz, doctor; then the history', async () => {
    let d!: ReturnType<typeof daemon>
    d = daemon({
      'doctor-before': () => doctorReport(['email']),
      upgrade: (args) => { d.server.version = '0.2.0'; return { code: 0, stdout: `progress\n${JSON.stringify({ ok: true, action: 'upgrade', version: 'v0.2.0', backup: '/data/backups/server/upgrade.separe-backup' })}` } },
      'doctor-after': () => doctorReport(['email']),
    })
    await d.u.listen()
    try {
      const r = await updaterUpdate({ socket: d.socket, secret: SECRET }, { version: '0.2.0', requestedBy: 'owner@example.com' }) as any
      assert.equal(r.job.version, '0.2.0')
      assert.equal(r.job.from, '0.1.0')
      await d.u.idle()
      const s = await updaterStatus({ socket: d.socket, secret: SECRET })
      assert.equal(s.busy, false)
      assert.equal(s.job!.outcome, 'updated')
      assert.equal(s.job!.backup, '/data/backups/server/upgrade.separe-backup')
      assert.deepEqual(s.job!.failingBefore, ['email'])
      assert.deepEqual(s.job!.newFailures, [])
      assert.deepEqual(d.calls.map((c) => c.args[0]), ['doctor', 'upgrade', 'doctor'])
      assert.deepEqual(d.calls[1].args, ['upgrade', '--version', 'v0.2.0', '--yes', '--json', '--installer-sha256', sha256(INSTALLER)])
      assert.ok(s.job!.log.some((l) => /requested by owner@example\.com/.test(l.text)))
      assert.equal(s.history[0].outcome, 'updated')
      assert.equal(s.history[0].requestedBy, 'owner@example.com')
      // State on disk, private.
      assert.equal(statSync(join(d.stateDir, 'job.json')).mode & 0o777, 0o600)
    } finally { await d.u.close() }
  })

  test('rollback: when the new version is not healthy, or doctor finds a new failure; a failed installer before the switch changes nothing', async () => {
    // The new version never answers: rollback.
    let d!: ReturnType<typeof daemon>
    d = daemon({ upgrade: () => ({ code: 0, stdout: JSON.stringify({ ok: true, backup: '/data/b1' }) }), rollback: () => { d.server.version = '0.1.0'; return { code: 0, stdout: JSON.stringify({ ok: true }) } } })
    await d.u.listen()
    try {
      await updaterUpdate({ socket: d.socket, secret: SECRET }, { version: '0.2.0' })
      await d.u.idle()
      const j = d.u.status().job!
      assert.equal(j.outcome, 'rolled_back')
      assert.equal(j.error, 'update_rolled_back')
      assert.deepEqual(d.calls.at(-1)!.args, ['upgrade', '--rollback', '--yes', '--json'])
    } finally { await d.u.close() }
    // Doctor finds a failure that was not there before: rollback.
    let e!: ReturnType<typeof daemon>
    e = daemon({ 'doctor-before': () => doctorReport(), upgrade: () => { e.server.version = '0.2.0'; return { code: 0, stdout: '{"ok":true,"backup":"/data/b2"}' } }, 'doctor-after': () => doctorReport(['database']), rollback: () => { e.server.version = '0.1.0'; return { code: 0, stdout: '{"ok":true}' } } })
    await e.u.listen()
    try {
      await updaterUpdate({ socket: e.socket, secret: SECRET }, { version: '0.2.0' })
      await e.u.idle()
      assert.equal(e.u.status().job!.outcome, 'rolled_back')
      assert.deepEqual(e.u.status().job!.newFailures, ['database'])
    } finally { await e.u.close() }
    // The installer fails before it switched (no backup): nothing to roll back.
    const f = daemon({ upgrade: () => ({ code: 1, stdout: JSON.stringify({ ok: false, error: 'Building the image failed.', hint: 'Run it again' }) }) })
    await f.u.listen()
    try {
      await updaterUpdate({ socket: f.socket, secret: SECRET }, { version: '0.2.0' })
      await f.u.idle()
      const j = f.u.status().job!
      assert.equal(j.outcome, 'unchanged')
      assert.equal(j.error, 'installer_failed')
      assert.equal(j.hint, 'Run it again')
      assert.ok(!f.calls.some((c) => c.args.includes('--rollback')))
    } finally { await f.u.close() }
    // The rollback fails too: the job says what to run by hand.
    const g = daemon({ upgrade: () => ({ code: 1, stdout: '{"ok":false,"error":"healthz","backup":"/data/b3"}' }), rollback: () => ({ code: 1, stdout: '{"ok":false,"error":"restore failed"}' }) })
    g.server.version = '0.1.0'
    await g.u.listen()
    try {
      await updaterUpdate({ socket: g.socket, secret: SECRET }, { version: '0.2.0' })
      g.server.version = null
      await g.u.idle()
      const j = g.u.status().job!
      assert.equal(j.outcome, 'failed')
      assert.equal(j.error, 'rollback_failed')
      assert.match(j.hint!, /upgrade --rollback/)
    } finally { await g.u.close() }
  })

  test('one job at a time; three a day; a restarted updater carries the job on', async () => {
    let release1!: () => void
    const gate = new Promise<void>((r) => { release1 = r })
    let d!: ReturnType<typeof daemon>
    let clock = Date.parse('2026-12-14T10:00:00Z')
    d = daemon({ upgrade: async () => { await gate; d.server.version = '0.2.0'; return { code: 0, stdout: '{"ok":true,"backup":"/b"}' } } }, { now: () => clock })
    await d.u.listen()
    const ep = { socket: d.socket, secret: SECRET }
    try {
      await updaterUpdate(ep, { version: '0.2.0' })
      await assert.rejects(updaterUpdate(ep, { version: '0.2.0' }), (e: any) => e.code === 'update_in_progress' && e.status === 409)
      release1()
      await d.u.idle()
      // Two more today (each a fresh server version), then the fourth is refused; the next day it is allowed.
      for (const v of ['0.3.0', '0.4.0']) {
        d.server.version = bump(v, -1)
        const script = d.calls.length
        void script
        await updaterUpdate(ep, { version: v })
        await d.u.idle()
      }
      d.server.version = '0.4.0'
      await assert.rejects(updaterUpdate(ep, { version: '0.5.0' }), (e: any) => e.code === 'update_rate_limited' && e.status === 429)
      // A dry run is not counted.
      assert.equal(((await updaterUpdate(ep, { version: '0.5.0', dryRun: true })) as any).dryRun, true)
      clock += 25 * 3600e3
      await updaterUpdate(ep, { version: '0.5.0' })
      await d.u.idle()
    } finally { await d.u.close() }

    // A job left in the confirming phase (the installer replaced the updater's container): a new updater on the same
    // state finishes it.
    const state = dirFor('resume')
    const first = daemon({ upgrade: () => new Promise<RunResult>(() => { /* replaced half way: never returns */ }) }, { stateDir: state })
    await first.u.listen()
    await updaterUpdate({ socket: first.socket, secret: SECRET }, { version: '0.2.0' })
    await new Promise((r) => setTimeout(r, 50))
    await first.u.close()
    const saved = JSON.parse(readFileSync(join(state, 'job.json'), 'utf8'))
    assert.equal(saved.phase, 'updating')
    // The new updater follows the same helper (the installer) from the job's last line on: the lines the first one
    // logged are not repeated, and the installer's result still counts.
    const resumed: { name: string; since: string | null | undefined }[] = []
    const second = daemon({ 'doctor-after': () => doctorReport() }, { stateDir: state, resume: async (name, onLine, since) => {
      resumed.push({ name, since }); onLine('[6/7] Starting Separe'); return { code: 0, stdout: '{"ok":true,"backup":"/b"}' }
    } })
    second.server.version = '0.2.0' // the installer finished meanwhile
    await second.u.listen()
    try {
      await second.u.idle()
      const j = second.u.status().job!
      assert.equal(j.outcome, 'updated')
      assert.ok(j.log.some((l) => /restarted during the job/.test(l.text)))
      assert.deepEqual(resumed, [{ name: `${saved.id}-upgrade`, since: saved.log.at(-1).at }])
      assert.equal(j.log.filter((l) => l.text.startsWith('ran upgrade')).length, 1) // the first updater's line, once
      assert.equal(j.backup, '/b')
    } finally { await second.u.close() }
  })
})

// ------------------------------------------------------------------------------------------------ the server's side

describe('the server: routes, MCP start_update, activity, email, doctor', () => {
  const dir = dirFor('http')
  const prev = { secret: process.env.SEPARE_UPDATER_SECRET, socket: process.env.SEPARE_UPDATER_SOCKET, check: process.env.SEPARE_UPDATE_CHECK }
  let d!: ReturnType<typeof daemon>
  let app: App, http: ReturnType<typeof createHttpApp>
  let cookie = '', csrf = '', pid = ''
  before(async () => {
    d = daemon({ upgrade: () => { d.server.version = NEXT; return { code: 0, stdout: '{"ok":true,"backup":"/data/b"}' } } })
    d.server.version = VERSION
    await d.u.listen()
    process.env.SEPARE_UPDATER_SECRET = SECRET
    process.env.SEPARE_UPDATER_SOCKET = d.socket
    process.env.SEPARE_UPDATE_CHECK = 'off' // no update check: the server leaves the release checks to the updater
    resetUpdateCache()
    app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://localhost:4498' }))
    app.setupToken = 'setup-updater'
    http = createHttpApp(app)
  })
  after(async () => {
    await d.u.close()
    for (const [k, v] of [['SEPARE_UPDATER_SECRET', prev.secret], ['SEPARE_UPDATER_SOCKET', prev.socket], ['SEPARE_UPDATE_CHECK', prev.check]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v
    }
  })
  async function call(method: string, path: string, opts: { body?: unknown; token?: string; anon?: boolean; session?: { cookie: string; csrf: string } } = {}) {
    const headers: Record<string, string> = {}
    const s = opts.session ?? { cookie, csrf }
    if (opts.token) headers.authorization = `Bearer ${opts.token}`
    else if (!opts.anon && s.cookie) { headers.cookie = s.cookie; headers['x-csrf-token'] = s.csrf }
    if (opts.body !== undefined) headers['content-type'] = 'application/json'
    const res = await http.request(`http://localhost:4498${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) })
    const set = res.headers.get('set-cookie')
    const text = await res.text()
    let json: any
    try { json = JSON.parse(text) } catch { json = text }
    return { status: res.status, json, cookie: (set && /^separe_session(_\d+)?=/.test(set)) ? set.split(';')[0] : '' }
  }
  const PASSWORD = 'orbit-lantern-quiet-maple7'

  test('GET /v1/instance/updates shows the updater; a dry run checks; the update needs a step-up confirmation', async () => {
    const ok = await call('POST', '/v1/auth/setup', { anon: true, body: { setupToken: 'setup-updater', email: 'owner@upd.test', password: PASSWORD, name: 'Owner', projectName: 'Site' } })
    assert.equal(ok.status, 201, JSON.stringify(ok.json))
    cookie = ok.cookie; csrf = ok.json.csrfToken; pid = ok.json.project.id
    const view = await call('GET', '/v1/instance/updates')
    assert.equal(view.status, 200, JSON.stringify(view.json))
    assert.equal(view.json.updater.installed, true)
    assert.equal(view.json.updater.reachable, true)
    assert.equal(view.json.updater.version, '0.1.0')
    assert.equal(view.json.updater.busy, false)
    const dry = await call('POST', '/v1/instance/updates/start', { body: { version: NEXT, dryRun: true } })
    assert.equal(dry.status, 200, JSON.stringify(dry.json))
    assert.equal(dry.json.dryRun, true)
    assert.equal(dry.json.plan.release.version, NEXT)
    assert.equal(d.calls.length, 0)
    // Not newer: refused by the server before the updater is asked.
    const down = await call('POST', '/v1/instance/updates/start', { body: { version: '0.0.1', currentPassword: PASSWORD } })
    assert.equal(down.status, 409)
    assert.equal(down.json.error.code, 'update_not_newer')
    assert.ok(down.json.error.hint)
    // The real update asks for the password first.
    const noStep = await call('POST', '/v1/instance/updates/start', { body: { version: NEXT } })
    assert.equal(noStep.status, 403, JSON.stringify(noStep.json))
    assert.match(noStep.json.error.code, /step_up|reauth/)
    const go = await call('POST', '/v1/instance/updates/start', { body: { version: NEXT, currentPassword: PASSWORD } })
    assert.equal(go.status, 202, JSON.stringify(go.json))
    assert.equal(go.json.job.version, NEXT)
    assert.equal(go.json.job.requestedBy, 'owner@upd.test')
    // Editors see the notice while it runs (version and phase, not who asked).
    forgetUpdaterView(app)
    const notice = await updateNotice(app)
    if (notice) { assert.equal(notice.version, NEXT); assert.ok(!('requestedBy' in notice)) }
    await d.u.idle()
    // The finished job: recorded once (activity) and mailed to instance admins.
    forgetUpdaterView(app)
    assert.equal(await recordUpdaterResults(app), 1)
    assert.equal(await recordUpdaterResults(app), 0, 'once')
    ;(app.admin.db as unknown as { flush?: () => void }).flush?.()
    const started = await call('GET', '/v1/instance/activity?action=instance.update_started')
    assert.equal(started.status, 200, JSON.stringify(started.json))
    assert.equal(started.json.events[0].details.version, NEXT)
    const finished = await call('GET', '/v1/instance/activity?action=instance.update_finished')
    assert.equal(finished.json.events.length, 1)
    assert.equal(finished.json.events[0].details.outcome, 'updated')
    assert.match(finished.json.events[0].summary, new RegExp(`Updated from ${VERSION.replace(/\./g, '\\.')} to`))
    assert.equal(await updateNotice(app), null)
  })

  test('denied: anonymous, editors, project tokens; agents through call_api are studio_only', async () => {
    const body = { version: NEXT, dryRun: true }
    assert.equal((await call('POST', '/v1/instance/updates/start', { anon: true, body })).status, 401)
    assert.equal((await call('GET', '/v1/instance/updates/notice', { anon: true })).status, 401)
    app.admin.createUser({ email: 'editor@upd.test', name: 'E', passwordHash: await hashPassword(PASSWORD) })
    const login = await call('POST', '/v1/auth/login', { anon: true, body: { email: 'editor@upd.test', password: PASSWORD } })
    const editor = { cookie: login.cookie, csrf: login.json.csrfToken }
    const denied = await call('POST', '/v1/instance/updates/start', { session: editor, body })
    assert.equal(denied.status, 403)
    assert.equal(denied.json.error.code, 'forbidden')
    // Editors read the notice only.
    const notice = await call('GET', '/v1/instance/updates/notice', { session: editor })
    assert.equal(notice.status, 200)
    assert.ok('update' in notice.json)
    assert.equal((await call('GET', '/v1/instance/updates/notes?version=' + NEXT, { session: editor })).status, 403)
    const tok = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: PASSWORD, label: 'admin token', permissions: ['admin'] } })
    assert.equal((await call('POST', '/v1/instance/updates/start', { token: tok.json.secret, body })).status, 403)
    const pat = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: PASSWORD, label: 'owner agent' } })
    // Agent tokens work on MCP only; call_api reaches the route, and updating the server is Studio only for agents
    // (TES-856): studio_only with the Studio address, the dry run too.
    assert.equal((await call('POST', '/v1/instance/updates/start', { token: pat.json.secret, body })).status, 401)
    for (const b of [{ version: NEXT }, body]) {
      const viaApi = await call('POST', '/mcp?toolsets=all', { token: pat.json.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'POST', path: '/v1/instance/updates/start', body: b } } } })
      const text = viaApi.json.result.content[0].text as string
      const err = JSON.parse(text).error
      assert.equal(err.code, 'studio_only', text)
      assert.match(err.details.url, /\/admin\/instance\/updates$/)
    }
  })

  test('MCP: start_update is not a tool; an instance admin\'s agent cannot start an update, a person in the Studio can', async () => {
    const pat = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: PASSWORD, label: 'updater agent' } })
    assert.equal(pat.status, 201, JSON.stringify(pat.json))
    const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json
    const tools = (await rpc(pat.json.secret, 'tools/list')).result.tools as { name: string }[]
    assert.ok(!tools.some((t) => t.name === 'start_update'), 'not listed for an instance admin\'s agent')
    const before = d.calls.length
    for (const args of [{ version: bump(NEXT), dryRun: true }, { version: bump(NEXT) }]) {
      const r = await rpc(pat.json.secret, 'tools/call', { name: 'start_update', arguments: args })
      assert.equal(r.error?.data?.code, 'unknown_tool', JSON.stringify(r))
    }
    assert.equal(d.calls.length, before, 'nothing ran')
    assert.equal(d.u.status().busy, false)
    // The Studio route stays a person's: the owner's dry run answers the plan.
    const person = await call('POST', '/v1/instance/updates/start', { body: { version: bump(NEXT), dryRun: true } })
    assert.equal(person.status, 200, JSON.stringify(person.json))
    assert.equal(person.json.dryRun, true)
    assert.equal(d.calls.length, before, 'a dry run asks the updater nothing')
    // A project token's agent does not see it either.
    const tok = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: PASSWORD, label: 'agent', permissions: ['admin'] } })
    assert.ok(!((await rpc(tok.json.secret, 'tools/list')).result.tools as { name: string }[]).some((t) => t.name === 'start_update'))
  })

  test('without an updater: updater_not_installed with the command; doctor\'s updater check', async () => {
    const none = await updaterView(app, { endpoint: null })
    assert.equal(none.installed, false)
    await assert.rejects(startUpdate(app, { version: NEXT, actor: { kind: 'system' } as any, by: 'x', via: 'api' }, { endpoint: null }), (e: any) => e.code === 'updater_not_installed' && e.status === 409 && !!e.hint)
    const down = await updaterView(app, { endpoint: { socket: sockFor('m'), secret: SECRET } })
    assert.equal(down.reachable, false)
    assert.equal(down.problem!.code, 'updater_unreachable')
    assert.ok(down.problem!.hint)
    const report = await runDoctor({ env: { ...process.env, SEPARE_DATA_DIR: dir }, only: ['updater'], offline: true } as any)
    const check = report.checks.find((c: any) => c.id === 'updater')
    assert.ok(check, JSON.stringify(report.checks.map((c: any) => c.id)))
    assert.equal(check.status, 'ok', JSON.stringify(check))
    assert.match(check.message, /answers/)
  })
})

test('the Upgrade notes section of a release', () => {
  const md = '# 0.200.0\n\n## Added\n- x\n\n## Upgrade notes\n\n- Rename `foo` to `bar`.\n\n## Security\n- y\n'
  assert.equal(upgradeNotesOf(md), '- Rename `foo` to `bar`.')
  assert.equal(upgradeNotesOf('# 0.1.0\n\n## Fixed\n- z\n'), null)
  void ROOT
})
