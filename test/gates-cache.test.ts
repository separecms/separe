// The per-file pass cache of the unit tests and the narrowed Studio key (scripts/gates-deps.mjs, scripts/test-trace.mjs,
// scripts/test-reporter.mjs; CONTRIBUTING § When to run the gates). A cached pass must never hide a failure, so the
// dependency analysis is checked on a throwaway repository: a change in anything a test file imports or names changes
// its key, a change elsewhere does not.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { Repo, parseSource } from '../scripts/gates-deps.mjs'
import { REAL_DATABASE } from '../scripts/test-database.mjs'

const ROOT = resolve(import.meta.dirname, '..')

/** A throwaway git repository with the given files. */
function repoWith(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'separe-gates-cache-'))
  for (const [p, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), body) }
  const r = spawnSync('git', ['init', '-q', dir], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return dir
}

const FIXTURE = {
  'package.json': JSON.stringify({ name: 'separe', exports: { './schema': { types: './sdk/schema.d.ts', default: './sdk/schema.js' } } }),
  'src/query/parse.ts': "import { lex } from './lex.ts'\nexport const parse = (s: string) => lex(s)\n",
  'src/query/lex.ts': "import type { Token } from '../types.js'\nexport const lex = (s: string): Token[] => [s]\n",
  'src/types.ts': 'export type Token = string\n',
  'src/unrelated.ts': 'export const x = 1\n',
  'src/store/db.ts': 'export const open = () => process.env.SEPARE_DATABASE_URL\n',
  'sdk/schema.js': 'export const defineType = (t) => t\n',
  'sdk/schema.d.ts': 'export declare const defineType: <T>(t: T) => T\n',
  'docs/guide.md': '# Guide\n',
  'docs/other.md': '# Other\n',
  'admin/src/App.tsx': "import { parse } from '@separecms/q'\nexport const App = () => parse('x')\n",
  'admin/vite.config.ts': "export default { resolve: { alias: { '@separecms/q': path.resolve(import.meta.dirname, '../src/query/parse.ts') } } }\n",
  'test/query.test.ts': "import { parse } from '../src/query/parse.ts'\nimport { defineType } from 'separe/schema'\nparse('a'); defineType({})\n",
  'test/docs.test.ts': "import { readFileSync } from 'node:fs'\nimport { join } from 'node:path'\nreadFileSync(join(ROOT, 'docs', 'guide.md'), 'utf8')\n",
  'test/plugins.test.ts': 'const name = process.argv[2]\nawait import(name)\n',
  'test/release.test.ts': "import { spawnSync } from 'node:child_process'\nspawnSync('git', ['describe', '--tags'])\n",
  'test/store.test.ts': "import { open } from '../src/store/db.ts'\nopen()\n",
  'src/setup/doctor.ts': "import { execFileSync } from 'node:child_process'\nexport const latest = () => execFileSync('git', ['-C', ROOT, 'tag', '--list'])\n",
  'test/doctor.test.ts': "import { latest } from '../src/setup/doctor.ts'\nlatest()\n",
}

test('the closure follows imports, re-exports, .js → .ts, type imports and package self-references', () => {
  const dir = repoWith(FIXTURE)
  const repo = new Repo(dir)
  assert.deepEqual(repo.closure('test/query.test.ts'), ['sdk/schema.d.ts', 'sdk/schema.js', 'src/query/lex.ts', 'src/query/parse.ts', 'src/types.ts', 'test/query.test.ts'])
  assert.deepEqual(repo.closure('src/unrelated.ts'), ['src/unrelated.ts'])
})

test('a change in an imported src file changes the key; a change elsewhere does not', () => {
  const dir = repoWith(FIXTURE)
  const key = (f: string) => new Repo(dir).staticKey(f, 'sqlite').key
  const before = { query: key('test/query.test.ts'), docs: key('test/docs.test.ts'), store: key('test/store.test.ts') }
  writeFileSync(join(dir, 'src/types.ts'), 'export type Token = string | number\n')       // two imports deep
  assert.notEqual(key('test/query.test.ts'), before.query)
  assert.equal(key('test/docs.test.ts'), before.docs)
  assert.equal(key('test/store.test.ts'), before.store)
  const query = key('test/query.test.ts')
  writeFileSync(join(dir, 'src/unrelated.ts'), 'export const x = 2\n')
  writeFileSync(join(dir, 'admin/src/App.tsx'), 'export const App = () => null\n')
  assert.equal(key('test/query.test.ts'), query)
  writeFileSync(join(dir, 'sdk/schema.d.ts'), 'export declare const defineType: (t: unknown) => unknown\n') // through 'separe/schema'
  assert.notEqual(key('test/query.test.ts'), query)
  // The engine is part of the key.
  assert.notEqual(new Repo(dir).staticKey('test/query.test.ts', 'sqlite').key, new Repo(dir).staticKey('test/query.test.ts', 'postgres').key)
})

test('TES-663: on Postgres only the engine inputs key a pass: SQL code, stores, tests; not code without SQL or docs', () => {
  const dir = repoWith({
    ...FIXTURE,
    'src/content/service.ts': "import { put } from './repo.ts'\nimport { title } from './format.ts'\nexport const save = (x: string) => put(title(x))\n",
    'src/content/repo.ts': "import { open } from '../store/db.ts'\nexport const put = (x: string) => stmt(open(), 'INSERT INTO docs (x) VALUES (?)').run(x)\n",
    'src/content/format.ts': 'export const title = (x: string) => x.trim()\n',
    'test/content.test.ts': "import { save } from '../src/content/service.ts'\nimport { readFileSync } from 'node:fs'\nreadFileSync('docs/guide.md')\nsave(' a ')\n",
  })
  const key = (f: string) => new Repo(dir).engineKey(f, 'postgres').key
  const repo = new Repo(dir)
  assert.deepEqual(['src/content/repo.ts', 'src/store/db.ts', 'test/content.test.ts', 'src/content/format.ts', 'docs/guide.md'].map((f) => repo.engineInput(f)), [true, true, true, false, false])
  const before = key('test/content.test.ts')
  writeFileSync(join(dir, 'src/content/format.ts'), 'export const title = (x: string) => x.trim().toUpperCase()\n') // logic: the SQLite run checks it
  writeFileSync(join(dir, 'docs/guide.md'), '# Guide, edited\n')
  assert.equal(key('test/content.test.ts'), before)
  assert.notEqual(new Repo(dir).staticKey('test/content.test.ts', 'sqlite').key, before, 'the SQLite key still sees both')
  // In server code with SQL, only its literals count: a change to its logic alone keeps the pass.
  writeFileSync(join(dir, 'src/content/repo.ts'), "import { open } from '../store/db.ts'\nexport const put = (x: string) => stmt(open(), 'INSERT INTO docs (x) VALUES (?)').run(x.slice(0, 100))\n")
  assert.equal(key('test/content.test.ts'), before, 'a logic change next to unchanged SQL')
  writeFileSync(join(dir, 'src/content/repo.ts'), "import { open } from '../store/db.ts'\nexport const put = (x: string) => stmt(open(), 'INSERT OR IGNORE INTO docs (x) VALUES (?)').run(x)\n")
  const sql = key('test/content.test.ts')
  assert.notEqual(sql, before, 'a change to SQL re-runs it on Postgres')
  writeFileSync(join(dir, 'src/store/db.ts'), 'export const open = () => process.env.SEPARE_DATABASE_URL ?? "sqlite:"\n')
  assert.notEqual(key('test/content.test.ts'), sql, 'a change to a store too')
  const store = key('test/content.test.ts')
  writeFileSync(join(dir, 'test/content.test.ts'), "import { save } from '../src/content/service.ts'\nsave(' b ')\n")
  assert.notEqual(key('test/content.test.ts'), store, 'and to the test itself')
})

test('the version of package.json is no input: a release bump keeps every pass, another field does not', () => {
  const dir = repoWith(FIXTURE)
  const pkg = JSON.parse(FIXTURE['package.json'])
  const hashWith = (p: unknown) => { writeFileSync(join(dir, 'package.json'), JSON.stringify(p)); return new Repo(dir).hash('package.json') }
  const before = hashWith({ ...pkg, version: '0.1.0' })
  assert.equal(hashWith({ ...pkg, version: '0.1.1' }), before)
  assert.notEqual(hashWith({ ...pkg, version: '0.1.1', type: 'module' }), before)
})

test('paths a test names are inputs: a named doc counts, other docs do not', () => {
  const dir = repoWith(FIXTURE)
  const key = () => new Repo(dir).staticKey('test/docs.test.ts', 'sqlite').key
  const before = key()
  writeFileSync(join(dir, 'docs/other.md'), '# Other, changed\n')
  assert.equal(key(), before)
  writeFileSync(join(dir, 'docs/guide.md'), '# Guide, changed\n')
  assert.notEqual(key(), before)
})

test('a computed import falls back to all of src, sdk and plugins; git use adds the git state', () => {
  const dir = repoWith(FIXTURE)
  const repo = new Repo(dir)
  const plugins = repo.testInputs('test/plugins.test.ts')
  assert.equal(plugins.unsure, true)
  assert.ok(plugins.paths.includes('src/unrelated.ts') && plugins.paths.includes('sdk/schema.js'))
  assert.equal(repo.testInputs('test/release.test.ts').git, 'full')
  assert.equal(repo.testInputs('test/query.test.ts').git, null)
  // git in server code is not a static input: the tracer records it when the code really runs it.
  assert.equal(repo.testInputs('test/doctor.test.ts').git, null)
  assert.equal(parseSource("execFileSync('git', ['-C', ROOT, 'tag', '--list'])").git, 'tags')
  assert.equal(parseSource("const git = (...a) => spawnSync('git', a)").git, 'full')
})

test('engine independence: only files that never reach a store, the config, a process or the database variables', () => {
  const dir = repoWith(FIXTURE)
  const repo = new Repo(dir)
  assert.equal(repo.engineDependent('test/query.test.ts'), false)
  assert.equal(repo.engineDependent('test/store.test.ts'), true)
  assert.equal(repo.engineDependent('test/release.test.ts'), true)
  assert.equal(repo.engineDependent('test/plugins.test.ts'), true)
  assert.equal(parseSource('const e = { ...process.env }').engineEnv, true)
  assert.equal(parseSource('const u = process.env.SEPARE_URL').engineEnv, false)
})

test('the Studio inputs: admin/ and the closures of its aliases, not the rest of src', () => {
  const dir = repoWith(FIXTURE)
  const inputs = new Repo(dir).studioInputs()
  for (const f of ['admin/src/App.tsx', 'src/query/parse.ts', 'src/query/lex.ts', 'src/types.ts', 'package.json']) assert.ok(inputs.includes(f), f)
  assert.ok(!inputs.includes('src/unrelated.ts'))
  // In this checkout: the aliased files are in, the server is not.
  const real = new Repo().studioInputs()
  for (const f of ['src/i18n/permalinks.ts', 'src/schema/fields/shared/index.ts', 'src/query/format.ts', 'sdk/embed.js', 'admin/vite.config.ts']) assert.ok(real.includes(f), f)
  for (const f of ['src/server/http.ts', 'src/content/service.ts', 'test/http.test.ts']) assert.ok(!real.includes(f), f)
})

test('the closure of a real test file reaches what it imports', () => {
  const repo = new Repo()
  const c = repo.closure('test/query.test.ts')
  for (const f of ['src/query/parser.ts', 'src/query/lexer.ts', 'src/query/evaluate.ts']) assert.ok(c.includes(f), f)
})

test('the tracer records reads, listings and module loads inside the repository, for the owning test file', () => {
  const dir = repoWith({ 'data/a.txt': 'a', 'data/b/c.txt': 'c', 'lib/m.mjs': 'export const m = 1\n' })
  const traces = mkdtempSync(join(tmpdir(), 'separe-gates-trace-'))
  const script = "import { readFileSync, readdirSync, existsSync } from 'node:fs'\nreadFileSync('data/a.txt'); readdirSync('data'); existsSync('nope'); readFileSync('/etc/hosts')\nawait import('./lib/m.mjs')\n"
  writeFileSync(join(dir, 'main.mjs'), script)
  const r = spawnSync(process.execPath, ['main.mjs'], {
    cwd: dir, encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(join(ROOT, 'scripts/test-trace.mjs')).href}`, GATES_TRACE_DIR: traces, GATES_TRACE_ROOT: dir, GATES_TRACE_FOR: join(dir, 'x.test.ts') },
  })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout + r.stderr, '', 'the tracer prints nothing')
  const lines = readdirSync(traces).flatMap((f) => readFileSync(join(traces, f), 'utf8').split('\n')).filter(Boolean)
  assert.equal(lines[0], `#${join(dir, 'x.test.ts')}`)
  for (const l of ['rdata/a.txt', 'ldata', 'snope', 'rlib/m.mjs', 'rmain.mjs']) assert.ok(lines.includes(l), `${l} in ${lines.join(', ')}`)
  assert.ok(!lines.some((l) => l.includes('hosts')), 'nothing outside the repository')
})

test('the tracer records git run in the repository (tags or full), not git in another repository', () => {
  const dir = repoWith({ 'a.txt': 'a' })
  const other = repoWith({ 'b.txt': 'b' })
  const run = (script: string) => {
    const traces = mkdtempSync(join(tmpdir(), 'separe-gates-trace-'))
    writeFileSync(join(dir, 'main.mjs'), script)
    const r = spawnSync(process.execPath, ['main.mjs'], {
      cwd: dir, encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(join(ROOT, 'scripts/test-trace.mjs')).href}`, GATES_TRACE_DIR: traces, GATES_TRACE_ROOT: dir, GATES_TRACE_FOR: join(dir, 'x.test.ts') },
    })
    assert.equal(r.status, 0, r.stderr)
    return readdirSync(traces).flatMap((f) => readFileSync(join(traces, f), 'utf8').split('\n')).filter((l) => l.startsWith('g'))
  }
  const pre = "import { execFileSync, execSync } from 'node:child_process'\n"
  assert.deepEqual(run(`${pre}execFileSync('git', ['-C', ${JSON.stringify(dir)}, 'tag', '--list'])\n`), ['gtags'])
  assert.deepEqual(run(`${pre}execSync('git status --porcelain')\n`), ['gfull'])
  assert.deepEqual(run(`${pre}execFileSync('git', ['status'], { cwd: ${JSON.stringify(other)} })\nexecFileSync('git', ['-C', ${JSON.stringify(other)}, 'rev-parse', '--git-dir'], { stdio: 'ignore' })\n`).length ? 'recorded' : 'none', 'none')
  assert.deepEqual(run(`${pre}execFileSync('node', ['-e', '1'])\n`), [])
})

test('the reporter lists only files that passed cleanly (a crash, a failure or a failing todo is not a pass)', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'separe-gates-reporter-')))
  writeFileSync(join(dir, 'ok.test.mjs'), "import test from 'node:test'\ntest('ok', () => {})\ntest('skip', { skip: true }, () => {})\n")
  writeFileSync(join(dir, 'fail.test.mjs'), "import test from 'node:test'\ntest('ok', () => {})\ntest('bad', () => { throw new Error('x') })\n")
  writeFileSync(join(dir, 'todo.test.mjs'), "import test from 'node:test'\ntest('todo', { todo: true }, () => { throw new Error('x') })\n")
  writeFileSync(join(dir, 'exit.test.mjs'), "import test from 'node:test'\ntest('ok', () => {})\nsetTimeout(() => process.exit(3), 20)\n")
  const out = join(dir, 'passed.jsonl')
  const env = { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_OPTIONS: undefined } as NodeJS.ProcessEnv
  spawnSync(process.execPath, ['--test', `--test-reporter=${pathToFileURL(join(ROOT, 'scripts/test-reporter.mjs')).href}`, `--test-reporter-destination=${out}`, 'ok.test.mjs', 'fail.test.mjs', 'todo.test.mjs', 'exit.test.mjs'], { cwd: dir, env, encoding: 'utf8' })
  const passed = readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).file)
  assert.deepEqual(passed, [join(dir, 'ok.test.mjs')])
})

test('the seed is an input of the files that reach it, whole; the bin of package.json names no input', () => {
  const dir = repoWith({
    ...FIXTURE,
    'package.json': JSON.stringify({ name: 'separe', version: '1.0.0', bin: { separe: 'src/cli.ts' } }),
    'src/cli.ts': "import { seed } from './cli/seed.ts'\nseed()\n",
    'src/cli/seed.ts': 'export const seed = () => {}\n',
    'src/cli/seed/photo.webp': 'image',
    'src/version.ts': "import { createRequire } from 'node:module'\nexport const version = createRequire(import.meta.url)('../package.json').version\n",
    'scripts/throwaway-postgres.mjs': 'export const start = () => {}\n',
    'test/version.test.ts': "import { version } from '../src/version.ts'\nversion\n",
    'test/demo.test.ts': "import { seed } from '../src/cli/seed.ts'\nseed()\n",
  })
  const inputs = (f: string) => new Repo(dir).testInputs(f).paths
  assert.ok(inputs('test/version.test.ts').includes('package.json'))
  assert.deepEqual(inputs('test/version.test.ts').filter((f: string) => f.startsWith('src/cli')), [])
  assert.ok(inputs('test/demo.test.ts').includes('src/cli/seed/photo.webp'), 'read by the template process, which is not traced for every file')
  assert.ok(!inputs('test/version.test.ts').includes('scripts/throwaway-postgres.mjs'))
  assert.ok(new Repo(dir).engineKey('test/version.test.ts').inputs.paths.includes('scripts/throwaway-postgres.mjs'))
})

test('a test file that never ends is stopped at the time limit and says what kept it open', () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-hang-'))
  const file = join(dir, 'open.test.mjs')
  writeFileSync(file, "import { createServer } from 'node:http'\nimport { test } from 'node:test'\ncreateServer().listen(0)\ntest('passes', () => {})\n")
  const { NODE_TEST_CONTEXT: _, ...env } = process.env
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/run-tests.mjs'), file], { encoding: 'utf8', timeout: 60_000, env: { ...env, SEPARE_TEST_DB: 'sqlite', SEPARE_TEST_FILE_TIMEOUT: '2' } })
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stdout + r.stderr, /open\.test\.mjs still runs after 2s; what keeps it open: .*TCPServerWrap/)
})

test('the runner\'s preloads do not hide modules from the tracer: a module loaded by a computed name is recorded, with what it imports', () => {
  // The order in which scripts/run-tests.mjs preloads them: scripts/test-resolve.mjs ends the resolution of src/ files.
  const runner = readFileSync(join(ROOT, 'scripts/run-tests.mjs'), 'utf8')
  assert.ok(runner.includes('NODE_OPTIONS: `${env.NODE_OPTIONS ?? \'\'} --import=${tracer}`'), 'the tracer comes last')
  const traces = mkdtempSync(join(tmpdir(), 'separe-gates-trace-'))
  mkdirSync(join(traces, 'out'))
  const main = join(traces, 'main.mjs')
  writeFileSync(main, `await import(process.argv[2])\nawait import(${JSON.stringify(pathToFileURL(join(ROOT, 'src/nope.ts')).href)}).catch((e) => console.log(e.code))\n`)
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', main, pathToFileURL(join(ROOT, 'src/store/sqlite/db.ts')).href], {
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: ['test-resolve.mjs', 'test-trace.mjs'].map((f) => `--import=${pathToFileURL(join(ROOT, 'scripts', f)).href}`).join(' '), GATES_TRACE_DIR: join(traces, 'out'), GATES_TRACE_ROOT: ROOT, GATES_TRACE_FOR: join(ROOT, 'test/x.test.ts') },
  })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, 'ERR_MODULE_NOT_FOUND\n', 'a missing file is Node\'s own error')
  const lines = readdirSync(join(traces, 'out')).flatMap((f) => readFileSync(join(traces, 'out', f), 'utf8').split('\n'))
  for (const l of ['rsrc/store/sqlite/db.ts', 'rsrc/store/migrations.ts', 'rsrc/lib/errors.ts']) assert.ok(lines.includes(l), `${l} in ${lines.join(', ')}`)
})

test('a new database starts from the runner\'s migrated template; a test file about migrations runs them itself, and so do its processes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-template-'))
  // A template with a table of its own tells where a database came from.
  const template = join(dir, 'template.db')
  const env: NodeJS.ProcessEnv = { ...process.env, SEPARE_TEST_DATABASE_TEMPLATE: template, SEPARE_DATABASE_URL: 'sqlite:', NODE_TEST_CONTEXT: undefined, NODE_OPTIONS: `--import=${pathToFileURL(join(ROOT, 'scripts/test-database.mjs')).href}` }
  const node = (args: string[]) => {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', ...args], { encoding: 'utf8', env, timeout: 60_000 })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  spawnSync(process.execPath, [join(ROOT, 'scripts/test-database.mjs'), template], { env: { ...env, NODE_OPTIONS: '' } })
  const marked = new DatabaseSync(template)
  marked.exec('CREATE TABLE from_template (x)')
  marked.close()
  const db = pathToFileURL(join(ROOT, 'src/store/backends.ts')).href, config = pathToFileURL(join(ROOT, 'src/config.ts')).href
  const open = (name: string) => `const { openMainDatabase } = await import(${JSON.stringify(db)})
const { loadConfig } = await import(${JSON.stringify(config)})
const { db } = openMainDatabase(loadConfig({ dataDir: ${JSON.stringify(join(dir, name))} }))
console.log(db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'from_template'").get().n, db.prepare('PRAGMA journal_mode').get().journal_mode)\n`
  writeFileSync(join(dir, 'plain.test.mjs'), open('plain'))
  assert.equal(node([join(dir, 'plain.test.mjs')]), '1 wal')
  assert.equal(node([join(dir, 'plain.test.mjs')]), '1 wal', 'an existing database is opened as it is')
  writeFileSync(join(dir, 'child.mjs'), open('child'))
  writeFileSync(join(dir, 'about.test.mjs'), `// reads _migrations_applied\n${open('about')}
const { spawnSync } = await import('node:child_process')
console.log(spawnSync(process.execPath, [${JSON.stringify(join(dir, 'child.mjs'))}], { encoding: 'utf8' }).stdout.trim())\n`)
  assert.equal(node([join(dir, 'about.test.mjs')]), '0 wal\n0 wal')
  for (const f of ['migrations', 'side-migrations', 'sqlite-migrate', 'upgrade']) assert.match(readFileSync(join(ROOT, `test/${f}.test.ts`), 'utf8'), REAL_DATABASE, f)
})
