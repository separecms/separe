// TES-770: a person's assistant conversations over MCP. Their own connection (a personal agent token) lists, reads,
// renames and deletes that person's conversations (list_ai_runs { kind: "conversation", mine: true }, call_api PATCH and
// DELETE …/ai/assistant/conversations/<id>); another person's conversation does not exist for it, and a project token
// without a person has no conversations of its own.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { setInstanceModules } from '../src/modules.ts'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import type { ChatEvent, ChatRequest, LlmProvider } from '../src/ai/provider.ts'
import { setBuiltin } from '../src/ai/agents.ts'

class FakeChat implements LlmProvider {
  name = 'fake'
  model = 'fake-chat-1'
  async complete(): Promise<never> { throw new Error('not used') }
  async *chat(_req: ChatRequest): AsyncGenerator<ChatEvent> {
    yield { type: 'text', text: 'Noted.' }
    yield { type: 'done', result: { stopReason: 'end', model: this.model, provider: this.name, message: { role: 'assistant', content: 'Noted.' },
      usage: { inputTokens: 10, outputTokens: 3, cachedInputTokens: 0, costUsd: 0 }, raw: { stopReason: 'stub', usage: {} } } }
  }
}

const h = await securityHarness()
const { app, call, pid } = h
agents(app).setProvider(new FakeChat())
after(() => h.cleanup())

let rpcId = 0
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: { project: pid, ...args } } } })
  const text = r.json.result?.content?.[0]?.text as string
  const data = text ? JSON.parse(text) : r.json
  return { ok: !r.json.result?.isError, data: r.json.result?.isError ? data.error ?? data : data }
}
const conversationOf = (text: string) => JSON.parse(/event: conversation\ndata: (.*)/.exec(text)![1]).id as string

let ada: Awaited<ReturnType<typeof h.member>>
let ben: Awaited<ReturnType<typeof h.member>>
let adaPat = ''
let adaConv = ''
let benConv = ''

before(async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true, name: 'Ada' })
  ada = await h.member('ada@conv.test', 'editor')
  ben = await h.member('ben@conv.test', 'editor')
  const ask = async (who: typeof ada, message: string) => {
    const r = await call('POST', `/p/${pid}/v1/ai/assistant/production`, { body: { message }, ...who })
    assert.equal(r.status, 200, r.text)
    return conversationOf(r.text)
  }
  adaConv = await ask(ada, 'Plan the spring campaign')
  await ask(ada, 'Another question')
  benConv = await ask(ben, 'Ben\'s private question')
  const pat = await call('POST', '/v1/auth/agent-tokens', { cookie: ada.cookie, csrf: ada.csrf, body: { label: 'ada agent', permissions: ['content:read', 'content:write'] } })
  assert.equal(pat.status, 201, pat.text)
  adaPat = pat.json.secret
})

test('a person\'s own agent lists and reads that person\'s conversations, and finds them by words', async () => {
  const list = await tool(adaPat, 'list_ai_runs', { kind: 'conversation', mine: true })
  assert.ok(list.ok, JSON.stringify(list.data))
  assert.equal(list.data.conversations.length, 2)
  assert.ok(list.data.conversations.every((c: any) => c.id !== benConv), 'never another person\'s')
  const found = await tool(adaPat, 'list_ai_runs', { kind: 'conversation', mine: true, q: 'spring' })
  assert.deepEqual(found.data.conversations.map((c: any) => c.id), [adaConv])
  const one = await tool(adaPat, 'list_ai_runs', { id: adaConv, mine: true })
  assert.ok(one.ok, JSON.stringify(one.data))
  assert.equal(one.data.readOnly, false)
  assert.deepEqual(one.data.messages.map((m: any) => m.role), ['user', 'assistant'])
  assert.equal(one.data.messages[0].content, 'Plan the spring campaign')
})

test('rename and delete through call_api; another person\'s conversation is not found', async () => {
  const renamed = await tool(adaPat, 'call_api', { method: 'PATCH', path: `/p/${pid}/v1/ai/assistant/conversations/${adaConv}`, body: { title: 'Spring campaign' } })
  assert.ok(renamed.ok, JSON.stringify(renamed.data))
  assert.equal(renamed.data.conversation.title, 'Spring campaign')
  for (const args of [{ id: benConv, mine: true }]) {
    const other = await tool(adaPat, 'list_ai_runs', args)
    assert.equal(other.ok, false)
    assert.equal(other.data.code, 'not_found')
  }
  const notHers = await tool(adaPat, 'call_api', { method: 'PATCH', path: `/p/${pid}/v1/ai/assistant/conversations/${benConv}`, body: { title: 'Mine now' } })
  assert.equal(notHers.ok, false)
  assert.equal(notHers.data.code, 'not_found')
  const gone = await tool(adaPat, 'call_api', { method: 'DELETE', path: `/p/${pid}/v1/ai/assistant/conversations/${adaConv}`, confirm: true })
  assert.ok(gone.ok, JSON.stringify(gone.data))
  assert.equal((await tool(adaPat, 'list_ai_runs', { kind: 'conversation', mine: true })).data.conversations.length, 1)
  assert.equal((await call('GET', `/p/${pid}/v1/ai/assistant/conversations/${benConv}`, ben)).status, 200, 'Ben\'s stays')
})

test('denied: a project token has no person (403); the audit view stays with project admins', async () => {
  const token = await h.token(['content:read'])
  const none = await tool(token, 'list_ai_runs', { kind: 'conversation', mine: true })
  assert.equal(none.ok, false)
  assert.equal(none.data.code, 'forbidden')
  assert.match(none.data.hint, /personal agent token|OAuth/)
  const audit = await tool(adaPat, 'list_ai_runs', { kind: 'conversation' })
  assert.equal(audit.ok, false, 'an editor\'s agent does not get every conversation')
  const direct = await call('GET', `/p/${pid}/v1/ai/assistant/conversations`, { token })
  assert.equal(direct.status, 403)
})

test('TES-1000: ask_assistant talks to Craft as the person; list_ai_runs lists its conversations by surface', async () => {
  const pat = await call('POST', '/v1/auth/agent-tokens', { cookie: ada.cookie, csrf: ada.csrf, body: { label: 'ada builder', permissions: ['content:read', 'content:write', 'ai:use'] } })
  assert.equal(pat.status, 201, pat.text)
  const builder = pat.json.secret as string
  setInstanceModules(app, { craft: false })
  const off = await tool(builder, 'ask_assistant', { message: 'We need a blog', surface: 'craft' })
  assert.deepEqual([off.ok, off.data.code], [false, 'module_disabled'])
  setInstanceModules(app, { craft: true })
  const r = await tool(builder, 'ask_assistant', { message: 'We need a blog', surface: 'craft' })
  assert.ok(r.ok, JSON.stringify(r.data))
  assert.equal(r.data.surface, 'craft')
  const ids = async (args: Record<string, unknown>) => ((await tool(builder, 'list_ai_runs', { kind: 'conversation', mine: true, ...args })).data.conversations as { id: string }[]).map((c) => c.id)
  assert.deepEqual(await ids({ surface: 'craft' }), [r.data.conversationId])
  assert.ok(!(await ids({})).includes(r.data.conversationId))
  const again = await tool(builder, 'ask_assistant', { message: 'And authors', conversationId: r.data.conversationId, surface: 'assistant' })
  assert.deepEqual([again.ok, again.data.code], [false, 'conversation_surface'])
  // Moving a conversation of the panel to Craft is the person's, in the Studio.
  const panel = (await tool(builder, 'ask_assistant', { message: 'In the panel' })).data.conversationId
  const moved = await tool(builder, 'call_api', { method: 'PATCH', path: `/p/${pid}/v1/ai/assistant/conversations/${panel}`, body: { surface: 'craft' } })
  assert.deepEqual([moved.ok, moved.data.code], [false, 'human_required'], JSON.stringify(moved.data))
})
