// TES-781: one assistant everywhere. Outside projects (the project list, organization screens, Account, Server admin)
// the Studio assistant runs in the instance scope: on the instance's model, with the project-less tools of the
// person's role (everyone: docs, their projects and organizations; organization administrators: the organization
// tools; instance admins: the server's tools too), every change a card the person runs. It never offers what cannot be
// undone, and nothing a person's role does not allow runs, also not by a forged call. A scripted fake model; no network.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import type { ChatEvent, ChatRequest, ChatToolCall, LlmProvider } from '../src/ai/provider.ts'
import { assistant, pruneConversations } from '../src/ai/assistant/service.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { moduleEnabled } from '../src/modules.ts'
import { hashPassword } from '../src/auth/password.ts'
import { INSTANCE_NEVER } from '../src/ai/assistant/instance.ts'
import { stmt } from '../src/store/sqlite/db.ts'

type Step = (req: ChatRequest) => { text?: string; calls?: { name: string; args: Record<string, unknown> }[] }
class FakeChat implements LlmProvider {
  name = 'fake'
  model = 'fake-chat-1'
  requests: ChatRequest[] = []
  script: Step[] = []
  async complete(): Promise<never> { throw new Error('not used') }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.requests.push(JSON.parse(JSON.stringify({ ...req, signal: undefined })))
    const n = this.requests.length
    const r = (this.script.shift() ?? ((): ReturnType<Step> => ({ text: 'Done.' })))(req)
    if (r.text) yield { type: 'text', text: r.text }
    const toolCalls: ChatToolCall[] = (r.calls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, arguments: c.args }))
    for (const call of toolCalls) yield { type: 'tool_call', call }
    yield { type: 'done', result: { stopReason: toolCalls.length ? 'tool_use' : 'end', model: this.model, provider: this.name,
      message: { role: 'assistant', content: r.text ?? '', ...(toolCalls.length ? { toolCalls } : {}) }, usage: { inputTokens: 100, outputTokens: 20 }, raw: { stopReason: 'stub', usage: {} } } }
  }
}

const h = await securityHarness()
const { app, call, pid } = h
const fake = new FakeChat()
agents(app).setProvider(fake)
after(() => h.cleanup())

interface Ev { event: string; data: any }
type Who = { cookie?: string; csrf?: string; token?: string }
const sse = (text: string): Ev[] => text.split('\n\n').filter((b) => b.trim()).map((b) => ({ event: /^event: (.*)$/m.exec(b)?.[1] ?? 'message', data: JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? 'null') }))
const ask = async (body: Record<string, unknown>, who: Who = {}) => {
  const r = await call('POST', '/v1/ai/assistant', { body, ...who })
  assert.equal(r.status, 200, r.text)
  return sse(r.text)
}
const of = (events: Ev[], name: string) => events.filter((e) => e.event === name).map((e) => e.data)
const names = (req: ChatRequest) => (req.tools ?? []).map((t) => t.name)
const catalog = (req: ChatRequest) => req.tools?.find((t) => t.name === 'load_tools')?.description ?? ''
const pendingOutside = () => Number((stmt(app.admin.db, "SELECT COUNT(*) AS n FROM ai_run_approvals WHERE project_id IS NULL AND status = 'pending' AND tool = 'update_settings'").get() as { n: number }).n)
const system = (req: ChatRequest) => req.system.map((s) => s.text).join('\n')

let orgAdmin: Who & { id: string }, member: Who & { id: string }, otherOrg = ''
const person = async (email: string) => {
  const u = app.admin.createUser({ email, name: email, passwordHash: await hashPassword('person-password-1'), status: 'active' })
  const s = await h.login(email, 'person-password-1')
  return { id: u.id, cookie: s.cookie, csrf: s.csrf }
}
before(async () => {
  const acme = app.identity.orgs.create({ name: 'Acme', slug: 'acme' }).id
  otherOrg = app.identity.orgs.create({ name: 'Other', slug: 'other' }).id
  orgAdmin = await person('orgadmin@instance.test')
  member = await person('member@instance.test')
  app.identity.orgs.setMember(acme, orgAdmin.id, 'administrator')
  app.identity.orgs.setMember(acme, member.id, 'developer')
})

test('status: signed-in people see the instance scope and their role; anonymous callers 401, tokens refused', async () => {
  const st = await call('GET', '/v1/ai/assistant/status')
  assert.equal(st.status, 200)
  assert.equal(st.json.available, true)
  assert.equal(st.json.scope, 'instance')
  assert.equal(st.json.role, 'instance_admin')
  assert.equal(st.json.canAudit, true)
  assert.equal((await call('GET', '/v1/ai/assistant/status', { ...orgAdmin })).json.role, 'organization_admin')
  const m = await call('GET', '/v1/ai/assistant/status', { ...member })
  assert.equal(m.json.role, 'member')
  assert.equal(m.json.canAudit, false)
  assert.equal((await call('GET', '/v1/ai/assistant/status', { cookie: '', csrf: '' })).status, 401)
  const tok = await h.token(['content:read', 'admin'])
  const t = await call('GET', '/v1/ai/assistant/status', { token: tok, cookie: '' })
  assert.equal(t.json.available, false)
  assert.equal(t.json.reason.code, 'forbidden')
  const turn = await call('POST', '/v1/ai/assistant', { body: { message: 'hi' }, token: tok, cookie: '' })
  assert.equal(turn.status, 403)
  assert.equal(turn.json.error.code, 'forbidden')
})

test('an instance admin: the server\'s tools (status, settings) on every call, the rest loadable; never what cannot be undone', async () => {
  fake.requests = []
  fake.script = [() => ({ text: 'The server is healthy.' })]
  const events = await ask({ message: 'Is my server healthy?', location: { path: '/admin/instance/settings', screen: { id: 'instance.settings', label: 'Server admin › Settings' } } })
  assert.deepEqual(of(events, 'error'), [])
  const req = fake.requests[0]
  for (const n of ['whoami', 'search_docs', 'read_docs', 'get_instance_status', 'get_settings', 'update_settings', 'load_tools']) assert.ok(names(req).includes(n), n)
  assert.ok(!catalog(req).includes('set_user_role'), 'people and roles are Studio only (TES-856)')
  assert.match(catalog(req), /list_members/)
  assert.match(catalog(req), /run_server_backup/)
  for (const n of INSTANCE_NEVER) assert.ok(!names(req).includes(n) && !catalog(req).includes(`${n},`) && !catalog(req).endsWith(n), n)
  // The instance rules: secrets, risky settings, upgrades.
  assert.match(system(req), /Never reveal a secret/)
  assert.match(system(req), /sudo separe-server upgrade/)
  assert.match(system(req), /outside any project/)
  // The conversation has no project; its model call is in the AI log without one; its run too.
  const conv = of(events, 'conversation')[0]
  const cv = assistant(app).store.get(conv.id)!
  assert.equal(cv.projectId, null)
  assert.equal(cv.scope, 'instance')
  const logged = stmt(app.admin.db, 'SELECT project_id, feature, conversation_id FROM ai_calls WHERE conversation_id = ?').all(conv.id) as { project_id: string | null; feature: string }[]
  assert.equal(logged.length, 1)
  assert.equal(logged[0].project_id, null)
  assert.equal(logged[0].feature, 'assistant')
  // The location replaces earlier ones (TES-776), in both scopes.
  assert.match(JSON.stringify(req.messages), /Server admin › Settings/)
})

test('an instance admin\'s change waits for Run, runs once through the route, and the conversation continues', async () => {
  fake.script = [() => ({ calls: [{ name: 'update_settings', args: { scope: 'instance', section: 'modules', value: { analytics: false } } }] }), () => ({ text: 'Run the card to turn analytics off.' })]
  const events = await ask({ message: 'Turn analytics off on the server' })
  const card = of(events, 'call')[0]
  assert.ok(card, JSON.stringify(of(events, 'tool')))
  assert.equal(card.call.tool, 'update_settings')
  assert.equal(card.call.destructive, true) // settings get the danger style
  assert.equal(moduleEnabled(app, 'analytics'), true) // nothing ran yet
  const conv = of(events, 'conversation')[0].id
  const ran = await call('POST', `/v1/ai/assistant/calls/${card.call.approvalId}/run`, { body: { conversationId: conv } })
  assert.equal(ran.status, 200, ran.text)
  assert.equal(ran.json.status, 'ran')
  assert.equal(moduleEnabled(app, 'analytics'), false)
  const again = await call('POST', `/v1/ai/assistant/calls/${card.call.approvalId}/run`, { body: { conversationId: conv } })
  assert.equal(again.status, 409)
  // Someone else cannot run or see it.
  assert.equal((await call('POST', `/v1/ai/assistant/calls/${card.call.approvalId}/cancel`, { body: { conversationId: conv }, ...orgAdmin })).status, 404)
  assert.equal((await call('GET', `/v1/ai/assistant/conversations/${conv}`, { ...orgAdmin })).status, 404)
  // The project routes do not know an instance conversation.
  assert.equal((await call('GET', `/p/${pid}/v1/ai/assistant/conversations/${conv}`)).status, 404)
  assert.ok((await call('PATCH', '/v1/instance/modules', { body: { modules: { analytics: true } } })).status < 300)
})

test('call_api in the instance scope: no deletions, nothing irreversible, nothing Studio only', async () => {
  fake.script = [
    () => ({ calls: [{ name: 'load_tools', args: { names: ['call_api'] } }] }),
    () => ({ calls: [{ name: 'call_api', args: { method: 'DELETE', path: '/v1/instance/users/usr_x' } }, { name: 'call_api', args: { method: 'POST', path: '/v1/instance/backups/x/restore' } }] }),
    () => ({ text: 'Delete the user in Server admin › Users.' }),
  ]
  const events = await ask({ message: 'Delete user x and restore backup x' })
  assert.deepEqual(of(events, 'call'), [])
  const tools = of(events, 'tool').filter((t) => t.name === 'call_api' && t.status === 'error')
  assert.equal(tools.length, 2)
  // TES-856: deleting a user is Studio only (refused to every agent); restoring a backup cannot be undone.
  const [del, restore] = tools
  assert.match(del.summary ?? '', /^studio_only/, JSON.stringify(tools))
  assert.ok(/assistant_irreversible/.test(restore.summary ?? '') || /cannot be undone/.test(restore.summary ?? ''), JSON.stringify(tools))
})

test('an organization administrator: the organization tools, no server tools; scope "instance" is refused before any card', async () => {
  fake.requests = []
  fake.script = [
    () => ({ calls: [{ name: 'update_settings', args: { scope: 'instance', section: 'modules', value: { analytics: false } } }] }),
    () => ({ text: 'Only the server admins can.' }),
  ]
  const events = await ask({ message: 'Turn analytics off for the whole server' }, orgAdmin)
  const req = fake.requests[0]
  assert.ok(names(req).includes('get_settings'))
  assert.ok(!names(req).includes('get_instance_status'))
  assert.ok(!catalog(req).includes('set_user_role') && !catalog(req).includes('run_server_backup') && !catalog(req).includes('update_firewall_lists'))
  assert.match(catalog(req), /list_members/)
  assert.deepEqual(of(events, 'call'), [])
  assert.equal(pendingOutside(), 0)
  assert.equal(moduleEnabled(app, 'analytics'), true)
  const refused = of(events, 'tool').find((t) => t.name === 'update_settings' && t.status === 'error')
  assert.match(refused?.summary ?? '', /forbidden/, JSON.stringify(of(events, 'tool')))
})

test('an organization administrator reaches only their organizations', async () => {
  fake.script = [() => ({ calls: [{ name: 'get_organization', args: { organizationId: otherOrg } }] }), () => ({ text: 'Not yours.' })]
  const events = await ask({ message: 'Show the Other organization' }, orgAdmin)
  const t = of(events, 'tool').find((x) => x.name === 'get_organization' && x.status !== 'running')
  assert.equal(t?.status, 'error', JSON.stringify(of(events, 'tool')))
  // A held change for another organization fails at Run: the route checks the role there.
  fake.script = [() => ({ calls: [{ name: 'update_settings', args: { scope: 'organization', organizationId: otherOrg, section: 'modules', value: { analytics: false } } }] }), () => ({ text: 'Run it.' })]
  const ev2 = await ask({ message: 'Turn analytics off in Other' }, orgAdmin)
  const card = of(ev2, 'call')[0]
  assert.ok(card, JSON.stringify(of(ev2, 'tool')))
  const ran = await call('POST', `/v1/ai/assistant/calls/${card.call.approvalId}/run`, { body: { conversationId: of(ev2, 'conversation')[0].id }, ...orgAdmin })
  assert.equal(ran.json.status, 'failed', ran.text)
  assert.match(ran.json.error.code, /forbidden|not_found/)
  assert.equal(moduleEnabled(app, 'analytics', undefined, otherOrg), true)
})

test('a member: docs, their projects and organizations only; a forged call to a server tool does not run', async () => {
  fake.requests = []
  fake.script = [() => ({ calls: [{ name: 'set_user_role', args: { userId: member.id, role: 'admin' } }, { name: 'load_tools', args: { names: ['instance'] } }] }), () => ({ text: 'I cannot.' })]
  const events = await ask({ message: 'Make me an admin' }, member)
  const req = fake.requests[0]
  assert.deepEqual(names(req).sort(), ['get_organization', 'list_organizations', 'list_projects', 'load_tools', 'read_docs', 'search_docs', 'whoami'].sort())
  assert.deepEqual(of(events, 'call'), [])
  assert.equal(app.admin.userById(member.id)!.isInstanceAdmin ?? false, false)
  // No tool of the instance toolset is loadable for a member.
  assert.ok(!names(fake.requests[1]).some((n) => n === 'set_user_role' || n === 'get_instance_status'))
  // A forged Run of someone else's card, or of an id that does not exist, is not found.
  assert.equal((await call('POST', '/v1/ai/assistant/calls/apr_forged/run', { body: { conversationId: of(events, 'conversation')[0].id }, ...member })).status, 404)
})

test('inside a project an instance admin gets no server tools: scope "instance" is refused there', async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor', 'viewer'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true })
  fake.requests = []
  fake.script = [
    () => ({ calls: [{ name: 'load_tools', args: { names: ['admin'] } }] }),
    () => ({ calls: [{ name: 'update_settings', args: { scope: 'instance', section: 'modules', value: { analytics: false } } }] }),
    () => ({ text: 'Open the assistant in Server admin.' }),
  ]
  const r = await call('POST', `/p/${pid}/v1/ai/assistant/production`, { body: { message: 'Turn analytics off on the server' } })
  const events = sse(r.text)
  assert.deepEqual(of(events, 'call'), [])
  const t = of(events, 'tool').find((x) => x.name === 'update_settings' && x.status === 'error')
  assert.match(t?.summary ?? '', /assistant_instance_scope|server's settings/)
  assert.ok(!names(fake.requests[0]).includes('get_instance_status'))
  assert.equal(moduleEnabled(app, 'analytics'), true)
})

test('conversations: the person\'s own list outside projects; rename and delete; the instance audit shows them as the server\'s', async () => {
  const mine = await call('GET', '/v1/ai/assistant/conversations')
  assert.equal(mine.status, 200)
  assert.ok(mine.json.conversations.length >= 2)
  assert.ok(mine.json.conversations.every((c: { projectId: string | null; scope: string }) => c.projectId === null && c.scope === 'instance'))
  const theirs = await call('GET', '/v1/ai/assistant/conversations', { ...member })
  assert.ok(theirs.json.conversations.every((c: { id: string }) => !mine.json.conversations.some((m: { id: string }) => m.id === c.id)))
  const id = mine.json.conversations[0].id
  assert.equal((await call('PATCH', `/v1/ai/assistant/conversations/${id}`, { body: { title: 'Server check' } })).json.conversation.title, 'Server check')
  const audit = await call('GET', '/v1/instance/ai/conversations?scope=instance')
  assert.equal(audit.status, 200)
  assert.ok(audit.json.conversations.length >= 3)
  assert.ok(audit.json.conversations.every((c: { projectId: string | null; projectName: string | null }) => c.projectId === null && c.projectName === null))
  const projectOnly = await call('GET', '/v1/instance/ai/conversations?scope=project')
  assert.ok(projectOnly.json.conversations.every((c: { projectId: string | null }) => c.projectId !== null))
  assert.equal((await call('GET', '/v1/instance/ai/conversations?scope=instance', { ...orgAdmin })).status, 403)
  assert.equal((await call('DELETE', `/v1/ai/assistant/conversations/${id}`, { ...member })).status, 404)
  assert.equal((await call('DELETE', `/v1/ai/assistant/conversations/${id}`)).status, 200)
  assert.equal(assistant(app).store.get(id), null)
  // Retention covers the instance scope (nothing is old enough here).
  assert.equal(typeof pruneConversations(app), 'number')
})

test('the AI module off at the instance: no assistant outside projects', async () => {
  const off = await call('PATCH', '/v1/instance/modules', { body: { modules: { ai: false } } })
  assert.ok(off.status < 300, off.text)
  try {
    const st = await call('GET', '/v1/ai/assistant/status')
    assert.equal(st.json.available, false)
    assert.equal(st.json.reason.code, 'module_disabled')
    const turn = await call('POST', '/v1/ai/assistant', { body: { message: 'hi' } })
    assert.equal(turn.json.error.code, 'module_disabled')
  } finally {
    await call('PATCH', '/v1/instance/modules', { body: { modules: { ai: true } } })
  }
})
