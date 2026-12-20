// 0.121 (workstream E): the flows area as an agent and a website use it: forms, submissions, tasks, email, webhooks.
// One test per fix of the pass: policy groups of call_api routes, a held call that can be withdrawn, lean answers and
// errors that say what to do next.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
test.after(() => h.cleanup())
const { pid } = h
let rpcId = 0
async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; data: any }> {
  const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })).json
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}

const created = await h.call('POST', `/v1/projects/${pid}/forms`, { body: { title: 'Callbacks', typeName: 'callback', fields: [
  { name: 'name', type: 'string', required: true }, { name: 'email', type: 'email', required: true }, { name: 'consent', type: 'boolean', title: 'I agree', required: true, consent: true }] } })
assert.equal(created.status, 201, created.text)
const intake = `/p/${pid}/v1/forms/production/callback`
const submitted = await h.call('POST', intake, { anonymous: true, body: { name: 'Ada', email: 'ada@example.com', consent: true } })
assert.equal(submitted.status, 201, submitted.text)
const subId: string = submitted.json.id
const triage = ['content:read', 'content:private-fields', 'content:write', 'content:publish'] // TES-865: submissions need content:private-fields

test('the public intake: refusals carry a hint (unknown form, missing consent)', async () => {
  const unknown = await h.call('POST', `/p/${pid}/v1/forms/production/nope`, { anonymous: true, body: {} })
  assert.equal(unknown.status, 404)
  assert.equal(unknown.json.error.code, 'form_not_found')
  assert.match(unknown.json.error.hint, /form name and dataset/)
  const consent = await h.call('POST', intake, { anonymous: true, body: { name: 'Bo', email: 'bo@example.com' } })
  assert.equal(consent.json.error.code, 'consent_required')
  assert.match(consent.json.error.hint, /consent: true/)
})

test('submissions over MCP: lean summaries, hints on unknown ids and statuses, notes in the forms group', async () => {
  const tok = await h.token(triage, { types: { read: ['*', 'callback'] } })
  const summary = (await tool(tok, 'list_submissions', {})).data.forms.find((f: any) => f.type === 'callback')
  assert.ok(summary && summary.byStatus && summary.statuses === undefined, 'status values are in the description, counts in byStatus')
  const missing = await tool(tok, 'update_submission_status', { type: 'callback', ids: ['nope'], status: 'spam' })
  assert.equal(missing.data.code, 'not_found')
  assert.match(missing.data.hint, /list_submissions/)
  const bad = await tool(tok, 'update_submission_status', { type: 'callback', ids: [subId], status: 'bogus' })
  assert.equal(bad.data.code, 'invalid_status')
  assert.ok(bad.data.hint && bad.data.details.allowed.includes('new'))
  const note = await tool(tok, 'add_submission_note', { type: 'callback', id: 'nope', text: 'x' })
  assert.equal(note.data.code, 'not_found')
  assert.ok(note.data.hint)
  // A policy on the forms group holds triage and notes by tool and by call_api alike; "schema" does not.
  const held = await h.token(triage, { types: { read: ['*', 'callback'] }, policy: { requireApproval: ['forms'] } })
  assert.equal((await tool(held, 'add_submission_note', { type: 'callback', id: subId, text: 'Called back' })).data.status, 'approval_required')
  assert.equal((await tool(held, 'call_api', { method: 'PATCH', path: `/p/${pid}/v1/forms/production/callback/submissions`, body: { ids: [subId], status: 'spam' } })).data.status, 'approval_required')
  const schemaHeld = await h.token(triage, { types: { read: ['*', 'callback'] }, policy: { requireApproval: ['schema'] } })
  const patched = await tool(schemaHeld, 'call_api', { method: 'PATCH', path: `/p/${pid}/v1/forms/production/callback/submissions`, body: { ids: [subId], status: 'in_progress' } })
  assert.equal(patched.ok, true, JSON.stringify(patched.data))
  assert.equal(patched.data.updated, 1)
})

test('tasks: an agent withdraws its own held call although its policy holds every write; approving still waits', async () => {
  const agent = await h.token(triage, { types: { read: ['*', 'callback'] }, policy: { requireApproval: ['writes'] } })
  const call = await tool(agent, 'update_submission_status', { type: 'callback', ids: [subId], status: 'resolved' })
  assert.equal(call.data.status, 'approval_required')
  const id = `call:${call.data.approval.id}`
  const approve = await tool(agent, 'decide_task', { id, decision: 'approve' })
  assert.equal(approve.data.status, 'approval_required', 'deciding is a write the policy holds')
  const cancel = await tool(agent, 'decide_task', { id, decision: 'cancel' })
  assert.equal(cancel.ok, true, JSON.stringify(cancel.data))
  assert.equal(cancel.data.status, 'cancelled')
  // Another credential cannot withdraw it, and an unknown id says where the list is.
  const other = await h.token(triage, { policy: { requireApproval: ['writes'] } })
  const missing = await tool(other, 'decide_task', { id: 'call:apr_nope', decision: 'cancel' })
  assert.equal(missing.data.code, 'not_found')
  assert.match(missing.data.hint, /list_tasks/)
})

test('email, webhooks and client details: refusals carry a hint', async () => {
  const unsuppress = await h.call('DELETE', `/v1/projects/${pid}/email/suppressions/${encodeURIComponent('nobody@example.com')}`)
  assert.equal(unsuppress.status, 404)
  assert.match(unsuppress.json.error.hint, /Nothing to do/)
  const email = await h.call('GET', `/v1/projects/${pid}/email/messages/eml_nope`)
  assert.equal(email.status, 404)
  assert.ok(email.json.error.hint)
  for (const [m, p] of [['PATCH', '/hooks/whk_nope'], ['DELETE', '/hooks/whk_nope'], ['POST', '/hooks/whk_nope/test'], ['GET', '/hooks/whk_nope/deliveries'], ['POST', '/hooks/deliveries/dlv_nope/retry']] as const) {
    const r = await h.call(m, `/v1/projects/${pid}${p}`, { body: m === 'GET' || m === 'DELETE' ? undefined : {} })
    assert.equal(r.status, 404, `${m} ${p}`)
    assert.match(r.json.error.hint, /GET \/v1\/projects\/<project>\/hooks/, `${m} ${p}`)
  }
  // Denied: a webhook is admin work, also through call_api.
  const editor = await h.token(['content:read', 'content:write'])
  assert.equal((await tool(editor, 'call_api', { method: 'GET', path: `/v1/projects/${pid}/hooks` })).data.code, 'forbidden')
  assert.equal((await tool(editor, 'call_api', { method: 'GET', path: `/v1/projects/${pid}/client-details` })).data.code, 'forbidden')
})

// ---------------------------------------------------------------- round 2: the audit's work orders for E
test('HTTP-2: one switch for an automation (PATCH { enabled }); the enable and disable routes are gone', async () => {
  const A = `/v1/projects/${pid}/automations`
  const def = { id: 'switch-me', title: 'Switch me', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'set', with: { x: 1 } }] }
  assert.equal((await h.call('PUT', `${A}/switch-me`, { body: { definition: def } })).status, 200)
  assert.equal((await h.call('PATCH', `${A}/switch-me`, { body: { enabled: true } })).json.enabled, true)
  assert.equal((await h.call('PATCH', `${A}/switch-me`, { body: { enabled: false } })).json.enabled, false)
  const bad = await h.call('PATCH', `${A}/switch-me`, { body: { title: 'x' } })
  assert.equal(bad.status, 400)
  assert.match(bad.json.error.hint, /PUT/)
  assert.equal((await h.call('PATCH', `${A}/switch-me`, { body: { enabled: false, version: 1 } })).status, 400, 'a version goes with enabled: true')
  for (const p of ['enable', 'disable']) assert.equal((await h.call('POST', `${A}/switch-me/${p}`, { body: {} })).status, 404, p)
  // Denied without automations:write; the MCP tool uses the same route.
  const reader = await h.token(['content:read', 'automations:read'])
  assert.equal((await h.call('PATCH', `${A}/switch-me`, { token: reader, body: { enabled: true } })).status, 403)
  const writer = await h.token(['content:read', 'automations:read', 'automations:write'])
  assert.equal((await tool(writer, 'set_automation_enabled', { id: 'switch-me', enabled: true })).data.enabled, true)
})

test('module off: an automation tool answers module_disabled with how to turn it on, not "unknown tool"', async () => {
  const { setProjectModules } = await import('../src/modules.ts')
  const tok = await h.token(['content:read', 'automations:read'])
  setProjectModules(h.app, pid, { automations: false })
  try {
    const r = await tool(tok, 'list_automations', {})
    assert.equal(r.ok, false)
    assert.equal(r.data.code, 'module_disabled', JSON.stringify(r.data))
    assert.ok(r.data.hint)
  } finally { setProjectModules(h.app, pid, { automations: null }) }
})

test('HTTP-3: email settings at …/email at every level; the instance test lives with them, the status twin is gone', async () => {
  assert.equal((await h.call('GET', `/v1/projects/${pid}/email`)).json.settings.provider, 'inherit')
  assert.equal((await h.call('PATCH', `/v1/projects/${pid}/email?dryRun=true`, { body: { rateLimitPerHour: 100 } })).status, 200)
  assert.equal((await h.call('GET', `/v1/projects/${pid}/email/settings`)).status, 404)
  const inst = await h.call('GET', '/v1/instance/email')
  assert.ok(inst.json.effective && inst.json.source && inst.json.log, 'GET is the status too')
  assert.equal((await h.call('GET', '/v1/instance/email/status')).status, 404)
  const test = await h.call('POST', '/v1/instance/email/test', { body: {} })
  assert.equal(test.status, 200, test.text)
  assert.equal(test.json.ok, true)
  // Denied: an editor token reads no project email settings, and the instance routes are for instance admins.
  const editor = await h.token(['content:read', 'content:write'])
  assert.equal((await h.call('GET', `/v1/projects/${pid}/email`, { token: editor })).status, 403)
  assert.ok([401, 403].includes((await h.call('POST', '/v1/instance/email/test', { token: editor, body: {} })).status))
})

test('SIZE-5: list_email_messages answers one page of 20 by default', async () => {
  const tok = await h.token(['content:read', 'email:read'])
  const r = await tool(tok, 'list_email_messages', {})
  assert.equal(r.ok, true, JSON.stringify(r.data))
  assert.equal(r.data.pageSize, 20)
})

test('DEAD-7: the clientDetails manual is one text at every level', async () => {
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'dead-7' } })).json.secret
  const project = await tool(pat, 'get_settings', { section: 'clientDetails', about: true })
  const instance = await tool(pat, 'get_settings', { scope: 'instance', section: 'clientDetails', about: true })
  assert.equal(project.ok && instance.ok, true, JSON.stringify([project.data, instance.data]))
  assert.match(JSON.stringify(project.data), /client details \(TES-700\)/)
  const about = (d: unknown) => JSON.stringify(d).match(/client details \(TES-700\)[^"]*/)?.[0]
  assert.equal(about(project.data), about(instance.data))
})

test('tasks: lists are short by default on both paths (no approval preview); full and one task carry it', async () => {
  const agent = await h.token(triage, { types: { read: ['*', 'callback'] }, policy: { requireApproval: ['writes'] } })
  const held = await tool(agent, 'add_submission_note', { type: 'callback', id: subId, text: 'Held note' })
  const id = `call:${held.data.approval.id}`
  const find = (tasks: { id: string }[]) => tasks.find((t) => t.id === id) as any
  const viaMcp = find((await tool(agent, 'list_tasks', { kind: ['tool_call'] })).data.tasks)
  const viaRoute = find((await h.call('GET', `/v1/projects/${pid}/tasks?kind=tool_call`, { token: agent })).json.tasks)
  assert.deepEqual(viaMcp, viaRoute, 'MCP and HTTP answer the same')
  assert.equal(viaMcp.details.preview, undefined)
  assert.ok(viaMcp.details.tool && 'result' in viaMcp.details, 'what an agent checks stays')
  assert.ok(find((await tool(agent, 'list_tasks', { kind: ['tool_call'], full: true })).data.tasks).details.preview)
  assert.ok(find((await h.call('GET', `/v1/projects/${pid}/tasks?kind=tool_call&full=1`, { token: agent })).json.tasks).details.preview)
  assert.ok((await h.call('GET', `/v1/projects/${pid}/tasks/${encodeURIComponent(id)}`, { token: agent })).json.task.details.preview)
})

test('webhooks: the secret once, next to the webhook, for people; an agent\'s webhook waits for approval and its secret stays out of Tasks', async () => {
  const r = await h.call('POST', `/v1/projects/${pid}/hooks`, { body: { url: 'https://hooks.example.com/e' } })
  assert.equal(r.status, 201)
  assert.equal(typeof r.json.secret, 'string')
  assert.ok(!('secret' in r.json.hook) && r.json.hook.secretSet === true)
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'hooks' } })).json.secret
  // TES-856: webhooks are approval tier: the agent's call waits for a person and runs once approved.
  const viaAgent = await tool(pat, 'call_api', { method: 'POST', path: `/v1/projects/${pid}/hooks`, body: { url: 'https://hooks.example.com/f' } })
  assert.equal(viaAgent.ok, true, JSON.stringify(viaAgent.data))
  assert.equal(viaAgent.data.status, 'approval_required', JSON.stringify(viaAgent.data))
  const decided = await h.call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [`call:${viaAgent.data.approval.id}`], decision: 'approve' } })
  assert.equal(decided.json.ok, 1, decided.text)
  // The approved call created the webhook with its secret; the result in Tasks never shows the secret's value.
  const ran = agents(h.app).credentials.approval(viaAgent.data.approval.id)!.result as any
  assert.equal(typeof ran.secret, 'string')
  assert.ok(!('secret' in ran.hook) && ran.hook.secretSet === true)
  const task = (await tool(pat, 'list_tasks', { kind: ['tool_call'], status: 'all', full: true })).data.tasks.find((t: any) => t.id === `call:${viaAgent.data.approval.id}`)
  assert.equal(task.status, 'approved')
  assert.equal(task.details.result.hook.secretSet, true)
  assert.ok(!JSON.stringify(task).includes(ran.secret), 'the secret stays out of Tasks')
})
