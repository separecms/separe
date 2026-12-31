// TES-931: the order and the lifetime of what an AI asks a person to decide. A scripted model; no network.
//   - "change it and publish it" in the chat: the publish is refused while the change waits (also over the API), and
//     "Apply and publish" does both in order; a change nobody applied in time blocks it too; the call_api and bulk
//     forms of a publish are held to the same order, another document's publish is not
//   - a newer proposal for a document replaces the undecided one (chat, stored card, API); so does a corrected proposal
//     for one new document; the model hears what only the older one changed
//   - a run: a replaced proposal closes its task; a held publish waits for the run's own proposal
//   - reverting a run closes its drafts' reviews and its proposals: nothing of it can be approved
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import { publishTargets } from '../src/ai/publish-order.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import type { ChatEvent, ChatRequest, ChatToolCall, LlmProvider } from '../src/ai/provider.ts'

type Call = { name: string; args: Record<string, unknown> }
type Step = (req: ChatRequest) => { text?: string; calls?: Call[] }
class FakeChat implements LlmProvider {
  name = 'fake'
  model = 'fake-chat-1'
  requests: ChatRequest[] = []
  script: Step[] = []
  async complete(): Promise<never> { throw new Error('not used') }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.requests.push(JSON.parse(JSON.stringify({ ...req, signal: undefined })))
    const n = this.requests.length
    const r = (this.script.shift() ?? ((): ReturnType<Step> => ({ text: 'Done.' })))(req)
    if (r.text) yield { type: 'text', text: r.text }
    const toolCalls: ChatToolCall[] = (r.calls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, arguments: c.args }))
    for (const call of toolCalls) yield { type: 'tool_call', call }
    yield { type: 'done', result: { stopReason: toolCalls.length ? 'tool_use' : 'end', model: this.model, provider: this.name,
      message: { role: 'assistant', content: r.text ?? '', ...(toolCalls.length ? { toolCalls } : {}) }, usage: { inputTokens: 100, outputTokens: 20 }, raw: { stopReason: 'stub', usage: {} } } }
  }
}

const h = await securityHarness()
const { app, call, pid } = h
const fake = new FakeChat()
agents(app).setProvider(fake)
after(() => { agents(app).resetProvider(); h.cleanup() })
const CHAT = `/p/${pid}/v1/ai/assistant`
const T = `/v1/projects/${pid}/tasks`
const RUNS = `/v1/projects/${pid}/ai/runs`
const raw = () => app.store.load(app.dataset(app.project(pid), 'production'))
const live = (id: string) => raw().get(id) as Record<string, any> | undefined
const draft = (id: string) => raw().get(`drafts.${id}`) as Record<string, any> | undefined
let editor: Awaited<ReturnType<typeof h.member>>
const as = () => ({ cookie: editor.cookie, csrf: editor.csrf })

const say = (...calls: Call[]): Step => () => ({ calls })
const done: Step = () => ({ text: 'Decide on the cards.' })
async function ask(steps: Step[], conversationId?: string) {
  fake.script = [...steps, done]
  const r = await call('POST', `${CHAT}/production`, { body: { message: 'Go', ...(conversationId ? { conversationId } : {}) }, ...as() })
  assert.equal(r.status, 200, r.text)
  const events = r.text.split('\n\n').filter((b: string) => b.trim()).map((b: string) => ({ event: /^event: (.*)$/m.exec(b)?.[1], data: JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? 'null') }))
  const of = (n: string) => events.filter((e: any) => e.event === n).map((e: any) => e.data)
  assert.deepEqual(of('error'), [])
  return { conversationId: of('conversation')[0].id as string, proposals: of('proposal').map((x: any) => x.proposal), calls: of('call').map((x: any) => x.call) }
}
const click = (id: string, conversationId: string, apply?: string[]) => call('POST', `${CHAT}/production/calls/${id}/run`, { body: { conversationId, ...(apply ? { apply } : {}) }, ...as() })
const applyIt = (id: string, conversationId: string) => call('POST', `${CHAT}/production/proposals/${id}/apply`, { body: { conversationId }, ...as() })
const stored = async (conversationId: string) => (await call('GET', `${CHAT}/conversations/${conversationId}`, as())).json.messages.flatMap((m: any) => m.proposals) as any[]
const edit = (id: string, title: string): Call => ({ name: 'propose_edit', args: { documentId: id, set: { title }, summary: `Title: ${title}` } })
const publish = (...ids: string[]): Call => ({ name: 'publish', args: { ids } })
async function run(steps: Step[]) {
  fake.script = [...steps, () => ({ text: 'Done.' })]
  const r = await call('POST', RUNS, { body: { agent: 'writer', task: 'Work' }, ...as() })
  assert.equal(r.status, 202, r.text)
  const id = r.json.run.id as string
  await agentRunner(app).runToEnd(id)
  return id
}
const report = async (id: string) => (await call('GET', `${RUNS}/${id}`, as())).json.report
const decide = async (id: string, decision: string, dryRun = false) => (await call('POST', `${T}/decide`, { body: { ids: [id], decision, ...(dryRun ? { dryRun } : {}) }, ...as() })).json.results[0]
const openOf = async (kind: string) => (await call('GET', `${T}?kind=${kind}`, as())).json.tasks as any[]

before(async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true, name: 'Ada' })
  const schema = { types: [{ name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'intro', type: 'string' }] },
    { name: 'story', type: 'document', title: 'Story', fields: [{ name: 'headline', type: 'string', localized: true }, { name: 'intro', type: 'string' }] }] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  const docs = ['c1', 'c2', 'c3', 'c4', 'r1', 'r2', 'r3', 'r4'].map((id) => ({ createOrReplace: { _id: id, _type: 'post', title: `Old ${id}` } }))
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: docs } })).status, 200)
  editor = await h.member('editor@order.test', 'editor')
  const a = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { enabled: true, name: 'Writer', slug: 'writer', role: 'editor', tools: { toolsets: ['core'] } } })
  assert.equal(a.status, 201, a.text)
})

test('what a call publishes, in every form of a publish', () => {
  const ids = (tool: string, args: Record<string, unknown>) => publishTargets(tool, args).map((t) => `${t.dataset ?? ''}/${t.id}`)
  assert.deepEqual(ids('publish', { ids: ['drafts.a', 'b'] }), ['/a', '/b'])
  assert.deepEqual(ids('publish', { ids: ['a'], dryRun: true }), [])
  assert.deepEqual(ids('run_document_actions', { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'a', draftId: 'drafts.a' }, { actionType: 'sanity.action.document.unpublish', publishedId: 'b' }] }), ['/a'])
  assert.deepEqual(ids('run_bulk_action', { action: 'publish', ids: ['a'], dataset: 'staging' }), ['staging/a'])
  assert.deepEqual(ids('run_bulk_action', { action: 'trash', ids: ['a'] }), [])
  assert.deepEqual(ids('schedule_document', { documentId: 'a', at: 'x' }), ['/a'])
  assert.deepEqual(ids('unpublish', { ids: ['a'] }), [])
  const api = (path: string, body: unknown) => ids('call_api', { method: 'POST', path, body })
  assert.deepEqual(api('/p/x/v1/data/bulk/production', { action: 'publish', ids: ['a'] }), ['production/a'])
  assert.deepEqual(api('/p/x/v1/data/actions/production', { actions: [{ actionType: 'publish', id: 'a' }] }), ['production/a'])
  assert.deepEqual(api('/p/x/v1/schedules/production', { documentId: 'a' }), ['production/a'])
  assert.deepEqual(api('/v1/projects/x/tasks/decide', { decision: 'publish', ids: ['review:production:a'] }), ['production/a'])
  assert.deepEqual(api('/v1/projects/x/tasks/decide', { decision: 'approve', ids: ['review:production:a'] }), [])
})

test('change it and publish it: the publish alone is refused, "Apply and publish" does both in order', async () => {
  const c = await ask([say(edit('c1', 'New c1')), say(publish('c1'))])
  const [p] = c.proposals, [card] = c.calls
  assert.deepEqual(card.publishes, ['c1'], 'the card knows which document it publishes')
  assert.match(String(fake.requests.at(-1)!.messages.at(-1)!.content), /applies it and publishes in one click/)
  const alone = await click(card.approvalId, c.conversationId)
  assert.equal(alone.status, 409, alone.text)
  assert.equal(alone.json.error.code, 'proposal_pending')
  assert.deepEqual(alone.json.error.details.proposals.map((x: any) => x.id), [p.id])
  assert.equal((await click(card.approvalId, c.conversationId, ['someone-elses'])).json.error.code, 'proposal_pending', 'only the change the person saw')
  assert.equal(live('c1')!.title, 'Old c1')
  const both = await click(card.approvalId, c.conversationId, [p.id])
  assert.equal(both.status, 200, both.text)
  assert.equal(both.json.status, 'ran')
  assert.deepEqual(both.json.applied, [p.id])
  assert.equal(live('c1')!.title, 'New c1')
  assert.equal((await stored(c.conversationId))[0].status, 'applied')
})

test('the order holds whichever card came first; a decided change unlocks the publish; another document is not held back', async () => {
  const c = await ask([say(publish('c2'), publish('c3')), say(edit('c2', 'New c2'))])
  const [c2, c3] = c.calls
  assert.equal((await click(c2.approvalId, c.conversationId)).json.error.code, 'proposal_pending')
  assert.notEqual((await click(c3.approvalId, c.conversationId)).status, 409, 'c3 has no change waiting')
  assert.equal((await applyIt(c.proposals[0].id, c.conversationId)).status, 200)
  const r = await click(c2.approvalId, c.conversationId)
  assert.equal(r.json.status, 'ran', r.text)
  assert.equal(live('c2')!.title, 'New c2')
})

test('a change nobody applied in time does not let the old text go live', async () => {
  const c = await ask([say(edit('c3', 'New c3')), say(publish('c3'))])
  stmt(app.admin.db, 'UPDATE ai_proposals SET expires_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', c.proposals[0].id)
  const r = await click(c.calls[0].approvalId, c.conversationId, [c.proposals[0].id])
  assert.equal(r.status, 409, r.text)
  assert.match(r.json.error.message, /expired/)
  assert.equal(live('c3')!.title, 'Old c3')
})

test('a newer proposal for the same document replaces the undecided one, over the API too', async () => {
  const one = await ask([say({ name: 'propose_edit', args: { documentId: 'c4', set: { title: 'First', intro: 'An intro' }, summary: 'One' } })])
  const two = await ask([say(edit('c4', 'Second'))], one.conversationId)
  const [old] = one.proposals, [next] = two.proposals
  assert.deepEqual(next.replaces, [old.id])
  assert.match(String(fake.requests.at(-1)!.messages.at(-1)!.content), /Only that one changed intro/, 'the model hears what would get lost')
  const cards = await stored(one.conversationId)
  assert.deepEqual(cards.map((x) => [x.status, x.replacedBy ?? null]), [['discarded', next.id], ['pending', null]])
  const r = await applyIt(old.id, one.conversationId)
  assert.equal(r.status, 409)
  assert.equal(r.json.error.code, 'proposal_replaced')
  assert.equal(draft('c4'), undefined)
  assert.equal((await applyIt(next.id, one.conversationId)).status, 200)
  assert.equal(draft('c4')!.title, 'Second')
  // Another conversation's proposals are its own.
  const other = await ask([say(edit('c4', 'Elsewhere'))])
  assert.equal(other.proposals[0].replaces, undefined)
})

test('a corrected proposal for one new document replaces the first; two different documents both stay', async () => {
  const create = (attributes: Record<string, unknown>, replaces?: string): Call => ({ name: 'propose_create', args: { type: 'post', attributes, summary: 'A post', ...(replaces ? { replaces } : {}) } })
  const c = await ask([say(create({ title: 'Launch' })), say(create({ title: 'launch', intro: 'Fixed' })), say(create({ title: 'Something else' }))])
  assert.deepEqual((await stored(c.conversationId)).map((p) => p.status), ['discarded', 'pending', 'pending'])
  assert.equal(c.proposals[1].documentId, c.proposals[0].documentId, 'the same new document')
  const named = await ask([say(create({ title: 'A better title' }, c.proposals[1].id))], c.conversationId)
  assert.deepEqual(named.proposals[0].replaces, [c.proposals[1].id])
  assert.equal((await stored(c.conversationId)).filter((p) => p.status === 'pending').length, 2)
})

test('a new document is named by its type\'s title field, and a corrected proposal is found by it', async () => {
  const create = (attributes: Record<string, unknown>): Call => ({ name: 'propose_create', args: { type: 'story', attributes, summary: 'A story' } })
  const c = await ask([say(create({ headline: { en: 'Harbour opens' } })), say(create({ headline: { en: 'Harbour opens' }, intro: 'Fixed' })), say(create({ intro: 'No headline yet' }))])
  assert.deepEqual(c.proposals.map((p: any) => p.title), ['Harbour opens', 'Harbour opens', 'New Story'])
  assert.equal(c.proposals[1].documentId, c.proposals[0].documentId, 'the same new document')
  assert.notEqual(c.proposals[2].documentId, c.proposals[0].documentId)
})

test('a run: a replaced proposal closes its task, and a held publish waits for the run\'s proposal', async () => {
  const id = await run([say(edit('r1', 'First')), say(edit('r1', 'Second')), say(publish('r1'))])
  const tasks = (await openOf('ai_proposal')).filter((t) => t.details.runId === id)
  assert.equal(tasks.length, 1)
  const all = (await call('GET', `${T}?kind=ai_proposal&status=closed`, as())).json.tasks.filter((t: any) => t.details.runId === id)
  assert.equal(all[0].status, 'cancelled')
  const old = await decide(all[0].id, 'approve')
  assert.equal(old.ok, false)
  assert.equal(old.error.code, 'task_closed')
  assert.match(old.error.message, /newer proposal/)
  const [held] = (await openOf('ai_call')).filter((t) => t.details.runId === id)
  for (const dry of [true, false]) assert.equal((await decide(held.id, 'approve', dry)).error.code, 'proposal_pending')
  assert.equal((await report(id)).waiting.proposals, 1)
  assert.equal((await decide(tasks[0].id, 'approve')).ok, true)
  assert.equal((await decide(held.id, 'approve', true)).ok, true)
  assert.equal((await decide(held.id, 'reject')).ok, true)
  await agentRunner(app).runToEnd(id)
})

test('a continued run is the same work: its proposal replaces the stopped run\'s, and its publish waits for one left open', async () => {
  assert.equal((await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { enabled: true, name: 'Short', slug: 'short', role: 'editor', tools: { toolsets: ['core'] }, limits: { maxSteps: 2 } } })).status, 201)
  fake.script = [say(edit('r3', 'First')), say(edit('r4', 'Kept open')), done]
  const start = await call('POST', RUNS, { body: { agent: 'short', task: 'Work' }, ...as() })
  await agentRunner(app).runToEnd(start.json.run.id)
  fake.script = [say(edit('r3', 'Second')), say(publish('r4')), done]
  const next = await call('POST', `${RUNS}/${start.json.run.id}/continue`, { body: {}, ...as() })
  assert.equal(next.status, 202, next.text)
  await agentRunner(app).runToEnd(next.json.run.id)
  const open = (await openOf('ai_proposal')).map((t) => t.document?.id).filter((id) => id === 'r3' || id === 'r4').sort()
  assert.deepEqual(open, ['r3', 'r4'], 'one proposal per document')
  const [held] = (await openOf('ai_call')).filter((t) => t.details.runId === next.json.run.id)
  assert.equal((await decide(held.id, 'approve')).error.code, 'proposal_pending')
  assert.equal((await decide(held.id, 'reject')).ok, true)
  await agentRunner(app).runToEnd(next.json.run.id)
  assert.equal(live('r4')!.title, 'Old r4')
})

test('reverting a run closes everything it asked for; the run page counts the same drafts as the Inbox', async () => {
  const id = await run([say({ name: 'edit_document', args: { id: 'r2', set: { intro: 'By the agent' } } }, { name: 'create_document', args: { type: 'post', attributes: { title: 'Made by the run' } } }), say(edit('c1', 'Later'))])
  const reviews = (await openOf('draft_review')).filter((t) => t.details.agent?.aiRunId === id)
  assert.equal(reviews.length, 2)
  const rep = await report(id)
  assert.equal(rep.waiting.drafts, 2)
  assert.equal(rep.waiting.proposals, 1)
  assert.equal(rep.outcome, 'review')
  assert.deepEqual(rep.waiting.items.filter((w: any) => w.kind === 'draft').map((w: any) => w.taskId).sort(), reviews.map((t) => t.id).sort())
  const [prop] = (await openOf('ai_proposal')).filter((t) => t.details.runId === id)
  const r = await call('POST', `${RUNS}/${id}/revert`, { body: {}, ...as() })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.closed, { proposals: 1, calls: 0 })
  assert.equal(draft('r2'), undefined)
  assert.equal((await openOf('draft_review')).filter((t) => reviews.some((x) => x.id === t.id)).length, 0)
  for (const t of [...reviews, prop]) for (const d of ['approve', 'publish']) assert.equal((await decide(t.id, d)).ok, false, `${t.id} ${d}`)
  assert.equal(live('r2')!.intro, undefined)
  const after = (await report(id)).waiting
  assert.deepEqual([after.drafts, after.proposals, after.approvals], [0, 0, 0])
})
