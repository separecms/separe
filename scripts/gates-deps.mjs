#!/usr/bin/env node
// The inputs of a gate, worked out from the sources ("the gates take terribly long"). Two users:
//
//  - scripts/run-tests.mjs keys each unit test file's cached pass on its static inputs (staticKey): the file, its
//    transitive local import closure, the paths its test-side sources name, and the global inputs. The runtime reads
//    the run records (scripts/test-trace.mjs) are checked on top of that.
//  - scripts/gates.sh keys the Studio typecheck and build on `node scripts/gates-deps.mjs studio`: admin/, the src/ and
//    sdk/ files the Studio's aliases name and their closures, package.json.
//
// The closure follows `import … from`, `export … from`, side-effect imports, `import()` and `require()` of literal
// specifiers, `new URL('./x', import.meta.url)` (workers, data files) and `/// <reference path>`. Relative specifiers
// resolve as Node and TypeScript do (`./x.js` finds `x.ts`; `x.js` adds its `x.d.ts`); `separe` and `separe/<sub>`
// resolve through package.json "exports" (self-reference); other bare specifiers are packages, covered by the lockfiles.
// Usage: node scripts/gates-deps.mjs studio | closure <file …> | key <test file …> | explain <test file>
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync, readdirSync } from 'node:fs'
import { dirname, join, posix, relative, resolve, sep } from 'node:path'

export const ROOT = resolve(import.meta.dirname, '..')
const CODE = /\.(?:[cm]?[jt]sx?)$/
const sha = (s) => createHash('sha256').update(s).digest('hex')
/**
 * The files scripts/release.mjs stamps with the version (2026-11-29). As cache inputs they count with the version
 * replaced by a placeholder, so a release's version bump re-runs nothing that only these files changed for.
 * admin/package.json is left out of the gate keys (GATE_STAMPED): the Studio build embeds the version, so a release
 * rebuilds it.
 */
export const VERSION_STAMPED = ['package.json', 'package-lock.json', 'admin/package.json', 'admin/package-lock.json',
  'packages/separe/package.json', 'packages/server/package.json', 'packages/create-separe/package.json', 'sdk/internal/version.js']
export const GATE_STAMPED = VERSION_STAMPED.filter((f) => f !== 'admin/package.json')
const versionless = (text, version) => (version ? text.split(version).join('<version>') : text)
const toRel = (abs) => relative(ROOT, abs).split(sep).join('/')

/** Code under these folders runs in the test process (or a traced child), so the runtime trace sees what it reads. */
const SERVER_SIDE = /^(?:src|sdk|plugins|admin)\//
/** Paths named in test-side sources (test/, scripts/, bench/) under these top-level entries are not inputs. */
const NOT_INPUTS = new Set(['node_modules', '.git', 'TODO.md', 'internal'])

/**
 * TES-663: server code that holds SQL (statements, clauses, prepared statements). Over-matching only costs a re-run on
 * Postgres; a file without any of these cannot change what the database is asked.
 */
export const HOLDS_SQL = /\b(?:SELECT|INSERT (?:OR \w+ )?INTO|UPDATE \w+ SET|DELETE FROM|CREATE (?:TABLE|INDEX|UNIQUE INDEX|TRIGGER|VIEW)|ALTER TABLE|DROP (?:TABLE|INDEX)|ON CONFLICT|PRAGMA|WHERE|ORDER BY|GROUP BY|JOIN|COALESCE|RETURNING|COLLATE)\b|\b(?:stmt|prepare)\(|\b(?:db|database|conn|client|tx)\w*\.(?:exec|query|all|get|run)\(/
/** Inputs of every unit test file (with the Node version and the engine). */
export const GLOBAL_INPUTS = [
  'package.json', 'package-lock.json', 'admin/package-lock.json', 'plugins/seo/package-lock.json', 'tsconfig.json',
  // The runner and its cache: a change to how passes are recorded re-runs everything.
  'scripts/run-tests.mjs', 'scripts/gates-deps.mjs', 'scripts/test-trace.mjs', 'scripts/test-reporter.mjs', 'scripts/test-watchdog.mjs', 'scripts/test-database.mjs', 'scripts/test-resolve.mjs',
  // The schema every server under test starts from.
  'src/store/sqlite/migrations/', 'src/store/postgres/migrations/',
]
/**
 * The demo seed: an input of the test files that reach src/cli/seed.ts (test/demo-seed.ts, the CLI), as a whole. The
 * template is seeded once per run by the first file that needs it, so the others never trace what the seed read. It was
 * a global input, and every change to the demo re-ran all 590 files for the few dozen that use it.
 */
export const SEED_INPUTS = ['src/cli/seed.ts', 'src/cli/seed/', 'test/demo-seed.ts', 'test/demo-seed-template.ts']
/** Inputs of every pass on Postgres only: how the throwaway server is started, and the databases of the test files. */
export const POSTGRES_INPUTS = ['scripts/throwaway-postgres.mjs', 'scripts/test-postgres.mjs']
const names = (list, rel) => list.some((g) => (g.endsWith('/') ? rel.startsWith(g) : rel === g))
/** Never cached: they read the repository's release tags and history in ways a key of HEAD and tags may not catch. */
export const NEVER_CACHED = new Set([])

export class Repo {
  constructor(root = ROOT) {
    this.root = root
    /** Tracked and untracked files (not ignored), sorted: what a folder named as an input contains. */
    this.files = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0').filter(Boolean).sort()
    this.fileSet = new Set(this.files)
    this.top = new Set(this.files.map((f) => f.split('/')[0]))
    this.hashes = new Map(); this.parsed = new Map(); this.closures = new Map(); this.kinds = new Map(); this.edgeMemo = new Map()
    this.pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    this.studioAliases = null
  }

  /** 'file', 'dir' or 'missing', from the disk. */
  kind(rel) {
    let k = this.kinds.get(rel)
    if (!k) {
      const st = statSync(join(this.root, rel), { throwIfNoEntry: false })
      k = !st ? 'missing' : st.isDirectory() ? 'dir' : 'file'
      this.kinds.set(rel, k)
    }
    return k
  }

  /** Content hash of a file ('missing' when it is gone, 'dir' for a folder). */
  hash(rel) {
    let h = this.hashes.get(rel)
    if (h === undefined) {
      const k = this.kind(rel)
      // The version-stamped files without the version (2026-11-29): a release's version bump re-runs no test file.
      h = k === 'file' ? createHash('sha1').update(VERSION_STAMPED.includes(rel) ? versionless(readFileSync(join(this.root, rel), 'utf8'), this.pkg?.version) : readFileSync(join(this.root, rel))).digest('hex') : k
      this.hashes.set(rel, h)
    }
    return h
  }

  /** The listed files under a folder (relative path without a trailing slash; '' is the whole tree). */
  under(dir) {
    if (!dir) return this.files
    const prefix = dir + '/'
    let lo = 0, hi = this.files.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.files[mid] < prefix) lo = mid + 1; else hi = mid }
    const out = []
    for (let i = lo; i < this.files.length && this.files[i].startsWith(prefix); i++) out.push(this.files[i])
    return out
  }

  source(rel) { try { return readFileSync(join(this.root, rel), 'utf8') } catch { return '' } }

  /** What a source file imports and names (memoized). */
  parse(rel) {
    let p = this.parsed.get(rel)
    if (!p) { p = parseSource(this.source(rel)); this.parsed.set(rel, p) }
    return p
  }

  /** Resolves an import specifier of `from` to repo-relative files (empty: a package or a missing file). */
  resolveSpec(spec, from) {
    spec = spec.replace(/[?#].*$/, '')
    if (!spec || spec.startsWith('node:')) return []
    let abs
    if (spec.startsWith('./') || spec.startsWith('../') || spec === '.' || spec === '..') abs = resolve(this.root, dirname(from), spec)
    else if (spec.startsWith('file://')) { try { abs = new URL(spec).pathname } catch { return [] } }
    else if (spec.startsWith('/')) abs = spec
    else if (spec === this.pkg.name || spec.startsWith(this.pkg.name + '/')) return this.selfReference(spec)
    else if (from.startsWith('admin/')) {
      const target = this.studioAlias(spec)
      if (target === null) return []
      abs = resolve(this.root, target)
    } else return []
    if (!(abs === this.root || abs.startsWith(this.root + sep))) return []
    return this.withExtension(relative(this.root, abs).split(sep).join('/'))
  }

  /** Node and TypeScript resolution of a relative path: as is, .js → .ts, no extension → .ts/.tsx/.js/index.*, plus .d.ts. */
  withExtension(rel) {
    const tries = [rel]
    if (/\.[cm]?js$/.test(rel)) tries.push(rel.replace(/\.([cm]?)js$/, '.$1ts'), rel.replace(/\.js$/, '.tsx'))
    else if (!/\.[a-z0-9]+$/i.test(rel.split('/').pop() ?? '')) for (const ext of ['.ts', '.tsx', '.js', '.mjs', '.d.ts', '/index.ts', '/index.tsx', '/index.js', '/index.mjs']) tries.push(rel + ext)
    const out = []
    for (const t of tries) if (this.kind(t) === 'file') { out.push(t); break }
    if (!out.length && this.kind(rel) === 'dir') out.push(rel + '/')
    const dts = rel.replace(/\.([cm]?)js$/, '.d.$1ts')
    if (dts !== rel && this.kind(dts) === 'file') out.push(dts)
    return out
  }

  selfReference(spec) {
    const sub = '.' + spec.slice(this.pkg.name.length)
    const target = this.pkg.exports?.[sub]
    const paths = typeof target === 'string' ? [target] : target && typeof target === 'object' ? Object.values(target).filter((v) => typeof v === 'string') : []
    return paths.flatMap((p) => this.withExtension(posix.normalize(p)))
  }

  /** The Studio's import aliases (admin/vite.config.ts resolve.alias, admin/tsconfig.app.json paths), as repo paths. */
  studioAlias(spec) {
    if (!this.studioAliases) {
      const map = new Map()
      const vite = this.source('admin/vite.config.ts')
      for (const m of vite.matchAll(/['"]([^'"]+)['"]\s*:\s*path\.resolve\(\s*import\.meta\.dirname\s*,\s*['"]([^'"]+)['"]\s*\)/g)) map.set(m[1], posix.join('admin', m[2]))
      try {
        const paths = JSON.parse(this.source('admin/tsconfig.app.json')).compilerOptions?.paths ?? {}
        for (const [k, v] of Object.entries(paths)) for (const t of v) map.set(`ts:${k}`, posix.join('admin', t))
      } catch { /* unreadable: the vite aliases alone */ }
      this.studioAliases = map
    }
    const out = []
    for (const [k, v] of this.studioAliases) {
      const name = k.startsWith('ts:') ? k.slice(3) : k
      if (name.endsWith('/*') ? spec.startsWith(name.slice(0, -1)) : spec === name || spec.startsWith(name + '/')) {
        out.push(name.endsWith('/*') ? v.replace(/\*$/, spec.slice(name.length - 1)) : v + spec.slice(name.length))
      }
    }
    // Several (vite and tsconfig): the first is enough to resolve; studioInputs adds every alias target anyway.
    return out.length ? out[0] : null
  }

  /** Every Studio alias target (vite and tsconfig), as repo-relative files or folders. */
  studioAliasTargets() {
    this.studioAlias('')
    return [...new Set([...this.studioAliases.values()].map((v) => posix.normalize(v.replace(/\/?\*$/, ''))))]
  }

  /** The files a source imports directly (memoized). */
  edges(f) {
    let e = this.edgeMemo.get(f)
    if (!e) { e = [...new Set(this.parse(f).specs.flatMap((spec) => this.resolveSpec(spec, f)))]; this.edgeMemo.set(f, e) }
    return e
  }

  /** The files a source imports at runtime (without `import type`): what really runs when it runs. */
  runtimeEdges(f) {
    let e = (this.runtimeMemo ??= new Map()).get(f)
    if (!e) { e = [...new Set(this.parse(f).runtimeSpecs.flatMap((spec) => this.resolveSpec(spec, f)))]; this.runtimeMemo.set(f, e) }
    return e
  }

  /** The transitive local import closure of a file (itself included), as a sorted array of repo paths. */
  closure(rel) {
    let c = this.closures.get(rel)
    if (c) return c
    const seen = new Set(), stack = [rel]
    while (stack.length) {
      const f = stack.pop()
      if (seen.has(f)) continue
      seen.add(f)
      if (f.endsWith('/')) { for (const g of this.under(f.slice(0, -1))) if (CODE.test(g)) stack.push(g); continue }
      if (!CODE.test(f) || this.kind(f) !== 'file') continue
      for (const g of this.edges(f)) if (!seen.has(g)) stack.push(g)
    }
    c = [...seen].filter((f) => !f.endsWith('/')).sort()
    this.closures.set(rel, c)
    return c
  }

  /**
   * The static inputs of a unit test file: { paths, markers, git, unsure }.
   *  - paths: the closure, the global inputs, and the repo paths the test-side sources of the closure name (test/,
   *    scripts/, bench/: data files, folders they read, entry points they spawn; code among them adds its closure);
   *  - markers: named paths that are not in the listing (admin/dist, a generated file): their kind on disk;
   *  - git: 'full' (HEAD, tags, index and status) or 'tags' when a test-side file of the closure (test/, scripts/,
   *    bench/) runs git; git that server-side code runs is recorded by the tracer when it runs (a `g` read);
   *  - unsure: a test-side file imports a module whose name is computed: all of src/, sdk/ and plugins/ count.
   */
  testInputs(testFile) {
    let inp = this.inputsMemo?.get(testFile)
    if (inp) return inp
    const paths = new Set(), markers = new Set(), scanned = new Set(), entries = new Set()
    let git = null, unsure = false
    for (const g of GLOBAL_INPUTS) for (const f of g.endsWith('/') ? this.under(g.slice(0, -1)) : [g]) paths.add(f)
    const queue = [testFile]
    while (queue.length) {
      const entry = queue.pop()
      if (entries.has(entry)) continue
      entries.add(entry)
      for (const g of this.closure(entry)) {
        paths.add(g)
        if (scanned.has(g)) continue
        scanned.add(g)
        const p = this.parse(g)
        // Server-side code runs in the traced processes: scripts/test-trace.mjs records the git it really runs (the
        // doctor's version check is in the closure of almost every test, and used to re-run them all after each tag).
        // package.json is a global input, not a source: its `bin` and `scripts` name src/cli.ts, which made the whole
        // server an input of every test that reaches src/version.ts. A test that starts the CLI names it itself, and the
        // tracer records what it loads.
        if (SERVER_SIDE.test(g) || g === 'package.json') continue
        if (p.git) git = git === 'full' || p.git === 'full' ? 'full' : 'tags'
        if (p.dynamicImport) unsure = true
        for (const named of this.namedPaths(g)) {
          if (named.kind === 'file') { paths.add(named.path); if (CODE.test(named.path)) queue.push(named.path) }
          else if (named.kind === 'dir') for (const h of this.under(named.path)) { paths.add(h); if (CODE.test(h)) queue.push(h) }
          else markers.add(named.path)
        }
      }
    }
    if (unsure) for (const d of ['src', 'sdk', 'plugins']) for (const h of this.under(d)) paths.add(h)
    if (SEED_INPUTS.some((g) => paths.has(g))) for (const g of SEED_INPUTS) for (const f of g.endsWith('/') ? this.under(g.slice(0, -1)) : [g]) paths.add(f)
    if (NEVER_CACHED.has(testFile)) unsure = true
    inp = { paths: [...paths].sort(), markers: [...markers].sort(), git, unsure }
    ;(this.inputsMemo ??= new Map()).set(testFile, inp)
    return inp
  }

  /** Repo paths a source names in string literals: { path, kind: 'file' | 'dir' | 'missing' }. */
  namedPaths(rel) {
    const p = this.parse(rel), out = new Map()
    const add = (cand, call) => {
      if (cand == null) return
      cand = posix.normalize(cand).replace(/\/+$/, '')
      if (!cand || cand === '.' || cand.startsWith('..') || cand.startsWith('/')) return
      const first = cand.split('/')[0]
      if (!this.top.has(first) || NOT_INPUTS.has(first)) return
      // A bare top-level name ('admin', 'docs') is a path only as an argument of a path or file call: elsewhere it is a
      // role, a permission or a word.
      if (!cand.includes('/') && !call && !(this.fileSet.has(cand) && /^[A-Z]|[._]/.test(cand))) return
      const k = this.fileSet.has(cand) ? 'file' : this.under(cand).length ? 'dir' : 'missing'
      out.set(cand, k)
    }
    const dir = dirname(rel)
    for (const { value, cut } of p.literals) {
      let v = cut ? value.slice(0, value.lastIndexOf('/') + 1) : value
      if (!v || /\s/.test(v)) continue
      if (v.startsWith('./') || v.startsWith('../')) { add(posix.join(dir, v)); if (v.startsWith('./')) add(v) }
      else add(v)
    }
    for (const call of p.calls) {
      const base = call.base === 'dirname' ? dir : ''
      const joined = call.segments.join('/')
      if (!joined) continue
      add(call.base === 'dirname' ? posix.join(base, joined) : joined, true)
    }
    return [...out].map(([path, kind]) => ({ path, kind }))
  }

  /** The static key of a unit test file (with the engine and other run facts in `extra`). */
  staticKey(testFile, extra = '') {
    const inp = this.testInputs(testFile)
    const lines = [`v1 ${process.version} ${extra}`, `file ${testFile}`]
    for (const f of inp.paths) lines.push(`${f}\t${this.hash(f)}`)
    for (const m of inp.markers) lines.push(`?${m}\t${this.kind(m)}`)
    if (inp.git) lines.push(`git ${this.gitState(inp.git)}`)
    if (inp.unsure) lines.push('unsure')
    return { key: sha(lines.join('\n')), inputs: inp }
  }

  gitState(level) {
    this.git ??= {}
    if (!this.git[level]) {
      const g = (...a) => { try { return execFileSync('git', ['-C', this.root, ...a], { encoding: 'utf8', maxBuffer: 64 << 20 }) } catch { return '?' } }
      let s = g('for-each-ref', '--format=%(objectname) %(refname)', 'refs/tags')
      if (level === 'full') s += g('rev-parse', 'HEAD') + g('ls-files', '-s') + g('status', '--porcelain=v1', '-uall')
      this.git[level] = sha(s)
    }
    return this.git[level]
  }

  /**
   * TES-663: can a change to this input change a test's result on Postgres when the same tree passes on SQLite? The
   * SQLite run of the same gates checks the logic; Postgres adds only how SQL behaves. So: the stores, the
   * configuration, the global inputs (schema, seed, runner, lockfiles), test-side files (tests, fixtures, scripts,
   * bench), and server code that holds SQL. Docs, Studio code and server code without SQL are not inputs.
   */
  engineInput(rel) {
    if (rel.startsWith('src/store/') || rel === 'src/config.ts' || names(GLOBAL_INPUTS, rel) || names(SEED_INPUTS, rel)) return true
    if (!SERVER_SIDE.test(rel)) return !rel.startsWith('docs/') && !/\.md$/.test(rel)
    if (rel.startsWith('admin/')) return false
    return CODE.test(rel) && HOLDS_SQL.test(this.source(rel))
  }

  /**
   * TES-663: what of an engine input counts on Postgres. Stores, the configuration and test-side files: the whole file.
   * Other server code with SQL: its string literals only (statements, their fragments, column lists, and the messages
   * next to them). A change to its logic alone is checked by the SQLite run; a change to any literal re-runs on Postgres.
   */
  engineHash(rel) {
    if (rel.startsWith('src/store/') || rel === 'src/config.ts' || !SERVER_SIDE.test(rel) || !CODE.test(rel) || this.kind(rel) !== 'file') return this.hash(rel)
    let h = (this.engineHashes ??= new Map()).get(rel)
    if (h === undefined) this.engineHashes.set(rel, (h = 'sql:' + createHash('sha1').update([...stripComments(this.source(rel)).matchAll(LITERAL)].map((m) => m[0]).join('\0')).digest('hex')))
    return h
  }

  /**
   * TES-663: the key of a test file's pass on Postgres: its engine inputs only (engineInput). A pass stays valid while
   * none of them changed; everything else is covered by the SQLite run of the same tree.
   */
  engineKey(testFile, extra = '') {
    const inp = this.testInputs(testFile)
    const paths = [...new Set([...inp.paths.filter((f) => this.engineInput(f)), ...POSTGRES_INPUTS])].sort()
    const lines = [`engine-v1 ${process.version} ${extra}`, `file ${testFile}`]
    for (const f of paths) lines.push(`${f}\t${this.engineHash(f)}`)
    if (inp.git) lines.push(`git ${this.gitState(inp.git)}`)
    if (inp.unsure) lines.push('unsure')
    return { key: sha(lines.join('\n')), inputs: { ...inp, paths } }
  }

  /**
   * Can a test file's result depend on the database engine? false only when nothing in its closure opens a store, reads
   * the configuration, starts a process or a worker (they inherit the engine's variables) or reads the variables that
   * differ between `npm test` and `npm run test:pg`. Such files are not run again on Postgres.
   */
  engineDependent(testFile) {
    if (testFile.endsWith('.postgres.test.ts') || testFile.endsWith('.sqlite.test.ts') || this.testInputs(testFile).unsure) return true
    for (const f of this.closure(testFile)) {
      if (f === 'src/config.ts' || f.startsWith('src/store/') || f === 'test/engines.ts' || f === 'test/demo-seed.ts') return true
      const p = this.parse(f)
      if (p.engineEnv || p.processes) return true
    }
    return false
  }

  /** The inputs of the Studio typecheck and build: admin/ (without dist), the alias targets and their closures, package.json. */
  studioInputs() {
    const out = new Set(['package.json', 'package-lock.json'])
    for (const f of this.under('admin')) out.add(f)
    const roots = [...this.under('admin').filter((f) => CODE.test(f) && !f.startsWith('admin/dist/'))]
    for (const t of this.studioAliasTargets()) {
      if (t === 'admin/src' || t.startsWith('admin/')) continue
      const k = this.kind(t)
      if (k === 'file') roots.push(t)
      else if (k === 'dir') for (const f of this.under(t)) roots.push(f)
      else for (const f of this.withExtension(t)) roots.push(f)
    }
    for (const r of roots) for (const f of this.closure(r)) out.add(f)
    return [...out].sort()
  }
}

// ---- source scanning -------------------------------------------------------------------------------------------------

const LITERAL = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g
const PATH_CALL = /(?<![\w$.])(?:path\.)?(join|resolve|readFileSync|readFile|readdirSync|readdir|existsSync|statSync|lstatSync|stat|cpSync|cp|copyFileSync|createReadStream|opendirSync|globSync|glob|spawn|spawnSync|execFile|execFileSync|fork)\s*\(/g
const GIT_FULL = new Set(['log', 'describe', 'show', 'ls-files', 'status', 'diff', 'rev-parse', 'rev-list', 'cat-file', 'ls-tree', 'blame', 'hash-object', 'archive', 'clone', 'for-each-ref', 'merge-base', 'worktree', 'stash'])
const PROCESS_CALL = /(?<![\w$.])(?:spawn|spawnSync|execFile|execFileSync|exec|execSync|fork)\s*\(/

/** Strips whole-line comments (`//` and `/* … *\/` blocks that start a line); comments inside code lines stay. */
function stripComments(src) {
  return src.replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/.*$/gm, '')
}

const unquote = (lit) => {
  const q = lit[0], body = lit.slice(1, -1)
  if (q === '`') { const i = body.indexOf('${'); return i >= 0 ? { value: body.slice(0, i), cut: true } : { value: body, cut: false } }
  return { value: body.replace(/\\(.)/g, '$1'), cut: false }
}

/** The text of a call's arguments, from the `(` at `open`, and the top-level arguments. */
function callArgs(src, open) {
  let depth = 0, i = open, start = open + 1
  const args = []
  for (; i < src.length; i++) {
    const ch = src[i]
    if (ch === '"' || ch === "'" || ch === '`') {
      const re = new RegExp(LITERAL.source, 'y'); re.lastIndex = i
      const m = re.exec(src)
      if (m) { i += m[0].length - 1; continue }
    }
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') { depth--; if (depth === 0) { args.push(src.slice(start, i).trim()); break } }
    else if (ch === ',' && depth === 1) { args.push(src.slice(start, i).trim()); start = i + 1 }
    if (i - open > 2000) break
  }
  return args
}

export function parseSource(raw) {
  const src = stripComments(raw)
  const specs = []
  for (const m of src.matchAll(/\b(?:from|import)\s*(['"])([^'"\n]+)\1/g)) specs.push(m[2])
  // Specifiers only `import type` / `export type` name: erased at runtime (Repo.runtimeEdges, scripts/gates-plan.mjs).
  const typeOnly = new Set(), valueFrom = new Set()
  for (const m of src.matchAll(/^[ \t]*(import|export)\b([^;'"]*?)\bfrom\s*(['"])([^'"\n]+)\3/gm)) (/^\s*type\b/.test(m[2]) ? typeOnly : valueFrom).add(m[4])
  for (const m of src.matchAll(/(?<![\w$.])(?:import|require|import\.meta\.resolve)\s*\(\s*(['"`])([^'"`$\n]+)\1\s*[,)]/g)) specs.push(m[2])
  for (const m of src.matchAll(/(['"`])(\.{1,2}\/[^'"`$\n]*)\1\s*,\s*import\.meta\.url/g)) specs.push(m[2])
  for (const m of raw.matchAll(/^\/\/\/\s*<reference\s+path\s*=\s*['"]([^'"]+)['"]/gm)) specs.push(m[1].startsWith('.') ? m[1] : './' + m[1])
  // import(x) with a computed name (a variable, a template with ${}): the analysis cannot follow it.
  const dynamicImport = [...src.matchAll(/(?<![\w$.])import\s*\(\s*([^)\s][^)]*)\)/g)].some((m) => !/^(['"])[^'"]*\1\s*(,|$)/.test(m[1]) && !/^`[^`$]*`\s*(,|$)/.test(m[1]) && !/^\w+\s*:/.test(m[1]))
  const literals = []
  for (const m of src.matchAll(LITERAL)) { const u = unquote(m[0]); if (u.value.length < 300) literals.push(u) }
  const calls = []
  for (const m of src.matchAll(PATH_CALL)) {
    const args = callArgs(src, m.index + m[0].length - 1)
    if (!args.length) continue
    let base = 'root', segs = [], i = 0
    if (/^import\.meta\.dirname$|^__dirname$/.test(args[0])) { base = 'dirname'; i = 1 }
    else if (!/^['"`]/.test(args[0])) i = 1
    for (; i < args.length; i++) {
      const a = args[i]
      const lit = a.match(/^(['"`])(.*)\1$/s)
      if (!lit) break
      const u = unquote(a)
      if (u.cut) { const v = u.value.slice(0, u.value.lastIndexOf('/') + 1); if (v) segs.push(v); break }
      segs.push(u.value)
    }
    if (segs.length) calls.push({ base, segments: segs })
  }
  // Runs git: 'tags' when every git call lists only `tag` (the doctor's version check), else 'full'.
  let git = null
  for (const m of src.matchAll(/(?<![\w$.])(?:spawn|spawnSync|execFile|execFileSync|exec|execSync)\s*\(\s*['"`]git\b/g)) {
    const args = callArgs(src, src.indexOf('(', m.index))
    const list = args[1] ?? ''
    const words = [...list.matchAll(LITERAL)].map((l) => unquote(l[0]).value)
    const onlyTags = list.startsWith('[') && !list.includes('...') && words.includes('tag') && !words.some((w) => GIT_FULL.has(w))
    git = onlyTags && git !== 'full' ? 'tags' : 'full'
  }
  // Reads the variables that differ between the engines, or reads the environment by a computed name or as a whole.
  const engineEnv = /SEPARE_(?:DATABASE|TEST_DB|TEST_PG)/.test(src) || /from\s*['"](?:node:)?process['"]/.test(src) ||
    [...src.matchAll(/process\.env\b/g)].some((m) => !/^\s*(?:\?\.|\.)\s*[A-Za-z_]|^\s*\[\s*(['"`])\w+\1\s*\]/.test(src.slice(m.index + 11, m.index + 80)))
  const processes = /['"](?:node:)?(?:child_process|worker_threads|cluster)['"]/.test(src) || PROCESS_CALL.test(src)
  const runtimeSpecs = specs.filter((sp) => !typeOnly.has(sp) || valueFrom.has(sp))
  return { specs, runtimeSpecs, dynamicImport, literals, calls, git, engineEnv, processes }
}

// ---- CLI ------------------------------------------------------------------------------------------------------------

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2)
  const repo = new Repo()
  const rel = (f) => toRel(resolve(f))
  if (cmd === 'studio') console.log(repo.studioInputs().join('\n'))
  else if (cmd === 'closure') for (const f of rest) console.log(repo.closure(rel(f)).join('\n'))
  else if (cmd === 'stamped') { const r = new Repo(); for (const f of rest[0] === '--all' ? VERSION_STAMPED : GATE_STAMPED) console.log(`${f}\t${r.hash(f)}`) } // scripts/gates.sh key_of, key_src
  else if (cmd === 'key') for (const f of rest) console.log(`${repo.staticKey(rel(f)).key}  ${rel(f)}`)
  else if (cmd === 'explain') {
    for (const f of rest) {
      const { inputs } = repo.staticKey(rel(f))
      const dirs = new Map()
      for (const p of inputs.paths) { const d = p.split('/').slice(0, 2).join('/'); dirs.set(d, (dirs.get(d) ?? 0) + 1) }
      console.log(`${rel(f)}: ${inputs.paths.length} files${inputs.git ? `, git ${inputs.git}` : ''}${inputs.unsure ? ', unsure (src, sdk, plugins)' : ''}, engine ${repo.engineDependent(rel(f)) ? 'dependent' : 'independent'}`)
      for (const [d, n] of [...dirs].sort()) console.log(`  ${d}  ${n}`)
      for (const m of inputs.markers) console.log(`  ?${m}  ${repo.kind(m)}`)
    }
  } else { console.error('Usage: node scripts/gates-deps.mjs studio | closure <file …> | key <test file …> | explain <test file …>'); process.exit(2) }
}
