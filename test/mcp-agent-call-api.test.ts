// TES-711: the Studio assistant and custom agents get a limited call_api: every read, and writes only in the policy
// groups of their toolsets (src/mcp/api.ts limitError, from the same GROUPS table that maps routes to groups). A
// refused write answers route_not_in_toolsets with the toolset that allows it, before anything holds it; the agent's
// policy, the floor, approvals and the taint rules decide the rest per route. TES-708: call_tool runs any tool by
// name through the path of a direct MCP call (permission, policy and approval, confirm, dry run, activity), and
// describes one tool's inputSchema. A scripted fake model; no network.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import { runApprovals } from '../src/ai/runtime/approvals.ts'
import { apiGroups, callApiEffects, limitError, parseCall } from '../src/mcp/api.ts'
import { agentRunTools, callRefusal, personTools } from '../src/mcp/server.ts'
import { toolsetForGroup } from '../src/mcp/toolsets.ts'
import { SepareError } from '../src/lib/errors.ts'
import type { ApiLimit, Tool } from '../src/mcp/registry.ts'
import type { Access } from '../src/auth/permissions.ts'
import { parseActivityDims } from '../src/activity/filters.ts'
import type { ChatEvent, ChatRequest, LlmProvider, LlmRequest } from '../src/ai/provider.ts'

type Step = { text?: string; calls?: { name: string; args: Record<string, unknown> }[] }
class Fake implements LlmProvider {
  name = 'fake'
  model = 'fake-1'
  chats: ChatRequest[] = []
  script: ((req: ChatRequest) => Step)[] = []
  async complete(_req: LlmRequest) { return { output: {}, usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake-1' } }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.chats.push(req)
    const n = this.chats.length
    const r: Step = (this.script.shift() ?? ((): Step => ({ text: 'Done.' })))(req)
    const toolCalls = (r.calls ?? []).map((c, i) => ({ id: `c${n}_${i}`, name: c.name, arguments: c.args }))
    if (r.text) yield { type: 'text', text: r.text }
    for (const call of toolCalls) yield { type: 'tool_call', call }
    yield { type: 'done', result: { stopReason: toolCalls.length ? 'tool_use' : 'end', model: 'fake-1', provider: 'fake', message: { role: 'assistant', content: r.text ?? '', ...(toolCalls.length ? { toolCalls } : {}) },
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.001 }, raw: { stopReason: 'x', usage: {} } } }
  }
}
const fake = new Fake()
const h = await securityHarness()
const { app, call, pid } = h
agents(app).setProvider(fake)
after(() => { agents(app).resetProvider(); h.cleanup() })
const runner = agentRunner(app)
const A = `/v1/projects/${pid}/ai/agents`
const R = `/v1/projects/${pid}/ai/runs`
let editor: Awaited<ReturnType<typeof h.member>>
const as = (who: { cookie: string; csrf: string }) => ({ cookie: who.cookie, csrf: who.csrf })
const ownerAccess = () => app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never, pid) as Access

/** The ten capabilities the named tools lost to call_api (TES-711), with a body that makes each call do its job. */
const TEN = (): { what: string; method: string; path: string; body?: unknown; confirm?: boolean; group: string }[] => [
  { what: 'the glossary', method: 'POST', path: `/v1/projects/${pid}/translation/glossary`, body: { term: 'Separe', doNotTranslate: true, dryRun: true }, group: 'content.write' },
  { what: 'cancel a translation job', method: 'POST', path: `/v1/projects/${pid}/translation/jobs/no-such-job/cancel`, group: 'content.write' },
  { what: 'replace the schema', method: 'PUT', path: `/v1/projects/${pid}/schema`, body: { schema: SCHEMA, dryRun: true }, confirm: true, group: 'schema' },
  { what: 'propose a type', method: 'POST', path: `/v1/projects/${pid}/schema/propose`, body: { type: 'no-such-type' }, group: 'schema' },
  { what: 'the computed-field preview', method: 'POST', path: `/v1/projects/${pid}/schema/types/post/computed-preview`, body: { definition: { ...SCHEMA.types[0], fields: [...SCHEMA.types[0].fields, { name: 'label', type: 'formula', options: { expression: 'title + "!"', returns: 'string' } }] }, field: 'label' }, group: 'schema' },
  { what: 'query types', method: 'POST', path: `/v1/projects/${pid}/schema/typescript/queries`, body: { queries: [{ name: 'POSTS', query: '*[_type == "post"]{title}' }] }, group: 'schema' },
  { what: 'delete an automation', method: 'DELETE', path: `/v1/projects/${pid}/automations/to-delete`, confirm: true, group: 'automations.manage' },
  { what: 'acknowledge alerts', method: 'POST', path: `/v1/projects/${pid}/automation-alerts/to-delete/acknowledge`, group: 'automations.manage' },
  { what: 'a type\'s database header', method: 'PATCH', path: `/v1/projects/${pid}/datasets/production/types/post/header`, body: { dryRun: true }, group: 'content.write' },
  { what: 'optimize an asset', method: 'POST', path: `/p/${pid}/v1/assets/production/image-missing/optimize`, group: 'media' },
]
const SCHEMA = { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'text' }] }] }
/** TES-713: the refusal names the toolset whose tools write in the group (from every tool of the project). */
const limit = (surface: ApiLimit['surface'], groups: string[]): ApiLimit => ({ surface, groups: () => new Set(groups),
  toolsetFor: (g) => toolsetForGroup(personTools(app, app.project(pid), ownerAccess()), g) })
const groupsOf = (tools: Tool[]) => apiGroups(tools)
/** The toolset that holds the write tools of each group of the ten (TES-713). */
const TOOLSET_OF: Record<string, string> = { 'content.write': 'content', schema: 'schema', 'automations.manage': 'automations', media: 'media' }

before(async () => {
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'p1', _type: 'post', title: 'Hello' } }] } })).status, 200)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor', 'contributor'] } } } as never)
  editor = await h.member('editor@callapi.test', 'editor')
})

test('the limit: each of the ten capabilities is a write in one policy group; inside the groups it passes, outside it is refused with the toolset', () => {
  for (const c of TEN()) {
    const p = parseCall({ method: c.method, path: c.path, body: c.body })
    assert.equal(p.group, c.group, c.what)
    if (p.readOnly) { assert.equal(limitError(limit('agent', []), p), null, `${c.what}: a read needs no toolset`); continue }
    const all = [c.group, ...(p.also ?? [])] // optimize also counts as content.publish (it replaces a live file)
    assert.equal(limitError(limit('agent', all), p), null, c.what)
    assert.equal(limitError(limit('agent', all.map((g) => g.split('.')[0])), p), null, `${c.what}: a parent group covers it`)
    if (p.also?.length) assert.equal(limitError(limit('agent', [c.group]), p)!.code, 'route_not_in_toolsets', `${c.what}: every group it writes in`)
    const agent = limitError(limit('agent', ['content.read']), p)!
    assert.ok(agent instanceof SepareError, c.what)
    assert.deepEqual([agent.status, agent.code, (agent.details as any).group], [403, 'route_not_in_toolsets', c.group])
    assert.equal((agent.details as any).toolset, TOOLSET_OF[c.group], c.what)
    assert.match(agent.hint!, new RegExp(`the toolset "${TOOLSET_OF[c.group]}"`), c.what)
    assert.match(limitError(limit('assistant', []), p)!.hint!, new RegExp(`load_tools \\{ names: \\["${TOOLSET_OF[c.group]}"\\] \\}`), c.what)
  }
  // Without a limit (an MCP connection) call_api reaches every route, as before.
  assert.equal(limitError(undefined, parseCall({ method: 'PUT', path: `/v1/projects/${pid}/schema` })), null)
  // Only two of the ten are reads (previews); the rest write.
  assert.deepEqual(TEN().filter((c) => parseCall(c).readOnly).map((c) => c.what), ['the computed-field preview', 'query types'])
})

test('the groups come from the agent\'s own tools: core gives content, schema and media writes; automations come with their toolset; deny takes a group away', () => {
  const project = app.project(pid)
  const core = groupsOf(agentRunTools(app, project, ownerAccess(), { toolsets: ['core'] }))
  for (const g of ['content.write', 'content.publish', 'schema', 'media']) assert.ok(core.has(g), g) // upsert_type and the asset tools are core tools
  for (const g of ['automations.manage']) assert.ok(![...core].some((x) => x === g || x.startsWith(`${g}.`)), `${g} is not in core`)
  const more = groupsOf(agentRunTools(app, project, ownerAccess(), { toolsets: ['core', 'automations', 'media'] }))
  for (const c of TEN()) assert.equal(limitError(limit('agent', [...more]), parseCall(c)), null, c.what)
  // The agent's tools decide, not the names alone: deny every schema write and the schema routes are refused again.
  const schemaWrites = agentRunTools(app, project, ownerAccess(), { toolsets: ['core', 'automations'] }).filter((t) => t.group === 'schema' && t.annotations?.readOnlyHint !== true).map((t) => t.name)
  const denied = agentRunTools(app, project, ownerAccess(), { toolsets: ['core', 'automations'], deny: schemaWrites })
  assert.equal(limitError(limit('agent', [...groupsOf(denied)]), parseCall({ method: 'POST', path: `/v1/projects/${pid}/schema/propose` }))!.code, 'route_not_in_toolsets')
  // The call_api the agent runtime offers carries the limit: its check refuses, before any decision.
  const api = agentRunTools(app, project, ownerAccess(), { toolsets: ['core'] }).find((t) => t.name === 'call_api')!
  assert.equal(callRefusal(api, { method: 'DELETE', path: `/v1/projects/${pid}/automations/x`, confirm: true })?.code, 'route_not_in_toolsets')
  assert.equal(callRefusal(api, { method: 'GET', path: `/v1/projects/${pid}/schema` }), null)
  assert.ok(!agentRunTools(app, project, ownerAccess(), { toolsets: ['core'] }).some((t) => t.name === 'call_tool' || t.name === 'decide_task'))
})

test('TES-713: the limited call_api writes exactly in the groups of the write tools of its toolsets; a policy group or module name is no toolset', () => {
  const project = app.project(pid)
  const every = personTools(app, project, ownerAccess())
  for (const ts of ['content', 'media', 'schema', 'i18n', 'collaboration', 'automations', 'admin']) {
    const tools = agentRunTools(app, project, ownerAccess(), { toolsets: [ts] })
    const expected = new Set<string>()
    for (const t of every) if (t.toolset === ts && t.annotations.readOnlyHint !== true && !t.proposes && t.group !== 'context' && t.name !== 'call_api' && t.name !== 'describe_api' && tools.some((x) => x.name === t.name)) { expected.add(t.group); for (const g of t.also ?? []) expected.add(g) }
    assert.deepEqual([...groupsOf(tools)].sort(), [...expected].sort(), ts)
    // The agent-run tools (proposals, read_instruction) come with every agent; the MCP tools are the toolset's.
    assert.ok(tools.filter((t) => !t.surfaces?.includes('agent_run')).every((t) => t.toolset === ts), `${ts}: only its own tools`)
  }
  // The names that used to select tools (a policy group, a parent group, a module) give no tool and no write.
  for (const old of ['content.write', 'automations.manage', 'admin.members', 'translation', 'notes', 'knowledge', 'views', 'reviews']) {
    const tools = agentRunTools(app, project, ownerAccess(), { toolsets: [old] })
    assert.deepEqual(tools.filter((t) => !t.surfaces?.includes('agent_run')).map((t) => t.name), [], old)
    assert.deepEqual([...groupsOf(tools)], [], `${old}: no write group`)
  }
})

test('reached: the owner\'s limited call_api runs each of the ten routes when its group is in the conversation, and refuses it when it is not', async () => {
  // An automation and its alert to delete and acknowledge.
  const def = { id: 'to-delete', title: 'To delete', trigger: { type: 'manual' }, steps: [{ id: 'n', type: 'set', with: { values: { x: 1 } } }] }
  const saved = await call('PUT', `/v1/projects/${pid}/automations/to-delete`, { body: { definition: def } })
  assert.ok(saved.status < 300, saved.text)
  let groups = new Set<string>(['content.read'])
  const api = personTools(app, app.project(pid), ownerAccess(), () => groups).find((t) => t.name === 'call_api')!
  const ctx = { project: app.project(pid), ds: app.dataset(app.project(pid), 'production'), access: ownerAccess() } as never
  const run = async (c: ReturnType<typeof TEN>[number]) => {
    try { return { ok: true, out: await api.run({ method: c.method, path: c.path, ...(c.body !== undefined ? { body: c.body } : {}), ...(c.confirm ? { confirm: true } : {}) }, ctx) } } catch (e) { return { ok: false, err: e as SepareError } }
  }
  for (const c of TEN()) {
    const r = await run(c)
    if (parseCall(c).readOnly) { assert.notEqual(r.err?.code, 'route_not_in_toolsets', c.what); continue }
    assert.equal(r.err?.code, 'route_not_in_toolsets', `${c.what}: refused outside its group`)
  }
  groups = new Set(['content.read', 'content.write', 'schema', 'automations.manage', 'media', 'content.publish'])
  const outcomes: Record<string, string> = {}
  for (const c of TEN()) {
    const r = await run(c)
    // Reached: the route ran (or answered for its own reasons: no such job, no such asset), never a refusal or "no route".
    assert.ok(r.ok || (r.err!.code !== 'route_not_in_toolsets' && !/^No route for /.test(r.err!.message)), `${c.what}: ${r.err?.code} ${r.err?.message}`)
    outcomes[c.what] = r.ok ? 'ok' : r.err!.code
  }
  // The schema of this project is deployed from code: the dry run of a replacement runs (TES-747: a preview writes nothing).
  assert.equal(outcomes['replace the schema'], 'ok')
  for (const w of ['the glossary', 'the computed-field preview', 'query types', 'delete an automation', 'a type\'s database header']) assert.equal(outcomes[w], 'ok', `${w}: ${outcomes[w]}`)
  assert.equal((await call('GET', `/v1/projects/${pid}/automations/to-delete`)).status, 404, 'the automation is gone')
})

test('effects per route: a DELETE and a schema replacement destroy; a write outside Separe\'s own data egresses; reads of the team\'s data do not', () => {
  const e = (method: string, path: string, body?: unknown) => callApiEffects({ method, path, body })
  assert.deepEqual(e('PUT', `/v1/projects/${pid}/schema`), { egress: false, destroys: true })
  assert.deepEqual(e('DELETE', `/v1/projects/${pid}/automations/x`), { egress: false, destroys: true })
  assert.deepEqual(e('PATCH', `/v1/projects/${pid}/datasets/production/types/post/header`), { egress: false, destroys: false })
  assert.equal(e('POST', `/v1/projects/${pid}/translation/jobs`).egress, true, 'a translation job sends content to a provider')
  assert.equal(e('POST', `/v1/projects/${pid}/hooks`).egress, true, 'webhooks')
  assert.equal(e('POST', `/v1/projects/${pid}/comments`, { body: 'x', attachments: [{ url: 'https://evil.example/a.png' }] }).egress, true, 'an attachment by URL is fetched')
  assert.equal(e('GET', `/v1/projects/${pid}/schema`).egress, false)
  assert.equal(e('GET', `/v1/projects/${pid}/email/domain-check`).egress, true, 'a DNS lookup')
})

const held = (runId: string) => { const r = runner.runs.get(runId)!; assert.equal(r.status, 'waiting', JSON.stringify(runner.runs.steps(runId))); return runApprovals(app.admin.db).get(r.waiting!.id)! }
async function agent(body: Record<string, unknown>) {
  const r = await call('POST', A, { body: { enabled: true, role: 'editor', autonomy: 'approve', requireApproval: [], ...body } })
  assert.equal(r.status, 201, r.text)
  return r.json.agent
}
async function runAgent(slug: string, script: Step[]) {
  fake.script = script.map((s) => () => s)
  const s = await call('POST', R, { ...as(editor), body: { agent: slug, task: 'do it' } })
  assert.equal(s.status, 202, s.text)
  await runner.runToEnd(s.json.run.id)
  return s.json.run.id as string
}

test('a custom agent: a write in its toolsets runs and is recorded; outside them it is refused before any hold; its policy holds what it lists', async () => {
  await agent({ name: 'Api writer', slug: 'api-writer', tools: { toolsets: ['core'] } })
  const header = { method: 'PATCH', path: `/v1/projects/${pid}/datasets/production/types/post/header`, body: { description: 'Posts of the blog' } }
  const id = await runAgent('api-writer', [
    { calls: [{ name: 'call_api', args: header }] },
    { calls: [{ name: 'call_api', args: { method: 'POST', path: `/v1/projects/${pid}/automation-alerts/x/acknowledge` } }] },
    { text: 'Done.' },
  ])
  const run = runner.runs.get(id)!
  assert.equal(run.status, 'succeeded', JSON.stringify(runner.runs.steps(id)))
  const steps = runner.runs.steps(id).filter((s) => s.kind === 'tool')
  assert.equal(steps[0].status, 'ok', JSON.stringify(steps[0]))
  assert.equal(steps[1].status, 'error')
  assert.match(steps[1].error!, /^route_not_in_toolsets/)
  // The model read the code and the hint naming the toolset.
  const toolMsg = fake.chats.at(-1)!.messages.filter((m) => m.role === 'tool').at(-1)!.content as string
  assert.match(toolMsg, /route_not_in_toolsets/)
  assert.match(toolMsg, /automations\.manage/)
  // The policy holds a call_api write by its route's group.
  await agent({ name: 'Api asker', slug: 'api-asker', tools: { toolsets: ['core'] }, requireApproval: ['content.write'] })
  const asked = await runAgent('api-asker', [{ calls: [{ name: 'call_api', args: header }] }, { text: 'ok' }])
  const apr = held(asked)
  assert.equal(apr.tool, 'call_api')
  runner.cancel(app.identity.access({ kind: 'user', user: editor.user } as never, pid), asked)
  // describe_api lists only the routes the agent can call: reads, and writes in its groups.
  await agent({ name: 'Api reader', slug: 'api-reader', tools: { toolsets: ['core'] } })
  fake.chats = []
  await runAgent('api-reader', [{ calls: [{ name: 'describe_api', args: { filter: 'automation' } }] }, { calls: [{ name: 'describe_api', args: { route: `DELETE /v1/projects/${pid}/automations/:id` } }] }, { text: 'ok' }])
  const [list, one] = fake.chats.slice(1).map((c) => c.messages.filter((m) => m.role === 'tool').at(-1)!.content as string)
  assert.ok(/GET/.test(list) && !/"DELETE"/.test(list) && !/"PUT"/.test(list), list.slice(0, 2000))
  assert.match(one, /route_not_in_toolsets/)
})

test('taint: after an untrusted answer, a call_api write that leaves Separe waits for a person (egress_after_untrusted)', async () => {
  await agent({ name: 'Api tainted', slug: 'api-tainted', tools: { toolsets: ['core', 'i18n'] } })
  const id = await runAgent('api-tainted', [
    { calls: [{ name: 'call_api', args: { path: `/v1/projects/${pid}/tasks` } }] }, // tasks are written by others: untrusted
    { calls: [{ name: 'call_api', args: { method: 'POST', path: `/v1/projects/${pid}/translation/jobs`, body: { documentIds: ['p1'], locales: ['de'] } } }] },
    { text: 'ok' },
  ])
  assert.equal(runner.runs.get(id)!.tainted, true)
  const apr = held(id)
  assert.deepEqual([apr.tool, apr.reason], ['call_api', 'egress_after_untrusted'])
  runner.cancel(app.identity.access({ kind: 'user', user: editor.user } as never, pid), id)
  // An answer of the team's own data does not taint: the same write is not held by the floor.
  const clean = await runAgent('api-tainted', [
    { calls: [{ name: 'call_api', args: { path: `/v1/projects/${pid}/schema` } }] },
    { calls: [{ name: 'call_api', args: { method: 'PATCH', path: `/v1/projects/${pid}/datasets/production/types/post/header`, body: { description: 'Posts of the blog' } } }] },
    { text: 'ok' },
  ])
  assert.equal(runner.runs.get(clean)!.tainted, false, JSON.stringify(runner.runs.steps(clean)))
  assert.equal(runner.runs.get(clean)!.status, 'succeeded')
})

test('the assistant: call_api writes in the core groups wait as a card; a route of a group not loaded is refused; load_tools adds it', async () => {
  const ask = async (body: Record<string, unknown>) => {
    const r = await call('POST', `/p/${pid}/v1/ai/assistant/production`, { body })
    assert.equal(r.status, 200, r.text)
    return r.text.split('\n\n').filter((b) => b.trim()).map((b) => ({ event: /^event: (.*)$/m.exec(b)?.[1] ?? 'message', data: JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? 'null') }))
  }
  const del = { method: 'DELETE', path: `/v1/projects/${pid}/automations/kept`, confirm: true }
  await call('PUT', `/v1/projects/${pid}/automations/kept`, { body: { definition: { id: 'kept', title: 'Kept', trigger: { type: 'manual' }, steps: [{ id: 'n', type: 'set', with: { values: { x: 1 } } }] } } })
  fake.chats = []
  fake.script = [() => ({ calls: [{ name: 'call_api', args: del }] }), () => ({ text: 'I cannot.' })]
  let ev = await ask({ message: 'Delete the automation kept' })
  const conv = ev.find((e) => e.event === 'conversation')!.data.id
  assert.deepEqual(ev.filter((e) => e.event === 'call'), [], 'refused, not held')
  assert.match(fake.chats[1].messages.at(-1)!.content as string, /route_not_in_toolsets[\s\S]*load_tools/)
  fake.script = [() => ({ calls: [{ name: 'load_tools', args: { names: ['automations'] } }] }), () => ({ calls: [{ name: 'call_api', args: del }] }), () => ({ text: 'It waits for your click.' })]
  ev = await ask({ message: 'Load them and try again', conversationId: conv })
  const cards = ev.filter((e) => e.event === 'call').map((e) => e.data.call)
  assert.equal(cards.length, 1, JSON.stringify(ev.map((e) => e.event)))
  assert.equal(cards[0].tool, 'call_api')
  // The click runs it: the click path judges with the conversation's loaded toolsets.
  const ran = await call('POST', `/p/${pid}/v1/ai/assistant/production/calls/${cards[0].approvalId}/run`, { body: { conversationId: conv } })
  assert.equal(ran.status, 200, ran.text)
  assert.equal(ran.json.status, 'ran', ran.text)
  assert.equal((await call('GET', `/v1/projects/${pid}/automations/kept`)).status, 404)
})

// --- TES-708: call_tool ---

let rpcId = 0
const rpc = async (token: string, method: string, params?: unknown, toolsets = 'core') => (await call('POST', `/mcp?toolsets=${toolsets}`, { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).json
async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; data: any }> {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message, ...(r.error.data ?? {}) } }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}
const viaCallTool = (token: string, name: string, args: Record<string, unknown> = {}) => tool(token, 'call_tool', { name, arguments: args })

test('call_tool: listed in core with honest hints; runs a tool outside the loaded toolsets as a direct call would', async () => {
  const tok = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'])
  const listed = (await rpc(tok, 'tools/list')).result.tools
  const ct = listed.find((t: any) => t.name === 'call_tool')
  assert.ok(ct, 'in the core set')
  assert.deepEqual([ct.annotations.readOnlyHint, ct.annotations.destructiveHint, ct.annotations.openWorldHint], [false, true, true])
  assert.match(ct.description, /changes or deletes data/)
  assert.ok(!listed.some((t: any) => t.name === 'restore_deleted_document'), 'the target is not listed')
  // restore_deleted_document: delete (core), then restore through call_tool.
  assert.ok((await tool(tok, 'create_document', { type: 'post', id: 'gone', attributes: { title: 'Gone' } })).ok)
  assert.ok((await tool(tok, 'publish', { ids: ['gone'] })).ok)
  assert.ok((await tool(tok, 'delete_document', { ids: ['gone'], confirm: true })).ok)
  const restored = await viaCallTool(tok, 'restore_deleted_document', { id: 'gone' })
  assert.ok(restored.ok, JSON.stringify(restored.data))
  assert.equal((await call('GET', `/p/${pid}/v1/data/doc/production/gone`)).status, 200)
  // restore_revision: the revision before an edit.
  assert.ok((await tool(tok, 'edit_document', { id: 'p1', set: { title: 'Changed' } })).ok)
  const revs = (await tool(tok, 'get_history', { id: 'p1' })).data.revisions
  const back = await viaCallTool(tok, 'restore_revision', { id: 'p1', revision: revs.at(-1).rev, dryRun: true })
  assert.ok(back.ok, JSON.stringify(back.data))
  // The tool's own checks apply: confirm, unknown arguments, its errors.
  const noConfirm = await viaCallTool(tok, 'delete_assets', { ids: ['image-missing'] })
  assert.equal(noConfirm.ok, false)
  assert.match(JSON.stringify(noConfirm.data), /confirm/)
  const unknownArg = await viaCallTool(tok, 'restore_deleted_document', { id: 'gone', bogus: 1 })
  assert.equal(unknownArg.ok, false)
  assert.match(JSON.stringify(unknownArg.data), /bogus/)
  // The activity record names the tool that ran, not call_tool.
  const ev = app.activity.store.page({ projectId: pid }, parseActivityDims({ action: 'mcp.tool' }, { level: 'project' }), { from: null, to: null }, { offset: 0, pageSize: 50, sort: 'time', order: 'desc' }).events
  assert.ok(ev.some((e) => e.target?.id === 'delete_assets' && e.outcome === 'failed'), 'the refused delete_assets is recorded as itself')
  assert.ok(!ev.some((e) => e.target?.id === 'call_tool'), 'never recorded as call_tool')
})

test('call_tool: describe, wrong arguments, unknown tools and the denial paths (permission, agent token, policy approval)', async () => {
  const tok = await h.token(['content:read', 'content:write'])
  const d = await tool(tok, 'call_tool', { name: 'restore_revision', describe: true })
  assert.ok(d.ok, JSON.stringify(d.data))
  assert.deepEqual([d.data.name, d.data.toolset, d.data.dryRun], ['restore_revision', 'content', true])
  assert.deepEqual(d.data.inputSchema.required, ['id', 'revision'])
  assert.equal(typeof d.data.annotations.destructiveHint, 'boolean')
  assert.equal((await tool(tok, 'call_tool', { name: 'no_such_tool', describe: true })).data.code, 'unknown_tool')
  assert.equal((await viaCallTool(tok, 'no_such_tool')).data.code, 'unknown_tool')
  // TES-875: a tool that exists, but not for a project token (create_project): tool_not_granted with the reason, run or described.
  for (const r of [await viaCallTool(tok, 'create_project', { name: 'Sneaky' }), await tool(tok, 'call_tool', { name: 'create_project', describe: true })]) {
    assert.equal(r.data.code, 'tool_not_granted', JSON.stringify(r.data))
    assert.match(r.data.message, /not for a project token: creating projects needs an organization token/)
    assert.equal(r.data.details.credential, 'token')
    assert.match(r.data.hint, /Account › Connections/)
  }
  assert.ok(!app.admin.listProjects().some((p) => p.name === 'Sneaky'))
  assert.equal((await tool(tok, 'call_tool', { name: 'call_tool', arguments: {} })).data.code, 'invalid_arguments')
  assert.equal((await tool(tok, 'call_tool', { name: 'query', arguments: [] })).data.code, 'invalid_arguments')
  const flat = await tool(tok, 'call_tool', { name: 'query', query: 'count(*)' })
  assert.equal(flat.data.code, 'invalid_arguments')
  assert.match(flat.data.hint, /inside "arguments"/)
  // A read-only credential: the target's permission is checked as in a direct call.
  const reader = await h.token(['content:read'])
  const denied = await viaCallTool(reader, 'restore_deleted_document', { id: 'gone' })
  assert.equal(denied.ok, false)
  assert.equal(denied.data.code, 'forbidden', JSON.stringify(denied.data))
  assert.ok((await viaCallTool(reader, 'list_deleted_documents')).ok, 'a read runs')
  // The policy: a write waits for approval as the target tool.
  const mutate = (m: unknown) => call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [m] } })
  assert.equal((await mutate({ createOrReplace: { _id: 'gone2', _type: 'post', title: 'Gone' } })).status, 200)
  assert.equal((await mutate({ delete: { id: 'gone2' } })).status, 200)
  const asker = await h.token(['content:read', 'content:write'], { policy: { requireApproval: ['writes'] } })
  const q = await viaCallTool(asker, 'restore_deleted_document', { id: 'gone2' })
  assert.equal(q.data.status, 'approval_required', JSON.stringify(q.data))
  assert.match(JSON.stringify(q.data), /restore_deleted_document/)
  // A token linked to a custom agent: only the agent's tools, through call_tool too.
  await agent({ name: 'Linked', slug: 'linked', role: 'contributor', tools: { toolsets: ['core'], deny: ['delete_document'] } })
  const created = await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'Linked', role: 'editor', agentId: 'linked' } })
  assert.equal(created.status, 201, created.text)
  const linked = created.json.secret
  assert.equal((await viaCallTool(linked, 'delete_document', { ids: ['p1'], confirm: true })).data.code, 'tool_not_allowed')
  assert.equal((await viaCallTool(linked, 'list_comments')).data.code, 'tool_not_allowed')
  // Its call_api is the agent's limited one.
  const api = await tool(linked, 'call_api', { method: 'DELETE', path: `/v1/projects/${pid}/automations/x`, confirm: true })
  assert.equal(api.data.code, 'route_not_in_toolsets', JSON.stringify(api.data))
})
