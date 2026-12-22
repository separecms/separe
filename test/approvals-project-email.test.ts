// TES-719: a held agent call inside a project mails the people who may decide it in the project's Tasks, the way a
// call outside projects mails the administrators of its level (test/approvals-outside-projects.test.ts). Only people
// who pass the decision's own checks get it (a viewer or a contributor cannot publish), a person who turned approval
// emails off gets none, the email never quotes the arguments, and it goes out once per request.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MemoryTransport } from '../src/email/mailer.ts'
import { agents } from '../src/agent/index.ts'
import { callDeciders } from '../src/agent/tool-call-tasks.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, http, pid } = h
const mail = new MemoryTransport()
app.identity.mailer.transport = mail
const settle = () => new Promise((r) => setTimeout(r, 30))
const sentTo = (addr: string) => mail.sent.filter((m) => [m.to].flat().includes(addr) && m.tag === 'tasks.approval.agent')

let rpcId = 0
const mcp = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await http.request('http://cms.test/mcp?toolsets=all', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }) })
  const j = await r.json() as any
  return JSON.parse(j.result.content[0].text)
}

let editor: Awaited<ReturnType<typeof h.member>>
let quiet: Awaited<ReturnType<typeof h.member>>

before(async () => {
  editor = await h.member('editor@held.test', 'editor')
  quiet = await h.member('quiet@held.test', 'editor')
  await h.member('viewer@held.test', 'viewer')
  await h.member('contributor@held.test', 'contributor')
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })).status, 200)
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'drafts.secret-post', _type: 'post', title: 'Secret launch' } }] } })).status, 200)
  assert.equal((await call('PATCH', '/v1/auth/notifications', { ...quiet, body: { email: { 'tasks.approval': false } } })).status, 200)
})

test('a held publish in a project mails the people who may decide it, once, without the arguments', async () => {
  const agent = await h.token(['content:read', 'content:write', 'content:publish'], { label: 'Laptop agent', policy: { requireApproval: ['content.publish'] } })
  const held = await mcp(agent, 'publish', { ids: ['secret-post'] })
  assert.equal(held.status, 'approval_required', JSON.stringify(held))
  await settle()
  const r = agents(app).credentials.approval(held.approval.id)!
  const deciders = callDeciders(app, r).map((u) => u.email).sort()
  assert.deepEqual(deciders, ['editor@held.test', 'owner@sec.test', 'quiet@held.test'], 'the owner and the editors may publish; the viewer and the contributor may not')

  for (const who of ['owner@sec.test', 'editor@held.test']) {
    const m = sentTo(who)
    assert.equal(m.length, 1, `${who} gets the email`)
    assert.match(m[0].subject, /^Approval waiting: .+ · Security$/)
    assert.match(m[0].text, /Laptop agent/)
    assert.match(m[0].text, new RegExp(`/admin/p/${pid}/production/inbox\\?tab=tasks&view=requests`))
    assert.doesNotMatch(m[0].text, /secret-post|Secret launch/, 'never the arguments')
  }
  assert.equal(sentTo('quiet@held.test').length, 0, 'approval emails turned off')
  assert.equal(sentTo('viewer@held.test').length, 0, 'a viewer cannot decide it')
  assert.equal(sentTo('contributor@held.test').length, 0, 'a contributor cannot publish')
  // The email log has it under the project.
  const logged = app.email.store.listMessages({ projectId: pid, source: ['notification'], limit: 50 }) as unknown as { tag: string | null; ref: any }[]
  assert.ok(logged.some((x) => x.tag === 'tasks.approval.agent' && x.ref?.approvalId === r.id))

  // The decision itself still works from Tasks (the email changes nothing there).
  const decided = await call('POST', `/v1/projects/${pid}/tasks/decide`, { ...editor, body: { ids: [`call:${r.id}`], decision: 'reject' } })
  assert.equal(decided.status, 200, decided.text)
  assert.equal(decided.json.results[0].ok, true, decided.text)
  assert.equal(callDeciders(app, agents(app).credentials.approval(r.id)!).length, 0, 'nobody decides a closed request')
})
