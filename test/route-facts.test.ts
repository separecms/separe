// TES-894: the facts of every HTTP route and MCP tool in one reviewable list (test/fixtures/route-facts.txt and
// tool-facts.txt): the module that gates it, its agent tier (src/auth/agent-boundaries.ts), whether it takes a dry run
// and answers while saving is paused or the project is read-only, and who is refused. The list is what the server
// resolves and answers, not what a file declares, so a change of a fact shows as a changed line in review.
//
// A new or changed route or tool: `UPDATE_FACTS=1 npm test -- test/route-facts.test.ts`, then read the diff.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { Hono } from 'hono'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { MODULES, onlyModules, setInstanceModules } from '../src/modules.ts'
import { routeBoundary, routeRule, toolBoundary, type Boundary } from '../src/auth/agent-boundaries.ts'
import type { Env } from '../src/server/routes/shared.ts'
import { Routes, assertRouteFacts, factsOf } from '../src/server/route-facts.ts'
import { providers, globalProviders, onSurface, type GlobalTool, type Tool } from '../src/mcp/registry.ts'
import type { McpCredential } from '../src/mcp/credential.ts'
import { resolveAccess } from '../src/auth/permissions.ts'

const h = await securityHarness({}, { rich: true })
const { app, http, call, pid } = h
after(() => h.cleanup())
const oid = app.admin.project(pid)!.organizationId as string
const reader = await h.token(['content:read'])

/** The bodies that decide a tier by value (src/auth/agent-boundaries.ts). */
const PROBES: unknown[] = [undefined, {}, { dryRun: true }, { copy: true }, { name: 'x' }, { settings: { brand: {} } }, { settings: { members: {} } }, { settings: { preview: { secret: 'x' } } },
  { provider: 'smtp' }, { enabled: true }, { paused: true }, { paused: false }, { share: 'nobody' }, { share: 'editors' }, { forms: false }, { forms: true }, { targets: [{ type: 'channel', id: 'x' }] },
  { audienceRole: 'viewer' }, { values: { x: 1 } }]
const tierOf = (b: Boundary | null) => (b ? `${b.tier}${b.area ? `:${b.area}` : ''}` : 'open')
const tiers = (f: (body: unknown) => Boundary | null) => [...new Set(PROBES.map((b) => tierOf(f(b))))].sort().join('|')

const PARAMS: Record<string, string> = { pid, projectId: pid, oid, ver: 'v1', dataset: 'production' }
const concrete = (path: string) => path.replace(/:([a-zA-Z]+)(\{[^}]*\})?\??/g, (_, k: string) => PARAMS[k] ?? 'x').replace(/\*$/, 'x')
/** Paths of optional areas: with the modules off, the owner asks (their own check may come after the permission). */
const AREA = /\/(ai|agents?|digests?|digest-sources|notification-[a-z]+|chat[a-z-]*|analytics|firewall|security|translation|profiles|comments|notes|discussions|feeds|forms|automation[a-z-]*|mcp-servers)(\/|$)/

const table = [...new Map(http.routes.filter((r) => r.method !== 'ALL').map((r) => [`${r.method} ${r.path}`, r])).values()]
  .sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path < b.path ? -1 : 1))

async function answer(method: string, path: string, opts: Parameters<typeof call>[2]) {
  const headers: Record<string, string> = {}
  if (opts?.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts?.anonymous) { headers.cookie = h.owner.cookie; headers['x-csrf-token'] = h.owner.csrf }
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(method)
  if (write) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, ...(write ? { body: '{}' } : {}) })
  const isJson = (res.headers.get('content-type') ?? '').includes('json')
  const json = isJson ? await res.json().catch(() => null) as any : (await res.body?.cancel().catch(() => {}), null)
  const e = json?.error ?? json?.errors?.[0]?.extensions // the GraphQL route answers in GraphQL's error format
  return { status: res.status, code: typeof e === 'string' ? e : e?.code as string | undefined, module: e?.details?.module as string | undefined }
}
const word = (r: { status: number; code?: string }) => (r.status < 400 ? 'ok' : `${r.status}${r.code ? `:${r.code}` : ''}`)

function compare(name: string, lines: string[]) {
  const file = join(import.meta.dirname, 'fixtures', name)
  const text = `${lines.join('\n')}\n`
  if (process.env.UPDATE_FACTS) return writeFileSync(file, text)
  const before = new Set(readFileSync(file, 'utf8').trimEnd().split('\n')), now = new Set(lines)
  assert.deepEqual({ added: lines.filter((l) => !before.has(l)), removed: [...before].filter((l) => !now.has(l)) }, { added: [], removed: [] },
    `the facts changed: review them, then UPDATE_FACTS=1 npm test -- test/route-facts.test.ts (test/fixtures/${name})`)
}

test('the facts of every route', async () => {
  setInstanceModules(app, onlyModules(MODULES), { replace: true })
  const facts = new Map<string, string[]>()
  for (const r of table) {
    const path = concrete(r.path)
    const rule = routeRule(r.method, path)
    const f = [`tier=${rule ? tiers((b) => routeBoundary(app, r.method, path, b)) : 'open'}`]
    const own = factsOf(r)!
    if (own.openedBy) f.push(`openedBy=${own.openedBy.join(',')}`)
    if (own.dryRun) f.push('dry')
    if (own.fromAnywhere) f.push('anywhere')
    if (!['GET', 'HEAD', 'OPTIONS'].includes(r.method)) {
      if (own.reads) f.push('reads')
      if (own.whilePaused) f.push('whilePaused')
      if (own.whileReadOnly) f.push('whileArchived')
    }
    f.push(`anonymous=${word(await answer(r.method, path, { anonymous: true }))}`)
    if (/^\/(v1\/projects\/:pid|p\/:pid)/.test(r.path)) f.push(`reader=${word(await answer(r.method, path, { token: reader }))}`)
    facts.set(`${r.method} ${r.path}`, f)
  }
  // With every module off: the module a route names when it answers 404 module_disabled.
  setInstanceModules(app, onlyModules([]), { replace: true })
  for (const r of table) {
    const a = await answer(r.method, concrete(r.path), AREA.test(r.path) ? {} : { token: reader })
    if (a.code === 'module_disabled') facts.get(`${r.method} ${r.path}`)!.unshift(`module=${a.module}`)
  }
  setInstanceModules(app, onlyModules(MODULES), { replace: true })
  compare('route-facts.txt', [...facts].map(([k, f]) => `${k}  ${f.join(' ')}`))
})

test('the facts of every MCP tool', () => {
  const access = resolveAccess({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! }, pid, () => undefined)
  const project = app.project(pid)
  // The catalogue of a person with every permission: the credential only answers who asks.
  const credential: McpCredential = { kind: 'local', id: 'x', label: 'x', user: null, client: null, policy: { requireApproval: [] }, multi: false, projects: () => [project], access: () => access,
    defaultProjectId: () => pid, instancePrincipal: () => access.principal, organizationPrincipal: () => access.principal, organizationId: oid, ref: { kind: 'token', id: 'x' } }
  const seen = new Map<string, string>()
  // The assistant and MCP may each have a tool of one name (search_documents): both are listed.
  const key = (t: Tool) => `${t.name}${onSurface(t, 'mcp') ? '' : ` surfaces=${t.surfaces!.join(',')}`}`
  const line = (t: Tool | GlobalTool) => {
    const a = t.annotations
    const props = (t.inputSchema as { properties?: Record<string, unknown> }).properties ?? {}
    return [`${t.name} `, ...('surfaces' in t && t.surfaces && !t.surfaces.includes('mcp') ? [`surfaces=${t.surfaces.join(',')}`] : []), ...(t.module ? [`module=${t.module}`] : []), `tier=${toolTiers(t.name)}`, `group=${t.group}`, `perm=${t.perm ?? 'content:read'}`, `toolset=${t.toolset}`,
      ...('dryRun' in props ? ['dry'] : []), ...(a.readOnlyHint ? ['read'] : []), ...(a.destructiveHint ? ['destructive'] : []), ...(t.confirm ? ['confirm'] : [])].join(' ')
  }
  const toolTiers = (name: string) => [...new Set([tierOf(toolBoundary(name)), ...['project', 'organization', 'instance'].flatMap((scope) => SECTIONS.flatMap((section) => PROBES.map((v) => tierOf(toolBoundary(name, { scope, section, value: v, ...(v as object ?? {}) }, app)))))])].sort().join('|')
  const SECTIONS = ['project', 'brand', 'email', 'ai', 'ai.personas', 'twoFactor', 'approvals', 'embeds', 'cors', 'modules', 'plugins', 'previewLinks', 'clientDetails', 'sessions', 'signin', 'security', 'sites']
  for (const p of providers) for (const t of p({ app, project, access, digest: '' })) if (!seen.has(key(t))) seen.set(key(t), line(t))
  for (const p of globalProviders) for (const t of p({ app, credential, catalog: true })) if (!seen.has(t.name)) seen.set(t.name, line(t))
  compare('tool-facts.txt', [...seen.keys()].sort().map((k) => seen.get(k)!))
})

// ------------------------------------------------------------------------------------------------ fail closed

test('a route without facts, or a write route without an agent tier, does not start the server', () => {
  const ok = () => true
  const fresh = () => new Hono<Env>()
  assert.throws(() => new Routes(fresh()).get('/v1/x', (c) => c.text('')), /has no module/)
  assert.throws(() => new Routes(fresh()).scope({ base: '/v1' }).post('/x', { dryRun: true }, (c) => c.text('')), /has no module/)

  const raw = fresh()
  raw.get('/v1/raw', (c) => c.text(''))
  assert.throws(() => assertRouteFacts(raw, ok), /without facts.*GET \/v1\/raw/)

  const untiered = fresh()
  new Routes(untiered, { module: 'core' }).delete('/v1/things/:id', (c) => c.text(''))
  assert.throws(() => assertRouteFacts(untiered, () => false), /without an agent tier.*DELETE \/v1\/things\/:id/)
  assert.doesNotThrow(() => assertRouteFacts(untiered, ok))
})

test('the facts of a scope reach its routes, and a route\'s own facts win', () => {
  const http = fresh()
  const notes = new Routes(http, { module: 'core' }).scope({ base: '/p/:pid', module: 'workspace.notes', openedBy: ['workspace.comments'] })
  notes.get('/notes', (c) => c.text(''))
  notes.delete('/notes/:id', { module: 'core', dryRun: true }, (c) => c.text(''))
  assert.deepEqual(http.routes.map((r) => [r.path, factsOf(r)]), [
    ['/p/:pid/notes', { module: 'workspace.notes', openedBy: ['workspace.comments'] }],
    ['/p/:pid/notes/:id', { module: 'core', openedBy: ['workspace.comments'], dryRun: true }],
  ])
  function fresh() { return new Hono<Env>() }
})
