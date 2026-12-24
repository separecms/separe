// TES-1000: Craft, the second surface of the assistant: its module at three levels, its agent and kill switch, the
// surface of a conversation (lists, mismatch, the one-way move and who may do it), the plan (event, storage, caps, back
// to the model), and the instance scope. A scripted fake model; no network.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { systemString, type ChatEvent, type ChatRequest, type ChatToolCall, type LlmProvider } from '../src/ai/provider.ts'
import { builtinAgent, setBuiltin } from '../src/ai/agents.ts'
import { checkPlan, PLAN_LIMITS } from '../src/ai/assistant/craft.ts'
import { listAiCalls } from '../src/ai/log.ts'
import { assistant } from '../src/ai/assistant/service.ts'
import { setInstanceModules, setOrganizationModules, setProjectModules, moduleEnabled } from '../src/modules.ts'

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
      message: { role: 'assistant', content: r.text ?? '', ...(toolCalls.length ? { toolCalls } : {}) }, usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.001 }, raw: { stopReason: 'stub', usage: {} } } }
  }
}

const h = await securityHarness()
const { app, call, pid } = h
const fake = new FakeChat()
agents(app).setProvider(fake)
after(() => h.cleanup())

interface Ev { event: string; data: any }
const sse = (text: string): Ev[] => text.split('\n\n').filter((b) => b.trim()).map((b) => ({ event: /^event: (.*)$/m.exec(b)?.[1] ?? 'message', data: JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? 'null') }))
const P = `/p/${pid}/v1/ai/assistant`
const ask = async (body: Record<string, unknown>, who: CallOpts = {}, path = `${P}/production`) => {
  const r = await call('POST', path, { body, ...who })
  return { ...r, code: r.json?.error?.code as string | undefined, events: r.headers.get('content-type')?.includes('text/event-stream') ? sse(r.text) : [] }
}
const of = (events: Ev[], name: string) => events.filter((e) => e.event === name).map((e) => e.data)
const code = async (method: string, path: string, opts: CallOpts = {}) => { const r = await call(method, path, opts); return [r.status, r.json?.error?.code] }
const names = (req: ChatRequest) => (req.tools ?? []).map((t) => t.name)
const PLAN = { title: 'A blog', steps: [{ id: 'model', title: 'Articles and authors', status: 'doing' }, { id: 'content', title: 'Three first articles', status: 'todo' }] }

let editor: Awaited<ReturnType<typeof h.member>>, other: Awaited<ReturnType<typeof h.member>>
before(async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true })
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }] }] } } })).status, 200)
  editor = await h.member('editor@craft.test', 'editor')
  other = await h.member('other@craft.test', 'editor')
})

test('off by default: turns, lists and the move answer 404 module_disabled, the status says why, the panel is unchanged', async () => {
  assert.equal(moduleEnabled(app, 'craft', pid), false)
  assert.deepEqual([(await ask({ message: 'Hi', surface: 'craft' }, editor)).status, (await ask({ message: 'Hi', surface: 'craft' }, editor)).code], [404, 'module_disabled'])
  assert.deepEqual(await code('GET', `${P}/conversations?surface=craft`, editor), [404, 'module_disabled'])
  const st = (await call('GET', `${P}/status?surface=craft`, editor)).json
  assert.deepEqual([st.available, st.surface, st.name, st.reason.code, st.voice.available], [false, 'craft', 'Craft', 'module_disabled', false])
  assert.deepEqual(await code('POST', '/v1/ai/assistant', { body: { message: 'Hi', surface: 'craft' } }), [404, 'module_disabled'])
  const panel = await ask({ message: 'Hi' }, editor)
  assert.equal(panel.status, 200, panel.text)
  assert.ok(!names(fake.requests.at(-1)!).includes('set_craft_plan'))
  const id = of(panel.events, 'conversation')[0].id
  assert.deepEqual(await code('PATCH', `${P}/conversations/${id}`, { ...editor, body: { surface: 'craft' } }), [404, 'module_disabled'])
})

test('the switch at each level: the server, the organization, the project; without AI there is no Craft', async () => {
  const org = app.admin.project(pid)!.organizationId!
  setInstanceModules(app, { craft: true })
  assert.equal((await call('GET', `${P}/status?surface=craft`, editor)).json.available, true)
  setOrganizationModules(app, org, { craft: false })
  assert.equal((await ask({ message: 'Hi', surface: 'craft' }, editor)).code, 'module_disabled')
  setOrganizationModules(app, org, { craft: null })
  setProjectModules(app, pid, { craft: false })
  assert.equal((await ask({ message: 'Hi', surface: 'craft' }, editor)).code, 'module_disabled')
  assert.equal((await call('GET', '/v1/ai/assistant/status?surface=craft')).json.available, true, 'outside projects the switch is the server\'s')
  setProjectModules(app, pid, { craft: null, ai: false })
  assert.equal((await ask({ message: 'Hi', surface: 'craft' }, editor)).code, 'module_disabled')
  setProjectModules(app, pid, { ai: null })
  assert.equal(moduleEnabled(app, 'craft', pid), true)
})

test('who may: anonymous 401, a role without AI and a wrong surface are refused', async () => {
  const viewer = await h.member('viewer@craft.test', 'viewer')
  assert.equal((await ask({ message: 'Hi', surface: 'craft' }, { anonymous: true })).status, 401)
  assert.equal((await ask({ message: 'Hi', surface: 'craft' }, viewer)).status, 403)
  assert.deepEqual(await code('GET', `${P}/conversations?surface=board`, editor), [400, 'bad_request'])
  assert.equal((await ask({ message: 'Hi', surface: 'board' }, editor)).code, 'bad_request')
})

test('a Craft turn: the craft agent and its limits, the plan as an event, stored, shown again to the model; the log and the panel\'s list tell the surfaces apart', async () => {
  fake.script = [() => ({ calls: [{ name: 'set_craft_plan', args: PLAN }] }), () => ({ text: 'Articles first.' })]
  const r = await ask({ message: 'Make me a blog', surface: 'craft' }, editor)
  assert.equal(r.status, 200, r.text)
  const cv = of(r.events, 'conversation')[0]
  assert.equal(cv.surface, 'craft')
  assert.deepEqual(of(r.events, 'plan'), [{ plan: PLAN }])
  assert.equal(of(r.events, 'approval').length, 0, 'the plan needs no click')
  assert.ok(names(fake.requests.at(-1)!).includes('set_craft_plan'))
  const agent = builtinAgent(app, pid, 'craft')
  assert.deepEqual([agent.name, agent.limits.maxSteps, agent.limits.maxToolCalls, agent.limits.maxRunMinutes, agent.limits.maxRunUsd], ['Craft', 60, 200, 20, 3])
  const stored = assistant(app).store.get(cv.id)!
  assert.deepEqual([stored.agentId, stored.surface, stored.plan], [agent.id, 'craft', PLAN])
  const row = listAiCalls(app, { projectId: pid, feature: 'assistant' }, { page: 1, pageSize: 5 }).calls[0]
  assert.equal((row.details as any).surface, 'craft')

  const list = async (q: string, who: CallOpts = editor) => (await call('GET', `${P}/conversations${q}`, who)).json.conversations as any[]
  assert.ok(!(await list('')).some((c) => c.id === cv.id), 'the panel lists its own')
  assert.deepEqual((await list('?surface=craft')).map((c) => [c.id, c.surface, c.plan]), [[cv.id, 'craft', PLAN]])
  assert.deepEqual(new Set((await list('?all=1', {})).map((c) => c.surface)), new Set(['assistant', 'craft']), 'the audit shows both')
  assert.deepEqual(await list('?surface=craft', other), [])
  assert.equal((await call('GET', `${P}/conversations/${cv.id}`, editor)).json.conversation.plan.title, 'A blog')
  assert.equal((await call('GET', `${P}/conversations/${cv.id}`, other)).status, 404)

  // The next turn: the surface is the conversation's, the plan is data for the model, a mismatch is 409.
  const next = await ask({ message: 'Go on', conversationId: cv.id }, editor)
  assert.equal(next.status, 200, next.text)
  assert.match(JSON.stringify(fake.requests.at(-1)), /Three first articles/)
  assert.equal((await ask({ message: 'Go on', conversationId: cv.id, surface: 'assistant' }, editor)).code, 'conversation_surface')
})

test('the plan is model output: capped, cleaned and refused with a reason the model can use', async () => {
  const long = checkPlan({ title: 'x'.repeat(500), steps: [{ id: 'a', title: 'y\n\u0007'.repeat(300), status: 'done', note: 'z'.repeat(900) }] })
  assert.deepEqual([long.title.length, long.steps[0].title.length, long.steps[0].note!.length], [PLAN_LIMITS.title, PLAN_LIMITS.stepTitle, PLAN_LIMITS.note])
  // eslint-disable-next-line no-control-regex
  assert.ok(!/[\u0000-\u001f]/.test(long.steps[0].title))
  for (const bad of [null, { title: 'x' }, { title: 'x', steps: [] }, { title: '', steps: PLAN.steps }, { title: 'x', steps: [PLAN.steps[0], PLAN.steps[0]] }, { title: 'x', steps: [{ id: 'a', title: 'b', status: 'later' }] }, { title: 'x', steps: Array.from({ length: 21 }, (_, i) => ({ id: String(i), title: 't', status: 'todo' })) }]) {
    assert.throws(() => checkPlan(bad), (e: any) => e.status === 400 && e.code === 'invalid_plan' && !!e.hint, JSON.stringify(bad)?.slice(0, 80))
  }
  // On the panel the tool does not exist, also not for a forged call.
  fake.script = [() => ({ calls: [{ name: 'set_craft_plan', args: PLAN }] }), () => ({ text: 'ok' })]
  const r = await ask({ message: 'Plan it' }, editor)
  assert.equal(of(r.events, 'plan').length, 0)
  assert.equal(assistant(app).store.get(of(r.events, 'conversation')[0].id)!.plan, null)
})

test('Open in Craft: the owner of the conversation moves it, once and one way; nobody else and no token', async () => {
  const r = await ask({ message: 'Help me with a page' }, editor)
  const id = of(r.events, 'conversation')[0].id
  const path = `${P}/conversations/${id}`
  assert.equal((await ask({ message: 'More', conversationId: id, surface: 'craft' }, editor)).code, 'conversation_surface')
  assert.equal((await call('PATCH', path, { ...other, body: { surface: 'craft' } })).status, 404, 'another member')
  const secret = await h.token(['content:read', 'content:write', 'ai:use'])
  const byToken = await call('PATCH', path, { token: secret, body: { surface: 'craft' } })
  assert.ok([403, 404].includes(byToken.status), byToken.text)
  assert.equal(assistant(app).store.get(id)!.surface, 'assistant')
  const moved = await call('PATCH', path, { ...editor, body: { surface: 'craft' } })
  assert.deepEqual([moved.status, moved.json.conversation.surface], [200, 'craft'], moved.text)
  assert.equal(assistant(app).store.get(id)!.agentId, builtinAgent(app, pid, 'craft').id)
  assert.deepEqual(await code('PATCH', path, { ...editor, body: { surface: 'assistant' } }), [409, 'conversation_surface'])
  assert.equal((await ask({ message: 'More', conversationId: id, surface: 'craft' }, editor)).status, 200)
})

test('Craft\'s own kill switch stops Craft and leaves the panel; the assistant\'s own switch does not open Craft for others', async () => {
  setBuiltin(app, pid, 'craft', { enabled: false })
  assert.deepEqual([(await ask({ message: 'Hi', surface: 'craft' }, editor)).code, (await ask({ message: 'Hi', surface: 'craft' })).code], ['ai_agent_disabled', 'ai_agent_disabled'])
  assert.equal((await call('GET', `${P}/status?surface=craft`, editor)).json.reason.code, 'ai_agent_disabled')
  assert.equal((await ask({ message: 'Hi' }, editor)).status, 200)
  setBuiltin(app, pid, 'craft', { enabled: true })
})

test('with the module off again the conversations are kept, not listed or opened, and an admin\'s audit still reads them', async () => {
  const mine = (await call('GET', `${P}/conversations?surface=craft`, editor)).json.conversations
  assert.ok(mine.length)
  setProjectModules(app, pid, { craft: false })
  assert.deepEqual(await code('GET', `${P}/conversations/${mine[0].id}`, editor), [404, 'module_disabled'])
  assert.equal((await ask({ message: 'Go on', conversationId: mine[0].id }, editor)).code, 'module_disabled')
  assert.equal((await call('GET', `${P}/conversations/${mine[0].id}`)).status, 200)
  setProjectModules(app, pid, { craft: null })
  assert.equal((await call('GET', `${P}/conversations/${mine[0].id}`, editor)).status, 200)
})

test('outside projects: Craft on the server\'s model, with the plan and its own list', async () => {
  fake.script = [() => ({ calls: [{ name: 'set_craft_plan', args: PLAN }] }), () => ({ text: 'A project first.' })]
  const r = await ask({ message: 'Start a site', surface: 'craft' }, {}, '/v1/ai/assistant')
  assert.equal(r.status, 200, r.text)
  const id = of(r.events, 'conversation')[0].id
  assert.deepEqual(of(r.events, 'plan'), [{ plan: PLAN }])
  assert.ok(systemString(fake.requests.at(-1)!.system).length > 0)
  assert.deepEqual((await call('GET', '/v1/ai/assistant/conversations?surface=craft')).json.conversations.map((c: any) => c.id), [id])
  assert.ok(!(await call('GET', '/v1/ai/assistant/conversations')).json.conversations.some((c: any) => c.id === id))
})

test('the guide: Craft\'s prompt carries the skill as a cached segment, the panel\'s does not; read_docs opens its topic files', async () => {
  setInstanceModules(app, { ai: true, craft: true })
  setProjectModules(app, pid, {})
  fake.script = [() => ({ calls: [{ name: 'read_docs', args: { path: 'separe://skill/separe-craft/references/content-model.md' } }, { name: 'read_docs', args: { path: 'separe://skill/separe-craft/references/nope.md' } }] })]
  const r = await ask({ message: 'We need a blog.', surface: 'craft' }, editor)
  assert.equal(r.status, 200, r.text)
  const req = fake.requests.at(-2)!
  const segments = req.system as { id: string; text: string; cache: string }[]
  const guide = segments.find((s) => s.id === 'skill')!
  assert.equal(guide.cache, 'stable')
  assert.match(guide.text, /^# How to build in Separe\n/)
  assert.match(guide.text, /\]\(separe:\/\/skill\/separe-craft\/references\/content-model\.md\)/)
  assert.doesNotMatch(guide.text, /Audience|separe-version|_Separe \d/)
  const results = fake.requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => m.content as string)
  assert.match(results[0], /From words to things/)
  assert.match(results[1], /skill_file_not_found/)
  assert.deepEqual(of(r.events, 'citation'), [], 'a topic file is not a source of an answer')
  await ask({ message: 'Hi' }, editor)
  assert.ok(!(fake.requests.at(-1)!.system as { id: string }[]).some((s) => s.id === 'skill'))
})

test('documents of one answer refer to each other before they are applied; the next turn knows which ones were', async () => {
  let author = ''
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'person', type: 'document', title: 'Person', fields: [{ name: 'name', type: 'string' }] },
    { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }, { name: 'author', type: 'reference', to: [{ type: 'person' }] }] }] } } })).status, 200)
  const result = (req: ChatRequest) => JSON.parse(/\{[\s\S]*\}/.exec(req.messages.filter((m) => m.role === 'tool').at(-1)!.content as string)![0])
  fake.script = [
    () => ({ calls: [{ name: 'propose_create', args: { type: 'person', attributes: { name: 'Eva' }, summary: 'The author' } }] }),
    (req) => { author = result(req).documentId; return { calls: [{ name: 'propose_create', args: { type: 'post', attributes: { title: 'First', author }, summary: 'The article' } }, { name: 'propose_create', args: { type: 'post', attributes: { title: 'Second' }, summary: 'Another' } }] } },
  ]
  const r = await ask({ message: 'Two articles by Eva.', surface: 'craft' }, editor)
  const conv = of(r.events, 'conversation')[0].id
  const proposals = of(r.events, 'proposal').map((e) => e.proposal)
  assert.deepEqual(proposals.map((p) => p.valid), [true, true, true])
  const act = async (id: string, what: string) => assert.equal((await call('POST', `${P}/production/proposals/${id}/${what}`, { ...editor, body: { conversationId: conv } })).status, 200)
  await act(proposals[0].id, 'apply'); await act(proposals[1].id, 'apply'); await act(proposals[2].id, 'discard')
  await ask({ message: 'Go on.', conversationId: conv }, editor)
  const notes = fake.requests.at(-1)!.messages.filter((m) => m.role === 'user' && /What the person did/.test(m.content as string))
  assert.equal(notes.length, 1, 'one note for the answer')
  assert.match(notes[0].content as string, new RegExp(`- person ${author}: applied to the draft\\n- post [\\w-]+: applied to the draft\\n- post [\\w-]+: discarded`))
})

test('an answer that works past its time ends with a report; the limit is the agent\'s', async () => {
  const real = Date.now
  try {
    fake.script = [() => { Date.now = () => real() + 21 * 60_000; return { calls: [{ name: 'set_craft_plan', args: PLAN }] } }, () => ({ text: 'The model is planned; nothing is written yet.' })]
    const r = await ask({ message: 'Build all of it', surface: 'craft' }, editor)
    assert.equal(of(r.events, 'error').length, 0, r.text)
    assert.match(fake.requests.at(-1)!.messages.at(-1)!.content as string, /20 minutes/)
    assert.match(r.text, /The model is planned/)
  } finally { Date.now = real }
})

test('a person\'s export has the surface and the plan', async () => {
  const r = await call('GET', '/v1/auth/ai/export', editor)
  assert.equal(r.status, 200, r.text)
  const threads = (r.json.threads ?? r.json.data?.threads) as { surface: string; plan?: { title: string } }[]
  assert.ok(threads.some((t) => t.surface === 'craft' && t.plan?.title === PLAN.title))
  assert.ok(threads.some((t) => t.surface === 'assistant' && !('plan' in t)))
})

test('the upgrade: a custom agent that has the slug of Craft gets another one, on both engines', () => {
  const update = (engine: string) => /^UPDATE ai_agents[^;]+/m.exec(readFileSync(new URL(`../src/store/${engine}/migrations/160_craft.sql`, import.meta.url), 'utf8'))![0]
  assert.equal(update('sqlite'), update('postgres'))
  const db = app.admin.db
  const from = builtinAgent(app, pid, 'craft').id, bot = 'agt_ABCDEFGH1234'
  const columns = 'project_id, kind, name'
  db.prepare("UPDATE ai_agents SET slug = 'craft-builtin' WHERE id = ?").run(from)
  db.prepare(`INSERT INTO ai_agents (id, slug, ${columns}, autonomy, created_at, updated_at) SELECT ?, 'craft', project_id, 'custom', 'Mine', autonomy, created_at, updated_at FROM ai_agents WHERE id = ?`).run(bot, from)
  db.prepare(update('sqlite')).run()
  assert.equal((db.prepare('SELECT slug FROM ai_agents WHERE id = ?').get(bot) as { slug: string }).slug, 'craft-abcdefgh')
  db.prepare("UPDATE ai_agents SET slug = 'craft' WHERE id = ?").run(from)
  db.prepare(update('sqlite')).run()
  assert.equal((db.prepare('SELECT slug FROM ai_agents WHERE id = ?').get(from) as { slug: string }).slug, 'craft', 'the built-in agent keeps it')
})
