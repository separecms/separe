// TES-773: autonomous work. Trust per action (propose, act and notify, act silently) under the fixed floor and the
// ask-first list; escalation to a person (escalate_to_person: a held question, ai.agent.escalated, the answer back);
// quiet hours (runs nobody started by hand wait); goal modes (propose, act) that start the fixes after an automatic
// check, with ai.goal.issues_found and the goal.issues_found / form.submitted events; the project's suggestion rules
// (show, hide, apply). Denial paths for each setting. Scripted stand-in model only.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import { GoalStore } from '../src/ai/goals/store.ts'
import { GOALS, goalTick } from '../src/ai/goals/service.ts'
import { inQuietHours, quietUntil } from '../src/ai/runtime/quiet.ts'
import { decideCall } from '../src/ai/autonomy.ts'
import { refAccess } from '../src/ai/custom-agents.ts'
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
let editor: Awaited<ReturnType<typeof h.member>>
const as = (who: { cookie: string; csrf: string }) => ({ cookie: who.cookie, csrf: who.csrf })
const doc = async (id: string) => (await call('GET', `${DATA}/doc/production/${id}`)).json.documents?.[0] ?? null
const activity = async () => JSON.stringify((await call('GET', `/v1/projects/${pid}/activity?pageSize=200`)).json)
const mutate = (mutations: unknown[]) => call('POST', `${DATA}/mutate/production`, { body: { mutations } })
async function agent(slug: string, body: Record<string, unknown>) {
  const r = await call('POST', A, { body: { enabled: true, name: slug, slug, role: 'editor', tools: { toolsets: ['core'] }, ...body } })
  assert.equal(r.status, 201, r.text)
  return r.json.agent
}
async function run(agentSlug: string, task: string, who = editor) {
  const r = await call('POST', R, { body: { agent: agentSlug, task }, ...as(who) })
  assert.equal(r.status, 202, r.text)
  await runner.runToEnd(r.json.run.id)
  return (await call('GET', `${R}/${r.json.run.id}`, as(who))).json
}

before(async () => {
  const schema = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'summary', type: 'string' }] }] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  assert.equal((await mutate([{ createOrReplace: { _id: 'drafts.p1', _type: 'post', title: 'First' } }, { createOrReplace: { _id: 'drafts.p2', _type: 'post', title: 'Second' } }])).status, 200)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  editor = await h.member('editor@auto.test', 'editor')
})

test('decideCall: trust per action under the floor and the ask-first list', () => {
  const edit = { name: 'edit_document', group: 'content.write' }
  const del = { name: 'delete_document', group: 'content.write', annotations: { destructiveHint: true } }
  const pub = { name: 'publish', group: 'content.publish' }
  assert.deepEqual(decideCall('suggest', edit, { tainted: false }, [], { trust: { 'content.write': 'notify' } }), { kind: 'run', notify: true })
  assert.deepEqual(decideCall('suggest', edit, { tainted: false }, [], { trust: { 'content.write': 'notify' }, raise: false }), { kind: 'propose' }, 'a lowered run does not raise')
  assert.deepEqual(decideCall('auto', edit, { tainted: false }, [], { trust: { content: 'notify', edit_document: 'propose' } }), { kind: 'propose' }, 'a tool name wins over a group')
  assert.equal(decideCall('auto', del, { tainted: false }, [], { trust: { delete_document: 'silent' } }).kind, 'approval', 'the floor holds')
  assert.equal(decideCall('auto', pub, { tainted: false }, ['content.publish'], { trust: { 'content.publish': 'silent' } }).kind, 'approval', 'the ask-first list holds')
})

test('trust: notify lets a suggest agent act and records ai.agent.acted; propose holds an approve agent to proposals; settings are checked', async () => {
  await agent('notifier', { autonomy: 'suggest', trust: { 'content.write': 'notify' } })
  fake.script = [() => ({ calls: [{ name: 'edit_document', args: { id: 'p1', set: { summary: 'By the agent' } } }] })]
  const d = await run('notifier', 'Add a summary to p1')
  assert.equal((await doc('drafts.p1')).summary, 'By the agent')
  assert.equal(d.steps.find((s: { name: string }) => s.name === 'edit_document').status, 'ok')
  const acts = await activity()
  assert.match(acts, /ai\.agent\.acted/)
  assert.match(acts, /"tool":"edit_document"/)
  assert.match(acts, /"target":\{"id":"p1","type":"post"/)
  await agent('careful', { autonomy: 'approve', trust: { edit_document: 'propose' } })
  fake.script = [() => ({ calls: [{ name: 'edit_document', args: { id: 'p2', set: { summary: 'x' } } }] })]
  const d2 = await run('careful', 'Edit p2')
  assert.match(JSON.stringify(d2.steps), /Not run: proposals only/)
  assert.equal((await doc('drafts.p2')).summary, undefined)
  // Validation and permissions.
  assert.equal((await call('PUT', `${A}/careful`, { body: { trust: { edit_document: 'always' } } })).json.error.code, 'invalid_ai_agent')
  assert.equal((await call('PUT', `${A}/careful`, { body: { trust: { 'Bad Name': 'silent' } } })).status, 400)
  assert.equal((await call('PUT', `${A}/careful`, { body: { trust: { edit_document: 'silent' } }, ...as(editor) })).status, 403, 'only project admins change trust')
  const ok = await call('PUT', `${A}/careful`, { body: { trust: { edit_document: 'silent' }, quietHours: { from: '22:00', to: '06:00', timezone: 'Europe/Bratislava' } } })
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual(ok.json.agent.trust, { edit_document: 'silent' })
  assert.equal(ok.json.agent.quietHours.to, '06:00')
  assert.equal((await call('PUT', `${A}/careful`, { body: { quietHours: { from: '25:00', to: '06:00' } } })).status, 400)
  assert.equal((await call('PUT', `${A}/careful`, { body: { quietHours: { from: '22:00', to: '06:00', timezone: 'Mars/Base' } } })).status, 400)
})

test('escalation: the run asks a person, waits, records ai.agent.escalated and gets the answer back', async () => {
  await agent('asker', { autonomy: 'approve' })
  fake.script = [
    () => ({ calls: [{ name: 'escalate_to_person', args: { question: 'Formal or casual tone?', reason: 'The brief does not say' } }] }),
    (req) => ({ text: `Answer seen: ${JSON.stringify(req.messages.at(-1))}` }),
  ]
  const r = await call('POST', R, { body: { agent: 'asker', task: 'Write a greeting' }, ...as(editor) })
  const id = r.json.run.id
  await runner.runToEnd(id)
  const d = (await call('GET', `${R}/${id}`, as(editor))).json
  assert.equal(d.run.status, 'waiting')
  const apr = d.approvals[0]
  assert.equal(apr.reason, 'escalation')
  assert.equal(apr.tool, 'escalate_to_person')
  const acts = await activity()
  assert.match(acts, /ai\.agent\.escalated/)
  assert.match(acts, new RegExp(`"userId":"${editor.json.user.id}"`), 'it asks the run\'s starter')
  // The answer is the decision's comment.
  const dec = await call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [`aicall:${apr.id}`], decision: 'approve', comment: 'Casual, please' }, ...as(editor) })
  assert.equal(dec.json.results?.[0]?.ok, true, dec.text)
  await runner.runToEnd(id)
  const end = (await call('GET', `${R}/${id}`, as(editor))).json
  assert.equal(end.run.status, 'succeeded')
  assert.match(end.run.result.answer, /Casual, please/)
  // A bad question is an error the model reads; an agent token cannot call it outside a run.
  fake.script = [() => ({ calls: [{ name: 'escalate_to_person', args: { question: '' } }] })]
  const bad = await run('asker', 'Ask nothing')
  assert.match(JSON.stringify(bad.steps), /question must be a text/)
})

test('quiet hours: inside them an automatic run waits for their end; outside or by hand it starts at once', () => {
  const at = Date.parse('2026-12-14T23:30:00Z')
  const q = { from: '22:00', to: '06:00', timezone: 'UTC' }
  assert.equal(inQuietHours(q, at), true)
  assert.equal(inQuietHours(q, Date.parse('2026-12-14T12:00:00Z')), false)
  assert.equal(quietUntil(q, at), '2026-12-15T06:00:00.000Z')
  assert.equal(quietUntil({ from: '09:00', to: '17:00', timezone: 'Europe/Bratislava' }, Date.parse('2026-12-14T10:00:00Z')), '2026-12-14T16:00:00.000Z')
  assert.equal(quietUntil(null, at), null)
})

test('goal modes: propose starts the fixes after an automatic check, once at a time; issues_found is recorded; denials', async () => {
  const ag = await agent('fixer', { autonomy: 'approve' })
  const G = `${A}/fixer/goals`
  // A member without AI cannot set a mode that starts runs; mode dry_run is fine for admins.
  const g = (await call('POST', G, { body: { title: 'Every post has a summary', check: { kind: 'query', types: ['post'], filter: '!defined(summary)' }, enabled: true, schedule: { everyMinutes: 60 }, mode: 'propose' } })).json.goal
  assert.equal(g.mode, 'propose')
  assert.equal((await call('POST', G, { body: { title: 'x', check: { kind: 'validation' }, mode: 'always' } })).status, 400)
  assert.equal((await call('POST', G, { body: { title: 'x', check: { kind: 'validation' }, events: ['form.submitted', 'goal.issues_found'] } })).status, 201, 'the new events are accepted')
  assert.equal((await call('PUT', `${G}/${g.id}`, { body: { mode: 'act' } }, )).status, 200)
  assert.equal((await call('PUT', `${G}/${g.id}`, { body: { mode: 'propose' }, ...as(editor) })).status, 403, 'goals are for project admins')
  const st = new GoalStore(app.admin.db)
  await call('PUT', `${G}/${g.id}`, { body: { mode: 'propose' } })
  const next = Date.parse(st.get(pid, g.id)!.nextCheckAt!)
  const reports = goalTick(app, next + 1)
  assert.equal(reports.length, 1)
  const rep = st.report(pid, reports[0].id)!
  assert.ok(rep.fixRunId, JSON.stringify(rep.data.autoFix))
  const fixRun = runner.runs.get(rep.fixRunId!)!
  assert.equal(fixRun.autonomy, 'suggest')
  assert.equal(fixRun.trigger, 'schedule')
  assert.deepEqual(fixRun.origin, { kind: 'goal', goalId: g.id, reportId: rep.id, mode: 'propose' })
  assert.match(await activity(), /ai\.goal\.issues_found/)
  // The next check while that run is active does not start another.
  const again = goalTick(app, next + GOALS.minGapMs * 8)
  assert.equal(st.report(pid, again[0].id)!.fixRunId, null)
  assert.equal(st.report(pid, again[0].id)!.data.autoFix?.code, 'ai_goal_fix_active')
  await runner.runToEnd(fixRun.id)
  void ag
})

test('quiet hours on an agent: an automation\'s run waits with a note; a person\'s run starts at once', async () => {
  const h0 = new Date().getUTCHours()
  const hh = (n: number) => String((n + 24) % 24).padStart(2, '0') + ':00'
  await agent('sleeper', { autonomy: 'approve', quietHours: { from: hh(h0 - 1), to: hh(h0 + 2), timezone: 'UTC' } })
  const acc = refAccess(app, { kind: 'user', id: editor.json.user.id }, pid)!
  const auto = runner.startRun(acc, { agent: 'sleeper', task: 'Nightly check', trigger: 'automation' })
  const steps = (await call('GET', `${R}/${auto.id}`, as(editor))).json.steps
  assert.equal(steps[0]?.name, 'quiet_hours', JSON.stringify(steps))
  assert.ok(runner.runs.get(auto.id)!.dueAt, 'it is due at the end of the quiet hours')
  const byHand = await call('POST', R, { body: { agent: 'sleeper', task: 'Now' }, ...as(editor) })
  assert.equal((await call('GET', `${R}/${byHand.json.run.id}`, as(editor))).json.steps.length, 0)
  await runner.runToEnd(byHand.json.run.id)
})

test('suggestion rules: apply writes a proposed edit into the draft, hide drops it; only admins set them', async () => {
  const AI = `/v1/projects/${pid}/ai`
  assert.equal((await call('PATCH', AI, { body: { suggestions: [{ type: 'post', field: 'title', mode: 'apply' }] }, ...as(editor) })).status, 403)
  assert.equal((await call('PATCH', AI, { body: { suggestions: [{ type: 'nope', field: 'title', mode: 'apply' }] } })).status, 400)
  assert.equal((await call('PATCH', AI, { body: { suggestions: [{ type: 'post', field: 'title', mode: 'apply' }, { type: '*', field: 'summary', mode: 'hide' }] } })).status, 200)
  await agent('suggester', { autonomy: 'suggest', requireApproval: [] })
  fake.script = [() => ({ calls: [
    { name: 'propose_edit', args: { documentId: 'p2', set: { title: 'Applied title' }, summary: 'Better title' } },
    { name: 'propose_edit', args: { documentId: 'p2', set: { summary: 'Hidden' }, summary: 'A summary' } },
  ] })]
  const d = await run('suggester', 'Improve p2')
  const now = await doc('drafts.p2')
  assert.equal(now.title, 'Applied title', 'apply wrote it')
  assert.notEqual(now.summary, 'Hidden')
  assert.equal(d.run.result.proposals.length, 0, 'nothing waits in Tasks')
  assert.ok(d.writes.some((w: { documentId: string }) => w.documentId === 'drafts.p2'), 'the run can revert what it applied')
  await call('PATCH', AI, { body: { suggestions: [] } })
})

test('TES-844: a suggestion rule names the custom agent it is for ("*" every one); other agents\' proposals wait', async () => {
  const AI = `/v1/projects/${pid}/ai`
  await agent('scoped-a', { autonomy: 'suggest', requireApproval: [] })
  await agent('scoped-b', { autonomy: 'suggest', requireApproval: [] })
  const bad = await call('PATCH', AI, { body: { suggestions: [{ type: 'post', field: 'title', mode: 'apply', agent: 'assistant' }] } })
  assert.equal(bad.status, 400, 'only a custom agent or "*"')
  assert.match(bad.json.error.hint ?? '', /scoped-a/)
  const set = await call('PATCH', AI, { body: { suggestions: [{ type: 'post', field: 'title', mode: 'apply', agent: 'scoped-a' }] } })
  assert.equal(set.status, 200, set.text)
  const read = (await call('GET', AI)).json
  const rules = (read.settings ?? read).suggestions
  assert.deepEqual(rules, [{ type: 'post', field: 'title', mode: 'apply', agent: 'scoped-a' }])
  // An unscoped rule reads back for every custom agent.
  await call('PATCH', AI, { body: { suggestions: [{ type: 'post', field: 'title', mode: 'show' }, { type: 'post', field: 'title', mode: 'apply', agent: 'scoped-a' }] } })
  const both = (await call('GET', AI)).json
  assert.deepEqual((both.settings ?? both).suggestions.map((r: { agent: string }) => r.agent), ['*', 'scoped-a'])
  fake.script = [() => ({ calls: [{ name: 'propose_edit', args: { documentId: 'p2', set: { title: 'From A' }, summary: 'A' } }] })]
  const a = await run('scoped-a', 'Improve p2')
  assert.equal(a.run.result.proposals.length, 0, 'applied for scoped-a')
  assert.equal((await doc('drafts.p2')).title, 'From A')
  fake.script = [() => ({ calls: [{ name: 'propose_edit', args: { documentId: 'p2', set: { title: 'From B' }, summary: 'B' } }] })]
  const b = await run('scoped-b', 'Improve p2')
  assert.equal(b.run.result.proposals.length, 1, 'the "*" rule shows it: a proposal waits for scoped-b')
  assert.equal((await doc('drafts.p2')).title, 'From A')
  await call('PATCH', AI, { body: { suggestions: [] } })
})

test('TES-844: trust that a wider ask-first entry overrides is refused with ai_trust_overridden', async () => {
  const r = await call('POST', A, { body: { enabled: true, name: 'overridden', slug: 'overridden', role: 'editor', autonomy: 'auto', requireApproval: ['content'], trust: { edit_document: 'silent' } } })
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.code, 'ai_trust_overridden')
  assert.equal(r.json.error.details.field, 'trust.edit_document')
  assert.equal(r.json.error.details.requireApproval, 'content')
  assert.ok(r.json.error.hint)
  // The same trust without the wider ask-first entry is fine; adding it later is refused too.
  await agent('overridden', { autonomy: 'auto', requireApproval: [], trust: { edit_document: 'silent' } })
  const later = await call('PUT', `${A}/overridden`, { body: { requireApproval: ['content.write'] } })
  assert.equal(later.status, 409, later.text)
  assert.equal(later.json.error.code, 'ai_trust_overridden')
  // A suggest agent's "propose" under an ask-first entry is not a conflict (it only proposes either way).
  assert.equal((await call('PUT', `${A}/overridden`, { body: { autonomy: 'suggest', requireApproval: ['content'], trust: { edit_document: 'propose' } } })).status, 200)
})
