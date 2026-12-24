#!/usr/bin/env node
// The unit test runner (`npm test`, `npm run test:pg`). Arguments are passed to `node --test`; without test files
// among them, every test/*.test.ts of the selected engine runs.
//
// Temporary files. The tests write their data directories under os.tmpdir() and most do not delete them; repeated runs
// filled the system temp folder with gigabytes (2026-11-15). Each run gets its own TMPDIR, removed afterwards.
//
// Database engine. SEPARE_TEST_DB=sqlite|postgres (default sqlite) picks the engine the servers
// under test run on:
//  - sqlite: SEPARE_DATABASE_URL is pinned to `sqlite:` (the default database in the data directory), so neither a
//    shell that has it set for development nor the checkout's .env (npm run dev:pg) sends the tests to that database.
//  - postgres: a throwaway Postgres 17 in Docker (scripts/throwaway-postgres.mjs), or the server at SEPARE_TEST_PG_URL
//    when it is set. Every test file gets its own database, a copy of a migrated one (scripts/test-postgres.mjs), and
//    every data directory its own schema in it (SEPARE_DATABASE_SCHEMA='t_*'), so test files and the servers inside one
//    file never share tables.
// Seeded demo: SEPARE_TEST_SEED_CACHE is a folder of the run where test/demo-seed.ts keeps one seeded
// template per variant; each file that needs the demo gets its own copy of it.
// Files named *.sqlite.test.ts and *.postgres.test.ts run only on their engine. Store contract tests cover both engines
// in one file (test/engines.ts); their Postgres half needs SEPARE_TEST_PG_URL and is skipped without it on SQLite runs.
//
// Per-file pass cache (CONTRIBUTING § When to run the gates). With SEPARE_TEST_CACHE=1 (scripts/gates.sh
// sets it) and no arguments, a test file that already passed on the same inputs is not run again. Its inputs are:
//  - static (scripts/gates-deps.mjs): the file, its import closure, the paths its test-side sources name, the global
//    inputs (package.json, lockfiles, runner, migrations, seed), the Node version, the engine; git HEAD and tags when
//    a test-side file of its closure runs git; all of src/, sdk/ and plugins/ when it imports a module by a computed name;
//  - traced (scripts/test-trace.mjs): every repository file the file's processes read, listed or stat'ed while it ran,
//    and the git state when server code it ran called git in this repository (the doctor's version check reads tags).
// A pass is recorded under the static key with the traced files and their state; it holds while every one of them is
// unchanged. On Postgres, files whose result cannot depend on the engine (Repo.engineDependent) are not run again, and
// the key and the traced reads count only the engine inputs (Repo.engineKey, TES-663): a change to server code without
// SQL, the Studio or the docs is checked by the SQLite run and does not re-run a file on Postgres.
// Time limits. A test file gets SEPARE_TEST_FILE_TIMEOUT seconds (default 300, 600 on Postgres; scripts/test-watchdog.mjs ends it and says
// what kept it open), the whole run SEPARE_TEST_RUN_TIMEOUT seconds (default 1800). A stopped or timed-out run ends its
// test processes and removes its folder and its Postgres container.
//
// SEPARE_GATES_CACHE=0 turns the cache off; SEPARE_GATES_CACHE_DIR moves it (default /tmp/separe-gates-cache).
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Repo, ROOT } from './gates-deps.mjs'
import { sweep, templateName } from './test-postgres.mjs'
import { startPostgres, stopPostgres } from './throwaway-postgres.mjs'

const engine = process.env.SEPARE_TEST_DB || 'sqlite'
if (engine !== 'sqlite' && engine !== 'postgres') { console.error(`SEPARE_TEST_DB must be sqlite or postgres, not "${engine}"`); process.exit(2) }

const args = process.argv.slice(2)
const other = engine === 'sqlite' ? 'postgres' : 'sqlite'
const given = args.some((a) => !a.startsWith('-'))
const files = given ? [] : readdirSync('test').filter((f) => f.endsWith('.test.ts') && !f.endsWith(`.${other}.test.ts`)).map((f) => `test/${f}`)
const skipped = given ? args.filter((a) => a.endsWith(`.${other}.test.ts`)) : []
if (skipped.length) { console.error(`${skipped.join(', ')}: ${other} only; run with SEPARE_TEST_DB=${other}`); process.exit(2) }

const env = { ...process.env, SEPARE_TEST_DB: engine }
// A run a test starts: the server of the outer run, not the database of that test file; a SQLite run needs neither.
if (env.SEPARE_TEST_PG_RUN) {
  if (engine === 'postgres') env.SEPARE_TEST_PG_URL = JSON.parse(readFileSync(join(env.SEPARE_TEST_PG_RUN, 'run.json'), 'utf8')).url
  else delete env.SEPARE_TEST_PG_URL
  delete env.SEPARE_TEST_PG_RUN
}
let container = null
if (engine === 'sqlite') {
  // Pinned, not removed: a CLI a test starts in the checkout reads ./.env for variables that are not set, and a
  // development .env with a Postgres URL (npm run dev:pg) would send it to that database. `sqlite:` means the default.
  env.SEPARE_DATABASE_URL = 'sqlite:'
  delete env.SEPARE_DATABASE_SCHEMA
} else {
  // Without the driver every file fails on its own, some only at their time limit.
  try { createRequire(import.meta.url).resolve('pg') } catch { console.error('npm run test:pg: the Postgres driver "pg" is not installed. Run npm install (it is a dev dependency)'); process.exit(1) }
  env.SEPARE_DATABASE_SCHEMA = 't_*'
}

const dir = mkdtempSync(join(tmpdir(), 'separe-test-run-'))
env.TMPDIR = env.TMP = env.TEMP = dir
// The seeded demo templates of this run (test/demo-seed.ts): seeded once, copied for every file that runs against the demo.
env.SEPARE_TEST_SEED_CACHE = join(dir, 'seed-cache')
// Nearly every file loads the whole server; compiled once per run, the others start in half the time.
env.NODE_COMPILE_CACHE = join(dir, 'compile-cache')
delete env.SEPARE_TEST_DATABASE_TEMPLATE
// Files take two to three times as long on Postgres.
env.SEPARE_TEST_FILE_TIMEOUT ||= engine === 'postgres' ? '600' : '300'
const preload = (...scripts) => { env.NODE_OPTIONS = [env.NODE_OPTIONS ?? '', ...scripts.map((f) => `--import=${pathToFileURL(join(ROOT, 'scripts', f)).href}`)].join(' ').trim() }
preload('test-watchdog.mjs', 'test-resolve.mjs')
/**
 * Work every file would otherwise do again, done once before `count` files run: the migrated database new SQLite databases
 * start from (scripts/test-database.mjs) and, for more than a few files, the server compiled into the compile cache.
 */
function prepare(count) {
  const template = join(dir, 'database-template', 'separe.db')
  const made = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'scripts/test-database.mjs'), template, ...(count > 3 ? ['warm'] : [])], { stdio: ['ignore', 'ignore', 'inherit'], env })
  // Migrations that fail say so in every file that opens a database: the run goes on without the template.
  if (engine === 'sqlite' && made.status === 0) { env.SEPARE_TEST_DATABASE_TEMPLATE = template; preload('test-database.mjs') }
  if (engine === 'postgres' || env.SEPARE_TEST_PG_URL) preparePostgres()
}
let databases = null
/** The server of the run, and the template of its databases, one per test file (scripts/test-postgres.mjs). */
function preparePostgres() {
  if (!env.SEPARE_TEST_PG_URL) {
    try { container = startPostgres({ label: 'test', memory: true }) } catch (e) { console.error(`npm run test:pg: ${e.message}`); cleanup(); process.exit(1) }
    env.SEPARE_TEST_PG_URL = container.url
  }
  if (engine === 'postgres') env.SEPARE_DATABASE_URL = env.SEPARE_TEST_PG_URL
  const run = join(dir, 'postgres'), template = templateName(), url = env.SEPARE_TEST_PG_URL
  mkdirSync(run)
  databases = { template, stop: sweep(url, template) }
  if (testPostgres('make', template, run).status !== 0) { if (!container) console.error('SEPARE_TEST_PG_URL: the tests need a role that may create databases (CONTRIBUTING § Tests and database engines)'); cleanup(); process.exit(1) }
  env.SEPARE_TEST_PG_RUN = run
  preload('test-postgres.mjs')
}
// Without the preloads: a run a test starts inherits this very file as one, and a preloaded file is not the main one.
function testPostgres(...args) { return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'scripts/test-postgres.mjs'), ...args], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...env, NODE_OPTIONS: '' }, timeout: 120_000 }) }
let running = null
const stopTests = () => { if (running?.pid) { try { process.kill(-running.pid, 'SIGKILL') } catch { /* already gone */ } } running = null }
const cleanup = () => {
  stopTests()
  databases?.stop()
  // The server of this run goes with its databases; one that stays gives them back.
  if (databases && !container) testPostgres('drop', databases.template)
  databases = null
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
  if (container) { try { stopPostgres(container.name) } catch { /* best effort */ } container = null }
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { cleanup(); process.exit(130) })
/** `node --test` in its own process group, so that stopping it also ends the test files and the servers they started. */
function nodeTest(testArgs, testEnv) {
  const limit = Number(process.env.SEPARE_TEST_RUN_TIMEOUT) || 1800
  return new Promise((done) => {
    running = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', ...testArgs], { stdio: ['ignore', 'inherit', 'inherit'], env: testEnv, detached: true })
    const timer = setTimeout(() => { console.error(`unit tests timed out: the run is not finished after ${limit}s and was stopped`); stopTests() }, limit * 1000)
    running.on('error', (e) => { clearTimeout(timer); console.error(e.message); done(1) })
    running.on('exit', (code) => { clearTimeout(timer); done(code ?? 1) })
  })
}

const concurrency = process.env.SEPARE_TEST_CONCURRENCY ? [`--test-concurrency=${process.env.SEPARE_TEST_CONCURRENCY}`] : []
const caching = process.env.SEPARE_TEST_CACHE === '1' && process.env.SEPARE_GATES_CACHE !== '0' && args.length === 0
if (!caching) {
  prepare(files.length || args.filter((a) => !a.startsWith('-')).length)
  const code = await nodeTest([...concurrency, ...args, ...files], env)
  cleanup()
  process.exit(code)
}

// ---- the per-file pass cache ----------------------------------------------------------------------------------------
const started = Date.now()
const CACHE = join(process.env.SEPARE_GATES_CACHE_DIR || '/tmp/separe-gates-cache', 'unit', engine)
mkdirSync(CACHE, { recursive: true })
// Facts of the run that change results: the engine, a Postgres for the store contract tests on SQLite runs, the image.
const facts = engine === 'sqlite' ? `sqlite pg:${env.SEPARE_TEST_PG_URL ? 1 : 0}` : `postgres image:${env.SEPARE_TEST_PG_IMAGE || ''}`
const repo = new Repo()
// TES-663: on Postgres a pass is keyed by the engine inputs only (Repo.engineKey: stores, configuration, test-side files,
// server code with SQL); the SQLite run of the same tree covers every other input.
const keyOf = (r, f) => (engine === 'postgres' ? r.engineKey(f, facts) : r.staticKey(f, facts))
const keys = new Map(), toRun = [], independent = []
let cached = 0
for (const f of files) {
  if (engine === 'postgres' && !repo.engineDependent(f)) { independent.push(f); continue }
  const { key, inputs } = keyOf(repo, f)
  keys.set(f, key)
  if (valid(repo, join(CACHE, key), new Set(inputs.paths))) cached++
  else toRun.push(f)
}
const stats = (ran) => `${ran} run, ${cached} cached${independent.length ? `, ${independent.length} engine-independent not run` : ''}`
console.log(`unit test cache (${engine}): ${toRun.length} to run, ${cached} cached${independent.length ? `, ${independent.length} engine-independent (run on SQLite only)` : ''} (checked in ${((Date.now() - started) / 1000).toFixed(1)}s)`)
// SEPARE_TEST_CACHE_PLAN=1: list the files that would run, run nothing.
if (process.env.SEPARE_TEST_CACHE_PLAN === '1') { for (const f of toRun) console.log(`  run ${f}`); cleanup(); process.exit(0) }
// Nested runs (a test that starts this runner) never use the cache.
delete env.SEPARE_TEST_CACHE; delete env.SEPARE_TEST_CACHE_STATS
let status = 0, slowest = []
if (toRun.length) {
  prepare(toRun.length)
  const traceDir = join(dir, 'trace'), results = join(dir, 'passed.jsonl')
  mkdirSync(traceDir)
  const tracer = pathToFileURL(join(ROOT, 'scripts/test-trace.mjs')).href
  const runEnv = { ...env, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --import=${tracer}`.trim(), GATES_TRACE_DIR: traceDir, GATES_TRACE_ROOT: ROOT }
  const reporters = ['--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${pathToFileURL(join(ROOT, 'scripts/test-reporter.mjs')).href}`, `--test-reporter-destination=${results}`]
  // A traced file changed after this moment may have been read before or after the change: such a pass is not recorded.
  const since = Date.now() - 2000
  status = await nodeTest([...concurrency, ...reporters, ...toRun], runEnv)
  // Record the passes. Keys are computed again from the disk: a file edited while the tests ran is not recorded.
  const after = new Repo()
  const done = existsSync(results) ? readFileSync(results, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  const passed = done.map((d) => d.file)
  slowest = done.sort((a, b) => b.ms - a.ms).slice(0, 10).map((d) => `  ${(d.ms / 1000).toFixed(1).padStart(6)}s ${relPath(d.file)}`)
  const traces = readdirSync(traceDir)
  let recorded = 0, touched = 0
  for (const abs of passed) {
    const f = relPath(abs)
    if (!keys.has(f)) continue
    const { key, inputs } = keyOf(after, f)
    if (key !== keys.get(f)) continue
    const tag = createHash('sha1').update(resolve(abs)).digest('hex').slice(0, 16) + '.'
    const reads = new Set()
    for (const t of traces) {
      if (!t.startsWith(tag)) continue
      const lines = readFileSync(join(traceDir, t), 'utf8').split('\n')
      if (lines[0] !== `#${resolve(abs)}`) continue
      for (const l of lines.slice(1)) if (l) reads.add(l)
    }
    const statics = new Set(inputs.paths)
    const kept = [...reads].filter((l) => (l[0] !== 'r' || !statics.has(l.slice(1))) && (l[0] === 'g' || engine !== 'postgres' || after.engineInput(l.slice(1)))).sort()
    if (kept.some((l) => l[0] !== 'g' && changedSince(l.slice(1), since))) { touched++; continue }
    const entries = kept.map((l) => [l, state(after, l[0], l.slice(1))])
    const body = JSON.stringify({ file: f, entries })
    const target = join(CACHE, key)
    mkdirSync(target, { recursive: true })
    const tmp = join(target, `.${process.pid}.tmp`)
    writeFileSync(tmp, body)
    renameSync(tmp, join(target, createHash('sha256').update(body).digest('hex').slice(0, 32) + '.json'))
    recorded++
  }
  console.log(`unit test cache: ${recorded} of ${toRun.length} file(s) recorded as passed${touched ? ` (${touched} not recorded: a file they read changed during the run)` : ''}`)
}
prune()
if (process.env.SEPARE_TEST_CACHE_STATS) writeFileSync(process.env.SEPARE_TEST_CACHE_STATS, stats(toRun.length))
if (slowest.length) console.log(`slowest files:\n${slowest.join('\n')}`)
console.log(`unit tests: ${stats(toRun.length)} in ${Math.round((Date.now() - started) / 1000)}s`)
cleanup()
process.exit(status)

function changedSince(rel, t) { try { const st = statSync(join(ROOT, rel), { throwIfNoEntry: false }); return !!st && Math.max(st.mtimeMs, st.ctimeMs) > t } catch { return true } }
function relPath(abs) { return resolve(abs).slice(ROOT.length + 1).split('\\').join('/') }

/** A recorded pass under this static key whose traced reads are all unchanged. */
function valid(repo, keyDir, statics) {
  let names
  try { names = readdirSync(keyDir).filter((n) => n.endsWith('.json')) } catch { return false }
  const recent = names.map((n) => ({ n, t: statSync(join(keyDir, n)).mtimeMs })).sort((a, b) => b.t - a.t).slice(0, 10)
  for (const { n } of recent) {
    try {
      const { entries } = JSON.parse(readFileSync(join(keyDir, n), 'utf8'))
      if (entries.every(([l, st]) => (l[0] === 'r' && statics.has(l.slice(1))) || state(repo, l[0], l.slice(1)) === st)) {
        const now = new Date(); utimesSync(join(keyDir, n), now, now); utimesSync(keyDir, now, now)
        return true
      }
    } catch { /* a broken entry: not a pass */ }
  }
  return false
}

/**
 * The state of a traced read: content for r, kind for s, the names in a folder for l, the whole tree for t. On Postgres
 * content is Repo.engineHash (TES-663: the literals of server code with SQL).
 */
function state(repo, kind, rel) {
  if (kind === 'r') return engine === 'postgres' ? repo.engineHash(rel) : repo.hash(rel)
  if (kind === 's') return repo.kind(rel)
  if (kind === 'l') return listing(repo, rel)
  if (kind === 't') return tree(repo, rel)
  if (kind === 'g') return repo.gitState(rel === 'tags' ? 'tags' : 'full') // git the code under test ran (test-trace.mjs)
  return '?'
}
function listing(repo, rel) {
  try { return createHash('sha1').update(readdirSync(join(ROOT, rel), { withFileTypes: true }).map((d) => `${d.isDirectory() ? 'd' : 'f'}${d.name}`).sort().join('/')).digest('hex') } catch { return repo.kind(rel) }
}
function tree(repo, rel) {
  repo.trees ??= new Map()
  if (repo.trees.has(rel)) return repo.trees.get(rel)
  let h
  if (repo.kind(rel) !== 'dir') h = repo.hash(rel)
  else {
    const out = []
    const walk = (r) => {
      for (const d of readdirSync(join(ROOT, r), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (d.name === 'node_modules' || d.name === '.git') continue
        const p = r ? `${r}/${d.name}` : d.name
        if (d.isDirectory()) { out.push(`d ${p}`); walk(p) } else out.push(`f ${p} ${repo.hash(p)}`)
      }
    }
    try { walk(rel) } catch { /* vanished while walking: compare as is */ }
    h = createHash('sha1').update(out.join('\n')).digest('hex')
  }
  repo.trees.set(rel, h)
  return h
}
/** Drops recorded passes nobody used for two weeks (the cache is shared by every checkout). */
function prune() {
  const old = Date.now() - 14 * 86400_000
  try { for (const k of readdirSync(CACHE)) { const p = join(CACHE, k); if (statSync(p).mtimeMs < old) rmSync(p, { recursive: true, force: true }) } } catch { /* best effort */ }
}
