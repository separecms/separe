// TES-551 (M6): multi-agent runs (delegate_to_agent). Fake providers only, no model calls.
// Covers: a delegation tree (the child's report back to the parent, the tree over the API), every limit (depth, children
// per run, runs per tree, cycles, maxDelegations 0), budget slices (reserved, capped, returned, the tree's spend in the
// parent's budget), taint both ways, kill switches and a turned-off agent during a child run, a child's held call in
// Tasks, revert of a parent with its children, resume after a restart with a child in flight (leases and the recheck),
// and the rights of a child (capped to the parent agent, again before every step; MCP and route denials).
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunner, AgentRunner, RUNNER } from '../src/ai/runtime/runner.ts'
import { runApprovals } from '../src/ai/runtime/approvals.ts'
import { recordTaint } from '../src/ai/runtime/taint.ts'
import { DELEGATION, startChild } from '../src/ai/runtime/delegate.ts'
import { getAgent } from '../src/ai/agents.ts'
import { MemoryTransport } from '../src/email/mailer.ts'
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
let editor: Awaited<ReturnType<typeof h.member>>, contributor: Awaited<ReturnType<typeof h.member>>
const as = (who: { cookie: string; csrf: string }) => ({ cookie: who.cookie, csrf: who.csrf })
const runs = runner.runs
const delegate = (agent: string, task: string, extra: Record<string, unknown> = {}) => ({ name: 'delegate_to_agent', args: { agent, task, ...extra } })
/** The last tool result the model read (the JSON inside the data wrapper). */
const lastToolResult = (req: ChatRequest) => {
  const m = [...req.messages].reverse().find((x) => (x as { role: string }).role === 'tool') as { content: string } | undefined
  const s = m?.content ?? ''
  return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1))
}

async function createAgent(body: Record<string, unknown>) {
  const r = await call('POST', A, { body: { enabled: true, ...body } })
  assert.equal(r.status, 201, r.text)
  return r.json.agent
}
async function start(body: Record<string, unknown>, who = editor) {
  const r = await call('POST', R, { body, ...as(who) })
  assert.equal(r.status, 202, r.text)
  return r.json.run.id as string
}
async function decide(id: string, decision: string, who: { cookie: string; csrf: string } | null = editor) {
  const r = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [id], decision }, ...(who ? as(who) : {}) })
  assert.equal(r.json.results?.[0]?.ok, true, r.text)
}
/** Run every queued run of the project until none is left (a parent, its children, the parent again). */
async function settle() {
  for (let i = 0; i < 50; i++) {
    const q = runs.list(pid, { status: 'queued', background: true })
    if (!q.length) return
    for (const r of q) await runner.runToEnd(r.id)
  }
}

before(async () => {
  const schema = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'text' }] }] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'p1', _type: 'post', title: 'Hello' } }, { createOrReplace: { _id: 'old', _type: 'post', title: 'Old' } }] } })).status, 200)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor', 'contributor'] } } } as never)
  editor = await h.member('editor@delegation.test', 'editor')
  contributor = await h.member('contrib@delegation.test', 'contributor')
  await createAgent({ name: 'Editor in chief', slug: 'chief', role: 'editor', tools: { toolsets: ['core'] }, description: 'Plans the work and hands it out' })
  await createAgent({ name: 'Researcher', slug: 'researcher', role: 'contributor', tools: { toolsets: ['core'] }, description: 'Finds facts in the content' })
  await createAgent({ name: 'Writer', slug: 'writer', role: 'contributor', tools: { toolsets: ['core'] }, description: 'Writes drafts' })
})

test('a delegation tree: the parent waits, the child works with its own instructions and tools, its report comes back; the tree over the API', async () => {
  fake.chats = []
  fake.script = [
    (req) => {
      const t = req.tools!.find((x) => x.name === 'delegate_to_agent')
      assert.ok(t, 'offered to a custom agent run')
      assert.deepEqual((t!.parameters as any).properties.agent.enum.sort(), ['researcher', 'writer'], 'the other custom agents, never itself')
      return { text: 'Asking the researcher.', calls: [delegate('researcher', 'Count the posts and report the number', { budgetUsd: 0.05 })] }
    },
    (req) => {
      assert.ok(req.system.some((x) => x.text.includes('You are Researcher')), 'the child runs under its own instructions')
      assert.match(JSON.stringify(req.messages[0]), /Editor in chief agent handed you this task/)
      return { calls: [{ name: 'query', args: { query: 'count(*[_type == "post"])' } }] }
    },
    () => ({ text: 'There are 2 posts.' }),
    (req) => {
      const r = lastToolResult(req)
      assert.equal(r.status, 'succeeded')
      assert.equal(r.agent, 'researcher')
      assert.equal(r.answer, 'There are 2 posts.')
      return { text: `The researcher says: ${r.answer}` }
    },
  ]
  const id = await start({ agent: 'chief', task: 'How many posts are there?' })
  await runner.runToEnd(id)
  const waiting = runs.get(id)!
  assert.equal(waiting.status, 'waiting', JSON.stringify([waiting.error, runs.steps(id)]))
  assert.equal(waiting.status, 'waiting')
  assert.equal(waiting.waiting?.kind, 'child_run')
  const child = runs.get(waiting.waiting!.id)!
  assert.deepEqual([child.parentRunId, child.rootRunId, child.depth, child.status, child.reservedUsd, child.trigger, child.starter], [id, id, 1, 'queued', 0.05, waiting.trigger, waiting.starter])
  // A parent woken while its child still works waits again, without a new step.
  runs.wake(id)
  await runner.runToEnd(id)
  assert.equal(runs.get(id)!.status, 'waiting')
  assert.equal(runs.steps(id).filter((s) => s.name === 'delegate_to_agent').length, 1)
  await settle()
  const done = runs.get(id)!
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error))
  assert.equal((done.result as any).answer, 'Asking the researcher.\n\nThe researcher says: There are 2 posts.')
  assert.equal((done.result as any).delegations[0].runId, child.id)
  assert.equal(runs.get(child.id)!.status, 'succeeded')
  // The tree over the API: the parent lists its children; the child names its parent and root.
  const d = await call('GET', `${R}/${id}`, as(editor))
  assert.equal(d.status, 200, d.text)
  assert.deepEqual(d.json.children.map((c: any) => [c.id, c.agent.slug, c.depth]), [[child.id, 'researcher', 1]])
  assert.equal(d.json.tree.runs, 2)
  assert.ok(d.json.tree.treeCostUsd > done.costUsd, 'the tree costs more than the parent alone')
  assert.equal(d.json.run.delegationKey, undefined, 'internal')
  const c = await call('GET', `${R}/${child.id}`, as(editor))
  assert.deepEqual([c.json.run.parentRunId, c.json.run.rootRunId, c.json.run.depth], [id, id, 1])
  assert.deepEqual((await call('GET', `${R}?parent=${id}`, as(editor))).json.runs.map((r: any) => r.id), [child.id])
  assert.deepEqual((await call('GET', `${R}?tree=${id}`, as(editor))).json.runs.map((r: any) => r.id).sort(), [id, child.id].sort())
  // Others do not see the runs (the starter and admins only).
  assert.equal((await call('GET', `${R}/${child.id}`, as(contributor))).status, 404)
  assert.equal((await call('GET', `${R}?parent=${id}`, as(contributor))).json.runs.length, 0)
  // The activity log records the delegation.
  const log = await call('GET', `/v1/projects/${pid}/activity?pageSize=500`)
  assert.ok(JSON.stringify(log.json).includes('ai.run_delegated'), 'the activity log records the delegation')
})

test('limits: depth (the deepest run is not offered the tool), cycles, children per run, maxDelegations 0, runs per tree', async () => {
  // chief → researcher → writer: the writer (depth 2) has no delegate_to_agent; the researcher may not hand back up.
  fake.script = [
    () => ({ calls: [delegate('researcher', 'Find facts, then have the writer draft')] }),
    () => ({ calls: [delegate('chief', 'You do it')] }),
    (req) => {
      const r = lastToolResult(req)
      assert.equal(r.error, 'ai_delegation_cycle')
      assert.ok(r.hint)
      return { calls: [delegate('writer', 'Draft it')] }
    },
    (req) => {
      assert.ok(!req.tools!.some((t) => t.name === 'delegate_to_agent'), 'depth 2 is the deepest level')
      return { text: 'Drafted.' }
    },
    () => ({ text: 'Researched and drafted.' }),
    () => ({ text: 'All done.' }),
  ]
  const id = await start({ agent: 'chief', task: 'Plan an article' })
  await settle()
  assert.equal(runs.get(id)!.status, 'succeeded', JSON.stringify(runs.get(id)!.error))
  const tree = runs.subtree(id)
  assert.deepEqual(tree.map((r) => r.depth), [0, 1, 2])
  assert.ok(tree.every((r) => r.rootRunId === null ? r.id === id : r.rootRunId === id))

  // Depth, checked in code too (a model that names the tool anyway).
  const deep = tree[2]
  const chief = getAgent(app, pid, 'chief')
  const host = runner
  const acc = app.identity.access({ kind: 'user', user: editor.user } as never, pid)
  assert.throws(() => startChild(app, host, { parent: deep, parentAgent: getAgent(app, pid, 'writer'), parentAccess: acc, starterAccess: acc, autonomy: 'approve', key: 'x', args: { agent: 'researcher', task: 't' } }),
    (e: any) => e.code === 'ai_delegation_limit' && e.details.limit === 'depth' && !!e.hint)

  // Children per run: chief's limits.maxDelegations 1.
  assert.equal((await call('PUT', `${A}/chief`, { body: { limits: { maxDelegations: 1 } } })).status, 200)
  fake.script = [
    () => ({ calls: [delegate('writer', 'one')] }),
    () => ({ text: 'first' }),
    () => ({ calls: [delegate('writer', 'two')] }),
    (req) => { const r = lastToolResult(req); assert.deepEqual([r.error, r.details.limit, r.details.max], ['ai_delegation_limit', 'children', 1]); return { text: 'Stopped at one.' } },
  ]
  const id2 = await start({ agent: 'chief', task: 'Two tasks' })
  await settle()
  assert.equal(runs.get(id2)!.status, 'succeeded')
  assert.equal(runs.children(id2).length, 1)
  // maxDelegations 0: the tool is not offered.
  assert.equal((await call('PUT', `${A}/chief`, { body: { limits: { maxDelegations: 0 } } })).status, 200)
  fake.script = [(req) => { assert.ok(!req.tools!.some((t) => t.name === 'delegate_to_agent')); return { text: 'Alone.' } }]
  await runner.runToEnd(await start({ agent: 'chief', task: 'Alone' }))
  assert.equal((await call('PUT', `${A}/chief`, { body: { limits: { maxDelegations: 3 } } })).status, 200)
  assert.equal((await call('PUT', `${A}/chief`, { body: { limits: { maxDelegations: 4 } } })).json.error.code, 'invalid_ai_agent')

  // Runs per tree: a root with DELEGATION.maxTreeRuns delegated runs below it takes no more.
  const root = runs.get(id2)!
  for (let i = runs.delegatedUnder(id2).length; i < DELEGATION.maxTreeRuns; i++) {
    runs.createQueued({ projectId: pid, agentId: getAgent(app, pid, 'writer').id, trigger: 'studio', parentRunId: id2, starter: root.starter, task: 'filler', autonomy: 'approve', starterAs: null, reservedUsd: 0, state: {}, delegation: { rootRunId: id2, depth: 1, key: `filler${i}` } } as never)
  }
  const fresh = { ...root, status: 'running' as const, depth: 1, id: runs.children(id2)[0].id, rootRunId: id2, reservedUsd: 1 }
  assert.throws(() => startChild(app, host, { parent: fresh, parentAgent: getAgent(app, pid, 'writer'), parentAccess: acc, starterAccess: acc, autonomy: 'approve', key: 'y', args: { agent: 'researcher', task: 't' } }),
    (e: any) => e.code === 'ai_delegation_limit' && e.details.limit === 'tree')
  for (const r of runs.delegatedUnder(id2)) if (r.task === 'filler') runs.finishAny(r.id, 'cancelled', { error: { code: 'x', message: 'x' } })
  assert.ok(chief)
})

test('budget slices: the child reserves a slice, cannot spend past it, returns what it did not spend; the tree counts in the parent\'s budget and the child\'s agent usage', async () => {
  // A child that spends little: while it works the parent holds its slice; after it ended only what it spent.
  fake.script = [
    () => ({ calls: [delegate('researcher', 'small task', { budgetUsd: 0.1 })], cost: 0.01 }),
    () => ({ text: 'Small.', cost: 0.02 }),
    () => ({ text: 'ok', cost: 0.01 }),
  ]
  const id = await start({ agent: 'chief', task: 'Spend a little' })
  await runner.runToEnd(id)
  const child = runs.children(id)[0]
  assert.equal(child.reservedUsd, 0.1)
  assert.equal(runs.treeSpend(id).heldUsd, 0.11, 'the parent\'s 0.01 and the child\'s whole slice')
  const before = runner.agentSpend(getAgent(app, pid, 'researcher'))
  await runner.runToEnd(child.id)
  assert.equal(runs.treeSpend(id).heldUsd, 0.03, 'the unspent part of the slice came back')
  assert.ok(runner.agentSpend(getAgent(app, pid, 'researcher')).spentUsd >= before.spentUsd + 0.02 - 1e-9, 'the child\'s spend is its own agent\'s')
  await runner.runToEnd(id)
  assert.equal((runs.get(id)!.result as any).treeCostUsd, 0.04)

  // A child cannot spend past its slice.
  fake.script = [
    () => ({ calls: [delegate('researcher', 'expensive', { budgetUsd: 0.05 })] }),
    () => ({ calls: [{ name: 'query', args: { query: 'count(*)' } }], cost: 0.03 }),
    () => ({ calls: [{ name: 'query', args: { query: 'count(*)' } }], cost: 0.03 }),
    (req) => { const r = lastToolResult(req); assert.deepEqual([r.status, r.error.code], ['failed', 'ai_budget_exceeded']); assert.ok(r.hint); return { text: 'The researcher ran out of budget.' } },
  ]
  const id2 = await start({ agent: 'chief', task: 'Expensive' })
  await settle()
  const c2 = runs.children(id2)[0]
  assert.deepEqual([runs.get(c2.id)!.status, runs.get(c2.id)!.error?.code], ['failed', 'ai_budget_exceeded'])
  assert.equal(runs.get(id2)!.status, 'succeeded')

  // The parent's slice is capped by what it has left, and none is handed out below 0.01 USD.
  fake.script = [
    () => ({ calls: [delegate('researcher', 'too poor')], cost: 0.005 }),
    (req) => { const r = lastToolResult(req); assert.deepEqual([r.error, r.details.scope], ['ai_budget_exceeded', 'run']); return { text: 'No budget left.' } },
  ]
  const id3 = await start({ agent: 'chief', task: 'Poor', budgetUsd: 0.012 })
  await settle()
  assert.equal(runs.get(id3)!.status, 'succeeded')
  assert.equal(runs.children(id3).length, 0)

  // What the children spent counts in the parent's own budget: the parent stops when the tree spent it.
  fake.script = [
    () => ({ calls: [delegate('researcher', 'take it all')], cost: 0.001 }),
    () => ({ calls: [{ name: 'query', args: { query: 'count(*)' } }], cost: 0.05 }),
    () => ({ text: 'never' }),
  ]
  const id4 = await start({ agent: 'chief', task: 'All of it', budgetUsd: 0.05 })
  await settle()
  const c4 = runs.children(id4)[0]
  assert.equal(c4.reservedUsd, 0.049, 'the slice is what the parent had left')
  assert.equal(runs.get(c4.id)!.error?.code, 'ai_budget_exceeded')
  const p4 = runs.get(id4)!
  assert.deepEqual([p4.status, p4.error?.code], ['failed', 'ai_budget_exceeded'])
  assert.match(p4.error!.message, /with the runs it delegated to/)
})

test('taint: a tainted parent\'s delegation waits for a person and the child starts tainted; a tainted child taints the parent', async () => {
  fake.script = [() => ({ calls: [delegate('researcher', 'Look at what the form said')] }), () => ({ text: 'Checked.' }), () => ({ text: 'ok' })]
  const id = await start({ agent: 'chief', task: 'Read the form' })
  recordTaint(runs, id, { tool: 'list_form_submissions', reason: 'untrusted_output' })
  await runner.runToEnd(id)
  const held = runs.get(id)!
  assert.deepEqual([held.status, held.waiting?.kind], ['waiting', 'approval'])
  const apr = runApprovals(app.admin.db).get(held.waiting!.id)!
  assert.deepEqual([apr.tool, apr.reason], ['delegate_to_agent', 'egress_after_untrusted'])
  // Like start_ai_run, a held delegation is decided by a project admin (the owner here); an editor may not.
  const no = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [`aicall:${apr.id}`], decision: 'approve' }, ...as(editor) })
  assert.equal(no.json.results[0].error.status, 403)
  await decide(`aicall:${apr.id}`, 'approve', null)
  await runner.runToEnd(id)
  const child = runs.children(id)[0]
  assert.ok(child.tainted, 'the child starts tainted')
  await settle()
  assert.equal(runs.get(id)!.status, 'succeeded')

  // The other way: a child that read untrusted input taints the parent when its report comes back.
  fake.script = [() => ({ calls: [delegate('researcher', 'read comments')] }), () => ({ text: 'Read.' }), () => ({ text: 'ok' })]
  const id2 = await start({ agent: 'chief', task: 'Clean parent' })
  await runner.runToEnd(id2)
  const c2 = runs.children(id2)[0]
  assert.ok(!c2.tainted)
  recordTaint(runs, c2.id, { tool: 'list_comments', reason: 'untrusted_output' })
  await settle()
  assert.ok(runs.get(id2)!.tainted, 'the parent read a tainted report')
})

test('kill switches and a turned-off agent during a child run', async () => {
  // The project's pause ends the waiting parent and its child (mid-step: it stops before its next step).
  fake.script = [() => ({ calls: [delegate('researcher', 'slow work')] }), () => ({ calls: [{ name: 'query', args: { query: 'count(*)' } }] }), () => ({ text: 'never' })]
  const id = await start({ agent: 'chief', task: 'Paused tree' })
  await runner.runToEnd(id)
  const child = runs.children(id)[0]
  await runner.execute(child.id, { maxSteps: 1 })
  assert.equal(runs.get(child.id)!.status, 'running')
  assert.equal((await call('PUT', `${A}/pause`, { body: { paused: true } })).status, 200)
  assert.deepEqual([runs.get(id)!.status, runs.get(id)!.error?.code], ['cancelled', 'ai_agents_paused'])
  assert.equal(runs.get(child.id)!.status, 'cancelled', 'the child ends with its parent')
  assert.equal(runs.get(child.id)!.error?.code, 'ai_parent_run_ended')
  await runner.execute(child.id)
  assert.equal(runs.get(child.id)!.status, 'cancelled', 'and its step loop stops')
  assert.equal((await call('PUT', `${A}/pause`, { body: { paused: false } })).status, 200)

  // The child's agent turned off: the child ends, the parent wakes and reads that it did not finish.
  fake.script = [() => ({ calls: [delegate('researcher', 'blocked')] }), (req) => { const r = lastToolResult(req); assert.equal(r.status, 'cancelled'); assert.ok(r.hint); return { text: 'Did it myself.' } }]
  const id2 = await start({ agent: 'chief', task: 'Agent off' })
  await runner.runToEnd(id2)
  assert.equal((await call('PUT', `${A}/researcher`, { body: { enabled: false } })).status, 200)
  const c2 = runs.children(id2)[0]
  assert.deepEqual([runs.get(c2.id)!.status, runs.get(c2.id)!.error?.code], ['cancelled', 'ai_agent_disabled'])
  assert.equal(runs.get(id2)!.status, 'queued', 'the parent woke')
  await runner.runToEnd(id2)
  assert.equal(runs.get(id2)!.status, 'succeeded')
  // A turned-off agent takes no new delegations.
  fake.script = [() => ({ calls: [delegate('researcher', 'x')] }), (req) => { assert.equal(lastToolResult(req).error, 'ai_agent_disabled'); return { text: 'ok' } }]
  await runner.runToEnd(await start({ agent: 'chief', task: 'x' }))
  assert.equal((await call('PUT', `${A}/researcher`, { body: { enabled: true } })).status, 200)
  // Cancelling a parent cancels its children.
  fake.script = [() => ({ calls: [delegate('writer', 'x')] })]
  const id3 = await start({ agent: 'chief', task: 'cancel me' })
  await runner.runToEnd(id3)
  assert.equal((await call('POST', `${R}/${id3}/cancel`, { body: {}, ...as(editor) })).status, 200)
  assert.equal(runs.children(id3)[0].status, 'cancelled')
})

test('a child\'s held call waits in Tasks like any other; approved, the child and then the parent go on', async () => {
  await createAgent({ name: 'Cleaner', slug: 'cleaner', role: 'editor', tools: { toolsets: ['core'] } })
  fake.script = [
    () => ({ calls: [delegate('cleaner', 'Delete the post "old"')] }),
    () => ({ calls: [{ name: 'delete_document', args: { ids: ['old'], confirm: true } }] }),
    () => ({ text: 'Deleted.' }),
    () => ({ text: 'The cleaner deleted it.' }),
  ]
  const id = await start({ agent: 'chief', task: 'Clean up' })
  await settle()
  const child = runs.children(id)[0]
  assert.deepEqual([runs.get(child.id)!.status, runs.get(child.id)!.waiting?.kind], ['waiting', 'approval'])
  assert.equal(runs.get(id)!.status, 'waiting')
  const apr = runApprovals(app.admin.db).get(runs.get(child.id)!.waiting!.id)!
  const t = await call('GET', `/v1/projects/${pid}/tasks?kind=ai_call`, as(editor))
  assert.ok(t.json.tasks.some((x: any) => x.id === `aicall:${apr.id}` && x.canDecide), JSON.stringify(t.json))
  await decide(`aicall:${apr.id}`, 'approve')
  await settle()
  assert.equal(runs.get(child.id)!.status, 'succeeded', JSON.stringify(runs.get(child.id)!.error))
  assert.equal(runs.get(id)!.status, 'succeeded')
  assert.ok(!app.store.load(app.dataset(app.project(pid), 'production')).has('old'))
})

test('revert of a parent covers what its children wrote; a child still active is a conflict', async () => {
  fake.script = [
    () => ({ calls: [{ name: 'edit_document', args: { id: 'p1', set: { title: 'Parent title' } } }, delegate('writer', 'Draft a post')] }),
    () => ({ calls: [{ name: 'create_document', args: { type: 'post', id: 'child-post', attributes: { title: 'By the writer' } } }, { name: 'edit_document', args: { id: 'p1', set: { summary: 'Writer summary' } } }] }),
    () => ({ text: 'Drafted.' }),
    () => ({ text: 'Both done.' }),
  ]
  const id = await start({ agent: 'chief', task: 'Edit and delegate' })
  await runner.runToEnd(id)
  const child = runs.children(id)[0]
  const busy = await call('POST', `${R}/${id}/revert`, { body: { dryRun: true }, ...as(editor) })
  assert.deepEqual([busy.status, busy.json.error.code, busy.json.error.details.status], [409, 'ai_run_conflict', 'waiting'], 'the parent waits for its child')
  // A finished run whose child is still active (only when a child outlived its parent's end) is a conflict too.
  app.admin.db.prepare("UPDATE ai_runs SET status = 'succeeded' WHERE id = ?").run(id)
  const busy2 = await call('POST', `${R}/${id}/revert`, { body: { dryRun: true }, ...as(editor) })
  assert.deepEqual([busy2.status, busy2.json.error.code, busy2.json.error.details.runId], [409, 'ai_run_conflict', child.id])
  assert.match(busy2.json.error.hint, /cancel/i)
  app.admin.db.prepare("UPDATE ai_runs SET status = 'waiting' WHERE id = ?").run(id)
  await settle()
  assert.equal(runs.get(id)!.status, 'succeeded', JSON.stringify(runs.get(id)!.error))
  const ds = app.dataset(app.project(pid), 'production')
  assert.equal(app.store.load(ds).get('drafts.p1')?.summary, 'Writer summary')
  const dry = await call('POST', `${R}/${id}/revert`, { body: { dryRun: true }, ...as(editor) })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.runs, [id, child.id])
  assert.deepEqual(dry.json.documents.map((d: any) => `${d.documentId}:${d.action}:${d.runId === child.id ? 'child' : 'parent'}`).sort(), ['drafts.child-post:delete:child', 'drafts.p1:delete:child'])
  const done = await call('POST', `${R}/${id}/revert`, { body: {}, ...as(editor) })
  assert.equal(done.status, 200, done.text)
  assert.ok(!app.store.load(ds).has('drafts.child-post'))
  assert.ok(!app.store.load(ds).has('drafts.p1'), 'back to before the first write of the tree')
})

test('resume after a restart with a child in flight: leases, and a parent whose wake-up was lost looks again', async () => {
  fake.script = [() => ({ calls: [delegate('researcher', 'long')] }), () => ({ calls: [{ name: 'query', args: { query: 'count(*)' } }] }), () => ({ text: 'Long done.' }), () => ({ text: 'Parent done.' })]
  const id = await start({ agent: 'chief', task: 'Restart' })
  await runner.runToEnd(id)
  const child = runs.children(id)[0]
  await runner.execute(child.id, { maxSteps: 2 }) // the process "dies" mid-child
  assert.equal(runs.get(child.id)!.status, 'running')
  const other = new AgentRunner(app)
  other.holder = 'proc_other'
  other.now = () => Date.now() + RUNNER.leaseMs + 5_000
  await other.execute(child.id)
  assert.equal(runs.get(child.id)!.status, 'succeeded')
  assert.equal(runs.get(id)!.status, 'queued', 'the child\'s end woke the parent')
  await other.runToEnd(id)
  assert.equal(runs.get(id)!.status, 'succeeded')
  assert.equal(runs.children(id).length, 1, 'no second child after the restart')

  // A lost wake-up: the child ended without waking the parent; the parent's recheck finds it.
  fake.script = [() => ({ calls: [delegate('researcher', 'quick')] }), () => ({ text: 'Quick.' }), (req) => ({ text: lastToolResult(req).answer })]
  const id2 = await start({ agent: 'chief', task: 'Lost wake' })
  await runner.runToEnd(id2)
  const c2 = runs.children(id2)[0]
  runs.claim(c2.id, 'gone', new Date().toISOString(), new Date(Date.now() + 1000).toISOString())
  runs.finishAny(c2.id, 'succeeded', { result: { answer: 'Quick.' } })
  assert.equal(runs.get(id2)!.status, 'waiting')
  runs.wakeDue(new Date(Date.now() + DELEGATION.recheckMs + 1000).toISOString())
  await runner.runToEnd(id2)
  assert.deepEqual([runs.get(id2)!.status, (runs.get(id2)!.result as any).answer], ['succeeded', 'Quick.'])
})

test('rights: a child never has more access than the parent agent (capped when it starts and before every step); MCP and HTTP have no delegate_to_agent', async () => {
  // The researcher (contributor) hands work to the chief (editor: it publishes): the chief works as a contributor.
  // TES-551: an agent with a higher role (an existing agent with a recipe's slug) is not refused, it is capped.
  fake.script = [() => ({ calls: [delegate('chief', 'publish things')] }), (req) => {
    const names = req.tools!.map((t) => t.name)
    assert.ok(names.includes('edit_document'), 'the child keeps what both may do')
    assert.ok(!names.includes('publish'), 'and is not offered what the parent may not do')
    return { calls: [{ name: 'publish', args: { ids: ['p1'] } }] }
  }, (req) => ({ text: JSON.stringify(lastToolResult(req).error?.code ?? lastToolResult(req)) }), (req) => ({ text: lastToolResult(req).answer })]
  const id = await start({ agent: 'researcher', task: 'Escalate' })
  await settle()
  const kids = runs.children(id)
  assert.equal(kids.length, 1, JSON.stringify(runs.get(id)!.error))
  assert.equal(runs.get(kids[0].id)!.status, 'succeeded')
  assert.match((runs.get(id)!.result as any).answer, /unknown_tool|tool_not_allowed|forbidden/)
  assert.equal(app.store.load(app.dataset(app.project(pid), 'production')).get('p1')?.title, 'Hello', 'nothing was published')
  const ev = app.activity.store.latest({ projectId: pid } as never, 50).find((e: any) => e.action === 'ai.run_delegated' && e.details?.runId === kids[0].id) as any
  assert.ok(ev?.details?.narrowed?.some((x: string) => x.startsWith('content:publish')), JSON.stringify(ev?.details))

  // Raised after it started: the child stays capped to the parent before its next step.
  fake.script = [() => ({ calls: [delegate('writer', 'x')] }), () => ({ calls: [{ name: 'query', args: { query: 'count(*)' } }] }), (req) => {
    assert.ok(!req.tools!.some((t) => t.name === 'publish'), 'an editor under a contributor is offered no publish')
    return { text: 'Counted.' }
  }, (req) => ({ text: lastToolResult(req).answer })]
  const id2 = await start({ agent: 'researcher', task: 'Raise' })
  await runner.runToEnd(id2)
  const c2 = runs.children(id2)[0]
  await runner.execute(c2.id, { maxSteps: 1 })
  assert.equal((await call('PUT', `${A}/writer`, { body: { role: 'editor' } })).status, 200)
  const later = new AgentRunner(app)
  later.now = () => Date.now() + RUNNER.leaseMs + 5_000
  await later.execute(c2.id)
  assert.equal(runs.get(c2.id)!.status, 'succeeded', JSON.stringify(runs.get(c2.id)!.error))
  await settle()
  assert.equal((runs.get(id2)!.result as any).answer, 'Counted.')
  assert.equal((await call('PUT', `${A}/writer`, { body: { role: 'contributor' } })).status, 200)

  // A child works at the lower autonomy of the two (an auto child under an approve parent asks like the parent).
  await createAgent({ name: 'Publisher', slug: 'publisher', role: 'editor', autonomy: 'auto', requireApproval: [], tools: { toolsets: ['core'] } })
  fake.script = [() => ({ calls: [delegate('publisher', 'publish p1')] })]
  const id3 = await start({ agent: 'chief', task: 'Autonomy' })
  await runner.runToEnd(id3)
  assert.equal(runs.children(id3)[0].autonomy, 'approve')
  runner.cancel(app.identity.access({ kind: 'user', user: editor.user } as never, pid), id3)
  // Ask-first lists add up: chief's content.publish holds the child's publish though the child's own list is empty.
  assert.ok(getAgent(app, pid, 'chief').requireApproval.includes('content.publish'))

  // Not an MCP tool: absent from tools/list and refused by name.
  const tok = await h.token(['admin'])
  const list = await call('POST', '/mcp?toolsets=core', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } })
  assert.ok(!list.json.result.tools.some((t: any) => t.name === 'delegate_to_agent'))
  const callIt = await call('POST', '/mcp?toolsets=core', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'delegate_to_agent', arguments: { agent: 'writer', task: 'x' } } } })
  assert.ok(callIt.json.error || callIt.json.result?.isError, callIt.text)
})

// ------------------------------------------------------------------------------------------------ emails

/** The agent run emails about one run (the email log's ref), with their text (the memory transport; sent async). */
const mail = new MemoryTransport()
async function runMails(runId: string, min = 0) {
  let rows: { subject: string }[] = []
  for (let i = 0; i < 40; i++) {
    rows = app.admin.db.prepare("SELECT subject FROM email_messages WHERE tag = 'agents.run' AND ref LIKE ?").all(`%${runId}%`) as never
    const texts = rows.filter((r) => mail.sent.some((m) => m.subject === r.subject)).length
    if (rows.length >= min && texts === rows.length && (min > 0 || i >= 4)) break
    await new Promise((ok) => setTimeout(ok, 25))
  }
  return rows.map((r) => ({ subject: r.subject, text: String([...mail.sent].reverse().find((m) => m.subject === r.subject)?.text ?? '') }))
}

test('emails: one about the tree from the top-level run (its counts include the delegated work), none per delegated run; a delegated held call names the agent above it', async () => {
  app.identity.mailer.transport = mail
  const raised = await call('PUT', `${A}/chief`, { body: { limits: { ...getAgent(app, pid, 'chief').limits, runsPerDay: 100 } } }) // the earlier tests used up 20
  assert.equal(raised.status, 200, raised.text)
  // The writer creates a draft for the chief, which changes nothing itself: the tree's work is still worth an email.
  fake.script = [
    () => ({ calls: [delegate('writer', 'Write a draft post called "Tree"')] }),
    () => ({ calls: [{ name: 'create_document', args: { type: 'post', attributes: { title: 'Tree' } } }] }),
    () => ({ text: 'Drafted.' }),
    () => ({ text: 'The writer drafted it.' }),
  ]
  const id = await start({ agent: 'chief', task: 'Get a post drafted' })
  await settle()
  const child = runs.children(id)[0]
  assert.deepEqual([runs.get(id)!.status, runs.get(id)!.writes, runs.get(child.id)!.status, runs.get(child.id)!.writes], ['succeeded', 0, 'succeeded', 1])
  const mails = await runMails(id, 1)
  assert.equal(mails.length, 1, 'one email about the tree')
  assert.match(mails[0].subject, /Editor in chief finished/)
  assert.match(mails[0].text, /with 1 change/)
  assert.match(mails[0].text, /handed 1 task to other agents; the counts include their work/)
  assert.equal((await runMails(child.id)).length, 0, 'no email of its own for a delegated run that ended')

  // A delegated run's held call: the person is asked once per held call, with the agent that handed it the task.
  fake.script = [() => ({ calls: [delegate('cleaner', 'Delete the post "Tree"')] }), () => ({ calls: [{ name: 'delete_document', args: { ids: ['nope'], confirm: true } }] })]
  const id2 = await start({ agent: 'chief', task: 'Clean up again' })
  await settle()
  const held = runs.children(id2)[0]
  assert.equal(runs.get(held.id)!.status, 'waiting')
  const asked = await runMails(held.id, 1)
  assert.equal(asked.length, 1)
  assert.match(asked[0].subject, /Cleaner waits for an approval/)
  assert.match(asked[0].text, /Delegated by: the Editor in chief agent/)
  runner.cancel(app.identity.access({ kind: 'user', user: editor.user } as never, pid), id2)
})

test('emails: the tree summary names the delegated runs that did not finish (failed, out of time, held when the run ended), not those that ended with their parent', async () => {
  const { treeSummary } = await import('../src/ai/runtime/runner.ts')
  const root = runs.list(pid, { limit: 1 })[0]
  const writer = getAgent(app, pid, 'writer').id
  const base = { ...root, parentRunId: root.id, rootRunId: root.id, depth: 1, agentId: writer, writes: 0, result: null, error: null, waiting: null }
  const tree = [
    { ...base, id: 'r_ok', status: 'succeeded', writes: 2, result: { proposals: ['p1'] } },
    { ...base, id: 'r_failed', status: 'failed', error: { code: 'ai_budget_exceeded', message: 'The run spent its budget' } },
    { ...base, id: 'r_held', status: 'waiting', waiting: { kind: 'approval', id: 'apr_1' } },
    { ...base, id: 'r_along', status: 'waiting', waiting: { kind: 'child_run', id: 'r_x' } },
  ] as never[]
  // After the end: the held and the waiting runs ended with their parent.
  const ended = { ...base, status: 'cancelled', error: { code: 'ai_parent_run_ended', message: 'The run that delegated this task ended (timed_out)' } }
  const now = (id: string) => (id === 'r_held' || id === 'r_along' ? { ...ended, id } as never : null)
  const s = treeSummary(app, root, tree, now)!
  assert.deepEqual([s.runs, s.proposals, s.writes], [4, 1, 2])
  assert.deepEqual(s.unfinished, [
    { agent: 'Writer', what: 'failed: The run spent its budget' },
    { agent: 'Writer', what: 'waited for an approval in the Inbox when the run ended' },
  ])
  assert.equal(treeSummary(app, root, []), null, 'a run without delegations has no tree')
})

test('TES-551: a recipe\'s delegation reaches an existing agent with its slug and a higher role, which works within the delegating agent\'s access', async () => {
  // The project has a "writer" with the editor role before the Editor in chief recipe (whose chief is a contributor).
  assert.equal((await call('PUT', `${A}/writer`, { body: { role: 'editor' } })).status, 200)
  const { installRecipe } = await import('../src/ai/recipes.ts')
  const admin = app.identity.access({ kind: 'user', user: (await h.member('admin@recipe-deleg.test', 'admin')).user } as never, pid)
  const r = installRecipe(app, admin, 'editor-in-chief')
  assert.ok(r.agents.some((a) => a.slug === 'writer' && a.status === 'exists'))
  assert.equal((await call('PUT', `${A}/editor-in-chief`, { body: { enabled: true } })).status, 200)
  fake.script = [() => ({ calls: [delegate('writer', 'Write a draft post titled Recipes')] }), (req) => {
    assert.ok(!req.tools!.some((t) => t.name === 'publish'), 'the editor works as a contributor here')
    return { calls: [{ name: 'create_document', args: { type: 'post', document: { title: 'Recipes' } } }] }
  }, () => ({ text: 'Draft written.' }), (req) => ({ text: lastToolResult(req).answer })]
  const id = await start({ agent: 'editor-in-chief', task: 'A post about recipes' })
  await settle()
  const kids = runs.children(id)
  assert.equal(kids.length, 1, JSON.stringify(runs.get(id)))
  assert.equal(runs.get(kids[0].id)!.status, 'succeeded', JSON.stringify(runs.get(kids[0].id)!.error))
  assert.deepEqual([runs.get(id)!.status, (runs.get(id)!.result as any).answer], ['succeeded', 'Draft written.'])
  assert.equal((await call('PUT', `${A}/writer`, { body: { role: 'contributor' } })).status, 200)
})
