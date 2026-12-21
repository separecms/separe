// WS-A (TES-001/002): `separe schema diff | deploy | pull` and the plugins part of `separe deploy`, locally and against a server.
import '../src/cli/local-server.ts' // AA: commands without --url run the server in-process (sdk/cli/local-backend.ts)
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { schemaCli } from '../sdk/cli/schema.ts'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { serve } from '@hono/node-server'
import type { AddressInfo } from 'node:net'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { schemaToCode } from '../src/schema/code.ts'
import { flat } from './cli-helpers.ts'

const CLI = resolve(import.meta.dirname, '../src/cli.ts')
const SDK = pathToFileURL(resolve(import.meta.dirname, '../sdk/schema.js')).href
const dir = mkdtempSync(join(tmpdir(), 'separe-schema-cli-'))

function cli(args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { cwd: opts.cwd ?? dir, env: { ...process.env, SEPARE_TOKEN: '', ...opts.env } },
      (err, stdout, stderr) => done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr }))
  })
}

/** A TypeScript site config (type annotations prove the loader strips types). */
function writeSiteConfig(root: string, extraField = '', extra = '') {
  writeFileSync(join(root, 'separe.config.ts'), `
import { defineConfig, defineField, defineType } from ${JSON.stringify(SDK)}
const title: string = 'Blog post'
const author = defineType({ name: 'author', type: 'document', fields: [defineField({ name: 'name', type: 'string', validation: { required: true } })] })
const post = defineType({
  name: 'post', type: 'document', title,
  fields: [
    defineField({ name: 'title', type: 'string', localized: true, validation: [{ required: true, max: 120 }, { max: 70, level: 'warning', message: "Over 70 chars" }] }),
    defineField({ name: 'author', type: 'reference', to: [{ type: 'author' }] }),
    defineField({ name: 'tags', type: 'array', of: [{ type: 'string' }], options: { layout: 'tags' } }),
    ${extraField}
  ],
})
export default defineConfig({ projectId: 'local', dataset: 'production', schema: [author, post], ${extra} })
`)
}

test.after(() => rmSync(dir, { recursive: true, force: true }))

/** A data directory with one project "local" (the configs' projectId): commands without --url work on it. */
function localData(name: string): Record<string, string> {
  const data = join(dir, `${name}-data`)
  const app = new App(loadConfig({ dataDir: data, publicUrl: 'http://127.0.0.1' }))
  const owner = app.admin.createUser({ email: `owner@${name}.test`, name: 'Owner', status: 'active', isInstanceAdmin: true })
  app.admin.createProject({ id: 'local', name, ownerId: owner.id })
  app.admin.db.close()
  return { SEPARE_DATA_DIR: data }
}

// Each test has folders and a data directory of its own and waits for processes most of the time, so four run at once.
describe('separe schema and deploy', { concurrency: 4 }, () => {
test('TES-236: schema deploy also deploys the Structure from the config (dry run, deploy, up to date, invalid, skip)', async () => {
  const site = join(dir, 'with-structure')
  mkdirSync(site)
  const structure = (extra = '') => `structure: { items: [{ kind: 'type', type: 'post', title: 'Posts' }, { kind: 'divider' }, { kind: 'type', type: 'author', title: 'Authors' }${extra}] }`
  writeSiteConfig(site, '', structure())
  const at = { cwd: site, env: localData('with-structure') }
  // Dry run before the schema exists: the structure check reports it may pass once the schema is deployed.
  const dry = await cli(['schema', 'deploy', '--dry-run'], at)
  assert.equal(dry.code, 0, dry.stderr)
  assert.match(flat(dry.stdout), /Structure: invalid against the current schema \(it may pass once the schema is deployed\)/)
  assert.match(dry.stdout, /Dry run: nothing was saved/)
  const deploy = await cli(['schema', 'deploy'], at)
  assert.equal(deploy.code, 0, deploy.stderr)
  assert.match(deploy.stdout, /Deployed schema version 1/)
  assert.match(deploy.stdout, /Deployed the Structure \(version 1, 3 top-level items\)/)
  // Nothing changed: both are up to date; diff --exit-code is clean.
  const again = await cli(['schema', 'deploy'], at)
  assert.match(again.stdout, /Schema: up to date/)
  assert.match(flat(again.stdout), /Structure: 3 top-level items, valid, up to date/)
  assert.equal((await cli(['schema', 'diff', '--exit-code'], at)).code, 0)
  // A structure-only change shows in diff and dry runs, and deploys on its own.
  writeSiteConfig(site, '', structure(", { kind: 'link', title: 'Docs', url: 'https://example.com/docs' }"))
  const d2 = await cli(['schema', 'diff', '--exit-code'], at)
  assert.equal(d2.code, 1)
  assert.match(flat(d2.stdout), /Structure: 4 top-level items, valid, will be updated/)
  const json = JSON.parse((await cli(['schema', 'deploy', '--dry-run', '--json'], at)).stdout)
  assert.deepEqual([json.structure.items, json.structure.changed], [4, true])
  assert.equal((await cli(['schema', 'deploy', '--skip-structure'], at)).stdout.includes('Structure'), false)
  assert.match((await cli(['schema', 'deploy'], at)).stdout, /Deployed the Structure \(version 2/)
  // An invalid structure fails the deploy (exit 1) with paths; the schema part is unaffected.
  writeSiteConfig(site, '', "structure: { items: [{ kind: 'type', type: 'nope' }] }")
  const bad = await cli(['schema', 'deploy'], at)
  assert.equal(bad.code, 1, bad.stdout)
  assert.match(bad.stderr, /Structure not deployed/)
  assert.match(bad.stderr, /items\[0\]/)
})

test('2026-12-02: without `structure` in the config, the plan counts the default Structure of the schema it deploys', async () => {
  const site = join(dir, 'default-structure')
  mkdirSync(site)
  writeSiteConfig(site)
  const at = { cwd: site, env: localData('default-structure') }
  // Nothing deployed yet: the stored schema has no types, the deployed one has author and post.
  const dry = await cli(['schema', 'diff'], at)
  assert.equal(dry.code, 0, dry.stderr)
  assert.match(flat(dry.stdout), /Structure: the default \(generated from the schema\), 2 top-level items, valid/)
  const json = JSON.parse((await cli(['schema', 'deploy', '--dry-run', '--json'], at)).stdout)
  assert.deepEqual([json.structure.source, json.structure.items], ['default', 2])
})

test('invalid schemas fail with paths and exit 1', async () => {
  const site = join(dir, 'bad')
  mkdirSync(site)
  writeSiteConfig(site, "defineField({ name: 'cover', type: 'picture' }),")
  const r = await cli(['schema', 'deploy'], { cwd: site, env: localData('bad') })
  assert.equal(r.code, 1)
  assert.match(r.stderr, /invalid_schema/)
  assert.match(flat(r.stderr), /types\[1\]\.fields\[3\]\.type: Unknown field type "picture"[^\n]*\(unknown_field_type\)/)
  assert.match(r.stderr, /\n {6}hint: .*format: "field-types"/, 'TES-686: the hint of the issue under it')
  let usage = ''
  assert.equal(await schemaCli([], (s) => { usage += s }), 1, 'the usage, in-process (it opens nothing)')
  assert.match(usage, /separe schema diff/)
  // TES-473: without --url, the server CLI opens this machine's data directory (like the other commands).
  const empty = join(dir, 'empty-data')
  const noTarget = await cli(['schema', 'diff'], { cwd: dir, env: { SEPARE_DATA_DIR: empty } })
  assert.equal(noTarget.code, 1)
  assert.match(noTarget.stderr, /No projects in this data directory/)
})

test('TES-473: schema pull and separe api work on the local data directory without --url', async () => {
  const data = join(dir, 'hosted-data')
  const app = new App(loadConfig({ dataDir: data, publicUrl: 'http://127.0.0.1' }))
  const owner = app.admin.createUser({ email: 'o@hosted.test', name: 'Owner', status: 'active', isInstanceAdmin: true })
  const a = app.admin.createProject({ name: 'Hosted A', ownerId: owner.id })
  const b = app.admin.createProject({ name: 'Hosted B', ownerId: owner.id })
  app.schemas.save(a.id, { types: [{ name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } as never, { author: 'test', via: 'code' } as never)
  const env = { SEPARE_DATA_DIR: data }
  // Two projects: --project picks one (the error lists them).
  const which = await cli(['schema', 'pull', '--format', 'json'], { cwd: dir, env })
  assert.equal(which.code, 1)
  assert.match(which.stderr, new RegExp(`${a.id} \\(Hosted A\\)`))
  const pulled = await cli(['schema', 'pull', '--format', 'json', '--project', a.id], { cwd: dir, env })
  assert.equal(pulled.code, 0, pulled.stderr)
  assert.deepEqual(JSON.parse(pulled.stdout).types.map((t: any) => t.name), ['note'])
  const plugins = await cli(['api', 'GET', 'plugins', '--project', b.id], { cwd: dir, env })
  assert.equal(plugins.code, 0, plugins.stderr)
  assert.ok(JSON.parse(plugins.stdout).plugins.some((p: any) => p.name === "seo"), "the built-in plugins of the data directory")
})

test('remote: diff and deploy over HTTP with a token, the plugins part of separe deploy', async () => {
  const app = new App(loadConfig({ dataDir: join(dir, 'server'), publicUrl: 'http://127.0.0.1' }))
  app.setupToken = 'setup-1'
  await app.plugins.register([{ name: 'seo', version: '1.0.0' } as never])
  const http = createHttpApp(app)
  const server = serve({ fetch: http.fetch, port: 0, hostname: '127.0.0.1' })
  await new Promise((r) => server.once('listening', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  try {
    const setup = await (await fetch(`${url}/v1/auth/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Remote' }) })).json() as any
    const pid = setup.project.id
    const { secret } = app.admin.createToken({ projectId: pid, label: 'ci', permissions: ['schema:write'] })
    const site = join(dir, 'remote-site')
    mkdirSync(site)
    writeSiteConfig(site, '', `api: { url: ${JSON.stringify(url)}, tokenEnv: 'CMS_TOKEN' }, plugins: [{ name: 'seo', version: '1.0.0' }, { name: 'missing', version: '0.1.0' }]`)
    writeFileSync(join(site, 'separe.config.ts'), readFileSync(join(site, 'separe.config.ts'), 'utf8').replace("projectId: 'local'", `projectId: ${JSON.stringify(pid)}`))

    const anon = await cli(['schema', 'diff'], { cwd: site })
    assert.equal(anon.code, 1)
    assert.match(anon.stderr, /401/)
    assert.match(anon.stderr, /CMS_TOKEN/)
    const env = { CMS_TOKEN: secret }
    const diff = await cli(['schema', 'diff', '--exit-code'], { cwd: site, env })
    assert.equal(diff.code, 1, diff.stderr)
    assert.match(diff.stdout, new RegExp(`project ${pid}`))
    const deploy = await cli(['schema', 'deploy'], { cwd: site, env })
    assert.equal(deploy.code, 0, deploy.stderr)
    assert.deepEqual(app.schemas.get(pid).def.types.map((t) => t.name), ['author', 'post'])
    // 0.17: one schema:write token deploys the schema and the Structure.
    const sfile = join(site, 'structure.json')
    writeFileSync(sfile, JSON.stringify({ items: [{ kind: 'type', type: 'post', title: 'Posts' }] }))
    const withStructure = await cli(['schema', 'deploy', '--structure', sfile], { cwd: site, env })
    assert.equal(withStructure.code, 0, withStructure.stderr)
    assert.match(withStructure.stdout, /Deployed the Structure \(version 1/)
    // 0.17: the schema owner (schema diff names it). A live takeover needs an admin token (PUT schema/owner); then a deploy needs --takeover.
    assert.match((await cli(['schema', 'diff'], { cwd: site, env })).stdout, /owner code: deployed from code/)
    const own = (token: string) => cli(['api', 'PUT', 'schema/owner', '--data', '{"owner": "live"}'], { cwd: site, env: { CMS_TOKEN: token } })
    assert.equal((await own(secret)).code, 1, 'schema:write cannot take over')
    const { secret: adminSecret } = app.admin.createToken({ projectId: pid, label: 'ci-admin', permissions: ['admin'] })
    assert.equal(app.schemas.owner(pid), 'code')
    assert.equal((await own(adminSecret)).code, 0)
    assert.equal(app.schemas.owner(pid), 'live')
    const blocked = await cli(['schema', 'deploy'], { cwd: site, env })
    assert.equal(blocked.code, 2, blocked.stdout + blocked.stderr)
    assert.match(blocked.stderr, /--takeover/)
    const taken = await cli(['schema', 'deploy', '--takeover'], { cwd: site, env })
    assert.equal(taken.code, 0, taken.stderr)
    assert.match(taken.stdout, /managed in code again/)
    assert.equal(app.schemas.owner(pid), 'code')
    // Flags override the config.
    const viaFlags = await cli(['schema', 'diff', '--url', url, '--project', pid, '--token', secret, '--exit-code'], { cwd: dir })
    assert.equal(viaFlags.code, 1) // no local schema in dir → error
    const list = await cli(['deploy', '--only', 'plugins', '--dry-run', '--exit-code'], { cwd: site, env })
    assert.equal(list.code, 1, list.stdout + list.stderr)
    assert.match(list.stdout, /seo +1\.0\.0 +yes +yes/)
    assert.match(flat(list.stderr), /missing is declared .* but not installed/)
  } finally {
    server.close()
    await app.plugins.dispose()
  }
})

test('schemaToCode emits valid, readable modules', () => {
  const code = schemaToCode({ types: [{ name: 'page', type: 'document', title: "Editor's page", fields: [{ name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image', name: 'figure', fields: [{ name: 'alt', type: 'string' }] }] }] }] })
  assert.match(code, /title: "Editor's page"/)
  assert.ok(existsSync(CLI))
  assert.match(code, /^\/\/ Generated by `separe schema pull`/)
})

test('TES-299: schema pull then schema diff reports nothing (form and page-builder presentation compare by value, not key order)', async () => {
  const site = join(dir, 'stable-diff')
  mkdirSync(site)
  // Keys written in a non-sorted order; pull writes them sorted.
  writeFileSync(join(site, 'separe.config.ts'), `
import { defineConfig } from ${JSON.stringify(SDK)}
export default defineConfig({ projectId: 'local', dataset: 'production', schema: [
  { name: 'lead', type: 'document', visibility: 'private', form: { honeypot: 'website', fields: ['email'], enabled: true }, fields: [{ name: 'email', type: 'string' }] },
  { name: 'page', type: 'document', fields: [{ name: 'sections', type: 'array', of: [
    { type: 'object', name: 'hero', preview: { description: 'Big banner', category: 'Heroes' },
      presets: [{ value: { variant: 'centered', heading: 'Hi' }, title: 'Launch' }],
      fields: [{ name: 'variant', type: 'string', options: { list: [{ value: 'centered', description: 'Centred', title: 'Centered' }], layout: 'radio' } }, { name: 'heading', type: 'string' }] },
  ] }] },
] })
`)
  const at = { cwd: site, env: localData('stable-diff') }
  const deploy = await cli(['schema', 'deploy'], at)
  assert.equal(deploy.code, 0, deploy.stdout + deploy.stderr)
  const pulledFile = join(site, 'pulled.json')
  assert.equal((await cli(['schema', 'pull', '--out', pulledFile], at)).code, 0)
  assert.match(readFileSync(pulledFile, 'utf8'), /"category": "Heroes",\s+"description": "Big banner"/) // sorted on disk
  const diff = await cli(['schema', 'diff', '--schema', pulledFile, '--exit-code'], at)
  assert.equal(diff.code, 0, diff.stdout)
  assert.match(diff.stdout, /No changes/)
  // The config (authored order) also diffs clean against the stored schema.
  const cfg = await cli(['schema', 'diff', '--exit-code'], at)
  assert.equal(cfg.code, 0, cfg.stdout)
})

test('TES-300: a config or schema file that cannot import a package prints the error with a hint and exits 1', async () => {
  const site = join(dir, 'missing-pkg')
  mkdirSync(site)
  writeFileSync(join(site, 'separe.config.ts'), "import seo from 'separe-plugin-does-not-exist'\nexport default { projectId: 'local', schema: [], plugins: [seo] }\n")
  for (const args of [['schema', 'diff'], ['deploy', '--dry-run'], ['schema', 'pull', '--format', 'structure']]) {
    const r = await cli(args, { cwd: site })
    assert.equal(r.code, 1, `${args.join(' ')}: ${r.stderr}`)
    assert.doesNotMatch(r.stderr, /ERR_INVALID_ARG_TYPE|at file:/)
    assert.match(r.stderr, /Cannot find package 'separe-plugin-does-not-exist'/)
    assert.match(flat(r.stderr), /Next: Install the package where separe\.config\.ts lives: cd .+ && npm install separe-plugin-does-not-exist/)
  }
  // A --schema module with a bad import (no config): the same, instead of process.exit('ERR_MODULE_NOT_FOUND').
  const bare = join(dir, 'missing-pkg-schema')
  mkdirSync(bare)
  writeFileSync(join(bare, 'schema.ts'), "import x from '@acme/not-here/sub'\nexport default [x]\n")
  const r = await cli(['schema', 'diff', '--schema', join(bare, 'schema.ts')], { cwd: bare, env: localData('missing-pkg-schema') })
  assert.equal(r.code, 1, r.stderr)
  assert.doesNotMatch(r.stderr, /ERR_INVALID_ARG_TYPE/)
  assert.match(flat(r.stderr), /Next: .*npm install @acme\/not-here *$/)
})
})
