// TES-780: `separe demo website`, the demo's website next to any server. The tar reader's safety (traversal, links, sizes,
// broken archives), the copy's rules (pinned client, aliases, skipped files), the .env.local file (mode 600, no token
// on standard output), the plan of --dry-run, the errors, and the whole command against a seeded demo over HTTP and
// on this machine's data: the tokens it creates read, the forms token only creates, and a credential over HTTP (an
// agent, TES-856) is stopped with studio_only before anything is downloaded, created or written. Also the one definition the seed and the Preview check share (sdk/cli/demo-website.ts).
import '../src/cli/local-server.ts' // the command's local mode runs the server in-process (sdk/cli/local-backend.ts)
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { createHttpApp } from '../src/server/http.ts'
import { tokenRolePermissions } from '../src/auth/permissions.ts'
import { checkPreview } from '../src/preview/check.ts'
import { systemCtx } from '../src/dataops/core.ts'
import { VERSION } from '../src/version.ts'
import { DEMO_FORMS } from '../src/cli/seed/forms.ts'
import { DEMO_SCHEMA } from '../src/cli/seed.ts'
import { exampleCli, pinClient, examplePathOf, archiveUrl, envFileText, DEFAULT_EXAMPLE_DIR } from '../sdk/cli/example.ts'
import { extractTarGz, safeJoin } from '../sdk/cli/tar.ts'
import { CLI_COMMANDS, clientCommands, suggestCommands } from '../sdk/cli/commands.ts'
import { DEMO_WEBHOOK_SECRET, EXAMPLE_TYPES, exampleCommand, hasDemoContentModel, websiteTokens } from '../sdk/cli/demo-website.ts'
import { seededDemo } from './demo-seed.ts'
import { flat } from './cli-helpers.ts'

const ROOT = join(import.meta.dirname, '..')
const SITE = join(ROOT, 'examples/next-site')
const URL_ = 'http://cms.test'
const tmp = mkdtempSync(join(tmpdir(), 'separe-example-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
const fresh = () => join(tmp, `case-${++n}`)

// ------------------------------------------------------------------------------------------------ a tar writer for the tests

function header(name: string, size: number, type = '0', link = ''): Uint8Array {
  const h = new Uint8Array(512)
  const put = (s: string, at: number, len: number) => h.set(new TextEncoder().encode(s).subarray(0, len), at)
  const field = (v: number, at: number, len: number) => put(`${v.toString(8).padStart(len - 1, '0')}\0`, at, len)
  put(name, 0, 100)
  field(0o644, 100, 8); field(0, 108, 8); field(0, 116, 8); field(size, 124, 12); field(0, 136, 12)
  h.fill(32, 148, 156)
  put(type, 156, 1)
  put(link, 157, 100)
  put('ustar\0', 257, 6); put('00', 263, 2)
  let sum = 0
  for (const b of h) sum += b
  put(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8)
  return h
}
interface Entry { name: string; data?: string | Uint8Array; type?: string; link?: string; pax?: Record<string, string> }
function tar(entries: Entry[]): Uint8Array {
  const parts: Uint8Array[] = []
  const block = (d: Uint8Array) => { parts.push(d); const pad = (512 - (d.length % 512)) % 512; if (pad) parts.push(new Uint8Array(pad)) }
  for (const e of entries) {
    if (e.pax) {
      const body = Object.entries(e.pax).map(([k, v]) => { const rec = ` ${k}=${v}\n`; let len = rec.length + 1; while (`${len}${rec}`.length !== len) len++; return `${len}${rec}` }).join('')
      const bytes = new TextEncoder().encode(body)
      parts.push(header('PaxHeader', bytes.length, 'x')); block(bytes)
    }
    const data = typeof e.data === 'string' ? new TextEncoder().encode(e.data) : e.data ?? new Uint8Array(0)
    parts.push(header(e.name, data.length, e.type ?? '0', e.link ?? ''))
    if (data.length) block(data)
  }
  parts.push(new Uint8Array(1024))
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}
const tgz = (entries: Entry[]) => gzipSync(tar(entries))
const all = (p: string) => p
const rejects = async (p: Promise<unknown>, code: string) => { const e = await p.then(() => null, (x) => x); assert.ok(e, `expected ${code}`); assert.equal(e.code, code, e.message) }

// ------------------------------------------------------------------------------------------------ the tar reader

test('tar: regular files, folders and pax long names are written; the selection is followed', async () => {
  const dir = fresh()
  const long = `top/${'deep/'.repeat(30)}file.txt`
  const r = await extractTarGz(tgz([
    { name: 'top/', type: '5' }, { name: 'top/a.txt', data: 'A' }, { name: 'top/sub/b.txt', data: 'BB' },
    { name: 'x', pax: { path: long }, data: 'long' }, { name: 'top/skip.txt', data: 'no' },
  ]), dir, (p) => (p.endsWith('skip.txt') ? null : p.replace(/^top\//, '')))
  assert.deepEqual(r.files, ['a.txt', 'sub/b.txt', long.replace(/^top\//, '')])
  assert.equal(readFileSync(join(dir, 'sub/b.txt'), 'utf8'), 'BB')
  assert.equal(readFileSync(join(dir, long.replace(/^top\//, '')), 'utf8'), 'long')
  assert.ok(!existsSync(join(dir, 'skip.txt')))
  assert.equal(statSync(join(dir, 'a.txt')).mode & 0o777, 0o644)
})

test('tar: paths outside the folder are refused and nothing lands outside it', async () => {
  for (const name of ['../evil.txt', 'a/../../evil.txt', '/etc/evil.txt', 'a\\..\\evil.txt', 'a//b.txt', './a/./b.txt']) {
    const parent = fresh()
    const dir = join(parent, 'out')
    await rejects(extractTarGz(tgz([{ name, data: 'x' }]), dir, (p) => p.replace(/^\.\//, '')), 'archive_unsafe')
    assert.ok(!existsSync(join(parent, 'evil.txt')), name)
  }
  assert.throws(() => safeJoin('/tmp/x', '../y'), /Unsafe path/)
  assert.equal(safeJoin('/tmp/x', 'a/b'), '/tmp/x/a/b')
})

test('tar: symlinks and hard links are refused when selected, skipped otherwise; a symlinked folder in the target is refused', async () => {
  await rejects(extractTarGz(tgz([{ name: 'link', type: '2', link: '/etc/passwd' }]), fresh(), all), 'archive_unsafe')
  await rejects(extractTarGz(tgz([{ name: 'hard', type: '1', link: 'a.txt' }]), fresh(), all), 'archive_unsafe')
  const dir = fresh()
  const r = await extractTarGz(tgz([{ name: 'other/link', type: '2', link: '/etc' }, { name: 'keep.txt', data: 'k' }]), dir, (p) => (p.startsWith('other/') ? null : p))
  assert.deepEqual(r.files, ['keep.txt'])
  // A target folder prepared with a symlink cannot redirect a write.
  const target = fresh(), elsewhere = fresh()
  mkdirSync(target, { recursive: true }); mkdirSync(elsewhere, { recursive: true })
  symlinkSync(elsewhere, join(target, 'app'), 'dir')
  await rejects(extractTarGz(tgz([{ name: 'app/page.tsx', data: 'x' }]), target, all), 'archive_unsafe')
  assert.deepEqual(readdirSync(elsewhere), [])
})

test('tar: the caps stop large files, many files, large totals and decompression bombs', async () => {
  await rejects(extractTarGz(tgz([{ name: 'big', data: 'x'.repeat(2000) }]), fresh(), all, { maxFileBytes: 1000 }), 'archive_too_large')
  await rejects(extractTarGz(tgz([{ name: 'a', data: '1' }, { name: 'b', data: '2' }, { name: 'c', data: '3' }]), fresh(), all, { maxFiles: 2 }), 'archive_too_large')
  await rejects(extractTarGz(tgz([{ name: 'a', data: 'x'.repeat(600) }, { name: 'b', data: 'x'.repeat(600) }]), fresh(), all, { maxTotalBytes: 1000 }), 'archive_too_large')
  // Mostly zeros compress well: the uncompressed cap stops it although nothing is selected.
  await rejects(extractTarGz(tgz([{ name: 'zeros', data: new Uint8Array(4 << 20) }]), fresh(), () => null, { maxTarBytes: 1 << 20 }), 'archive_too_large')
  await rejects(extractTarGz(tgz([{ name: 'a', data: 'x'.repeat(5000) }]), fresh(), all, { maxArchiveBytes: 10 }), 'archive_too_large')
})

test('tar: a broken archive is archive_invalid', async () => {
  await rejects(extractTarGz(new TextEncoder().encode('not gzip at all'), fresh(), all), 'archive_invalid')
  const bad = tar([{ name: 'a', data: 'x' }])
  bad[0] ^= 1 // the checksum no longer matches
  await rejects(extractTarGz(gzipSync(bad), fresh(), all), 'archive_invalid')
  const cut = tar([{ name: 'a', data: 'x'.repeat(3000) }]).subarray(0, 1500)
  await rejects(extractTarGz(gzipSync(cut), fresh(), all), 'archive_invalid')
})

// ------------------------------------------------------------------------------------------------ the copy's rules

test('the copy takes the example and the Blocks kit files, never dependencies, build output or local env files', () => {
  assert.equal(examplePathOf('examples/next-site/app/layout.tsx'), 'app/layout.tsx')
  assert.equal(examplePathOf('examples/next-site/.env.example'), '.env.example')
  for (const p of ['examples/next-site/.env.local', 'examples/next-site/.env', 'examples/next-site/node_modules/x/index.js', 'examples/next-site/.next/cache', 'examples/next-site/next-env.d.ts', 'examples/next-site/tsconfig.tsbuildinfo', 'src/cli.ts', 'examples/next-sites/x', 'examples/plugins/blocks-kit/index.js']) {
    assert.equal(examplePathOf(p), null, p)
  }
  assert.equal(examplePathOf('examples/plugins/blocks-kit/next.js'), 'plugins/blocks-kit/next.js')
  assert.equal(examplePathOf('examples/plugins/blocks-kit/styles.css'), 'plugins/blocks-kit/styles.css')
  assert.equal(archiveUrl('v1.2.3'), 'https://github.com/separecms/separe/archive/v1.2.3.tar.gz')
})

test('the version pin: separe is the server\'s exact version, the checkout-only dev:local script goes', () => {
  const pkg = JSON.parse(pinClient(readFileSync(join(SITE, 'package.json'), 'utf8'), '9.8.7'))
  assert.equal(pkg.dependencies.separe, '9.8.7')
  assert.equal(pkg.scripts['dev:local'], undefined)
  assert.equal(pkg.scripts.dev, 'next dev')
  assert.ok(pkg.dependencies.next)
  // The checkout's own package.json uses the npm package and keeps the local build one script away.
  const own = JSON.parse(readFileSync(join(SITE, 'package.json'), 'utf8'))
  assert.equal(own.dependencies.separe, 'latest')
  assert.match(own.scripts['dev:local'], /npm install --no-save .*\.\.\/\.\.\/dist\/separe && next dev/)
})

test('.env.local has every variable of .env.example that the demo needs, and .env.example lists them all', () => {
  const text = envFileText({ url: URL_, project: 'p1', dataset: 'production', tokens: { read: 'r', browser: 'b', forms: 'f' }, previewSecret: 's' })
  const keys = [...text.matchAll(/^([A-Z_]+)=/gm)].map((m) => m[1])
  assert.deepEqual(keys, ['SEPARE_URL', 'SEPARE_PROJECT_ID', 'SEPARE_DATASET', 'SEPARE_READ_TOKEN', 'SEPARE_BROWSER_TOKEN', 'SEPARE_FORMS_TOKEN', 'SEPARE_PREVIEW_SECRET', 'SEPARE_WEBHOOK_SECRET'])
  assert.match(text, new RegExp(`^SEPARE_WEBHOOK_SECRET=${DEMO_WEBHOOK_SECRET}$`, 'm'))
  const example = readFileSync(join(SITE, '.env.example'), 'utf8')
  for (const k of keys) assert.match(example, new RegExp(`^${k}=`, 'm'), `.env.example lacks ${k}`)
})

test('the example\'s types: each is read by the example\'s code and is in the demo schema', () => {
  const code: string[] = []
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name.startsWith('.next')) continue; const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name) && e.name !== 'separe.types.ts') code.push(readFileSync(p, 'utf8')) } }
  walk(join(SITE, 'app')); walk(join(SITE, 'lib')); walk(join(SITE, 'components'))
  const text = code.join('\n')
  for (const t of EXAMPLE_TYPES) assert.match(text, new RegExp(`_type ?== ?\\\\?["']${t}\\\\?["']`), `the example does not query ${t}`)
  assert.ok(hasDemoContentModel(DEMO_SCHEMA.types.filter((t) => t.type === 'document').map((t) => t.name)), 'the demo schema has every type of EXAMPLE_TYPES')
  assert.equal(hasDemoContentModel(['page', 'post']), false)
  assert.equal(exampleCommand('http://localhost:4400/', 'abc'), 'npx separe demo website --url http://localhost:4400 --project abc')
})

test('the command is listed in both CLIs, with a name people guess', () => {
  assert.ok(CLI_COMMANDS.some((c) => c.name === 'demo'))
  assert.ok(clientCommands().some((c) => c.name === 'demo'))
  assert.equal(suggestCommands('website')[0], 'demo website')
  assert.equal(suggestCommands('example')[0], 'demo website')
})

// ------------------------------------------------------------------------------------------------ against a seeded demo

const { app, seeded } = await seededDemo({ dataDir: join(tmp, 'data'), publicUrl: URL_ })
const pid = seeded.project.id
const http = createHttpApp(app)
const viaHttp = ((u: string, i?: RequestInit) => http.request(u, i)) as (u: string, i?: RequestInit) => Promise<Response>
const tokenOf = (role: 'admin' | 'editor', projectId = pid) => app.admin.createToken({ projectId, label: `test ${role}`, permissions: tokenRolePermissions(role), role }).secret
const admin = tokenOf('admin')
const editor = tokenOf('editor')
const tokenCount = () => app.admin.tokens(pid).length
const out: string[] = []
const remote = (args: string[], token = admin, deps: Parameters<typeof exampleCli>[2] = {}) =>
  exampleCli([...args, '--url', URL_, '--project', pid, '--token', token], (l) => out.push(l), { error: (l) => out.push(l), fetch: viaHttp, cwd: tmp, localFallback: false, ...deps })
const offline = ['--from', SITE, '--no-install']
// Where the server is installed, the command runs as the instance admin and creates the tokens (TES-856: over HTTP it may not).
const local = (args: string[], deps: Parameters<typeof exampleCli>[2] = {}) => exampleCli([...args, '--project', pid], (l) => out.push(l), { error: (l) => out.push(l), app, cwd: tmp, ...deps })
const api = (token: string, path: string, init: RequestInit = {}) => http.request(`${URL_}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) } })
const envOf = (dir: string) => Object.fromEntries([...readFileSync(join(dir, '.env.local'), 'utf8').matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1], m[2]]))

test('the seed creates the website\'s tokens from the shared definition', () => {
  const tokens = app.admin.tokens(pid)
  for (const t of websiteTokens(DEMO_FORMS)) {
    const made = tokens.find((x) => x.label === t.label)
    assert.ok(made, t.label)
    assert.deepEqual(made.permissions, t.permissions, t.label)
    if (t.types) assert.deepEqual(made.types?.write, t.types.write)
  }
})

test('--dry-run shows the plan and changes nothing', async () => {
  const dir = fresh()
  const before = tokenCount()
  out.length = 0
  assert.equal(await local([dir, '--from', SITE, '--dry-run']), 0, out.join('\n'))
  const text = out.join('\n')
  assert.match(text, /Plan \(dry run: nothing is downloaded, created or written\)/)
  assert.match(text, new RegExp(`Server: +http://cms\\.test \\(Separe ${VERSION.replace(/\./g, '\\.')}, this machine's data directory\\), project "Demo site" \\(${pid}\\), dataset production`))
  assert.match(text, /create "Next\.js read token" \(content:read\) as SEPARE_READ_TOKEN/)
  assert.match(text, /create "Website forms \(write-only\)" \(content:create; creates contact, .*\) as SEPARE_FORMS_TOKEN/)
  assert.match(text, /CORS: +http:\/\/localhost:3000 is allowed/)
  assert.match(text, /Then: +npm install, npm run dev \(http:\/\/localhost:3000\)/)
  assert.ok(!existsSync(dir), 'no folder')
  assert.equal(tokenCount(), before, 'no token')
  out.length = 0
  assert.equal(await local([dir, '--dry-run', '--json']), 0)
  const plan = JSON.parse(out.join('\n'))
  assert.equal(plan.dryRun, true)
  assert.deepEqual(plan.source, { kind: 'github', ref: `v${VERSION}`, url: archiveUrl(`v${VERSION}`) })
  assert.equal(plan.separe, VERSION)
  assert.deepEqual(plan.tokens.map((t: { key: string; action: string }) => `${t.key}:${t.action}`), ['read:create', 'browser:create', 'forms:create'])
  assert.deepEqual(plan.tokens[2].types.write, DEMO_FORMS)
})

test('end to end where the server is installed: the example, the pin, .env.local (600, no token printed); the tokens read and the forms token only creates', async () => {
  const dir = fresh()
  const before = tokenCount()
  out.length = 0
  assert.equal(await local([dir, ...offline]), 0, out.join('\n'))
  assert.equal(tokenCount(), before + 3)
  assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies.separe, VERSION)
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'tsconfig.json'), 'utf8')).compilerOptions.paths['separe-plugin-blocks-kit/*'], ['./plugins/blocks-kit/*'])
  assert.ok(existsSync(join(dir, 'plugins/blocks-kit/next.js')))
  assert.ok(existsSync(join(dir, 'app')))
  assert.ok(!existsSync(join(dir, 'node_modules')))
  assert.equal(statSync(join(dir, '.env.local')).mode & 0o777, 0o600)
  const env = envOf(dir)
  assert.equal(env.SEPARE_URL, URL_)
  assert.equal(env.SEPARE_PROJECT_ID, pid)
  assert.equal(env.SEPARE_DATASET, 'production')
  assert.equal(env.SEPARE_PREVIEW_SECRET, 'change-me')
  assert.equal(env.SEPARE_WEBHOOK_SECRET, DEMO_WEBHOOK_SECRET)
  const text = out.join('\n')
  for (const k of ['SEPARE_READ_TOKEN', 'SEPARE_BROWSER_TOKEN', 'SEPARE_FORMS_TOKEN']) {
    assert.match(env[k], /^tsk_/, k)
    assert.ok(!text.includes(env[k]), `${k} was printed`)
  }
  assert.match(text, /✓ Created 3 tokens in project/)
  assert.match(text, /✓ Wrote \.env\.local \(mode 600/)
  assert.match(text, /Start it: cd .* && npm install && npm run dev/)

  // The read and browser tokens read published content; the forms token creates a submission and reads nothing.
  const q = encodeURIComponent('*[_type == "post"][0..1]{title}')
  for (const k of ['SEPARE_READ_TOKEN', 'SEPARE_BROWSER_TOKEN']) {
    const r = await api(env[k], `/p/${pid}/v1/data/query/production?query=${q}`)
    assert.equal(r.status, 200, k)
    assert.ok((await r.json()).result.length > 0, k)
  }
  const sub = await api(env.SEPARE_FORMS_TOKEN, `/p/${pid}/v1/forms/production/contact`, { method: 'POST', body: JSON.stringify({ name: 'Test', email: 'test@example.com', message: 'From separe example', consent: true }) })
  assert.ok(sub.status === 200 || sub.status === 201, `${sub.status} ${await sub.clone().text()}`)
  const read = await api(env.SEPARE_FORMS_TOKEN, `/p/${pid}/v1/data/query/production?query=${q}`)
  assert.equal(read.status, 403)
  const write = await api(env.SEPARE_FORMS_TOKEN, `/p/${pid}/v1/data/mutate/production`, { method: 'POST', body: JSON.stringify({ mutations: [{ create: { _type: 'post', title: 'Nope' } }] }) })
  assert.equal(write.status, 403, 'the forms token creates only form submissions')
})

test('--json: standard output is one JSON document without secrets; install and start run npm, install failures say so', async () => {
  const dir = fresh()
  const calls: string[][] = []
  out.length = 0
  assert.equal(await local([dir, '--from', SITE, '--json'], { run: async (args, cwd, o) => { calls.push([...args, cwd === dir ? 'in-dir' : cwd, String(o.stdoutToStderr)]); return 0 } }), 0, out.join('\n'))
  assert.deepEqual(calls, [['install', '--no-audit', '--no-fund', 'in-dir', 'true'], ['run', 'dev', 'in-dir', 'true']])
  const result = JSON.parse(out.join('\n'))
  assert.equal(result.dryRun, false)
  assert.equal(result.tokens.length, 3)
  assert.ok(result.tokens.every((t: { id?: string; action: string }) => t.action === 'create' && t.id))
  const env = envOf(dir)
  for (const k of ['SEPARE_READ_TOKEN', 'SEPARE_BROWSER_TOKEN', 'SEPARE_FORMS_TOKEN']) assert.ok(!out.join('\n').includes(env[k]), k)

  out.length = 0
  const failing = fresh()
  assert.equal(await local([failing, '--from', SITE], { run: async () => 1 }), 1)
  assert.match(out.join('\n'), /✖ npm install failed \(exit code 1\)[\s\S]*Next: The example is in .* with its \.env\.local/)
  assert.ok(existsSync(join(failing, '.env.local')), 'the example stays for the person to fix')
})

test('denied over HTTP: a token, an admin\'s too, never creates the website\'s tokens (studio_only); nothing is downloaded, created or written', async () => {
  for (const token of [admin, editor]) {
    for (const extra of [[], ['--dry-run']]) {
      const dir = fresh()
      const before = tokenCount()
      out.length = 0
      assert.equal(await remote([dir, ...offline, ...extra], token), 1)
      const text = out.join('\n')
      assert.match(flat(text), /✖ Creating the website's API tokens is Studio only: a token cannot create tokens/)
      assert.match(flat(text), /missing: Next\.js read token, Live preview \(browser\), Website forms \(write-only\)/)
      assert.match(flat(text), /Next: Run it where the server is installed: npx separe-server demo website/)
      assert.ok(!existsSync(dir))
      assert.equal(tokenCount(), before)
    }
  }
  out.length = 0
  assert.equal(await remote([fresh(), ...offline, '--json'], admin), 1)
  const e = JSON.parse(out.join('\n')).error
  assert.equal(e.code, 'studio_only')
  assert.deepEqual(e.details.missing, ['Next.js read token', 'Live preview (browser)', 'Website forms (write-only)'])
})

test('local: on this machine\'s data as the instance admin, and with --url of this same server when the credential is not an admin', async () => {
  const dir = fresh()
  out.length = 0
  assert.equal(await local([dir, ...offline]), 0, out.join('\n'))
  assert.equal(envOf(dir).SEPARE_URL, URL_)
  assert.match(envOf(dir).SEPARE_READ_TOKEN, /^tsk_/)
  const fallback = fresh()
  const before = tokenCount()
  out.length = 0
  assert.equal(await remote([fallback, ...offline], editor, { app, localFallback: true }), 0, out.join('\n'))
  assert.equal(tokenCount(), before + 3)
  assert.equal(envOf(fallback).SEPARE_URL, URL_)
})

test('errors: not the demo, a folder that is not empty, bad flags, a download that fails; a download that works', async () => {
  const other = app.admin.createProject({ name: 'Not the demo', ownerId: app.admin.listUsers().find((u) => u.isInstanceAdmin)!.id })
  out.length = 0
  assert.equal(await exampleCli([fresh(), ...offline, '--url', URL_, '--project', other.id, '--token', tokenOf('admin', other.id)], (l) => out.push(l), { error: (l) => out.push(l), fetch: viaHttp, cwd: tmp, localFallback: false }), 1)
  assert.match(out.join('\n'), /✖ Project "Not the demo" \(.*\) is not the demo[\s\S]*Next: Run it for the Demo site/)

  const full = fresh()
  mkdirSync(full, { recursive: true }); writeFileSync(join(full, 'notes.txt'), 'mine')
  out.length = 0
  assert.equal(await local([full, ...offline]), 1)
  assert.match(out.join('\n'), /✖ .* is not empty[\s\S]*Next: .*--force/)
  out.length = 0
  assert.equal(await local([full, ...offline, '--force']), 0, out.join('\n'))
  assert.equal(readFileSync(join(full, 'notes.txt'), 'utf8'), 'mine')

  out.length = 0
  assert.equal(await remote([fresh(), '--ref', 'v1', '--from', SITE]), 1)
  assert.match(out.join('\n'), /Pass --ref or --from, not both/)
  out.length = 0
  assert.equal(await exampleCli(['--nope'], (l) => out.push(l), { error: (l) => out.push(l) }), 1)
  assert.match(out.join('\n'), /Unknown flag --nope/)

  // The GitHub archive: a missing tag, then one that has the example (its top folder is <repository>-<ref>).
  const archive = tgz([
    { name: 'separe-9.9.9/', type: '5' },
    { name: 'separe-9.9.9/examples/next-site/package.json', data: readFileSync(join(SITE, 'package.json'), 'utf8') },
    { name: 'separe-9.9.9/examples/next-site/tsconfig.json', data: readFileSync(join(SITE, 'tsconfig.json'), 'utf8') },
    { name: 'separe-9.9.9/examples/next-site/.env.local', data: 'SECRET=never' },
    { name: 'separe-9.9.9/examples/plugins/blocks-kit/next.js', data: 'export const components = {}' },
    { name: 'separe-9.9.9/src/cli.ts', data: 'server code' },
  ])
  const github = (u: string, i?: RequestInit) => (u.startsWith(URL_) ? viaHttp(u, i) : Promise.resolve(u === archiveUrl('v9.9.9') ? new Response(archive) : new Response('Not Found', { status: 404 })))
  const missing = fresh()
  out.length = 0
  assert.equal(await local([missing, '--ref', 'v0.0.1', '--no-install'], { fetch: github }), 1)
  assert.match(out.join('\n'), /✖ Cannot download the example of v0\.0\.1: HTTP 404[\s\S]*Next: separecms\/separe has no tag v0\.0\.1/)
  assert.ok(!existsSync(missing), 'a failed download leaves no folder')
  const got = fresh()
  out.length = 0
  assert.equal(await local([got, '--ref', 'v9.9.9', '--no-install'], { fetch: github }), 0, out.join('\n'))
  assert.deepEqual(readdirSync(got).sort(), ['.env.local', 'package.json', 'plugins', 'tsconfig.json'])
  assert.doesNotMatch(readFileSync(join(got, '.env.local'), 'utf8'), /SECRET=never/)
  assert.match(out.join('\n'), /✓ Downloaded examples\/next-site of v9\.9\.9 into .* \(3 files\)/)
  assert.equal(DEFAULT_EXAMPLE_DIR, 'separe-demo-website')
})

test('Preview\'s check and the seed name the command in the demo project only', async () => {
  const project = app.project(pid)
  const ds = app.dataset(project)
  const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3000'), { code: 'ECONNREFUSED' })
  const r = await checkPreview(app, systemCtx(app, project, ds), { fetch: async () => { throw refused } })
  assert.deepEqual(r.demoWebsite, { command: exampleCommand(URL_, pid), docs: 'docs/getting-started/demo.md#the-website' })
  assert.ok(r.checks.every((c) => c.notRunning), JSON.stringify(r.checks))
  assert.match(r.checks[0].hint!, new RegExp(`the demo's website, the Next\\.js example: npx separe demo website --url ${URL_.replace(/\./g, '\\.')} --project ${pid}`))
  const other = app.admin.createProject({ name: 'Plain', ownerId: app.admin.listUsers().find((u) => u.isInstanceAdmin)!.id })
  app.admin.updateProject(other.id, { settings: { preview: { url: 'http://localhost:3000/api/draft-mode/enable?redirect={path}', secret: 's' } } })
  const plain = await checkPreview(app, systemCtx(app, app.project(other.id), app.dataset(app.project(other.id))), { fetch: async () => { throw refused } })
  assert.equal(plain.demoWebsite, undefined)
  assert.doesNotMatch(plain.checks[0].hint ?? '', /separe demo website/)
})
