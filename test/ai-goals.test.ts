// TES-773: standing goals of custom AI agents, dry run only (src/ai/goals/). Fake providers only, no model calls.
// Covers: CRUD with the field checks and the limit, the denials (an editor, an agent's own credential, a built-in agent,
// the agents module off), each check kind (query, validation, references, translations) with the agent's access, a
// check never writing content, the rate limit of checks on demand, events and schedules through the worker pass (the
// gap, skipping while the agent is off), the fixes as a run at autonomy suggest whose changes are proposals in Tasks,
// and the MCP tools (annotations, the agent path, the floor for an agent's own run).
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import { GOALS, goalTick } from '../src/ai/goals/service.ts'
import { GoalStore } from '../src/ai/goals/store.ts'
import { proposalStore } from '../src/ai/proposals.ts'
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
    if (r.text) yield { type: 'text', text: r.text }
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
const A = `/v1/projects/${pid}/ai/agents`
const G = `${A}/fixer/goals`
let editor: Awaited<ReturnType<typeof h.member>>
const as = (who: { cookie: string; csrf: string }) => ({ cookie: who.cookie, csrf: who.csrf })
const mcp = (token: string, name: string, args: Record<string, unknown>, toolsets = 'ai') => call('POST', `/mcp?toolsets=${toolsets}`, { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
const mutate = (mutations: unknown[]) => call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations } })
const DESCRIPTION = { title: 'Every product has a description', check: { kind: 'query', types: ['product'], filter: '!defined(description)' }, fix: 'Write a two-sentence description from the product name.' }

before(async () => {
  GOALS.manualGapMs = 0
  const schema = { types: [
    { name: 'product', type: 'document', fields: [{ name: 'title', type: 'string', validation: [{ required: true }] }, { name: 'description', type: 'text' }, { name: 'related', type: 'reference', to: [{ type: 'product' }] }] },
    { name: 'article', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'memo', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  ] }
  const dep = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })
  assert.equal(dep.status, 200, dep.text)
  const r = await mutate([
    { createOrReplace: { _id: 'p1', _type: 'product', title: 'Lamp', description: 'A lamp.' } },
    { createOrReplace: { _id: 'p2', _type: 'product', title: 'Chair' } },
    { createOrReplace: { _id: 'drafts.p3', _type: 'product', title: 'Desk', related: { _type: 'reference', _ref: 'gone', _weak: false } } },
    { createOrReplace: { _id: 'm1', _type: 'memo', title: 'Private memo' } },
  ])
  assert.equal(r.status, 200, r.text)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  editor = await h.member('editor@goals.test', 'editor')
  const a = await call('POST', A, { body: { name: 'Fixer', slug: 'fixer', role: 'contributor', enabled: true, instructions: 'Fix product copy.', scope: { types: { read: ['product', 'article'] } } } })
  assert.equal(a.status, 201, a.text)
})

test('create, read, change and delete a goal: dry run, off by default, field checks, the limit', async () => {
  const dry = await call('POST', `${G}?dryRun=true`, { body: DESCRIPTION })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal((await call('GET', G)).json.goals.length, 0, 'a dry run saves nothing')
  const c = await call('POST', G, { body: DESCRIPTION })
  assert.equal(c.status, 201, c.text)
  const g = c.json.goal
  assert.match(g.id, /^goal_/)
  assert.deepEqual([g.enabled, g.mode, g.events, g.schedule, g.nextCheckAt, g.lastReport], [false, 'dry_run', [], null, null, null])
  assert.deepEqual(g.agent.slug, 'fixer')
  // Field checks, with the field named and a hint.
  const bad = async (body: Record<string, unknown>, code: string, field?: string) => {
    const r = await call('POST', G, { body: { ...DESCRIPTION, ...body } })
    assert.equal(r.json.error?.code, code, r.text)
    if (field) assert.equal(r.json.error.details.field, field)
    assert.ok(r.json.error.hint, 'a hint')
  }
  await bad({ title: '' }, 'invalid_ai_goal', 'title')
  await bad({ check: { kind: 'query', filter: '!defined(' } }, 'invalid_ai_goal', 'check.filter')
  await bad({ check: { kind: 'magic' } }, 'invalid_ai_goal', 'check.kind')
  await bad({ check: { kind: 'query', filter: 'true', types: ['nope'] } }, 'invalid_ai_goal', 'check.types')
  await bad({ check: { kind: 'translations', types: ['product'] } }, 'invalid_ai_goal', 'check.types')
  await bad({ schedule: { everyMinutes: 5 } }, 'invalid_ai_goal', 'schedule.everyMinutes')
  await bad({ schedule: { cron: 'every day' } }, 'invalid_cron')
  await bad({ schedule: { cron: '0 7 * * *', timezone: 'Mars/Base' } }, 'invalid_timezone')
  await bad({ events: ['document.deleted'] }, 'invalid_ai_goal', 'events')
  await bad({ dataset: 'nope' }, 'invalid_ai_goal', 'dataset')
  await bad({ colour: 'red' }, 'invalid_ai_goal', 'colour')
  // Change: on with a schedule sets the next check; the dry run changes nothing.
  const u = await call('PUT', `${G}/${g.id}`, { body: { enabled: true, schedule: { everyMinutes: 60 }, dryRun: true } })
  assert.equal(u.status, 200, u.text)
  assert.deepEqual(u.json.changed, ['schedule', 'enabled'])
  assert.equal((await call('GET', `${G}/${g.id}`)).json.goal.enabled, false)
  const u2 = await call('PUT', `${G}/${g.id}`, { body: { enabled: true, schedule: { everyMinutes: 60 } } })
  const at = Date.parse(u2.json.goal.nextCheckAt)
  assert.ok(at > Date.now() + GOALS.minGapMs - 1000 && at <= Date.now() + 60 * 60_000 + GOALS.minGapMs + 1000, 'the next full hour, at least the gap away')
  await call('PUT', `${G}/${g.id}`, { body: { enabled: false, schedule: null } })
  // The limit.
  const max = GOALS.perAgent
  GOALS.perAgent = 1
  try { const r = await call('POST', G, { body: DESCRIPTION }); assert.equal(r.json.error.code, 'ai_goal_limit') } finally { GOALS.perAgent = max }
  // Delete: dry run first.
  const extra = (await call('POST', G, { body: { ...DESCRIPTION, title: 'To delete' } })).json.goal
  const dd = await call('DELETE', `${G}/${extra.id}?dryRun=true`)
  assert.equal(dd.json.dryRun, true)
  assert.equal((await call('DELETE', `${G}/${extra.id}`)).json.deleted, true)
  assert.equal((await call('GET', `${G}/${extra.id}`)).json.error.code, 'ai_goal_not_found')
  const acts = JSON.stringify((await call('GET', `/v1/projects/${pid}/activity?pageSize=100`)).json)
  for (const a of ['ai.goal_created', 'ai.goal_updated', 'ai.goal_deleted']) assert.match(acts, new RegExp(a.replace('.', '\\.')))
})

test('denials: an editor, an agent\'s own credential, a built-in agent, the module off', async () => {
  const g = (await call('GET', G)).json.goals[0]
  assert.equal((await call('GET', G, as(editor))).status, 403)
  assert.equal((await call('POST', G, { body: DESCRIPTION, ...as(editor) })).status, 403)
  assert.equal((await call('POST', `${G}/${g.id}/check`, as(editor))).status, 403)
  assert.equal((await call('POST', `${G}/${g.id}/fix`, { body: {}, ...as(editor) })).status, 403)
  assert.equal((await call('GET', G, { anonymous: true })).status, 401)
  // An agent's own credential never sets goals, even with admin.
  const { createGoal } = await import('../src/ai/goals/service.ts')
  const { getAgent } = await import('../src/ai/agents.ts')
  const agent = getAgent(app, pid, 'fixer')
  const cred = app.admin.tokens(pid).find((t) => t.agentId === agent.id)!
  const acc = app.identity.access({ kind: 'token', token: cred }, pid)
  assert.throws(() => createGoal(app, { ...acc, perms: new Set([...acc.perms, 'admin']) } as never, agent, DESCRIPTION), (e: any) => e.code === 'self_modification')
  assert.equal((await call('POST', `${A}/assistant/goals`, { body: DESCRIPTION })).json.error.code, 'ai_agent_not_runnable')
  assert.equal((await call('GET', `${A}/nobody/goals`)).json.error.code, 'ai_agent_not_found')
  app.admin.updateProject(pid, { settings: { modules: { agents: false } } } as never)
  try {
    assert.equal((await call('GET', G)).json.error.code, 'module_disabled')
    assert.equal((await call('POST', `${G}/${g.id}/check`)).json.error.code, 'module_disabled')
  } finally { app.admin.updateProject(pid, { settings: { modules: { agents: true } } } as never) }
})

test('a check on demand: the documents that miss the goal with the agent\'s access, the plan and the estimate, no writes', async () => {
  const g = (await call('GET', G)).json.goals[0]
  const before = JSON.stringify((await call('GET', `/p/${pid}/v1/data/query/production?query=*[_type=="product"]|order(_id)`)).json.result)
  const r = await call('POST', `${G}/${g.id}/check`)
  assert.equal(r.status, 201, r.text)
  const rep = r.json.report
  assert.match(rep.id, /^grep_/)
  assert.deepEqual([rep.trigger, rep.status, rep.examined, rep.missing], ['manual', 'ok', 3, 2])
  assert.deepEqual(rep.documents.map((d: any) => `${d.id}:${d.title}`), ['p2:Chair', 'p3:Desk'])
  assert.equal(rep.plan.autonomy, 'suggest')
  assert.equal(rep.plan.canFix, true)
  assert.equal(rep.plan.documents, 2)
  assert.match(rep.plan.task, /Every product has a description/)
  assert.match(rep.plan.summary, /proposal/)
  assert.equal(rep.estimate.priced, false, 'the fake model has no price')
  assert.equal(rep.estimate.capUsd, 0.5)
  assert.equal(JSON.stringify((await call('GET', `/p/${pid}/v1/data/query/production?query=*[_type=="product"]|order(_id)`)).json.result), before, 'nothing written')
  assert.equal(fake.chats.length, 0, 'no model call')
  const one = await call('GET', `${G}/${g.id}`)
  assert.equal(one.json.goal.lastReport.id, rep.id)
  assert.equal(one.json.goal.lastReport.sample.length, 2)
  assert.equal(one.json.reports[0].id, rep.id)
  const full = await call('GET', `${G}/${g.id}/reports/${rep.id}`)
  assert.equal(full.json.report.documents.length, 2)
  assert.equal((await call('GET', `${G}/${g.id}/reports/grep_nope`)).json.error.code, 'ai_goal_report_not_found')
  // A memo is outside the agent's read scope: a check over every type never names it.
  const all = (await call('POST', G, { body: { title: 'Everything has a title', check: { kind: 'query', filter: 'title == "Private memo"' } } })).json.goal
  const r2 = await call('POST', `${G}/${all.id}/check`)
  assert.equal(r2.json.report.missing, 0, r2.text)
  // The rate limit of checks on demand.
  GOALS.manualGapMs = 60_000
  try { assert.equal((await call('POST', `${G}/${all.id}/check`)).json.error.code, 'ai_goal_check_rate_limited') } finally { GOALS.manualGapMs = 0 }
  await call('DELETE', `${G}/${all.id}`)
})

test('the other checks: validation, references, translations; a failing filter is a report with an error', async () => {
  const mk = async (title: string, check: Record<string, unknown>) => (await call('POST', G, { body: { title, check } })).json.goal
  const v = await mk('Products are valid', { kind: 'validation', types: ['product'] })
  await mutate([{ createOrReplace: { _id: 'drafts.p4', _type: 'product', description: 'No title yet' } }])
  const rv = (await call('POST', `${G}/${v.id}/check`)).json.report
  assert.ok(rv.documents.some((d: any) => d.id === 'p4' && /title/i.test(d.why ?? '')), JSON.stringify(rv))
  const ref = await mk('No broken links', { kind: 'references' })
  const rr = (await call('POST', `${G}/${ref.id}/check`)).json.report
  assert.deepEqual(rr.documents.map((d: any) => d.id), ['p3'])
  assert.match(rr.documents[0].why, /gone/)
  const tr = await mk('Translations follow the source', { kind: 'translations', types: ['article'] })
  const rt = (await call('POST', `${G}/${tr.id}/check`)).json.report
  assert.equal(rt.status, 'ok', JSON.stringify(rt))
  const broken = await mk('Broken', { kind: 'query', filter: 'count(*[_type == "product"]) > -1 && nosuchfn(title)' })
  const rb = (await call('POST', `${G}/${broken.id}/check`)).json.report
  assert.equal(rb.status, 'error')
  assert.ok(rb.error.code)
  for (const x of [v, ref, tr, broken]) await call('DELETE', `${G}/${x.id}`)
  await mutate([{ delete: { id: 'drafts.p4' } }])
})

test('events and schedules: the worker checks due goals once per gap, and skips while the agent is off', async () => {
  const g = (await call('GET', G)).json.goals[0]
  const st = new GoalStore(app.admin.db)
  await call('PUT', `${G}/${g.id}`, { body: { enabled: true, events: ['document.published'] } })
  // Another type does not mark it; a product does.
  await mutate([{ createOrReplace: { _id: 'm2', _type: 'memo', title: 'x' } }])
  assert.equal(st.get(pid, g.id)!.pendingSince, null)
  await mutate([{ createOrReplace: { _id: 'p5', _type: 'product', title: 'Stool' } }])
  assert.ok(st.get(pid, g.id)!.pendingSince, 'a published product marks it')
  // Checked a moment ago (on demand): the gap holds it.
  assert.equal(goalTick(app).length, 0)
  const later = Date.now() + GOALS.minGapMs + 1000
  const out = goalTick(app, later)
  assert.equal(out.length, 1)
  assert.deepEqual([out[0].trigger, out[0].missing], ['event', 3])
  assert.equal(goalTick(app, later).length, 0, 'once per event')
  // A new asset marks a goal that listens for uploads.
  await call('PUT', `${G}/${g.id}`, { body: { events: ['asset.uploaded'] } })
  const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  await mutate([{ createOrReplace: { _id: 'p6', _type: 'product', title: 'Shelf' } }])
  assert.equal(st.get(pid, g.id)!.pendingSince, null, 'a goal that listens only for uploads ignores a publish')
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=shelf.png`, { raw: png, headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, up.text)
  assert.ok(st.get(pid, g.id)!.pendingSince, 'an upload marks it')
  assert.deepEqual(goalTick(app, later + GOALS.minGapMs + 1000).map((r) => r.trigger), ['event'])
  // A schedule: due after an hour.
  await call('PUT', `${G}/${g.id}`, { body: { schedule: { everyMinutes: 60 }, events: [] } })
  const next = Date.parse(st.get(pid, g.id)!.nextCheckAt!)
  const s = goalTick(app, next + 1)
  assert.deepEqual(s.map((r) => r.trigger), ['schedule'])
  assert.ok(Date.parse(st.get(pid, g.id)!.nextCheckAt!) > next, 'the next time moved on')
  // The agent off: a due check is skipped (no report) and moves on.
  await call('PUT', `${A}/fixer`, { body: { enabled: false } })
  const n2 = Date.parse(st.get(pid, g.id)!.nextCheckAt!)
  assert.equal(goalTick(app, n2 + 1).length, 0)
  assert.ok(Date.parse(st.get(pid, g.id)!.nextCheckAt!) > n2)
  await call('PUT', `${A}/fixer`, { body: { enabled: true } })
  // A goal that is off is never checked by the worker.
  await call('PUT', `${G}/${g.id}`, { body: { enabled: false } })
  assert.equal(goalTick(app, n2 + 10 * 3600_000).length, 0)
})

test('the fixes run as proposals: autonomy suggest, the report\'s documents, nothing written; once per report', async () => {
  const g = (await call('GET', G)).json.goals[0]
  const rep = (await call('POST', `${G}/${g.id}/check`)).json.report
  assert.equal(rep.missing, 4, 'p2, p3, p5 and p6')
  // Only documents of the report.
  assert.equal((await call('POST', `${G}/${g.id}/fix`, { body: { documents: ['p1'] } })).json.error.code, 'ai_goal_document_not_in_report')
  fake.script = [
    () => ({ calls: [{ name: 'edit_document', args: { id: 'p2', set: { description: 'Direct write' } } }] }),
    () => ({ calls: [{ name: 'propose_edit', args: { documentId: 'p2', set: { description: 'A sturdy chair.' }, summary: 'Add a description' } }] }),
    () => ({ text: 'Proposed a description for the chair.' }),
  ]
  const f = await call('POST', `${G}/${g.id}/fix`, { body: { documents: ['p2'] } })
  assert.equal(f.status, 202, f.text)
  assert.equal(f.json.run.autonomy, 'suggest')
  assert.deepEqual(f.json.run.documents, ['p2'])
  assert.equal(f.json.report.fixRunId, f.json.run.id)
  const run = await agentRunner(app).runToEnd(f.json.run.id)
  assert.equal(run!.status, 'succeeded', JSON.stringify(run))
  assert.deepEqual((await call('GET', `${G}/${g.id}`)).json.goal.lastReport.fixRun, { id: run!.id, status: 'succeeded', stopped: null }, 'TES-932: the report says how its fixes ended')
  const steps = (await call('GET', `/v1/projects/${pid}/ai/runs/${run!.id}`)).json.steps
  assert.match(JSON.stringify(steps.find((x: any) => x.name === 'edit_document')), /proposals only/, 'a direct write is refused at suggest')
  const doc = (await call('GET', `/p/${pid}/v1/data/doc/production/p2`)).json
  assert.equal(JSON.stringify(doc).includes('sturdy'), false, 'nothing written')
  assert.equal(JSON.stringify(doc).includes('Direct write'), false)
  const ids = agentRunner(app).runs.state<{ proposals: string[] }>(run!.id)!.proposals
  assert.equal(ids.length, 1)
  const props = ids.map((x) => proposalStore(app.admin.db).get(x)!)
  assert.deepEqual([props[0].documentId, props[0].runId], ['p2', run!.id])
  const tasks = (await call('GET', `/v1/projects/${pid}/tasks?kind=ai_proposal`)).json
  assert.match(JSON.stringify(tasks), new RegExp(`aiprop:${props[0].id}`))
  // Once per report; a newer report can run again.
  assert.equal((await call('POST', `${G}/${g.id}/fix`, { body: { report: rep.id } })).json.error.code, 'ai_goal_fix_started')
  const acts = JSON.stringify((await call('GET', `/v1/projects/${pid}/activity?pageSize=100`)).json)
  assert.match(acts, /ai\.goal_fix_started/)
  // Nothing to fix.
  const ok = (await call('POST', G, { body: { title: 'Lamp has a description', check: { kind: 'query', filter: '_id == "p1" && !defined(description)' } } })).json.goal
  assert.equal((await call('POST', `${G}/${ok.id}/fix`, { body: {} })).json.error.code, 'ai_goal_not_checked')
  await call('POST', `${G}/${ok.id}/check`)
  assert.equal((await call('POST', `${G}/${ok.id}/fix`, { body: {} })).json.error.code, 'ai_goal_nothing_to_fix')
  await call('DELETE', `${G}/${ok.id}`)
})

test('MCP: the goal tools are annotated, reach the routes, and stay admin-only; changing goals is Studio only', async () => {
  const admin = await h.token(['admin', 'content:read', 'content:write', 'ai:use'])
  const list = await call('POST', '/mcp?toolsets=ai', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const tools = new Map<string, any>(list.json.result.tools.map((t: any) => [t.name, t]))
  for (const [name, ro, destructive] of [['list_ai_goals', true, false], ['check_ai_goal', false, false], ['run_ai_goal_fixes', false, false]] as const) {
    const t = tools.get(name)
    assert.ok(t, name)
    assert.equal(t.annotations.readOnlyHint, ro, name)
    assert.equal(t.annotations.destructiveHint, destructive, name)
    assert.equal(typeof t.annotations.idempotentHint, 'boolean', name)
  }
  // TES-856: goals are changed in the Studio: upsert_ai_goal and delete_ai_goal are not tools, the routes refuse agents.
  for (const gone of ['upsert_ai_goal', 'delete_ai_goal']) {
    assert.ok(!tools.has(gone), `${gone} is not offered`)
    assert.equal((await mcp(admin, gone, { agent: 'fixer', ...DESCRIPTION, title: 'Over MCP', dryRun: true })).json.error?.data?.code, 'unknown_tool')
  }
  const up = await call('POST', G, { token: admin, body: { ...DESCRIPTION, title: 'Over the API', dryRun: true } })
  assert.equal(up.status, 403, up.text)
  assert.equal(up.json.error.code, 'studio_only')
  assert.match(up.json.error.details.url, /\/settings\/ai\/agents$/)
  assert.ok((await call('POST', G, { body: { ...DESCRIPTION, title: 'In the Studio', dryRun: true } })).status < 300, 'a person changes goals')
  const g = (await call('GET', G)).json.goals[0]
  const ch = await mcp(admin, 'check_ai_goal', { agent: 'fixer', goal: g.id })
  assert.ok(!ch.json.result.isError, ch.text)
  assert.match(ch.text, /grep_/)
  const read = await mcp(admin, 'list_ai_goals', { agent: 'fixer', goal: g.id })
  assert.ok(!read.json.result.isError, read.text)
  const editorTok = await h.token(['content:read', 'content:write', 'ai:use'])
  const denied = await mcp(editorTok, 'check_ai_goal', { agent: 'fixer', goal: g.id })
  assert.ok(denied.json.result?.isError || denied.json.error, denied.text)
})
