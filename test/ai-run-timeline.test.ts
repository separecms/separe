// TES-772: the run timeline, the report after a run and the agent's activity. Fake providers only, no model calls.
// Covers: each step's detail (result summary, target, read, the run a delegation started) and the cost of each model
// call; a step's document target by its title; the report of a run that wrote, proposed, was held and failed a step
// (over HTTP and MCP), and of one that only proposed (TES-839); report lines in the
// runs list; an agent's activity (success rate, cost, recent runs) for admins and only their own runs for others; and
// the denial paths (another person's run, the activity of runs they did not start).
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import { resultSummary } from '../src/ai/runtime/results.ts'
import type { ChatEvent, ChatRequest, LlmProvider, LlmRequest } from '../src/ai/provider.ts'

type Step = { text?: string; calls?: { name: string; args: Record<string, unknown> }[]; cost?: number }
class Fake implements LlmProvider {
  name = 'fake'
  model = 'fake-1'
  chats: ChatRequest[] = []
  script: ((req: ChatRequest) => Step)[] = []
  async complete(_req: LlmRequest) { return { output: {}, usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake-1' } }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.chats.push(req)
    const n = this.chats.length
    const r: Step = (this.script.shift() ?? ((): Step => ({ text: 'Done.' })))(req)
    const toolCalls = (r.calls ?? []).map((c, i) => ({ id: `c${n}_${i}`, name: c.name, arguments: c.args }))
    yield { type: 'done', result: { stopReason: toolCalls.length ? 'tool_use' : 'end', model: 'fake-1', provider: 'fake', message: { role: 'assistant', content: r.text ?? '', ...(toolCalls.length ? { toolCalls } : {}) },
      usage: { inputTokens: 10, outputTokens: 2, costUsd: r.cost ?? 0.001 }, raw: { stopReason: 'x', usage: {} } } }
  }
}
const fake = new Fake()
const h = await securityHarness()
const { app, call, pid } = h
agents(app).setProvider(fake)
after(() => { agents(app).resetProvider(); h.cleanup() })
const runner = agentRunner(app)
const A = `/v1/projects/${pid}/ai/agents`
const R = `/v1/projects/${pid}/ai/runs`
let editor: Awaited<ReturnType<typeof h.member>>, other: Awaited<ReturnType<typeof h.member>>
const as = (who: { cookie: string; csrf: string }) => ({ cookie: who.cookie, csrf: who.csrf })
async function start(body: Record<string, unknown>, who = editor) {
  const r = await call('POST', R, { body, ...as(who) })
  assert.equal(r.status, 202, r.text)
  return r.json.run.id as string
}
/** Run every queued run until none is left (a parent, its children, the parent again). */
async function settle() {
  for (let i = 0; i < 50; i++) {
    const q = runner.runs.list(pid, { status: 'queued', background: true })
    if (!q.length) return
    for (const r of q) await runner.runToEnd(r.id)
  }
}

before(async () => {
  const schema = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'p1', _type: 'post', title: 'Hello' } }] } })).status, 200)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor', 'contributor'] } } } as never)
  editor = await h.member('editor@timeline.test', 'editor')
  other = await h.member('other@timeline.test', 'editor')
  for (const [slug, name] of [['writer', 'Writer'], ['chief', 'Chief'], ['helper', 'Helper']]) {
    const r = await call('POST', A, { body: { enabled: true, name, slug, role: 'editor', tools: { toolsets: ['core'] }, description: `${name} agent` } })
    assert.equal(r.status, 201, r.text)
  }
})

test('the result summary of a plain tool result', () => {
  assert.equal(resultSummary([1, 2, 3]), '3 items')
  assert.equal(resultSummary({ documents: [{}], total: 4 }), '1 document of 4')
  assert.equal(resultSummary({ result: [] }), '0 rows')
  assert.equal(resultSummary({ document: { _id: 'p1', _type: 'post' } }), 'post p1')
  assert.equal(resultSummary(null), 'Result')
  assert.equal(resultSummary({ results: [{ id: 'drafts.a', operation: 'create' }] }), 'Created drafts.a')
  assert.equal(resultSummary({ dryRun: true, results: [{ id: 'a', operation: 'publish' }, { id: 'b', operation: 'publish' }] }), 'Checked: 2 changes')
})

test('a run the step limit stopped says so: a note in the timeline, "Stopped at the step limit" and outcome stopped in its report', async () => {
  const u = await call('PUT', `${A}/helper`, { body: { limits: { maxSteps: 2 } } })
  assert.equal(u.status, 200, u.text)
  fake.script = [
    () => ({ calls: [{ name: 'query', args: { query: '*[_type == "post"]{_id}' } }] }),
    () => ({ calls: [{ name: 'get_document', args: { id: 'p1' } }] }),
    () => ({ text: 'I will start by reading the documents.' }),
  ]
  const id = await start({ agent: 'helper', task: 'Read every post' })
  await runner.runToEnd(id)
  const d = await call('GET', `${R}/${id}`, as(editor))
  assert.equal(d.status, 200, d.text)
  assert.equal(d.json.run.status, 'failed')
  assert.deepEqual(d.json.run.stopped, { limit: 'steps', max: 2, setting: 'limits.maxSteps', left: null })
  const notes = (d.json.steps as any[]).filter((s) => s.kind === 'note' && s.name === 'step_limit')
  assert.equal(notes.length, 1, 'one note, at the round the limit forced the answer')
  assert.equal(d.json.report.outcome, 'stopped', 'nothing done because the limit stopped it is not "nothing changed"')
  assert.match(d.json.report.line, /^Stopped at the step limit$/)
  assert.equal((await call('PUT', `${A}/helper`, { body: { limits: { maxSteps: 8 } } })).status, 200)
})

test('a run in the timeline: step detail and cost, the report (changed, waits, failed), over HTTP and MCP', async () => {
  fake.script = [
    () => ({ text: 'Looking.', calls: [{ name: 'query', args: { query: '*[_type == "post"]{_id, title}' } }], cost: 0.002 }),
    () => ({ calls: [{ name: 'create_document', args: { type: 'post', attributes: { title: 'Agent post' } } }, { name: 'no_such_tool', args: {} }] }),
    () => ({ calls: [{ name: 'publish', args: { id: 'p1' } }] }),
  ]
  const id = await start({ agent: 'writer', task: 'Write and publish' })
  await runner.runToEnd(id)
  const d = await call('GET', `${R}/${id}`, as(editor))
  assert.equal(d.status, 200, d.text)
  assert.equal(d.json.run.status, 'waiting', 'publish waits for a person')
  const steps = d.json.steps as any[]
  const model = steps.find((s) => s.kind === 'model')
  assert.equal(model.costUsd, 0.002, 'a model call carries its cost from the AI log')
  assert.deepEqual(model.tokens, { in: 10, out: 2, cached: 0 })
  const read = steps.find((s) => s.name === 'query')
  assert.equal(read.read, true)
  assert.ok(read.summary, 'a result summary')
  assert.ok(read.target, 'what it read')
  const created = steps.find((s) => s.name === 'create_document')
  assert.equal(created.read, false)
  assert.equal(created.status, 'ok')
  assert.match(created.summary, /^Created drafts\./)
  assert.equal(steps.find((s) => s.name === 'no_such_tool').status, 'error')
  assert.equal(steps.find((s) => s.name === 'publish').status, 'held')
  // A step that names its document by id shows the document's title, with the id beside it.
  assert.deepEqual([steps.find((s) => s.name === 'publish').target, steps.find((s) => s.name === 'publish').targetId], ['Hello', 'p1'])
  const rep = d.json.report
  assert.equal(rep.outcome, 'working', 'a waiting run is still at work')
  assert.equal(rep.changed.documents, 1)
  assert.equal(rep.changed.items[0].title, 'Agent post', 'the report names a changed document by its title')
  assert.equal(rep.waiting.approvals, 1)
  // TES-931: the draft it wrote waits for a person too, as the same task the Inbox lists.
  assert.equal(rep.waiting.drafts, 1)
  assert.deepEqual(rep.waiting.items.map((w: any) => [w.kind, w.taskId.split(':')[0]]), [['draft', 'review'], ['approval', 'aicall']])
  assert.equal(rep.failed.steps, 1)
  assert.match(rep.line, /Created 1 document · 1 draft waits for review · 1 call waits for approval · 1 step failed/)
  // The same report over MCP (list_ai_runs { id }).
  const tok = await h.token(['admin'])
  const m = await call('POST', '/mcp?toolsets=core,ai', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_ai_runs', arguments: { id } } } })
  assert.equal(m.status, 200, m.text)
  assert.equal(m.json.result.structuredContent.report.waiting.approvals, 1, m.text)
  // Cancel: the report says so; the call does not wait any more.
  assert.equal((await call('POST', `${R}/${id}/cancel`, as(editor))).status, 200)
  const c = await call('GET', `${R}/${id}`, as(editor))
  assert.equal(c.json.report.outcome, 'cancelled', 'whatever it changed before')
  assert.match(c.json.report.line, /^Cancelled · Created 1 document/)
  assert.equal(c.json.report.waiting.approvals, 0)
  // The list with report lines.
  const l = await call('GET', `${R}?agent=writer&report=1`, as(editor))
  assert.equal(l.status, 200, l.text)
  assert.match(l.json.runs[0].report.line, /Cancelled/)
})

test('a delegation in the timeline: the step names the run it started', async () => {
  fake.script = [
    () => ({ calls: [{ name: 'delegate_to_agent', args: { agent: 'helper', task: 'Count the posts' } }] }),
    () => ({ text: 'There is 1 post.' }),
    () => ({ text: 'Done: 1 post.' }),
  ]
  const id = await start({ agent: 'chief', task: 'How many posts?' })
  await runner.runToEnd(id)
  await settle()
  const d = await call('GET', `${R}/${id}`, as(editor))
  assert.equal(d.json.run.status, 'succeeded', d.text)
  const del = (d.json.steps as any[]).filter((s) => s.name === 'delegate_to_agent')
  assert.ok(del.length >= 1)
  assert.ok(del.every((s) => s.childRunId === d.json.children[0].id), 'every delegation step names its child run')
  assert.equal(d.json.report.outcome, 'nothing')
  assert.equal(d.json.report.line, 'Nothing changed')
})

test('an agent\'s activity: the last 7 days and its latest runs; people other than admins see their own runs only', async () => {
  const g = await call('GET', `${A}/writer`)
  assert.equal(g.status, 200, g.text)
  const act = g.json.agent.activity
  assert.equal(act.days, 7)
  assert.ok(act.runs >= 1)
  assert.equal(act.recent[0].report.line.startsWith('Cancelled'), true)
  assert.ok(act.costUsd > 0)
  assert.equal(act.successRate, 0, 'its one finished run was cancelled')
  // Another editor started none of them: their activity is empty (denial: no other person's runs).
  const o = await call('GET', `${A}/writer`, as(other))
  assert.equal(o.status, 200, o.text)
  assert.equal(o.json.agent.activity.runs, 0)
  assert.deepEqual(o.json.agent.activity.recent, [])
  // Nor can they read the run itself.
  const id = g.json.agent.activity.recent[0].id
  assert.equal((await call('GET', `${R}/${id}`, as(other))).status, 404)
  // Built-in agents have no activity.
  assert.equal((await call('GET', `${A}/assistant`)).json.agent.activity, undefined)
})

test('TES-839: a run that proposes edits lists them as waiting, not as failed steps', async () => {
  fake.script = [
    () => ({ calls: [{ name: 'propose_edit', args: { documentId: 'p1', set: { title: 'Hello, again' }, summary: 'A warmer title' } }] }),
    () => ({ calls: [{ name: 'propose_create', args: { type: 'post', attributes: { title: 'A new post' }, summary: 'A post' } }] }),
    () => ({ text: 'Two proposals wait for you.' }),
  ]
  const id = await start({ agent: 'writer', task: 'Suggest a better title for p1' })
  await settle()
  const d = await call('GET', `${R}/${id}`, as(editor))
  assert.equal(d.status, 200, d.text)
  const proposeSteps = (d.json.steps as any[]).filter((s) => s.name.startsWith('propose_'))
  assert.equal(proposeSteps.length, 2)
  assert.deepEqual(proposeSteps.map((s) => s.status), ['ok', 'ok'], JSON.stringify(proposeSteps))
  const rep = d.json.report
  assert.equal(rep.failed.steps, 0, JSON.stringify(rep.failed))
  assert.equal(rep.waiting.proposals, 2)
  assert.equal(rep.outcome, 'review')
})
