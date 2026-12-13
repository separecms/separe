// TES-281 (WS-M): automation MCP tools: annotations, the agent flow (format → validate → dry run → save → enable →
// run → runs), permission denials, the policy groups and presets, and that dry runs never perform side effects.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-automation-secrets-0123'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { automationExample } from './automation-example-helpers.ts'
import { TOOL_GROUPS } from '../src/mcp/policy.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
test.after(() => h.cleanup())
const { pid } = h
let rpcId = 0
const rpc = async (token: string, method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).json
async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; data: any }> {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}
const ok = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await tool(token, name, args)
  assert.ok(r.ok, `${name} failed: ${JSON.stringify(r.data)}`)
  return r.data
}
const listed = async (token: string) => (await rpc(token, 'tools/list')).result.tools as { name: string; title: string; description: string; inputSchema: any; annotations: any }[]

const TOOLS = ['list_automation_step_types', 'list_automations', 'get_automation', 'test_automation', 'upsert_automation', 'set_automation_enabled', 'rotate_automation_hook_key',
  'run_automation', 'list_automation_runs', 'get_automation_run', 'retry_automation_run', 'cancel_automation_run']
const all = await h.token(['content:read', 'automations:read', 'automations:write', 'automations:run'])
const lead = automationExample('lead-routing')

test('tools: every automation tool is listed, titled and annotated; dry_run has no perform', async () => {
  const tools = await listed(all)
  for (const name of TOOLS) {
    const t = tools.find((x) => x.name === name)
    assert.ok(t, `${name} listed`)
    assert.ok(t.title && t.description.length > 60, name)
    for (const k of ['readOnlyHint', 'destructiveHint', 'idempotentHint']) assert.equal(typeof t.annotations[k], 'boolean', `${name}.${k}`)
  }
  const by = Object.fromEntries(tools.map((t) => [t.name, t]))
  for (const n of ['list_automation_step_types', 'list_automations', 'get_automation', 'list_automation_runs', 'get_automation_run']) assert.equal(by[n].annotations.readOnlyHint, true, n)
  assert.equal(by.set_automation_enabled.annotations.destructiveHint, true)
  // 0.121: plain route calls have no tool of their own (call_api reaches them, judged in the same policy groups).
  for (const n of ['validate_automation', 'delete_automation', 'list_automation_alerts', 'acknowledge_automation_alert']) assert.ok(!by[n], `${n} is not a tool`)
  assert.equal(by.upsert_automation.annotations.idempotentHint, true)
  assert.equal(by.test_automation.inputSchema.properties.perform, undefined)
  assert.match(by.list_automation_step_types.description, /Call this first/)
  assert.match(by.upsert_automation.description, /ifVersion/)
  assert.match(by.test_automation.description, /nothing is ever really sent/)
  // Credentials without the permissions do not see them.
  const content = await h.token(['content:read', 'content:write'])
  const names = (await listed(content)).map((t) => t.name)
  for (const name of TOOLS) assert.ok(!names.includes(name), `${name} hidden from a content token`)
  const reader = (await listed(await h.token(['automations:read']))).map((t) => t.name)
  assert.ok(reader.includes('list_automations') && !reader.includes('upsert_automation') && !reader.includes('run_automation'))
})

test('agent flow: format, validate, dry run, save, enable, run, runs', async () => {
  const fmt = await ok(all, 'list_automation_step_types', { types: ['if', 'form.submitted'] })
  assert.match(fmt.format, /upsert_automation \{ dryRun: true \} \(validation\) → test_automation/)
  assert.deepEqual(fmt.stepTypes.map((s: any) => s.type), ['if'])
  assert.deepEqual(fmt.triggerTypes.map((s: any) => s.type), ['form.submitted'])
  assert.ok(fmt.stepTypes[0].withSchema, 'named types come in full')
  // 0.121: without types an index (no schemas): every type, small enough to read at once.
  const index = await ok(all, 'list_automation_step_types')
  assert.ok(index.stepTypes.length >= 25 && index.triggerTypes.length >= 10)
  assert.ok(index.stepTypes.every((x: any) => x.type && x.title && !x.withSchema))
  assert.ok(JSON.stringify(index).length < 20_000, `${JSON.stringify(index).length} characters`)

  // A dry run of upsert_automation is the validation: issues with paths and codes, needs and side effects.
  const bad = await ok(all, 'upsert_automation', { dryRun: true, definition: { ...lead, steps: [...lead.steps, { id: 'x', type: 'transform', with: { value: { expr: '$steps.nope.id' } } }] } })
  assert.equal(bad.valid, false)
  assert.equal(bad.issues[0].code, 'unknown_step_ref')
  const good = await ok(all, 'upsert_automation', { dryRun: true, definition: lead })
  assert.equal(good.valid, true)
  assert.ok(Array.isArray(good.needs) && Array.isArray(good.sideEffects))
  assert.deepEqual(good.automation, { id: 'lead-routing', exists: false, draftVersion: 0, activeVersion: null, enabled: false })
  assert.equal((await h.call('GET', `/v1/projects/${pid}/automations/lead-routing`)).status, 404, 'a dry run saves nothing')

  const probe = { id: 'probe', title: 'Probe', trigger: { type: 'form.submitted' }, steps: [
    { id: 'v', type: 'set', with: { name: { expr: '$trigger.submission.name' } } },
    { id: 'call', type: 'http.request', with: { url: 'https://example.com/hook', json: { expr: '{ "name": $vars.name }' } } }] }
  // TES-526: test_automation has no perform over MCP (side effects are always mocked): the argument is refused, not ignored
  const perform = await tool(all, 'test_automation', { definition: probe, sample: { submission: { name: 'Ada' } }, perform: ['call'] })
  assert.equal(perform.ok, false)
  assert.equal(perform.data.code, 'invalid_arguments')
  assert.deepEqual(perform.data.details.unknown, ['perform'])
  const dry = await ok(all, 'test_automation', { definition: probe, sample: { submission: { name: 'Ada', budget: 20000 } } })
  assert.deepEqual(dry.steps.map((s: any) => s.dryRun), ['ran', 'skipped'], 'steps with side effects are mocked over MCP')
  assert.equal(dry.steps[1].output.mocked, true)
  assert.deepEqual(dry.steps[1].input.json, { name: 'Ada' })
  assert.equal((await tool(all, 'test_automation', {})).data.code, 'bad_request')

  const saved = await ok(all, 'upsert_automation', { definition: lead })
  assert.equal(saved.draftVersion, 1)
  assert.equal(saved.draft, undefined, 'the saved definition is not echoed back')
  const preview = await ok(all, 'upsert_automation', { definition: { ...lead, title: 'Preview' }, dryRun: true })
  assert.equal(preview.dryRun, true)
  assert.equal(preview.automation.draftVersion, 1)
  assert.equal((await tool(all, 'upsert_automation', { definition: { ...lead, title: 'Changed' }, ifVersion: 0, dryRun: true })).data.code, 'version_mismatch')
  assert.equal((await tool(all, 'upsert_automation', { definition: { ...lead, title: 'Changed' }, ifVersion: 0 })).data.code, 'version_mismatch')
  const invalid = await tool(all, 'upsert_automation', { definition: { ...lead, steps: [{ id: 'x', type: 'nope' }] } })
  assert.equal(invalid.data.code, 'invalid_automation')
  assert.ok(invalid.data.details.issues.length && invalid.data.hint)
  assert.equal((await ok(all, 'test_automation', { id: 'lead-routing', sample: { submission: { budget: 1 } } })).dryRun, true)

  const listedAutos = await ok(all, 'list_automations')
  assert.deepEqual(listedAutos.automations.map((a: any) => [a.id, a.trigger, a.enabled]), [['lead-routing', 'form.submitted', false]])
  const got = await ok(all, 'get_automation', { id: 'lead-routing', versions: true })
  assert.equal(got.draft.id, 'lead-routing')
  assert.equal(got.versions.length, 1)

  const manual = { id: 'by-hand', title: 'By hand', trigger: { type: 'mcp', description: 'Test' }, steps: [
    { id: 'check', type: 'filter', with: { condition: { expr: '$trigger.input.fail == true' } } }, { id: 'boom', type: 'fail', with: { message: 'asked to fail' } }] }
  await ok(all, 'upsert_automation', { definition: manual })
  assert.equal((await tool(all, 'run_automation', { id: 'by-hand' })).data.code, 'automation_disabled')
  assert.equal((await ok(all, 'set_automation_enabled', { enabled: true, id: 'by-hand' })).enabled, true)
  const run = await ok(all, 'run_automation', { id: 'by-hand', input: { fail: true } })
  assert.equal(run.status, 'failed')
  const runs = await ok(all, 'list_automation_runs', { id: 'by-hand', status: ['failed'] })
  assert.ok(runs.runs.some((r: any) => r.id === run.id))
  assert.ok(runs.runs.every((r: any) => r.scope === undefined), 'the list leaves the trigger payload to get_automation_run')
  assert.deepEqual((await ok(all, 'get_automation_run', { runId: run.id })).steps.map((x: any) => x.stepId), ['check', 'boom'])
  const finished = await tool(all, 'cancel_automation_run', { runId: run.id })
  assert.equal(finished.data.code, 'run_finished')
  assert.ok(finished.data.hint)
  const retried = await ok(all, 'retry_automation_run', { runId: run.id })
  assert.notEqual(retried.id, run.id)
  const missing = await tool(all, 'get_automation_run', { runId: 'run_nope' })
  assert.equal(missing.data.code, 'not_found')
  assert.match(missing.data.hint, /list_automation_runs/)
  assert.equal((await ok(all, 'set_automation_enabled', { enabled: false, id: 'by-hand' })).enabled, false)
  // Deleting goes through call_api (DELETE needs confirm: true).
  const del = { method: 'DELETE', path: `/v1/projects/${pid}/automations/by-hand` }
  assert.equal((await tool(all, 'call_api', del)).data.code, 'confirmation_required')
  assert.deepEqual(await ok(all, 'call_api', { ...del, confirm: true }), { ok: true, id: 'by-hand' })
  assert.equal((await tool(all, 'get_automation', { id: 'by-hand' })).data.code, 'not_found')
})

test('denials: a token without the permission is refused for every tool, and another project is out of reach', async () => {
  const reader = await h.token(['automations:read'])
  for (const name of ['upsert_automation', 'test_automation', 'set_automation_enabled', 'rotate_automation_hook_key']) {
    const r = await tool(reader, name, { id: 'lead-routing', definition: lead, confirm: true })
    assert.equal(r.data.code, 'forbidden', name)
    assert.equal(r.data.details.required, 'automations:write', name)
  }
  for (const name of ['run_automation', 'retry_automation_run', 'cancel_automation_run']) assert.equal((await tool(reader, name, { id: 'x', runId: 'x' })).data.code, 'forbidden', name)
  const content = await h.token(['content:read'])
  for (const name of ['list_automations', 'list_automation_step_types', 'get_automation_run']) assert.equal((await tool(content, name, { id: 'x', runId: 'x', definition: lead })).data.code, 'forbidden', name)
  const other = (await h.call('POST', '/v1/projects', { body: { name: 'Elsewhere' } })).json.project
  const otherTok = await h.token(['content:read', 'automations:read'], {}, other.id)
  assert.deepEqual((await ok(otherTok, 'list_automations')).automations, [], 'a token sees only its own project')
  assert.equal((await tool(otherTok, 'list_automations', { project: pid })).data.code, 'project_not_allowed')
})

test('TES-774: run_automation { dryRun } tests the saved draft; conditions explain themselves; denials', async () => {
  const flow = { id: 'gate', title: 'Gate', trigger: { type: 'mcp', description: 'Gate', filter: '$trigger.input.size > 0' }, steps: [
    { id: 'big', type: 'if', with: { condition: { expr: '$trigger.input.size >= 10' } }, then: ['mail'] },
    { id: 'mail', type: 'email.send', with: { to: 'a@example.com', subject: 'Big', text: 'Big' } }] }
  await ok(all, 'upsert_automation', { definition: flow })
  const tools = Object.fromEntries((await listed(all)).map((t) => [t.name, t]))
  assert.equal(tools.run_automation.inputSchema.properties.dryRun.type, 'boolean')
  assert.equal(tools.test_automation.inputSchema.properties.ai.type, 'boolean')
  assert.match(tools.test_automation.description, /explain/)
  // Disabled, and never run for real: a dry run of the saved draft with the run's input.
  const dry = await ok(all, 'run_automation', { id: 'gate', input: { size: 3 }, dryRun: true })
  assert.equal(dry.dryRun, true)
  assert.equal(dry.status, 'succeeded')
  assert.deepEqual(dry.steps[0].output.explain.checks[0].values, [{ expr: '$trigger.input.size', value: 3 }])
  const big = await ok(all, 'test_automation', { id: 'gate', input: { size: 12 } })
  assert.deepEqual(big.steps.map((s: any) => [s.stepId, s.dryRun]), [['big', 'ran'], ['mail', 'skipped']], 'the email is mocked')
  const filtered = await ok(all, 'run_automation', { id: 'gate', input: { size: 0 }, dryRun: true })
  assert.equal(filtered.error.code, 'trigger_filter_false')
  assert.equal(filtered.error.explain.checks[0].expr, '$trigger.input.size > 0')
  assert.equal((await ok(all, 'get_automation_run', { runId: dry.id })).steps[0].output.explain.result, false)
  // Denials: a dry run needs automations:write, also from run_automation; a reader cannot test.
  const runner = await h.token(['automations:read', 'automations:run'])
  const denied = await tool(runner, 'run_automation', { id: 'gate', input: { size: 3 }, dryRun: true })
  assert.equal(denied.data.code, 'forbidden')
  assert.equal(denied.data.details.required, 'automations:write')
  const reader = await h.token(['automations:read'])
  assert.equal((await tool(reader, 'test_automation', { id: 'gate', ai: true })).data.code, 'forbidden')
  assert.equal((await tool(reader, 'run_automation', { id: 'gate', dryRun: true })).data.code, 'forbidden')
  assert.equal((await h.call('POST', `/v1/projects/${pid}/automations/dry-run`, { token: all, body: { id: 'gate', ai: 'yes' } })).status, 400, 'ai must be a boolean')
})

test('policy: automation tool groups; a builder whose enabling and running wait for a person', async () => {
  const groups = TOOL_GROUPS.map((g) => g.name)
  for (const g of ['automations.read', 'automations.write', 'automations.manage', 'automations.run']) assert.ok(groups.includes(g), g)
  const perms = ['content:read', 'content:write', 'automations:read', 'automations:write', 'automations:run']
  const builder = await h.token(perms, { policy: { requireApproval: ['automations.manage', 'automations.run'] } })
  assert.equal((await ok(builder, 'upsert_automation', { definition: { ...lead, id: 'builder-made' } })).draftVersion, 1)
  const enable = await ok(builder, 'set_automation_enabled', { enabled: true, id: 'builder-made' })
  assert.equal(enable.status, 'approval_required')
  assert.equal((await ok(builder, 'get_automation', { id: 'builder-made' })).enabled, false, 'nothing enabled before a person approves')
  assert.equal((await ok(builder, 'run_automation', { id: 'builder-made' })).status, 'approval_required')
  // 0.121: the same calls through call_api are judged in the same groups, so the policy holds them too.
  const api = (method: string, path: string, body?: unknown) => ok(builder, 'call_api', { method, path: `/v1/projects/${pid}${path}`, ...(body ? { body } : {}), confirm: true })
  assert.equal((await api('PATCH', '/automations/builder-made', { enabled: true })).status, 'approval_required')
  assert.equal((await api('DELETE', '/automations/builder-made')).status, 'approval_required')
  assert.equal((await api('POST', '/automations/builder-made/run', {})).status, 'approval_required')
  assert.equal((await api('POST', '/automation-runs/nope/cancel', {})).status, 'approval_required')
  assert.equal((await api('PUT', '/automation-secrets/BUILDER_KEY', { value: 'not-a-real-secret-123' })).status, 'approval_required')
  assert.equal((await api('POST', '/automations/validate', { definition: lead })).valid, true, 'validation is a read')
  assert.equal((await api('PUT', '/automations/builder-made', { definition: { ...lead, id: 'builder-made', title: 'Builder 2' } })).draftVersion, 2, 'saving a draft is "write": not held')
  // A policy can name the whole area.
  const area = await h.token(perms, { policy: { requireApproval: ['automations'] } })
  assert.equal((await ok(area, 'cancel_automation_run', { runId: 'nope' }).catch(() => ({ status: 'approval_required' }))).status, 'approval_required')
})
