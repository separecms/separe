// TES-583: write limits of AI agents: a limit in the agent's settings, a run held to the limit of whoever started it
// (delegated runs too), what the prompt says about it, and who may approve a held call. The model is a stand-in.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type CallOpts, type Res } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { tokenRolePermissions } from '../src/auth/permissions.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import { runApprovals } from '../src/ai/runtime/approvals.ts'
import type { ChatEvent, ChatRequest, LlmProvider, LlmRequest } from '../src/ai/provider.ts'

type Step = { text?: string; calls?: { name: string; args: Record<string, unknown> }[] }
class Fake implements LlmProvider {
  name = 'fake'; model = 'fake-1'; chats: ChatRequest[] = []; script: Step[] = []
  async complete(_req: LlmRequest) { return { output: {}, usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake-1' } }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.chats.push(req)
    const r = this.script.shift() ?? { text: 'Done.' }, k = this.chats.length
    const toolCalls = (r.calls ?? []).map((c, i) => ({ id: `c${k}_${i}`, name: c.name, arguments: c.args }))
    yield { type: 'done', result: { stopReason: toolCalls.length ? 'tool_use' : 'end', model: 'fake-1', provider: 'fake', message: { role: 'assistant', content: r.text ?? '', ...(toolCalls.length ? { toolCalls } : {}) },
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.001 }, raw: { stopReason: 'x', usage: {} } } }
  }
}
const fake = new Fake()
const h = await securityHarness()
const { app, call, pid } = h
agents(app).setProvider(fake)
after(() => { agents(app).resetProvider(); h.cleanup() })
const runner = agentRunner(app)
const P = `/v1/projects/${pid}`, A = `/p/${pid}/v1`
const EDITOR = ['content:read', 'content:write', 'content:publish', 'assets:write', 'ai:use']
const NORTH = 'team == "north"', TITLE = { filter: null, fields: ['title'], locales: null }
let n = 0
type Person = CallOpts & { id: string; role: string }
const person = async (writeScope: unknown): Promise<Person> => {
  const r = await call('POST', `${P}/roles`, { body: { name: `Runs ${++n}`, permissions: [...tokenRolePermissions('editor'), 'ai:use'], writeScope } }); assert.equal(r.status, 201, r.text)
  const m = await h.member(`runs${n}@ws.test`, r.json.role.id)
  return { cookie: m.cookie, csrf: m.csrf, id: m.user.id, role: r.json.role.id }
}
const as = (p: Person | null): CallOpts => (p ? { cookie: p.cookie, csrf: p.csrf } : {})
const ok = (r: Res) => { assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const agent = async (slug: string, body: Record<string, unknown> = {}) => ok(await call('POST', `${P}/ai/agents`, { body: { name: slug, slug, enabled: true, role: 'editor', autonomy: 'auto', requireApproval: [], tools: { toolsets: ['core'] }, budget: null, ...body } })).agent
const raw = (id: string) => app.store.load(app.admin.dataset(pid, 'production')!).get(id) as Record<string, any> | undefined
const edit = (id: string, set: Record<string, unknown>) => ({ name: 'edit_document', args: { id, set } })
/** Runs the agent with these calls; the error of each call (null: it went through). */
const run = async (p: Person | null, slug: string, calls: NonNullable<Step['calls']>) => {
  fake.script = [{ calls }, { text: 'Done.' }]
  const s = await call('POST', `${P}/ai/runs`, { ...as(p), body: { agent: slug, task: 'Work' } }); assert.equal(s.status, 202, s.text)
  const r = (await runner.runToEnd(s.json.run.id))!
  return { run: r, errors: runner.runs.steps(r.id).filter((x) => x.kind === 'tool').map((x) => x.error?.split(':')[0] ?? null) }
}
const system = () => { const s = fake.chats.at(-1)!.system; return typeof s === 'string' ? s : JSON.stringify(s) }

test('setup', async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  ok(await call('POST', `${P}/schema/deploy`, { body: { schema: { types: [{ name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'text', type: 'text' }, { name: 'team', type: 'string' }] }] } } }))
  ok(await call('POST', `${A}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'n1', _type: 'note', title: 'One', team: 'north' } }, { create: { _id: 's1', _type: 'note', title: 'Two', team: 'south' } }] } }))
})

test('a limit in the settings of an agent: checked, kept, on its credential, and named in its prompt', async () => {
  const bad = async (scope: unknown) => (await call('POST', `${P}/ai/agents`, { body: { name: 'Bad', slug: 'bad', scope } })).json.error?.code
  assert.equal(await bad({ writeScope: { filter: 'team ==' } }), 'invalid_write_filter'); assert.equal(await bad({ writeScope: { filter: 'owner.id == identity()' } }), 'invalid_write_filter'); assert.equal(await bad({ writeScope: { sites: [] } }), 'bad_request')
  const a = await agent('titles', { scope: { writeScope: { fields: ['title'] } } })
  assert.deepEqual(a.scope, { writeScope: TITLE }); assert.equal(a.writeLimit, 'only the field Title')
  assert.deepEqual((await run(null, 'titles', [edit('n1', { title: 'By a run' }), edit('n1', { text: 'x' })])).errors, [null, 'field_not_writable'])
  assert.match(system(), /What you may change[^.]*only the field Title/)
  // Another part of the scope and another field of the agent keep the credential in step.
  ok(await call('PUT', `${P}/ai/agents/titles`, { body: { description: 'Titles only' } }))
  assert.deepEqual((await run(null, 'titles', [edit('n1', { text: 'x' })])).errors, ['field_not_writable'])
  ok(await call('PUT', `${P}/ai/agents/titles`, { body: { scope: { writeScope: { filter: NORTH } } } }))
  assert.deepEqual((await run(null, 'titles', [edit('n1', { text: 'x' }), edit('s1', { title: 'x' })])).errors, [null, 'document_out_of_scope'])
  ok(await call('PUT', `${P}/ai/agents/titles`, { body: { scope: {} } }))
  assert.deepEqual((await run(null, 'titles', [edit('s1', { title: 'x' })])).errors, [null]); assert.doesNotMatch(system(), /What you may change/)
  // An unknown field is advice, never a refusal.
  assert.match((await agent('advice', { scope: { writeScope: { fields: ['nope'] } } })).warnings.join(), /nope/)
})

test('a run is held to the limit of whoever started it, from the first step to the last', async () => {
  await agent('free')
  const p = await person({ filter: NORTH })
  const r = await run(p, 'free', [edit('n1', { title: 'North' }), edit('s1', { title: 'x' }), edit('n1', { team: 'south' }), { name: 'create_document', args: { type: 'note', attributes: { title: 'New', team: 'south' } } }])
  assert.deepEqual([r.errors[0], r.errors[1], r.errors[2]], [null, 'document_out_of_scope', 'field_not_writable']); assert.equal(r.errors[3], 'document_out_of_scope')
  assert.match(system(), /What you may change/)
  // The person's role is narrowed while the run waits for its turn.
  fake.script = [{ calls: [edit('n1', { title: 'Late' })] }, { text: 'Done.' }]
  const s = ok(await call('POST', `${P}/ai/runs`, { ...as(p), body: { agent: 'free', task: 'Later' } }))
  ok(await call('PATCH', `${P}/roles/${p.role}`, { body: { writeScope: { fields: ['text'] } } }))
  await runner.runToEnd(s.run.id)
  assert.equal(raw('drafts.n1')!.title, 'North')
})

test('a delegated run keeps the limits above it: the agent that delegates and the person', async () => {
  await agent('chief', { tools: { toolsets: ['core', 'ai'] }, scope: { writeScope: { fields: ['title', 'text'] } } })
  await agent('helper')
  const p = await person({ filter: NORTH })
  const before = JSON.stringify([raw('drafts.n1')?.team, raw('drafts.s1')])
  fake.script = [{ calls: [{ name: 'delegate_to_agent', args: { agent: 'helper', task: 'Do it' } }] }, { calls: [edit('s1', { title: 'Escaped' }), edit('n1', { team: 'south' }), edit('n1', { text: 'Delegated' })] }, { text: 'Report.' }, { text: 'Done.' }]
  const s = ok(await call('POST', `${P}/ai/runs`, { ...as(p), body: { agent: 'chief', task: 'Hand over' } }))
  await runner.runToEnd(s.run.id)
  const child = runner.runs.subtree(s.run.id)[1]
  assert.ok(child, 'it was delegated')
  await runner.runToEnd(child.id)
  assert.deepEqual(runner.runs.steps(child.id).filter((x) => x.kind === 'tool').map((x) => x.error?.split(':')[0] ?? null), ['document_out_of_scope', 'field_not_writable', null])
  assert.equal(JSON.stringify([raw('drafts.n1')?.team, raw('drafts.s1')]), before); assert.equal(raw('drafts.n1')!.text, 'Delegated')
})

test('a held call of a run: a limited person decides only the runs held to their own limit', async () => {
  await agent('asks', { autonomy: 'approve', requireApproval: ['content.write'] })
  const p = await person({ filter: NORTH }), other = await person({ filter: 'team == "east"' })
  const held = async (who: Person | null, title: string) => {
    fake.script = [{ calls: [{ name: 'edit_document', args: { id: 'n1', set: { title } } }] }, { text: 'Done.' }]
    const s = ok(await call('POST', `${P}/ai/runs`, { ...as(who), body: { agent: 'asks', task: 'Ask' } }))
    const r = (await runner.runToEnd(s.run.id))!
    assert.equal(r.status, 'waiting', JSON.stringify(r.error))
    return { run: s.run.id as string, task: `aicall:${runApprovals(app.admin.db).get(r.waiting!.id)!.id}` }
  }
  const decide = async (who: Person, id: string) => (await call('POST', `${P}/tasks/decide`, { ...as(who), body: { ids: [id], decision: 'approve' } })).json.results[0]
  const admins = await held(null, 'By the owner'), mine = await held(p, 'By me')
  assert.equal((await decide(p, admins.task)).error.code, 'forbidden', 'a run without the limit'); assert.equal((await decide(other, mine.task)).error.code, 'forbidden', 'a run with another limit')
  assert.equal((await decide(p, mine.task)).ok, true)
  await runner.runToEnd(mine.run)
  assert.equal(raw('drafts.n1')!.title, 'By me')
})

test('a held call of a personal agent: its person decides it, inside their limit', async () => {
  const p = await person({ filter: NORTH }), other = await person({ fields: ['text'] })
  const t = ok(await call('POST', '/v1/auth/agent-tokens', { ...as(p), body: { currentPassword: 'member-password-1', label: 'Mine', permissions: EDITOR, policy: { requireApproval: ['content.write'] } } }))
  const ask = async (id: string, title: string) => {
    const r = await call('POST', '/mcp?toolsets=all', { token: t.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'edit_document', arguments: { project: pid, id, set: { title } } } } })
    const id2 = r.text.match(/apr_[\w-]+/)?.[0]; assert.ok(id2, r.text)
    return `call:${id2}`
  }
  const decide = async (who: Person, id: string) => (await call('POST', `${P}/tasks/decide`, { ...as(who), body: { ids: [id], decision: 'approve' } })).json.results[0]
  const one = await ask('n1', 'Asked'), out = await ask('s1', 'Outside')
  assert.equal((await decide(other, one)).error.code, 'forbidden')
  assert.equal((await decide(p, one)).ok, true); assert.equal(raw('drafts.n1')!.title, 'Asked')
  const no = await decide(p, out); assert.equal(no.task?.status ?? no.error?.code, 'failed'); assert.notEqual(raw('drafts.s1')?.title, 'Outside')
})
