// TES-281 follow-ups (WS-E): $trigger.previousAt for schedule triggers, and the approval state of automations an agent
// asked to enable (approved in the review queue, enabled directly by a person, or rejected), through HTTP and MCP.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-followups-01'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { automations } from '../src/automations/service.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { decideTask } from './task-helpers.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
test.after(() => h.cleanup())
const { pid, app } = h
const svc = automations(app)
let rpcId = 0
async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })).json
  const parsed = JSON.parse(r.result.content[0].text)
  assert.ok(!r.result.isError, `${name}: ${JSON.stringify(parsed)}`)
  return parsed
}
const api = (path: string) => `/v1/projects/${pid}/automations${path}`
const getAutomation = async (id: string) => (await h.call('GET', api(`/${id}`))).json.automation ?? (await h.call('GET', api(`/${id}`))).json
const external = (id: string) => ({ id, title: id, trigger: { type: 'manual' }, steps: [{ id: 'call', type: 'http.request', with: { url: 'https://example.test/hook', method: 'POST' } }] })

test('schedule: $trigger.previousAt is null on the first tick, then the previous tick; manual runs see the last tick', async () => {
  const { token } = app.admin.createToken({ projectId: pid, label: 'admin', permissions: ['admin'] })
  const access = resolveAccess({ kind: 'token', token, via: 'api' }, pid, () => undefined)
  const ctx = { access }
  const real = svc.engine.now
  const t0 = Date.parse('2026-11-09T05:30:00Z')
  let clock = t0
  svc.engine.now = () => clock
  try {
    svc.save(ctx, { id: 'digest', title: 'Digest', trigger: { type: 'schedule', everyMinutes: 60 }, steps: [{ id: 's', type: 'set', with: { since: { expr: '$trigger.previousAt' }, at: { expr: '$trigger.at' } } }] })
    svc.enable(ctx, 'digest')
    const tick = async (at: string) => { clock = Date.parse(at) + 1000; svc.engine.tick(); await svc.engine.drain() }
    await tick('2026-11-09T06:00:00Z')
    await tick('2026-11-09T07:00:00Z')
    const outputs = svc.runs(ctx, { automationId: 'digest' }).runs.reverse().map((r) => svc.getRun(ctx, r.id).steps[0].output)
    assert.deepEqual(outputs, [{ since: null, at: '2026-11-09T06:00:00.000Z' }, { since: '2026-11-09T06:00:00.000Z', at: '2026-11-09T07:00:00.000Z' }])
    const manual = await svc.run(ctx, 'digest', {})
    assert.deepEqual((manual.steps[0].output as { since: string }).since, '2026-11-09T07:00:00.000Z')
    // A manual run does not move previousAt of the next tick.
    await tick('2026-11-09T08:00:00Z')
    assert.equal((svc.getRun(ctx, svc.runs(ctx, { automationId: 'digest', limit: 1 }).runs[0].id).steps[0].output as { since: string }).since, '2026-11-09T07:00:00.000Z')
    // The registry describes it (agents and the Studio's expression completion read scopeSchema).
    const schedule = svc.triggerTypes().find((t) => t.type === 'schedule')!
    assert.ok((schedule.scopeSchema as { properties: Record<string, unknown> }).properties.previousAt)
  } finally { svc.engine.now = real }
})

test('approval state: approved in the review queue, enabled directly by a person, or rejected', async () => {
  const agent = await h.token(['content:read', 'content:write', 'automations:read', 'automations:write'])
  const pending = async (id: string) => {
    await tool(agent, 'upsert_automation', { definition: external(id) })
    const r = await tool(agent, 'set_automation_enabled', { enabled: true, id })
    assert.equal(r.enabled, false)
    assert.equal(r.approval.state, 'pending')
    const queue = (await h.call('GET', `/v1/projects/${pid}/tasks?kind=tool_call`)).json.tasks.map((t: any) => t.details)
    return queue.find((a: any) => a.tool === 'set_automation_enabled' && a.args.id === id)
  }

  // 1. The owner approves the request in the review queue: the approved call enables it.
  const req1 = await pending('approve-me')
  const approved = await decideTask(h.call, `/v1/projects/${pid}/tasks`, `call:${req1.id}`, { body: { decision: 'approve' } })
  assert.equal(approved.status, 200, JSON.stringify(approved.json))
  assert.equal(approved.json.task.status, 'approved')
  let a = await getAutomation('approve-me')
  assert.equal(a.enabled, true)
  assert.equal(a.approval.state, 'approved')
  assert.equal((await tool(agent, 'get_automation', { id: 'approve-me' })).approval.state, 'approved')

  // 2. The owner enables it directly while the request waits: approved, and the request leaves the queue.
  const req2 = await pending('enable-directly')
  const direct = await h.call('PATCH', api('/enable-directly'), { body: { enabled: true } })
  assert.equal(direct.status, 200, JSON.stringify(direct.json))
  a = await getAutomation('enable-directly')
  assert.equal(a.enabled, true)
  assert.equal(a.approval.state, 'approved')
  const settled = (await h.call('GET', `/v1/projects/${pid}/tasks?kind=tool_call&status=all`)).json.tasks.map((t: any) => t.details).find((x: any) => x.id === req2.id)
  assert.equal(settled.status, 'approved')
  assert.equal((await decideTask(h.call, `/v1/projects/${pid}/tasks`, `call:${req2.id}`, { body: { decision: 'approve' } })).json.error.code, 'task_closed')

  // 3. The owner rejects it: rejected, still disabled; asking again queues a new request.
  const req3 = await pending('reject-me')
  assert.equal((await decideTask(h.call, `/v1/projects/${pid}/tasks`, `call:${req3.id}`, { body: { decision: 'reject', comment: 'no' } })).status, 200)
  a = await getAutomation('reject-me')
  assert.equal(a.enabled, false)
  assert.equal(a.approval.state, 'rejected')
  assert.equal((await tool(agent, 'set_automation_enabled', { enabled: true, id: 'reject-me' })).approval.state, 'pending')
})

test('approval state: an enable the MCP agent policy queued is approved once, without a second request', async () => {
  const builder = await h.token(['content:read', 'content:write', 'automations:read', 'automations:write', 'automations:run'], { policy: { requireApproval: ['automations.manage', 'automations.run'] } })
  await tool(builder, 'upsert_automation', { definition: external('policy-queued') })
  const queued = await tool(builder, 'set_automation_enabled', { enabled: true, id: 'policy-queued' })
  assert.equal(queued.status, 'approval_required')
  const r = await decideTask(h.call, `/v1/projects/${pid}/tasks`, `call:${queued.approval.id}`, { body: { decision: 'approve' } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const a = await getAutomation('policy-queued')
  assert.equal(a.enabled, true, JSON.stringify(r.json))
  assert.equal(a.approval.state, 'approved')
  const open = (await h.call('GET', `/v1/projects/${pid}/tasks?kind=tool_call`)).json.tasks.map((t: any) => t.details).filter((x: any) => x.args?.id === 'policy-queued')
  assert.equal(open.length, 0)
})
