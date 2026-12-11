// TES-770 / TES-772: the AI parts of the editor's daily work, with a scripted stand-in model (no network, no cost).
//  - Write summary on a release: the facts (added, changed, removed, notable field changes), the model's draft, the plain
//    sentence about versions the caller cannot read, storing the edited text (release.edit metadata.summary), the
//    permission and module denials, and the MCP tool with its annotations.
//  - Save as action: a saved action drafted from your own conversation (or a transcript), checked like a save (a field it
//    cannot write falls back to the document, with a note), never saved; someone else's conversation is 404, a reader 403.
//  - Delegate to an agent: a run handed documents (stored, named in its task with their titles, found by the editor's
//    chip query), the starter must be able to read each (404), at most 50 (422); start_ai_run takes documents.
//  - Continue in chat: a message about an agent run or an automation run has the run in its context, read with the
//    person's access (someone else's run is 404), stored with the message; a tainted run taints the chat.
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { agents } from '../src/agent/index.ts'
import { agentRunner, handedText } from '../src/ai/runtime/runner.ts'
import { RunStore } from '../src/ai/runtime/store.ts'
import { setBuiltin } from '../src/ai/agents.ts'
import { assistant } from '../src/ai/assistant/service.ts'
import { releases } from '../src/releases/service.ts'
import { draftReleaseSummary, unreadableSentence } from '../src/ai/release-summary.ts'
import type { ChatEvent, ChatRequest, LlmProvider, LlmRequest } from '../src/ai/provider.ts'
import type { Ctx } from '../src/content/service.ts'

/** The stand-in model: `complete` answers from the system prompt's job; `chat` follows a script (default: "Done."). */
class StandIn implements LlmProvider {
  name = 'stand-in'
  model = 'stand-in-1'
  completes: LlmRequest[] = []
  chats: ChatRequest[] = []
  actionDraft: Record<string, unknown> = {}
  async complete(req: LlmRequest) {
    this.completes.push(req)
    const output = req.system.includes('summary of a content release') ? { summary: 'This release adds a new post and rewrites the welcome title.' }
      : req.system.includes('saved AI action') ? this.actionDraft : {}
    return { output, usage: { inputTokens: 50, outputTokens: 20, costUsd: 0.0002 }, model: this.model }
  }
  async *chat(req: ChatRequest): AsyncGenerator<ChatEvent> {
    this.chats.push(JSON.parse(JSON.stringify({ ...req, signal: undefined })))
    yield { type: 'text', text: 'Done.' }
    yield { type: 'done', result: { stopReason: 'end', model: this.model, provider: this.name, message: { role: 'assistant', content: 'Done.' },
      usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.0001 }, raw: { stopReason: 'x', usage: {} } } }
  }
}

const model = new StandIn()
const h = await securityHarness()
const { app, call, pid } = h
agents(app).setProvider(model)
after(() => { agents(app).resetProvider(); h.cleanup() })
const runner = agentRunner(app)
const api = `/p/${pid}/v1`
const R = `/v1/projects/${pid}/ai/runs`
type Who = { cookie: string; csrf: string }
const as = (w: Who) => ({ cookie: w.cookie, csrf: w.csrf })
let editor: Who & { user: { id: string } }, viewer: Who & { user: { id: string } }, editor2: Who & { user: { id: string } }
let rel = ''
const act = (actions: unknown[], who?: Who) => call('POST', `${api}/data/actions/production`, { body: { actions }, ...(who ? as(who) : {}) })
let rpc = 0
async function mcp(token: string, name: string, args: Record<string, unknown>) {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } } })).json
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}
async function toolList(token: string) {
  return (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method: 'tools/list', params: {} } })).json.result.tools as { name: string; annotations: Record<string, unknown> }[]
}
/** One assistant turn (SSE); the events by name. */
async function ask(body: Record<string, unknown>, who: Who) {
  const r = await call('POST', `${api}/ai/assistant/production`, { body, ...as(who) })
  const events = r.headers.get('content-type')?.includes('text/event-stream')
    ? r.text.split('\n\n').filter((b) => b.trim()).map((b) => ({ event: /^event: (.*)$/m.exec(b)?.[1] ?? '', data: JSON.parse(/^data: (.*)$/m.exec(b)?.[1] ?? 'null') })) : []
  return { ...r, events }
}
const userText = (req: ChatRequest) => { const m = req.messages.at(-1)!; return typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }

before(async () => {
  const schema = { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'excerpt', type: 'text' }, { name: 'rating', type: 'number' }] },
    { name: 'memo', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  ] }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })).status, 200)
  const docs = [{ _id: 'welcome', _type: 'post', title: 'Welcome', excerpt: 'Old intro' }, { _id: 'gone', _type: 'post', title: 'Gone soon' }, { _id: 'm1', _type: 'memo', title: 'Secret memo' }]
  assert.equal((await call('POST', `${api}/data/mutate/production`, { body: { mutations: docs.map((d) => ({ createOrReplace: d })) } })).status, 200)
  app.admin.updateProject(pid, { settings: { ai: { enabled: true, roles: ['owner', 'admin', 'editor'] } } } as never)
  setBuiltin(app, pid, 'assistant', { enabled: true, name: 'Ada' })
  editor = await h.member('editor@editorwork.test', 'editor') as never
  editor2 = await h.member('editor2@editorwork.test', 'editor') as never
  viewer = await h.member('viewer@editorwork.test', 'viewer') as never
  // A release: one new post, a changed title, one post taken offline, and a memo.
  const created = await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'Spring', releaseType: 'asap' } }])
  assert.equal(created.status, 200, created.text)
  rel = created.json.releases[0].id
  for (const a of [
    { actionType: 'sanity.action.document.version.create', publishedId: 'fresh', versionId: `versions.${rel}.fresh`, document: { _type: 'post', title: 'Brand new post', rating: 5 } },
    { actionType: 'sanity.action.document.version.create', publishedId: 'welcome', versionId: `versions.${rel}.welcome`, document: { _type: 'post', title: 'Welcome, spring', excerpt: 'Old intro' } },
    { actionType: 'sanity.action.document.version.unpublish', publishedId: 'gone', versionId: `versions.${rel}.gone` },
    { actionType: 'sanity.action.document.version.create', publishedId: 'm1', versionId: `versions.${rel}.m1`, document: { _type: 'memo', title: 'Secret memo v2' } },
  ]) assert.equal((await act([a])).status, 200)
})

// ------------------------------------------------------------------------------------------------ Write summary

test('release summary facts: added, changed (the notable fields first, values cut short), removed', () => {
  const ctx: Ctx = { project: app.project(pid), ds: app.dataset(app.project(pid), 'production'), access: app.identity.access({ kind: 'user', user: app.admin.userByEmail('owner@sec.test')! }, pid) }
  const f = releases(app).summaryFacts(ctx, rel)
  assert.equal(f.unreadable, 0)
  const by = Object.fromEntries(f.documents.map((d) => [d.id, d]))
  assert.equal(by.fresh.change, 'added')
  assert.deepEqual(by.fresh.fields.map((x) => `${x.op}:${x.path}`), ['added:title', 'added:rating'], 'top-level text first')
  assert.equal(by.welcome.change, 'changed')
  assert.deepEqual(by.welcome.fields, [{ path: 'title', label: 'title', op: 'changed', before: 'Welcome', after: 'Welcome, spring' }])
  assert.equal(by.gone.change, 'removed')
  assert.deepEqual(by.gone.fields, [])
  assert.equal(by.m1.title, 'Secret memo v2')
})

test('Write summary: the model drafts from the facts; versions the caller cannot read are counted and said plainly', async () => {
  const r = await call('POST', `/p/${pid}/v1/releases/production/${rel}/summary/draft`, as(editor))
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.draft.text, 'This release adds a new post and rewrites the welcome title.')
  assert.equal(r.json.draft.unreadable, 0)
  assert.equal(r.json.draft.documents, 4)
  assert.equal(r.json.draft.model, 'stand-in-1')
  const req = model.completes.at(-1)!
  assert.match(req.system, /summary of a content release/)
  assert.match(req.input, /ADDED: post "Brand new post" \(fresh\)/)
  assert.match(req.input, /changed title: before "Welcome", after "Welcome, spring"/)
  assert.match(req.input, /REMOVED: post "Gone soon" \(gone\)/)
  assert.match(req.input, /<separe_data source="release:/, 'the facts are data')
  // A caller who cannot read memos: the memo is counted, never named, and the text says so whatever the model writes.
  const owner = app.admin.userByEmail('owner@sec.test')!
  const base = app.identity.access({ kind: 'user', user: owner }, pid)
  const scoped: Ctx = { project: app.project(pid), ds: app.dataset(app.project(pid), 'production'), access: { ...base, types: { read: ['post'], write: ['post'] } } as never }
  const d = await draftReleaseSummary(app, scoped, rel)
  assert.equal(d.unreadable, 1)
  assert.equal(d.documents, 3)
  assert.ok(d.text.endsWith(unreadableSentence(1)!), d.text)
  assert.ok(!model.completes.at(-1)!.input.includes('Secret memo'), 'an unreadable document never reaches the model')
  assert.match(model.completes.at(-1)!.input, /1 document could not be read/)
})

test('Write summary: denials (no ai:use, no read access, AI module off), an empty release, and storing the edited text', async () => {
  const draft = (who: Who) => call('POST', `/p/${pid}/v1/releases/production/${rel}/summary/draft`, as(who))
  // A viewer's role is not in the AI roles: 403 ai_forbidden with a hint.
  const v = await draft(viewer)
  assert.equal(v.status, 403)
  assert.equal(v.json.error.code, 'ai_forbidden')
  assert.ok(v.json.error.hint)
  // A write-only token (no content:read).
  const noRead = await h.token(['dictionary:register'])
  assert.equal((await call('POST', `/p/${pid}/v1/releases/production/${rel}/summary/draft`, { token: noRead })).status, 403)
  // An empty release.
  const empty = (await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'Empty' } }])).json.releases[0].id
  const e = await call('POST', `/p/${pid}/v1/releases/production/${empty}/summary/draft`)
  assert.equal(e.status, 422)
  assert.equal(e.json.error.code, 'release_empty')
  // Store the edited draft: release.edit with metadata.summary (content:write); the viewer cannot.
  const meta = { text: 'Adds a post, renames the welcome post and takes one post offline.', draftedAt: new Date().toISOString(), model: 'stand-in-1', unreadable: 0 }
  assert.equal((await act([{ actionType: 'sanity.action.release.edit', releaseId: rel, patch: { set: { metadata: { summary: meta } } } }], viewer)).status, 403)
  const saved = await act([{ actionType: 'sanity.action.release.edit', releaseId: rel, patch: { set: { metadata: { summary: meta } } } }], editor)
  assert.equal(saved.status, 200, saved.text)
  const got = (await call('GET', `/p/${pid}/v1/releases/production/${rel}`, as(editor))).json
  assert.equal(got.summary.text, meta.text)
  assert.equal(got.summary.model, 'stand-in-1')
  assert.equal(got.summary.draftedBy, editor.user.id)
  // A hand edit keeps the draft's facts; null removes it; too long is 422.
  await act([{ actionType: 'sanity.action.release.edit', releaseId: rel, patch: { set: { 'metadata.summary': 'Hand-written.' } } }], editor)
  const edited = (await call('GET', `/p/${pid}/v1/releases/production/${rel}`, as(editor))).json.summary
  assert.equal(edited.text, 'Hand-written.')
  assert.equal(edited.model, 'stand-in-1')
  const long = await act([{ actionType: 'sanity.action.release.edit', releaseId: rel, patch: { set: { 'metadata.summary': 'x'.repeat(8001) } } }], editor)
  assert.equal(long.json.error.code, 'summary_too_long')
  await act([{ actionType: 'sanity.action.release.edit', releaseId: rel, patch: { set: { 'metadata.summary': null } } }], editor)
  assert.equal((await call('GET', `/p/${pid}/v1/releases/production/${rel}`, as(editor))).json.summary, null)
  // The AI module off: the draft is refused (module_disabled), storing a summary by hand still works.
  assert.equal((await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { ai: false } } })).status, 200)
  try {
    const off = await draft(editor)
    assert.equal(off.json.error.code, 'module_disabled')
  } finally { await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { ai: true } } }) }
})

test('MCP draft_release_summary: annotated, drafts with the caller\'s access, hidden while the AI module is off', async () => {
  const token = await h.token(['content:read', 'content:write', 'ai:use'])
  const tools = await toolList(token)
  const t = tools.find((x) => x.name === 'draft_release_summary')
  assert.ok(t)
  assert.deepEqual([t!.annotations.readOnlyHint, t!.annotations.destructiveHint, t!.annotations.idempotentHint, t!.annotations.openWorldHint], [true, false, false, true])
  const r = await mcp(token, 'draft_release_summary', { id: rel })
  assert.equal(r.ok, true, JSON.stringify(r.data))
  assert.equal(r.data.text.startsWith('This release adds'), true)
  const noAi = await h.token(['content:read'])
  const denied = await mcp(noAi, 'draft_release_summary', { id: rel })
  assert.equal(denied.ok, false)
  assert.equal(denied.data.code, 'ai_forbidden')
  await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { ai: false } } })
  try { assert.ok(!(await toolList(token)).some((x) => x.name === 'draft_release_summary')) } finally { await call('PATCH', `/v1/projects/${pid}/modules`, { body: { modules: { ai: true } } }) }
})

// ------------------------------------------------------------------------------------------------ Save as action

test('Save as action: drafted from your own conversation, checked like a save, never saved', async () => {
  const turn = await ask({ message: 'Write a short excerpt for this post, friendly tone.', documentId: 'welcome' }, editor)
  assert.equal(turn.status, 200, turn.text)
  const convId = turn.events.find((e) => e.event === 'conversation')!.data.id
  const before = (await call('GET', `/v1/projects/${pid}/ai/actions`, as(editor))).json.actions.length
  model.actionDraft = { title: 'Friendly excerpt', type: 'post', target: 'field', path: 'excerpt', prompt: 'Write a friendly excerpt of at most 40 words from {{field:title}}.', icon: 'Pencil' }
  const r = await call('POST', `/v1/projects/${pid}/ai/actions/draft`, { body: { conversationId: convId }, ...as(editor) })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.draft, { title: 'Friendly excerpt', type: 'post', target: 'field', path: 'excerpt', fields: null, prompt: 'Write a friendly excerpt of at most 40 words from {{field:title}}.', icon: 'Pencil', visibility: 'private' })
  assert.deepEqual(r.json.notes, [])
  assert.equal(r.json.tainted, false)
  const req = model.completes.at(-1)!
  assert.match(req.input, /Person: Write a short excerpt for this post, friendly tone\./)
  assert.match(req.input, /The conversation was about a post document/)
  assert.match(req.input, /- post \(post\): title \[string\], excerpt \[text\], rating \[number\]/)
  assert.equal((await call('GET', `/v1/projects/${pid}/ai/actions`, as(editor))).json.actions.length, before, 'a draft is not saved')
  // A field it cannot write and an unknown type fall back, each with a note; the icon falls back to Sparkles.
  model.actionDraft = { title: 'Tidy', type: 'nope', target: 'field', path: 'missing', prompt: 'Tidy the post.', icon: 'Unknown' }
  const fb = await call('POST', `/v1/projects/${pid}/ai/actions/draft`, { body: { conversationId: convId }, ...as(editor) })
  assert.equal(fb.status, 200, fb.text)
  assert.equal(fb.json.draft.type, 'post')
  assert.equal(fb.json.draft.target, 'document')
  assert.equal(fb.json.draft.icon, 'Sparkles')
  assert.equal(fb.json.notes.length, 2, JSON.stringify(fb.json.notes))
  // Saved as any action: it then lists for the type (the ✨ menu and the palette read this list).
  const saved = await call('POST', `/v1/projects/${pid}/ai/actions`, { body: r.json.draft, ...as(editor) })
  assert.equal(saved.status, 201, saved.text)
  assert.ok((await call('GET', `/v1/projects/${pid}/ai/actions?type=post`, as(editor))).json.actions.some((a: any) => a.title === 'Friendly excerpt'))
  // Someone else's conversation does not exist for you; a reader cannot draft (saving needs content:write); one of the two.
  assert.equal((await call('POST', `/v1/projects/${pid}/ai/actions/draft`, { body: { conversationId: convId }, ...as(editor2) })).status, 404)
  const v = await call('POST', `/v1/projects/${pid}/ai/actions/draft`, { body: { conversationId: convId }, ...as(viewer) })
  assert.equal(v.status, 403)
  assert.equal((await call('POST', `/v1/projects/${pid}/ai/actions/draft`, { body: {}, ...as(editor) })).json.error.code, 'bad_request')
})

test('Save as action over MCP: draft_ai_action from a transcript (tainted: an agent\'s text), annotated', async () => {
  const token = await h.token(['content:read', 'content:write', 'ai:use'])
  const t = (await toolList(token)).find((x) => x.name === 'draft_ai_action')
  assert.ok(t)
  assert.deepEqual([t!.annotations.readOnlyHint, t!.annotations.idempotentHint, t!.annotations.openWorldHint], [true, false, true])
  model.actionDraft = { title: 'Rate it', type: 'post', target: 'field', path: 'rating', prompt: 'Rate {{field:title}} from 1 to 5.', icon: 'Star' }
  const r = await mcp(token, 'draft_ai_action', { transcript: 'User: rate my posts from 1 to 5\nAgent: done' })
  assert.equal(r.ok, true, JSON.stringify(r.data))
  assert.equal(r.data.draft.path, 'rating')
  assert.equal(r.data.tainted, true)
  const reader = await h.token(['content:read', 'ai:use'])
  assert.equal((await mcp(reader, 'draft_ai_action', { transcript: 'x' })).ok, false)
})

// ------------------------------------------------------------------------------------------------ Delegate to an agent

test('Delegate: a run handed documents (stored, named in its task, found by the chip query); the starter must read each', async () => {
  const a = await call('POST', `/v1/projects/${pid}/ai/agents`, { body: { enabled: true, name: 'Polisher', slug: 'polisher', role: 'editor', tools: { toolsets: ['core'] } } })
  assert.equal(a.status, 201, a.text)
  const s = await call('POST', R, { body: { agent: 'polisher', task: 'Polish these', documents: ['welcome', 'drafts.welcome', 'm1'] }, ...as(editor) })
  assert.equal(s.status, 202, s.text)
  assert.deepEqual(s.json.run.documents, ['welcome', 'm1'], 'drafts. dropped, duplicates merged')
  // The editor's run chip: the active runs handed this document.
  const chip = await call('GET', `${R}?document=welcome&active=1&dataset=production`, as(editor))
  assert.deepEqual(chip.json.runs.map((x: any) => x.id), [s.json.run.id])
  assert.equal((await call('GET', `${R}?document=fresh&active=1`, as(editor))).json.runs.length, 0)
  assert.equal((await call('GET', `${R}?document=welcome&active=1`, as(editor2))).json.runs.length, 0, 'another member does not see your run')
  // The run's task names them, titles inside a data block.
  const run = await runner.runToEnd(s.json.run.id)
  assert.equal(run!.status, 'succeeded', JSON.stringify(run!.error))
  const first = model.chats.at(-1)!.messages[0]
  const text = typeof first.content === 'string' ? first.content : JSON.stringify(first.content)
  assert.match(text, /You were handed these 2 documents/)
  assert.match(text, /- welcome \(post\): Welcome/)
  assert.match(text, /- m1 \(memo\): Secret memo/)
  assert.equal((await call('GET', `${R}?document=welcome&active=1`, as(editor))).json.runs.length, 0, 'an ended run has no chip')
  // Missing or unreadable: 404 document_not_found, nothing starts; too many: 422.
  const missing = await call('POST', R, { body: { agent: 'polisher', task: 'x', documents: ['nope'] }, ...as(editor) })
  assert.equal(missing.status, 404)
  assert.equal(missing.json.error.code, 'document_not_found')
  assert.ok(missing.json.error.hint)
  const many = await call('POST', R, { body: { agent: 'polisher', task: 'x', documents: Array.from({ length: 51 }, (_, i) => `d${i}`) }, ...as(editor) })
  assert.equal(many.json.error.code, 'too_many_documents')
  assert.equal((await call('POST', R, { body: { agent: 'polisher', task: 'x', documents: 'welcome' }, ...as(editor) })).json.error.code, 'bad_request')
})

test('Delegate: what the agent cannot read is said in its task; start_ai_run takes documents over MCP', async () => {
  const owner = app.admin.userByEmail('owner@sec.test')!
  const base = app.identity.access({ kind: 'user', user: owner }, pid)
  const ctx: Ctx = { project: app.project(pid), ds: app.dataset(app.project(pid), 'production'), access: { ...base, types: { read: ['post'], write: ['post'] } } as never }
  const t = handedText(app, ctx, ['welcome', 'm1'])
  assert.match(t, /- welcome \(post\): Welcome/)
  assert.match(t, /- m1: you cannot read this document with your access/)
  assert.ok(!t.includes('Secret memo'))
  const token = await h.token(['admin']) // the agent never does more than its starter (ai_agent_exceeds_starter)
  const r = await mcp(token, 'start_ai_run', { agent: 'polisher', task: 'Check it', documents: ['welcome'] })
  assert.equal(r.ok, true, JSON.stringify(r.data))
  assert.deepEqual(r.data.run.documents, ['welcome'])
  const listed = await mcp(token, 'list_ai_runs', { document: 'welcome', active: true })
  assert.ok(listed.data.runs.some((x: any) => x.id === r.data.run.id))
  await call('POST', `${R}/${r.data.run.id}/cancel`)
})

// ------------------------------------------------------------------------------------------------ Continue in chat

test('Continue in chat on an agent run: the run is in the message\'s context (read with your access) and stored with it', async () => {
  model.chats.length = 0
  const s = await call('POST', R, { body: { agent: 'polisher', task: 'Shorten the welcome title', documents: ['welcome'] }, ...as(editor) })
  const run = await runner.runToEnd(s.json.run.id)
  const location = { path: `/p/${pid}/production/settings/ai/calls/${run!.id}`, screen: { id: 'settings.ai.run', label: 'Settings › AI › Run' } }
  const turn = await ask({ message: 'Why did it not change the title?', run: { kind: 'agent', id: run!.id }, location }, editor)
  assert.equal(turn.status, 200, turn.text)
  const text = userText(model.chats.at(-1)!)
  assert.match(text, /opened this chat from an AI agent run/)
  assert.match(text, /Agent: Polisher/)
  assert.match(text, /Task: Shorten the welcome title/)
  assert.match(text, /<separe_data source="run:/)
  const convId = turn.events.find((e) => e.event === 'conversation')!.data.id
  const stored = assistant(app).store.messages(convId).find((m) => m.role === 'user')!
  assert.deepEqual(stored.location?.run, { kind: 'agent', id: run!.id, label: 'Polisher run' })
  // Someone else's run, a wrong shape, the instance assistant.
  const other = await ask({ message: 'And this?', run: { kind: 'agent', id: run!.id } }, editor2)
  assert.equal(other.status, 404)
  assert.equal((await ask({ message: 'x', run: { kind: 'job', id: 'r' } }, editor)).json.error.code, 'invalid_run')
  const inst = await call('POST', '/v1/ai/assistant', { body: { message: 'x', run: { kind: 'agent', id: run!.id } }, ...as(editor) })
  assert.ok([400, 403, 404].includes(inst.status), inst.text)
})

test('Continue in chat: a tainted run taints the chat; an automation run needs automations:read', async () => {
  const runs = new RunStore(app.admin.db)
  const s = await call('POST', R, { body: { agent: 'polisher', task: 'Look at the form' }, ...as(editor) })
  await runner.runToEnd(s.json.run.id)
  runs.markTainted(s.json.run.id)
  const turn = await ask({ message: 'What did it read?', run: { kind: 'agent', id: s.json.run.id } }, editor)
  const done = turn.events.find((e) => e.event === 'done')!.data
  assert.equal(done.tainted, true)
  // An automation run.
  assert.equal((await call('PUT', `/v1/projects/${pid}/automations/tagger`, { body: { definition: { id: 'tagger', title: 'Tagger', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'set', with: { x: 1 } }] } } })).status < 300, true)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/automations/tagger`, { body: { enabled: true } })).status, 200)
  const ar = await call('POST', `/v1/projects/${pid}/automations/tagger/run`, { body: {} })
  assert.ok(ar.status < 300, ar.text)
  const arId = ar.json.run?.id ?? ar.json.id
  model.chats.length = 0
  const t2 = await ask({ message: 'Did it work?', run: { kind: 'automation', id: arId } }, editor)
  assert.equal(t2.status, 200, t2.text)
  const text = userText(model.chats.at(-1)!)
  assert.match(text, /opened this chat from an automation run/)
  assert.match(text, /Automation: Tagger \(tagger/)
  assert.match(text, /- a \(set\):/)
  // A viewer has no automations:read here (or no assistant): never the run's content.
  const v = await ask({ message: 'Did it work?', run: { kind: 'automation', id: arId } }, viewer)
  assert.notEqual(v.status, 200)
})
