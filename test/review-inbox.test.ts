// TES-771: the review inbox (Tasks › Needs you). An agent with autonomy suggest proposes changes to two posts in one run
// (a scripted stand-in model, no network). Checked here:
//   - the proposal task carries its run, the references and images its diff names (titles, URLs) and, after the
//     decision, what was decided;
//   - partial approve (some fields) and edit before approve (the edited value is the reviewer's own write, after the
//     AI's; text, a reference and an image), the dry run, and the 400s of a selection that does not match;
//   - reject with a reason: stored on the proposal, in the run's detail, and offered as a proposed instruction for the
//     agent (learn), which is itself a task (aiinstr:) a project admin accepts with edits;
//   - a held call rejected with a reason: the run reads it, and learn offers it too;
//   - personal preferences (memory) reach only their person;
//   - the denials: a viewer, an agent token over MCP (human_required), accepting an instruction as a token.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import { runApprovals } from '../src/ai/runtime/approvals.ts'
import { proposalStore } from '../src/ai/proposals.ts'
import { withReferences } from '../src/ai/assistant/prompt.ts'
import { instructionStore } from '../src/ai/instructions/service.ts'
import { proposeInstruction } from '../src/ai/memory.ts'
import type { ChatEvent, ChatRequest, LlmProvider, LlmRequest } from '../src/ai/provider.ts'

type Step = { text?: string; calls?: { name: string; args: Record<string, unknown> }[] }
class Fake implements LlmProvider {
  name = 'fake'
  model = 'fake-1'
  script: ((req: ChatRequest) => Step)[] = []
  async complete(_req: LlmRequest) { return { output: {}, usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake-1' } }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    const r: Step = (this.script.shift() ?? ((): Step => ({ text: 'Done.' })))(req)
    const toolCalls = (r.calls ?? []).map((c, i) => ({ id: `c${Math.random().toString(36).slice(2, 8)}_${i}`, name: c.name, arguments: c.args }))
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
const R = `/v1/projects/${pid}/ai/runs`
const T = `/v1/projects/${pid}/tasks`
const P = `/p/${pid}/v1`
const ds = () => app.store.load(app.dataset(app.project(pid), 'production'))
type Who = { cookie: string; csrf: string }
const as = (w: Who) => ({ cookie: w.cookie, csrf: w.csrf })
const decide = (id: string, body: Record<string, unknown>, who?: Who) => call('POST', `${T}/decide`, { body: { ids: [id], ...body }, ...(who ? as(who) : {}) })
const rpc = async (token: string, name: string, args: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=core,collaboration', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
let editor: Awaited<ReturnType<typeof h.member>>, viewer: Awaited<ReturnType<typeof h.member>>
let asset = ''
let runId = ''
const prop: Record<string, string> = {}

before(async () => {
  const schema = { types: [
    { name: 'person', type: 'document', fields: [{ name: 'name', type: 'string' }] },
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'excerpt', type: 'text' }, { name: 'body', type: 'array', of: [{ type: 'block' }] },
      { name: 'author', type: 'reference', to: [{ type: 'person' }] }, { name: 'cover', type: 'image' }] },
  ] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor', 'contributor'] } } } as never)
  editor = await h.member('editor@inbox.test', 'editor')
  viewer = await h.member('viewer@inbox.test', 'viewer')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const up = await call('POST', `${P}/assets/images/production?filename=cover.png`, { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, up.text)
  asset = up.json.document._id
  const mut = await call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { createOrReplace: { _id: 'ada', _type: 'person', name: 'Ada Lovelace' } },
    { createOrReplace: { _id: 'grace', _type: 'person', name: 'Grace Hopper' } },
    { createOrReplace: { _id: 'p1', _type: 'post', title: 'Hello world', excerpt: 'Old excerpt' } },
    { createOrReplace: { _id: 'p2', _type: 'post', title: 'Second post' } },
  ] } })
  assert.equal(mut.status, 200, mut.text)
  const a = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { name: 'Copy editor', slug: 'copy', role: 'editor', autonomy: 'suggest', enabled: true } })
  assert.equal(a.status, 201, a.text)
  // One run, two proposals: p1 gets a title, an excerpt, a body (Portable Text), an author (a reference) and a cover (an image).
  fake.script = [
    () => ({ calls: [{ name: 'propose_edit', args: { documentId: 'p1', set: { title: 'Hello, structured world', excerpt: 'A new excerpt', body: 'A first paragraph.',
      author: { _type: 'reference', _ref: 'ada' }, cover: { _type: 'image', asset: { _type: 'reference', _ref: asset } } }, summary: 'Sharper copy' } }] }),
    () => ({ calls: [{ name: 'propose_edit', args: { documentId: 'p2', set: { title: 'A Second Post In Title Case' }, summary: 'Title' } }] }),
    () => ({ text: 'I proposed two changes.' }),
  ]
  const s = await call('POST', R, { ...as(editor), body: { agent: 'copy', task: 'Tighten the copy of p1 and p2' } })
  assert.equal(s.status, 202, s.text)
  runId = s.json.run.id
  await runner.runToEnd(runId)
  assert.equal(runner.runs.get(runId)!.status, 'succeeded', JSON.stringify(runner.runs.steps(runId)))
  for (const p of proposalStore(app.admin.db).forRun(runId)) prop[p.documentId] = `aiprop:${p.id}`
  assert.ok(prop.p1 && prop.p2, 'two proposals')
})

test('a proposal task names its run and resolves the references and images of its diff; lists leave them out', async () => {
  const one = await call('GET', `${T}/${prop.p1}`, as(editor))
  assert.equal(one.status, 200, one.text)
  const d = one.json.task.details
  assert.equal(d.run.id, runId)
  assert.equal(d.run.task, 'Tighten the copy of p1 and p2', 'the starter reads the run\'s task')
  assert.deepEqual(d.agent.slug, 'copy')
  assert.equal(d.refs.ada.title, 'Ada Lovelace')
  assert.equal(d.refs.ada.type, 'person')
  assert.equal(d.refs[asset].type, 'separe.imageAsset')
  assert.match(d.refs[asset].url, /\/images\//)
  assert.deepEqual(d.view.changes.map((c: { path: string }) => c.path).sort(), ['author', 'body', 'cover', 'excerpt', 'title'])
  // A viewer reads it, without the run's task (the run page is for its starter and admins), and cannot decide.
  const c = await call('GET', `${T}/${prop.p1}`, as(viewer))
  assert.equal(c.json.task.details.run.task, undefined)
  assert.equal(c.json.task.canDecide, false)
  const list = await call('GET', `${T}?kind=ai_proposal`, as(editor))
  assert.ok(list.json.tasks.every((t: { details: Record<string, unknown> }) => !('refs' in t.details) && !('view' in t.details)), 'a short list leaves refs and the view out')
})

test('partial approve and edit before approve: the kept fields as the AI wrote them, the edited one as the reviewer', async () => {
  // A selection that does not match is a 400 that names the proposal's fields (also in a dry run).
  const bad = await decide(prop.p1, { decision: 'approve', fields: ['nope'] }, editor)
  assert.equal(bad.json.results[0].error.status, 400)
  assert.deepEqual(bad.json.results[0].error.details.fields.sort(), ['author', 'body', 'cover', 'excerpt', 'title'])
  const dry = await call('POST', `${T}/decide`, { ...as(editor), body: { ids: [prop.p1], decision: 'approve', fields: ['title'], values: { excerpt: 'x' }, dryRun: true } })
  assert.equal(dry.json.results[0].ok, false)
  assert.match(dry.json.results[0].error.message, /fields leaves out/)
  // A viewer may not apply it.
  assert.equal((await decide(prop.p1, { decision: 'approve', fields: ['title'] }, viewer)).json.results[0].error.status, 403)

  // TES-843: references and images are edited too: another author, and the cover the AI proposed cleared.
  const r = await decide(prop.p1, { decision: 'approve', fields: ['title', 'body', 'author', 'cover'], values: { title: 'Hello, edited world', author: { _type: 'reference', _ref: 'grace' }, cover: null } }, editor)
  assert.equal(r.json.results[0].ok, true, r.text)
  const task = r.json.results[0].task
  assert.equal(task.status, 'approved')
  assert.deepEqual(task.details.decision, { appliedPaths: ['title', 'body', 'author', 'cover'], skippedPaths: ['excerpt'], editedPaths: ['title', 'author', 'cover'] })
  const draft = ds().get('drafts.p1')!
  assert.equal(draft.title, 'Hello, edited world', 'the edited value')
  assert.equal(draft.excerpt, 'Old excerpt', 'the skipped field is untouched')
  assert.equal((draft.author as { _ref: string })._ref, 'grace', 'the edited reference')
  assert.equal(draft.cover, undefined, 'the cleared image')
  assert.equal(((draft.body as { children: { text: string }[] }[])[0]).children[0].text, 'A first paragraph.')
  // Provenance: the AI's write (approved by the editor) first, then the editor's own edit of the title.
  const revs = app.store.history(app.dataset(app.project(pid), 'production'), 'p1', 5) as unknown as Record<string, unknown>[]
  assert.ok(revs.length >= 3, 'the AI\'s revision is kept under the reviewer\'s edit')
  assert.equal(revs[0].agent, null, 'the newest draft revision is the reviewer\'s edit, without an agent tag')
  assert.ok(revs[1].agent, 'the revision before it is the AI\'s write')
  assert.equal((ds().get('drafts.p1')?._ai as { review?: string } | undefined)?.review, 'approval')
  const act = await call('GET', `/v1/projects/${pid}/activity?action=ai.proposal_applied`)
  const row = (act.json.events ?? act.json.items ?? []).find((e: { details?: { proposalId?: string } }) => `aiprop:${e.details?.proposalId}` === prop.p1)
  assert.deepEqual(row?.details?.editedPaths, ['title', 'author', 'cover'])
  // Decided once.
  assert.equal((await decide(prop.p1, { decision: 'approve' }, editor)).json.results[0].error.status, 409)
})

test('reject with a reason: the agent reads it on its run, and learn offers it as a proposed instruction for the agent', async () => {
  // learn without a reason is a 400; learn on an approval too.
  assert.equal((await decide(prop.p2, { decision: 'reject', learn: true }, editor)).json.results[0].error.status, 400)
  assert.equal((await decide(prop.p2, { decision: 'approve', learn: true }, editor)).json.results[0].error.status, 400)
  const r = await decide(prop.p2, { decision: 'reject', comment: 'Titles are in sentence case here.', learn: true }, editor)
  assert.equal(r.json.results[0].ok, true, r.text)
  const d = r.json.results[0].task.details.decision
  assert.equal(d.reason, 'Titles are in sentence case here.')
  assert.ok(d.instructionId)
  // The run's detail says what became of each proposal.
  const run = await call('GET', `${R}/${runId}`, as(editor))
  const outcomes = Object.fromEntries(run.json.proposals.map((x: { documentId: string; status: string; decision: unknown }) => [x.documentId, x]))
  assert.equal(outcomes.p2.status, 'discarded')
  assert.equal(outcomes.p2.decision.reason, 'Titles are in sentence case here.')
  assert.equal(outcomes.p1.status, 'applied')
  // The proposed instruction: pending at the agent's level, in nobody's prompt yet.
  const i = instructionStore(app).get(d.instructionId)!
  assert.equal(i.status, 'pending')
  assert.equal(i.level, 'agent')
  assert.equal(i.body, 'Titles are in sentence case here.')
  assert.equal(i.proposal?.via, 'review')
  // It waits in the inbox of project admins (the owner), not of the editor.
  const id = `aiinstr:${i.id}`
  const mine = await call('GET', `${T}?kind=ai_instruction`)
  assert.ok(mine.json.tasks.some((t: { id: string }) => t.id === id))
  const ed = await call('GET', `${T}?kind=ai_instruction`, as(editor))
  assert.ok(!ed.json.tasks.some((t: { id: string }) => t.id === id))
  assert.equal((await call('GET', `${T}/${id}`, as(editor))).status, 404)
  // A token may not accept it (only a person), over the route and over MCP.
  const admin = await h.token(['admin', 'content:read', 'content:write'])
  assert.equal((await call('POST', `${T}/decide`, { token: admin, body: { ids: [id], decision: 'approve' } })).json.results[0].error.code, 'ai_proposal_needs_person')
  const m = await rpc(admin, 'decide_task', { id, decision: 'approve' })
  assert.equal(m.isError, true)
  assert.match(m.content[0].text, /ai_proposal_needs_person/)
  // The owner accepts it with an edit.
  const ok = await decide(id, { decision: 'approve', values: { body: 'Write titles in sentence case.' } })
  assert.equal(ok.json.results[0].ok, true, ok.text)
  assert.equal(ok.json.results[0].task.status, 'approved')
  const after = instructionStore(app).get(i.id)!
  assert.equal(after.status, 'active')
  assert.equal(after.body, 'Write titles in sentence case.')
})

test('a held call rejected with a reason: the run reads it; learn offers it to the agent', async () => {
  assert.equal((await call('PUT', `/v1/projects/${pid}/ai/agents/copy`, { body: { autonomy: 'approve' } })).status, 200)
  fake.script = [() => ({ calls: [{ name: 'publish', args: { ids: ['p2'] } }] }), (req) => ({ text: JSON.stringify(req.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '') })]
  const s = await call('POST', R, { ...as(editor), body: { agent: 'copy', task: 'Publish p2' } })
  await runner.runToEnd(s.json.run.id)
  const run = runner.runs.get(s.json.run.id)!
  assert.equal(run.status, 'waiting')
  const apr = runApprovals(app.admin.db).get(run.waiting!.id)!
  const id = `aicall:${apr.id}`
  // fields and values are for proposals.
  assert.equal((await decide(id, { decision: 'approve', fields: ['ids'] }, editor)).json.results[0].error.status, 400)
  // An agent token over MCP: a person decides.
  const tok = await h.token(['content:read', 'content:write', 'content:publish'])
  const m = await rpc(tok, 'decide_task', { id, decision: 'reject', comment: 'no' })
  assert.match(JSON.stringify(m), /human_required/)
  const r = await decide(id, { decision: 'reject', comment: 'Not before the legal check.', learn: true }, editor)
  assert.equal(r.json.results[0].ok, true, r.text)
  assert.match(r.json.results[0].task.details.instructionTaskId, /^aiinstr:/)
  await runner.runToEnd(s.json.run.id)
  const answer = String((runner.runs.get(s.json.run.id)!.result as { answer?: string }).answer)
  assert.match(answer, /Not before the legal check/, 'the run read the reason')
})

test('memory: a preference proposed for a person is their task only; they accept it, others never see it', async () => {
  const access = app.identity.access({ kind: 'user', user: editor.user } as never, pid)
  const p = proposeInstruction(app, access, { level: 'user', title: 'Short answers', body: 'Answer in three sentences or fewer.' }, { surface: 'mcp' })
  const id = `aiinstr:${p.instruction.id}`
  const ed = await call('GET', `${T}?kind=ai_instruction`, as(editor))
  const t = ed.json.tasks.find((x: { id: string }) => x.id === id)
  assert.equal(t.details.memory, true)
  assert.equal(t.canDecide, true)
  assert.ok(!(await call('GET', `${T}?kind=ai_instruction`)).json.tasks.some((x: { id: string }) => x.id === id), 'the owner does not see another person\'s memory')
  assert.equal((await decide(id, { decision: 'approve' })).json.results[0].error.status, 404)
  const r = await decide(id, { decision: 'reject', comment: 'I like detail' }, editor)
  assert.equal(r.json.results[0].ok, true, r.text)
  assert.equal(instructionStore(app).get(p.instruction.id), null)
})

test('fields, values and learn are refused on other kinds', async () => {
  assert.equal((await call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'drafts.p9', _type: 'post', title: 'x' } }] } })).status, 200)
  const r = await decide('review:production:p9', { decision: 'approve', fields: ['title'] })
  assert.equal(r.json.results[0].ok, false)
  assert.ok([400, 404].includes(r.json.results[0].error.status))
})

// TES-1014: a model may give a reference by its id alone; the card shows what will be stored, so it can name the document.
test('a reference proposed by its bare id is shown as a reference, titled only for who may read the document', async () => {
  fake.script = [
    () => ({ calls: [{ name: 'propose_edit', args: { documentId: 'p2', set: { author: 'grace', excerpt: 'grace' }, summary: 'Author' } }] }),
    () => ({ text: 'Proposed.' }),
  ]
  const s = await call('POST', R, { ...as(editor), body: { agent: 'copy', task: 'Set the author of p2' } })
  assert.equal(s.status, 202, s.text)
  await runner.runToEnd(s.json.run.id)
  const id = `aiprop:${proposalStore(app.admin.db).forRun(s.json.run.id)[0].id}`
  const details = async (who: typeof editor) => { const r = await call('GET', `${T}/${id}`, as(who)); assert.equal(r.status, 200, r.text); return r.json.task.details }
  const d = await details(editor)
  const after = (path: string) => d.view.changes.find((c: { path: string }) => c.path === path).after
  assert.deepEqual(after('author'), { _type: 'reference', _ref: 'grace' })
  assert.equal(after('excerpt'), 'grace', 'a text stays the text the model wrote')
  assert.equal(d.refs.grace.title, 'Grace Hopper')
  // Somebody who reads posts and no people gets the id, never the title.
  const role = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Posts only', permissions: ['content:read', 'content:write'], datasets: ['production'], types: { read: ['post'], write: ['post'] } } })
  assert.equal(role.status, 201, role.text)
  const scoped = await h.member('posts@inbox.test', role.json.role.id)
  const hidden = await details(scoped)
  assert.deepEqual(hidden.refs, {})
  assert.ok(!JSON.stringify(hidden).includes('Grace Hopper'))
})

test('withReferences: only what the write turns into a reference changes', () => {
  const ref = (id: string) => ({ _type: 'reference', _ref: id })
  assert.deepEqual(withReferences('ada', ref('ada')), ref('ada'))
  assert.deepEqual(withReferences({ code: 'SK' }, ref('term-sk')), ref('term-sk'))
  assert.deepEqual(withReferences('ada', { en: ref('ada'), sk: ref('eva') }), { en: ref('ada'), sk: ref('eva') }, 'a value per language')
  assert.deepEqual(withReferences(['ada', ref('eva')], [{ ...ref('ada'), _key: 'a' }, { ...ref('eva'), _key: 'b' }]), [{ ...ref('ada'), _key: 'a' }, ref('eva')])
  assert.deepEqual(withReferences({ person: 'ada', note: 'ada' }, { person: ref('ada'), note: 'ada' }), { person: ref('ada'), note: 'ada' })
  assert.equal(withReferences('**Hi**', [{ _type: 'block', _key: 'a', children: [] }]), '**Hi**')
  assert.equal(withReferences('about', { _type: 'slug', current: 'about' }), 'about')
  assert.equal(withReferences('ada', undefined), 'ada')
})
