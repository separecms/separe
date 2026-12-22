// TES-699: the preview of a held tool call in Tasks › Requests: every tool gets its title, what it does, how strong it
// is and its arguments as labelled values; set_automation_enabled adds the automation, its trigger and its steps.
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-call-preview-0001'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { argLabel, callPreview } from '../src/agent/call-preview.ts'
import { agents } from '../src/agent/index.ts'
import './all-modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const { pid } = h
let rpcId = 0
async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })).json
  return JSON.parse(r.result.content[0].text)
}
const requests = async (token?: string) => (await h.call('GET', `/v1/projects/${pid}/tasks?kind=tool_call&full=1`, token ? { token } : {})).json.tasks

test('argument labels read as words', () => {
  assert.equal(argLabel('ifVersion'), 'If version')
  assert.equal(argLabel('project_ids'), 'Project ids')
  assert.equal(argLabel('id'), 'Id')
})

test('enabling an automation: the request says which automation, when it runs and what its steps do', async () => {
  const agent = await h.token(['content:read', 'content:private-fields', 'content:write', 'automations:read', 'automations:write']) // TES-865: a form trigger reads submissions
  await tool(agent, 'upsert_automation', { definition: { id: 'welcome', title: 'Welcome email', trigger: { type: 'form.submitted', form: 'contact' },
    steps: [{ id: 'mail', type: 'email.send', with: { to: 'a@example.com', subject: 'Hi' } }, { id: 'keep', type: 'set', with: { ok: true } }] } })
  const r = await tool(agent, 'set_automation_enabled', { enabled: true, id: 'welcome' })
  assert.equal(r.approval.state, 'pending')
  const task = (await requests()).find((t: any) => t.details.tool === 'set_automation_enabled' && t.details.args.id === 'welcome')
  const p = task.details.preview
  assert.equal(p.title, 'Enable or disable automation')
  assert.equal(p.effect, 'destructive')
  assert.match(p.about, /^enabled: true activates an automation/)
  assert.equal(p.headline, 'Turn on the automation “Welcome email” (version 1)')
  assert.deepEqual(p.subject, { label: 'Welcome email', to: ['automations', 'welcome'] })
  assert.match(p.points[0], /^Runs on its own from now on, when: .+ \(“contact”\)\.$/)
  assert.match(p.points[1], /^Step 1: .+ \(email\.send\): reaches outside Separe$/)
  assert.match(p.points[2], /^Step 2: .+ \(set\)$/)
  // The arguments as labelled values; the project is the page the approver is on.
  assert.deepEqual(p.facts.map((f: any) => [f.label, f.value]), [['Id', 'welcome'], ['Enabled', 'Yes'], ['Version', '1']])
  // The agent that asked reads the same preview over the API (list_tasks returns the same task).
  const own = (await requests(agent)).find((t: any) => t.id === task.id)
  assert.equal(own.details.preview.headline, p.headline)
})

test('a tool without its own explanation still gets a preview from the registry', async () => {
  const agent = await h.token(['content:read', 'content:write', 'content:publish'], { policy: { requireApproval: ['content.publish'] } })
  const held = await tool(agent, 'delete_document', { ids: ['no-such-document'], confirm: true })
  assert.equal(held.status, 'approval_required', JSON.stringify(held))
  const task = (await requests()).find((t: any) => t.id === `call:${held.approval.id}`)
  const p = task.details.preview
  assert.equal(p.title, 'Delete documents')
  assert.ok(p.about.endsWith('.') || p.about.endsWith('…'), p.about)
  assert.equal(p.effect, 'destructive')
  // confirm is the agent's own tick and says nothing to the approver.
  assert.deepEqual(p.facts, [])
  // TES-933: the documents are listed on their own; one that is gone keeps its id.
  assert.deepEqual(p.documents, [{ id: 'no-such-document', dataset: 'production', title: null, type: null, typeTitle: null }])
  assert.equal(p.headline, 'Delete 1 document')
})

test('without readable arguments the preview names the tool, never the values or the target', async () => {
  const agent = await h.token(['content:read', 'content:private-fields', 'content:write', 'automations:read', 'automations:write']) // TES-865: a form trigger reads submissions
  await tool(agent, 'upsert_automation', { definition: { id: 'hidden-one', title: 'Hidden one', trigger: { type: 'manual' }, steps: [{ id: 'mail', type: 'email.send', with: { to: 'a@example.com', subject: 'Hi' } }] } })
  await tool(agent, 'set_automation_enabled', { enabled: true, id: 'hidden-one' })
  const req = agents(h.app).credentials.approvals(pid, { status: 'pending', limit: 50 }).find((a) => a.args.id === 'hidden-one')!
  const p = callPreview(h.app, req, null, null)!
  assert.equal(p.title, 'Enable or disable automation')
  assert.deepEqual(p.facts, [])
  assert.equal(p.headline, undefined)
  assert.equal(JSON.stringify(p).includes('Hidden one'), false)
})
