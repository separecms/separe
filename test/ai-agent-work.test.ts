// TES-772: agent work. Replay a run (a new run linked to it: a dry run by default, proposals or live; another model of
// the project's; other instructions for that run only) and revert one step of a run from its timeline (its documents
// back to their state before that step while still as it left them; then the whole run still reverts). Over HTTP and
// MCP, with the denial paths (another person's run, a model the project may not use). Scripted stand-in model only.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import type { ChatEvent, ChatRequest, LlmProvider, LlmRequest } from '../src/ai/provider.ts'

type Step = { text?: string; calls?: { name: string; args: Record<string, unknown> }[] }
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
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.001 }, raw: { stopReason: 'x', usage: {} } } }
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
const DATA = `/p/${pid}/v1/data`
let editor: Awaited<ReturnType<typeof h.member>>, other: Awaited<ReturnType<typeof h.member>>
const as = (who: { cookie: string; csrf: string }) => ({ cookie: who.cookie, csrf: who.csrf })
async function start(body: Record<string, unknown>, who = editor) {
  const r = await call('POST', R, { body, ...as(who) })
  assert.equal(r.status, 202, r.text)
  return r.json.run.id as string
}
const doc = async (id: string) => (await call('GET', `${DATA}/doc/production/${id}`)).json.documents?.[0] ?? null
const systemOf = (req: ChatRequest) => (req.system as { text: string }[]).map((x) => x.text).join('\n')

before(async () => {
  const schema = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'string' }] }] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  assert.equal((await call('POST', `${DATA}/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'drafts.p1', _type: 'post', title: 'First', summary: 'One' } }] } })).status, 200)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor', 'contributor'] } } } as never)
  editor = await h.member('editor@work.test', 'editor')
  other = await h.member('other@work.test', 'editor')
  const r = await call('POST', A, { body: { enabled: true, name: 'Writer', slug: 'writer', role: 'editor', tools: { toolsets: ['core'] }, instructions: 'Write short titles.' } })
  assert.equal(r.status, 201, r.text)
})

test('revert one step: its document goes back to before that step; a later step makes an earlier one a conflict; the whole run still reverts after', async () => {
  fake.script = [
    () => ({ calls: [{ name: 'edit_document', args: { id: 'p1', set: { title: 'Second' } } }] }),
    () => ({ calls: [{ name: 'edit_document', args: { id: 'p1', set: { summary: 'Two' } } }] }),
  ]
  const id = await start({ agent: 'writer', task: 'Improve p1' })
  await runner.runToEnd(id)
  assert.equal((await doc('drafts.p1')).summary, 'Two')
  const d = await call('GET', `${R}/${id}`, as(editor))
  const wrote = (d.json.steps as any[]).filter((s) => s.wrote)
  assert.equal(wrote.length, 2, 'both edits are steps that wrote')
  const [first, second] = wrote.map((s) => s.seq as number)
  // The first step: the second one changed the document since, so it is a conflict.
  const c1 = await call('POST', `${R}/${id}/revert`, { body: { step: first, dryRun: true }, ...as(editor) })
  assert.equal(c1.status, 200, c1.text)
  assert.equal(c1.json.documents[0].action, 'conflict')
  // The second step: back to before it (the title stays).
  const dry = await call('POST', `${R}/${id}/revert`, { body: { step: second, dryRun: true }, ...as(editor) })
  assert.equal(dry.json.documents[0].action, 'restore')
  assert.equal((await doc('drafts.p1')).summary, 'Two', 'a dry run changes nothing')
  const done = await call('POST', `${R}/${id}/revert`, { body: { step: second }, ...as(editor) })
  assert.equal(done.status, 200, done.text)
  const now = await doc('drafts.p1')
  assert.equal(now.summary, 'One')
  assert.equal(now.title, 'Second')
  const again = await call('POST', `${R}/${id}/revert`, { body: { step: second, dryRun: true }, ...as(editor) })
  assert.equal(again.json.documents[0].reason, 'Already reverted')
  const d2 = await call('GET', `${R}/${id}`, as(editor))
  assert.equal((d2.json.steps as any[]).find((s) => s.seq === second).reverted, 1)
  // Now the first step reverts, and the activity names the step.
  assert.equal((await call('POST', `${R}/${id}/revert`, { body: { step: first }, ...as(editor) })).status, 200)
  assert.equal((await doc('drafts.p1')).title, 'First')
  const acts = JSON.stringify((await call('GET', `/v1/projects/${pid}/activity?pageSize=100`)).json)
  assert.match(acts, /Reverted step \d+ of an agent run/, 'the activity entry names the step')
  // Errors: a step that does not exist, another person's run, and a bad step value.
  assert.equal((await call('POST', `${R}/${id}/revert`, { body: { step: 999 }, ...as(editor) })).json.error.code, 'ai_run_step_not_found')
  assert.equal((await call('POST', `${R}/${id}/revert`, { body: { step: second }, ...as(other) })).status, 404, 'another person\'s run does not exist for them')
  assert.equal((await call('POST', `${R}/${id}/revert`, { body: { step: 'x' }, ...as(editor) })).status, 400)
})

test('a step revert keeps the whole-run revert working', async () => {
  fake.script = [
    () => ({ calls: [{ name: 'edit_document', args: { id: 'p1', set: { title: 'A' } } }] }),
    () => ({ calls: [{ name: 'edit_document', args: { id: 'p1', set: { title: 'B' } } }] }),
  ]
  const id = await start({ agent: 'writer', task: 'Retitle p1 twice' })
  await runner.runToEnd(id)
  const steps = ((await call('GET', `${R}/${id}`, as(editor))).json.steps as any[]).filter((s) => s.wrote).map((s) => s.seq)
  assert.equal((await call('POST', `${R}/${id}/revert`, { body: { step: steps[1] }, ...as(editor) })).status, 200)
  assert.equal((await doc('drafts.p1')).title, 'A')
  const whole = await call('POST', `${R}/${id}/revert`, { body: {}, ...as(editor) })
  assert.equal(whole.status, 200, whole.text)
  assert.equal(whole.json.summary.restore, 1)
  assert.equal((await doc('drafts.p1')).title, 'First')
})

test('replay: a dry run by default, linked to the run, with other instructions for that run only; proposals and live modes', async () => {
  fake.script = [() => ({ calls: [{ name: 'edit_document', args: { id: 'p1', set: { title: 'Live' } } }] })]
  const id = await start({ agent: 'writer', task: 'Retitle p1', documents: ['p1'] })
  await runner.runToEnd(id)
  const opts = await call('GET', `${R}/${id}/replay`, as(editor))
  assert.equal(opts.status, 200, opts.text)
  assert.equal(opts.json.defaultMode, 'dry_run')
  assert.equal(opts.json.instructions, 'Write short titles.')
  fake.chats = []
  fake.script = [() => ({ calls: [{ name: 'edit_document', args: { id: 'p1', set: { title: 'Replayed' } } }] })]
  const r = await call('POST', `${R}/${id}/replay`, { body: { instructions: 'Write very long titles.' }, ...as(editor) })
  assert.equal(r.status, 202, r.text)
  const rid = r.json.run.id
  assert.equal(r.json.run.dryRun, true)
  assert.equal(r.json.run.replayOf, id)
  assert.equal(r.json.run.origin.kind, 'replay')
  await runner.runToEnd(rid)
  assert.equal((await doc('drafts.p1')).title, 'Live', 'a dry run replay writes nothing')
  const sys = systemOf(fake.chats[0])
  assert.match(sys, /Write very long titles\./, 'the replay runs with the other instructions')
  assert.doesNotMatch(sys, /Write short titles\./)
  assert.match(JSON.stringify(fake.chats[0].messages[0]), /Retitle p1/, 'the same task')
  assert.equal((await call('GET', `${A}/writer`)).json.agent.instructions, 'Write short titles.', 'the agent keeps its own')
  const orig = await call('GET', `${R}/${id}`, as(editor))
  assert.equal(orig.json.replays.length, 1)
  assert.equal(orig.json.replays[0].id, rid)
  // proposals: every change is a proposal.
  fake.script = [() => ({ calls: [{ name: 'propose_edit', args: { id: 'p1', set: { title: 'Proposed' } } }] })]
  const p = await call('POST', `${R}/${id}/replay`, { body: { mode: 'proposals' }, ...as(editor) })
  assert.equal(p.json.run.autonomy, 'suggest')
  assert.equal(p.json.run.dryRun, false)
  // live: as the run did.
  const l = await call('POST', `${R}/${id}/replay`, { body: { mode: 'live' }, ...as(editor) })
  assert.equal(l.json.run.autonomy, 'approve')
  for (const x of [p.json.run.id, l.json.run.id]) await runner.runToEnd(x)
})

test('replay: denials and checks (another person, a model the project may not use, an active run, MCP)', async () => {
  fake.script = [() => ({ text: 'Nothing to do.' })]
  const id = await start({ agent: 'writer', task: 'Look around' })
  assert.equal((await call('POST', `${R}/${id}/replay`, { body: {}, ...as(editor) })).json.error.code, 'ai_run_conflict', 'an active run is not replayed')
  await runner.runToEnd(id)
  assert.equal((await call('POST', `${R}/${id}/replay`, { body: {}, ...as(other) })).status, 404, 'another person\'s run does not exist for them')
  assert.equal((await call('GET', `${R}/${id}/replay`, as(other))).status, 404)
  const bad = await call('POST', `${R}/${id}/replay`, { body: { model: 'nope/model-x' }, ...as(editor) })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'ai_model_not_allowed')
  assert.equal((await call('POST', `${R}/${id}/replay`, { body: { mode: 'fast' }, ...as(editor) })).status, 400)
  // MCP: options, then a replay (project admin).
  const tok = await h.token(['admin', 'ai:use'])
  const mcp = async (name: string, args: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=core,ai', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
  const o = await mcp('replay_ai_run', { id, options: true })
  assert.ok(!o.isError, JSON.stringify(o))
  assert.deepEqual(o.structuredContent.modes, ['dry_run', 'proposals', 'live'])
  const m = await mcp('replay_ai_run', { id })
  assert.ok(!m.isError, JSON.stringify(m))
  assert.equal(m.structuredContent.run.replayOf, id)
  await runner.runToEnd(m.structuredContent.run.id)
  const rv = await mcp('revert_ai_run', { id, step: 1, dryRun: true })
  assert.ok(!rv.isError, JSON.stringify(rv))
})
