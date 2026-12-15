// The e2e usage map: which Studio source files and which HTTP routes each Playwright spec uses. scripts/gates-plan.mjs
// reads it to pick the specs a change needs, instead of running everything or guessing.
//
// How it is recorded (every e2e run, `SEPARE_E2E_RECORD=0` turns it off):
//  - e2e/support/fixtures.ts takes the browser's function coverage of each test's page (the functions of the Studio
//    that really ran, not the chunks it loaded: the shell chunk is loaded by every spec) and the same-origin requests
//    of the test's browser context. A Recorder per worker keeps them per spec and writes them to e2e/.tmp/usage/ when
//    the worker ends.
//  - e2e/global-teardown.ts merges them into the map: each executed function's position in its built chunk is looked
//    up in the source maps the Studio build leaves in .tmp/studio-maps/ (admin/vite.config.ts), which gives the source
//    file. A spec that ran replaces its entry; the others keep theirs.
// The map lives outside the checkout, shared by every worktree of the machine: SEPARE_E2E_MAP, by default
// ~/.cache/separe/e2e-map.json. It is a cache, not a source of truth: the full e2e run (by hand every one or two days)
// refreshes every spec, and the planner falls back to spec names for a spec it has no entry for.
import { SourceMap } from 'node:module'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

export const MAP_FILE = process.env.SEPARE_E2E_MAP || join(homedir(), '.cache', 'separe', 'e2e-map.json')
export const MAP_VERSION = 1

/** The map, or an empty one. */
export function readMap(file = MAP_FILE) {
  try {
    const m = JSON.parse(readFileSync(file, 'utf8'))
    if (m?.version === MAP_VERSION && m.specs && typeof m.specs === 'object') return m
  } catch { /* none yet, or unreadable */ }
  return { version: MAP_VERSION, updated: null, specs: {} }
}

/** The spec name of a test file: `e2e/tests/review-inbox.spec.ts` → `review-inbox`. */
export const specName = (file) => basename(String(file)).replace(/\.spec\.[cm]?[jt]s$/, '')

/**
 * A request path in the form the map keeps: no query, the project id as `:pid`, id-like segments as `:id` (so the map
 * stays small and a route pattern still matches).
 */
export function normalizePath(pathname, pid) {
  return pathname.split('?')[0].split('/').map((s) => {
    if (!s) return s
    if (pid && s === pid) return ':pid'
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) return ':id'
    if (s.length >= 12 && /\d/.test(s) && /^[A-Za-z0-9_.-]+$/.test(s) && !/^[a-z]+(?:-[a-z]+)+$/.test(s)) return ':id'
    return s
  }).join('/')
}

/** Per worker: what each spec ran. Chunk names are the built files (`assets/x-123.js`); offsets are function starts. */
export class Recorder {
  constructor() { this.specs = new Map() }
  #of(spec) {
    let s = this.specs.get(spec)
    if (!s) this.specs.set(spec, (s = { chunks: new Map(), api: new Set() }))
    return s
  }
  /** A same-origin request of the spec's browser context (`origin` is the Studio's server). */
  request(spec, url, origin, pid) {
    try {
      const u = new URL(url)
      if (u.origin !== origin || u.pathname.startsWith('/admin/')) return
      this.#of(spec).api.add(normalizePath(u.pathname, pid))
    } catch { /* not a URL */ }
  }
  /** Playwright's stopJSCoverage() entries: the functions that ran at least once, by chunk. */
  coverage(spec, entries) {
    const s = this.#of(spec)
    for (const e of entries ?? []) {
      let path
      try { path = new URL(e.url).pathname } catch { continue }
      const m = path.match(/\/admin\/(assets\/[^/]+\.js)$/)
      if (!m) continue
      const len = e.source?.length ?? Infinity
      let set = s.chunks.get(m[1])
      for (const f of e.functions ?? []) {
        const r = f.ranges?.[0]
        if (!r || r.count <= 0) continue
        if (r.startOffset === 0 && r.endOffset >= len) continue // the chunk's top level: loaded, not used
        if (!set) s.chunks.set(m[1], (set = new Set()))
        set.add(r.startOffset)
      }
    }
  }
  /** Writes what was recorded to `dir` (one file per worker). */
  flush(dir) {
    if (!this.specs.size) return
    const out = {}
    for (const [spec, s] of this.specs) out[spec] = { chunks: Object.fromEntries([...s.chunks].map(([c, set]) => [c, [...set]])), api: [...s.api].sort() }
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${process.pid}-${Date.now().toString(36)}.json`), JSON.stringify(out))
  }
}

/** Source files of a built chunk's function offsets, through its source map. */
class ChunkSources {
  constructor(root) { this.root = root; this.memo = new Map() }
  #load(chunk) {
    if (this.memo.has(chunk)) return this.memo.get(chunk)
    let v = null
    try {
      const text = readFileSync(join(this.root, 'admin', 'dist', chunk), 'utf8')
      const map = new SourceMap(JSON.parse(readFileSync(join(this.root, '.tmp', 'studio-maps', `${basename(chunk)}.map`), 'utf8')))
      const starts = [0]
      for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1)
      v = { map, starts, base: join(this.root, 'admin', 'dist', dirname(chunk)) }
    } catch { /* no map for this build: skipped */ }
    this.memo.set(chunk, v)
    return v
  }
  files(chunk, offsets) {
    const c = this.#load(chunk)
    const out = new Set()
    if (!c) return out
    for (const off of offsets) {
      let lo = 0, hi = c.starts.length - 1
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (c.starts[mid] <= off) lo = mid; else hi = mid - 1 }
      const hit = c.map.findEntry(lo, off - c.starts[lo])
      const src = hit?.originalSource
      if (!src) continue
      const abs = src.startsWith('file:') ? new URL(src).pathname : resolve(c.base, src)
      const rel = relative(this.root, abs).split(sep).join('/')
      if (rel.startsWith('..') || rel.includes('node_modules/')) continue
      out.add(rel)
    }
    return out
  }
}

/**
 * Merges the usage files of a run into the map. Returns the number of specs updated. Never throws into the e2e run.
 * `commit` is noted with each entry, so the planner can say how old the map is.
 */
export function mergeRun({ usageDir, root, file = MAP_FILE, commit = null, now = new Date() }) {
  if (!existsSync(usageDir)) return 0
  const runs = {}
  for (const f of readdirSync(usageDir)) {
    if (!f.endsWith('.json')) continue
    let data
    try { data = JSON.parse(readFileSync(join(usageDir, f), 'utf8')) } catch { continue }
    for (const [spec, s] of Object.entries(data)) {
      const r = (runs[spec] ??= { chunks: {}, api: new Set() })
      for (const [c, offs] of Object.entries(s.chunks ?? {})) {
        const set = (r.chunks[c] ??= new Set())
        for (const o of offs) set.add(o)
      }
      for (const a of s.api ?? []) r.api.add(a)
    }
  }
  const names = Object.keys(runs)
  if (!names.length) return 0
  const sources = new ChunkSources(root)
  const map = readMap(file)
  for (const spec of names) {
    const files = new Set()
    for (const [c, offs] of Object.entries(runs[spec].chunks)) for (const f of sources.files(c, offs)) files.add(f)
    map.specs[spec] = { files: [...files].sort(), api: [...runs[spec].api].sort(), at: now.toISOString(), commit }
  }
  map.updated = now.toISOString()
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(map))
  renameSync(tmp, file)
  return names.length
}
