// TES-281 (WS-F 0.10), 0.17 (WS-C): automation approval steps in the Tasks queue: GET /v1/projects/:pid/tasks
// (kind=automation_step, mine, status, documentId), GET …/tasks/step:<id>, POST …/tasks/step:<id>/decide, and the MCP
// tools list_tasks / decide_task. Denials: anonymous, a viewer, a non-assignee editor, an agent without allowAgents
// (approval_needs_person), another project's token, deciding twice (task_closed).
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { automations } from '../src/automations/service.ts'
import { automationExamples } from './automation-example-helpers.ts'
import { decideTask } from './task-helpers.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
test.after(() => { try { automations(h.app).engine.stop() } catch { /* closed */ } h.cleanup() })
const { call, pid } = h
const A = `/v1/projects/${pid}`
const project = h.app.project(pid)
h.app.schemas.save(pid, { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } as never, { via: 'code', author: 'test' })
const ownerUser = h.app.admin.userByEmail('owner@sec.test')!
const ownerAccess = h.app.identity.userAccess(pid, ownerUser)!
h.app.content.actions({ project, ds: h.app.dataset(project), access: ownerAccess }, [{ actionType: 'create', type: 'post', id: 'post1', attributes: { title: 'Hello' } }, { actionType: 'publish', id: 'post1' }] as never)

const editor = await h.member('editor@tasks.test', 'editor')
const editor2 = await h.member('editor2@tasks.test', 'editor')
const viewer = await h.member('viewer@tasks.test', 'viewer')
const agentTok = await h.token(['content:read', 'automations:read', 'automations:run'])
const readerTok = await h.token(['content:read', 'automations:read'])
const other = (await call('POST', '/v1/projects', { body: { name: 'Other tasks' } })).json.project
const otherTok = await h.token(['content:read', 'automations:read', 'automations:run'], {}, other.id)
const asEditor = { cookie: editor.cookie, csrf: editor.csrf }

const approvalDef = (id: string, w: Record<string, unknown>) => ({ id, title: id, trigger: { type: 'manual', on: ['document'], types: ['post'] }, steps: [
  { id: 'approve', type: 'approval', with: { title: { expr: '"Publish " + $trigger.document.title + "?"' }, ...w } },
] })
async function start(def: Record<string, unknown>, documentId = 'post1') {
  assert.equal((await call('PUT', `${A}/automations/${def.id}`, { body: { definition: def } })).status, 200)
  assert.equal((await call('PATCH', `${A}/automations/${def.id}`, { body: { enabled: true } })).status, 200)
  const r = await call('POST', `${A}/automations/${def.id}/run`, { body: { documentId } })
  assert.equal(r.status, 202, r.text)
  assert.equal(r.json.status, 'waiting')
  return r.json as { id: string; waiting: { taskId: string; kind: string } }
}

const T = `${A}/tasks`
const S = (id: string) => `${T}/${encodeURIComponent('step:' + id)}`
const ids = (r: { json: { tasks: { id: string }[] } }) => r.json.tasks.map((t) => t.id)

test('HTTP: assignees list and decide their tasks; the run continues', async () => {
  const r = await start(approvalDef('needs-editor', { assignees: { users: [editor.user.id] }, form: { type: 'object', properties: { reason: { type: 'string' } } } }))
  assert.equal(r.waiting.kind, 'approval')
  const list = await call('GET', `${T}?kind=automation_step&mine=1`, asEditor)
  assert.equal(list.status, 200, list.text)
  assert.equal(list.headers.get('cache-control'), 'private, no-store')
  assert.equal(list.json.open, 1)
  assert.equal(list.json.tasks[0].id, `step:${r.waiting.taskId}`)
  assert.equal(list.json.tasks[0].kind, 'automation_step')
  assert.equal(list.json.tasks[0].canDecide, true)
  assert.equal(list.json.tasks[0].title, 'Publish Hello?')
  assert.equal(list.json.tasks[0].document.id, 'post1')
  assert.equal(list.json.tasks[0].details.runId, r.id)
  assert.equal((await call('GET', S(r.waiting.taskId), asEditor)).json.task.status, 'open')
  assert.equal((await call('GET', `${T}?status=bogus`, asEditor)).status, 400)
  assert.equal((await call('GET', `${T}?kind=bogus`, asEditor)).status, 400)
  assert.equal((await call('GET', `${T}?pageSize=abc`, asEditor)).status, 400)
  assert.equal((await call('GET', `${T}?pageSize=5000`, asEditor)).status, 200, 'TES-316 H10: list limits above the cap are capped')

  // Bad bodies, a non-assignee editor, an agent.
  assert.equal((await decideTask(call, T, 'step:' + r.waiting.taskId, { ...asEditor, body: { decision: 'maybe' } })).status, 400)
  const notMine = await decideTask(call, T, 'step:' + r.waiting.taskId, { cookie: editor2.cookie, csrf: editor2.csrf, body: { decision: 'approve' } })
  assert.equal(notMine.status, 403)
  assert.equal(notMine.json.error.code, 'forbidden')
  const agent = await decideTask(call, T, 'step:' + r.waiting.taskId, { token: agentTok, body: { decision: 'approve' } })
  assert.equal(agent.status, 403)
  assert.equal(agent.json.error.code, 'approval_needs_person')
  assert.ok(agent.json.error.hint)

  const ok = await decideTask(call, T, 'step:' + r.waiting.taskId, { ...asEditor, body: { decision: 'approve', comment: 'Fine', input: { reason: 'ok' } } })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.task.status, 'approved')
  assert.equal(ok.json.task.canDecide, false)
  const twice = await decideTask(call, T, 'step:' + r.waiting.taskId, { ...asEditor, body: { decision: 'reject' } })
  assert.equal(twice.status, 409)
  assert.equal(twice.json.error.code, 'task_closed')
  await automations(h.app).engine.drain()
  const done = await call('GET', `${A}/automation-runs/${r.id}`)
  assert.equal(done.json.status, 'succeeded')
  assert.equal(done.json.steps[0].output.decision, 'approved')
  assert.equal(done.json.steps[0].output.comment, 'Fine')
})

test('HTTP denials: anonymous, viewers, other projects, the module off', async () => {
  const r = await start(approvalDef('needs-admin', { assignees: { roles: ['admin'] } }))
  assert.equal((await call('GET', T, { anonymous: true })).status, 401)
  assert.equal((await decideTask(call, T, 'step:' + r.waiting.taskId, { anonymous: true, body: { decision: 'approve' } })).status, 401)
  const v = { cookie: viewer.cookie, csrf: viewer.csrf }
  assert.deepEqual(ids(await call('GET', `${T}?kind=automation_step`, v)), [])
  assert.equal((await call('GET', S(r.waiting.taskId), v)).status, 404)
  assert.equal((await call('GET', S(r.waiting.taskId), { token: otherTok })).status, 404) // another project's token (TES-743: as for an unknown project)
  assert.equal((await decideTask(call, T, 'step:' + r.waiting.taskId, { token: otherTok, body: { decision: 'approve' } })).status, 404) // TES-743
  assert.equal((await call('GET', `/v1/projects/${other.id}/tasks/${encodeURIComponent('step:' + r.waiting.taskId)}`, { token: otherTok })).status, 404)
  assert.equal((await call('GET', S('task_nope'))).status, 404)
  assert.equal((await call('GET', `${T}/nonsense`)).status, 404)
  // With the automations module off for the project, its tasks disappear.
  assert.equal((await call('PATCH', `${A}/modules`, { body: { modules: { automations: false } } })).status, 200)
  assert.deepEqual(ids(await call('GET', `${T}?kind=automation_step`)), [])
  assert.equal((await call('GET', S(r.waiting.taskId))).status, 404)
  assert.equal((await call('PATCH', `${A}/modules`, { body: { modules: { automations: null } } })).status, 200)
  // The owner may always decide.
  assert.equal((await decideTask(call, T, 'step:' + r.waiting.taskId, { body: { decision: 'reject' } })).json.task.status, 'rejected')
})

// ------------------------------------------------------------------------------------------------ MCP
let rpcId = 0
async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; data: any }> {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })).json
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}

test('MCP: list_tasks and decide_task follow the allowAgents rule', async () => {
  const tools = (await call('POST', '/mcp?toolsets=all', { token: agentTok, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' } })).json.result.tools as any[]
  const list = tools.find((t) => t.name === 'list_tasks')
  const decide = tools.find((t) => t.name === 'decide_task')
  assert.ok(list && decide)
  assert.equal(list.annotations.readOnlyHint, true)
  assert.equal(decide.annotations.destructiveHint, true)
  assert.equal(decide.annotations.readOnlyHint, false)
  assert.deepEqual(decide.inputSchema.required, ['decision']) // `id` or `ids` (TES-796)
  assert.ok(decide.inputSchema.properties.id && decide.inputSchema.properties.ids && decide.inputSchema.properties.dryRun)

  const people = await start(approvalDef('people-only', { assignees: { roles: ['editor'] } }))
  const agents = await start(approvalDef('agents-ok', { assignees: { roles: ['editor'] }, allowAgents: true }))
  const mine = await tool(agentTok, 'list_tasks', { mine: true, kind: ['automation_step'] })
  assert.ok(mine.ok, JSON.stringify(mine.data))
  assert.deepEqual(mine.data.tasks.map((t: any) => t.id), [`step:${agents.waiting.taskId}`])
  const denied = await tool(agentTok, 'decide_task', { id: `step:${people.waiting.taskId}`, decision: 'approve' })
  assert.equal(denied.ok, false)
  assert.equal(denied.data.code, 'approval_needs_person')
  const okd = await tool(agentTok, 'decide_task', { id: `step:${agents.waiting.taskId}`, decision: 'approve', comment: 'The user asked me to' })
  assert.ok(okd.ok, JSON.stringify(okd.data))
  assert.equal(okd.data.status, 'approved')
  const again = await tool(agentTok, 'decide_task', { id: `step:${agents.waiting.taskId}`, decision: 'approve' })
  assert.equal(again.data.code, 'task_closed')
  await decideTask(call, T, 'step:' + people.waiting.taskId, { body: { decision: 'reject' } })
  assert.ok(automationExamples().some((d) => d.id === 'approve-before-publishing'))
})

test('TES-301: the documentId filter (HTTP, MCP) returns only the tasks about one document; denials still apply', async () => {
  h.app.content.actions({ project, ds: h.app.dataset(project), access: ownerAccess }, [{ actionType: 'create', type: 'post', id: 'post2', attributes: { title: 'Second' } }, { actionType: 'publish', id: 'post2' }] as never)
  const one = await start(approvalDef('doc-filter-1', { assignees: { users: [editor.user.id] }, allowAgents: true }), 'post1')
  const two = await start(approvalDef('doc-filter-2', { assignees: { users: [editor.user.id] }, allowAgents: true }), 'post2')
  const forTwo = await call('GET', `${T}?mine=1&documentId=post2`, asEditor)
  assert.equal(forTwo.status, 200, forTwo.text)
  assert.deepEqual(ids(forTwo), [`step:${two.waiting.taskId}`])
  assert.ok(ids(await call('GET', `${T}?mine=1&documentId=post1`, asEditor)).includes(`step:${one.waiting.taskId}`))
  assert.ok(!ids(await call('GET', `${T}?mine=1&documentId=post1`, asEditor)).includes(`step:${two.waiting.taskId}`))
  assert.deepEqual(ids(await call('GET', `${T}?documentId=nope`, { token: readerTok })), [])
  // Denials: editor2 sees none of editor's tasks, another project's token, anonymous.
  assert.deepEqual(ids(await call('GET', `${T}?mine=1&documentId=post2`, { cookie: editor2.cookie, csrf: editor2.csrf })), [])
  assert.ok([401, 403, 404].includes((await call('GET', `${T}?documentId=post2`, { token: otherTok })).status))
  assert.equal((await call('GET', `${T}?documentId=post2`, { anonymous: true })).status, 401)
  // MCP: the same filter.
  const mcp = await tool(agentTok, 'list_tasks', { documentId: 'post2' })
  assert.ok(mcp.ok, JSON.stringify(mcp.data))
  assert.deepEqual(mcp.data.tasks.map((t: { id: string }) => t.id), [`step:${two.waiting.taskId}`])
  for (const r of [one, two]) await decideTask(call, T, 'step:' + r.waiting.taskId, { ...asEditor, body: { decision: 'reject' } })
})
