// TES-355: the update check (versions, registry answers, cache and the daily limit, release notes), GET
// /v1/instance/updates and MCP get_instance_status { part: "updates" } (instance admins only), and `separe-server upgrade` against a fake npm
// install (a local tarball, a fake `npm` on the PATH; no network).
import { test, describe, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, readdirSync, copyFileSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { compareVersions, changeKind, normalizeVersion, isNewer } from '../src/lib/semver.ts'
import { parseChangelog, parseNotesBody, summarizeNotes, entryTitle, notesSpan } from '../src/updates/notes.ts'
import { checkForUpdates, resetUpdateCache, viewOf, parsePackument, DEFAULT_UPDATE_SOURCE } from '../src/updates/check.ts'
import { detectInstall, hostCommandLine, upgradeSteps } from '../src/updates/install.ts'
import { updatesView } from '../src/server/routes/updates.ts'
import { planUpgrade, npmInstallCommand, renderPlan, upgradeCli } from '../src/cli/upgrade.ts'
import { flat, inProcess, withEnv } from './cli-helpers.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { SQLITE_ONLY } from './engines.ts'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { migrationsDir } from '../src/store/migrations.ts'
import { sqliteScratch, squashMigrations } from '../scripts/squash-migrations.mjs'
import type { AddressInfo } from 'node:net'

/** A free port for the servers the upgrades look for or start: a fixed one fails when another program holds it. */
const PORT = await new Promise<string>((done) => { const s = createServer().listen(0, () => { const { port } = s.address() as AddressInfo; s.close(() => done(String(port))) }) })

const ROOT = resolve(import.meta.dirname, '..')
const CLI = join(ROOT, 'src', 'cli.ts')
const tmp = mkdtempSync(join(tmpdir(), 'separe-updates-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
const dirFor = (name: string) => { const d = join(tmp, name); mkdirSync(d, { recursive: true }); return d }

// ------------------------------------------------------------------------------------------------ a fake registry

type Reply = { status?: number; body?: unknown; delay?: number; raw?: string }
let reply: Reply = {}
let hits = 0
let registry: Server
let REGISTRY = ''
before(async () => {
  registry = createServer((req, res) => {
    hits++
    const send = () => {
      if (reply.raw !== undefined) { res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' }).end(reply.raw); return }
      res.writeHead(reply.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body ?? {}))
    }
    if (reply.delay) setTimeout(send, reply.delay); else send()
  })
  await new Promise<void>((r) => registry.listen(0, '127.0.0.1', () => r()))
  REGISTRY = `http://127.0.0.1:${(registry.address() as { port: number }).port}/@separecms%2fserver`
})
after(() => { registry.closeAllConnections(); registry.close() })

const NOTES_031 = '### Security\n- **Session cookies** are rotated on sign-in.\n\n### Added\n- **Update check.** Admins learn about releases.\n\n### Changed\n- **Tokens:** the prefix changed. Migration: create new tokens.\n'
const packument = (versions: Record<string, { deprecated?: string }>, latest: string, extra: Record<string, unknown> = {}) =>
  ({ name: '@separecms/server', 'dist-tags': { latest }, versions: Object.fromEntries(Object.entries(versions).map(([v, m]) => [v, { name: '@separecms/server', version: v, ...m }])), ...extra })

// ------------------------------------------------------------------------------------------------ versions and notes

describe('versions', () => {
  test('semver precedence and the change kind', () => {
    assert.ok(compareVersions('0.31.0', '0.30.9') > 0)
    assert.ok(compareVersions('1.0.0', '1.0.0-rc.2') > 0)
    assert.ok(compareVersions('1.0.0-rc.10', '1.0.0-rc.2') > 0)
    assert.ok(compareVersions('1.0.0-alpha', '1.0.0-1') > 0) // alphanumeric identifiers sort after numeric ones
    assert.equal(compareVersions('v0.30.0', '0.30.0+build.1'), 0)
    assert.equal(normalizeVersion('v1.2.3'), '1.2.3')
    assert.equal(normalizeVersion('1.2'), null)
    assert.equal(isNewer('0.30.1', '0.30.0'), true)
    assert.equal(changeKind('0.30.0', '0.31.0'), 'minor')
    assert.equal(changeKind('0.30.0', '0.30.2'), 'patch')
    assert.equal(changeKind('1.2.0', '2.0.0'), 'major')
    assert.equal(changeKind('1.0.0-rc.1', '1.0.0'), 'prerelease')
    assert.equal(changeKind('0.31.0', '0.30.0'), 'none')
  })

  test('the notes parser: changelog sections, highlights and the security count', () => {
    const md = `# Changelog\n\n## [Unreleased]\n\n## [0.31.0] - 2026-11-20\n\n${NOTES_031}\n## [0.30.1] - 2026-11-14\n\n### Fixed\n- A [link](https://x) fix. More words.\n\n## [0.30.0] - 2026-11-13\n\n### Removed\n- **Old flag.**\n`
    const all = parseChangelog(md)
    assert.deepEqual(all.map((r) => r.version), ['0.31.0', '0.30.1', '0.30.0'])
    assert.equal(all[0].date, '2026-11-20')
    const span = notesSpan(all, '0.30.0', '0.31.0')
    assert.deepEqual(span.map((r) => r.version), ['0.31.0', '0.30.1'])
    const s = summarizeNotes(span.map((r) => r.sections))
    assert.equal(s.security, 1)
    assert.equal(s.changed, 1)
    assert.deepEqual(s.breaking, [], 'TES-775: the entries under Breaking, for the Update dialog (none here)')
    assert.equal(s.highlights[0], 'Security: Session cookies')
    assert.ok(s.highlights.includes('Update check'))
    assert.ok(s.highlights.includes('A link fix'))
    assert.equal(summarizeNotes([all[2].sections]).removed, 1)
    assert.equal(entryTitle('**Tokens:** the prefix'), 'Tokens')
    // The short changelog: one-line entries and a link to the detailed notes. Releases up to 0.96 led some entries with
    // a Breaking label; the highlight is the entry without it.
    const short = parseNotesBody('### Added\n- **Audio field:** upload audio with chapters.\n\n### Changed\n- **Breaking:** the SEO options `types` become `appliesTo`; private types never get SEO ([migration](https://x/docs/releases/0.54.0.md#changed)).\n\n### Plugins\n- **SEO** (`seo`) 2.1.0 → 3.0.0\n\n[Detailed notes for 0.54.0](https://x/docs/releases/0.54.0.md)\n')
    const ss = summarizeNotes([short])
    assert.deepEqual(ss.highlights, ['Audio field', 'the SEO options `types` become `appliesTo`; private types never get SEO'])
    assert.equal(entryTitle('**Breaking:** demo reseed needed (migration).'), 'demo reseed needed')
    // TES-775: highlights are plain text: bold and italics inside an entry lose their marks, `code` keeps them, a
    // sentence end inside `code` is not one, and a cut never leaves half a code span.
    assert.equal(entryTitle('New steps: **Notify people** and *Find documents* (`a_b_c`, `**x**`). More.'), 'New steps: Notify people and Find documents (`a_b_c`, `**x**`)')
    assert.equal(entryTitle('`POST /v1/x { name, visibility? }` creates a dataset. More.'), '`POST /v1/x { name, visibility? }` creates a dataset')
    const long = entryTitle(`${'word '.repeat(30)}**bold ends late** and \`code that is cut in half by the limit\` here`)
    assert.ok(long.endsWith('…') && !long.includes('*') && (long.match(/`/g)?.length ?? 0) % 2 === 0, long)
    // Garbage never throws.
    assert.deepEqual(parseChangelog(''), [])
    assert.deepEqual(summarizeNotes([parseNotesBody('<html>nope</html>')]).highlights, [])
    assert.deepEqual(summarizeNotes([parseNotesBody('### Security\n- **Tokens are hashed.** Old ones too.\n- Links in [emails](https://x) expire. More.\n')]).fixes, ['Tokens are hashed', 'Links in emails expire'])
    // A breaking change leads the highlights, before Security.
    assert.deepEqual(summarizeNotes([parseNotesBody('### Breaking\n- **The `audio` option is now `accept`.** Rename it.\n\n### Security\n- Tokens are hashed.\n\n### Added\n- A field.\n')]).highlights,
      ['Breaking: The `audio` option is now `accept`', 'Security: Tokens are hashed', 'A field'])
  })

  test('packument parsing skips pre-releases and bad documents', () => {
    const p = parsePackument(packument({ '0.30.0': {}, '0.31.0-rc.1': {}, '0.31.0': { deprecated: 'broken' } }, '0.31.0'))!
    assert.deepEqual(Object.keys(p.versions!).sort(), ['0.30.0', '0.31.0'])
    assert.equal(p.versions!['0.31.0'].deprecated, 'broken')
    assert.equal(parsePackument([]), null)
    assert.equal(parsePackument({ name: 'x' }), null)
    // A deprecated latest is not offered; the newest usable version is.
    const v = viewOf({ source: 's', checkedAt: new Date().toISOString(), ok: true, ...p }, { current: '0.29.0', enabled: true, source: 's' })
    assert.equal(v.latest, '0.30.0')
  })

  test('TES-472: a 0.0.0 name reservation is not a release; a server ahead of the registry says so', () => {
    const at = new Date().toISOString()
    const only = viewOf({ source: 's', checkedAt: at, ok: true, ...parsePackument(packument({ '0.0.0': {} }, '0.0.0'))! }, { current: '0.58.0', enabled: true, source: 's' })
    assert.equal(only.status, 'ok')
    assert.equal(only.latest, null)
    assert.equal(only.updateAvailable, false)
    assert.match(only.message, /No Separe release is on the registry yet/)
    assert.doesNotMatch(only.message, /0\.0\.0/)
    const ahead = viewOf({ source: 's', checkedAt: at, ok: true, ...parsePackument(packument({ '0.0.0': {}, '0.57.0': {} }, '0.57.0'))! }, { current: '0.58.0', enabled: true, source: 's' })
    assert.equal(ahead.latest, '0.57.0')
    assert.match(ahead.message, /newer than the latest release 0\.57\.0/)
  })
})

// ------------------------------------------------------------------------------------------------ the check

describe('update check', () => {
  const env = () => ({ SEPARE_UPDATE_URL: REGISTRY })
  test('an update with notes from the source; once a day; refresh is rate-limited', async () => {
    resetUpdateCache()
    const dataDir = dirFor('check-1')
    reply = { body: packument({ '0.29.0': {}, '0.30.0': {}, '0.30.1': {}, '0.31.0': {} }, '0.31.0', { releases: [{ tag_name: 'v0.31.0', body: NOTES_031 }, { tag_name: 'v0.30.1', body: '### Fixed\n- A fix.' }] }) }
    hits = 0
    let now = Date.parse('2026-11-13T10:00:00Z')
    const r = await checkForUpdates({ env: env(), dataDir, current: '0.30.0', now: () => now })
    assert.equal(r.status, 'ok')
    assert.equal(r.updateAvailable, true)
    assert.equal(r.latest, '0.31.0')
    assert.deepEqual(r.versions.map((v) => v.version), ['0.31.0', '0.30.1'])
    assert.deepEqual(r.versions.map((v) => v.kind), ['minor', 'patch'])
    assert.equal(r.summary!.security, true)
    assert.deepEqual(Object.keys(r.summary!).sort(), ['highlights', 'security'])
    assert.equal(r.releaseNotesUrl, 'https://github.com/separecms/separe/releases/tag/v0.31.0')
    assert.equal(r.notes, 'ok')
    assert.equal(hits, 1, 'one request; the notes came with the source')
    assert.ok(existsSync(join(dataDir, 'cache', 'update-check.json')))
    // Within a day: the cache (also after a restart: the in-memory cache is gone, the file is not).
    now += 23 * 3600_000
    resetUpdateCache()
    assert.equal((await checkForUpdates({ env: env(), dataDir, current: '0.30.0', now: () => now })).latest, '0.31.0')
    assert.equal(hits, 1)
    // refresh within a minute of the last check: 429.
    await checkForUpdates({ env: env(), dataDir, current: '0.30.0', now: () => now + 30 * 3600_000 }) // a day later: checks again
    assert.equal(hits, 2)
    await assert.rejects(checkForUpdates({ env: env(), dataDir, current: '0.30.0', refresh: true, now: () => now + 30 * 3600_000 + 5000 }), (e: { status: number; code: string }) => e.status === 429 && e.code === 'rate_limited')
    await checkForUpdates({ env: env(), dataDir, current: '0.30.0', refresh: true, now: () => now + 30 * 3600_000 + 61_000 })
    assert.equal(hits, 3)
  })

  test('after an upgrade past the cached latest release, the registry is asked again after an hour', async () => {
    resetUpdateCache()
    const dataDir = dirFor('check-ahead')
    reply = { body: packument({ '0.30.0': {}, '0.31.0': {} }, '0.31.0') }
    hits = 0
    const now = Date.parse('2026-11-13T10:00:00Z')
    await checkForUpdates({ env: env(), dataDir, current: '0.30.0', now: () => now })
    await checkForUpdates({ env: env(), dataDir, current: '0.99.0', now: () => now + 30 * 60_000 })
    assert.equal(hits, 1, 'within the hour the cached answer is used')
    await checkForUpdates({ env: env(), dataDir, current: '0.31.0', now: () => now + 2 * 3600_000 })
    assert.equal(hits, 1, 'a server on the latest release keeps the day')
    await checkForUpdates({ env: env(), dataDir, current: '0.99.0', now: () => now + 2 * 3600_000 })
    assert.equal(hits, 2, 'a server newer than the cached latest release asks again')
  })

  test('no update, 404, timeout, malformed, off', async () => {
    const run = async (r: Reply, current = '0.31.0', extra: Record<string, string> = {}) => { resetUpdateCache(); reply = r; return checkForUpdates({ env: { ...env(), ...extra }, current, timeoutMs: 300 }) }
    const none = await run({ body: packument({ '0.30.0': {}, '0.31.0': {} }, '0.31.0') })
    assert.equal(none.status, 'ok')
    assert.equal(none.updateAvailable, false)
    assert.equal(none.summary, null)
    assert.match(none.message, /latest version/)
    const ahead = await run({ body: packument({ '0.30.0': {} }, '0.30.0') })
    assert.match(ahead.message, /newer than the latest release/)
    const missing = await run({ status: 404, body: { error: 'Not found' } })
    assert.equal(missing.status, 'unavailable')
    assert.equal(missing.reason, 'not_found')
    assert.equal(missing.updateAvailable, false)
    assert.equal((await run({ delay: 1000, body: {} })).reason, 'timeout')
    assert.equal((await run({ raw: '<html>' })).reason, 'malformed')
    assert.equal((await run({ body: { hello: 'world' } })).reason, 'malformed')
    assert.equal((await run({ status: 500 })).reason, 'http_error')
    assert.equal((await run({}, '0.31.0', { SEPARE_UPDATE_URL: 'ftp://x' })).reason, 'invalid_source')
    hits = 0
    const off = await run({ body: {} }, '0.31.0', { SEPARE_UPDATE_CHECK: '0' })
    assert.equal(off.status, 'off')
    assert.equal(off.enabled, false)
    assert.equal(hits, 0, 'no request at all when off')
    // A custom source without notes does not ask GitHub (no second request).
    hits = 0
    const plain = await run({ body: packument({ '0.30.0': {}, '0.31.0': {} }, '0.31.0') }, '0.30.0')
    assert.equal(plain.notes, 'unavailable')
    assert.equal(plain.versions[0].notes, null)
    assert.equal(hits, 1)
    assert.notEqual(REGISTRY, DEFAULT_UPDATE_SOURCE)
  })
})

describe('install detection', () => {
  test('npm, git, docker and the steps for each', () => {
    const none = () => false
    const npm = detectInstall({ packageRoot: '/opt/separe/node_modules/@separecms/server', exists: none })
    assert.deepEqual([npm.method, npm.dir], ['npm', '/opt/separe'])
    assert.equal(detectInstall({ packageRoot: '/src/separe', exists: (p) => p === '/src/separe/.git' }).method, 'git')
    assert.equal(detectInstall({ packageRoot: '/app/node_modules/@separecms/server', exists: (p) => p === '/.dockerenv' }).method, 'docker')
    assert.equal(detectInstall({ packageRoot: '/x', exists: none }).method, 'unknown')
    const cfg = { dataDir: '/var/lib/separe' }
    assert.ok(upgradeSteps(npm, '0.31.0', cfg).includes('npx separe-server upgrade --to 0.31.0 --dry-run'))
    const git = upgradeSteps({ method: 'git', dir: '/src/separe' }, '0.31.0', cfg)
    assert.ok(git.includes('git checkout v0.31.0'))
    assert.ok(git.some((s) => s.startsWith('sqlite3 /var/lib/separe/separe.db ".backup')), 'a backup first')
    assert.ok(upgradeSteps({ method: 'docker', dir: null }, '0.31.0', cfg).some((s) => s.includes('docker compose --profile tls up -d --build')))
    // TES-450: an install by the install script (it sets SEPARE_SERVER_IPS) upgrades by running the script again:
    // it backs up, keeps the previous image and rolls back on failure. The manual steps would skip all of that.
    const byScript = detectInstall({ packageRoot: '/app/node_modules/@separecms/server', exists: (p) => p === '/.dockerenv', env: { SEPARE_SERVER_IPS: '203.0.113.5' } })
    assert.deepEqual([byScript.method, byScript.installer], ['docker', true])
    assert.equal(detectInstall({ packageRoot: '/app/node_modules/@separecms/server', exists: (p) => p === '/.dockerenv', env: {} }).installer, false)
    assert.deepEqual(upgradeSteps(byScript, '0.31.0', cfg), ['curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --version v0.31.0', 'cd <your install folder> && sudo docker compose exec separe separe-server doctor'], 'TES-742: never /opt/separe, --dir may have moved it')
    // TES-737: an install on a computer (the script writes SEPARE_INSTALLER=local) runs the script again without sudo.
    const local = detectInstall({ packageRoot: '/app/node_modules/@separecms/server', exists: (p) => p === '/.dockerenv', env: { SEPARE_INSTALLER: 'local' } })
    assert.deepEqual([local.method, local.installer, local.local], ['docker', true, true])
    // TES-750: the container does not know the host folder (--dir may have chosen any): a placeholder, not ~/separe.
    assert.deepEqual(upgradeSteps(local, '0.31.0', cfg), ['curl -fsSL https://separe.dev/install.sh | bash -s -- --version v0.31.0', 'cd <your install folder> && docker compose exec separe separe-server doctor'])
    assert.equal(upgradeSteps({ ...local, dir: '/home/me/my separe' }, '0.31.0', cfg)[1], "cd '/home/me/my separe' && docker compose exec separe separe-server doctor")
    assert.ok(upgradeSteps({ method: 'git', dir: '/s' }, '0.31.0', { dataDir: '/d', databaseUrl: 'postgres://x' }).some((s) => s.startsWith('pg_dump')))
  })

  test('TES-750: SEPARE_INSTALL_DIR, written by the install script, names the folder on the host', () => {
    const docker = (env: Record<string, string>) => detectInstall({ packageRoot: '/app/node_modules/@separecms/server', exists: (p) => p === '/.dockerenv', env })
    const cfg = { dataDir: '/data' }
    const local = docker({ SEPARE_INSTALLER: 'local', SEPARE_INSTALL_DIR: '/Users/me/my separe/' })
    assert.equal(local.dir, '/Users/me/my separe', 'a trailing slash goes')
    assert.equal(upgradeSteps(local, '0.31.0', cfg)[1], "cd '/Users/me/my separe' && docker compose exec separe separe-server doctor")
    const server = docker({ SEPARE_SERVER_IPS: '203.0.113.5', SEPARE_INSTALL_DIR: '/srv/separe' })
    // TES-775: the script upgrades the install in the folder it is told (--dir), not in /opt/separe.
    assert.deepEqual(upgradeSteps(server, '0.31.0', cfg), ['curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --version v0.31.0 --dir /srv/separe', 'cd /srv/separe && sudo docker compose exec separe separe-server doctor'])
    assert.equal(upgradeSteps(local, '0.31.0', cfg)[0], "curl -fsSL https://separe.dev/install.sh | bash -s -- --version v0.31.0 --dir '/Users/me/my separe'")
    // Unset, empty, relative or not an install of the script: no folder, the placeholder stays.
    for (const env of [{ SEPARE_INSTALLER: 'local' }, { SEPARE_INSTALLER: 'local', SEPARE_INSTALL_DIR: '' }, { SEPARE_INSTALLER: 'local', SEPARE_INSTALL_DIR: 'separe' }, { SEPARE_INSTALL_DIR: '/srv/separe' }] as Record<string, string>[]) {
      assert.equal(docker(env).dir, null, JSON.stringify(env))
    }
    assert.match(upgradeSteps(docker({ SEPARE_INSTALLER: 'local' }), '0.31.0', cfg)[1], /^cd <your install folder> && /)
    // Outside a container the variable means nothing: the running code knows its folder.
    assert.equal(detectInstall({ packageRoot: '/opt/x/node_modules/@separecms/server', exists: () => false, env: { SEPARE_INSTALL_DIR: '/elsewhere' } }).dir, '/opt/x')
  })

  test('TES-775: with the host command (SEPARE_HOST_COMMAND) the steps are sudo separe-server upgrade and doctor; without it the script\'s curl line', () => {
    const docker = (env: Record<string, string>) => detectInstall({ packageRoot: '/app/node_modules/@separecms/server', exists: (p) => p === '/.dockerenv', env })
    const cfg = { dataDir: '/data' }
    const server = docker({ SEPARE_SERVER_IPS: '203.0.113.5', SEPARE_INSTALL_DIR: '/srv/separe', SEPARE_HOST_COMMAND: 'separe-server' })
    assert.equal(server.hostCommand, 'separe-server')
    assert.deepEqual(upgradeSteps(server, '0.31.0', cfg), ['sudo separe-server upgrade --version v0.31.0', 'sudo separe-server doctor'])
    assert.deepEqual(upgradeSteps(server, 'v0.31.0', cfg), upgradeSteps(server, '0.31.0', cfg), 'one leading v')
    // The one builder: any command, on the host.
    assert.equal(hostCommandLine(server, 'upgrade --rollback'), 'sudo separe-server upgrade --rollback')
    assert.equal(hostCommandLine({ ...server, hostCommand: undefined }, 'upgrade --rollback'), 'curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --rollback --dir /srv/separe')
    assert.equal(hostCommandLine({ ...server, hostCommand: undefined, dir: null }, 'upgrade'), 'curl -fsSL https://separe.dev/install.sh | sudo bash -s --')
    assert.equal(hostCommandLine({ ...server, hostCommand: undefined }, 'backup server list'), 'cd /srv/separe && sudo docker compose exec separe separe-server backup server list')
    assert.equal(hostCommandLine({ method: 'npm', dir: '/opt/separe' }, 'doctor'), null, 'not an install of the script')
    assert.equal(hostCommandLine({ method: 'docker', dir: null, installer: false }, 'doctor'), null)
    // Read only on a server install of the script, and only a command name: a local install, a container the script did
    // not make and anything that is not a plain name keep the curl line.
    for (const env of [
      { SEPARE_INSTALLER: 'local', SEPARE_HOST_COMMAND: 'separe-server' },
      { SEPARE_HOST_COMMAND: 'separe-server' },
      { SEPARE_SERVER_IPS: '203.0.113.5', SEPARE_HOST_COMMAND: 'rm -rf /' },
      { SEPARE_SERVER_IPS: '203.0.113.5', SEPARE_HOST_COMMAND: '/usr/local/bin/separe-server' },
      { SEPARE_SERVER_IPS: '203.0.113.5', SEPARE_HOST_COMMAND: '' },
    ] as Record<string, string>[]) {
      assert.equal(docker(env).hostCommand, undefined, JSON.stringify(env))
    }
    assert.match(upgradeSteps(docker({ SEPARE_SERVER_IPS: '203.0.113.5', SEPARE_HOST_COMMAND: '$(id)' }), '0.31.0', cfg)[0], /^curl -fsSL /)
  })
})

// ------------------------------------------------------------------------------------------------ HTTP + MCP

describe('GET /v1/instance/updates and get_instance_status { part: "updates" }', () => {
  const dir = dirFor('http')
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://localhost:4499' }))
  app.setupToken = 'setup-updates'
  const http = createHttpApp(app)
  let cookie = '', csrf = '', pid = ''
  const prev = process.env.SEPARE_UPDATE_URL
  before(() => { process.env.SEPARE_UPDATE_URL = REGISTRY })
  after(() => { if (prev === undefined) delete process.env.SEPARE_UPDATE_URL; else process.env.SEPARE_UPDATE_URL = prev })
  async function call(method: string, path: string, opts: { body?: unknown; token?: string; anon?: boolean; session?: { cookie: string; csrf: string } } = {}) {
    const headers: Record<string, string> = {}
    const s = opts.session ?? { cookie, csrf }
    if (opts.token) headers.authorization = `Bearer ${opts.token}`
    else if (!opts.anon && s.cookie) { headers.cookie = s.cookie; headers['x-csrf-token'] = s.csrf }
    if (opts.body !== undefined) headers['content-type'] = 'application/json'
    const res = await http.request(`http://localhost:4499${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) })
    const set = res.headers.get('set-cookie')
    const text = await res.text()
    let json: any
    try { json = JSON.parse(text) } catch { json = text }
    return { status: res.status, json, headers: res.headers, cookie: (set && /^separe_session(_\d+)?=/.test(set)) ? set.split(';')[0] : '' }
  }

  test('instance admins get the check and the steps; refresh is rate-limited', async () => {
    const ok = await call('POST', '/v1/auth/setup', { anon: true, body: { setupToken: 'setup-updates', email: 'owner@up.test', password: 'orbit-lantern-quiet-maple7', name: 'Owner', projectName: 'Site' } })
    assert.equal(ok.status, 201, JSON.stringify(ok.json))
    cookie = ok.cookie; csrf = ok.json.csrfToken; pid = ok.json.project.id
    resetUpdateCache()
    const next = (v: string) => { const [a, b] = v.split('.').map(Number); return `${a}.${b + 1}.0` }
    const current = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string
    reply = { body: packument({ [current]: {}, [next(current)]: {} }, next(current), { releases: [{ tag_name: `v${next(current)}`, body: NOTES_031 }] }) }
    const r = await call('GET', '/v1/instance/updates')
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.equal(r.headers.get('cache-control'), 'private, no-store')
    assert.equal(r.json.updateAvailable, true)
    assert.equal(r.json.latest, next(current))
    assert.equal(r.json.summary.security, true)
    assert.ok(['git', 'npm', 'docker', 'unknown'].includes(r.json.install.method))
    assert.ok(r.json.install.steps.length > 0)
    assert.equal(r.json.install.installer, null, 'TES-745: not an install of the script (a checkout outside a container)')
    // TES-750: the answer of an install by the script carries the folder from SEPARE_INSTALL_DIR, and the steps use it.
    const container = (env: Record<string, string>) => detectInstall({ packageRoot: '/app/node_modules/@separecms/server', exists: (p) => p === '/.dockerenv', env })
    const known = (await updatesView(app, { install: container({ SEPARE_INSTALLER: 'local', SEPARE_INSTALL_DIR: '/Users/me/separe' }) })).install
    assert.deepEqual([known.method, known.dir, known.installer], ['docker', '/Users/me/separe', 'local'])
    assert.equal(known.steps[1], 'cd /Users/me/separe && docker compose exec separe separe-server doctor')
    const unknown = (await updatesView(app, { install: container({ SEPARE_SERVER_IPS: '203.0.113.5' }) })).install
    assert.deepEqual([unknown.dir, unknown.installer], [null, 'server'])
    assert.equal(unknown.steps[1], 'cd <your install folder> && sudo docker compose exec separe separe-server doctor')
    assert.equal(unknown.hostCommand, null)
    assert.equal(r.json.install.hostCommand, null)
    // TES-775: the host command, when the script installed it, and the steps that use it.
    const host = (await updatesView(app, { install: container({ SEPARE_SERVER_IPS: '203.0.113.5', SEPARE_INSTALL_DIR: '/srv/separe', SEPARE_HOST_COMMAND: 'separe-server' }) })).install
    assert.deepEqual([host.installer, host.dir, host.hostCommand], ['server', '/srv/separe', 'separe-server'])
    assert.deepEqual(host.steps, [`sudo separe-server upgrade --version v${next(current)}`, 'sudo separe-server doctor'])
    const limited = await call('GET', '/v1/instance/updates?refresh=1')
    assert.equal(limited.status, 429)
    assert.equal(limited.json.error.code, 'rate_limited')
    assert.ok(limited.json.error.hint)
    assert.ok(limited.headers.get('retry-after'))
    // 404 from the source: quiet, 200 with status unavailable.
    resetUpdateCache(); rmSync(join(dir, 'cache'), { recursive: true, force: true })
    reply = { status: 404 }
    const quiet = await call('GET', '/v1/instance/updates')
    assert.equal(quiet.status, 200)
    assert.equal(quiet.json.status, 'unavailable')
    assert.deepEqual(quiet.json.install.steps, [])
  })

  test('denied: anonymous, project tokens, editors', async () => {
    assert.equal((await call('GET', '/v1/instance/updates', { anon: true })).status, 401)
    const tok = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'orbit-lantern-quiet-maple7', label: 'admin token', permissions: ['admin'] } })
    assert.equal((await call('GET', '/v1/instance/updates', { token: tok.json.secret })).status, 403) // TES-749
    app.admin.createUser({ email: 'editor@up.test', name: 'E', passwordHash: await hashPassword('orbit-lantern-quiet-maple7') })
    const login = await call('POST', '/v1/auth/login', { anon: true, body: { email: 'editor@up.test', password: 'orbit-lantern-quiet-maple7' } })
    const denied = await call('GET', '/v1/instance/updates', { session: { cookie: login.cookie, csrf: login.json.csrfToken } })
    assert.equal(denied.status, 403)
    assert.equal(denied.json.error.code, 'forbidden')
  })

  test('MCP get_instance_status { part: "updates" }: read-only, instance admins only; check_updates is gone (FAM-7)', async () => {
    const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json
    const pat = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'orbit-lantern-quiet-maple7', label: 'ops agent' } })
    assert.equal(pat.status, 201, JSON.stringify(pat.json))
    const tools = (await rpc(pat.json.secret, 'tools/list')).result.tools as { name: string; title?: string; annotations: Record<string, boolean> }[]
    assert.ok(!tools.some((t) => t.name === 'check_updates'))
    const tool = tools.find((t) => t.name === 'get_instance_status')!
    assert.ok(tool.title)
    assert.equal(tool.annotations.readOnlyHint, true)
    assert.equal(tool.annotations.idempotentHint, true)
    assert.equal(tool.annotations.destructiveHint, false)
    const res = await rpc(pat.json.secret, 'tools/call', { name: 'get_instance_status', arguments: { part: 'updates' } })
    const body = JSON.parse(res.result.content[0].text).updates
    assert.ok(['ok', 'unavailable'].includes(body.status))
    // TES-775: the agent reads the same install, the host command included (null outside an install by the script).
    assert.deepEqual(Object.keys(body.install).sort(), ['dir', 'hostCommand', 'installer', 'method', 'steps'])
    const tok = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'orbit-lantern-quiet-maple7', label: 'agent', permissions: ['admin'] } })
    assert.ok(!((await rpc(tok.json.secret, 'tools/list')).result.tools as { name: string }[]).some((t) => t.name === 'get_instance_status'))
  })
})

test('TES-473: npm install on Windows goes through the shell with quoted arguments; unquotable ones are refused', () => {
  const posix = npmInstallCommand(['@separecms/server@0.59.0', '/tmp/my dir/separe-0.59.0.tgz'], 'linux')
  assert.deepEqual(posix, { command: 'npm', args: ['install', '--save-exact', '--no-audit', '--no-fund', '@separecms/server@0.59.0', '/tmp/my dir/separe-0.59.0.tgz'], shell: false })
  const win = npmInstallCommand(['@separecms/server@0.59.0', 'C:\\Users\\Jo Doe\\separe-server-0.59.0.tgz', 'D:\\a&b\\x.tgz'], 'win32')
  assert.equal(win.command, 'npm.cmd')
  assert.equal(win.shell, true, 'a .cmd file runs only through the shell')
  assert.deepEqual(win.args, ['install', '--save-exact', '--no-audit', '--no-fund', '@separecms/server@0.59.0', '"C:\\Users\\Jo Doe\\separe-server-0.59.0.tgz"', '"D:\\a&b\\x.tgz"'])
  for (const bad of ['C:\\100%\\x.tgz', 'C:\\a"b\\x.tgz', 'C:\\a\nb.tgz']) assert.throws(() => npmInstallCommand([bad], 'win32'), (e: any) => e.code === 'upgrade_bad_tarball' && !!e.hint, bad)
})

// ------------------------------------------------------------------------------------------------ separe-server upgrade

describe('separe-server upgrade (fake npm install, local tarballs)', () => {
  const base = dirFor('upgrade')
  const inst = join(base, 'inst'), data = join(base, 'data'), bin = join(base, 'bin'), dist = join(base, 'dist')
  /** `migrations`: file names (with a dummy body), or a real migrations directory to copy (squash records included). */
  const fakePkg = (dir: string, version: string, migrations: string[] | string) => {
    mkdirSync(join(dir, 'src', 'store', 'sqlite', 'migrations'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: '@separecms/server', version }))
    writeFileSync(join(dir, 'src', 'cli.js'), `console.log(${JSON.stringify(version)})\n`)
    if (typeof migrations === 'string') cpSync(migrations, join(dir, 'src', 'store', 'sqlite', 'migrations'), { recursive: true })
    else for (const m of migrations) writeFileSync(join(dir, 'src', 'store', 'sqlite', 'migrations', m), '-- x')
  }
  const tarball = (version: string, migrations: string[] | string, name = '@separecms/server') => {
    const stage = join(base, `stage-${version}-${name.replace(/\W/g, '')}`)
    fakePkg(join(stage, 'package'), version, migrations)
    if (name !== '@separecms/server') writeFileSync(join(stage, 'package', 'package.json'), JSON.stringify({ name, version }))
    writeFileSync(join(stage, 'package', 'CHANGELOG.md'), `# Changelog\n\n## [${version}] - 2026-11-20\n\n${NOTES_031}\n## [0.30.0] - 2026-11-13\n\n### Added\n- Old.\n`)
    mkdirSync(dist, { recursive: true })
    const file = join(dist, name === '@separecms/server' ? `separe-server-${version}.tgz` : `other-${version}.tgz`)
    assert.equal(spawnSync('tar', ['-czf', file, '-C', stage, 'package']).status, 0)
    return file
  }
  const env = () => ({ PATH: `${bin}:${process.env.PATH}`, HOME: process.env.HOME ?? tmp, NO_COLOR: '1', SEPARE_DATA_DIR: data, SEPARE_UPDATE_CHECK: '0', SEPARE_PORT: PORT })
  const upgrade = (args: string[]) => {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, 'upgrade', '--dir', inst, ...args], { cwd: base, encoding: 'utf8', env: env(), timeout: 60_000 })
    return { code: r.status, out: r.stdout, err: r.stderr, json: (() => { try { return JSON.parse(r.stdout) } catch { return null } })() }
  }
  let tgz = ''
  before(() => {
    fakePkg(join(inst, 'node_modules', '@separecms', 'server'), '0.30.0', ['000_baseline.sql'])
    writeFileSync(join(inst, 'package.json'), JSON.stringify({ name: 'cms', private: true, dependencies: { '@separecms/server': '0.30.0' } }))
    // A fake npm: a .tgz is unpacked into node_modules/@separecms/server; @separecms/server@<v> writes a package of that version.
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'npm'), `#!/bin/sh
for a in "$@"; do
  case "$a" in
    *separe-server-*.tgz) rm -rf node_modules/@separecms/server && mkdir -p node_modules/@separecms/server && tar -xzf "$a" -C node_modules/@separecms/server --strip-components=1 ;;
    @separecms/server@*) v="\${a#@separecms/server@}"; rm -rf node_modules/@separecms/server && mkdir -p node_modules/@separecms/server/src && printf '{"name":"@separecms/server","version":"%s"}' "$v" > node_modules/@separecms/server/package.json && printf 'console.log("%s")\\n' "$v" > node_modules/@separecms/server/src/cli.js ;;
  esac
done
echo "$@" >> "${join(base, 'npm.log')}"
`)
    chmodSync(join(bin, 'npm'), 0o755)
    mkdirSync(data, { recursive: true })
    const db = new DatabaseSync(join(data, 'separe.db'))
    db.exec("CREATE TABLE _migrations_applied (name TEXT PRIMARY KEY); INSERT INTO _migrations_applied VALUES ('000_baseline.sql'); CREATE TABLE notes (v TEXT); INSERT INTO notes VALUES ('before')")
    db.close()
    tgz = tarball('0.31.0', ['000_baseline.sql', '001_new.sql'])
  })

  test('--dry-run with a tarball: the changelog span, the backup, the pending migrations; nothing changes', () => {
    const r = upgrade(['--to', tgz, '--dry-run', '--json'])
    assert.equal(r.code, 0, r.err + r.out)
    const p = r.json.plan
    assert.equal(r.json.upgraded, false)
    assert.deepEqual([p.method, p.current, p.target, p.kind], ['npm', '0.30.0', '0.31.0', 'minor'])
    assert.equal(p.notes.source, 'tarball')
    assert.deepEqual(p.notes.versions.map((v: { version: string }) => v.version), ['0.31.0'])
    assert.equal(p.notes.security, true)
    assert.ok(!('breaking' in p.notes) && !('mayBreak' in p))
    assert.equal(p.backup.kind, 'sqlite')
    assert.deepEqual(p.database.pending, ['001_new.sql'])
    assert.deepEqual(p.install, [tgz])
    assert.ok(!existsSync(join(data, 'upgrades')), 'a dry run writes nothing')
    assert.ok(!existsSync(join(base, 'npm.log')))
    const text = upgrade(['--to', tgz, '--dry-run'])
    assert.match(text.out, /0\.30\.0 → 0\.31\.0/)
    assert.match(text.out, /! Security: Session cookies/)
    assert.match(text.out, /Plan \(dry run, nothing changed\)/)
  })

  test('bad targets: not newer, not a version, not the server package', async () => {
    // Dry runs that end in a refusal: upgradeCli in-process with the spawned runs' environment (the tests around this
    // one spawn `separe-server upgrade`, which proves the wiring).
    const dry = async (args: string[]) => {
      const r = await withEnv({ SEPARE_DATA_DIR: data, SEPARE_UPDATE_CHECK: '0', SEPARE_PORT: PORT }, () => inProcess(() => upgradeCli(['--dir', inst, ...args, '--dry-run', '--json'])))
      return JSON.parse(r.out)
    }
    assert.equal((await dry(['--to', '0.29.0'])).error.code, 'upgrade_not_newer')
    assert.equal((await dry(['--to', 'latest-please'])).error.code, 'invalid_version')
    assert.equal((await dry(['--to', tarball('0.31.0', [], 'separe')])).error.code, 'upgrade_bad_tarball')
    assert.equal((await dry(['--to', join(dist, 'missing.tgz')])).error.code, 'upgrade_bad_tarball')
    assert.equal((await dry(['--to', '0.30.0'])).plan.upToDate, true)
    assert.equal((await dry(['--rollback'])).error.code, 'upgrade_no_rollback')
  })

  test('upgrade: confirmation, backup, install, verify; then --rollback restores the database', () => {
    const unconfirmed = upgrade(['--to', tgz, '--json'])
    assert.equal(unconfirmed.code, 1) // TES-467: a step nobody confirmed exits 1, like every destructive command
    assert.equal(unconfirmed.json.error.code, 'confirmation_required')
    const r = upgrade(['--to', tgz, '--yes', '--json'])
    assert.equal(r.code, 0, r.err + r.out)
    assert.equal(r.json.upgraded, true)
    assert.equal(r.json.result.installed, '0.31.0')
    assert.deepEqual(r.json.result.pending, ['001_new.sql'])
    const backup = r.json.result.backup as string
    assert.ok(existsSync(backup))
    assert.equal(JSON.parse(readFileSync(join(inst, 'node_modules', '@separecms', 'server', 'package.json'), 'utf8')).version, '0.31.0')
    const state = JSON.parse(readFileSync(join(data, 'upgrades', 'last.json'), 'utf8'))
    assert.deepEqual([state.from, state.to, state.backup.path], ['0.30.0', '0.31.0', backup])
    // The server "starts" and changes the database; the rollback brings back the copy.
    const db = new DatabaseSync(join(data, 'separe.db'))
    db.exec("UPDATE notes SET v = 'after'"); db.close()
    const plan = upgrade(['--rollback', '--dry-run', '--json'])
    assert.equal(plan.code, 0, plan.err + plan.out)
    assert.equal(plan.json.plan.action, 'rollback')
    assert.equal(plan.json.plan.target, '0.30.0')
    assert.equal(upgrade(['--rollback', '--json']).json.error.code, 'confirmation_required')
    const rb = upgrade(['--rollback', '--yes', '--json'])
    assert.equal(rb.code, 0, rb.err + rb.out)
    assert.equal(rb.json.rolledBack, true)
    assert.equal(JSON.parse(readFileSync(join(inst, 'node_modules', '@separecms', 'server', 'package.json'), 'utf8')).version, '0.30.0')
    const restored = new DatabaseSync(join(data, 'separe.db'), { readOnly: true })
    assert.equal((restored.prepare('SELECT v FROM notes').get() as { v: string }).v, 'before')
    restored.close()
    assert.ok(existsSync(rb.json.result.keptDatabase), 'the replaced database is kept')
    assert.match(readFileSync(join(base, 'npm.log'), 'utf8'), /@separecms\/server@0\.30\.0/)
    assert.equal(upgrade(['--rollback', '--dry-run', '--json']).json.error.code, 'upgrade_no_rollback', 'only once')
    assert.ok(readdirSync(join(data, 'upgrades')).length >= 2)
  })

  test('TES-435: a real server database is backed up with a server backup archive ("Before upgrade"), and --rollback restores it', { skip: SQLITE_ONLY('the upgrade runs on the SQLite file of the data directory; on Postgres the plan asks for pg_dump') }, async () => {
    const inst2 = join(base, 'inst2'), data2 = join(base, 'data2')
    fakePkg(join(inst2, 'node_modules', '@separecms', 'server'), '0.30.0', ['000_baseline.sql'])
    writeFileSync(join(inst2, 'package.json'), JSON.stringify({ name: 'cms', private: true, dependencies: { '@separecms/server': '0.30.0' } }))
    const app = new App(loadConfig({ dataDir: data2, publicUrl: 'http://cms.test' }))
    app.admin.db.prepare("INSERT INTO meta (key, value) VALUES ('test.marker', 'before')").run()
    const env2 = { ...env(), SEPARE_DATA_DIR: data2, SEPARE_MODULES: 'all', SEPARE_SECRET_KEY: 'test-secret-key-for-upgrade-archives-0123456789' }
    const run = (args: string[]) => {
      const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, 'upgrade', '--dir', inst2, ...args], { cwd: base, encoding: 'utf8', env: env2, timeout: 60_000 })
      return { code: r.status, out: r.stdout, err: r.stderr, json: (() => { try { return JSON.parse(r.stdout) } catch { return null } })() }
    }
    const plan = run(['--to', tgz, '--dry-run', '--json'])
    assert.equal(plan.json.plan.backup.archiveFirst, true, plan.err + plan.out)
    assert.match(plan.json.plan.steps[0], /server backup archive/)
    const r = run(['--to', tgz, '--yes', '--json'])
    assert.equal(r.code, 0, r.err + r.out)
    assert.ok(r.json.result.archive?.id, JSON.stringify(r.json.result))
    assert.ok(existsSync(r.json.result.backup))
    const state = JSON.parse(readFileSync(join(data2, 'upgrades', 'last.json'), 'utf8'))
    assert.equal(state.backup.kind, 'archive')
    const run0 = app.admin.db.prepare('SELECT source, status, media, details FROM backup_runs WHERE id = ?').get(r.json.result.archive.id) as { source: string; status: string; media: number; details: string }
    assert.deepEqual([run0.source, run0.status, run0.media], ['upgrade', 'ok', 0], 'the databases only, marked as an upgrade backup')
    assert.deepEqual(JSON.parse(run0.details).upgrade, { from: '0.30.0', to: '0.31.0' })
    // The new version "runs" and changes the database; the rollback restores the archive.
    app.admin.db.prepare("UPDATE meta SET value = 'after' WHERE key = 'test.marker'").run()
    const rbPlan = run(['--rollback', '--dry-run', '--json'])
    assert.match(rbPlan.json.plan.steps[1], /Restore the server backup archive/)
    const rb = run(['--rollback', '--yes', '--json'])
    assert.equal(rb.code, 0, rb.err + rb.out)
    const restored = new DatabaseSync(join(data2, 'separe.db'), { readOnly: true })
    assert.equal((restored.prepare("SELECT value FROM meta WHERE key = 'test.marker'").get() as { value: string }).value, 'before')
    restored.close()
    assert.ok(existsSync(rb.json.result.keptDatabase), 'the files from after the upgrade are kept')
    assert.equal(JSON.parse(readFileSync(join(inst2, 'node_modules', '@separecms', 'server', 'package.json'), 'utf8')).version, '0.30.0')
  })

  test('TES-555: after a squash the plan reports the stamp (and what it runs first) with the runner\'s status, not "0 pending"', async () => {
    // The installed version: the real baseline and 001_sample.sql. The target squashes both into a new baseline
    // (scripts/squash-migrations.mjs) and adds 001_after.sql.
    const SAMPLE = 'CREATE TABLE sample_notes (id TEXT PRIMARY KEY, body TEXT NOT NULL DEFAULT \'\');'
    const before = join(base, 'mig-before')
    mkdirSync(before, { recursive: true })
    copyFileSync(join(migrationsDir('sqlite'), '000_baseline.sql'), join(before, '000_baseline.sql'))
    writeFileSync(join(before, '001_sample.sql'), SAMPLE)
    const squashed = join(base, 'mig-squashed')
    cpSync(before, squashed, { recursive: true })
    await squashMigrations({ allowed: true, version: '0.90.0', date: '2026-11-24', dirs: { sqlite: squashed }, scratch: { sqlite: async () => sqliteScratch() } })
    assert.ok(existsSync(join(squashed, 'squashed', '0.90.0', 'record.json')))
    writeFileSync(join(squashed, '001_after.sql'), 'CREATE TABLE sample_after (id TEXT PRIMARY KEY);')
    const target = tarball('0.90.0', squashed)
    const plan = async (dataDir: string, migrations: string) => {
      const d = join(base, dataDir)
      mkdirSync(d, { recursive: true })
      openDatabase(join(d, 'separe.db'), { migrationsDir: migrations }).close()
      const r = await withEnv({ SEPARE_DATA_DIR: d, SEPARE_UPDATE_CHECK: '0', SEPARE_PORT: PORT, SEPARE_DATABASE_URL: undefined }, () => inProcess(() => upgradeCli(['--dir', inst, '--to', target, '--dry-run', '--json'])))
      const text = await withEnv({ SEPARE_DATA_DIR: d, SEPARE_UPDATE_CHECK: '0', SEPARE_PORT: PORT, SEPARE_DATABASE_URL: undefined, NO_COLOR: '1' }, () => inProcess(() => upgradeCli(['--dir', inst, '--to', target, '--dry-run'])))
      return { db: JSON.parse(r.out).plan.database, text: text.out }
    }
    // A database with both files: the next start stamps it (nothing to run first), then runs 001_after.sql.
    let p = await plan('data-squash-a', before)
    assert.equal(p.db.state, 'pending')
    assert.deepEqual(p.db.stamps, [{ version: '0.90.0', run: [], schema: 'matches' }])
    assert.deepEqual(p.db.pending, ['001_after.sql'])
    assert.match(flat(p.text), /Migrations: The next start stamps the database to the squashed baseline of 0\.90\.0, then runs 1 migration: 001_after\.sql\./)
    // A database with the baseline alone: it runs 001_sample.sql from the squash record first.
    const baselineOnly = join(base, 'mig-baseline')
    mkdirSync(baselineOnly, { recursive: true })
    copyFileSync(join(before, '000_baseline.sql'), join(baselineOnly, '000_baseline.sql'))
    p = await plan('data-squash-b', baselineOnly)
    assert.deepEqual(p.db.stamps, [{ version: '0.90.0', run: ['001_sample.sql'], schema: 'matches' }])
    assert.match(flat(p.text), /stamps the database to the squashed baseline of 0\.90\.0 \(it runs 001_sample\.sql from the squash record first\)/)
    // A database with a migration the record does not list: the new version refuses it, and the plan says so.
    const other = join(base, 'mig-other')
    cpSync(baselineOnly, other, { recursive: true })
    writeFileSync(join(other, '001_other.sql'), 'CREATE TABLE sample_other (id TEXT PRIMARY KEY);')
    p = await plan('data-squash-c', other)
    assert.equal(p.db.state, 'unknown')
    assert.deepEqual(p.db.unknown, ['001_other.sql'])
    assert.match(flat(p.text), /will refuse to start on it \(database_schema_unknown\)/)
    assert.match(flat(p.text), /Do not upgrade this database/)
  })

  test('Docker and git installs are not modified: the steps are printed', async () => {
    const config = loadConfig({ dataDir: data })
    for (const method of ['docker', 'git'] as const) {
      // A target above any real release, so the test keeps working after each version bump (it used 0.31.0 and broke
      // when 0.31.0 became the running version, and 0.99.0 again with the 0.99 release).
      const plan = await planUpgrade({ to: '99.0.0', config, install: { method, dir: method === 'git' ? '/src/separe' : null }, env: { SEPARE_UPDATE_CHECK: '0' } })
      assert.equal(plan.modifies, false)
      assert.ok(plan.steps.length > 3)
      assert.ok(plan.steps.some((s) => s.includes(method === 'docker' ? 'docker compose' : 'git checkout v99.0.0')))
    }
  })

  test('TES-775: in the container of an install by the script, separe-server upgrade names the host command (or the curl line without it)', async () => {
    const config = loadConfig({ dataDir: data })
    const install = { method: 'docker' as const, dir: '/srv/separe', installer: true, hostCommand: 'separe-server' }
    const plan = await planUpgrade({ to: '99.0.0', config, install, env: { SEPARE_UPDATE_CHECK: '0' } })
    assert.deepEqual([plan.modifies, plan.installer, plan.steps], [false, 'server', ['sudo separe-server upgrade --version v99.0.0', 'sudo separe-server doctor']])
    const text = renderPlan(plan, false)
    assert.match(text, /upgrade it on the server, outside the container \(docs\/self-hosting\/install-script\.md#upgrade\):\n\n {2}sudo separe-server upgrade --version v99\.0\.0\n {2}sudo separe-server doctor/)
    const fallback = await planUpgrade({ to: '99.0.0', config, install: { ...install, hostCommand: undefined }, env: { SEPARE_UPDATE_CHECK: '0' } })
    assert.equal(fallback.steps[0], 'curl -fsSL https://separe.dev/install.sh | sudo bash -s -- --version v99.0.0 --dir /srv/separe')
    // --rollback in the container points at the host command.
    await assert.rejects(planUpgrade({ rollback: true, config, install, env: { SEPARE_UPDATE_CHECK: '0' } }), (e: { code?: string; hint?: string }) => e.code === 'upgrade_not_npm' && e.hint === 'On the host: sudo separe-server upgrade --rollback (docs/self-hosting/install-script.md#roll-back-an-upgrade)')
  })
})
