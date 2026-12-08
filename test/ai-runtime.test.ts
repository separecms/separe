// TES-551 (M1): the agent runtime. An assistant turn is a run (ai_runs) with durable steps (ai_run_steps) and the AI log
// calls linked to them; runs are read by their starter or a project admin; a run whose process died is marked failed.
// Proposals live in one store (ai_proposals): an AI action's dry run survives a restart, and a step's idempotency key
// returns the proposal it made. The autonomy floor holds at every level. The provider adapters (Anthropic segments and
// cache breakpoints, OpenAI-compatible prompt_cache_key) and structured truncation of tool results. Fake providers only.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { AgentActions } from '../src/agent/actions.ts'
import { assistant } from '../src/ai/assistant/service.ts'
import { proposalStore } from '../src/ai/proposals.ts'
import { RunStore } from '../src/ai/runtime/store.ts'
import { shapeResult } from '../src/ai/runtime/truncate.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { decideCall, floorReason, AUTONOMY_LEVELS, DEFAULT_AUTONOMY, type RuntimeToolFacts } from '../src/ai/autonomy.ts'
import { anthropicChatBody, openAiChatBody, systemString, type ChatEvent, type ChatRequest, type LlmProvider, type LlmRequest } from '../src/ai/provider.ts'
import { listAiCalls } from '../src/ai/log.ts'

class Fake implements LlmProvider {
  name = 'fake'
  model = 'fake-1'
  chats: ChatRequest[] = []
  script: ((req: ChatRequest) => { text?: string; calls?: { name: string; args: Record<string, unknown> }[] })[] = []
  async complete(req: LlmRequest) {
    const props = (req.jsonSchema as { properties?: Record<string, unknown> }).properties ?? {}
    return { output: Object.fromEntries(Object.keys(props).map((k) => [k, `AI ${k}`])), usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake-1' }
  }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.chats.push(req)
    const n = this.chats.length
    const r: { text?: string; calls?: { name: string; args: Record<string, unknown> }[] } = (this.script.shift() ?? (() => ({ text: 'Done.' })))(req)
    if (r.text) yield { type: 'text', text: r.text }
    const toolCalls = (r.calls ?? []).map((c, i) => ({ id: `c${n}_${i}`, name: c.name, arguments: c.args }))
    yield { type: 'done', result: { stopReason: toolCalls.length ? 'tool_use' : 'end', model: 'fake-1', provider: 'fake', message: { role: 'assistant', content: r.text ?? '', ...(toolCalls.length ? { toolCalls } : {}) },
      usage: { inputTokens: 10, outputTokens: 2, cachedInputTokens: 4 }, raw: { stopReason: 'x', usage: {} } } }
  }
}
const fake = new Fake()
const h = await securityHarness()
const { app, call, pid } = h
agents(app).setProvider(fake)
after(() => { agents(app).resetProvider(); h.cleanup() })
let editor: Awaited<ReturnType<typeof h.member>>, other: Awaited<ReturnType<typeof h.member>>
const ask = (body: Record<string, unknown>, who: { cookie: string; csrf: string }) => call('POST', `/p/${pid}/v1/ai/assistant/production`, { body, cookie: who.cookie, csrf: who.csrf })

before(async () => {
  const schema = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'p1', _type: 'post', title: 'Hello' } }] } })).status, 200)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true })
  editor = await h.member('editor@run.test', 'editor')
  other = await h.member('other@run.test', 'editor')
})

test('a turn is a run of the assistant agent: model and tool steps saved in order, AI log calls linked, the thread\'s message knows its run', async () => {
  fake.script = [
    () => ({ text: 'Looking.', calls: [{ name: 'query', args: { query: '*[_type == "post"]{_id, title}' } }] }),
    () => ({ calls: [{ name: 'propose_edit', args: { documentId: 'p1', set: { title: 'Hello, world' }, summary: 'A friendlier title' } }] }),
    () => ({ text: 'I proposed a friendlier title.' }),
  ]
  const r = await ask({ message: 'Improve the title of p1' }, editor)
  assert.equal(r.status, 200, r.text)
  const done = JSON.parse(/event: done\ndata: (.*)/.exec(r.text)![1])
  assert.match(done.runId, /^run_/)
  // TES-551 (W-G2): the panel's one-line summary comes with the done event, counts only.
  assert.deepEqual({ ...done.runSummary, ms: typeof done.runSummary.ms }, { status: 'succeeded', modelCalls: 3, toolCalls: 2, failed: 0, ms: 'number' })
  const run = await call('GET', `/v1/projects/${pid}/ai/runs/${done.runId}`, editor)
  assert.equal(run.status, 200, run.text)
  assert.equal(run.json.run.status, 'succeeded')
  assert.equal(run.json.run.trigger, 'studio')
  assert.equal(run.json.run.autonomy, 'suggest')
  assert.ok(run.json.run.prefixVersion)
  assert.deepEqual(run.json.steps.map((s: any) => `${s.kind}:${s.status}`), ['model:ok', 'tool:ok', 'model:ok', 'tool:ok', 'model:ok'])
  assert.deepEqual(run.json.steps.map((s: any) => s.idempotencyKey), run.json.steps.map((s: any) => `${done.runId}:${s.seq}`))
  assert.ok(run.json.steps.filter((s: any) => s.kind === 'model').every((s: any) => s.callId))
  assert.ok(run.json.steps.find((s: any) => s.kind === 'tool' && s.name === 'query').resultChars > 0)
  assert.deepEqual([run.json.run.tokensIn, run.json.run.tokensOut, run.json.run.tokensCached], [30, 6, 12])
  const calls = listAiCalls(app, { projectId: pid, feature: 'assistant' }, { page: 1, pageSize: 50 }).calls.filter((c) => c.runId === done.runId)
  assert.equal(calls.length, 3)
  assert.ok(calls.every((c) => c.agentId && typeof c.stepSeq === 'number'))
  // The proposal: in the one store, with the run and the step that made it; its tag names the agent and the run.
  const msg = (await call('GET', `/p/${pid}/v1/ai/assistant/conversations/${JSON.parse(/event: conversation\ndata: (.*)/.exec(r.text)![1]).id}`, editor)).json.messages.at(-1)
  assert.equal(msg.runId, done.runId)
  assert.deepEqual(msg.runSummary, done.runSummary, 'a stored answer carries the same summary')
  const stored = proposalStore(app.admin.db).get(msg.proposals[0].id)!
  assert.deepEqual([stored.source, stored.runId, stored.owner, stored.idempotencyKey], ['conversation', done.runId, `user:${editor.user.id}`, `${done.runId}:4`])
  assert.equal(stored.tag.aiRunId, done.runId)
  assert.equal(stored.tag.agentName, 'Assistant')
  // A step's key returns the proposal it made: a resumed step never proposes twice.
  const again = proposalStore(app.admin.db).add({ source: 'conversation', projectId: pid, dataset: 'production', owner: stored.owner, documentId: 'p1', actions: [], tag: stored.tag, idempotencyKey: stored.idempotencyKey })
  assert.equal(again.id, stored.id)
  // The request: segments (stable ones marked), the history end and the newest tool result as cache hints.
  const req = fake.chats.at(-1)!
  assert.ok(Array.isArray(req.system) && req.system.every((s) => s.cache === 'stable'))
  assert.equal(req.cacheKey, pid)
  assert.equal((req.messages.at(-1) as any).cache, true, 'the newest tool result is a cache breakpoint')
  assert.deepEqual(req.tools!.map((t) => t.name), [...req.tools!.map((t) => t.name)].sort(), 'tools are sorted by name')
})

test('runs: the starter and project admins read them, other members do not; the list hides tasks; MCP list_ai_runs { id }', async () => {
  const mine = (await call('GET', `/v1/projects/${pid}/ai/runs`, editor)).json.runs
  assert.ok(mine.length >= 1 && mine.every((r: any) => r.task === undefined))
  assert.equal((await call('GET', `/v1/projects/${pid}/ai/runs`, other)).json.runs.length, 0)
  assert.equal((await call('GET', `/v1/projects/${pid}/ai/runs/${mine[0].id}`, other)).status, 404)
  assert.equal((await call('GET', `/v1/projects/${pid}/ai/runs/${mine[0].id}`)).status, 200, 'the owner of the project reads it (recorded)')
  assert.equal((await call('GET', `/v1/projects/${pid}/ai/runs?status=nope`)).status, 400)
  const tok = await h.token(['admin'])
  const r = await call('POST', '/mcp?toolsets=core', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_ai_runs', arguments: { id: mine[0].id } } } })
  assert.equal(r.json.result.isError, false, JSON.stringify(r.json))
  assert.ok(r.json.result.structuredContent.steps.length >= 3)
  const reader = await h.token(['content:read'])
  // TES-551 (M2): list_ai_runs (toolset ai.runs) lists the caller's own runs; only admins see the others'.
  const own = await call('POST', '/mcp?toolsets=core', { token: reader, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_ai_runs', arguments: {} } } })
  assert.equal(own.json.result?.isError, false, JSON.stringify(own.json))
  assert.equal(own.json.result.structuredContent.runs.length, 0, 'a reader sees none of the others\' runs')
  const hidden = await call('POST', '/mcp?toolsets=core', { token: reader, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_ai_runs', arguments: { id: mine[0].id } } } })
  assert.ok(hidden.json.error || hidden.json.result?.isError, 'and cannot read one')
})

test('a run whose process died (its lease ran out while running) is marked failed: interrupted', () => {
  const runs = new RunStore(app.admin.db)
  const r = runs.create({ projectId: pid, trigger: 'studio', starter: 'user:x', autonomy: 'suggest' })
  runs.startStep(r.id, 'model', 'fake-1')
  assert.equal(runs.sweepInterrupted(new Date(Date.now() + 11 * 60_000).toISOString()), 1)
  const after = runs.get(r.id)!
  assert.deepEqual([after.status, after.error?.code, runs.steps(r.id)[0].status], ['failed', 'interrupted', 'error'])
  assert.equal(runs.sweepInterrupted(), 0)
})

test('proposals are one store: an AI action\'s dry run is applied after a restart, once, by whoever previewed it', async () => {
  const dry = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'generate', documentId: 'p1', paths: ['title'], dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  const stored = proposalStore(app.admin.db).get(dry.json.proposalId)!
  assert.deepEqual([stored.source, stored.status], ['action', 'pending'])
  // A new AgentActions (a restarted process) applies it: nothing lived in memory.
  const restarted = new AgentActions(app, () => fake)
  const owner = app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never, pid)
  const ctx = { project: app.project(pid), ds: app.dataset(app.project(pid), 'production'), access: owner }
  const otherCtx = { ...ctx, access: app.identity.access({ kind: 'user', user: other.user } as never, pid) }
  assert.throws(() => restarted.apply(otherCtx, stored.id), (e: any) => e.code === 'proposal_not_found')
  const applied = restarted.apply(ctx, stored.id)
  assert.equal(applied.dryRun, false)
  assert.throws(() => restarted.apply(ctx, stored.id), (e: any) => e.code === 'proposal_decided')
  assert.equal(proposalStore(app.admin.db).get(stored.id)!.status, 'applied')
  // Expired: 410, and it reads as expired.
  const d2 = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { action: 'generate', documentId: 'p1', paths: ['title'], dryRun: true } })
  app.admin.db.prepare('UPDATE ai_proposals SET expires_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), d2.json.proposalId)
  const late = await call('POST', `/p/${pid}/v1/agent/action/production`, { body: { apply: d2.json.proposalId } })
  assert.equal(late.status, 410)
  assert.equal(late.json.error.code, 'proposal_expired')
})

test('autonomy: suggest, approve and auto; the fixed floor holds at every level, whatever the policy says', () => {
  assert.deepEqual([...AUTONOMY_LEVELS], ['suggest', 'approve', 'auto'])
  assert.equal(DEFAULT_AUTONOMY, 'approve')
  const read: RuntimeToolFacts = { name: 'query', group: 'content.read', annotations: { readOnlyHint: true } }
  const write: RuntimeToolFacts = { name: 'edit_document', group: 'content.write', annotations: { readOnlyHint: false } }
  const publish: RuntimeToolFacts = { name: 'publish', group: 'content.publish', annotations: { readOnlyHint: false } }
  const propose: RuntimeToolFacts = { name: 'propose_edit', group: 'content.write', annotations: { readOnlyHint: false }, proposes: true }
  const floor: RuntimeToolFacts[] = [
    { name: 'delete_document', group: 'content.publish', annotations: { readOnlyHint: false, destructiveHint: true } },
    { name: 'delete_assets', group: 'media', annotations: { readOnlyHint: false } },
    { name: 'create_token', group: 'admin.tokens', annotations: { readOnlyHint: false } },
    { name: 'invite_member', group: 'admin.members', annotations: { readOnlyHint: false } },
    { name: 'upsert_ai_agent', group: 'admin.agents', annotations: { readOnlyHint: false } },
    { name: 'restore_snapshot', group: 'ops.backups', annotations: { readOnlyHint: false } },
    { name: 'copy_dataset', group: 'admin.datasets', annotations: { readOnlyHint: false } },
    { name: 'update_settings', group: 'organizations', annotations: { readOnlyHint: false } },
    { name: 'update_instance', group: 'instance', annotations: { readOnlyHint: false } },
  ]
  const webhook: RuntimeToolFacts = { name: 'send_webhook', group: 'admin.integrations', annotations: { readOnlyHint: true }, egress: true }
  for (const level of AUTONOMY_LEVELS) {
    for (const t of floor) {
      const d = decideCall(level, t, { tainted: false }, [])
      assert.equal(d.kind, 'approval', `${level} ${t.name}`)
      assert.ok(d.kind === 'approval' && d.floor, `${level} ${t.name}: the floor decided`)
    }
    assert.equal(decideCall(level, webhook, { tainted: true }).kind, 'approval', `${level}: egress after untrusted input`)
    assert.equal(decideCall(level, webhook, { tainted: false }).kind, 'run')
    assert.equal(decideCall(level, read, { tainted: true }).kind, 'run', 'reads always run')
    assert.equal(decideCall(level, propose, { tainted: false }).kind, 'run', 'a proposal writes nothing')
  }
  assert.equal(floorReason(webhook, { tainted: true }), 'egress_after_untrusted')
  assert.equal(decideCall('suggest', write, { tainted: false }).kind, 'propose')
  assert.equal(decideCall('approve', write, { tainted: false }).kind, 'run')
  assert.deepEqual(decideCall('approve', publish, { tainted: false }, ['content.publish']), { kind: 'approval', floor: null })
  // TES-551 review: auto keeps the ask-first list (the starter's policy is part of it); only an empty list lets it act.
  assert.deepEqual(decideCall('auto', publish, { tainted: false }, ['content.publish']), { kind: 'approval', floor: null })
  assert.equal(decideCall('auto', publish, { tainted: false }, []).kind, 'run')
  assert.equal(floorReason({ ...publish, destroys: true }, { tainted: false }), 'delete', 'a call that destroys data is on the floor')
  // TES-551 (M2): the real publish tool is marked destructive for MCP clients; it is still the policy's, not the floor's.
  const live: RuntimeToolFacts = { ...publish, annotations: { readOnlyHint: false, destructiveHint: true } }
  assert.deepEqual(decideCall('approve', live, { tainted: false }, ['content.publish']), { kind: 'approval', floor: null })
  assert.equal(decideCall('auto', live, { tainted: false }, []).kind, 'run')
  assert.equal(floorReason({ name: 'replace_asset', group: 'media', annotations: { readOnlyHint: false, destructiveHint: true } }, { tainted: false }), 'delete', 'destructive tools outside the lifecycle stay on the floor')
})

test('adapters: Anthropic system blocks with a stable breakpoint and at most four; OpenAI-compatible joins the system, prompt_cache_key for OpenAI only', () => {
  const req: ChatRequest = {
    system: [{ id: 'platform', text: 'Rules', cache: 'stable' }, { id: 'inherited', text: 'Voice', cache: 'stable' }, { id: 'user', text: 'Mine', cache: 'session' }],
    messages: [{ role: 'user', content: 'a', cache: true }, { role: 'assistant', content: 'b', cache: true }, { role: 'user', content: 'c', cache: true }, { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'q', arguments: {} }] },
      { role: 'tool', toolCallId: 't1', name: 'q', content: 'r', cache: true }],
    tools: [{ name: 'q', description: 'Q', parameters: { type: 'object' } }], cacheKey: 'prj',
  }
  const a = anthropicChatBody(req, { model: 'claude-test' })
  const sys = a.system as any[]
  assert.deepEqual(sys.map((b) => b.text), ['Rules', 'Voice', 'Mine'])
  assert.deepEqual(sys.map((b) => !!b.cache_control), [false, true, false], 'the breakpoint ends the stable part')
  const marks = JSON.stringify(a.messages).match(/cache_control/g) ?? []
  assert.equal(marks.length, 3, 'at most four breakpoints in all: one system, three messages')
  const last = (a.messages as any[]).at(-1)
  assert.equal(last.content.at(-1).type, 'tool_result')
  assert.ok(last.content.at(-1).cache_control, 'the newest tool result is kept')
  const o = openAiChatBody(req, { model: 'gpt-x', name: 'openai' })
  assert.deepEqual((o.messages as any[])[0], { role: 'system', content: 'Rules\n\nVoice\n\nMine' })
  assert.equal(o.prompt_cache_key, 'prj')
  assert.ok(!JSON.stringify(o.messages).includes('cache'), 'no hints on the wire')
  for (const name of ['openrouter', 'openai-compatible']) assert.equal(openAiChatBody(req, { model: 'm', name }).prompt_cache_key, undefined, `${name} gets no prompt_cache_key`)
  assert.equal(systemString([{ text: 'a' }, { text: '' }, { text: 'b' }]), 'a\n\nb')
})

test('structured truncation: lists keep their first items with counts, long texts their start; always valid JSON', () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({ _id: `d${i}`, title: `Document ${i}`, body: 'x'.repeat(100) }))
  const list = shapeResult(rows, 12_000)
  const parsed = JSON.parse(list.text)
  assert.equal(list.truncated, true)
  assert.equal(parsed.total, 500)
  assert.ok(parsed.returned > 0 && parsed.returned < 500 && parsed.items.length === parsed.returned)
  assert.ok(list.text.length <= 12_000 && parsed.hint)
  const obj = shapeResult({ result: rows, note: 'n' }, 12_000)
  const o = JSON.parse(obj.text)
  assert.deepEqual([o.truncated.field, o.truncated.total, o.note], ['result', 500, 'n'])
  const big = shapeResult({ id: 'p1', body: 'y'.repeat(50_000) }, 12_000)
  const b = JSON.parse(big.text)
  assert.match(b.body, /more characters\)$/)
  assert.equal(b.truncated, true)
  const text = shapeResult('line\n'.repeat(5000), 1000)
  assert.ok(text.text.length <= 1000 && /truncated: 25000 characters/.test(text.text))
  assert.equal(shapeResult({ a: 1 }, 100).truncated, false)
})

test('the assistant\'s tools come from the registry (surface assistant); MCP does not list them', async () => {
  const project = app.project(pid)
  const ctx = { project, ds: app.dataset(project, 'production'), access: app.identity.access({ kind: 'user', user: editor.user } as never, pid) }
  const p = assistant(app).prompt(ctx, (await import('../src/ai/access.ts')).projectAiSettings(app, pid), null, null)
  // 2026-11-24: its own tools (load_tools among them), and the person's MCP core set (test/ai-assistant-tools.test.ts).
  const own = p.tools.filter((t) => t.surfaces?.includes('assistant'))
  assert.deepEqual(own.map((t) => t.name).sort(), ['get_documents', 'get_schema', 'list_child_pages', 'load_tools', 'propose_create', 'propose_edit', 'propose_instruction', 'propose_schema_change', 'query', 'read_page', 'read_result', 'search_documents', 'search_knowledge'])
  assert.ok(own.every((t) => t.annotations && typeof t.maxResultChars === 'number'))
  assert.deepEqual(p.tools.filter((t) => !t.surfaces?.includes('assistant')).map((t) => t.name).filter((n) => own.some((o) => o.name === n)), [], 'an own tool wins over the MCP tool of its name')
  assert.ok(p.tools.filter((t) => t.name.startsWith('propose_')).every((t) => t.proposes))
  const viewer = await h.member('viewer@run.test', 'viewer')
  const vctx = { ...ctx, access: app.identity.access({ kind: 'user', user: viewer.user } as never, pid) }
  assert.ok(!assistant(app).prompt(vctx, (await import('../src/ai/access.ts')).projectAiSettings(app, pid)).tools.some((t) => t.name.startsWith('propose_') && t.name !== 'propose_instruction'), 'a reader gets no propose tools (TES-551 M4: but may ask to remember a preference of their own)')
  assert.equal(systemString(p.system).includes('Today is'), false, 'the date is context, not system')
})

test('a model call cancelled mid-reply (AbortError, numeric code) ends the turn with a readable error; the conversation still loads', async () => {
  fake.script = [() => { throw new DOMException('This operation was aborted', 'AbortError') }]
  const r = await ask({ message: 'Write a long answer' }, editor)
  assert.equal(r.status, 200, r.text)
  const ev = JSON.parse(/event: error\ndata: (.*)/.exec(r.text)![1])
  assert.equal(ev.code, 'aborted')
  assert.equal(typeof ev.message, 'string')
  const done = JSON.parse(/event: done\ndata: (.*)/.exec(r.text)?.[1] ?? 'null')
  const convId = JSON.parse(/event: conversation\ndata: (.*)/.exec(r.text)![1]).id
  const conv = await call('GET', `/p/${pid}/v1/ai/assistant/conversations/${convId}`, editor)
  assert.equal(conv.status, 200, conv.text)
  const msg = conv.json.messages.at(-1)
  assert.deepEqual([msg.error.code, typeof msg.error.message], ['aborted', 'string'])
  const runId = done?.runId ?? msg.runId
  const run = await call('GET', `/v1/projects/${pid}/ai/runs/${runId}`, editor)
  assert.equal(run.status, 200, run.text)
  const step = run.json.steps.find((s: any) => s.kind === 'model')
  assert.deepEqual([step.status, step.error], ['error', 'aborted'])
})
