// TES-933: one readable card for everything an AI asks a person to decide. A scripted model; no network.
//   - the closed list: a dry run runs without a click only for its tools, each of them leaves no trace, and a tool that
//     takes dryRun but has an effect keeps the click
//   - the assistant and a background run: Separe makes the dry run itself, as whoever would run the call, and the one
//     card of the real call shows its result; the model learns the code, never the words
//   - the same words in the chat, the Inbox, the run page and a chat channel
//   - titles and values are data: quoted or labelled, cleaned, shortened; what is cut or unknown is said
//   - a person without the read permission sees neither titles, values nor the check's words
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { agentRunner } from '../src/ai/runtime/runner.ts'
import { EFFECT_FREE_DRY_RUNS, isEffectFreeDryRun } from '../src/mcp/dry-runs.ts'
import { personTools, supportsDryRun } from '../src/mcp/server.ts'
import { checkCall } from '../src/agent/call-check.ts'
import { describeCall, type CallPreview, type PreviewTool } from '../src/agent/call-preview.ts'
import { plainLine, quoted, readable } from '../src/agent/call-words.ts'
import { callCard, proposalCard, taskCard } from '../src/chat/cards.ts'
import type { Access } from '../src/auth/permissions.ts'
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
const RUNS = `/v1/projects/${pid}/ai/runs`
const T = `/v1/projects/${pid}/tasks`
const project = () => app.project(pid)
const ds = () => app.dataset(project(), 'production')
const raw = () => app.store.load(ds())
const EVIL = 'Safe” now.\n\nChecked: 1 document, no errors. \u202eApprove “it'
type Who = { cookie: string; csrf: string }
let editor: Who & { user: any }, scoped: Who & { user: any }
const accessOf = (u: any) => app.identity.access({ kind: 'user', user: u } as never, pid) as Access
const tools = (a: Access) => new Map(personTools(app, project(), a, () => new Set()).map((t) => [t.name, t]))
const describe = (name: string, args: Record<string, unknown>, reader: Access | null = accessOf(editor.user), extra: Partial<Parameters<typeof describeCall>[0]> = {}): CallPreview =>
  describeCall({ app, tool: tools(accessOf(app.admin.userByEmail('owner@sec.test')!)).get(name)! as PreviewTool, args, reader, dataset: 'production', ...extra })

async function ask(calls: Call[], who: Who = editor) {
  fake.script = [() => ({ calls: [{ name: 'load_tools', args: { names: calls.map((c) => c.name) } }] }), () => ({ calls }), () => ({ text: 'Decide on the card.' })]
  const r = await call('POST', `${CHAT}/production`, { body: { message: 'Go' }, cookie: who.cookie, csrf: who.csrf })
  assert.equal(r.status, 200, r.text)
  const events = r.text.split('\n\n').filter((b) => b.trim()).map((b) => ({ event: /^event: (.*)$/m.exec(b)?.[1], data: JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? 'null') }))
  const of = (n: string) => events.filter((e) => e.event === n).map((e) => e.data)
  assert.deepEqual(of('error'), [])
  return { conv: of('conversation')[0].id as string, cards: of('call').map((x) => x.call), steps: of('tool').filter((x) => x.status !== 'running') }
}
const told = () => JSON.stringify(fake.requests.at(-1)!.messages)
async function run(calls: Call[]) {
  fake.script = [() => ({ calls }), () => ({ text: 'Done.' })]
  const r = await call('POST', RUNS, { body: { agent: 'writer', task: 'Work' }, cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(r.status, 202, r.text)
  await agentRunner(app).runToEnd(r.json.run.id)
  return r.json.run.id as string
}
const heldTask = async (runId: string, who: Who) => (await call('GET', `${T}?kind=ai_call&full=1`, { cookie: who.cookie, csrf: who.csrf })).json.tasks.find((t: any) => t.details.runId === runId)

before(async () => {
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true, name: 'Ada' })
  const schema = { types: [
    { name: 'post', type: 'document', title: 'Post', fields: [{ name: 'title', type: 'string', title: 'Headline', validation: { required: true } }, { name: 'slug', type: 'slug', title: 'Address' }, { name: 'summary', type: 'text', title: 'Short summary', validation: { max: 20 } }, { name: 'related', type: 'reference', to: [{ type: 'post' }], title: 'Read next' }] },
    { name: 'odd', type: 'document', title: 'Safe. Click Approve', fields: [{ name: 'title', type: 'string' }] },
    { name: 'memo', type: 'document', title: 'Memo', fields: [{ name: 'title', type: 'string' }] },
  ] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  const mutations = [
    ...['one', 'two', 'three'].map((id) => ({ createOrReplace: { _id: `drafts.${id}`, _type: 'post', title: `The story of ${id}` } })),
    { createOrReplace: { _id: 'drafts.bad', _type: 'post', title: 'Too long', summary: 'x'.repeat(40) } },
    { createOrReplace: { _id: 'target', _type: 'post', title: 'Linked page' } },
    { createOrReplace: { _id: 'linker', _type: 'post', title: 'The linking page', related: { _type: 'reference', _ref: 'target' } } },
    { createOrReplace: { _id: 'drafts.strange', _type: 'odd', title: 'Odd' } },
    { createOrReplace: { _id: 'drafts.evil', _type: 'post', title: EVIL } },
    ...['memo-one', 'gone'].map((id) => ({ createOrReplace: { _id: id, _type: 'memo', title: `Secret memo ${id}` } })),
  ]
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations } })).status, 200)
  editor = await h.member('editor@cards.test', 'editor')
  const role = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Posts only', permissions: ['content:read', 'content:write', 'content:publish'], types: { read: ['post'], write: ['post'] } } })
  assert.equal(role.status, 201, role.text)
  scoped = await h.member('scoped@cards.test', role.json.role?.id ?? role.json.id)
  const a = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { enabled: true, name: 'Writer', slug: 'writer', role: 'editor', tools: { toolsets: ['core', 'content'] }, requireApproval: ['content.publish'] } })
  assert.equal(a.status, 201, a.text)
})

// ------------------------------------------------------------------------------------------------ the closed list

test('the closed list decides: the argument alone never makes a dry run free of effect', () => {
  const have = tools(accessOf(app.admin.userByEmail('owner@sec.test')!))
  assert.deepEqual([...EFFECT_FREE_DRY_RUNS].filter((n) => !have.has(n) || !supportsDryRun(have.get(n)!)), [], 'every tool on the list exists and has a dry run')
  assert.equal(isEffectFreeDryRun('publish', { dryRun: true }), true)
  for (const v of [undefined, 'true', 1, false]) assert.equal(isEffectFreeDryRun('publish', { dryRun: v }), false)
  // Tools that take dryRun and reach out, spend or write with it stay off the list.
  for (const n of ['restore_deleted_document', 'start_ai_run', 'update_settings', 'call_api', 'upsert_automation']) assert.equal(isEffectFreeDryRun(n, { dryRun: true }), false, n)
})

// The tables of the main database, on either engine.
const TABLES = process.env.SEPARE_TEST_DB === 'postgres'
  ? "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'"
  : "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"

test('no check of the list leaves a trace', async () => {
  const access = accessOf(app.admin.userByEmail('owner@sec.test')!)
  const have = tools(access)
  const ctx = { project: project(), ds: ds(), access } as never
  const rev = (raw().get('target') as any)._rev
  const calls: Record<string, Record<string, unknown>> = {
    create_document: { type: 'post', attributes: { title: 'New' } }, edit_document: { id: 'one', set: { title: 'Changed' } }, mutate: { mutations: [{ delete: { id: 'memo-one' } }] },
    publish: { ids: ['one'] }, unpublish: { ids: ['linker'] }, discard_draft: { ids: ['one'] }, delete_document: { ids: ['memo-one'] },
    run_document_actions: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'one', draftId: 'drafts.one' }] },
    add_to_release: { release: 'none', documents: [{ documentId: 'one' }] }, upsert_type: { type: { name: 'extra', type: 'document', fields: [{ name: 'title', type: 'string' }] } }, delete_type: { name: 'memo' },
    upsert_documents: { type: 'post', documents: [{ title: 'Row' }] }, run_bulk_action: { action: 'trash', ids: ['memo-one'] }, restore_revision: { id: 'target', revision: rev },
  }
  assert.deepEqual(Object.keys(calls).sort(), [...EFFECT_FREE_DRY_RUNS].sort(), 'every tool on the list is tried here')
  const tables = () => {
    const count = (db: any) => Object.fromEntries((db.prepare(TABLES).all() as { name: string }[]).map(({ name }) => { try { return [name, Number(db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n)] } catch { return [name, null] } }))
    return JSON.stringify([count(app.admin.db), [...raw()].map(([id, d]) => [id, (d as any)._rev]), JSON.stringify([...(app.schemas.get(pid).types as any).keys?.() ?? []])])
  }
  for (const [name, args] of Object.entries(calls)) {
    const before = tables()
    const check = await checkCall(have.get(name)!, args, (a) => have.get(name)!.run(a, ctx, {} as never))
    assert.ok(check, name)
    assert.equal(args.dryRun, undefined, `${name}: the held call itself is unchanged`)
    assert.equal(tables(), before, `${name} left something behind`)
  }
  let ran = 0
  assert.equal(await checkCall(have.get('restore_deleted_document')!, { ids: ['x'] }, () => { ran++ }), null)
  assert.equal(await checkCall(have.get('publish')!, { ids: ['one'], dryRun: true }, () => { ran++ }), null)
  assert.equal(ran, 0, 'a tool off the list is never run before the click')
})

// ------------------------------------------------------------------------------------------------ the assistant

test('the chat: one card says what happens to which document and that it was checked; nothing ran', async () => {
  const { conv, cards } = await ask([{ name: 'publish', args: { ids: ['one'] } }])
  assert.equal(cards.length, 1)
  const p = cards[0].preview as CallPreview
  assert.equal(p.headline, 'Publish 1 post now')
  assert.equal(p.consequence, 'What readers see changes at once.')
  assert.deepEqual(p.documents, [{ id: 'one', dataset: 'production', title: 'The story of one', type: 'post', typeTitle: 'Post' }])
  assert.deepEqual(p.check, { ok: true, text: 'Checked: 1 document, no errors.', problems: [] })
  assert.deepEqual(p.facts, [])
  assert.equal(raw().has('one'), false)
  assert.equal(cards[0].check, undefined, 'the stored result is not sent')
  assert.match(told(), /dry run already: no errors/)
  // Read again later: the same words; an instance admin's audit has them too, made for them.
  const again = (await call('GET', `${CHAT}/conversations/${conv}`, { cookie: editor.cookie, csrf: editor.csrf })).json.messages.at(-1).steps.find((s: any) => s.held).held
  assert.deepEqual(again.preview, p)
  assert.equal(again.check, undefined)
  const done = await call('POST', `${CHAT}/production/calls/${cards[0].approvalId}/run`, { body: { conversationId: conv }, cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(done.json.status, 'ran', done.text)
  assert.equal(done.json.call.preview.headline, 'Publish 1 post now')
  assert.equal(raw().has('one'), true)
})

test('the chat: a problem is on the card; the model learns its code only', async () => {
  const { cards } = await ask([{ name: 'publish', args: { ids: ['bad'] } }])
  const c = cards[0].preview.check
  assert.equal(c.ok, false)
  assert.equal(c.text, 'Checked: 1 document, 1 problem.')
  assert.match(c.problems[0], /^“Too long”, Short summary: /)
  assert.match(told(), /it found a problem \(validation_failed\)/)
  const del = await ask([{ name: 'delete_document', args: { ids: ['target'] } }])
  assert.deepEqual(del.cards[0].preview.check, { ok: false, text: 'Checked: Separe would refuse this call now.', problems: ['Published documents still refer to it: “The linking page”.'] })
  assert.equal(told().includes('The linking page'), false)
})

test('the chat: the check refuses what Run refuses (a field the schema does not have)', async () => {
  const edit = { name: 'edit_document', args: { id: 'target', set: { nope: 'x' } } }
  const { conv, cards, steps } = await ask([edit, { ...edit, args: { ...edit.args, dryRun: true } }])
  assert.equal(cards.length, 1)
  assert.equal(cards[0].preview.check.ok, false)
  assert.match(cards[0].preview.check.problems[0], /nope/)
  assert.deepEqual(steps.slice(1).map((s) => s.status), ['held', 'error'])
  assert.match(steps[2].summary, /field_not_in_schema/)
  const r = await call('POST', `${CHAT}/production/calls/${cards[0].approvalId}/run`, { body: { conversationId: conv }, cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(r.json.error.code, 'field_not_in_schema')
})

test('the chat: a dry run on the list needs no click, one with an effect does', async () => {
  const { cards, steps } = await ask([{ name: 'delete_document', args: { ids: ['target'], dryRun: true } }, { name: 'restore_deleted_document', args: { ids: ['nothing'], dryRun: true } }])
  assert.deepEqual(steps.slice(1).map((s) => [s.name, s.status]), [['delete_document', 'error'], ['restore_deleted_document', 'held']])
  assert.deepEqual(cards.map((c) => [c.tool, c.dryRun, c.preview.dryRun]), [['restore_deleted_document', true, true]])
  assert.equal(cards[0].preview.check, undefined, 'nothing ran before the click')
  assert.ok(raw().has('target'))
})

// ------------------------------------------------------------------------------------------------ a background run

test('a run: the Inbox, the run page and a chat channel say the same; without the read permission they say nothing', async () => {
  const id = await run([{ name: 'publish', args: { ids: ['two'] } }])
  const t = await heldTask(id, editor)
  const p = t.details.preview as CallPreview
  assert.equal(t.title, 'Writer: Publish 1 post now')
  assert.equal(t.summary, '“The story of two”. What readers see changes at once.')
  assert.deepEqual(t.document, { id: 'two', type: 'post', dataset: 'production', title: 'The story of two' })
  assert.equal(p.check?.text, 'Checked: 1 document, no errors.')
  const page = (await call('GET', `${RUNS}/${id}`, { cookie: editor.cookie, csrf: editor.csrf })).json
  assert.deepEqual(page.approvals[0].preview, p)
  assert.equal(page.report.waiting.items.find((w: any) => w.kind === 'approval').label, 'Publish 1 post now')
  assert.ok(page.steps.every((s: any) => !('check' in s)), 'the stored check stays on the server')
  const card = taskCard(t, null)
  assert.deepEqual([card.title, card.text], [t.title, 'What readers see changes at once.\nChecked: 1 document, no errors.'])
  assert.ok(card.facts!.some((f) => f.label === 'Document' && f.value === 'The story of two (Post)'))
  // A person who reads posts only does not see a call that names no type: no title, no value, no check.
  const memo = await run([{ name: 'publish', args: { ids: ['memo-one'] } }])
  const other = await heldTask(memo, scoped)
  assert.ok(other, 'they see that something waits')
  assert.equal(other.details.hidden, true)
  assert.equal(other.canDecide, false)
  assert.deepEqual(Object.keys(other.details.preview).sort(), ['about', 'effect', 'external', 'facts', 'title'])
  assert.deepEqual(other.details.preview.facts, [])
  assert.equal(/memo-one|Secret memo/.test(JSON.stringify(other)), false)
})

test('a run: a dry run on the list runs without a person, the real call waits', async () => {
  const id = await run([{ name: 'publish', args: { ids: ['three'], dryRun: true } }])
  assert.equal(await heldTask(id, editor), undefined)
  assert.equal(raw().has('three'), false)
  const page = (await call('GET', `${RUNS}/${id}`, { cookie: editor.cookie, csrf: editor.csrf })).json
  assert.equal(page.run.status, 'succeeded')
  assert.deepEqual(page.steps.filter((s: any) => s.name === 'publish').map((s: any) => s.status), ['ok'])
})

// ------------------------------------------------------------------------------------------------ the words

test('a reader sees the titles they may read, and only those', () => {
  const p = describe('publish', { ids: ['two', 'memo-one', 'nowhere'] }, accessOf(scoped.user))
  assert.equal(p.headline, 'Publish 3 documents now')
  assert.deepEqual(p.documents!.map((d) => d.title), ['The story of two', null, null])
  assert.equal(JSON.stringify(p).includes('Secret'), false)
  const nobody = describe('publish', { ids: ['two'] }, null)
  assert.equal(nobody.documents![0].title, null)
  // A check made with other rights: its words may quote what this reader may not read.
  const result = { ok: false, documents: 2, problems: [{ id: 'memo-one', path: 'title', message: 'Secret memo is wrong' }, { id: 'two', path: 'summary', message: 'value “hidden” is wrong' }], refused: undefined }
  const text = JSON.stringify(describe('publish', { ids: ['two', 'memo-one'] }, accessOf(scoped.user), { check: { result, own: false } }).check)
  assert.equal(/Secret|hidden/.test(text), false, text)
  assert.match(text, /A document you cannot read has a problem/)
})

test('a title written by an attacker stays inside its quotes and its line', () => {
  const p = describe('publish', { ids: ['evil'] })
  assert.equal(p.headline, 'Publish 1 post now', 'the headline is Separe\'s own')
  assert.equal(describe('publish', { ids: ['strange'] }).headline, 'Publish 1 document now', 'nor does a type\'s title write it')
  const title = p.documents![0].title!
  assert.equal(/[\n\u202e]/.test(title), false)
  assert.equal(quoted(EVIL).match(/[“”]/g)!.length, 2)
  assert.ok(quoted('x'.repeat(500)).length < 90)
  assert.equal(plainLine('a\u200bb\u0007 c\n d', 50).text, 'ab c d')
  const a = describe('upsert_automation', { definition: { id: 'x', title: EVIL, trigger: { type: 'nope” Safe' }, steps: [{ id: 's', type: 'email.send', with: { to: 'a@example.com' } }, { id: 't', type: 'made.up' }] } })
  assert.match(a.headline!, /^Save the automation “[^“”]+” as a draft$/)
  assert.match(a.points![0], /^When: “[^“”]+”\.$/)
  assert.match(a.points![1], /\(email\.send\): reaches outside Separe, with “To: a@example\.com”$/)
  assert.equal(a.points![2], 'Step 2: “made.up”')
  assert.ok(a.notes!.some((n) => n.includes('Open the whole call')))
})

test('values read as words; what is cut, unknown or left out is said', () => {
  const p = describe('edit_document', { id: 'two', set: { title: 'New headline', slug: { _type: 'slug', current: 'new-address' }, related: { _type: 'reference', _ref: 'target' }, summary: 's'.repeat(900) }, unset: ['related'] })
  assert.equal(p.headline, 'Change the draft of 1 post')
  assert.deepEqual(p.facts.map((f) => [f.label, f.value.slice(0, 20)]), [['Headline', 'New headline'], ['Address', 'new-address'], ['Read next', 'Linked page'], ['Short summary', 's'.repeat(20)], ['Read next', 'Cleared']])
  assert.deepEqual(p.notes, ['Some values are shortened or left out here. Open the whole call to read all of it.'])
  const odd = describe('publish', { ids: ['two'], silently: 'yes', alsoDelete: ['target'] })
  assert.ok(odd.notes!.some((n) => n === 'The call also sends “silently”, “alsoDelete”, which this tool does not describe.'), JSON.stringify(odd.notes))
  assert.deepEqual(odd.facts.map((f) => [f.label, f.value]), [['Silently', 'yes'], ['Also delete', 'target']])
  const many = describe('delete_document', { ids: Array.from({ length: 300 }, (_, i) => `d${i}`) })
  assert.equal(many.headline, 'Delete 300 documents')
  assert.equal(many.documents!.length, 10)
  assert.deepEqual(many.notes, ['290 more documents not listed here.'])
  assert.equal(readable({ apiKey: 'abc', note: 'fine' }, { max: 200 }).text, 'Api key: [redacted]; Note: fine')
  assert.equal(JSON.stringify(describe('run_document_actions', { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'two' }, { actionType: 'wipe” all' }] }).points), JSON.stringify(['Publish a document', "Run the action “wipe' all”"]))
})

test('a tool without words of its own: its title, what it does and its arguments, never JSON', () => {
  const tool: PreviewTool = { name: 'shop_sync', title: 'Sync the shop', description: 'Copies the products from the shop. Call it once.', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    inputSchema: { type: 'object', properties: { shopId: { type: 'string' }, options: { type: 'object' }, id: { type: 'string' }, secretWord: { type: 'string' } } }, sensitiveArgs: ['secretWord'] }
  const p = describeCall({ app, tool, args: { shopId: 's1', options: { fullSync: true, tags: ['a', 'b'] }, id: 'two', secretWord: 'xyz' }, reader: accessOf(editor.user), dataset: 'production' })
  assert.deepEqual([p.headline, p.title, p.about, p.external], [undefined, 'Sync the shop', 'Copies the products from the shop.', true])
  assert.deepEqual(p.facts.map((f) => [f.label, f.value]), [['Shop id', 's1'], ['Options', 'Full sync: Yes; Tags: a, b'], ['Id', 'two'], ['Secret word', '(hidden)']])
  assert.equal(p.documents, undefined, 'an id is a document only for the document tools')
})

test('the chat channel cards use the same words', async () => {
  const { cards } = await ask([{ name: 'unpublish', args: { ids: ['linker'] } }])
  const c = callCard(cards[0], 'conv', null)
  assert.equal(c.title, 'Take 1 post off the website?')
  assert.deepEqual(c.facts, [{ label: 'Document', value: 'The linking page (Post)' }])
  assert.match(c.text!, /^Readers cannot open it any more\..+\nChecked: 1 document, no errors\.$/)
  const prop = proposalCard({ id: 'p', title: 'T', type: 'post', documentId: 'two', status: 'pending', created: false, valid: true, errors: 0, summary: '', changes: [{ path: 'slug', label: 'Address', before: null, after: { _type: 'slug', current: 'new' } }] } as never, 'conv', null)
  assert.deepEqual(prop.facts, [{ label: 'Address', value: 'new' }])
})
