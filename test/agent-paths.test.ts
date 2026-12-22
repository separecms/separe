// TES-893: how an agent reaches each write route (the rule: CONTRIBUTING § Agent tools: which actions get a tool).
// Every write route is one of these, or the test fails:
//   studio   the agent boundaries give it to a person (src/auth/agent-boundaries.ts)
//   tool     an MCP tool calls it (seen here: every tool runs with arguments made from its input schema, and its calls
//            are recorded instead of made), or says it does the route's work (Tool.covers)
//   recipe   call_api on purpose: a server skill has the request (skills/*/references, test/api-recipes.ts)
//   plumbing nothing an agent is asked to do (PLUMBING below, with the reason)
// Reads are left out: describe_api lists them and call_api makes them, with nothing to confirm.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { apiRecipes, recipePath } from './api-recipes.ts'
import { MODULES, setInstanceModules } from '../src/modules.ts'
import { routeBoundary } from '../src/auth/agent-boundaries.ts'
import { providers, globalProviders, onSurface, type Tool } from '../src/mcp/registry.ts'
import type { McpCredential } from '../src/mcp/credential.ts'
import { registerInternalHttp } from '../src/mcp/dispatch.ts'
import { routeAt } from '../src/server/route-facts.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { parseCall } from '../src/mcp/api.ts'
import { agents } from '../src/agent/index.ts'

/** Write routes that are no action an agent is asked for: [route, why]. Keep it to these kinds; work goes in a recipe. */
const PLUMBING: [RegExp, string][] = [
  [/ \/p\/:pid\/:ver\/(chat\/:id\/events|forms\/:dataset\/:type|automations\/:id\/hooks\/:key|email\/events\/:provider)$/, 'called from outside: a chat app, a website\'s visitor, a webhook\'s sender, an email provider'],
  [/ \/v1\/projects\/:pid\/(firewall\/report|backup\/store\/\*)$/, 'called by another server: the website that asked the firewall, the Separe server that copies a project here'],
  [/ \/v1\/projects\/:pid\/(schema\/deploy|datasets\/:name\/operation-freeze(\/:id)?)$/, 'the CLI\'s: schema deploy, and a migration run that freezes the dataset between its requests'],
  [/\/ai\/assistant\/(conversations|:dataset)\//, 'the Studio assistant\'s own chat: an agent has its own conversation, and proposes with its tools'],
  [/ \/p\/:pid\/:ver\/(data\/presence\/:dataset|comments\/:dataset\/counts|structure\/:dataset\/resolve|preview\/:dataset\/token|notes\/:dataset\/:id\/read)$/, 'what a Studio screen sends by itself while a person works in it'],
  [/ \/v1\/projects\/:pid\/(onboarding|discussions\/:id\/read|plugins\/:name\/settings\/:page\/preview)$/, 'what a Studio screen sends by itself while a person works in it'],
  [/\/digests\/preview$/, 'the Studio\'s form before it is saved: upsert_digest { dryRun: true } previews the same'],
  [/(comments\/:dataset|discussions)\/attachments(\/:aid)?$/, 'uploads of a file\'s bytes before a post: the comment and discussion tools take an asset or a URL'],
  [/ \/p\/:pid\/:ver\/assets\/:dataset\/(:assetId\/thumbnail|zip)$/, 'bytes from and for a person\'s browser: a thumbnail it drew, a ZIP it downloads'],
  [/ \/v1\/instance\/backups\/archives\/:id\/download$/, 'a server backup as a file for a person'],
  [/ \/v1\/projects\/:pid\/calendar\/feeds$/, 'a feed is a person\'s own (403 calendar_feed_people_only)'],
  [/ \/v1\/organizations\/:oid\/ai\/models$/, 'the model list of the form where a person sets the organization\'s AI connection (Studio only)'],
  [/ \/v1\/organizations\/:oid\/activity\/archive\/run$/, 'always answers 400: the job runs for a project or the whole server'],
]

const h = await securityHarness({}, { rich: true })
const { app, http, pid } = h
after(() => h.cleanup())
setInstanceModules(app, Object.fromEntries(MODULES.map((m) => [m, true])))
// The AI tools exist only with a model; this one is never asked.
agents(app).setProvider({ name: 'fake', model: 'fake-1', complete: async () => { throw new Error('not called') } } as never)
const project = app.project(pid)
const oid = project.organizationId as string
const access = resolveAccess({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! }, pid, () => undefined)

/** Every tool of the surface, as the instance admin sees it. */
function allTools(): Tool[] {
  const credential = {
    kind: 'local', id: 'x', label: 'x', user: null, client: null, policy: {}, multi: false, projects: () => [project], access: () => access,
    defaultProjectId: () => pid, instancePrincipal: () => access.principal, organizationPrincipal: () => access.principal, organizationId: oid, ref: { kind: 'token', id: 'x' },
  } as unknown as McpCredential
  return [
    ...providers.flatMap((p) => p({ app, project, access, digest: '', credential }).filter((t) => onSurface(t, 'mcp'))),
    ...globalProviders.flatMap((p) => p({ app, credential, catalog: true })),
  ] as Tool[]
}

type Schema = { type?: string; enum?: unknown[]; items?: Schema; required?: string[]; properties?: Record<string, Schema> }
/** A value for one argument; the names a tool looks up first (the dataset, a type, the organization) exist. */
function sample(s: Schema | undefined, name = ''): unknown {
  if (s?.enum) return s.enum[0]
  if (s?.type === 'array') return [sample(s.items, name)]
  if (s?.type === 'object') return Object.fromEntries((s.required ?? []).map((k) => [k, sample(s.properties?.[k], k)]))
  if (s?.type === 'boolean') return true
  if (s?.type === 'integer' || s?.type === 'number') return 1
  return { dataset: 'production', type: 'post', organizationId: oid }[name] ?? 'x1'
}
/** The argument sets of one tool: the required ones, all of them, and each optional one with each of its values; at every scope. */
function argumentSets(t: Tool): Record<string, unknown>[] {
  const { properties = {}, required = [] } = t.inputSchema as Schema
  const base = Object.fromEntries(required.map((k) => [k, sample(properties[k], k)]))
  const sets = [base, Object.fromEntries(Object.keys(properties).filter((k) => k !== 'dryRun').map((k) => [k, sample(properties[k], k)]))]
  for (const [k, s] of Object.entries(properties)) for (const v of s.enum ?? (s.type === 'boolean' ? [true, false] : [sample(s, k)])) sets.push({ ...base, [k]: v })
  return properties.scope?.enum ? properties.scope.enum.flatMap((scope) => sets.map((a) => ({ ...a, scope }))) : sets
}

/** The write routes each tool calls: route key → tool names. Reads run; writes are recorded and answer {}. */
async function dispatched(tools: Tool[]): Promise<Map<string, Set<string>>> {
  const seen = new Map<string, Set<string>>()
  let running = ''
  registerInternalHttp(app, { routes: http.routes, request: async (url: string, init: RequestInit, env: unknown) => {
    const method = init.method ?? 'GET'
    const route = method === 'GET' ? null : routeAt(http, method, new URL(url).pathname)?.route
    if (!route) return http.request(url, init, env as never)
    const key = `${method} ${route.path}`
    seen.set(key, (seen.get(key) ?? new Set()).add(running))
    return new Response('{}', { status: 200 })
  } } as never)
  // The escape hatches reach everything, and the other waits for changes.
  for (const t of tools.filter((x) => !['call_api', 'call_tool', 'wait_for_changes'].includes(x.name))) {
    running = t.name
    // Most made-up arguments are refused; only the calls before the refusal matter.
    for (const a of argumentSets(t)) try { await t.run(a, { project, ds: app.dataset(project), access } as never) } catch { /* refused */ }
  }
  registerInternalHttp(app, http)
  return seen
}

test('every write route has a known agent path: a tool, a call_api recipe, the Studio, or none on purpose', async () => {
  const tools = allTools()
  const routes = new Map(http.routes.filter((r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method)).map((r) => [`${r.method} ${r.path}`, r]))
  const viaTool = await dispatched(tools)
  for (const t of tools) for (const key of t.covers ?? []) {
    assert.ok(routes.has(key), `${t.name} covers ${key}, which is not a write route: write it as it is registered`)
    viaTool.set(key, (viaTool.get(key) ?? new Set()).add(t.name))
  }
  const viaRecipe = new Set(apiRecipes().map((r) => `${r.call.method} ${routeAt(http, r.call.method, recipePath(r.call.path, pid))?.route.path}`))

  const missing: string[] = [], used = new Set<RegExp>(), extra: string[] = []
  for (const [key, r] of routes) {
    const path = r.path.replace(/:([a-zA-Z]+)(\{[^}]*\})?\??/g, (_, k: string) => ({ pid, oid, scope: 'project', ver: 'v1', dataset: 'production' })[k] ?? 'x')
    // What call_api does not reach (sign-in, OAuth, the public side) is not an agent's; a POST that only reads is a read.
    try { if (parseCall({ method: r.method, path, query: { scope: `project:${pid}` } }).readOnly) continue } catch { continue }
    const plumbing = PLUMBING.find(([re]) => re.test(key))
    if (plumbing) used.add(plumbing[0])
    const reached = viaTool.has(key) || viaRecipe.has(key) || routeBoundary(app, r.method, path)?.tier === 'studio'
    if (plumbing && reached) extra.push(key)
    if (!plumbing && !reached) missing.push(key)
  }
  assert.deepEqual(missing, [], 'No agent path for these write routes (CONTRIBUTING § Agent tools: which actions get a tool). Give each one of: '
    + 'an argument or action of an existing tool (covers names it when the tool does not call the route), a call_api recipe in the module\'s skill (skills/*/references), '
    + 'the studio tier in src/auth/agent-boundaries.ts, or, when no agent is asked to do it, a row in PLUMBING')
  assert.deepEqual(extra, [], 'PLUMBING names routes that have an agent path')
  assert.deepEqual(PLUMBING.filter(([re]) => !used.has(re)).map(([re]) => String(re)), [], 'PLUMBING rows that match no route')
})
