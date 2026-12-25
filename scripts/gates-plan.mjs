#!/usr/bin/env node
// The gates plan: what a change needs beyond the cached gates. scripts/gates.sh --auto runs it; the agent or person
// running the gates reads the reasons and can add specs. Everything here only chooses what to run: the unit tests,
// typechecks, builds and docs checks always run through scripts/gates.sh, which skips what already passed on the same
// inputs (the per-gate and per-test-file caches). What this adds:
//
//  - e2e specs: the Playwright specs that use what changed, from the usage map (scripts/e2e-map.mjs: the Studio files
//    each spec ran, the requests it made), the nearest route file of a server module, area names, and changed specs.
//    A file that nearly every spec uses (the Studio shell, a shared UI part, the e2e harness, the seed) is "broad": the
//    core specs run, and the whole suite stays with the run by hand every one or two days.
//  - Postgres: the gates on Postgres too, when a store, a migration, the configuration or SQL in server code changed,
//    with the e2e specs of the server code whose SQL changed.
//  - docker: says when `docker build .` is needed (the Dockerfile, the build context, dependencies, the Studio config).
//
// The base: --since <ref>; otherwise the commit where `gates.sh --auto` last passed in this checkout (when it is an
// ancestor of HEAD), else the branch's fork point from main, else the latest release tag. Uncommitted and untracked
// files always count.
//
// Usage: node scripts/gates-plan.mjs [--since <ref>] [--shell | --json]
//   (default: the plan as text; --shell: the text on stderr and PLAN_* variables on stdout, for scripts/gates.sh)
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Repo, ROOT, HOLDS_SQL, VERSION_STAMPED } from './gates-deps.mjs'
import { readMap, MAP_FILE } from './e2e-map.mjs'

/** Specs that cover the main flows; they run for a broad change. */
export const CORE_SPECS = ['smoke', 'navigation', 'document-list', 'editor-header', 'content-screens', 'state-screens']
/** A Studio file more specs than this share (or half the recorded ones) is broad. */
const BROAD_SPECS = 25
/** More route files than this at the nearest distance: the module is core server code (broad). */
const BROAD_ROUTES = 6
/** An area name that matches more specs than this says nothing. */
const TOKEN_SPECS = 12
const GENERIC = new Set(['lib', 'libs', 'components', 'component', 'ui', 'server', 'routes', 'route', 'shared', 'utils', 'util', 'fields', 'app', 'hooks', 'screens', 'cli', 'index', 'types', 'store', 'config', 'core', 'common', 'src', 'admin', 'test', 'tests', 'scripts', 'support', 'main', 'seed', 'page', 'pages', 'view', 'views', 'list', 'item', 'items', 'data', 'api', 'http', 'v1', 'p', 'auth', 'ai', 'docs'])
/** The e2e harness: every spec depends on it. */
const HARNESS = /^(?:e2e\/(?:support\/|playwright\.config\.ts|global-(?:setup|teardown)\.ts|package(?:-lock)?\.json)|scripts\/serve-seeded\.ts)/
const SEED = /^(?:src\/cli\/seed(?:\.ts|\/)|test\/demo-seed)/
const ROUTE = /^src\/server\/routes\/[^/]+\.ts$/
const SERVER_CODE = /^(?:src|plugins|sdk)\/.*\.(?:[cm]?[jt]sx?)$/
const ENGINE = /^(?:src\/store\/|src\/config\.ts$|test\/engines\.ts$|test\/[^/]+\.postgres\.test\.ts$|scripts\/(?:throwaway|test)-postgres\.mjs$)/
const DOCKER = /^(?:Dockerfile|\.dockerignore|docker-compose\.yml|package-lock\.json|admin\/package-lock\.json|plugins\/og\/package-lock\.json|admin\/vite\.config\.ts|scripts\/pack\.mjs)$/

const git = (...a) => { try { return execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 }).trim() } catch { return null } }
const GATES_CACHE = process.env.SEPARE_GATES_CACHE_DIR || '/tmp/separe-gates-cache'
/** Where scripts/gates.sh --auto notes the commit it last passed on, per checkout. */
export const greenFile = (root = ROOT) => join(GATES_CACHE, 'auto-green', createHash('sha1').update(root).digest('hex').slice(0, 16))

/** The base commit and why. */
export function resolveBase(since) {
  if (since) { const c = git('rev-parse', '--verify', `${since}^{commit}`); if (!c) throw new Error(`--since ${since}: not a commit`); return { ref: c, why: since } }
  const forkPoint = git('rev-parse', '--abbrev-ref', 'HEAD') === 'main' ? null : git('merge-base', 'HEAD', 'main')
  let green = null
  try { green = readFileSync(greenFile(), 'utf8').trim() } catch { /* never passed here */ }
  if (green && git('merge-base', '--is-ancestor', green, 'HEAD') !== null && (!forkPoint || git('merge-base', '--is-ancestor', forkPoint, green) !== null)) return { ref: green, why: `the last passing --auto run here (${green.slice(0, 9)})` }
  if (forkPoint) return { ref: forkPoint, why: `the fork point from main (${forkPoint.slice(0, 9)})` }
  const tag = git('describe', '--tags', '--abbrev=0', '--match', 'v*')
  return { ref: git('rev-parse', `${tag}^{commit}`), why: `the latest release tag (${tag})` }
}

/**
 * Files changed since `base`: committed, staged, unstaged and untracked. A version-stamped file (package.json, the
 * lockfiles) whose only change is the version is left out: a release bump changes nothing to test.
 */
export function changedFiles(base) {
  const out = new Set()
  for (const l of (git('diff', '--name-only', base) ?? '').split('\n')) if (l) out.add(l)
  for (const l of (git('ls-files', '--others', '--exclude-standard') ?? '').split('\n')) if (l) out.add(l)
  const versions = [baseVersion(base), JSON.parse(readText('package.json') || '{}').version].filter(Boolean)
  const strip = (t) => versions.reduce((acc, v) => acc.split(v).join('<version>'), t)
  for (const f of VERSION_STAMPED) if (out.has(f) && strip(git('show', `${base}:${f}`) ?? '').trim() === strip(readText(f)).trim()) out.delete(f)
  return [...out].sort()
}
const baseVersion = (base) => { try { return JSON.parse(git('show', `${base}:package.json`) ?? '{}').version } catch { return null } }

/** Did SQL change in this file since `base`? Added or removed lines that hold SQL. */
function sqlChanged(base, f) {
  const d = git('diff', '-U0', base, '--', f)
  if (d === null) return true
  if (!d) return HOLDS_SQL.test(readText(f)) // untracked: all of it is new
  return d.split('\n').some((l) => /^[+-](?![+-])/.test(l) && HOLDS_SQL.test(l))
}
const readText = (f) => { try { return readFileSync(join(ROOT, f), 'utf8') } catch { return '' } }

/** Route patterns a route file registers, as regular expressions over recorded request paths. */
function routePatterns(repo, routeFile) {
  const out = []
  for (const m of repo.source(routeFile).matchAll(/\.(?:get|post|put|patch|delete|all|route|on)\(\s*(['"`])(\/[^'"`$]*)\1/g)) {
    const path = m[2]
    const literal = path.split('/').filter((s) => s && !s.startsWith(':') && s !== '*')
    if (!literal.length) continue
    const body = path.split('/').map((s) => (s.startsWith(':') ? '[^/]+' : s === '*' ? '.*' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/')
    out.push(new RegExp(`${path.startsWith('/v1/') || path.startsWith('/p/') ? '^' : ''}${body}(?:/.*)?$`))
  }
  return out
}

/** The area words of a path: its folder under src/, admin/src/components/, plugins/, and its own name. */
export function areaTokens(f) {
  const parts = f.split('/'), out = new Set()
  const add = (t) => { t = t.replace(/\.[^.]+$/, '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase(); if (t.length >= 4 && !GENERIC.has(t)) out.add(t) }
  if (parts[0] === 'src' && parts.length > 2) add(parts[1])
  if (parts[0] === 'plugins' && parts.length > 2) add(parts[1])
  if (parts[0] === 'admin' && parts[1] === 'src' && parts[2] === 'components' && parts.length > 4) add(parts[3])
  if (/^src\/server\/routes\//.test(f) || /^src\/cli\/seed\//.test(f) || /^admin\/src\/(?:lib|screens)\//.test(f)) add(parts[parts.length - 1])
  return [...out]
}

/** Specs a word names: a spec name with the word as a whole part (`inbox` → review-inbox, `sharing` → document-sharing). */
function specsNamed(specs, token) {
  const sing = token.replace(/s$/, '')
  return specs.filter((s) => { const p = `-${s}-`; return p.includes(`-${token}-`) || p.includes(`-${sing}-`) || p.includes(`-${sing}s-`) })
}

/**
 * The plan for a list of changed files. Pure apart from reading sources through `repo`; `map` is the usage map,
 * `specs` the spec names, `sqlOf(f)` whether SQL changed in a server file.
 */
export function planFor({ changed, repo, map, specs, sqlOf = () => true }) {
  const e2e = new Map(), pgE2e = new Map(), broad = [], pg = [], docker = [], notes = []
  const add = (into, spec, why) => { if (!specs.includes(spec)) return; if (!into.has(spec)) into.set(spec, []); const r = into.get(spec); if (r.length < 3 && !r.includes(why)) r.push(why) }
  const mapped = Object.keys(map.specs).filter((s) => specs.includes(s))
  const studio = new Set(repo.studioInputs())
  const usersOf = (f) => mapped.filter((s) => map.specs[s].files?.includes(f))
  const broadAt = Math.max(BROAD_SPECS, Math.ceil(mapped.length / 2))
  // Server: the route files nearest to a module through runtime imports.
  let rev = null
  const nearestRoutes = (f) => {
    if (ROUTE.test(f)) return [f]
    if (!rev) {
      rev = new Map()
      for (const g of repo.files) if (SERVER_CODE.test(g)) for (const h of repo.runtimeEdges(g)) { if (!rev.has(h)) rev.set(h, new Set()); rev.get(h).add(g) }
    }
    let frontier = [f]
    const seen = new Set(frontier)
    for (let d = 1; d <= 4 && frontier.length; d++) {
      const next = [], hits = []
      for (const x of frontier) for (const y of rev.get(x) ?? []) { if (seen.has(y)) continue; seen.add(y); (ROUTE.test(y) ? hits : next).push(y) }
      if (hits.length) return hits
      frontier = next
    }
    return []
  }
  const patternsMemo = new Map()
  const specsOfRoutes = (routes) => {
    const pats = routes.flatMap((r) => { if (!patternsMemo.has(r)) patternsMemo.set(r, routePatterns(repo, r)); return patternsMemo.get(r) })
    return pats.length ? mapped.filter((s) => (map.specs[s].api ?? []).some((a) => pats.some((p) => p.test(a)))) : []
  }

  for (const f of changed) {
    const spec = f.match(/^e2e\/tests\/(.+)\.spec\.ts$/)
    if (spec) { add(e2e, spec[1], 'the spec changed'); continue }
    if (HARNESS.test(f)) { broad.push({ file: f, why: 'the e2e harness' }); continue }
    if (DOCKER.test(f)) docker.push(f)
    if (ENGINE.test(f)) pg.push({ file: f, why: f.includes('/migrations/') ? 'a migration' : 'a store or the engine setup' })
    let sqlFile = false
    if (SERVER_CODE.test(f) && !ENGINE.test(f) && !f.startsWith('admin/') && HOLDS_SQL.test(readTextOf(repo, f) || '') && sqlOf(f)) { pg.push({ file: f, why: 'SQL in server code changed' }); sqlFile = true }
    if (SEED.test(f)) broad.push({ file: f, why: 'the demo seed every spec starts from' })
    let known = false // the map or the routes said which specs use this file
    // The Studio: the specs whose pages ran this file.
    if (studio.has(f) || f.startsWith('admin/src/')) {
      const users = usersOf(f)
      if (users.length) known = true
      if (users.length > broadAt) broad.push({ file: f, why: `${users.length} of ${mapped.length} recorded specs run it` })
      else for (const s of users) add(e2e, s, `runs ${f}`)
    }
    // Server code: the specs that call the routes nearest to it.
    if (SERVER_CODE.test(f) && !f.startsWith('sdk/') && !ENGINE.test(f) && !SEED.test(f)) {
      const routes = nearestRoutes(f)
      if (routes.length > BROAD_ROUTES) { broad.push({ file: f, why: `${routes.length} route files use it` }); known = true }
      else if (routes.length) {
        const users = specsOfRoutes(routes)
        if (users.length) known = true
        if (users.length > broadAt) broad.push({ file: f, why: `${users.length} recorded specs call ${routes.map((r) => r.split('/').pop()).join(', ')}` })
        else for (const s of users) { add(e2e, s, `calls ${routes.map((r) => r.split('/').pop()).join(', ')} (${f})`); if (sqlFile) add(pgE2e, s, `SQL in ${f}`) }
      }
    }
    // Area names: for a file the map knows nothing about (new, or no spec recorded yet), and for specs without a record.
    if (/^(?:src|admin\/src|plugins)\//.test(f)) {
      for (const t of areaTokens(f)) {
        const named = specsNamed(specs, t).filter((s) => !known || !map.specs[s])
        if (!named.length || named.length > TOKEN_SPECS) continue
        for (const s of named) { add(e2e, s, `named after ${t} (${f})`); if (sqlFile) add(pgE2e, s, `SQL in ${f}`) }
      }
    }
  }
  if (broad.length) for (const s of CORE_SPECS) add(e2e, s, 'core spec (broad change)')
  if (pg.some((p) => ENGINE.test(p.file)) && broad.length) for (const s of CORE_SPECS) add(pgE2e, s, 'core spec (store or broad change)')
  if (pg.length && !pgE2e.size && e2e.size) notes.push('Postgres: no spec calls the changed SQL directly; the unit tests on Postgres cover it')
  const unmapped = specs.filter((s) => !map.specs[s])
  if (unmapped.length) notes.push(`${unmapped.length} of ${specs.length} specs have no usage record yet (${MAP_FILE}); the full e2e run records them`)
  return { e2e, pgE2e, broad, pg, docker, notes }
}
const readTextOf = (repo, f) => repo.source(f)

export function allSpecs(root = ROOT) {
  try { return readdirSync(join(root, 'e2e', 'tests')).filter((f) => f.endsWith('.spec.ts')).map((f) => f.slice(0, -8)).sort() } catch { return [] }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const since = args.includes('--since') ? args[args.indexOf('--since') + 1] : null
  const mode = args.includes('--shell') ? 'shell' : args.includes('--json') ? 'json' : 'text'
  let base
  try { base = resolveBase(since) } catch (e) { console.error(`gates plan: ${e.message}`); process.exit(2) }
  const changed = changedFiles(base.ref)
  const repo = new Repo()
  const map = readMap()
  const plan = planFor({ changed, repo, map, specs: allSpecs(), sqlOf: (f) => sqlChanged(base.ref, f) })
  const list = (m) => [...m.keys()].sort()
  if (mode === 'json') {
    console.log(JSON.stringify({ base, changed, e2e: Object.fromEntries(plan.e2e), pgE2e: Object.fromEntries(plan.pgE2e), postgres: plan.pg, broad: plan.broad, docker: plan.docker, notes: plan.notes, map: { file: MAP_FILE, updated: map.updated } }, null, 2))
    process.exit(0)
  }
  const say = mode === 'shell' ? (s) => console.error(s) : (s) => console.log(s)
  say(`plan: ${changed.length} file(s) changed since ${base.why}`)
  say(`  unit tests, typechecks, builds, docs: scripts/gates.sh (each skips what passed on the same inputs)`)
  say(`  e2e: ${plan.e2e.size ? `${plan.e2e.size} spec(s)` : 'none'}`)
  for (const s of list(plan.e2e)) say(`    ${s}: ${plan.e2e.get(s).join('; ')}`)
  say(`  postgres: ${plan.pg.length ? `yes (${[...new Set(plan.pg.map((p) => `${p.file}: ${p.why}`))].slice(0, 4).join('; ')}${plan.pg.length > 4 ? ` and ${plan.pg.length - 4} more` : ''})` : 'no'}`)
  if (plan.pg.length) say(`  e2e on postgres: ${plan.pgE2e.size ? list(plan.pgE2e).join(' ') : 'none'}`)
  if (plan.broad.length) say(`  broad: ${plan.broad.slice(0, 5).map((b) => `${b.file} (${b.why})`).join('; ')}${plan.broad.length > 5 ? ` and ${plan.broad.length - 5} more` : ''}: the core specs run; the whole suite is the run by hand`)
  say(`  docker build: ${plan.docker.length ? `needed (${plan.docker.join(', ')}): run \`docker build .\`` : 'not needed'}`)
  for (const n of plan.notes) say(`  note: ${n}`)
  if (!existsSync(MAP_FILE)) say('  note: no e2e usage map yet: specs come from names only until an e2e run records them (the full run records all)')
  if (mode === 'shell') {
    console.log(`PLAN_E2E='${list(plan.e2e).join(' ')}'`)
    console.log(`PLAN_PG=${plan.pg.length ? 1 : 0}`)
    console.log(`PLAN_PG_E2E='${list(plan.pgE2e).join(' ')}'`)
    console.log(`PLAN_DOCKER=${plan.docker.length ? 1 : 0}`)
    console.log(`PLAN_GREEN='${greenFile()}'`)
  }
}
