// TES-932: an AI run finishes its job or says plainly that it did not. On a scripted model: the output limit (empty,
// with a partial text, inside a tool call), the step, tool call, write and time limits, an empty answer; how a stopped run
// shows in lists, the report, the agent's success rate and over MCP; and Continue: it goes on without writing twice, once
// per run, for whoever may start the run.
import './all-modules.ts'
import { test, after, before, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { ENGINE, migrationSql } from './engines.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import { ASSISTANT_LIMITS, builtinAgent } from '../src/ai/agents.ts'
import { CUSTOM_LIMITS } from '../src/ai/custom-agents.ts'
import { AGENT_TEMPLATES } from '../src/ai/agent-gallery.ts'
import { endOfTurn, leftOf, noTries, roundsLeftNote } from '../src/ai/runtime/turn-end.ts'
import type { ChatEvent, ChatRequest, ChatResult, ChatToolCall, LlmProvider } from '../src/ai/provider.ts'

type Step = { text?: string; calls?: { name: string; args: Record<string, unknown> }[]; stop?: ChatResult['stopReason']; cost?: number }
class Scripted implements LlmProvider {
  name = 'scripted'
  model = 'scripted-1'
  chats: ChatRequest[] = []
  script: (Step | ((req: ChatRequest) => Step))[] = []
  async complete() { return { output: {}, usage: { inputTokens: 1, outputTokens: 1 }, model: this.model } }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.chats.push(JSON.parse(JSON.stringify({ ...req, signal: undefined })))
    const next = this.script.shift() ?? { text: 'Done.' }
    const r = typeof next === 'function' ? next(req) : next
    const toolCalls: ChatToolCall[] = (r.calls ?? []).map((c, i) => ({ id: `c${this.chats.length}_${i}`, name: c.name, arguments: c.args }))
    if (r.text) yield { type: 'text', text: r.text }
    yield { type: 'done', result: { stopReason: r.stop ?? (toolCalls.length ? 'tool_use' : 'end'), model: this.model, provider: this.name,
      message: { role: 'assistant', content: r.text ?? '', ...(toolCalls.length ? { toolCalls } : {}) },
      usage: { inputTokens: 10, outputTokens: 2, costUsd: r.cost ?? 0.001 }, raw: { stopReason: 'x', usage: {} } } }
  }
}
const model = new Scripted()
const h = await securityHarness()
const { app, call, pid } = h
agents(app).setProvider(model)
after(() => { agents(app).resetProvider(); h.cleanup() })
const runner = agentRunner(app)
const A = `/v1/projects/${pid}/ai/agents`
const R = `/v1/projects/${pid}/ai/runs`
type Who = Awaited<ReturnType<typeof h.member>>
let editor: Who, other: Who, admin: Who
const as = (w: Who) => ({ cookie: w.cookie, csrf: w.csrf })
const lastUser = () => model.chats.at(-1)!.messages.filter((m) => m.role === 'user').map((m) => String(m.content)).join('\n')
const create = (title: string) => ({ name: 'create_document', args: { type: 'post', attributes: { title } } })
const query = { name: 'query', args: { query: '*[_type == "post"]{_id}' } }
const posts = async (title: string) => ((await call('GET', `/p/${pid}/v1/data/query/production?perspective=raw&query=${encodeURIComponent(`*[_type == "post" && title == "${title}"]._id`)}`)).json.result as string[]).length

async function agent(slug: string, limits: Record<string, unknown> = {}) {
  const r = await call('POST', A, { body: { name: slug, slug, role: 'contributor', enabled: true, autonomy: 'approve', budget: { limitUsd: 50, period: 'day' }, limits } })
  assert.equal(r.status, 201, r.text)
}
async function start(body: Record<string, unknown>, w: Who = editor) {
  const r = await call('POST', R, { body: { task: 'Write the post', ...body }, ...as(w) })
  assert.equal(r.status, 202, r.text)
  await runner.runToEnd(r.json.run.id)
  return view(r.json.run.id)
}
const view = async (id: string, w: Who = editor) => { const r = await call('GET', `${R}/${id}`, as(w)); assert.equal(r.status, 200, r.text); return r.json }
const goOn = (id: string, w: Who = editor, body: Record<string, unknown> = {}) => call('POST', `${R}/${id}/continue`, { body, ...as(w) })

before(async () => {
  const schema = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }] }] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor', 'contributor'] } } } as never)
  editor = await h.member('editor@honest.test', 'editor')
  other = await h.member('other@honest.test', 'editor')
  admin = await h.member('admin@honest.test', 'admin')
  await agent('writer')
})
beforeEach(() => { model.chats = []; model.script = [] })

test('output limit with an empty answer: asked once more at low effort, then the run fails and names the limit', async () => {
  model.script = [{ stop: 'max_tokens' }, { stop: 'max_tokens' }]
  const { run, report } = await start({ agent: 'writer' })
  assert.equal(model.chats.length, 2, 'one more try, not a loop')
  assert.equal(model.chats[1].effort, 'low')
  assert.match(lastUser(), /used the whole output limit of 12,000 tokens without writing anything/)
  assert.equal(run.status, 'failed')
  assert.equal(run.error.code, 'ai_run_limit')
  assert.deepEqual(run.stopped, { limit: 'output_tokens', max: 12_000, setting: 'limits.maxOutputTokens', left: null })
  assert.match(run.error.message, /output limit \(12,000 tokens per model call\) before the task was finished/)
  assert.match(run.error.hint, /Continue the run/)
  assert.equal(report.outcome, 'stopped')
  assert.equal(report.line, 'Stopped at the output limit')
  // The second try answers: the run succeeds as any other.
  model.script = [{ stop: 'max_tokens' }, { text: 'Three posts need a title.' }]
  const ok = await start({ agent: 'writer' })
  assert.equal(ok.run.status, 'succeeded')
  assert.equal(ok.run.stopped, null)
  assert.equal(ok.run.result.answer, 'Three posts need a title.')
})

test('output limit with a partial text: the model goes on where it stopped and the parts are one answer; cut twice, the parts are kept', async () => {
  model.script = [{ text: 'The first half of a sent', stop: 'max_tokens' }, { text: 'ence, and its end.' }]
  const ok = await start({ agent: 'writer' })
  assert.equal(ok.run.status, 'succeeded')
  assert.equal(ok.run.result.answer, 'The first half of a sentence, and its end.')
  assert.match(lastUser(), /cut off at the output limit/)
  model.script = [{ text: 'Part one, ', stop: 'max_tokens' }, { text: 'part two', stop: 'max_tokens' }]
  const cut = await start({ agent: 'writer' })
  assert.equal(cut.run.stopped.limit, 'output_tokens')
  assert.equal(cut.run.result.answer, 'Part one, part two')
})

test('output limit inside a tool call: the cut call never runs, complete ones before it do, and the model may make it again', async () => {
  model.script = [{ calls: [create('Whole'), create('Cut')], stop: 'max_tokens' }, { calls: [create('Again')] }, { text: 'Saved both.' }]
  const { run, steps } = await start({ agent: 'writer' })
  assert.equal(run.status, 'succeeded')
  assert.equal(await posts('Whole'), 1)
  assert.equal(await posts('Cut'), 0, 'a call whose arguments may be incomplete is never executed')
  assert.equal(await posts('Again'), 1)
  assert.ok(steps.some((s: any) => s.kind === 'tool' && /cut off at the output limit/.test(s.error ?? s.result ?? '')), JSON.stringify(steps))
  assert.ok(model.chats[1].messages.some((m) => m.role === 'tool' && String(m.content).includes('output_cut')))
})

test('an empty answer with nothing done is asked for once, then fails; after a change it is no failure', async () => {
  model.script = [{ text: '' }, { text: '' }]
  const empty = await start({ agent: 'writer' })
  assert.equal(empty.run.status, 'failed')
  assert.equal(empty.run.error.code, 'agent_output_invalid')
  assert.equal(empty.run.stopped, null)
  assert.equal(empty.report.outcome, 'failed')
  model.script = [{ calls: [create('Quiet')] }, { text: '' }]
  assert.equal((await start({ agent: 'writer' })).run.status, 'succeeded')
})

test('step, tool call, write and time limits: stopped, with what the agent says is left; the last rounds are announced', async () => {
  await agent('short', { maxSteps: 8 })
  model.script = [...Array.from({ length: 8 }, () => ({ calls: [query] })), { text: 'Read the posts.\n\nNot finished: the summary of the last three posts.' }]
  const steps = await start({ agent: 'short' })
  assert.equal(steps.run.stopped.limit, 'steps')
  assert.equal(steps.run.stopped.left, 'the summary of the last three posts.')
  const near = model.chats.map((c) => c.messages.some((m) => String(m.content).includes('kept for the result')))
  assert.deepEqual(near, [false, false, false, false, false, false, true, true, false], 'the last quarter, at most three rounds')
  assert.equal(model.chats.at(-1)!.messages.filter((m) => String(m.content).includes('step limit of 8 rounds')).length, 1)
  // Near the end the agent may stop by itself and say that work is left: that is not a success either.
  model.script = [...Array.from({ length: 6 }, () => ({ calls: [query] })), { text: 'Half is done.\nNot finished: the other half' }]
  const early = await start({ agent: 'short' })
  assert.equal(early.run.status, 'failed')
  assert.equal(early.run.stopped.left, 'the other half')
  model.script = [...Array.from({ length: 7 }, () => ({ calls: [query] })), { text: 'Everything is done.' }]
  assert.equal((await start({ agent: 'short' })).run.status, 'succeeded', 'finishing in the last rounds is a success')

  await agent('few-calls', { maxToolCalls: 1 })
  model.script = [{ calls: [query, query] }, { text: 'Only one read.' }]
  const calls = await start({ agent: 'few-calls' })
  assert.deepEqual([calls.run.stopped.limit, calls.run.stopped.max], ['tool_calls', 1])
  assert.match(calls.run.error.message, /\(1 tool call\)/)

  await agent('one-write', { maxWritesPerRun: 1 })
  model.script = [{ calls: [create('Allowed'), create('Over')] }, { text: 'Saved one.' }]
  const writes = await start({ agent: 'one-write' })
  assert.equal(writes.run.stopped.limit, 'writes')
  assert.equal(writes.report.outcome, 'stopped')
  assert.match(writes.report.line, /^Stopped at the change limit · Created 1 document/)
  assert.equal(await posts('Over'), 0)

  const r = await call('POST', R, { body: { agent: 'writer', task: 'slow' }, ...as(editor) })
  app.admin.db.prepare('UPDATE ai_runs SET active_ms = ? WHERE id = ?').run(CUSTOM_LIMITS.maxRunMinutes * 60_000, r.json.run.id)
  await runner.runToEnd(r.json.run.id)
  const slow = await view(r.json.run.id)
  assert.equal(slow.run.status, 'timed_out')
  assert.equal(slow.run.stopped.limit, 'minutes')
})

test('a run that spent its budget is stopped at a limit too', async () => {
  model.script = [{ calls: [query], cost: 0.6 }]
  const { run, report } = await start({ agent: 'writer' })
  assert.equal(run.error.code, 'ai_budget_exceeded')
  assert.deepEqual(run.stopped, { limit: 'cost', max: 0.5, setting: 'limits.maxRunUsd', left: null })
  assert.equal(report.outcome, 'stopped')
})

test('a cancelled run says so, not that nothing changed', async () => {
  const r = await call('POST', R, { body: { agent: 'writer', task: 'x' }, ...as(editor) })
  assert.equal((await call('POST', `${R}/${r.json.run.id}/cancel`, { body: {}, ...as(editor) })).status, 200)
  assert.equal((await view(r.json.run.id)).report.outcome, 'cancelled')
})

test('the success rate, the list and MCP: a stopped run does not count as succeeded', async () => {
  await agent('rated', { maxSteps: 1 })
  model.script = [{ text: 'Fine.' }]
  await start({ agent: 'rated' })
  model.script = [{ calls: [query] }, { text: 'Not enough steps.' }]
  const stopped = await start({ agent: 'rated' })
  const n = (await call('GET', `${A}/rated`, as(admin))).json.agent.activity
  assert.deepEqual([n.succeeded, n.failed, n.stopped, n.successRate], [1, 1, 1, 0.5])
  const list = (await call('GET', `${R}?agent=rated`, as(editor))).json.runs
  assert.deepEqual(list.map((x: any) => x.stopped?.limit ?? null), ['steps', null])
  // The same over MCP, where an agent continues it (a new run, linked).
  const token = await h.token(['admin'])
  const mcp = async (name: string, args: Record<string, unknown>) => {
    const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    assert.ok(!r.json.result.isError, r.text)
    return JSON.parse(r.json.result.content[0].text)
  }
  const one = await mcp('list_ai_runs', { id: stopped.run.id })
  assert.equal(one.run.stopped.setting, 'limits.maxSteps')
  assert.equal(one.report.outcome, 'stopped')
  model.script = [{ text: 'Now it is enough.' }]
  const next = await mcp('update_ai_run', { id: stopped.run.id, action: 'continue', budgetUsd: 0.1 })
  assert.equal(next.run.continues, stopped.run.id)
  assert.equal(next.run.trigger, 'mcp')
  await runner.runToEnd(next.run.id)
  assert.equal((await view(stopped.run.id, admin)).continuation.status, 'succeeded')
  const mine = await view(stopped.run.id)
  assert.deepEqual([mine.continuation, mine.canContinue], [null, false], 'its starter reads that it was continued, not somebody else\'s run')
})

test('Continue: a new run goes on from the transcript with a fresh allowance and writes nothing twice', async () => {
  await agent('drafter', { maxSteps: 1 })
  model.script = [{ calls: [create('Kept')] }, { text: 'Saved one.\nNot finished: the second post' }]
  const old = await start({ agent: 'drafter', input: { lang: 'en' }, budgetUsd: 0.2 })
  assert.equal(old.run.stopped.left, 'the second post')
  assert.equal(await posts('Kept'), 1)
  model.chats = []
  model.script = [{ calls: [create('Second')] }, { text: 'Both posts are saved.' }]
  const r = await goOn(old.run.id)
  assert.equal(r.status, 202, r.text)
  assert.equal(r.json.run.continues, old.run.id)
  await runner.runToEnd(r.json.run.id)
  const msgs = model.chats[0].messages
  assert.ok(msgs.some((m) => m.role === 'assistant' && (m as any).toolCalls?.[0]?.name === 'create_document'), 'it reads what it did')
  assert.match(String(msgs.at(-1)!.content), /continued with a fresh allowance/)
  assert.match(String(msgs.at(-1)!.content), /run_done[\s\S]*saved/)
  assert.equal(await posts('Kept'), 1, 'not written again')
  assert.equal(await posts('Second'), 1)
  const next = await view(r.json.run.id)
  assert.equal(next.run.budgetUsd ?? next.run.reservedUsd, 0.2, 'the smaller budget of the first start holds')
  assert.deepEqual(next.run.input, { lang: 'en' })
  // The step limit (1) is fresh, and reached again: the chain goes on from its last run only.
  const before = await view(old.run.id)
  assert.equal(old.canContinue, true)
  assert.equal(before.canContinue, false)
  assert.equal(before.continuation.id, r.json.run.id)
  const twice = await goOn(old.run.id)
  assert.equal(twice.status, 409)
  assert.equal(twice.json.error.code, 'ai_run_conflict')
  assert.equal(twice.json.error.details.runId, r.json.run.id)
})

test('Continue answers a call that had not run instead of running it', async () => {
  await agent('interrupted', { maxRunMinutes: 1 })
  const r = await call('POST', R, { body: { agent: 'interrupted', task: 'two posts' }, ...as(editor) })
  const id = r.json.run.id
  model.script = [{ calls: [create('First call'), create('Pending call')] }]
  await runner.execute(id, { maxSteps: 2 })
  app.admin.db.prepare("UPDATE ai_runs SET active_ms = 60000, lease_until = NULL, lease_holder = NULL WHERE id = ?").run(id)
  await runner.runToEnd(id)
  assert.equal((await view(id)).run.stopped.limit, 'minutes')
  model.chats = []
  model.script = [{ text: 'Checked: one post is there.' }]
  const next = await goOn(id)
  assert.equal(next.status, 202, next.text)
  await runner.runToEnd(next.json.run.id)
  assert.equal(await posts('First call'), 1)
  assert.equal(await posts('Pending call'), 0)
  assert.ok(model.chats[0].messages.some((m) => m.role === 'tool' && String(m.content).includes('not_run')))
})

test('who may continue: the starter or an admin with the right to start it; not others, not a finished run, not without ai:use', async () => {
  model.script = [{ stop: 'max_tokens' }, { stop: 'max_tokens' }]
  const { run } = await start({ agent: 'writer' })
  assert.equal((await goOn(run.id, other)).status, 404, 'somebody else\'s run is not there')
  assert.equal((await call('POST', `${R}/${run.id}/continue`, { body: {}, token: await h.token(['content:read']) })).status, 404)
  // The starter lost the right to use AI: Continue is a start.
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin'] } } } as never)
  const refused = await goOn(run.id)
  assert.equal(refused.status, 403, refused.text)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor', 'contributor'] } } } as never)
  model.script = [{ text: 'All good.' }]
  const byAdmin = await goOn(run.id, admin)
  assert.equal(byAdmin.status, 202, byAdmin.text)
  await runner.runToEnd(byAdmin.json.run.id)
  assert.equal((await goOn(byAdmin.json.run.id, admin)).json.error.code, 'ai_run_conflict', 'a finished run has nothing to continue')
})

test('defaults: enough for an article, the same in the gallery; built-in agents follow the server, own numbers stay', async () => {
  assert.deepEqual([CUSTOM_LIMITS.maxSteps, CUSTOM_LIMITS.maxToolCalls, CUSTOM_LIMITS.maxOutputTokens, CUSTOM_LIMITS.maxRunMinutes, CUSTOM_LIMITS.maxRunUsd], [40, 120, 12_000, 20, 0.5])
  for (const a of AGENT_TEMPLATES as any[]) assert.equal(a.agent?.limits?.maxSteps ?? a.limits?.maxSteps, undefined, `${a.id ?? a.slug} sets a lower step limit`)
  builtinAgent(app, pid, 'assistant')
  app.admin.db.prepare("UPDATE ai_agents SET limits = ? WHERE project_id = ? AND slug = 'assistant'").run(JSON.stringify({ ...ASSISTANT_LIMITS, maxSteps: 8, maxOutputTokens: 4096 }), pid)
  assert.deepEqual(builtinAgent(app, pid, 'assistant').limits, ASSISTANT_LIMITS)
  assert.equal((await call('GET', `${A}/short`, as(admin))).json.agent.limits.maxSteps, 8)
})

test('turn-end: a limit near its end, and "Not finished:" lines', () => {
  assert.equal(roundsLeftNote(0, 1), null)
  assert.equal(roundsLeftNote(36, 40), null)
  assert.match(roundsLeftNote(37, 40)!, /3 rounds with tools are left/)
  assert.match(roundsLeftNote(39, 40)!, /This is the last round with tools/)
  assert.equal(leftOf('Done.\n**Not finished:** two pages\nand a title'), 'two pages and a title')
  assert.equal(leftOf('The task is not finished in one go.'), null)
  const cut = (calls: ChatToolCall[]): ChatResult => ({ stopReason: 'max_tokens', model: 'm', provider: 'p', message: { role: 'assistant', content: '', toolCalls: calls }, usage: {}, raw: {} } as never)
  const end = endOfTurn(cut([{ id: 'a', name: 'x', arguments: {} }, { id: 'b', name: 'x', arguments: {} }]), { tries: noTries(), maxOutputTokens: 100, worked: false })
  assert.deepEqual(end.kind === 'tools' && end.calls.map((c) => !!c.cut), [false, true])
})

test('a goal\'s report, a delegated run and an automation say that the work stopped at a limit', async () => {
  // The goal's fixes: the report shows the run, then the run that goes on with it.
  const seedIds = ['g1', 'g2']
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: seedIds.map((id) => ({ createOrReplace: { _id: id, _type: 'post', title: `Goal ${id}` } })) } })).status, 200)
  await agent('fixer', { maxSteps: 1 })
  const made = await call('POST', `${A}/fixer/goals`, { body: { title: 'Every goal post has a body', check: { kind: 'query', filter: '_type == "post" && title match "Goal*" && !defined(body)' } } })
  assert.equal(made.status, 201, made.text)
  const G = `${A}/fixer/goals/${made.json.goal.id}`
  assert.equal((await call('POST', `${G}/check`)).status, 201)
  model.script = [{ calls: [query] }, { text: 'Not finished: both posts' }]
  const f = await call('POST', `${G}/fix`, { body: {} })
  assert.equal(f.status, 202, f.text)
  await runner.runToEnd(f.json.run.id)
  const fixRun = async () => (await call('GET', G)).json.goal.lastReport.fixRun
  assert.deepEqual(await fixRun(), { id: f.json.run.id, status: 'failed', stopped: { limit: 'steps', max: 1, setting: 'limits.maxSteps', left: 'both posts' } })
  const more = await call('POST', `${R}/${f.json.run.id}/continue`, { body: {} })
  assert.equal(more.status, 202, more.text)
  assert.equal(more.json.run.autonomy, 'suggest', 'a goal\'s fixes stay proposals')
  model.script = [{ text: 'Both proposed.' }]
  await runner.runToEnd(more.json.run.id)
  assert.deepEqual(await fixRun(), { id: more.json.run.id, status: 'succeeded', stopped: null })

  // A delegated run: the parent reads the limit, and the child itself is not continued.
  await agent('helper', { maxSteps: 1 })
  model.script = [{ calls: [{ name: 'delegate_to_agent', args: { agent: 'helper', task: 'Check the posts' } }] }, { calls: [query] }, { text: 'Not finished: the check' }, { text: 'The helper did not finish.' }]
  const parent = await call('POST', R, { body: { agent: 'writer', task: 'Delegate' }, ...as(editor) })
  await runner.runToEnd(parent.json.run.id)
  const [child] = runner.runs.children(parent.json.run.id)
  await runner.runToEnd(child.id)
  await runner.runToEnd(parent.json.run.id)
  assert.equal((await view(parent.json.run.id)).run.status, 'succeeded')
  const told = String(model.chats.at(-1)!.messages.findLast((m) => m.role === 'tool')!.content)
  assert.match(told, /"stoppedAt":"steps","left":"the check"/)
  assert.equal((await goOn(child.id)).json.error.details.rootRunId, parent.json.run.id)
  assert.equal((await view(child.id)).canContinue, false)

  // An automation's ai.agent step fails with the limit and the way on.
  const { automations } = await import('../src/automations/service.ts')
  const svc = automations(app)
  const at = { access: app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never, pid), project: app.project(pid) }
  svc.save(at, { id: 'limit-flow', title: 'Limit flow', trigger: { type: 'manual' }, steps: [{ id: 'write', type: 'ai.agent', with: { agent: 'helper', task: 'Write' } }] } as never)
  svc.enable(at, 'limit-flow')
  model.script = [{ calls: [query] }, { text: 'Not finished: the text' }]
  const r = await svc.run(at, 'limit-flow', {})
  await runner.runToEnd(runner.runs.list(pid, { trigger: 'automation', limit: 5 }).find((x) => x.automationRunId?.startsWith(`${r.id}#`))!.id)
  for (let i = 0; i < 50 && svc.store.run(r.id)!.status === 'waiting'; i++) { await new Promise((ok) => setTimeout(ok, 20)); svc.engine.tick(); await svc.engine.drain() }
  const step = svc.getRun(at, r.id).steps.find((x: any) => x.stepId === 'write') as any
  assert.equal(step.status, 'failed', JSON.stringify(step))
  assert.match(JSON.stringify(step.error), /did not finish: Stopped at the step limit/)
  assert.match(JSON.stringify(step.error), /Continue the run on its page/)
})

test('106_ai_agent_default_limits: stored old defaults take the new ones, other numbers and other agents stay', async () => {
  const db = app.admin.db as unknown as { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): any }; worker?: { call(m: string, a: unknown[]): unknown }; changed?(): void }
  const old = { maxSteps: 10, maxToolCalls: 30, maxOutputTokens: 4096, maxRunMinutes: 10, maxWritesPerRun: 10, runsPerDay: 20, maxRunUsd: 0.5, maxDelegations: 3 }
  const set = (slug: string, limits: unknown, template: unknown = null) => db.prepare('UPDATE ai_agents SET limits = ?, template = ? WHERE project_id = ? AND slug = ?').run(typeof limits === 'string' ? limits : JSON.stringify(limits), template ? JSON.stringify(template) : null, pid, slug)
  set('writer', old, { templateId: 't', base: { limits: { maxRunMinutes: 10, maxOutputTokens: 4096 } } })
  set('short', { ...old, maxSteps: 12, maxToolCalls: 100, maxOutputTokens: 40960 })
  set('rated', 'not json')
  const sql = migrationSql(ENGINE, '106_ai_agent_default_limits.sql')
  for (let i = 0; i < 2; i++) if (ENGINE === 'postgres') { db.worker!.call('exec', [sql]); db.changed?.() } else db.exec(sql)
  const read = (slug: string) => db.prepare('SELECT limits, template FROM ai_agents WHERE project_id = ? AND slug = ?').get(pid, slug)
  assert.deepEqual(JSON.parse(read('writer').limits), { ...old, maxSteps: 40, maxToolCalls: 120, maxOutputTokens: 12_000, maxRunMinutes: 20 })
  assert.deepEqual(JSON.parse(read('writer').template).base.limits, { maxRunMinutes: 20, maxOutputTokens: 12_000 })
  assert.deepEqual(JSON.parse(read('short').limits), { ...old, maxSteps: 12, maxToolCalls: 100, maxOutputTokens: 40960, maxRunMinutes: 20 })
  assert.equal(read('rated').limits, 'not json')
})
