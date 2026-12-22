// TES-644: every MCP tool declares its policy group, its module and an ANN annotation preset in its own definition.
// Nothing derives them from a side table, the permission or the group, and server.ts defines no tools of its own.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import './all-modules.ts'
import { securityHarness } from './security-helpers.ts'
import '../src/mcp/server.ts'
import { providers, globalProviders, ANN, type GlobalToolContext } from '../src/mcp/registry.ts'
import { TOOL_GROUPS } from '../src/mcp/policy.ts'
import { MODULES } from '../src/modules.ts'
import { resolveAccess } from '../src/auth/permissions.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const M = `/v1/projects/${h.pid}`
// A taxonomy, a form and a page tree, so the tools that only exist for them are built too.
const deployed = await h.call('POST', `${M}/schema/deploy`, { body: { schema: { types: [
  { name: 'topic', type: 'document', title: 'Topic', taxonomy: { hierarchical: true } },
  { name: 'page', type: 'document', tree: {}, editor: { mode: 'document' }, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'contact', type: 'document', form: { enabled: true }, visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
] } } })
assert.ok(deployed.status < 300, deployed.text)

const GROUPS = new Set(TOOL_GROUPS.map((g) => g.name))
const HINTS = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const

function check(where: string, t: { name: string; group?: unknown; module?: unknown; annotations?: Record<string, unknown> }) {
  assert.equal(typeof t.group, 'string', `${where} ${t.name}: declare group`)
  // A group is one of TOOL_GROUPS or a parent of some ("admin" covers every "admin.*" group).
  const known = GROUPS.has(t.group as string) || [...GROUPS].some((g) => g.startsWith(`${String(t.group)}.`))
  assert.ok(known, `${where} ${t.name}: group "${String(t.group)}" is not in TOOL_GROUPS (src/mcp/policy.ts)`)
  assert.ok(t.module === undefined || (MODULES as readonly unknown[]).includes(t.module), `${where} ${t.name}: unknown module ${String(t.module)}`)
  assert.ok(t.annotations, `${where} ${t.name}: declare annotations ({ title, ...ANN.read })`)
  for (const k of HINTS) assert.equal(typeof t.annotations[k], 'boolean', `${where} ${t.name}: annotations.${k} (use an ANN preset)`)
  // CON-1 (0.121): "project" is the router's argument (it picks the project and is removed before the tool runs); a
  // tool's own project filter is projectId.
  const props = (t as { inputSchema?: { properties?: Record<string, unknown> } }).inputSchema?.properties ?? {}
  assert.ok(!('project' in props), `${where} ${t.name}: declares "project", which the MCP router takes; name it projectId`)
}

test('every project tool declares its group, module and annotations', () => {
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  const access = resolveAccess({ kind: 'user', user: owner }, h.pid, () => undefined)
  const project = h.app.project(h.pid)
  let n = 0
  for (const p of providers) {
    for (const t of p({ app: h.app, project, access, digest: '' })) { check('project tool', t); n++ }
  }
  assert.ok(n > 200, `${n} project tools built`) // 0.121: fewer after the pass
})

test('every global tool declares its group, module and annotations', () => {
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  const project = h.app.project(h.pid)
  const access = resolveAccess({ kind: 'user', user: owner }, h.pid, () => undefined)
  const credential = { kind: 'local', id: 'metadata', label: 'metadata', user: owner, client: null, policy: { requireApproval: [] }, multi: false, projects: () => [project], access: () => access,
    defaultProjectId: () => h.pid, instancePrincipal: () => null, organizationPrincipal: () => null, organizationId: null, ref: { kind: 'token', id: 'metadata' } } as unknown as GlobalToolContext['credential']
  let n = 0
  for (const p of globalProviders) for (const t of p({ app: h.app, credential, catalog: true })) { check('global tool', t); n++ }
  assert.ok(n >= 20, `${n} global tools built`) // TES-890: list_approvals and decide_approval went into the task tools; 0.121: eight global tools merged into get_organization, get_server_backups and list_activity; TES-712: the route wrappers went to call_api
})

test('the presets cover the four hints, and server.ts keeps no side tables or tools of its own', () => {
  for (const [name, preset] of Object.entries(ANN)) for (const k of HINTS) assert.equal(typeof (preset as Record<string, unknown>)[k], 'boolean', `ANN.${name}.${k}`)
  const server = readFileSync(new URL('../src/mcp/server.ts', import.meta.url), 'utf8')
  for (const gone of ['GROUP_OF', 'GROUP_BY_PERM', 'CORE_ANNOTATIONS']) assert.ok(!server.includes(gone), `${gone} is gone`)
  assert.ok(!/\brun: \(/.test(server), 'server.ts defines no tools: they live in src/mcp/tools/*.ts')
})
