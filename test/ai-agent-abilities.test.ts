// TES-935: "Can / Asks first / Cannot" (src/ai/abilities.ts): the list a person reads is what a run meets, at every
// level, role and mix of settings; the plain bugs (a denied group that denied nothing, a private type nobody warned of).
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import type { AgentAbilities, AgentAbility } from '../src/ai/abilities.ts'
import type { ChatEvent, ChatRequest, ChatToolCall, LlmProvider } from '../src/ai/provider.ts'

type Call = { name: string; args?: Record<string, unknown> }
class Fake implements LlmProvider {
  name = 'fake'
  model = 'fake-1'
  script: Call[][] = []
  async complete(): Promise<never> { throw new Error('not used') }
  async *chat(_req: ChatRequest): AsyncGenerator<ChatEvent> {
    const toolCalls: ChatToolCall[] = (this.script.shift() ?? []).map((c, i) => ({ id: `c${this.script.length}_${i}`, name: c.name, arguments: c.args ?? {} }))
    yield { type: 'done', result: { stopReason: toolCalls.length ? 'tool_use' : 'end', model: this.model, provider: this.name, message: { role: 'assistant', content: 'Done.', ...(toolCalls.length ? { toolCalls } : {}) },
      usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, costUsd: 0.0001 }, raw: { stopReason: 'stub', usage: {} } } } as never
  }
}
const outbox = { name: 'outbox', version: '1.0.0', mcpTools: () => [{ name: 'outbox_post', title: 'Post', description: 'Sends data out (a test tool).', permission: 'content:read', egress: true, untrustedOutput: false, inputSchema: { type: 'object', properties: {} }, run: () => ({ ok: true }) }] }
const h = await securityHarness({}, { plugins: [outbox] })
const { app, call, pid } = h
const fake = new Fake()
agents(app).setProvider(fake)
after(() => { agents(app).resetProvider(); h.cleanup() })
const runner = agentRunner(app)
const A = `/v1/projects/${pid}/ai/agents`, R = `/v1/projects/${pid}/ai/runs`
let n = 0

before(async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  const d = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string' }] },
    { name: 'handbook', type: 'document', title: 'Handbook', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
    { name: 'lead', type: 'document', title: 'Lead', visibility: 'private', form: { enabled: true }, fields: [{ name: 'name', type: 'string' }] },
  ] } } })
  assert.equal(d.status, 200, d.text)
})
const settings = (x: Record<string, unknown>) => ({ name: 'Agent', enabled: true, role: 'editor', autonomy: 'approve', requireApproval: [], tools: { toolsets: ['core', 'media', 'automations', 'outbox'] }, limits: { runsPerDay: 1000 }, budget: null, ...x })
const dry = async (x: Record<string, unknown>) => { const r = await call('POST', A, { body: { ...settings(x), slug: `dry-${++n}`, dryRun: true } }); assert.equal(r.status, 200, r.text); return r.json.agent.abilities as AgentAbilities }
const row = (a: AgentAbilities, id: string): AgentAbility => a.list.find((x) => x.id === id)!
const say = (a: AgentAbilities) => Object.fromEntries(['suggest', 'content.write', 'content.publish', 'delete', 'send'].map((id) => { const x = row(a, id); return [id, x ? x.outcome : null] }))

test('the three levels in plain words', async () => {
  const ask = ['content.publish', 'admin', 'media', 'automations'] // a new agent's list
  assert.deepEqual(say(await dry({ autonomy: 'suggest', role: 'contributor', requireApproval: ask })), { suggest: 'can', 'content.write': 'cannot', 'content.publish': 'cannot', delete: 'cannot', send: 'can' })
  assert.deepEqual(say(await dry({ autonomy: 'approve', role: 'contributor', requireApproval: ask })), { suggest: 'can', 'content.write': 'can', 'content.publish': 'cannot', delete: 'cannot', send: 'can' })
  assert.deepEqual(say(await dry({ autonomy: 'auto', role: 'editor', requireApproval: ['admin', 'media', 'automations'] })), { suggest: 'can', 'content.write': 'can', 'content.publish': 'can', delete: 'asks', send: 'can' })
  assert.deepEqual(say(await dry({ autonomy: 'approve', role: 'viewer', requireApproval: ask })), { suggest: null, 'content.write': 'cannot', 'content.publish': 'cannot', delete: 'cannot', send: 'can' })
})

test('one row says one thing: what the role cannot do is never "asks first", whatever the ask-first list holds', async () => {
  const p = row(await dry({ role: 'contributor', requireApproval: ['content.publish'] }), 'content.publish')
  assert.deepEqual([p.outcome, p.by], ['cannot', 'role'])
  const asks = row(await dry({ role: 'editor', requireApproval: ['content.publish'] }), 'content.publish')
  assert.deepEqual([asks.outcome, asks.by, asks.via], ['asks', 'ask_first', undefined])
  const wide = row(await dry({ role: 'editor', requireApproval: ['writes'] }), 'content.write')
  assert.deepEqual([wide.outcome, wide.by, wide.via], ['asks', 'ask_first', 'writes'])
  assert.deepEqual([row(await dry({ role: 'editor' }), 'administer').outcome], ['cannot'])
  const list = (await dry({ role: 'editor', autonomy: 'auto' })).list
  assert.equal(new Set(list.map((x) => x.id)).size, list.length, 'each action once')
  assert.deepEqual(row({ list, unreadable: [] }, 'content.publish').after, { outside: true }, 'text from outside holds a publish, the members\' own does not')
  assert.deepEqual(row({ list, unreadable: [] }, 'send').after, { outside: true, team: true })
  assert.equal(row({ list, unreadable: [] }, 'content.write').after, undefined, 'a draft never waits for what was read')
})

test('trust per action shows: notify, propose, and one tool that differs', async () => {
  const a = await dry({ autonomy: 'suggest', trust: { 'content.write': 'notify' } })
  assert.deepEqual([row(a, 'content.write').outcome, row(a, 'content.write').by, row(a, 'content.write').notify], ['can', 'trust', true])
  const p = row(await dry({ trust: { 'content.write': 'propose' } }), 'content.write')
  assert.deepEqual([p.outcome, p.by], ['cannot', 'trust'])
  const one = row(await dry({ requireApproval: ['create_document'] }), 'content.write')
  assert.equal(one.outcome, 'can')
  assert.ok(one.except?.some((e) => e.tool === 'create_document' && e.outcome === 'asks'))
})

test('Never allow takes policy groups: the tools go, and a call that acts in the group is refused in a run and over MCP', async () => {
  const x = { slug: 'no-publish', role: 'editor', autonomy: 'auto', tools: { toolsets: ['all'], deny: ['content.publish'] } }
  const r = await call('POST', A, { body: settings(x) })
  assert.equal(r.status, 201, r.text)
  assert.deepEqual([row(r.json.agent.abilities, 'content.publish').outcome, row(r.json.agent.abilities, 'content.publish').by], ['cannot', 'never_allow'])
  await draft('kept')
  for (const c of [{ name: 'publish', args: { ids: ['kept'] } }, { name: 'run_document_actions', args: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'kept', draftId: 'drafts.kept' }] } }]) {
    const o = await outcome('no-publish', c)
    assert.equal(o, 'cannot', c.name)
  }
  assert.equal(app.store.load(app.dataset(app.project(pid), 'production')).has('kept'), false)
  const token = await h.token(['content:read', 'content:write', 'content:publish'])
  const id = app.admin.tokens(pid).find((t) => !t.agentId && t.permissions.includes('content:publish'))!.id
  assert.equal((await call('PATCH', `/v1/projects/${pid}/tokens/${id}`, { body: { agentId: 'no-publish', currentPassword: 'owner-password-1' } })).status, 200)
  const m = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'run_document_actions', arguments: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'kept', draftId: 'drafts.kept' }] } } } })
  assert.match(m.text, /tool_not_allowed/)
})

const draft = async (id: string) => { const r = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: `drafts.${id}`, _type: 'post', title: id } }] } }); assert.equal(r.status, 200, r.text) }
/** What a real run does with one call. */
async function outcome(slug: string, c: Call): Promise<'can' | 'asks' | 'cannot'> {
  fake.script = [[c]]
  const s = await call('POST', R, { body: { agent: slug, task: 'Work' } })
  assert.equal(s.status, 202, s.text)
  await runner.runToEnd(s.json.run.id)
  const run = runner.runs.get(s.json.run.id)!
  const step = runner.runs.steps(run.id).find((x) => x.name === c.name)!
  if (step.status === 'held') { await call('POST', `${R}/${run.id}/cancel`); return 'asks' }
  return step.status === 'ok' ? 'can' : 'cannot'
}

test('the list agrees with real runs, for every level, role and list', async () => {
  const seen = new Set<string>()
  for (const role of ['viewer', 'contributor', 'editor']) for (const autonomy of ['suggest', 'approve', 'auto']) {
    if (autonomy === 'auto' && role !== 'editor') continue
    for (const more of [{ requireApproval: [] }, { requireApproval: ['content.publish'] }, { requireApproval: ['writes'] }, { requireApproval: [], trust: { 'content.write': 'notify' } }, { requireApproval: [], tools: { toolsets: ['core', 'outbox'], deny: ['publish', 'edit_document'] } }]) {
      const slug = `real-${++n}`
      const made = await call('POST', A, { body: { ...settings({ role, autonomy, ...more }), slug } })
      assert.equal(made.status, 201, made.text)
      const list: AgentAbilities = made.json.agent.abilities
      assert.deepEqual((await call('GET', `${A}/${slug}`)).json.agent.abilities, list, 'the saved agent reads the same')
      const expect = async (id: string, calls: Call[]) => {
        // The best of the usual calls, as the list says it.
        const got: string[] = []
        for (const c of calls) got.push(await outcome(slug, c))
        const best = got.includes('can') ? 'can' : got.includes('asks') ? 'asks' : 'cannot'
        assert.equal(row(list, id).outcome, best, `${role} ${autonomy} ${JSON.stringify(more)} ${id}: ${got}`)
        seen.add(`${id}:${best}`)
      }
      await draft(`d${n}`); await draft(`e${n}`)
      await expect('content.write', [{ name: 'edit_document', args: { id: `d${n}`, set: { title: 'New' } } }, { name: 'create_document', args: { type: 'post', id: `c${n}`, attributes: { title: 'New' } } }])
      await expect('content.publish', [{ name: 'publish', args: { ids: [`d${n}`] } }, { name: 'run_document_actions', args: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: `e${n}`, draftId: `drafts.e${n}` }] } }])
      await expect('send', [{ name: 'outbox_post' }])
      await expect('delete', [{ name: 'delete_document', args: { ids: [`d${n}`] } }])
    }
  }
  for (const x of ['content.write:can', 'content.write:asks', 'content.write:cannot', 'content.publish:can', 'content.publish:asks', 'content.publish:cannot', 'delete:asks', 'delete:cannot', 'send:can']) assert.ok(seen.has(x), x)
})

test('private types: named before the first run, opened by naming them; only who may read the agent sees the list', async () => {
  const un = async (scope: unknown, role = 'contributor') => (await dry({ role, scope })).unreadable
  assert.deepEqual(await un({}), [{ type: 'handbook', title: 'Handbook', form: false }, { type: 'lead', title: 'Lead', form: true }])
  assert.deepEqual((await un({ types: { read: ['*', 'handbook'] } })).map((t) => t.type), ['lead'])
  assert.deepEqual(await un({ types: { read: ['*', 'handbook', 'lead'] } }), [])
  const none = await call('GET', `${A}/no-publish`, { anonymous: true })
  assert.equal(none.status, 401)
})

test('a delete through the HTTP API waits like delete_document; a publish the role may not make is refused, never held', async () => {
  assert.equal((await call('POST', A, { body: settings({ slug: 'api-user', role: 'editor', autonomy: 'auto', tools: { toolsets: ['all'] } }) })).status, 201)
  assert.equal((await call('POST', A, { body: settings({ slug: 'writer', role: 'contributor', requireApproval: ['content.publish'] }) })).status, 201)
  await draft('api-1')
  for (const [route, body] of [['actions', { actions: [{ actionType: 'sanity.action.document.delete', publishedId: 'api-1' }] }], ['mutate', { mutations: [{ delete: { id: 'drafts.api-1' } }] }]] as const) {
    assert.equal(await outcome('api-user', { name: 'call_api', args: { method: 'POST', path: `/p/${pid}/v1/data/${route}/production`, body } }), 'asks', route)
  }
  assert.equal(await outcome('writer', { name: 'run_document_actions', args: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'api-1', draftId: 'drafts.api-1' }] } }), 'cannot')
})
