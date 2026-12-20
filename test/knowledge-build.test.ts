// TES-763 (M3): the knowledge builder on the stand-in model (no network, no cost): a dry run (nothing written, an
// estimate), a build into a release (an AI run with provenance, one entry per topic, citations of passages), a conflict
// between sources as a task that a person resolves (an instruction the next build follows; agents may not decide it),
// incremental refresh (unchanged topics are not rewritten; a changed source rewrites its topic; the open release is
// reused), the build's budget and the actions agent's switch, the MCP tools, the denials (read-only member, a token
// outside the dataset, the module off) and a citation of a block joined into an earlier passage.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { activityEvents } from './activity-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { knowledgeStandIn } from '../src/knowledge/stand-in.ts'
import { knowledgeBuilder } from '../src/knowledge/build.ts'
import { ENTRY_TYPE } from '../src/knowledge/model.ts'
import { releases } from '../src/releases/service.ts'
import { instructionStore } from '../src/ai/instructions/service.ts'
import { setProjectModules } from '../src/modules.ts'
import type { LlmProvider } from '../src/ai/provider.ts'

const h = await securityHarness()
const { app, call, pid } = h
const standIn = knowledgeStandIn()
agents(app).setProvider(standIn)
after(() => { agents(app).resetProvider(); h.cleanup() })
const M = `/v1/projects/${pid}`
const P = `/p/${pid}/v1`
const B = `${M}/knowledge/handbook/builds`
const mutate = (mutations: unknown[]) => call('POST', `${P}/data/mutate/production`, { body: { mutations } })
const block = (key: string, text: string, style = 'normal') => ({ _type: 'block', _key: key, style, markDefs: [], children: [{ _type: 'span', _key: `${key}s`, text, marks: [] }] })
let adminToken = ''
let editor: Awaited<ReturnType<typeof h.member>>
let viewer: Awaited<ReturnType<typeof h.member>>
const as = (who: { cookie: string; csrf: string }) => ({ cookie: who.cookie, csrf: who.csrf })
const tool = async (name: string, args: Record<string, unknown>, token?: string) => {
  const r = await call('POST', '/mcp?toolsets=all', { token: token ?? adminToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project: pid, ...args } } } })
  const text = r.json.result.content[0].text as string
  return { error: r.json.result.isError as boolean, text, json: (() => { try { return JSON.parse(text) } catch { return null } })() }
}
const build = async (body: Record<string, unknown> = {}, who = editor) => {
  const r = await call('POST', B, { body: { wait: true, ...body }, ...as(who) })
  assert.equal(r.status, 200, r.text)
  return r.json
}
const decide = async (id: string, body: Record<string, unknown>, who = editor) => {
  const r = await call('POST', `${M}/tasks/decide`, { body: { ids: [id], ...body }, ...as(who) })
  assert.equal(r.status, 200, r.text)
  return r.json.results[0] as { ok: boolean; task?: { status: string }; error?: { code: string; status: number } }
}
const versions = (releaseId: string) => {
  const ds = app.admin.dataset(pid, 'production')!
  return releases(app).store.versions(ds.id, releaseId)
}

before(async () => {
  adminToken = await h.token(['admin'])
  editor = await h.member('editor@kbb.test', 'editor')
  viewer = await h.member('viewer@kbb.test', 'viewer')
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor', 'contributor'] } } } as never)
  const d = await call('POST', `${M}/schema/deploy`, { body: { schema: { types: [
    { name: 'handbook', type: 'document', tree: {}, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  ] } } })
  assert.equal(d.status, 200, d.text)
  const r = await mutate([
    { createOrReplace: { _id: 'hb-images', _type: 'handbook', title: 'Images', body: [block('i1', 'Every image on the site needs a caption and a credit line, and every photo must be at least 1200 pixels wide so it stays sharp on large screens.')] } },
    { createOrReplace: { _id: 'hb-alt', _type: 'handbook', title: 'Alt text', parent: { _type: 'reference', _ref: 'hb-images' }, body: [block('a1', 'Alt text describes what an image shows and why it is there. Write it in at most 125 characters.')] } },
    { createOrReplace: { _id: 'hb-alt-old', _type: 'handbook', title: 'Alt text', parent: { _type: 'reference', _ref: 'hb-images' }, body: [block('o1', 'Screen readers read the alt text aloud to people who cannot see the image. Keep it to at most 150 characters.')] } },
    { createOrReplace: { _id: 'hb-joined', _type: 'handbook', title: 'Joined', body: [block('j1', 'Short one.'), block('j2', 'Another short paragraph joins it.')] } },
  ])
  assert.equal(r.status, 200, r.text)
  const s = await call('PUT', `${M}/knowledge`, { body: { bases: [{ id: 'handbook', name: 'Handbook', purpose: 'How we write and publish: images and alt text.', dataset: 'production', sources: [{ dataset: 'production', filter: '_type == "handbook" && _id != "hb-joined"' }] }] } })
  assert.equal(s.status, 200, s.text)
})

test('a dry run reads and compares: the topics it would write and an estimate; no model call, nothing written', async () => {
  const r = await call('POST', B, { body: { dryRun: true }, ...as(editor) })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.dryRun, true)
  const rep = r.json.report
  assert.equal(rep.sources.read, 3)
  assert.equal(rep.sources.new, 3)
  assert.equal(rep.topics.length, 3)
  assert.ok(rep.estimate.calls >= 4, JSON.stringify(rep.estimate))
  assert.equal(rep.release, null)
  assert.equal(rep.ai.canUse, true)
  assert.equal((await call('GET', B, as(editor))).json.builds.length, 0, 'a dry run is no build')
})

let releaseId = ''
let issueId = ''
test('a build writes one entry per topic into a release, as an AI run, and raises the conflict between sources as a task', async () => {
  const b = await build()
  assert.equal(b.status, 'succeeded', JSON.stringify(b.error))
  const rep = b.report
  assert.deepEqual(rep.topics.map((t: { path: string }) => t.path).sort(), ['images', 'images/alt-text'])
  assert.ok(rep.topics.every((t: { written: boolean }) => t.written))
  assert.ok(b.releaseId)
  releaseId = b.releaseId
  const vs = versions(releaseId)
  assert.equal(vs.length, 2)
  const alt = vs.find((v) => v.documentId === 'ke-handbook-images--alt-text')!
  assert.ok(alt, vs.map((v) => v.documentId).join())
  const doc = alt.document as Record<string, unknown>
  assert.equal((doc.parent as { _ref: string })._ref, 'ke-handbook-images')
  assert.deepEqual((doc.builtFrom as { document: string }[]).map((x) => x.document).sort(), ['hb-alt', 'hb-alt-old'])
  assert.ok((doc.citations as { passage?: string }[]).every((c) => c.passage?.startsWith('body#')))
  assert.ok(doc._ai, `AI provenance: ${JSON.stringify(Object.keys(doc))}`)
  assert.equal((doc._ai as { generated?: string }).generated, 'generated', 'an AI-written version, unreviewed')
  // Nothing is published: the entries live in the release only.
  assert.equal((await call('GET', `${P}/data/doc/production/ke-handbook-images--alt-text`)).json.documents.length, 0)
  // The AI run: the built-in actions agent, its steps (plan, write, add_to_release).
  const run = (await call('GET', `${M}/ai/runs/${b.runId}`)).json.run
  assert.equal(run.status, 'succeeded')
  assert.ok(run.steps >= 5, String(run.steps))
  // The conflict: 125 against 150 characters.
  assert.equal(rep.issues.length, 1, JSON.stringify(rep.issues))
  assert.equal(rep.issues[0].kind, 'conflict')
  issueId = rep.issues[0].id
  assert.match(issueId, /^kissue:ki_/)
  assert.equal(activityEvents(app, { projectId: pid, action: 'knowledge.build_finished' }).length, 1)
})

test('a conflict is a task: agents read it but a person resolves it, as an instruction the next build follows', async () => {
  const list = (await call('GET', `${M}/tasks?kind=knowledge_issue`, as(editor))).json
  const t = list.tasks.find((x: { id: string }) => x.id === issueId)
  assert.ok(t, JSON.stringify(list))
  assert.equal(t.canDecide, true)
  assert.deepEqual(t.details.values.map((v: { value: string }) => v.value).sort(), ['125 characters', '150 characters'])
  // An agent (a token) may read it, not decide it.
  const agentList = await tool('list_tasks', { kind: ['knowledge_issue'] })
  assert.equal(agentList.error, false, agentList.text)
  assert.ok(agentList.json.tasks.some((x: { id: string }) => x.id === issueId))
  const byAgent = await tool('decide_task', { id: issueId, decision: 'approve', input: { keep: 0 } })
  assert.equal(byAgent.error, true)
  assert.match(byAgent.text, /human_required/)
  // A viewer sees it but may not decide.
  const v = await decide(issueId, { decision: 'approve', input: { value: '125 characters' } }, viewer)
  assert.equal(v.error?.status, 403, JSON.stringify(v))
  // The value is required; the dry run checks it.
  const none = await decide(issueId, { decision: 'approve' })
  assert.equal(none.error?.code, 'knowledge_issue_value_required')
  const dry = await decide(issueId, { decision: 'approve', input: { keep: 0 }, dryRun: true })
  assert.equal(dry.ok, true, JSON.stringify(dry))
  // Approval rules cover knowledge issues like other tasks: by kind (knowledge_issue) or action (knowledge).
  const rules = { rules: [{ id: 'two-for-knowledge', kinds: ['knowledge_issue'], actions: ['knowledge'], types: [ENTRY_TYPE], datasets: ['production'], count: 2 }] }
  const check = await call('PUT', `${M}/approval-rules`, { body: { ...rules, dryRun: true } })
  assert.equal(check.status, 200, check.text)
  assert.ok(check.json.actions.includes('knowledge'))
  assert.ok(check.json.affected[0].tasks.some((x: { id: string }) => x.id === issueId), JSON.stringify(check.json.affected))
  assert.equal((await call('PUT', `${M}/approval-rules`, { body: rules })).status, 200)
  const first = await decide(issueId, { decision: 'approve', input: { value: '150 characters' } })
  assert.equal(first.ok, true, JSON.stringify(first))
  assert.equal(first.task?.status, 'open', 'one approval of two: the issue stays open')
  assert.equal((first.task as unknown as { approval: { by: unknown[]; need: number } }).approval.need, 2)
  const again = await decide(issueId, { decision: 'approve', input: { value: '150 characters' } })
  assert.equal(again.error?.code, 'already_approved')
  const editor2 = await h.member('editor2@kbb.test', 'editor')
  const ok = await decide(issueId, { decision: 'approve', input: { value: '125 characters' }, comment: 'The style guide wins' }, editor2)
  assert.equal(ok.ok, true, JSON.stringify(ok))
  assert.equal((await call('PUT', `${M}/approval-rules`, { body: { rules: [] } })).status, 200)
  assert.equal(ok.task?.status, 'approved')
  const instr = instructionStore(app).forProject(pid, 'production').find((i) => i.slug.startsWith('knowledge-handbook-'))
  assert.ok(instr, 'the resolution is an instruction')
  assert.equal(instr.level, 'dataset')
  assert.equal(instr.activation, 'auto')
  assert.deepEqual(instr.appliesTo.types, [ENTRY_TYPE])
  assert.match(instr.body, /state 125 characters, not 150 characters/)
})

test('the next build rewrites only the resolved topic, into the same release, and follows the resolution', async () => {
  const b = await build()
  assert.equal(b.status, 'succeeded', JSON.stringify(b.error))
  assert.deepEqual(b.report.topics.map((t: { path: string; reason: string }) => `${t.path}:${t.reason}`), ['images/alt-text:resolution'])
  assert.equal(b.report.unchanged, 1)
  assert.equal(b.report.issues.length, 0, 'a resolved conflict is not raised again')
  assert.equal(b.releaseId, releaseId)
  assert.equal(b.report.release.reused, true)
  const alt = versions(releaseId).find((v) => v.documentId === 'ke-handbook-images--alt-text')!.document as Record<string, unknown>
  const text = JSON.stringify(alt.body)
  assert.match(text, /125 characters/)
  assert.doesNotMatch(text, /150 characters/)
  // Nothing changed since: nothing to write.
  const again = await build()
  assert.equal(again.report.topics.length, 0)
  assert.equal(again.report.unchanged, 2)
  assert.equal(again.report.calls, 0)
})

test('a changed source rewrites its topic only', async () => {
  await mutate([{ patch: { id: 'hb-images', set: { body: [block('i1', 'Every image needs a caption and a credit line. Photos are at least 1600 pixels wide.')] } } }])
  const b = await build()
  assert.deepEqual(b.report.topics.map((t: { path: string; reason: string }) => `${t.path}:${t.reason}`), ['images:changed'])
  const img = versions(releaseId).find((v) => v.documentId === 'ke-handbook-images')!.document as Record<string, unknown>
  assert.match(JSON.stringify(img.body), /1600 pixels/)
})

test('the build\'s budget stops it before the next model call; the actions agent\'s switch refuses it', async () => {
  const priced: LlmProvider = { ...standIn, name: 'stand-in', model: 'separe-stand-in', complete: async (req) => ({ ...(await standIn.complete(req)), usage: { inputTokens: 10, outputTokens: 10, costUsd: 0.01 } }) }
  agents(app).setProvider(priced)
  try {
    const b = await build({ full: true, budgetUsd: 0.005 })
    assert.equal(b.status, 'succeeded')
    assert.equal(b.report.stopped?.code, 'knowledge_build_budget', JSON.stringify(b.report))
    assert.equal(b.report.calls, 1)
    assert.equal(b.report.topics.filter((t: { written?: boolean }) => t.written).length, 1, 'what it wrote stays')
  } finally { agents(app).setProvider(standIn) }
  const off = await call('PUT', `${M}/ai/agents/actions`, { body: { enabled: false } })
  assert.equal(off.status, 200, off.text)
  const r = await call('POST', B, { body: {}, ...as(editor) })
  assert.equal(r.status, 403)
  assert.equal(r.json.error.code, 'ai_agent_disabled')
  assert.equal((await call('PUT', `${M}/ai/agents/actions`, { body: { enabled: true } })).status, 200)
})

test('MCP: start_knowledge_build (dry run, wait) and get_knowledge_build', async () => {
  const dry = await tool('start_knowledge_build', { base: 'handbook', dryRun: true })
  assert.equal(dry.error, false, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.report.topics.length, 0)
  const got = await tool('get_knowledge_build', { base: 'handbook' })
  assert.equal(got.error, false, got.text)
  assert.ok(got.json.id.startsWith('kb_'))
  assert.ok(Array.isArray(got.json.recent))
  const one = await tool('get_knowledge_build', { base: 'handbook', build: got.json.id })
  assert.equal(one.json.id, got.json.id)
  const missing = await tool('get_knowledge_build', { base: 'handbook', build: 'kb_nope' })
  assert.equal(missing.error, true)
  assert.match(missing.text, /knowledge_build_not_found/)
  const reader = await h.token(['content:read'])
  const denied = await tool('start_knowledge_build', { base: 'handbook', dryRun: true }, reader)
  assert.equal(denied.error, true, denied.text)
})

test('denials: a viewer may read builds, not start one; a token outside the dataset; the module off', async () => {
  const v = await call('POST', B, { body: { dryRun: true }, ...as(viewer) })
  assert.equal(v.status, 403, v.text)
  assert.equal((await call('GET', B, as(viewer))).status, 200)
  const id = knowledgeBuilder(app).list(pid, 'handbook')[0].id
  assert.equal((await call('POST', `${B}/${id}/cancel`, as(viewer))).status, 403)
  const finished = await call('POST', `${B}/${id}/cancel`, as(editor))
  assert.equal(finished.status, 409)
  assert.equal(finished.json.error.code, 'knowledge_build_finished')
  assert.ok((await call('POST', `${M}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status < 300)
  const other = await h.token(['content:read', 'content:write'], { datasets: ['staging'] })
  assert.equal((await call('POST', B, { token: other, body: { dryRun: true } })).status, 403)
  const bad = await call('POST', B, { body: { nope: 1 }, ...as(editor) })
  assert.equal(bad.status, 400)
  setProjectModules(app, pid, { knowledge: false })
  try {
    const off = await call('POST', B, { body: { dryRun: true }, ...as(editor) })
    assert.equal(off.status, 404)
    assert.equal(off.json.error.code, 'module_disabled')
    const tasks = (await call('GET', `${M}/tasks?kind=knowledge_issue&status=all`, as(editor))).json
    assert.equal(tasks.tasks.length, 0, 'no knowledge issues while the module is off')
  } finally { setProjectModules(app, pid, { knowledge: true }) }
})

test('a citation of a block joined into an earlier passage reads that passage (leftover of M2)', async () => {
  const all = (await call('GET', `${P}/passages/production/hb-joined`)).json
  assert.equal(all.passages.length, 1, JSON.stringify(all.passages))
  assert.equal(all.passages[0].key, 'body#j1')
  const r = await tool('get_passages', { id: 'hb-joined', key: 'body#j2' })
  assert.equal(r.error, false, r.text)
  assert.equal(r.json.passages[0].key, 'body#j1')
  assert.equal(r.json.joinedKey, 'body#j2')
  const none = await tool('get_passages', { id: 'hb-joined', key: 'body#zz' })
  assert.equal(none.error, true)
  assert.match(none.text, /passage_not_found/)
  // Agents learn it from the tool's description.
  const list = await call('POST', '/mcp?toolsets=all', { token: adminToken, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } })
  const desc = (list.json.result.tools as { name: string; description: string }[]).find((t) => t.name === 'get_passages')!.description
  assert.match(desc, /joinedKey/)
})

test('a build cites a block joined into an earlier passage by that passage\'s key', async () => {
  // The model cites the second block of hb-joined, which is joined into the passage of the first one.
  const citing: LlmProvider = { ...standIn, complete: async (req) => {
    const r = await standIn.complete(req)
    const o = r.output as Record<string, unknown>
    return Array.isArray(o.citations) && req.input.includes('hb-joined') ? { ...r, output: { ...o, citations: [{ document: 'hb-joined', passage: 'body#j2' }] } } : r
  } }
  const s = await call('PUT', `${M}/knowledge`, { body: { bases: [{ id: 'handbook', name: 'Handbook', purpose: 'How we write and publish: images and alt text.', dataset: 'production', sources: [{ dataset: 'production', filter: '_type == "handbook"' }] }] } })
  assert.equal(s.status, 200, s.text)
  agents(app).setProvider(citing)
  try {
    const b = await build()
    assert.equal(b.status, 'succeeded', JSON.stringify(b.error))
    const v = versions(b.releaseId).find((x) => x.documentId === 'ke-handbook-joined')
    assert.ok(v, JSON.stringify(b.report.topics))
    assert.deepEqual((v.document as unknown as { citations: { document: string; passage: string }[] }).citations.map((c) => [c.document, c.passage]), [['hb-joined', 'body#j1']])
  } finally { agents(app).setProvider(standIn) }
})
