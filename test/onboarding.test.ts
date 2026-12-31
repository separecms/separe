// WS-O (onboarding): separe init, separe doctor, the instance doctor route and MCP tool, starters, the setup
// token rules, the extended setup contract and the Getting started checklist.
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync, statSync, chmodSync, writeFileSync, readdirSync, mkdirSync, symlinkSync, lstatSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFile, spawnSync } from 'node:child_process'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { hashPassword } from '../src/auth/password.ts'
import { assessSecret, passwordScore, generateSetupToken, generateSecretKey, isLocalUrl } from '../src/setup/secrets.ts'
import { loadEnvFile, writeSecretFile, ensureGitignore, renderEnv, quoteEnv } from '../src/setup/env-file.ts'
import { runDoctor, postgresBasics, collationAdvice, looksLikePooler, s3Target, PG_MIN_VERSION_NUM } from '../src/setup/doctor.ts'
import { firstRunSetupToken } from '../src/main.ts'
import { setupTokenWhere } from '../src/setup/wizard.ts'
import { undeliveredText } from '../src/email/status.ts'
import { configFromJson, validateConfig, parseS3Url, initCli } from '../src/cli/init.ts'
import { dockerCompose, systemdUnit, caddyfile, nginxConf, deployFiles } from '../src/setup/deploy-files.ts'
import { structureService } from '../src/structure/service.ts'
import { builtinEntries } from '../src/plugins/builtin.ts'
import { projectUseCases } from '../src/use-cases.ts'
import { TEMPLATE_INFO } from '../src/setup/templates.ts'
import { serverBackups } from '../src/backups/service.ts'

const ROOT = resolve(import.meta.dirname, '..')
const CLI = join(ROOT, 'src', 'cli.ts')
const tmp = mkdtempSync(join(tmpdir(), 'separe-onboarding-'))
after(() => rmSync(tmp, { recursive: true, force: true }))
const dirFor = (name: string) => { const d = join(tmp, name); mkdirSync(d, { recursive: true }); return d }
/** TES-360: node_modules/separe in `d` (this checkout), as `npm create separe` installs it. */
const withSepare = (d: string) => { mkdirSync(join(d, 'node_modules'), { recursive: true }); symlinkSync(resolve(import.meta.dirname, '..'), join(d, 'node_modules', 'separe')) }

// What the runner sets to make every process start faster (the compile cache, its preloads, the migrated database).
const runnerEnv = Object.fromEntries(['NODE_COMPILE_CACHE', 'NODE_OPTIONS', 'SEPARE_TEST_DATABASE_TEMPLATE'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])))
/** Run the CLI with a clean environment (no other SEPARE_* from the test runner). */
function cli(args: string[], cwd: string, env: Record<string, string> = {}, input = '') {
  return new Promise<{ code: number | string | null; out: string; err: string; json: any }>((done) => {
    const child = execFile(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? tmp, NO_COLOR: '1', ...runnerEnv, ...env }, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
      (e, out, err) => done({ code: e ? (e.code ?? null) : 0, out, err, json: (() => { try { return JSON.parse(out) } catch { return null } })() }))
    child.stdin!.on('error', () => {}) // a command that never reads its input
    child.stdin!.end(input)
  })
}
/**
 * initCli in this process, for flag refusals: it returns before it reads the working directory or the environment,
 * so a spawned process (about a second each) proves nothing more. The spawned runs above and below cover the wiring.
 */
async function initRefusal(args: string[]) {
  const lines: string[] = []
  const { log, error } = console
  console.log = console.error = (...a: unknown[]) => { lines.push(a.join(' ')) }
  try { return { code: await initCli(args), json: JSON.parse(lines.join('\n')) } } finally { Object.assign(console, { log, error }) }
}
const mode = (p: string) => (statSync(p).mode & 0o777).toString(8)

// ------------------------------------------------------------------------------------------------ secrets

describe('secrets', () => {
  test('weak and strong setup tokens', () => {
    for (const weak of ['quickstart-setup', 'e2e-setup-token', 'changeme', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'setup-123', '']) assert.equal(assessSecret(weak).strong, false, weak)
    for (let i = 0; i < 20; i++) assert.equal(assessSecret(generateSetupToken()).strong, true)
    assert.equal(assessSecret('3f9c2a7be1d04c8f9a6b5e2d1c0f7a83').strong, true) // openssl rand -hex 16
    assert.match(assessSecret('quickstart-setup').reasons.join(' '), /shorter than 20|guessable/)
    assert.equal(assessSecret(generateSecretKey(), { minLength: 32, minBits: 128 }).strong, true)
  })
  test('password score', () => {
    assert.equal(passwordScore('password123').score <= 1, true)
    assert.equal(passwordScore('short').score, 0)
    assert.equal(passwordScore('orbit-lantern-quiet-maple7').score, 4)
    assert.ok(passwordScore('jana.novak-2026', ['jana.novak@example.com']).tips.some((t) => /name/.test(t)))
  })
  test('local URLs', () => {
    assert.equal(isLocalUrl('http://localhost:4400'), true)
    assert.equal(isLocalUrl('http://127.0.0.1'), true)
    assert.equal(isLocalUrl('https://cms.example.com'), false)
  })
})

describe('first-run setup token', () => {
  const cfg = (publicUrl: string) => loadConfig({ dataDir: tmp, publicUrl })
  const withEnv = (v: string | undefined, fn: () => void) => {
    const prev = process.env.SEPARE_SETUP_TOKEN
    if (v === undefined) delete process.env.SEPARE_SETUP_TOKEN; else process.env.SEPARE_SETUP_TOKEN = v
    const log = console.log, warn = console.warn
    const lines: string[] = []
    console.log = (...a) => lines.push(a.join(' ')); console.warn = (...a) => lines.push(a.join(' '))
    try { fn() } finally { console.log = log; console.warn = warn; if (prev === undefined) delete process.env.SEPARE_SETUP_TOKEN; else process.env.SEPARE_SETUP_TOKEN = prev }
    return lines.join('\n')
  }
  test('generated tokens are strong and printed once', () => {
    let token = ''
    const log = withEnv(undefined, () => { token = firstRunSetupToken(cfg('http://localhost:4400')) })
    assert.equal(assessSecret(token).strong, true)
    assert.ok(log.includes(token))
  })
  test('a weak SEPARE_SETUP_TOKEN warns on localhost and is never printed', () => {
    let token = ''
    const log = withEnv('quickstart-setup', () => { token = firstRunSetupToken(cfg('http://localhost:4400')) })
    assert.equal(token, 'quickstart-setup')
    assert.match(log, /WARNING: SEPARE_SETUP_TOKEN is weak/)
    assert.ok(!log.includes('quickstart-setup'))
  })
  test('a weak SEPARE_SETUP_TOKEN refuses a public server', () => {
    withEnv('quickstart-setup', () => assert.throws(() => firstRunSetupToken(cfg('https://cms.example.com')), (e: { code?: string; hint?: string }) => e.code === 'setup_token_weak' && !!e.hint))
    const strong = generateSetupToken()
    let token = ''
    const log = withEnv(strong, () => { token = firstRunSetupToken(cfg('https://cms.example.com')) })
    assert.equal(token, strong)
    assert.ok(!log.includes(strong))
  })
})

// ------------------------------------------------------------------------------------------------ .env

describe('.env file', () => {
  test('values fill in the environment without overriding it', () => {
    const d = dirFor('envload')
    writeFileSync(join(d, '.env'), 'SEPARE_X_A=from-file\nSEPARE_X_B="quoted value"\n')
    const env: NodeJS.ProcessEnv = { SEPARE_X_A: 'from-env' }
    const r = loadEnvFile(env, d)
    assert.deepEqual(r?.keys, ['SEPARE_X_B'])
    assert.equal(env.SEPARE_X_A, 'from-env')
    assert.equal(env.SEPARE_X_B, 'quoted value')
    assert.equal(loadEnvFile({ SEPARE_ENV_FILE: 'none' }, d), null)
  })
  test('written with 0600, never overwritten without force, backed up with force', () => {
    const d = dirFor('envwrite')
    const p = join(d, '.env')
    const w = writeSecretFile(p, 'A=1\n')
    assert.equal(w.mode, '600')
    assert.throws(() => writeSecretFile(p, 'A=2\n'), (e: { code?: string }) => e.code === 'env_exists')
    assert.equal(readFileSync(p, 'utf8'), 'A=1\n')
    const f = writeSecretFile(p, 'A=3\n', { force: true })
    assert.ok(f.backup && existsSync(f.backup))
    assert.equal(readFileSync(f.backup!, 'utf8'), 'A=1\n')
    assert.equal(mode(f.backup!), '600')
    assert.equal(readFileSync(p, 'utf8'), 'A=3\n')
  })
  test('.gitignore lines are added once', () => {
    const d = dirFor('gitignore')
    writeFileSync(join(d, '.gitignore'), 'node_modules\n.env\n')
    const added = ensureGitignore(d)
    assert.ok(!added.includes('.env') && added.includes('data/'))
    assert.deepEqual(ensureGitignore(d), [])
  })
  test('quoting round-trips through the parser', () => {
    const d = dirFor('quote')
    const values = ['plain', 'with space', "it's", 'a"b', 'x#y', 'postgres://u:p%40ss@h:5432/db?sslmode=require', 'back\\slash', 'a$b', 'q"$`\\x', "it's #1"]
    writeFileSync(join(d, '.env'), renderEnv([{ title: 't', entries: values.map((v, i) => ({ key: `K${i}`, value: v })) }], ['h']))
    const env: NodeJS.ProcessEnv = {}
    loadEnvFile(env, d)
    values.forEach((v, i) => assert.equal(env[`K${i}`], v, quoteEnv(v)))
    // 0.11: values no reader would keep unchanged are refused, never written changed.
    for (const v of [`pa'ss"word`, "it's\\back", "a'b$c", 'two\nlines']) assert.throws(() => quoteEnv(v, 'K'), (e: any) => e.code === 'init_invalid_config' && /K cannot/.test(e.message), v)
  })
  test('0.11: a symlink at the .env path is replaced, never written through', () => {
    const d = dirFor('symlink')
    const target = join(d, 'elsewhere.txt')
    symlinkSync(target, join(d, '.env')) // dangling
    assert.throws(() => writeSecretFile(join(d, '.env'), 'A=1\n'), (e: any) => e.code === 'env_exists')
    writeSecretFile(join(d, '.env'), 'A=1\n', { force: true })
    assert.equal(existsSync(target), false, 'nothing was written where the link pointed')
    assert.equal(lstatSync(join(d, '.env')).isSymbolicLink(), false)
    assert.equal(mode(join(d, '.env')), '600')
  })
})

// ------------------------------------------------------------------------------------------------ deployment files

test('deployment files have safe defaults', () => {
  const i = { dir: '/srv/cms', separeRoot: '/opt/separe', port: 4400, publicUrl: 'https://cms.example.com', dataDir: '/srv/cms/data', postgres: true }
  const compose = dockerCompose(i)
  assert.match(compose, /"127\.0\.0\.1:\$\{SEPARE_HOST_PORT:-4400\}:4400"/)
  assert.match(compose, /SEPARE_POSTGRES_PASSWORD:\?/)
  assert.ok(!/5432:5432/.test(compose), 'Postgres is not published')
  // Hardening, like the repository's docker-compose.yml (scripts/check-docker-context.mjs).
  assert.match(compose, /read_only: true/)
  assert.equal(compose.match(/cap_drop: \[ALL\]/g)?.length, 2)
  assert.equal(compose.match(/no-new-privileges:true/g)?.length, 2)
  assert.match(compose, /^ {4}user: "1000:1000"$/m, 'TES-529: the image starts as root; without capabilities it must start as node')
  assert.match(compose, /SEPARE_HOST: 0\.0\.0\.0/)
  assert.match(compose, /image: postgres:17\.\d+/)
  const unit = systemdUnit(i)
  assert.match(unit, /NoNewPrivileges=true/)
  assert.match(unit, /ReadWritePaths=\/srv\/cms\/data/)
  assert.match(unit, /SEPARE_HOST=127\.0\.0\.1/)
  assert.match(caddyfile(i), /^cms\.example\.com \{/m)
  assert.match(nginxConf(i), /return 301 https/)
  // TES-450: the proxy's note names the trusted proxies init writes: loopback on the host, private with Docker.
  assert.match(caddyfile(i), /SEPARE_TRUSTED_PROXIES=loopback/)
  assert.match(caddyfile({ ...i, docker: true }), /SEPARE_TRUSTED_PROXIES=private/)
  assert.match(nginxConf({ ...i, docker: true }), /SEPARE_TRUSTED_PROXIES=private/)
  assert.match(deployFiles(['docker', 'caddy'], i).find((f) => f.file === 'Caddyfile')!.content, /SEPARE_TRUSTED_PROXIES=private/)
})

// ------------------------------------------------------------------------------------------------ init

// Each test has a folder of its own and waits for processes most of the time, so four run at once.
describe('separe init', { concurrency: 4 }, () => {
  test('local with an admin and a project: .env 0600, data dir 0700; no overwrite; --force keeps a backup and the key', async () => {
    const d = dirFor('init-sqlite')
    withSepare(d) // TES-360: the starter schema imports separe/schema, as in a create-separe project
    const r = await cli(['init', '--yes', '--json', '--port', '4499', '--admin-email', 'owner@init.test', '--project', 'Init site'], d)
    assert.equal(r.code, 0, r.err + r.out)
    const j = r.json
    assert.equal(j.ok, true)
    assert.equal(j.where, 'local')
    assert.equal(j.storage, 'sqlite')
    assert.equal(j.publicUrl, 'http://localhost:4499')
    assert.equal(j.admin.created, true)
    assert.ok(j.admin.generatedPassword.length >= 20)
    assert.equal(j.project.name, 'Init site')
    assert.equal(j.setup, null)
    assert.deepEqual(j.warnings, [])
    assert.equal(mode(join(d, '.env')), '600')
    assert.equal(mode(join(d, 'data')), '700')
    const env = readFileSync(join(d, '.env'), 'utf8')
    assert.match(env, /^SEPARE_SECRET_KEY=\S{40,}$/m)
    assert.ok(!/SEPARE_SETUP_TOKEN|SEPARE_EMAIL|SEPARE_S3|SEPARE_DATABASE_URL/.test(env), 'only the defaults')
    assert.ok(j.env.find((e: { key: string }) => e.key === 'SEPARE_SECRET_KEY').value === '***', 'secrets are redacted in the JSON')
    assert.match(readFileSync(join(d, '.gitignore'), 'utf8'), /^\.env$/m)
    // The admin and the empty project exist in the instance init created.
    const app = new App(loadConfig({ dataDir: join(d, 'data'), databaseUrl: undefined })) // init wrote SQLite, also when the suite runs on Postgres
    assert.equal(app.admin.userCount(), 1)
    const project = app.admin.listProjects()[0]
    assert.equal(project.name, 'Init site')
    // TES-360: the clean starter schema is in separe.config.ts and deployed (owner code), with its Structure.
    assert.deepEqual(app.schemas.get(project.id).def.types.map((t) => t.name), ['siteSettings'])
    assert.equal(app.schemas.owner(project.id), 'code')
    assert.deepEqual({ ...j.schema, file: realpathSync(j.schema.file) }, { template: 'clean', file: realpathSync(join(d, 'separe.config.ts')), deployed: { version: app.schemas.get(project.id).version, types: ['siteSettings'] } })
    const code = readFileSync(join(d, 'separe.config.ts'), 'utf8')
    assert.match(code, new RegExp(`projectId: '${project.id}'`))
    assert.match(code, /api: \{ url: 'http:\/\/localhost:4499' \}/)
    assert.match(code, /type: 'seoSite'/)
    // Never overwrite silently.
    const again = await cli(['init', '--yes', '--json', '--port', '4499'], d)
    assert.equal(again.code, 1)
    assert.equal(again.json.error.code, 'init_env_exists')
    assert.ok(again.json.error.hint.includes('--force'))
    assert.equal(readFileSync(join(d, '.env'), 'utf8'), env)
    const forced = await cli(['init', '--yes', '--json', '--port', '4499', '--force'], d)
    assert.equal(forced.code, 0, forced.out)
    const backup = forced.json.files.find((f: { path: string }) => f.path.endsWith('.env')).backup
    assert.equal(readFileSync(backup, 'utf8'), env)
    assert.equal(mode(backup), '600')
    // --force keeps the secret key (stored credentials and 2FA secrets stay readable).
    const key = /^SEPARE_SECRET_KEY=(\S+)$/m.exec(env)![1]
    assert.equal(/^SEPARE_SECRET_KEY=(\S+)$/m.exec(readFileSync(join(d, '.env'), 'utf8'))![1], key)
    assert.ok(!forced.json.generated.includes('SEPARE_SECRET_KEY'))
    assert.ok(forced.json.warnings.some((w: string) => w.includes('Kept SEPARE_SECRET_KEY')))
    // Schema code is never replaced, not even with --force.
    assert.ok(forced.json.warnings.some((w: string) => /Kept .*separe\.config\.ts: init never replaces schema code/.test(w)))
    assert.equal(readFileSync(join(d, 'separe.config.ts'), 'utf8'), code)
  })

  test('--template blog: post, page, author, category and siteSettings, deployed with a Structure; bad names are 400', async () => {
    const d = dirFor('init-blog')
    withSepare(d)
    const plan = await cli(['init', '--yes', '--json', '--dry-run', '--port', '4499', '--admin-email', 'blog@init.test', '--project', 'Blog', '--template', 'blog'], d)
    assert.equal(plan.code, 0, plan.err + plan.out)
    assert.ok(plan.json.files.some((f: { path: string; description: string }) => f.path.endsWith('/init-blog/separe.config.ts') && /post, page, author, category/.test(f.description)))
    assert.ok(plan.json.actions.includes('Deploy the "blog" starter schema to the project'))
    assert.ok(!existsSync(join(d, 'separe.config.ts')), 'the dry run writes nothing')
    const r = await cli(['init', '--yes', '--json', '--port', '4499', '--admin-email', 'blog@init.test', '--project', 'Blog', '--template', 'blog'], d)
    assert.equal(r.code, 0, r.err + r.out)
    assert.deepEqual(r.json.schema.deployed.types, ['siteSettings', 'post', 'page', 'author', 'category'])
    const app = new App(loadConfig({ dataDir: join(d, 'data'), databaseUrl: undefined }))
    const pid = r.json.project.id
    const post = app.schemas.get(pid).def.types.find((t) => t.name === 'post')!
    assert.ok(post.fields!.some((f) => f.name === 'seo' && f.type === 'seo'))
    // TES-892: the starter's use case is the one the new project has, so its dashboard starts from that template.
    await app.plugins.register(builtinEntries(new Set()))
    assert.equal(projectUseCases(app, app.admin.project(pid)!).primary, TEMPLATE_INFO.blog.useCase)
    const st = structureService(app).state(pid)
    assert.equal(st.source, 'custom')
    assert.deepEqual(st.structure.items.slice(0, 3).map((i: any) => i.kind), ['document', 'divider', 'type'])
    assert.match(readFileSync(join(d, 'separe.config.ts'), 'utf8'), /S\.documentTypeListItem\('post'\)\.title\('Posts'\)/)
    assert.ok(r.json.next.some((n: string) => /starter schema "blog", deployed to Blog/.test(n)))
    // TES-747: the next steps and the written files link the docs website, never a path of the source repository.
    const written = [r.json.next.join('\n'), readFileSync(join(d, 'separe.config.ts'), 'utf8'), readFileSync(join(d, '.env'), 'utf8')].join('\n')
    assert.doesNotMatch(written, /(?<![\w/.:-])docs\/[\w/.-]+\.md/)
    assert.match(written, /https:\/\/separe\.dev\/docs\/getting-started\/quick-start/)
    assert.ok(r.json.next.some((n: string) => /npx separe login, then npx separe schema deploy/.test(n)), r.json.next.join('\n'))
    const bad = await cli(['init', '--yes', '--json', '--template', 'shop'], dirFor('init-bad-template'))
    assert.equal(bad.json.error.code, 'init_invalid_config')
    assert.match(bad.json.error.message, /template must be clean or blog/)
  })

  test('create-separe: the project depends on the separe client (the starter schema imports it); --template goes to init', () => {
    const d = join(tmp, 'create-separe-site')
    const r = spawnSync(process.execPath, [join(ROOT, 'packages', 'create-separe', 'index.mjs'), d, '--no-install', '--template', 'blog'], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    const pkg = JSON.parse(readFileSync(join(d, 'package.json'), 'utf8'))
    assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['@separecms/server', 'separe'])
    assert.match(spawnSync(process.execPath, [join(ROOT, 'packages', 'create-separe', 'index.mjs'), '--help'], { encoding: 'utf8' }).stdout, /--template <clean\|blog>/)
  })

  test('a schema mistake in the separe.config of the server directory never keeps the hosted server from starting', async () => {
    const d = dirFor('init-bad-schema')
    const file = join(d, 'separe.config.mjs')
    writeFileSync(file, 'export default { plugins: [], schema: [{ name: "post", type: "document", fields: [{ name: "x", type: "nope" }] }] }\n')
    const app = new App(loadConfig({ dataDir: join(d, 'data'), databaseUrl: undefined }))
    await app.plugins.loadFromConfig(file)
    assert.equal(app.plugins.configFile, file)
    await app.plugins.dispose()
  })

  test('TES-746: in a "type": "commonjs" package (npm init -y) init writes separe.config.mts, which the server and doctor load', async () => {
    const d = dirFor('init-commonjs')
    withSepare(d)
    writeFileSync(join(d, 'package.json'), JSON.stringify({ name: 'cms', version: '1.0.0', type: 'commonjs' }))
    const r = await cli(['init', '--yes', '--json', '--port', '4499', '--admin-email', 'cjs@init.test', '--project', 'CJS'], d)
    assert.equal(r.code, 0, r.err + r.out)
    assert.equal(realpathSync(r.json.schema.file), realpathSync(join(d, 'separe.config.mts')))
    assert.ok(!existsSync(join(d, 'separe.config.ts')))
    const { loadConfigFile } = await import('../src/plugins/config.ts')
    const loaded = await loadConfigFile(join(d, 'separe.config.mts'))
    assert.equal(loaded.config.projectId, r.json.project.id)
    const doctor = await runDoctor({ env: { SEPARE_DATA_DIR: join(d, 'data') }, offline: true, only: ['config'], cwd: d })
    assert.equal(doctor.checks[0].status, 'ok', JSON.stringify(doctor.checks))
    assert.match(doctor.checks[0].message, /separe\.config\.mts loads/)
    // A "type": "module" package keeps separe.config.ts.
    const m = dirFor('init-esm')
    withSepare(m)
    writeFileSync(join(m, 'package.json'), JSON.stringify({ name: 'cms', type: 'module' }))
    const esm = await cli(['init', '--yes', '--json', '--dry-run', '--port', '4499', '--admin-email', 'esm@init.test', '--project', 'ESM'], m)
    assert.ok(esm.json.files.some((f: { path: string }) => f.path.endsWith('/init-esm/separe.config.ts')), JSON.stringify(esm.json.files))
  })

  test('TES-746: a separe.config.ts that Node loads as CommonJS names the cause, and doctor fails as the server would', async () => {
    const d = dirFor('config-commonjs')
    writeFileSync(join(d, 'package.json'), JSON.stringify({ name: 'cms', type: 'commonjs' }))
    writeFileSync(join(d, 'separe.config.ts'), "import { join } from 'node:path'\nexport default { plugins: [], x: join('a', 'b') }\n")
    const { loadConfigFile, ConfigError } = await import('../src/plugins/config.ts')
    const err = await loadConfigFile(join(d, 'separe.config.ts')).then(() => null, (e) => e)
    assert.ok(err instanceof ConfigError)
    assert.match(err.message, /separe\.config\.ts uses import\/export, but Node loads it as CommonJS: .*package\.json sets "type": "commonjs"/)
    assert.doesNotMatch(err.hint!, /syntax error/)
    assert.match(err.hint!, /Rename it to separe\.config\.mts .* or set "type": "module" .*npm pkg set type=module/)
    const doctor = await runDoctor({ env: { SEPARE_DATA_DIR: join(d, 'data') }, offline: true, only: ['config'], cwd: d })
    assert.equal(doctor.checks[0].status, 'fail')
    assert.match(doctor.checks[0].message, /loads it as CommonJS/)
    assert.match(doctor.checks[0].hint!, /separe\.config\.mts/)
    // Renamed, it loads.
    writeFileSync(join(d, 'separe.config.mts'), readFileSync(join(d, 'separe.config.ts'), 'utf8'))
    rmSync(join(d, 'separe.config.ts'))
    assert.equal((await loadConfigFile(join(d, 'separe.config.mts'))).config.plugins!.length, 0)
  })

  test('the starter schema is not written where separe does not resolve, and the setup still succeeds', async () => {
    const d = dirFor('init-no-separe')
    const r = await cli(['init', '--yes', '--json', '--port', '4499', '--admin-email', 'x@init.test', '--project', 'P'], d)
    assert.equal(r.code, 0, r.err + r.out)
    assert.equal(r.json.schema.file, null)
    assert.match(r.json.schema.skipped, /npm install separe/)
    assert.ok(!existsSync(join(d, 'separe.config.ts')))
    const app = new App(loadConfig({ dataDir: join(d, 'data'), databaseUrl: undefined }))
    assert.equal(app.schemas.get(r.json.project.id).def.types.length, 0, 'nothing deployed that is not in code')
  })

  test('interactive: four questions, a review, then the files; cancelling writes nothing', async () => {
    const d = dirFor('init-interactive')
    withSepare(d)
    // where (local), public URL, admin email, starter schema (2 = blog), confirm
    const r = await cli(['init', '--port', '4499'], d, {}, ['1', 'http://localhost:4499', 'me@int.test', '2', 'y', ''].join('\n'))
    assert.equal(r.code, 0, r.out + r.err)
    assert.match(r.out, /1\/4  Where does it run\?/)
    assert.match(r.out, /3\/4  First admin/)
    assert.match(r.out, /4\/4  Starter schema/)
    assert.match(r.out, /separe\.config\.ts .*starter schema "blog"/)
    assert.match(readFileSync(join(d, 'separe.config.ts'), 'utf8'), /projectId: process\.env\.SEPARE_PROJECT_ID/)
    assert.match(r.out, /Create the instance admin me@int\.test/)
    assert.match(r.out, /Separe is set up/)
    assert.match(r.out, /Admin: +me@int\.test\n +Password: +\S{20,}/)
    assert.equal(mode(join(d, '.env')), '600')
    // "later": the admin is created in the Studio with the setup token.
    const later = dirFor('init-later')
    const l = await cli(['init'], later, {}, ['2', 'https://cms.example.com', '', '', 'y', ''].join('\n'))
    assert.equal(l.code, 0, l.out + l.err)
    const env = readFileSync(join(later, '.env'), 'utf8')
    assert.match(env, /^SEPARE_PUBLIC_URL=https:\/\/cms\.example\.com$/m)
    assert.match(env, /^SEPARE_SETUP_TOKEN=\S+$/m)
    assert.match(env, /^SEPARE_HOST=127\.0\.0\.1$/m)
    assert.match(l.out, /TLS reverse proxy/)
    // A server needs its public address.
    const local = await cli(['init'], dirFor('init-server-local'), {}, ['2', 'http://localhost:4400', 'https://cms.example.com', '', '', 'n', ''].join('\n'))
    assert.match(local.out, /A server needs the address people use/)
    const d2 = dirFor('init-cancel')
    const c = await cli(['init', '--port', '4499'], d2, {}, ['1', '', '', '', 'n', ''].join('\n'))
    assert.equal(c.code, 130, c.out)
    assert.deepEqual(readdirSync(d2), [])
  })

  test('without an admin: a strong setup token in .env', async () => {
    const d = dirFor('init-token')
    const r = await cli(['init', '--yes', '--json', '--port', '4499', '--project', 'Later'], d)
    assert.equal(r.code, 0, r.out + r.err)
    const token = /^SEPARE_SETUP_TOKEN=(\S+)$/m.exec(readFileSync(join(d, '.env'), 'utf8'))?.[1]
    assert.ok(token && assessSecret(token).strong)
    assert.ok(r.json.setup.tokenIn.includes('SEPARE_SETUP_TOKEN'))
    assert.ok(!r.out.includes(token!), 'the JSON output never contains the token')
    assert.equal(r.json.project, null)
    assert.ok(r.json.warnings.some((w: string) => /name it in the Studio/.test(w)))
  })

  test('--with postgres,docker,caddy: dry run writes nothing and redacts the URL', async () => {
    const d = dirFor('init-pg')
    const r = await cli(['init', '--yes', '--json', '--dry-run', '--with', 'postgres,docker,caddy', '--public-url', 'https://cms.example.com', '--s3-url', 's3://AKIA123:sec%2Fret@fsn1.your-objectstorage.com/media?region=auto&prefix=separe/'], d)
    assert.equal(r.code, 0, r.out + r.err)
    assert.equal(r.json.dryRun, true)
    assert.equal(r.json.where, 'server', 'a non-local URL is a server')
    assert.deepEqual([...r.json.with].sort(), ['caddy', 'docker', 'postgres', 's3'])
    assert.deepEqual(readdirSync(d), [])
    const env = Object.fromEntries(r.json.env.map((e: { key: string; value: string }) => [e.key, e.value]))
    assert.match(env.SEPARE_DATABASE_URL, /^postgres:\/\/separe:\*\*\*@postgres:5432\/separe$/)
    assert.equal(env.SEPARE_S3_URL.includes('AKIA123') || env.SEPARE_S3_URL.includes('sec'), false, env.SEPARE_S3_URL)
    const keys = Object.keys(env)
    assert.ok(!keys.includes('SEPARE_DATA_DIR') && !keys.includes('SEPARE_PORT'), 'the container sets its own data dir and port')
    assert.equal(env.SEPARE_TRUSTED_PROXIES, 'private', 'TES-464: Caddy on the Compose network')
    // TES-517: email and the AI provider are set up in the Studio; init writes none of their variables.
    for (const gone of ['SEPARE_EMAIL_URL', 'SEPARE_EMAIL_FROM', 'ANTHROPIC_API_KEY', 'SEPARE_LLM_PROVIDER', 'SEPARE_MODULES', 'SEPARE_S3_BUCKET']) assert.ok(!keys.includes(gone), gone)
    assert.deepEqual(r.json.files.map((f: { path: string }) => f.path.split('/').pop()).sort(), ['.env', '.gitignore', 'Caddyfile', 'docker-compose.yml'])
  })
})

// One at a time: initRefusal replaces the console of this process while it waits.
describe('separe init: values, URLs and the config file', () => {
  test('the value flags write only the new variable names', async () => {
    const d = dirFor('init-urls')
    const r = await cli(['init', '--yes', '--json', '--no-test', '--port', '4499', '--s3-url', 's3+http://KEY:SECRET@localhost:9000/media?pathStyle=1'], d)
    assert.equal(r.code, 0, r.out + r.err)
    const env = readFileSync(join(d, '.env'), 'utf8')
    assert.match(env, /^SEPARE_S3_URL='?s3\+http:\/\/KEY:SECRET@localhost:9000\/media\?pathStyle=1'?$/m)
    assert.doesNotMatch(env, /SEPARE_EMAIL|ANTHROPIC|SEPARE_LLM/)
    // TES-517: the flags for email and AI are gone (Server admin › Email, Server admin › AI).
    for (const flag of ['--email-url', '--ai-key']) assert.equal((await initRefusal(['--yes', '--json', '--no-test', flag, 'x'])).json.error.code, 'init_invalid_config', flag)
  })

  test('Postgres with an external URL: the live test fails with a hint; --no-test writes it', async () => {
    const d = dirFor('init-pg-ext')
    const r = await cli(['init', '--yes', '--json', '--database-url', 'postgres://u:secret@127.0.0.1:1/db'], d)
    assert.equal(r.code, 1)
    assert.equal(r.json.error.code, 'init_check_failed')
    assert.ok(!JSON.stringify(r.json).includes('secret@'), 'the password is never echoed')
    assert.ok(!existsSync(join(d, '.env')))
    const w = await cli(['init', '--yes', '--json', '--no-test', '--database-url', 'postgres://u:secret@127.0.0.1:1/db'], d)
    assert.equal(w.code, 0, w.out)
    assert.equal(w.json.storage, 'postgres')
    assert.match(readFileSync(join(d, '.env'), 'utf8'), /^SEPARE_DATABASE_URL=postgres:\/\/u:secret@127\.0\.0\.1:1\/db$/m)
  })

  test('--analytics: main needs Postgres, another Postgres is tested, and its URL can come from the environment (TES-995)', async () => {
    const d = dirFor('init-analytics')
    const main = await cli(['init', '--yes', '--json', '--no-test', '--with', 'postgres,docker', '--analytics', 'main'], d)
    assert.equal(main.code, 0, main.out)
    assert.deepEqual(main.json.env.find((e: { key: string }) => e.key === 'SEPARE_ANALYTICS_DATABASE_URL')?.value, 'main')
    assert.match(readFileSync(join(d, '.env'), 'utf8'), /^SEPARE_ANALYTICS_DATABASE_URL=main$/m)
    const alone = await cli(['init', '--yes', '--json', '--analytics', 'main'], dirFor('init-analytics-main'))
    assert.deepEqual([alone.code, alone.json.error.details.errors.map((e: { path: string }) => e.path)], [1, ['analytics']])
    const gone = await cli(['init', '--yes', '--json', '--analytics', 'postgres://u:secret@127.0.0.1:1/db'], dirFor('init-analytics-gone'))
    assert.equal(gone.json.error.code, 'init_check_failed')
    assert.ok(!gone.out.includes('secret@'), 'the password is never echoed')
    const none = await cli(['init', '--yes', '--json', '--no-test', '--analytics', 'postgres'], dirFor('init-analytics-none'))
    assert.match(none.json.error.message, /SEPARE_ANALYTICS_DATABASE_URL/)
  })

  test('config JSON: unknown keys and bad values are listed with paths', async () => {
    const d = dirFor('init-config')
    writeFileSync(join(d, 'setup.json'), JSON.stringify({ where: 'moon', publicUrl: 'cms.example.com', with: ['s3'], s3Url: 'https://x', admin: { email: 'nope', password: 'password1234' }, colour: 'blue', starter: 'blog' }))
    const r = await cli(['init', '--config', 'setup.json', '--json'], d)
    assert.equal(r.code, 1)
    assert.equal(r.json.error.code, 'init_invalid_config')
    // Unknown keys are reported first, alone.
    assert.deepEqual(r.json.error.details.errors.map((e: { path: string }) => e.path), ['colour', 'starter'])
    const base = (patch: Record<string, unknown> = {}) => ({ where: 'local' as const, file: false, dir: d, dataDir: './data', root: d, publicUrl: 'http://localhost:4400', port: 4400, admin: null, project: null, template: 'clean' as const, with: [], ...patch })
    const { config } = configFromJson({ where: 'moon', publicUrl: 'cms.example.com', with: ['s3', 'kafka'], admin: { email: 'nope', password: 'password1234' } }, base())
    const paths = validateConfig(config).map((i) => i.path)
    for (const p of ['where', 'publicUrl', 'with', 'admin.email', 'admin.password']) assert.ok(paths.includes(p), `${p} in ${paths.join(', ')}`)
    const v = (patch: Record<string, unknown>) => validateConfig(base(patch) as never).map((i) => i.path)
    assert.deepEqual(v({ with: ['email'] }), ['with'], 'TES-517: email is set up in Server admin › Email')
    assert.deepEqual(v({ with: ['ai'] }), ['with'], 'TES-517: the AI provider is set up in Server admin › AI')
    assert.deepEqual(v({ with: ['postgres'] }), ['databaseUrl'])
    assert.deepEqual(v({ with: ['postgres', 'docker'] }), [], 'Postgres in Compose')
    // TES-450: two ways to run the server, or two proxies on port 443, would collide.
    assert.deepEqual(v({ with: ['docker', 'systemd'] }), ['with'], 'Compose or a systemd unit, not both')
    assert.deepEqual(v({ with: ['caddy', 'nginx'] }), ['with'], 'one reverse proxy')
    assert.match(validateConfig(base({ with: ['docker', 'systemd'] }) as never)[0].message, /both run Separe/)
    assert.deepEqual(v({ with: ['s3'], s3Url: 'https://bucket' }), ['s3Url'])
    assert.deepEqual(v({ where: 'server' }), ['publicUrl'], 'a server is not on localhost')
    assert.deepEqual(v({ template: 'shop' }), ['template'])
    assert.equal(configFromJson({ template: 'blog' }, base()).config.template, 'blog')
    assert.deepEqual(configFromJson({ admin: 'me@x.test' }, base()).config.admin, { email: 'me@x.test' })
    assert.equal(configFromJson({ admin: 'later' }, base({ admin: { email: 'a@b.test' } })).config.admin, null)
    // Values that end up in the Caddyfile, nginx.conf or the systemd unit as they are.
    const srv = base({ where: 'server', publicUrl: 'https://cms.example.com', with: ['systemd', 'nginx'] })
    assert.deepEqual(validateConfig(srv as never), [])
    const bad = (patch: Record<string, unknown>) => validateConfig({ ...srv, ...patch } as never).map((i) => i.path)
    assert.deepEqual(bad({ domain: 'x.com;\n location /admin { return 200; }' }), ['domain'])
    assert.deepEqual(bad({ publicUrl: 'https://a{b}.c;d' }), ['publicUrl'])
    assert.deepEqual(bad({ dataDir: './data\nExecStartPre=/bin/sh' }), ['dataDir'])
    assert.deepEqual(bad({ dir: '/srv/my cms' }), ['dir'])
    assert.deepEqual(bad({ domain: 'cms.example.com', where: 'local', publicUrl: 'http://127.0.0.1:4400' }), [])
    for (const gone of ['--starter', '--site', '--mode', '--deploy', '--email', '--locales', '--project-name']) {
      const flags = await initRefusal(['--yes', '--json', gone, 'x'])
      assert.deepEqual([flags.code, flags.json.error.code], [1, 'init_invalid_config'], gone)
    }
    assert.equal((await initRefusal(['--json'])).json.error.code, 'init_invalid_config', '--json needs --yes')
  })

  test('the S3 URL parser of the live test', () => {
    const hz = parseS3Url('s3://AK:se%2Fc@fsn1.your-objectstorage.com/media?region=eu&prefix=t/', {})!
    assert.deepEqual({ endpoint: hz.endpoint, bucket: hz.bucket, region: hz.region, prefix: hz.prefix, accessKeyId: hz.accessKeyId, secretAccessKey: hz.secretAccessKey }, { endpoint: 'https://fsn1.your-objectstorage.com', bucket: 'media', region: 'eu', prefix: 't/', accessKeyId: 'AK', secretAccessKey: 'se/c' })
    assert.equal(parseS3Url('s3://AK:S@s3.eu-central-1.amazonaws.com/bk?region=eu-central-1', {})?.endpoint, undefined)
    assert.equal(parseS3Url('s3://AK:S@/bk?region=eu-central-1', {})?.endpoint, undefined, 'no host is AWS')
    assert.equal(parseS3Url('s3+http://AK:S@localhost:9000/bk', {})?.endpoint, 'http://localhost:9000')
    assert.notEqual(parseS3Url('s3+http://AK:S@localhost:9000/bk', {})?.forcePathStyle, false) // path style by default for localhost
    assert.equal(parseS3Url('s3://AK:S@minio.internal/bk/some/prefix/', {})?.prefix, 'some/prefix/')
    assert.equal(parseS3Url('s3://@/bk', { AWS_ACCESS_KEY_ID: 'ENV', AWS_SECRET_ACCESS_KEY: 'X' })?.accessKeyId, 'ENV')
    for (const bad of ['', 'https://x/y', 's3://host/bucket', 's3://AK:S@host/']) assert.equal(parseS3Url(bad, {}), null, bad)
  })
})

// ------------------------------------------------------------------------------------------------ doctor (CLI)

describe('separe doctor', { concurrency: 4 }, () => {
  test('healthy after init; --json and exit code 0', async () => {
    const d = dirFor('doctor-ok')
    assert.equal((await cli(['init', '--yes', '--json', '--port', '4499', '--admin-email', 'o@doc.test', '--project', 'Doctor'], d)).code, 0)
    const r = await cli(['doctor', '--json', '--offline'], d)
    assert.equal(r.code, 0, r.out)
    const by = Object.fromEntries(r.json.checks.map((c: { id: string; status: string }) => [c.id, c.status]))
    for (const id of ['node', 'config', 'env_file', 'data_dir', 'secret_key', 'database', 'migrations', 'email']) assert.equal(by[id], 'ok', `${id}: ${JSON.stringify(r.json.checks.find((c: { id: string }) => c.id === id))}`)
    // The disk check reads the machine the tests run on: a nearly full disk (under 10 % free) is a warning, not a bug.
    const disk = r.json.checks.find((c: { id: string }) => c.id === 'disk') as { status: string; details: { freeBytes: number; totalBytes: number } }
    assert.equal(disk.status, disk.details.freeBytes / disk.details.totalBytes < 0.1 ? 'warn' : 'ok', JSON.stringify(disk))
    assert.equal(by.setup_token, 'skip')
    assert.equal(by.backups, 'warn')
    assert.ok(!r.out.includes(readFileSync(join(d, '.env'), 'utf8').match(/SEPARE_SECRET_KEY=(\S+)/)![1]), 'no secret in the report')
    // Human output: ✓ / ! / – with hints.
    const h = await cli(['doctor', '--offline'], d)
    assert.match(h.out, /✓ Secret key/)
    assert.match(h.out, /! Backups/)
    assert.match(h.out, /→ Add one in Settings › Data › Backups/)
  })
  test('bad .env permissions fail, group-readable warns', async () => {
    const d = dirFor('doctor-perms')
    assert.equal((await cli(['init', '--yes', '--json', '--port', '4499'], d)).code, 0)
    chmodSync(join(d, '.env'), 0o644)
    const r = await cli(['doctor', '--json', '--offline', '--only', 'env_file'], d)
    assert.equal(r.code, 1)
    assert.equal(r.json.checks[0].status, 'fail')
    assert.match(r.json.checks[0].hint, /^chmod 600 .*doctor-perms\/\.env$/)
    chmodSync(join(d, '.env'), 0o640)
    assert.equal((await cli(['doctor', '--json', '--offline', '--only', 'env_file'], d)).json.checks[0].status, 'warn')
  })
  test('a weak setup token while nobody has signed up', async () => {
    const d = dirFor('doctor-token')
    const local = await cli(['doctor', '--json', '--offline', '--only', 'setup_token'], d, { SEPARE_DATA_DIR: join(d, 'data'), SEPARE_SETUP_TOKEN: 'quickstart-setup' })
    assert.equal(local.json.checks[0].status, 'warn')
    const pub = await cli(['doctor', '--json', '--offline', '--only', 'setup_token,secret_key'], d, { SEPARE_DATA_DIR: join(d, 'data'), SEPARE_SETUP_TOKEN: 'quickstart-setup', SEPARE_PUBLIC_URL: 'https://cms.example.com' })
    assert.equal(pub.code, 1)
    assert.deepEqual(pub.json.checks.map((c: { status: string }) => c.status), ['warn', 'fail'], '(secret_key, setup_token): an unset secret key only warns, the server generates one')
  })
  test('a broken database URL fails with a hint', async () => {
    const d = dirFor('doctor-db')
    const r = await cli(['doctor', '--json', '--offline', '--only', 'config,database'], d, { SEPARE_DATABASE_URL: 'postgres://u:pw@127.0.0.1:1/db', SEPARE_DATA_DIR: join(d, 'data') })
    assert.equal(r.code, 1)
    const db = r.json.checks.find((c: { id: string }) => c.id === 'database')
    assert.equal(db.status, 'fail')
    assert.ok(db.hint)
    assert.ok(!JSON.stringify(r.json).includes(':pw@'), 'the password is never shown')
    const bad = await cli(['doctor', '--json', '--offline', '--only', 'config'], d, { SEPARE_DATABASE_URL: 'mysql://x', SEPARE_DATA_DIR: join(d, 'data') })
    assert.equal(bad.json.checks[0].status, 'fail')
  })
  test('typos in variable names are flagged', async () => {
    const d = dirFor('doctor-typo')
    const r = await cli(['doctor', '--json', '--offline', '--only', 'config'], d, { SEPARE_PUBLC_URL: 'x', SEPARE_DATA_DIR: join(d, 'data') })
    assert.match(r.json.checks[0].message, /SEPARE_PUBLC_URL \(did you mean SEPARE_PUBLIC_URL\?\)/)
  })
})

// ------------------------------------------------------------------------------------------------ HTTP + MCP

describe('instance doctor route, MCP tools, setup and the checklist', () => {
  const dir = dirFor('http')
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://localhost:4499' }))
  app.setupToken = 'setup-onboarding'
  const http = createHttpApp(app)
  let cookie = '', csrf = ''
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
    return { status: res.status, json, cookie: (set && /^separe_session(_\d+)?=/.test(set)) ? set.split(';')[0] : '' }
  }
  let pid = ''

  test('setup validates the project input before creating the account', async () => {
    const status = await call('GET', '/v1/auth/status', { anon: true })
    assert.equal(status.json.needsSetup, true)
    assert.equal(status.json.setup.tokenSource, 'log')
    assert.ok(typeof status.json.setup.hint === 'string' && !status.json.setup.hint.includes('.env'), 'TES-758: a generated token is in the output, not in a .env file')
    // TES-758: a wrong token says where the right one is, the same words as the wizard.
    const wrong = await call('POST', '/v1/auth/setup/check', { anon: true, body: { setupToken: 'nope' } })
    assert.equal(wrong.status, 403)
    assert.equal(wrong.json.error.code, 'invalid_setup_token')
    assert.equal(wrong.json.error.hint, status.json.setup.hint)
    const bad = await call('POST', '/v1/auth/setup', { anon: true, body: { setupToken: 'setup-onboarding', email: 'owner@ob.test', password: 'orbit-lantern-quiet-maple7', projectName: 'Site', dataset: 'No Spaces' } })
    assert.equal(bad.status, 400)
    assert.equal(bad.json.error.code, 'invalid_dataset')
    assert.equal((await call('GET', '/v1/auth/status', { anon: true })).json.needsSetup, true, 'no account yet')
    const ok = await call('POST', '/v1/auth/setup', { anon: true, body: { setupToken: 'setup-onboarding', email: 'owner@ob.test', password: 'orbit-lantern-quiet-maple7', name: 'Owner', projectName: 'Site' } })
    assert.equal(ok.status, 201, JSON.stringify(ok.json))
    cookie = ok.cookie; csrf = ok.json.csrfToken
    pid = ok.json.project.id
    assert.equal(ok.json.project.settings.defaultDataset, 'production')
    // A content model (deployed from the site's code) and a published post, as an agent would make them after create_project.
    const type = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
    assert.equal(type.status, 200, JSON.stringify(type.json))
    const made = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'hello', _type: 'post', title: 'Hello' } }] } })
    assert.equal(made.status, 200, JSON.stringify(made.json))
  })

  test('time zones are validated on PATCH', async () => {
    assert.equal((await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { timeZone: 'Nowhere/Land' } } })).json.error.code, 'invalid_time_zone')
    assert.equal((await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { timeZone: 'UTC' } } })).json.project.settings.timeZone, 'UTC')
  })

  test('GET /v1/instance/doctor: instance admins only', async () => {
    const r = await call('GET', '/v1/instance/doctor?offline=1')
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.equal(r.json.where, 'server')
    assert.ok(r.json.checks.some((c: { id: string; status: string }) => c.id === 'database' && c.status === 'ok'))
    assert.equal((await call('GET', '/v1/instance/doctor?only=nope')).json.error.code, 'unknown_check')
    assert.equal((await call('GET', '/v1/instance/doctor?only=node')).json.checks.length, 1)
    // Denials: anonymous, a project token (even admin), a non-admin user.
    assert.equal((await call('GET', '/v1/instance/doctor', { anon: true })).status, 401)
    const tok = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'orbit-lantern-quiet-maple7', label: 'admin token', permissions: ['admin'] } })
    assert.equal((await call('GET', '/v1/instance/doctor', { token: tok.json.secret })).status, 403) // TES-749
    app.admin.createUser({ email: 'editor@ob.test', name: 'E', passwordHash: await hashPassword('orbit-lantern-quiet-maple7') })
    const login = await call('POST', '/v1/auth/login', { anon: true, body: { email: 'editor@ob.test', password: 'orbit-lantern-quiet-maple7' } })
    const editor = { cookie: login.cookie, csrf: login.json.csrfToken }
    const denied = await call('GET', '/v1/instance/doctor', { session: editor })
    assert.equal(denied.status, 403)
    assert.equal(denied.json.error.code, 'forbidden')
  })

  test('MCP: get_instance_status (read-only, idempotent, not open-world, instance admins only), list_starters, get_getting_started', async () => {
    const pat = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'orbit-lantern-quiet-maple7', label: 'ops agent' } })
    assert.equal(pat.status, 201, JSON.stringify(pat.json))
    const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json
    const tools = (await rpc(pat.json.secret, 'tools/list')).result.tools as { name: string; annotations: Record<string, boolean> }[]
    // TES-630: one status tool replaces check_instance, get_setup_status, get_instance_storage, get_site_address, get_database_maintenance and list_modules.
    for (const gone of ['check_instance', 'get_setup_status', 'get_instance_storage', 'get_site_address', 'get_database_maintenance', 'list_modules']) assert.ok(!tools.some((t) => t.name === gone), `${gone} is removed`)
    const statusTool = tools.find((t) => t.name === 'get_instance_status')!
    assert.deepEqual([statusTool.annotations.readOnlyHint, statusTool.annotations.destructiveHint, statusTool.annotations.idempotentHint, statusTool.annotations.openWorldHint], [true, false, true, false])
    const res = await rpc(pat.json.secret, 'tools/call', { name: 'get_instance_status', arguments: { part: 'health', checks: ['node', 'database'] } })
    const report = JSON.parse(res.result.content[0].text)
    assert.deepEqual(Object.keys(report), ['health'])
    assert.deepEqual(report.health.checks.map((c: { id: string }) => c.id), ['node', 'database'])
    // FAM-7, SIZE-6 (0.121): without part a summary, one line per part; each part in full on request.
    const sum = JSON.parse((await rpc(pat.json.secret, 'tools/call', { name: 'get_instance_status', arguments: {} })).result.content[0].text)
    assert.deepEqual(Object.keys(sum), ['health', 'setup', 'storage', 'site_address', 'maintenance', 'modules', 'database', 'updates', 'file_moves', 'hint'])
    for (const [k, v] of Object.entries(sum)) if (k !== 'hint') assert.ok(v && typeof v === 'object' && !('error' in (v as object)), `${k}: ${JSON.stringify(v).slice(0, 200)}`)
    assert.ok(JSON.stringify(sum).length < 3_000, `the summary is small (${JSON.stringify(sum).length})`)
    const all: Record<string, any> = {}
    for (const part of ['health', 'setup', 'storage', 'site_address', 'maintenance', 'modules']) Object.assign(all, JSON.parse((await rpc(pat.json.secret, 'tools/call', { name: 'get_instance_status', arguments: { part } })).result.content[0].text))
    assert.ok(all.setup.checklist && all.storage.database && typeof all.site_address.source === 'string' && all.maintenance.targets.length && all.modules.modules.length)
    assert.ok(all.health.checks.filter((c: { id: string; status: string; message: string }) => ['email', 'ai'].includes(c.id)).every((c: { message: string }) => !/verified:/.test(c.message) || /offline/.test(c.message)), 'no outbound calls')
    const bad = await rpc(pat.json.secret, 'tools/call', { name: 'get_instance_status', arguments: { part: 'nope' } })
    assert.ok(bad.error || bad.result.isError, 'an unknown part is refused')
    assert.ok(!tools.some((t) => t.name === 'list_starters'))
    // Denial: a project token (even a project admin's) gets the setup checklist in get_project_context, but not the instance status.
    const tok = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'orbit-lantern-quiet-maple7', label: 'agent', permissions: ['content:read', 'content:write'] } })
    const ptools = (await rpc(tok.json.secret, 'tools/list')).result.tools as { name: string }[]
    assert.ok(!ptools.some((t) => t.name === 'get_instance_status'))
    const refused = await rpc(tok.json.secret, 'tools/call', { name: 'get_instance_status', arguments: {} })
    assert.ok(refused.error || refused.result?.isError, JSON.stringify(refused).slice(0, 300))
    const adminTok = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'orbit-lantern-quiet-maple7', label: 'admin agent', role: 'admin' } })
    assert.equal(adminTok.status, 201, JSON.stringify(adminTok.json))
    const adminRefused = await rpc(adminTok.json.secret, 'tools/call', { name: 'get_instance_status', arguments: { part: 'modules' } })
    assert.ok(adminRefused.error || adminRefused.result?.isError, 'a project admin token is refused too')
    const gs = await rpc(tok.json.secret, 'tools/call', { name: 'get_project_context', arguments: { setup: true } })
    const status = JSON.parse(gs.result.content[0].text).setup
    assert.equal(status.items.find((i: { id: string }) => i.id === 'content_model').done, true)
    // TES-875: the steps the agent boundaries keep from agents are marked as a person's, with the Studio screen to open,
    // and the agent's tools for them name nothing an agent cannot use.
    type Item = { id: string; tools: string[]; person?: { steps: { what: string; tier: string; done: boolean }[]; url: string } }
    const item = (id: string) => status.items.find((i: Item) => i.id === id) as Item
    assert.deepEqual(item('website').person!.steps.map((s) => s.tier), ['studio', 'approval'], 'the read token is the Studio\'s, the origin waits for approval')
    assert.match(item('website').person!.url, new RegExp(`/admin/p/${pid}/[^/]+/settings/websites$`))
    assert.deepEqual(item('website').tools, ['update_settings'])
    assert.deepEqual(item('team').tools, [])
    assert.equal(item('team').person!.steps[0].tier, 'studio')
    assert.match(item('team').person!.url, /\/settings\/members$/)
    assert.ok(!item('email').tools.includes('update_settings') && item('email').person!.steps[0].tier === 'studio', 'the email transport is the Studio\'s')
    assert.equal(item('agent').person!.steps[0].tier, 'studio')
    // TES-913: each step says whether it is taken. The tokens made above are unused, so their items stay open.
    const steps = (id: string) => item(id).person!.steps.map((s) => s.done)
    assert.deepEqual([steps('website'), steps('team'), steps('email'), steps('agent')], [[false, false], [false], [false], [false, true]])
    // TES-905: a person connects with their account (the consent screen); the project token is the robots' step, second.
    assert.deepEqual(item('agent').person!.steps.map((s) => s.tier), ['studio', 'studio'])
    assert.match(item('agent').person!.steps[0].what, /with your account/)
    assert.match(item('agent').person!.steps[1].what, /CI, builds or a shared bot/)
    assert.match(item('agent').person!.url, /\/settings\/api\/connections$/)
    assert.equal(item('content_model').person, undefined, 'agent work has no person part')
    assert.equal(item('first_publish').person, undefined)
    const summary = JSON.parse((await rpc(tok.json.secret, 'tools/call', { name: 'get_project_context', arguments: {} })).result.content[0].text)
    assert.ok(summary.hints.some((h: string) => /give them its url/.test(h)), 'the hint says what to do with a person\'s step')
  })

  test('the Getting started checklist follows the real state and is dismissed per user', async () => {
    let s = (await call('GET', `/v1/projects/${pid}/onboarding`)).json
    const done = (id: string) => s.items.find((i: { id: string }) => i.id === id).done
    assert.equal(done('content_model'), true)
    assert.equal(done('first_publish'), true)
    assert.equal(done('website'), false)
    assert.equal(done('team'), false)
    assert.equal(done('email'), false)
    assert.equal(done('backups'), false)
    assert.equal(s.items.some((i: { id: string }) => i.id === 'forms'), false) // TES-652: the empty Inbox guides forms
    // TES-652: scheduled server backups cover the project.
    serverBackups(app).updateSettings({ frequency: 'daily' })
    s = (await call('GET', `/v1/projects/${pid}/onboarding`)).json
    assert.equal(done('backups'), true)
    assert.match(s.items.find((i: { id: string }) => i.id === 'backups').detail, /server backups: daily/)
    serverBackups(app).updateSettings({ frequency: 'off' })
    s = (await call('GET', `/v1/projects/${pid}/onboarding`)).json
    assert.equal(done('backups'), false)
    // TES-913: a read token that no website uses yet ticks its step; the item waits for the website.
    const stepsOf = (id: string) => s.items.find((i: { id: string }) => i.id === id).person.steps.map((x: { done: boolean }) => x.done)
    assert.deepEqual(stepsOf('website'), [false, false])
    const early = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'orbit-lantern-quiet-maple7', label: 'early', permissions: ['content:read'] } })
    s = (await call('GET', `/v1/projects/${pid}/onboarding`)).json
    assert.deepEqual([done('website'), stepsOf('website')], [false, [true, false]])
    assert.equal((await call('DELETE', `/v1/projects/${pid}/tokens/${early.json.token.id}`)).status < 300, true)
    s = (await call('GET', `/v1/projects/${pid}/onboarding`)).json
    assert.deepEqual(stepsOf('website'), [false, false], 'a revoked token is no token')
    await call('POST', `/v1/projects/${pid}/cors`, { body: { origin: 'http://localhost:3000' } })
    await call('POST', `/v1/projects/${pid}/members`, { body: { email: 'new@ob.test', role: 'editor' } })
    s = (await call('GET', `/v1/projects/${pid}/onboarding`)).json
    assert.equal(done('website'), true)
    assert.equal(done('team'), true)
    assert.deepEqual([stepsOf('website'), stepsOf('team')], [[false, true], [true]])
    assert.equal(s.dismissed, false)
    // Email: the transport is set while the sandbox still redirects everything, and not after a failure.
    const real = app.email.deliveryStatus.bind(app.email)
    try {
      for (const [mode, want] of [['sandbox', true], ['failing', false], ['dev_inbox', false], ['not_configured', false]] as const) {
        app.email.deliveryStatus = (id: string) => ({ ...real(id), ok: false, mode })
        s = (await call('GET', `/v1/projects/${pid}/onboarding`)).json
        assert.deepEqual([done('email'), stepsOf('email')], [false, [want]], mode)
      }
    } finally { app.email.deliveryStatus = real }
    s = (await call('PUT', `/v1/projects/${pid}/onboarding`, { body: { dismissed: true } })).json
    assert.equal(s.dismissed, true)
    assert.equal((await call('GET', `/v1/projects/${pid}/onboarding`)).json.dismissed, true)
    // Another member still sees it; a token without a user cannot dismiss.
    app.identity.store.setMember(pid, app.admin.userByEmail('editor@ob.test')!.id, 'editor', null)
    const login = await call('POST', '/v1/auth/login', { anon: true, body: { email: 'editor@ob.test', password: 'orbit-lantern-quiet-maple7' } })
    assert.equal((await call('GET', `/v1/projects/${pid}/onboarding`, { session: { cookie: login.cookie, csrf: login.json.csrfToken } })).json.dismissed, false)
    const tok = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'orbit-lantern-quiet-maple7', label: 'reader', permissions: ['content:read'] } })
    const put = await call('PUT', `/v1/projects/${pid}/onboarding`, { token: tok.json.secret, body: { dismissed: true } })
    assert.equal(put.json.error.code, 'onboarding_needs_user')
    assert.equal((await call('GET', `/v1/projects/${pid}/onboarding`, { anon: true })).status, 401)
    s = (await call('PUT', `/v1/projects/${pid}/onboarding`, { body: { dismissed: false } })).json
    assert.equal(s.dismissed, false)
  })

  test('the checklist shows token labels to admins only and counts only readable types (TES-302)', async () => {
    const reader = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'orbit-lantern-quiet-maple7', label: 'site reader secret-label', permissions: ['content:read'] } })
    assert.equal(reader.status, 201, JSON.stringify(reader.json))
    // Use it once so the checklist sees read-token traffic.
    await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('count(*)')}`, { token: reader.json.secret })
    const item = (s: any, id: string) => s.items.find((i: { id: string }) => i.id === id)
    const owner = (await call('GET', `/v1/projects/${pid}/onboarding`)).json
    assert.match(item(owner, 'website').detail, /read token ".+" in use/)
    const asReader = (await call('GET', `/v1/projects/${pid}/onboarding`, { token: reader.json.secret })).json
    assert.doesNotMatch(JSON.stringify(asReader), /secret-label|token \\"/)
    assert.match(item(asReader, 'website').detail, /read token a token in use/)
    const n = (s: any) => Number((/^(\d+) published/.exec(item(s, 'first_publish').detail) ?? [0, 0])[1])
    assert.ok(n(asReader) <= n(owner))
  })

  test('doctor in-process: a public URL over http fails', async () => {
    const r = await runDoctor({ env: { SEPARE_PUBLIC_URL: 'http://cms.example.com' }, offline: true, only: ['public_url'], cwd: dir })
    assert.equal(r.checks[0].status, 'fail')
    assert.match(r.checks[0].hint!, /TLS reverse proxy/)
  })
})

test('TES-316 (C8): init and doctor share the Postgres basics, the pooler check and the S3 test target', () => {
  const rows: Record<string, Record<string, unknown>[]> = {
    'SHOW server_version_num': [{ server_version_num: '130004' }],
    'SHOW server_version': [{ server_version: '13.4' }],
  }
  const native = (sql: string) => rows[sql] ?? [{ u: 'separe', d: 'cms', can_create: false }]
  assert.deepEqual(postgresBasics(native), { version: '13.4', num: 130004, user: 'separe', database: 'cms', canCreate: false, canCreateTables: false, superuser: false, collation: '' })
  assert.ok(postgresBasics(native).num < PG_MIN_VERSION_NUM)
  // TES-508: a language collation is named with the guide to change it; C (and its aliases) is not mentioned.
  for (const c of ['C', 'POSIX', 'C.UTF-8', '']) assert.equal(collationAdvice(c), null)
  assert.match(collationAdvice('en_US.UTF-8')!.note, /^, collation en_US\.UTF-8 \(C is faster: docs\/self-hosting\/storage\.md#move-an-existing-database-to-c\)$/)
  assert.match(collationAdvice('en_US.utf8')!.hint, /dump and a restore.*storage\.md#move-an-existing-database-to-c/)
  assert.equal(looksLikePooler(new URL('postgres://u:p@db.example.com:6543/cms')), true)
  assert.equal(looksLikePooler(new URL('postgres://u:p@aws-0-eu.pooler.supabase.com:5432/cms')), true)
  assert.equal(looksLikePooler(new URL('postgres://u:p@db.example.com:5432/cms')), false)
  // A host without a dot (minio in Docker Compose) is addressed path-style, as the server does.
  const m = parseS3Url('s3+http://KEY:SECRET@minio:9000/media?region=auto')!
  assert.ok(m, 'a valid S3 URL')
  assert.equal(s3Target(m).pathStyle, true)
})

// TES-745: doctor in the container of a Docker install on a computer (docker compose exec separe separe-server doctor).
// The site address is the host's (127.0.0.1:<SEPARE_HOST_PORT>); the server is reached in the container on its own port.
test('doctor in a Docker install on a computer: the server in the container, never `serve`, and a restored copy\'s old address', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'separe-doctor-docker-'))
  try {
    const asked: string[] = []
    let up = true
    const fetchStub = (async (url: string | URL) => {
      asked.push(String(url))
      if (!up) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
      return new Response(JSON.stringify({ ok: true, version: '9.9.9' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    const doctor = (env: Record<string, string>) => runDoctor({ env: { SEPARE_PORT: '4400', ...env }, cwd, only: ['public_url'], container: true, fetch: fetchStub }).then((r) => r.checks[0])

    // A second install on port 4410: http://localhost:4410 is the host's address; the server answers on 4400 in here.
    let c = await doctor({ SEPARE_PUBLIC_URL: 'http://localhost:4410', SEPARE_HOST_PORT: '4410' })
    assert.equal(c.status, 'ok', c.message)
    assert.match(c.message, /http:\/\/localhost:4410 is the address on this computer; the server answers in its container on port 4400 \(Separe 9\.9\.9\)/)
    assert.deepEqual(asked, ['http://127.0.0.1:4400/healthz'])

    // The server is down: the Docker way to start it, never `separe serve`.
    up = false
    c = await doctor({ SEPARE_PUBLIC_URL: 'http://localhost:4410', SEPARE_HOST_PORT: '4410' })
    assert.equal(c.status, 'warn')
    assert.match(c.message, /does not answer in this container on port 4400 \(ECONNREFUSED\)/)
    assert.match(c.hint!, /docker compose up -d/)
    assert.doesNotMatch(`${c.message} ${c.hint}`, /separe(-server)? serve\b|npm start/)

    // A copy restored from the first install keeps its address, while this install is published on 4410: said, with the fix.
    up = true
    asked.length = 0
    c = await doctor({ SEPARE_PUBLIC_URL: 'http://localhost:4400', SEPARE_HOST_PORT: '4410' })
    assert.equal(c.status, 'warn')
    assert.match(c.message, /http:\/\/localhost:4400 is not the address of this install: Docker publishes it on 127\.0\.0\.1:4410\. A copy restored from another install keeps that install's site address/)
    assert.match(c.hint!, /Server admin › Site address, or docker compose exec separe separe-server instance address set http:\/\/localhost:4410/)
    assert.deepEqual(asked, [], 'nothing to fetch: the answer on 4400 in the container would be this server, not the address')

    // Outside a container nothing changes: the address itself is fetched, and the hint is `separe serve`.
    up = false
    const plain = (await runDoctor({ env: { SEPARE_PUBLIC_URL: 'http://localhost:4410', SEPARE_HOST_PORT: '4410' }, cwd, only: ['public_url'], container: false, where: 'cli', fetch: fetchStub })).checks[0]
    assert.match(plain.hint!, /separe serve/)
  } finally { rmSync(cwd, { recursive: true, force: true }) }
})

// TES-758: the setup wizard and the invalid_setup_token error say where this server's token is: the .env file the CLI
// loaded, the environment (Docker Compose passes its .env this way), or the output of this start, read where it runs.
test('setupTokenWhere: the token\'s source and where the output is, in true words', () => {
  const none = () => null
  const fromFile = setupTokenWhere({ env: { SEPARE_SETUP_TOKEN: 'x' }, container: false, fileOf: (k) => (k === 'SEPARE_SETUP_TOKEN' ? '.env' : null) })
  assert.equal(fromFile.tokenSource, 'file')
  assert.match(fromFile.hint, /`SEPARE_SETUP_TOKEN` in the server's `\.env` file/)
  const fromEnv = setupTokenWhere({ env: { SEPARE_SETUP_TOKEN: 'x' }, container: false, fileOf: none })
  assert.equal(fromEnv.tokenSource, 'env')
  assert.doesNotMatch(fromEnv.hint, /\.env/, 'set in the environment, not in a file')
  const compose = setupTokenWhere({ env: { SEPARE_SETUP_TOKEN: 'x' }, container: true, fileOf: none })
  assert.deepEqual([compose.tokenSource, compose.runsIn], ['env', 'docker'])
  assert.match(compose.hint, /Docker Compose/)
  const docker = setupTokenWhere({ env: {}, container: true, fileOf: none })
  assert.deepEqual([docker.tokenSource, docker.runsIn], ['log', 'docker'])
  assert.match(docker.hint, /docker compose logs separe/)
  const systemd = setupTokenWhere({ env: { INVOCATION_ID: 'abc' }, container: false, fileOf: none })
  assert.equal(systemd.runsIn, 'systemd')
  assert.match(systemd.hint, /journalctl/)
  const plain = setupTokenWhere({ env: {}, container: false, fileOf: none })
  assert.deepEqual([plain.tokenSource, plain.runsIn], ['log', 'other'])
  assert.doesNotMatch(plain.hint, /docker|journalctl/i, 'npx and node installs are not told about Docker')
  assert.match(plain.hint, /npx separe-server serve/)
  // Emails that go nowhere are said in plain words, never by the transport's internal name.
  for (const p of ['capture', 'log', 'memory', 'other']) assert.doesNotMatch(undeliveredText(p), /\(capture\)|\bcapture\b/)
})
