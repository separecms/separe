// 2026-11-24 (owner): the Studio assistant reaches every MCP tool the signed-in person may use. The core set is offered
// on every call, the other toolsets are loaded with load_tools and stay loaded for the conversation; reads run at once,
// a call that changes something waits as a card until the person clicks Run (it runs once, bound to its arguments) or
// Cancel, and the decision is reported to the model in the next turn. Read-only people get reads only. A scripted fake
// model; no network.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import type { ChatEvent, ChatRequest, ChatToolCall, LlmProvider } from '../src/ai/provider.ts'
import { assistant } from '../src/ai/assistant/service.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { projectAiSettings } from '../src/ai/access.ts'
import { loadInto, MAX_ASSISTANT_TOOLS, readTool, toolsOfName } from '../src/ai/assistant/toolsets.ts'
import { handleMcp, MAX_AGENT_TOOLS, NEVER_FOR_AGENTS } from '../src/mcp/server.ts'
import { globalProviders } from '../src/mcp/registry.ts'
import { runApprovals } from '../src/ai/runtime/approvals.ts'
import { releases } from '../src/releases/service.ts'
import { listTasks } from '../src/agent/tasks.ts'
import { parseActivityDims } from '../src/activity/filters.ts'
import type { Access } from '../src/auth/permissions.ts'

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
const sse = (text: string): Ev[] => text.split('\n\n').filter((b) => b.trim()).map((b) => ({ event: /^event: (.*)$/m.exec(b)?.[1] ?? 'message', data: JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? 'null') }))
const ask = async (body: Record<string, unknown>, who: Record<string, unknown>) => {
  const r = await call('POST', `/p/${pid}/v1/ai/assistant/production`, { body, ...who })
  assert.equal(r.status, 200, r.text)
  return sse(r.text)
}
const of = (events: Ev[], name: string) => events.filter((e) => e.event === name).map((e) => e.data)
const names = (req: ChatRequest) => (req.tools ?? []).map((t) => t.name)
const activity = (action: string) => app.activity.store.page({ projectId: pid }, parseActivityDims({ action }, { level: 'project' }), { from: null, to: null }, { offset: 0, pageSize: 50, sort: 'time', order: 'desc' }).events
const accessOf = (user: { id: string }) => app.identity.access({ kind: 'user', user: app.admin.userById(user.id)! } as never, pid) as Access
const ctxOf = (access: Access) => { const project = app.project(pid); return { project, ds: app.dataset(project, 'production'), access } }
const releaseTitles = () => releases(app).list(ctxOf(accessOf(owner))).map((r: { title?: string; metadata?: { title?: string } }) => r.title ?? r.metadata?.title)

let editor: Awaited<ReturnType<typeof h.member>>, viewer: Awaited<ReturnType<typeof h.member>>
const owner = { id: '' }
before(async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor', 'viewer'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true, name: 'Ada' })
  const schema = { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }] }] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  editor = await h.member('editor@tools.test', 'editor')
  viewer = await h.member('viewer@tools.test', 'viewer')
  owner.id = app.admin.userByEmail('owner@sec.test')!.id
})

test('the owner\'s question: "in which notes am I mentioned and waiting for my reply?" loads the notes and notification tools and calls them', async () => {
  fake.requests = []
  fake.script = [
    () => ({ calls: [{ name: 'load_tools', args: { names: ['collaboration', 'list_inbox'] } }] }),
    () => ({ calls: [{ name: 'list_inbox', args: { tab: 'updates', unread: true } }, { name: 'list_notes', args: {} }] }),
    () => ({ text: 'You have no unread mentions in notes.' }),
  ]
  const events = await ask({ message: 'In which notes am I mentioned and waiting for my reply?' }, {})
  assert.deepEqual(of(events, 'error'), [])
  const first = fake.requests[0]
  // The rules say the toolsets exist; load_tools lists them with their tools (notes is not in the core set).
  assert.match(first.system.map((s) => s.text).join('\n'), /load_tools/)
  assert.ok(!names(first).includes('list_notes') && names(first).includes('load_tools'))
  const lt = first.tools!.find((t) => t.name === 'load_tools')!
  assert.match(lt.description, /- collaboration \(Collaboration\): .*list_notes/)
  assert.match(lt.description, /list_inbox/)
  // From the next call on the loaded tools are offered; the reads run without a card.
  assert.ok(['list_notes', 'get_note', 'write_note', 'list_inbox'].every((n) => names(fake.requests[1]).includes(n)))
  const tools = of(events, 'tool').filter((e) => e.status !== 'running')
  assert.deepEqual(tools.map((e) => [e.name, e.status]), [['load_tools', 'ok'], ['list_inbox', 'ok'], ['list_notes', 'ok']])
  assert.match(tools[0].summary, /Loaded collaboration, list_inbox/)
  assert.deepEqual(of(events, 'call'), [])
  const results = fake.requests[2].messages.filter((m) => m.role === 'tool').map((m) => m.content)
  assert.match(results[1], /"items"/)
  assert.match(results[2], /"notes"/)
  // The loaded toolsets are stored with the conversation: the next turn offers them from its first call.
  const conv = of(events, 'conversation')[0].id
  const stored = (await call('GET', `/p/${pid}/v1/ai/assistant/conversations/${conv}`)).json.messages.at(-1).steps
  assert.deepEqual(stored.find((s: any) => s.tool === 'load_tools').toolsets, ['collaboration', 'list_inbox'])
  fake.script = [() => ({ text: 'Still nothing.' })]
  const n = fake.requests.length
  await ask({ message: 'And now?', conversationId: conv }, {})
  assert.ok(names(fake.requests[n]).includes('list_notes'))
})

let heldConv = ''
test('a write is held as a card until the person clicks Run; it runs once, bound to its arguments; nobody else can run it', async () => {
  fake.requests = []
  fake.script = [() => ({ calls: [{ name: 'create_release', args: { title: 'Spring launch' } }] }), () => ({ text: 'The release waits for your click.' })]
  const events = await ask({ message: 'Create a release called Spring launch' }, editor)
  heldConv = of(events, 'conversation')[0].id
  const [card] = of(events, 'call')
  assert.equal(card.call.tool, 'create_release')
  assert.equal(card.call.status, 'pending')
  assert.deepEqual(card.call.args, [{ name: 'title', value: 'Spring launch' }])
  assert.equal(of(events, 'tool').find((e) => e.status !== 'running').status, 'held')
  assert.match(fake.requests[1].messages.at(-1)!.content as string, /waiting_for_person/)
  assert.ok(!releaseTitles().includes('Spring launch'), 'nothing runs before the click')
  const id = card.call.approvalId
  // Not a task for anyone: only the person in the chat decides.
  assert.ok(!listTasks(app, accessOf(owner), { status: 'all' }).tasks.some((t) => t.id === `aicall:${id}`))
  const viaTasks = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [`aicall:${id}`], decision: 'approve' } })
  assert.equal(viaTasks.json.results[0].ok, false)
  assert.equal(viaTasks.json.results[0].error.status, 404)
  // Another person (the project owner, an instance admin) cannot run it: the conversation is not theirs.
  const other = await call('POST', `/p/${pid}/v1/ai/assistant/production/calls/${id}/run`, { body: { conversationId: heldConv } })
  assert.equal(other.status, 404)
  // An API token is not a person.
  const tok = await h.token(['content:read', 'content:write'])
  assert.equal((await call('POST', `/p/${pid}/v1/ai/assistant/production/calls/${id}/run`, { body: { conversationId: heldConv }, token: tok })).status, 403)
  assert.ok(!releaseTitles().includes('Spring launch'))

  const run = await call('POST', `/p/${pid}/v1/ai/assistant/production/calls/${id}/run`, { body: { conversationId: heldConv }, ...editor })
  assert.equal(run.status, 200, run.text)
  assert.equal(run.json.status, 'ran')
  assert.equal(run.json.call.status, 'ran')
  assert.equal(releaseTitles().filter((t) => t === 'Spring launch').length, 1)
  const again = await call('POST', `/p/${pid}/v1/ai/assistant/production/calls/${id}/run`, { body: { conversationId: heldConv }, ...editor })
  assert.equal(again.status, 409)
  assert.equal(again.json.error.code, 'call_decided')
  assert.equal(releaseTitles().filter((t) => t === 'Spring launch').length, 1, 'it ran once')
  assert.equal(runApprovals(app.admin.db).get(id)!.status, 'used')
  const ev = activity('ai.call_approved')[0]
  assert.equal(ev.details!.via, 'assistant')
  assert.equal(ev.details!.tool, 'create_release')
  // The stored card says it ran; the model reads the outcome in the next turn.
  const steps = (await call('GET', `/p/${pid}/v1/ai/assistant/conversations/${heldConv}`, editor)).json.messages.at(-1).steps
  assert.equal(steps[0].held.status, 'ran')
  fake.script = [() => ({ text: 'Good.' })]
  const n = fake.requests.length
  await ask({ message: 'Thanks', conversationId: heldConv }, editor)
  const replay = fake.requests[n].messages.map((m) => m.content).join('\n')
  assert.match(replay, /\[Separe\] The person clicked Run on your call create_release/)
  // The model has no tool to approve anything.
  assert.ok(!names(fake.requests[n]).some((x) => NEVER_FOR_AGENTS.has(x)))
})

test('a cancelled call does not run and is reported to the model; it cannot be run afterwards', async () => {
  fake.script = [() => ({ calls: [{ name: 'create_release', args: { title: 'Autumn' } }] }), () => ({ text: 'Waiting for you.' })]
  const events = await ask({ message: 'Create a release called Autumn', conversationId: heldConv }, editor)
  const id = of(events, 'call')[0].call.approvalId
  // TES-839: the run's report counts the call waiting on its card in the chat, linked to the conversation (not to Tasks).
  const runOf = async () => {
    const list = await call('GET', `/v1/projects/${pid}/ai/runs?thread=${heldConv}&kind=assistant`, editor)
    assert.equal(list.status, 200, list.text)
    const r = await call('GET', `/v1/projects/${pid}/ai/runs/${list.json.runs[0].id}`, editor)
    assert.equal(r.status, 200, r.text)
    return r.json.report
  }
  const waiting = await runOf()
  assert.equal(waiting.outcome, 'review')
  assert.equal(waiting.waiting.approvals, 1)
  assert.match(waiting.line, /1 call waits for approval/)
  assert.deepEqual(waiting.waiting.items.map((w: any) => [w.kind, w.id, w.conversationId, w.taskId]), [['approval', id, heldConv, undefined]])
  const cancel = await call('POST', `/p/${pid}/v1/ai/assistant/production/calls/${id}/cancel`, { body: { conversationId: heldConv }, ...editor })
  assert.equal(cancel.json.status, 'cancelled')
  const decided = await runOf()
  assert.equal(decided.waiting.approvals, 0)
  assert.equal(decided.outcome, 'nothing')
  const run = await call('POST', `/p/${pid}/v1/ai/assistant/production/calls/${id}/run`, { body: { conversationId: heldConv }, ...editor })
  assert.equal(run.status, 409)
  assert.ok(!releaseTitles().includes('Autumn'))
  assert.equal(activity('ai.call_rejected')[0].details!.approvalId, id)
  fake.script = [() => ({ text: 'Understood.' })]
  const n = fake.requests.length
  await ask({ message: 'Ok', conversationId: heldConv }, editor)
  assert.match(fake.requests[n].messages.map((m) => m.content).join('\n'), /\[Separe\] The person cancelled your call create_release/)
})

test('a read-only person gets read tools only: no write is offered, listed or held', async () => {
  const access = accessOf(viewer.user)
  const p = assistant(app).prompt(ctxOf(access), projectAiSettings(app, pid), null, null)
  assert.ok(p.box.mcp.length > 10)
  assert.ok(p.box.mcp.every((t) => readTool(t)), `write tools offered: ${p.box.mcp.filter((t) => !readTool(t)).map((t) => t.name)}`)
  // TES-551 (M4): propose_instruction stays: a read-only person may still ask the assistant to remember a preference of their own (it changes no content).
  assert.ok(!p.tools.some((t) => (t.name.startsWith('propose_') && t.name !== 'propose_instruction') || t.name === 'publish'))
  const catalog = p.tools.find((t) => t.name === 'load_tools')!.description
  assert.match(catalog, /list_notes/)
  assert.doesNotMatch(catalog, /write_note|add_comment|create_release/)
  // A tool it was not offered is unknown; a read tool asked to write (marking notifications read) is refused, not held.
  fake.script = [() => ({ calls: [{ name: 'publish', args: { ids: ['x'] } }, { name: 'load_tools', args: { names: ['update_inbox'] } }] }),
    () => ({ calls: [{ name: 'update_inbox', args: { ids: ['inb_x'], read: true } }] }), () => ({ text: 'I can only read here.' })]
  const events = await ask({ message: 'Publish x and mark my notifications read' }, viewer)
  const done = of(events, 'tool').filter((e) => e.status !== 'running')
  assert.deepEqual(done.map((e) => [e.name, e.status]), [['publish', 'error'], ['load_tools', 'ok'], ['update_inbox', 'error']])
  assert.deepEqual(of(events, 'call'), [])
  const run = of(events, 'done')[0].runId
  assert.deepEqual(runApprovals(app.admin.db).list(pid, { runId: run }), [])
})

test('an editor is not offered admin tools; the tool list stays bounded; loading drops the oldest toolsets', async () => {
  const p = assistant(app).prompt(ctxOf(accessOf(editor.user)), projectAiSettings(app, pid), null, null)
  const all = [...p.box.mcp.map((t) => t.name)]
  assert.ok(!all.includes('invite_members') && !all.includes('create_token') && !all.includes('update_settings'))
  const ownerBox = assistant(app).prompt(ctxOf(accessOf(owner)), projectAiSettings(app, pid), null, null).box
  let r = loadInto(ownerBox, [], ['releases'])
  assert.deepEqual(r.added, ['releases'])
  // TES-856: admin is small since its Studio-only tools left; automations and collaboration fit together, not with releases.
  r = loadInto(ownerBox, r.loaded, ['automations', 'collaboration'])
  assert.deepEqual(r.dropped, ['releases'])
  assert.deepEqual(r.loaded, ['automations', 'collaboration'])
  assert.ok(assistant(app).offered(ownerBox, r.loaded).length <= MAX_ASSISTANT_TOOLS)
  assert.equal(MAX_ASSISTANT_TOOLS, MAX_AGENT_TOOLS, 'the same cap as custom agents')
  // More than fits in one call: the last ones are refused (load their tools by name instead).
  r = loadInto(ownerBox, [], ['admin', 'collaboration', 'ai'])
  assert.ok(r.tooLarge.length > 0 && r.added.length < 3, JSON.stringify(r))
  assert.ok(assistant(app).offered(ownerBox, r.loaded).length <= MAX_ASSISTANT_TOOLS)
  assert.deepEqual(loadInto(ownerBox, [], ['no_such_tool']).unknown, ['no_such_tool'])
  // TES-713: a policy group or module name is no toolset; the largest toolset (content) fits on its own.
  for (const old of ['content.read', 'notes', 'translation']) assert.deepEqual(loadInto(ownerBox, [], [old]).unknown, [old])
  // Every toolset fits on its own (test/toolsets.test.ts holds it on a rich project).
  r = loadInto(ownerBox, [], ['content'])
  assert.deepEqual([r.added, r.tooLarge], [['content'], []])
  assert.ok(assistant(app).offered(ownerBox, r.loaded).length <= MAX_ASSISTANT_TOOLS)
})

test('coverage: for a project owner every MCP tool of the project (except decide_task, call_tool and ask_assistant) is in the core set or a loadable toolset', async () => {
  const access = accessOf(owner)
  const box = assistant(app).prompt(ctxOf(access), projectAiSettings(app, pid), null, null).box
  const listed = ((await handleMcp(app, access, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { toolsets: 'all' })).json as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name)
  // Tools that act outside the project (instance users, organizations, the server) are not the project's.
  const cred = { kind: 'local', id: access.author, label: access.author, user: null, client: null, policy: { requireApproval: [] }, multi: false, projects: () => [app.project(pid)], access: () => access,
    defaultProjectId: () => pid, instancePrincipal: () => null, organizationPrincipal: () => null, organizationId: null, ref: { kind: 'token', id: access.author } }
  const outside = new Set(globalProviders.flatMap((g) => g({ app, credential: cred as never, catalog: true })).filter((t) => !t.scoped).map((t) => t.name))
  const expected = listed.filter((n) => !NEVER_FOR_AGENTS.has(n) && n !== 'call_tool' && n !== 'ask_assistant' && !outside.has(n)) // TES-708: call_tool is MCP only; TES-815: so is ask_assistant (a person asking the assistant)
  assert.ok(expected.length > 200, `${expected.length} project tools`)
  const own = new Set(box.own.map((t) => t.name))
  const loadable = new Set(box.catalog.flatMap((e) => toolsOfName(box, e.name).map((t) => t.name)))
  const missing = expected.filter((n) => !own.has(n) && !box.core.has(n) && !loadable.has(n))
  assert.deepEqual(missing, [])
  for (const n of NEVER_FOR_AGENTS) assert.ok(!box.mcp.some((t) => t.name === n))
})

test('an instance admin runs a held call in a project that may not use the server\'s models, as they may talk there; others may not', async () => {
  const off = async (enabled: boolean) => { const r = await call('PATCH', `/v1/projects/${pid}/ai`, { body: { enabled } }); assert.equal(r.status, 200, r.text) }
  const held = async (title: string, who: Record<string, unknown>) => {
    fake.script = [() => ({ text: 'I set it up.', calls: [{ name: 'create_release', args: { title } }] }), () => ({ text: 'It waits for you.' })]
    const events = await ask({ message: `Create a release called ${title}` }, who)
    return { events, body: { conversationId: of(events, 'conversation')[0].id }, path: `/p/${pid}/v1/ai/assistant/production/calls/${of(events, 'call')[0].call.approvalId}/run` }
  }
  const theirs = await held('Editors release', editor)
  await off(false)
  try {
    const mine = await held('Admins release', {})
    // The text of the second round is a paragraph of its own, live as in the stored answer.
    assert.equal(of(mine.events, 'text').map((t) => t.text).join(''), 'I set it up.\n\nIt waits for you.')
    const ran = await call('POST', mine.path, { body: mine.body })
    assert.equal(ran.status, 200, ran.text)
    assert.ok(releaseTitles().includes('Admins release'))
    const refused = await call('POST', theirs.path, { body: theirs.body, ...editor })
    assert.equal(refused.status, 403)
    assert.equal(refused.json.error.code, 'ai_disabled')
    assert.ok(!releaseTitles().includes('Editors release'))
    // A pause still stops the instance admin's click.
    const paused = await held('Paused release', {})
    assert.equal((await call('PUT', `/v1/projects/${pid}/ai/agents/pause`, { body: { paused: true } })).status, 200)
    assert.equal((await call('POST', paused.path, { body: paused.body })).json.error.code, 'ai_agents_paused')
  } finally {
    await call('PUT', `/v1/projects/${pid}/ai/agents/pause`, { body: { paused: false } })
    await off(true)
  }
})
