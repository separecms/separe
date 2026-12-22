#!/usr/bin/env node
// Docs coverage gate: every public surface of the server has documentation. No dependencies.
// Usage: node scripts/check-docs-coverage.mjs [--verbose]. Exit code 1 lists every gap.
//
// Checks
//   errors   every SepareError code thrown in src/ or sdk/cli/ appears in backticks in docs/reference/ (and its sub-folders)
//   env      every SEPARE_* variable read in src/ or sdk/ and every variable of the ENV table (src/config.ts) is in
//            docs/reference/configuration.md; its generated list is current (scripts/env-reference.mjs); and the page
//            names no SEPARE_* variable that nothing reads
//   mcp      every MCP tool the server registers (its runtime catalog) is in docs/reference/mcp-tools.md or a page of
//            docs/reference/mcp-tools/
//   routes   every HTTP route the server registers (its runtime route table) has its path in docs/reference/http-api.md
//            or a page of docs/reference/http-api/
//   cli      every CLI command and subcommand (sdk/cli/commands.ts) is in docs/reference/cli.md or a page of
//            docs/reference/cli/
//   studio   every Studio tool id (admin/src/lib/nav.ts) has a TOOL_HELP page (admin/src/lib/docs.ts) and the page exists
//   guides   every page under docs/getting-started, guides (and sub-folders), self-hosting, extending and reference is linked from docs/README.md
//   notes    no temporary *-notes.md files under docs/guides
//
// The parsers are exported for test/docs-coverage.test.ts.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, resolve, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = resolve(import.meta.dirname, '..')

// ------------------------------------------------------------------------------------------------ allowlists
// Keep these tiny and justified. Each entry says why the item needs no user documentation.

const ALLOW = {
  errors: new Set([]),
  env: new Set([
    'SEPARE_ACTIONS', // not an env var: the constant listing the separe.action.* types (src/releases/actions.ts)
  ]),
  mcp: new Set([]),
  routes: new Set([]),
  cli: new Set([
  ]),
}

// ------------------------------------------------------------------------------------------------ helpers

/** Every file under `dir` (relative to ROOT) with one of the extensions. */
export function filesUnder(dir, exts = ['.ts', '.tsx', '.mjs', '.js']) {
  const out = []
  const walk = (d) => {
    if (!existsSync(join(ROOT, d))) return
    for (const e of readdirSync(join(ROOT, d), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist') continue
      const rel = join(d, e.name)
      if (e.isDirectory()) walk(rel)
      else if (exts.some((x) => e.name.endsWith(x)) && !e.name.endsWith('.d.ts')) out.push(rel)
    }
  }
  walk(dir)
  return out.sort()
}
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')

/**
 * Remove comments and blank out regular-expression literals (their quotes would confuse the string scanner),
 * keeping string and template literals intact. Good enough for this codebase's sources; not a full JS lexer.
 */
export function stripComments(src) {
  let out = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c
      let j = i + 1
      while (j < src.length && src[j] !== q) { if (src[j] === '\\') j++; j++ }
      out += src.slice(i, j + 1)
      i = j
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++
      out += '\n'
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      const body = src.slice(i, end < 0 ? src.length : end + 2)
      out += body.replace(/[^\n]/g, ' ')
      i = end < 0 ? src.length : end + 1
    } else if (c === '/' && /(^|[(,=:[!&|?{};+\n]|\breturn|\btest)\s*$/.test(out.slice(-12))) {
      // a regex literal: skip to the closing slash (outside a character class), then its flags
      let j = i + 1
      let cls = false
      while (j < src.length && src[j] !== '\n' && (cls || src[j] !== '/')) {
        if (src[j] === '\\') j++
        else if (src[j] === '[') cls = true
        else if (src[j] === ']') cls = false
        j++
      }
      if (src[j] !== '/') { out += c; continue } // not a regex after all (division at a line end)
      while (/[a-z]/.test(src[j + 1] ?? '')) j++
      out += '/' + ' '.repeat(Math.max(0, j - i - 1)) + '/'
      i = j
    } else out += c
  }
  return out
}

/** Split the arguments of a call that starts at `open` (index of "("). Respects nesting and string literals. */
export function callArgs(src, open) {
  const args = []
  let depth = 0
  let start = open + 1
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '"' || c === "'" || c === '`') {
      const q = c
      i++
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++ }
      continue
    }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      depth--
      if (depth === 0) { args.push(src.slice(start, i).trim()); return args }
    } else if (c === ',' && depth === 1) { args.push(src.slice(start, i).trim()); start = i + 1 }
  }
  return args
}

const CODE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/
/**
 * snake_case string literals an expression can evaluate to ('a', cond ? 'b' : 'c', x ?? 'd'). Literals compared with
 * ===, !==, == or != are conditions, not results, and are left out.
 */
export function codeLiterals(expr) {
  const e = expr ?? ''
  return [...e.matchAll(/'([^'\\]*)'|"([^"\\]*)"/g)]
    .filter((m) => !/[=!]==?\s*$/.test(e.slice(0, m.index)) && !/^\s*[=!]==?/.test(e.slice(m.index + m[0].length)))
    .map((m) => m[1] ?? m[2]).filter((s) => CODE.test(s))
}

// ------------------------------------------------------------------------------------------------ error codes

/**
 * Helpers that build a SepareError from a code parameter, e.g. `const fail = (status, code, msg) => new SepareError(status, code, msg)`
 * or `export const conflict = (code, message) => new SepareError(409, code, message)`. Returns { name, index, exported }.
 */
export function errorHelpers(src) {
  const out = []
  const re = /(export\s+)?(?:const\s+(\w+)\s*=\s*\(([^)]*)\)\s*(?::[^=]*)?=>|function\s+(\w+)\s*\(([^)]*)\)[^{]*\{\s*return)\s*new SepareError\(/g
  for (const m of src.matchAll(re)) {
    const name = m[2] ?? m[4]
    const params = (m[3] ?? m[5]).split(',').map((p) => p.trim().replace(/[?:=].*$/, '').trim())
    const args = callArgs(src, m.index + m[0].length - 1)
    const idx = params.indexOf(args[1])
    if (idx >= 0) out.push({ name, index: idx, exported: !!m[1] })
  }
  return out
}

/**
 * Error codes a source file throws: `new SepareError(status, 'code' | cond ? 'a' : 'b' | x ?? 'c', …)`, calls of the
 * given helpers, `new QueryError(msg, pos, 'code')`, `new OAuthError(status, 'code', …)` and literal envelopes
 * `error: { code: '…' }`.
 */
export function errorCodesIn(rawSrc, helpers = []) {
  const src = stripComments(rawSrc)
  const codes = new Set()
  for (const m of src.matchAll(/new (SepareError|OAuthError)\(/g)) {
    const args = callArgs(src, m.index + m[0].length - 1)
    for (const c of codeLiterals(args[1])) codes.add(c)
  }
  for (const m of src.matchAll(/new QueryError\(/g)) {
    const args = callArgs(src, m.index + m[0].length - 1)
    if (args.length >= 3) for (const c of codeLiterals(args[2])) codes.add(c)
  }
  for (const h of helpers) {
    for (const m of src.matchAll(new RegExp(`(?<![\\w.])${h.name}\\(`, 'g'))) {
      const before = src.slice(Math.max(0, m.index - 40), m.index)
      if (/(const|function)\s+$/.test(before)) continue // the definition itself
      const args = callArgs(src, m.index + m[0].length - 1)
      for (const c of codeLiterals(args[h.index])) codes.add(c)
    }
  }
  for (const m of src.matchAll(/\berror:\s*\{\s*code:\s*'([a-z][a-z0-9_]*)'/g)) codes.add(m[1])
  return codes
}

/** MCP policy decisions ({ ok: false, code }) become 403 errors in src/mcp/server.ts. */
function policyCodes(src) {
  return new Set([...src.matchAll(/ok:\s*false,\s*code:\s*'([a-z][a-z0-9_]*)'/g)].map((m) => m[1]))
}

function sourceErrorCodes() {
  const files = [...filesUnder('src'), ...filesUnder('sdk/cli')] // sdk/cli: the CLI modules the server shares with the client
  const texts = new Map(files.map((f) => [f, read(f)]))
  const helpersByFile = new Map(files.map((f) => [f, errorHelpers(stripComments(texts.get(f)))]))
  const exported = [...helpersByFile.values()].flat().filter((h) => h.exported)
  /** code → files that throw it */
  const where = new Map()
  for (const f of files) {
    const local = helpersByFile.get(f).filter((h) => !h.exported)
    const codes = errorCodesIn(texts.get(f), [...local, ...exported])
    if (f === 'src/mcp/policy.ts') for (const c of policyCodes(texts.get(f))) codes.add(c)
    for (const c of codes) where.set(c, [...(where.get(c) ?? []), f])
  }
  return where
}

/** Every `code` in backticks in a set of Markdown files. */
export function backtickedTokens(md) {
  const out = new Set()
  for (const m of md.matchAll(/`([^`\n]+)`/g)) for (const t of m[1].split(/[^\w.*-]+/)) if (t) out.add(t)
  return out
}

// ------------------------------------------------------------------------------------------------ env vars

/** SEPARE_* variables a source reads: process.env.X, env.X, e.X, env['X'], and quoted names passed to helpers. */
export function envVarsIn(rawSrc) {
  const src = stripComments(rawSrc)
  return new Set([...src.matchAll(/(?:\.|\[\s*['"`]|['"`])(SEPARE_[A-Z0-9_]*[A-Z0-9])\b/g)].map((m) => m[1]))
}

// ------------------------------------------------------------------------------------------------ MCP tools

/** Tool names: objects with `name: 'x'` that also carry a description, title or inputSchema. */
export function mcpToolsIn(rawSrc) {
  const src = stripComments(rawSrc)
  const out = new Set()
  for (const m of src.matchAll(/\bname:\s*'([a-z][a-z0-9_]*)'/g)) {
    const after = src.slice(m.index, m.index + 400)
    const before = src.slice(Math.max(0, m.index - 30), m.index)
    if (/serverInfo\s*=\s*\{\s*$/.test(before)) continue
    if (/\b(description|inputSchema|title):/.test(after)) out.add(m[1])
  }
  // local factories whose first parameter is the tool name: const t = (name: string, title: string, …) => ({ name, … })
  for (const f of src.matchAll(/(?:const|function)\s+(\w+)\s*=?\s*\(\s*name\b[^)]*\)/g)) {
    for (const m of src.matchAll(new RegExp(`(?<![\\w.])${f[1]}\\(\\s*'([a-z][a-z0-9_]*)'`, 'g'))) out.add(m[1])
  }
  return out
}

// ------------------------------------------------------------------------------------------------ routes

/**
 * Routes a server source registers: `<router>.<method>('/path' | `${CONST}/path`)`, where the router is `http` or a scope
 * of it (`const p = http.scope({ base: '/prefix' })`, src/server/route-facts.ts). Unresolvable template parts become a parameter segment.
 */
export function routesIn(rawSrc) {
  const src = stripComments(rawSrc)
  const consts = new Map()
  for (const m of src.matchAll(/const\s+(\w+)\s*=\s*(['`])([^'`$]*)\2/g)) consts.set(m[1], m[3])
  const resolveTpl = (s) => s.replace(/\$\{\s*(\w+)\s*\}/g, (_, n) => consts.has(n) ? consts.get(n) : ':param').replace(/\$\{[^}]*\}/g, ':param')
  const scopes = new Map([['http', '']])
  for (const m of src.matchAll(/\bconst\s+(\w+)\s*=[^=\n]*?\bhttp\.scope\(\{([^}]*)\}/g)) scopes.set(m[1], resolveTpl(/\bbase:\s*(['`])([^'`]+)\1/.exec(m[2])?.[2] ?? ''))
  const out = []
  const add = (router, method, raw) => {
    if (!raw.startsWith('/') && !raw.startsWith('${')) return
    if (!scopes.has(router)) return
    const path = scopes.get(router) + resolveTpl(raw)
    out.push({ method, path: path.replace(/\/$/, '') || '/' })
  }
  for (const m of src.matchAll(/\b(\w+)\.(get|post|put|patch|delete|all)\(\s*(['`])([^'`]+)\3/g)) add(m[1], m[2].toUpperCase(), m[4])
  // router.on(['GET', 'HEAD'], '/path', …)
  for (const m of src.matchAll(/\b(\w+)\.on\(\s*\[([^\]]*)\]\s*,\s*(['`])([^'`]+)\3/g)) add(m[1], codeLiteralsAny(m[2]).join(','), m[4])
  // for (const path of ['/a', '/b']) { http.get(path, …) }
  for (const m of src.matchAll(/for \(const (\w+) of \[([^\]]*)\]\)/g)) {
    const body = src.slice(m.index + m[0].length, m.index + m[0].length + 400)
    for (const c of body.matchAll(new RegExp(`\\b(\\w+)\\.(get|post|put|patch|delete|all)\\(\\s*${m[1]}\\s*,`, 'g'))) {
      for (const p of codeLiteralsAny(m[2])) add(c[1], c[2].toUpperCase(), p)
    }
  }
  return out
}
const codeLiteralsAny = (expr) => [...expr.matchAll(/'([^']*)'|"([^"]*)"/g)].map((m) => m[1] ?? m[2])

/** Expand `{a,b}` alternatives and `[/optional]` parts in a documented path. */
export function expandBraces(p) {
  const opt = /\[(\/[^[\]]*)\]/.exec(p)
  if (opt) return [p.slice(0, opt.index) + p.slice(opt.index + opt[0].length), p.slice(0, opt.index) + opt[1] + p.slice(opt.index + opt[0].length)].flatMap(expandBraces)
  const m = /\{([^{}]*,[^{}]*)\}/.exec(p)
  if (!m) return [p]
  return m[1].split(',').flatMap((alt) => expandBraces(p.slice(0, m.index) + alt.trim() + p.slice(m.index + m[0].length)))
}

/**
 * Path patterns documented in Markdown: backticked tokens that start with "/" or "…/", optionally after a method
 * (`GET /v1/x`). Query strings are dropped.
 */
export function documentedPaths(md) {
  const out = []
  for (const m of md.matchAll(/`(?:(?:GET|POST|PUT|PATCH|DELETE|HEAD)(?:,\s*[A-Z]+)*\s+)?((?:\/|…\/|\.\.\.\/)[^`\s]*)`/g)) {
    for (const p of expandBraces(m[1].replace(/[?#].*$/, ''))) out.push(p.replace(/^\.\.\.\//, '…/').replace(/\/$/, '') || '/')
  }
  return out
}

const segs = (p) => p.split('/').filter(Boolean)
const isParam = (s) => s.startsWith(':') || /^<.*>$/.test(s) || s === '*'
/**
 * True when a documented pattern covers a route. A route parameter matches any documented segment; a documented
 * parameter matches only a route parameter. "…/x/y" matches routes that end in x/y; a trailing "/*" or "/…" covers
 * everything below its prefix.
 */
export function pathCovers(doc, route) {
  const r = segs(route.replace(/\{[^}]*\}/g, ''))
  let d = segs(doc)
  const suffix = d[0] === '…'
  if (suffix) d = d.slice(1)
  const prefix = d.length && (d.at(-1) === '*' || d.at(-1) === '…')
  if (prefix) d = d.slice(0, -1)
  const eq = (ds, rs) => rs.startsWith(':') ? true : rs === '*' ? ds === '*' || /^<.*>$/.test(ds) : isParam(ds) ? false : ds === rs
  if (suffix) {
    if (d.length > r.length) return false
    const off = r.length - d.length
    // "…/x" stands for a route named nearby: its segments must match exactly (parameters only parameters)
    return d.every((s, i) => isParam(s) ? isParam(r[off + i]) : s === r[off + i])
  }
  if (prefix ? r.length < d.length : r.length !== d.length) return false
  return d.every((s, i) => eq(s, r[i]))
}

/**
 * What the server really exposes, read from a running app on an empty temporary data directory: the Hono route table
 * (middleware, OPTIONS preflights and HEAD twins left out) and the MCP tool catalog of an owner in a fresh project
 * (with an LLM provider configured, so run_agent_action is listed), joined with the statically found tools, since some only
 * appear when the schema has forms or taxonomies. Static parsing alone would miss routes and tools registered through
 * loops and computed names. File names come from the static parsers where they find the item.
 */
export async function runtimeSurface() {
  const routeFiles = [...filesUnder('src/server/routes'), 'src/server/http.ts']
  const routeFile = new Map(routeFiles.flatMap((f) => routesIn(read(f)).flatMap((r) => r.method.split(',').map((m) => [`${m} ${r.path}`, f]))))
  const toolFiles = [...filesUnder('src/mcp/tools'), 'src/mcp/server.ts']
  const toolFile = new Map(toolFiles.flatMap((f) => [...mcpToolsIn(read(f))].map((t) => [t, f])))
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'separe-docs-coverage-'))
  const log = console.log, warn = console.warn
  console.log = console.warn = () => {} // the app announces generated keys and defaults
  try {
    const { loadConfig } = await import('../src/config.ts')
    const { App } = await import('../src/server/context.ts')
    const { createHttpApp } = await import('../src/server/http.ts')
    const { catalogFor } = await import('../src/mcp/server.ts')
    const { resolveAccess } = await import('../src/auth/permissions.ts')
    const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://docs-coverage.test' }))
    // run_agent_action is listed only with an LLM: a provider that is never called.
    ;(await import('../src/agent/index.ts')).agents(app).setProvider({ name: 'docs-coverage', model: 'none', complete: async () => { throw new Error('not called') } })
    const seen = new Set()
    const routes = []
    for (const r of createHttpApp(app).routes) {
      if (r.method === 'OPTIONS' || r.method === 'HEAD' || (r.method === 'ALL' && !r.path.startsWith('/plugins/'))) continue
      const path = r.path.replace(/\/$/, '') || '/'
      const key = `${r.method} ${path}`
      if (seen.has(key)) continue
      seen.add(key)
      routes.push({ method: r.method, path, file: routeFile.get(key) ?? 'src/server' })
    }
    const owner = app.admin.createUser({ email: 'owner@docs-coverage.test', isInstanceAdmin: true })
    const project = app.admin.createProject({ name: 'Docs coverage', ownerId: owner.id })
    const access = resolveAccess({ kind: 'user', user: owner }, project.id, () => undefined)
    // Union with the static list: some tools only appear when the schema has forms or taxonomies.
    const names = new Set([...catalogFor(app, project, access).map((t) => t.name), ...toolFile.keys()])
    const tools = [...names].map((name) => ({ name, file: toolFile.get(name) ?? 'src/mcp' }))
    return { routes, tools }
  } finally {
    console.log = log; console.warn = warn
    rmSync(dir, { recursive: true, force: true })
  }
}

// ------------------------------------------------------------------------------------------------ CLI

/** True when the CLI reference mentions `separe <command>` or `separe-server <command>` (and the subcommand, also in "a|b|c" form). */
export function cliDocumented(md, command, sub) {
  const esc = (s) => s.replace(/[-]/g, '\\-')
  if (!sub) return new RegExp(`\\bsepare(?:-server)? ${esc(command)}(?![\\w-])`).test(md)
  return new RegExp(`\\bsepare(?:-server)? ${esc(command)} (?:\\[?[\\w-]+\\]?\\|)*\\[?${esc(sub)}\\]?(?![\\w-])`).test(md) ||
    new RegExp(`\\bsepare(?:-server)? ${esc(command)} (?:[\\w-]+ \\| )*${esc(sub)}(?![\\w-])`).test(md)
}

// ------------------------------------------------------------------------------------------------ Studio

/** Sidebar ids: `PROJECT_NAV` in admin/src/lib/nav.ts (0.12), or a `NAV` list as ProjectLayout.tsx had before. */
export function navIds(src) {
  // 0.17: the tools are PRIMARY_NAV, DEVELOPER_NAV (arrays) and DASHBOARD_NAV (one item); 2026-11-16: PROJECT_NAV (one
  // array, each item with its section) and DASHBOARD_NAV; 0.12: PROJECT_NAV (groups); before, NAV.
  const lists = ['const PRIMARY_NAV', 'const DEVELOPER_NAV', 'const PROJECT_NAV'].map((k) => src.indexOf(k)).filter((i) => i >= 0)
  if (lists.length) {
    const ids = lists.flatMap((start) => [...src.slice(start, src.indexOf('\n]', start)).matchAll(/\bid:\s*'([^']*)'/g)].map((m) => m[1]))
    const one = src.indexOf('const DASHBOARD_NAV')
    if (one >= 0) { const m = /\bid:\s*'([^']*)'/.exec(src.slice(one, src.indexOf('\n', one))); if (m) ids.push(m[1]) }
    return ids
  }
  const start = src.indexOf('const NAV')
  if (start < 0) return []
  const end = src.indexOf('\n]', start)
  return [...src.slice(start, end).matchAll(/\bid:\s*'([^']*)'/g)].map((m) => m[1])
}
/** TOOL_HELP entries in admin/src/lib/docs.ts. */
export function toolHelp(src) {
  const start = src.indexOf('TOOL_HELP')
  const body = src.slice(start, src.indexOf('\n}', start))
  return new Map([...body.matchAll(/^\s*(?:'([^']*)'|(\w+)):\s*'([^']+)'/gm)].map((m) => [m[1] ?? m[2], m[3]]))
}

/** A reference page split into an index and one page per area (TES-632): the index and the pages of its folder. */
export function splitPage(file) {
  return [file, ...filesUnder(file.replace(/\.md$/, ''), ['.md']).sort()].map((f) => read(f)).join('\n')
}

// ------------------------------------------------------------------------------------------------ main

async function main() {
  const verbose = process.argv.includes('--verbose')
  const gaps = []
  const gap = (check, item, where) => gaps.push({ check, item, where })
  const refTokens = backtickedTokens(filesUnder('docs/reference', ['.md']).map((f) => read(f)).join('\n'))
  const counts = {}

  // errors
  const codes = sourceErrorCodes()
  counts.errors = codes.size
  for (const [code, files] of [...codes].sort(([a], [b]) => a.localeCompare(b))) {
    if (refTokens.has(code) || ALLOW.errors.has(code)) continue
    gap('errors', code, files.join(', '))
  }

  // env
  const envSources = [...filesUnder('src'), ...filesUnder('sdk')]
  const vars = new Map()
  for (const f of envSources) for (const v of envVarsIn(read(f))) vars.set(v, [...(vars.get(v) ?? []), f])
  counts.env = vars.size
  const { ENV, OTHER_ENV } = await import('../src/config.ts')
  const { ENV_PAGE, withEnvReference } = await import('./env-reference.mjs')
  const page = read(ENV_PAGE)
  const config = backtickedTokens(page)
  // 1. Every name a source reads is documented (test and benchmark hooks of the table are exempt).
  for (const [v, files] of [...vars].sort()) {
    if (config.has(v) || ALLOW.env.has(v) || ENV[v]?.internal) continue
    gap('env', v, files.join(', '))
  }
  // 2. Every variable of the table is documented, by the list generated from it.
  for (const [v, def] of Object.entries(ENV)) if (!def.internal && !config.has(v) && !vars.has(v)) gap('env', v, 'src/config.ts')
  if (withEnvReference(page, ENV) !== page) gap('env', 'the generated variable list is out of date', `${ENV_PAGE}: run node --disable-warning=ExperimentalWarning scripts/env-reference.mjs`)
  // 3. The page names no SEPARE_* variable that nothing reads: not the server (the table), not Docker Compose, Caddy
  //    or the client CLI (OTHER_ENV), not a script, test tool, plugin or the Next.js example.
  const elsewhere = new Set()
  for (const f of [...filesUnder('scripts'), ...filesUnder('bench'), ...filesUnder('plugins'), ...filesUnder('e2e'), ...filesUnder('examples'), ...filesUnder('agent-plugin', ['.json', '.md', '.mjs', '.js'])]) {
    for (const m of read(f).matchAll(/SEPARE_[A-Z0-9_]*[A-Z0-9]/g)) elsewhere.add(m[0])
  }
  for (const v of [...config].filter((t) => /^SEPARE_[A-Z0-9_]*[A-Z0-9]$/.test(t)).sort()) {
    if (ENV[v] || v in OTHER_ENV || vars.has(v) || elsewhere.has(v)) continue
    gap('env', v, `${ENV_PAGE} names a variable that nothing reads`)
  }

  // mcp
  const mcpDoc = backtickedTokens(splitPage('docs/reference/mcp-tools.md'))
  const surface = await runtimeSurface()
  counts.mcp = surface.tools.length
  for (const t of [...surface.tools].sort((a, b) => a.name.localeCompare(b.name))) {
    if (mcpDoc.has(t.name) || ALLOW.mcp.has(t.name)) continue
    gap('mcp', t.name, t.file)
  }

  // routes
  const docPaths = documentedPaths(splitPage('docs/reference/http-api.md'))
  const routes = surface.routes
  counts.routes = routes.length
  for (const r of routes) {
    if (ALLOW.routes.has(r.path)) continue
    if (!docPaths.some((d) => pathCovers(d, r.path))) gap('routes', `${r.method} ${r.path}`, r.file)
  }

  // cli
  const cliMd = splitPage('docs/reference/cli.md')
  const commandsSrc = read('sdk/cli/commands.ts')
  const commands = [...commandsSrc.matchAll(/\{\s*name:\s*'([^']+)'(?:,\s*subcommands:\s*\[([^\]]*)\])?/g)]
    .map((m) => ({ name: m[1], subs: [...(m[2] ?? '').matchAll(/'([^']+)'/g)].map((s) => s[1]) }))
  counts.cli = commands.reduce((n, c) => n + 1 + c.subs.length, 0)
  for (const c of commands) {
    if (ALLOW.cli.has(c.name)) continue
    if (!cliDocumented(cliMd, c.name)) gap('cli', `separe ${c.name}`, 'sdk/cli/commands.ts')
    for (const s of c.subs) if (!cliDocumented(cliMd, c.name, s) && !ALLOW.cli.has(`${c.name} ${s}`)) gap('cli', `separe ${c.name} ${s}`, 'sdk/cli/commands.ts')
  }

  // studio
  const ids = navIds(read('admin/src/lib/nav.ts'))
  const help = toolHelp(read('admin/src/lib/docs.ts'))
  counts.studio = ids.length
  for (const id of ids) if (!help.has(id)) gap('studio', `NAV "${id}" has no TOOL_HELP entry`, 'admin/src/lib/docs.ts')
  for (const [id, page] of help) if (!existsSync(join(ROOT, 'docs', page))) gap('studio', `TOOL_HELP "${id}" → docs/${page} does not exist`, 'admin/src/lib/docs.ts')

  // guides
  const index = read('docs/README.md')
  const linked = new Set([...index.matchAll(/\]\(([^)#\s]+)/g)].map((m) => m[1]))
  // 0.17: every content folder, including sub-folders (guides/frameworks) and the new self-hosting/ and extending/.
  const pages = ['getting-started', 'guides', 'self-hosting', 'extending', 'reference'].flatMap((d) => filesUnder(`docs/${d}`, ['.md']).map((f) => relative(join(ROOT, 'docs'), join(ROOT, f)))).filter((p) => !p.endsWith('README.md'))
  counts.guides = pages.length
  for (const p of pages) if (!linked.has(p)) gap('guides', `docs/${p} is not linked from docs/README.md`, 'docs/README.md')

  // notes
  for (const f of filesUnder('docs/guides', ['.md'])) if (/-notes\.md$/.test(f)) gap('notes', `${f} is a temporary notes file: fold it into a guide`, f)

  const order = ['errors', 'env', 'mcp', 'routes', 'cli', 'studio', 'guides', 'notes']
  for (const check of order) {
    const g = gaps.filter((x) => x.check === check)
    console.log(`${g.length ? 'FAIL' : 'ok  '} ${check.padEnd(7)} ${counts[check] !== undefined ? `${counts[check]} checked` : ''}${g.length ? `, ${g.length} undocumented` : ''}`)
    for (const x of g) console.log(`     - ${x.item}${verbose || check === 'errors' || check === 'env' || check === 'routes' ? `  (${x.where})` : ''}`)
  }
  if (gaps.length) {
    console.log(`\n${gaps.length} documentation gaps. Document each one (see AGENTS.md, hard rule 7); allowlist only internal items, with a reason.`)
    process.exit(1)
  }
  console.log('\nDocs coverage: no gaps.')
  process.exit(0) // the app keeps timers (scheduler, workers) running
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()
