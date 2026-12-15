// Records the repository files a unit test file reads at runtime, for the per-file pass cache of scripts/run-tests.mjs.
// Preloaded with NODE_OPTIONS=--import into the test runner, every test file process and every Node process they start
// (children inherit NODE_OPTIONS; an explicit `env` of spawn/execFile/fork gets it added). Inactive unless
// GATES_TRACE_DIR and GATES_TRACE_ROOT are set; never prints anything and never throws into the code under test.
//
// What counts as a read, recorded once per path and process as `<kind><repo path>` lines in GATES_TRACE_DIR/<file>.<pid>:
//   r  content: readFile*, open*, createReadStream, copyFile* (source), and every module the process loads (registerHooks)
//   l  a folder listing: readdir*, opendir*
//   t  a whole tree: readdir with { recursive }, cp* (source), glob* (the folder before the first wildcard)
//   s  existence and kind: exists*, stat*, lstat*, access*, realpath*
//   g  git run in the repository: `gtags` (it only lists tags) or `gfull` (anything else), recorded as `gtags`/`gfull`
// Paths outside the repository and under node_modules are not recorded (the lockfiles are in every key).
// The owning test file is the process's own file (node --test children: NODE_TEST_CONTEXT=child-*, argv[1]) or the one
// inherited in GATES_TRACE_FOR.
import fs from 'node:fs'
import module from 'node:module'
import childProcess from 'node:child_process'
import { createHash } from 'node:crypto'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { threadId } from 'node:worker_threads'

const ROOT = process.env.GATES_TRACE_ROOT
const DIR = process.env.GATES_TRACE_DIR
if (ROOT && DIR) setup()

function setup() {
  let owner = process.env.GATES_TRACE_FOR
  if (!owner) {
    if (!String(process.env.NODE_TEST_CONTEXT ?? '').startsWith('child') || !process.argv[1]) return // the runner itself
    owner = resolve(process.argv[1])
    process.env.GATES_TRACE_FOR = owner
  }
  const append = fs.appendFileSync
  const out = join(DIR, `${createHash('sha1').update(owner).digest('hex').slice(0, 16)}.${process.pid}.${threadId}`)
  try { append(out, `#${owner}\n`) } catch { return }
  const seen = new Set()
  // The root as given and as the file system resolves it (macOS: /var is /private/var; process.cwd() is resolved).
  let real = ROOT
  try { real = fs.realpathSync(ROOT) } catch { /* as given */ }
  const roots = [...new Set([ROOT, real])]
  const rec = (kind, p) => {
    try {
      let abs
      if (typeof p === 'string') abs = p.startsWith('file:') ? fileURLToPath(p.replace(/[?#].*$/, '')) : resolve(p)
      else if (p instanceof URL) { if (p.protocol !== 'file:') return; abs = fileURLToPath(p.href.replace(/[?#].*$/, '')) }
      else if (Buffer.isBuffer(p)) abs = resolve(p.toString())
      else return
      const root = roots.find((r) => abs === r || abs.startsWith(r + sep))
      if (root === undefined) return
      const rel = abs === root ? '' : abs.slice(root.length + 1).split(sep).join('/')
      if (/(?:^|\/)node_modules(?:\/|$)/.test(rel)) return
      const line = kind + rel
      if (seen.has(line)) return
      seen.add(line)
      append(out, line + '\n')
    } catch { /* never break the code under test */ }
  }
  const wrap = (obj, name, kind, pick = (a) => a[0]) => {
    const orig = obj?.[name]
    if (typeof orig !== 'function' || orig.__gatesTraced) return
    const f = function (...args) { rec(typeof kind === 'function' ? kind(args) : kind, pick(args)); return orig.apply(this, args) }
    Object.defineProperties(f, Object.getOwnPropertyDescriptors(orig))
    f.__gatesTraced = true
    obj[name] = f
  }
  const listing = (args) => (args.find((a) => a && typeof a === 'object' && !Array.isArray(a))?.recursive ? 't' : 'l')
  const globBase = (args) => {
    const pats = Array.isArray(args[0]) ? args[0] : [args[0]]
    const opts = args.find((a, i) => i > 0 && a && typeof a === 'object')
    const cwd = opts?.cwd ? String(opts.cwd instanceof URL ? fileURLToPath(opts.cwd) : opts.cwd) : process.cwd()
    for (const p of pats) if (typeof p === 'string') { const head = p.split(/[*?[{]/)[0]; rec('t', resolve(cwd, head.slice(0, head.lastIndexOf('/') + 1) || '.')) }
    return undefined
  }
  for (const obj of [fs, fs.promises]) {
    for (const n of ['readFile', 'readFileSync', 'open', 'openSync', 'createReadStream', 'copyFile', 'copyFileSync']) wrap(obj, n, 'r')
    for (const n of ['readdir', 'readdirSync', 'opendir', 'opendirSync']) wrap(obj, n, listing)
    for (const n of ['cp', 'cpSync']) wrap(obj, n, 't')
    for (const n of ['exists', 'existsSync', 'stat', 'statSync', 'lstat', 'lstatSync', 'access', 'accessSync', 'realpath', 'realpathSync']) wrap(obj, n, 's')
    for (const n of ['glob', 'globSync']) wrap(obj, n, 't', globBase)
  }
  if (fs.realpathSync.native) wrap(fs.realpathSync, 'native', 's')
  // Child processes started with an explicit environment still load this module.
  const inject = (env) => {
    const opt = `--import=${import.meta.url}`
    const cur = env.NODE_OPTIONS ?? ''
    // The caller's own GATES_TRACE_* win (a test of this tracer), the rest come from this process.
    return { GATES_TRACE_DIR: DIR, GATES_TRACE_ROOT: ROOT, GATES_TRACE_FOR: owner, ...env, NODE_OPTIONS: cur.includes(opt) ? cur : `${cur} ${opt}`.trim() }
  }
  // git run in this repository: `gtags` when it only lists tags (the doctor's version check), else `gfull` (HEAD, the
  // index, the status). A pass then holds while that git state is unchanged; git in a throwaway repository is not
  // recorded. Code that never runs git keeps its passes across commits and tags.
  const gitRead = (n, args) => {
    let words, opts
    if (n === 'exec' || n === 'execSync') {
      if (typeof args[0] !== 'string') return
      words = args[0].trim().split(/\s+/)
      opts = args[1]
    } else {
      if (typeof args[0] !== 'string') return
      words = [args[0], ...(Array.isArray(args[1]) ? args[1].map(String) : [])]
      opts = Array.isArray(args[1]) ? args[2] : args[1]
    }
    if (!/(?:^|[\\/])git(?:\.exe)?$/.test(words[0] ?? '')) return
    let dir = opts && typeof opts === 'object' && opts.cwd ? String(opts.cwd instanceof URL ? fileURLToPath(opts.cwd) : opts.cwd) : process.cwd()
    let sub = null
    for (let i = 1; i < words.length; i++) {
      const w = words[i]
      if (w === '-C') { dir = resolve(dir, words[++i] ?? '.'); continue }
      if (w === '-c' || w === '--git-dir' || w === '--work-tree') { i++; continue }
      if (w.startsWith('-')) continue
      sub = w; break
    }
    dir = resolve(dir)
    let realDir = dir
    try { realDir = fs.realpathSync(dir) } catch { /* as given */ }
    if (!roots.some((r) => dir === r || dir.startsWith(r + sep) || realDir === r || realDir.startsWith(r + sep))) return
    const line = sub === 'tag' ? 'gtags' : 'gfull'
    if (seen.has(line)) return
    seen.add(line)
    append(out, line + '\n')
  }
  for (const n of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const orig = childProcess[n]
    if (typeof orig !== 'function' || orig.__gatesTraced) continue
    const f = function (...args) {
      try { gitRead(n, args) } catch { /* never break the code under test */ }
      try {
        const i = args.findIndex((a, j) => j > 0 && a && typeof a === 'object' && !Array.isArray(a))
        if (i > 0 && args[i].env && typeof args[i].env === 'object') args[i] = { ...args[i], env: inject(args[i].env) }
      } catch { /* leave the call as it was */ }
      return orig.apply(this, args)
    }
    Object.defineProperties(f, Object.getOwnPropertyDescriptors(orig))
    f.__gatesTraced = true
    childProcess[n] = f
  }
  module.syncBuiltinESMExports()
  // Every module the process loads, static or dynamic, with a computed name or not.
  module.registerHooks?.({ resolve(spec, ctx, next) { const r = next(spec, ctx); if (r?.url?.startsWith('file:')) rec('r', r.url); return r } })
}
