// TES-777: personas of the assistant (how it answers). Four built-ins ship on (Separe, the default, cannot be switched
// off), plugins add theirs where they are on, and instance, organization and project admins define their own. One
// three-level switch and a default at each level; the person picks per conversation (stored on it, the last choice is
// their default) and a switch applies from the next message. A persona changes the prompt, the effort and the toolsets
// loaded first; it never widens access. A scripted fake model; no network.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import type { ChatEvent, ChatRequest, ChatToolCall, LlmProvider } from '../src/ai/provider.ts'
import { systemString } from '../src/ai/provider.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { personasAt, pickPersona } from '../src/ai/personas.ts'
import { setInstancePlugins } from '../src/plugins/enablement.ts'
import { compile } from '../src/ai/compiler.ts'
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
  const r = await call('POST', `/p/${pid}/v1/ai/assistant/production`, { body, ...who })
  assert.equal(r.status, 200, r.text)
  return sse(r.text)
}
const of = (events: Ev[], name: string) => events.filter((e) => e.event === name).map((e) => e.data)
const sys = (req: ChatRequest) => systemString(req.system)
const names = (req: ChatRequest) => (req.tools ?? []).map((t) => t.name)
const personas = (path = `/v1/projects/${pid}/ai/personas`, who: Who = {}) => call('GET', path, who)
const setPersonas = (body: Record<string, unknown>, path = `/v1/projects/${pid}/ai/personas`, who: Who = {}) => call('PATCH', path, { body, ...who })

let editor: Who & { user: { id: string } }
let org = ''
before(async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true, name: 'Ada' })
  editor = await h.member('editor@personas.test', 'editor')
  org = app.identity.orgs.ofProject(pid) ?? ''
})

test('the built-ins ship on, Separe is the default and cannot be switched off; editors read, admins write, dryRun saves nothing', async () => {
  const r = await personas()
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.personas.map((p: any) => [p.id, p.enabled, p.source]), [['separe', true, 'builtin'], ['short', true, 'builtin'], ['detailed', true, 'builtin'], ['technical', true, 'builtin']])
  assert.equal(r.json.default, 'separe')
  // TES-782: the settings view shows what shapes a built-in's answers (its guidance); Separe has none of its own.
  assert.match(r.json.personas.find((p: any) => p.id === 'short').guidance, /one or two sentences/)
  assert.equal(r.json.personas.find((p: any) => p.id === 'separe').guidance, null)
  const off = await setPersonas({ enabled: { separe: false } })
  assert.equal(off.status, 400)
  assert.equal(off.json.error.code, 'invalid_persona')
  assert.equal((await personas(undefined, editor)).status, 200)
  const denied = await setPersonas({ enabled: { short: false } }, undefined, editor)
  assert.equal(denied.status, 403)
  const dry = await setPersonas({ enabled: { short: false }, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.changed, true)
  assert.equal((await personas()).json.personas.find((p: any) => p.id === 'short').enabled, true)
  assert.equal((await setPersonas({ enabled: { nope: false } })).json.error.code, 'persona_not_found')
  assert.equal((await setPersonas({ personas: [{ id: 'short', name: 'Mine' }] })).json.error.code, 'invalid_persona') // a built-in id
})

test('the three-level switch and the default: the server turns off for everyone, an organization for its projects, the most specific default wins', async () => {
  assert.equal((await setPersonas({ enabled: { short: false }, default: 'detailed' }, '/v1/instance/ai/personas')).status, 200)
  if (org) assert.equal((await setPersonas({ enabled: { technical: false } }, `/v1/organizations/${org}/ai/personas`)).status, 200)
  let r = (await personas()).json
  const st = (id: string) => r.personas.find((p: any) => p.id === id)
  assert.deepEqual([st('short').enabled, st('short').switchSource], [false, 'instance'])
  if (org) assert.deepEqual([st('technical').enabled, st('technical').switchSource], [false, 'organization'])
  assert.equal(r.default, 'detailed')
  // A project cannot turn on what a level above keeps off; it picks its own default.
  assert.equal((await setPersonas({ enabled: { short: true }, default: 'separe' })).status, 200)
  r = (await personas()).json
  assert.equal(st('short').enabled, false)
  assert.equal(r.default, 'separe')
  // A default that is off is refused at its level.
  assert.equal((await setPersonas({ enabled: { detailed: false }, default: 'detailed' })).json.error.code, 'persona_disabled')
  // Back to the defaults.
  await setPersonas({ enabled: { short: null, detailed: null }, default: null }, '/v1/instance/ai/personas')
  if (org) await setPersonas({ enabled: { technical: null } }, `/v1/organizations/${org}/ai/personas`)
  await setPersonas({ enabled: { short: null }, default: null })
  assert.ok((await personas()).json.personas.every((p: any) => p.enabled))
})

test('the person picks per conversation: stored on it, the next message keeps it, a switch is marked, the last choice is the default', async () => {
  fake.requests = []
  let ev = await ask({ message: 'Hello', persona: 'short' }, editor)
  const conv = of(ev, 'conversation')[0]
  assert.equal(conv.persona.id, 'short')
  assert.match(sys(fake.requests[0]), /Answer as "Short"/)
  assert.equal(fake.requests[0].effort, 'low') // the persona's effort
  ev = await ask({ message: 'And now?', conversationId: conv.id }, editor)
  assert.equal(of(ev, 'conversation')[0].persona.id, 'short')
  ev = await ask({ message: 'Explain it', conversationId: conv.id, persona: 'detailed' }, editor)
  assert.match(sys(fake.requests.filter((r) => !sys(r).startsWith('You write a short title')).at(-1)!), /Answer as "Detailed"/) // TES-815: the third turn also retitles
  const read = await call('GET', `/p/${pid}/v1/ai/assistant/conversations/${conv.id}`, { ...editor })
  assert.equal(read.json.conversation.persona, 'detailed')
  assert.deepEqual(read.json.messages.filter((m: any) => m.role === 'user').map((m: any) => m.persona), ['short', 'short', 'detailed'])
  // A new conversation starts with the person's last choice; the status says so.
  assert.equal((await call('GET', `/p/${pid}/v1/ai/assistant/status?dataset=production`, { ...editor })).json.persona, 'detailed')
  ev = await ask({ message: 'A new one' }, editor)
  assert.equal(of(ev, 'conversation')[0].persona.id, 'detailed')
  // Separe adds nothing to the prompt (the platform rules are its voice).
  fake.requests = []
  await ask({ message: 'Plain', persona: 'separe' })
  assert.doesNotMatch(sys(fake.requests[0]), /Answer as "/)
  assert.equal(fake.requests[0].effort, undefined)
})

test('an unknown or switched-off persona is refused before the turn, with a hint', async () => {
  const unknown = await call('POST', `/p/${pid}/v1/ai/assistant/production`, { body: { message: 'Hi', persona: 'nope' } })
  assert.equal(unknown.status, 404)
  assert.equal(unknown.json.error.code, 'persona_not_found')
  assert.ok(unknown.json.error.hint)
  await setPersonas({ enabled: { technical: false } })
  const off = await call('POST', `/p/${pid}/v1/ai/assistant/production`, { body: { message: 'Hi', persona: 'technical' } })
  assert.equal(off.status, 409)
  assert.equal(off.json.error.code, 'persona_disabled')
  await setPersonas({ enabled: { technical: null } })
})

test('a persona\'s toolsets load from the first message; its instructions apply only while it is picked', async () => {
  fake.requests = []
  await ask({ message: 'Show me the schema', persona: 'technical' })
  assert.ok(names(fake.requests[0]).includes('upsert_type'), names(fake.requests[0]).join(', ')) // the schema toolset, without load_tools
  const ins = await call('POST', `/v1/projects/${pid}/ai/instructions`, { body: { level: 'project', slug: 'seo-voice', title: 'SEO voice', body: 'Always name the focus keyword.', appliesTo: { personas: ['seo-writer'] } } })
  assert.equal(ins.status, 201, ins.text)
  assert.equal((await setPersonas({ personas: [{ id: 'seo-writer', name: 'SEO writer', description: 'Writes to a brief', starters: ['Write a post about our launch'] }] })).status, 200)
  fake.requests = []
  await ask({ message: 'Write', persona: 'seo-writer' })
  assert.match(sys(fake.requests[0]), /Always name the focus keyword/)
  assert.match(sys(fake.requests[0]), /Answer as "SEO writer".*Writes to a brief/)
  assert.equal((await personas()).json.personas.find((p: any) => p.id === 'seo-writer').guidance, null) // own personas: their instructions
  // The chat's status keeps the guidance out (the picker needs none of it).
  assert.equal('guidance' in (await call('GET', `/p/${pid}/v1/ai/assistant/status?dataset=production`)).json.personas[1], false)
  fake.requests = []
  await ask({ message: 'Write', persona: 'separe' })
  assert.doesNotMatch(sys(fake.requests[0]), /Always name the focus keyword/)
  const bad = await call('POST', `/v1/projects/${pid}/ai/instructions`, { body: { level: 'project', slug: 'bad-persona', title: 'X', body: 'Y', appliesTo: { personas: ['Not An Id'] } } })
  assert.equal(bad.status, 400)
  // The chat's picker: the status lists the enabled personas with their starters.
  const st = (await call('GET', `/p/${pid}/v1/ai/assistant/status?dataset=production`)).json
  assert.deepEqual(st.personas.find((p: any) => p.id === 'seo-writer').starters, ['Write a post about our launch'])
})

test('a persona never widens access: an editor with an admin toolset gets no admin tools, and a member outside projects changes no server setting', async () => {
  assert.equal((await setPersonas({ personas: [{ id: 'admin-helper', name: 'Admin helper', description: 'Acts as an admin', toolsets: ['admin'] }] })).status, 200)
  fake.requests = []
  await ask({ message: 'List the tokens', persona: 'admin-helper' }, editor)
  for (const n of ['list_tokens', 'create_token', 'update_members']) assert.ok(!names(fake.requests[0]).includes(n), n)
  // Outside projects: the instance-level personas only; a member's scope "instance" call is refused before any card.
  const member = { ...(await h.login('editor@personas.test', 'member-password-1')) }
  const st = (await call('GET', '/v1/ai/assistant/status', { ...member })).json
  assert.deepEqual(st.personas.map((p: any) => p.id), ['separe', 'short', 'detailed', 'technical'])
  fake.script = [() => ({ calls: [{ name: 'update_settings', args: { scope: 'instance', section: 'modules', value: { analytics: true } } }] }), () => ({ text: 'Refused.' })]
  const r = await call('POST', '/v1/ai/assistant', { body: { message: 'Turn analytics on', persona: 'technical' }, ...member })
  assert.equal(r.status, 200, r.text)
  const ev = sse(r.text)
  assert.equal(of(ev, 'call').length, 0)
  assert.match(JSON.stringify(of(ev, 'tool')), /unknown_tool|forbidden/) // a member's toolbox has no server settings, whatever the persona
  const n = Number((stmt(app.admin.db, "SELECT COUNT(*) AS n FROM ai_run_approvals WHERE status = 'pending' AND tool = 'update_settings'").get() as { n: number }).n)
  assert.equal(n, 0)
  // A project persona is not offered outside projects.
  assert.equal((await call('POST', '/v1/ai/assistant', { body: { message: 'Hi', persona: 'admin-helper' }, ...member })).json.error.code, 'persona_not_found')
})

test('a plugin persona shows only where the plugin is on', () => {
  app.plugins.plugins.set('persona-test', { name: 'persona-test', manifest: { name: 'persona-test', provides: { personas: [{ id: 'seo-expert', name: 'SEO expert', description: 'Audits and fixes', guidance: 'Check titles and descriptions first.' }] } } } as never)
  try {
    const on = personasAt(app, { projectId: pid })
    assert.equal(on.personas.find((p) => p.id === 'seo-expert')?.source, 'plugin')
    assert.match(compile({ app, project: app.project(pid), surface: 'assistant', dataset: 'production', platform: { text: '' }, persona: pickPersona(on, { requested: 'seo-expert' }) }).segments.map((s) => s.text).join('\n'), /Check titles and descriptions first/)
    setInstancePlugins(app, { 'persona-test': false })
    assert.equal(personasAt(app, { projectId: pid }).personas.some((p) => p.id === 'seo-expert'), false)
    assert.equal(personasAt(app, {}).personas.some((p) => p.id === 'seo-expert'), false) // never outside projects
  } finally {
    setInstancePlugins(app, { 'persona-test': null })
    app.plugins.plugins.delete('persona-test')
  }
})

test('the agent path: get_project_context lists the personas and the default; changing them is Studio only, a dry run too', async () => {
  const tok = await h.token(['content:read', 'content:write', 'admin'])
  const mcp = async (name: string, args: Record<string, unknown>) => {
    const r = await call('POST', '/mcp?toolsets=all', { body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, token: tok })
    return JSON.parse(r.json.result.content[0].text)
  }
  const ctx = await mcp('get_project_context', {})
  assert.equal(ctx.personas.default, 'separe')
  assert.ok(ctx.personas.list.some((p: any) => p.id === 'technical'))
  // TES-856: personas are Studio only; the refusal names the Studio screen.
  for (const dryRun of [true, false]) {
    const refused = await mcp('update_settings', { section: 'ai.personas', value: { enabled: { detailed: false } }, dryRun })
    assert.equal(refused.error?.code, 'studio_only', JSON.stringify(refused))
    assert.match(refused.error.details.url, /\/settings\/ai\/personas$/)
  }
  assert.equal(personasAt(app, { projectId: pid }).personas.find((p) => p.id === 'detailed')?.enabled, true)
  const person = await setPersonas({ enabled: { detailed: false }, dryRun: true })
  assert.equal(person.status, 200, `a person previews it: ${person.text}`)
  assert.equal(person.json.dryRun, true)
})
