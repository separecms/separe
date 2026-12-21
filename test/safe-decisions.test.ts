// TES-931: a person decides about an agent's change to a draft, and about nothing else in it.
//   - a never-published draft a person wrote survives Approve and Reject with their text, unpublished; the review shows
//     the agent's fields only, against the draft before them
//   - Reject: a field somebody changed after the agent stays (409 review_cannot_undo when no other is left); a document
//     the agent created and nobody edited goes to the Trash; a draft that is the published version again is discarded
//   - Publish is its own decision: content:publish and a valid draft; a rule for publishing covers it, not Approve; an
//     approval given before the draft changed does not count
//   - the same over HTTP (one task, bulk, dry run, revs) and MCP (decide_task); denials
//   - a change that is gone (undone by hand, a run reverted) closes its task; an approved AI change does not wait again
//   - a review from before the change was recorded is never undone by a guess
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { agents } from '../src/agent/index.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const T = `/v1/projects/${pid}/tasks`
type Who = { cookie: string; csrf: string; user: { id: string } }
const as = (w?: Who) => (w ? { cookie: w.cookie, csrf: w.csrf } : {})
let agent = '', publisher = ''
let admin: Who, contributor: Who, viewer: Who
const ds = () => app.dataset(app.project(pid), 'production')
const draftOf = (id: string) => app.store.load(ds()).get(`drafts.${id}`) as Record<string, any> | undefined
const published = (id: string) => app.store.load(ds()).get(id) as Record<string, any> | undefined
const rpc = async (token: string, name: string, args: Record<string, unknown>) => (await call('POST', '/mcp?toolsets=core,collaboration', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json.result
const ok = (r: any) => { assert.ok(!r.isError, JSON.stringify(r)); return r.structuredContent }
const person = async (actions: unknown[], who?: Who) => { const r = await call('POST', `/p/${pid}/v1/data/actions/production`, { body: { actions }, ...as(who) }); assert.equal(r.status, 200, r.text) }
const write = (id: string, attributes: Record<string, unknown>) => person([{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: 'post', ...attributes } }])
const edit = (id: string, set: Record<string, unknown>) => person([{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set } }])
const agentEdit = async (id: string, set: Record<string, unknown>) => ok(await rpc(agent, 'edit_document', { id, set }))
const tid = (id: string) => `review:production:${id}`
const task = async (id: string, who?: Who) => (await call('GET', `${T}/${encodeURIComponent(tid(id))}`, as(who)))
const decide = async (id: string, decision: string, o: { who?: Who; token?: string; dryRun?: boolean; rev?: string } = {}) => {
  const r = await call('POST', `${T}/decide`, { body: { ids: [tid(id)], decision, ...(o.dryRun ? { dryRun: true } : {}), ...(o.rev ? { revs: { [tid(id)]: o.rev } } : {}) }, ...(o.token ? { token: o.token } : as(o.who)) })
  assert.equal(r.status, 200, r.text)
  return r.json.results[0]
}

before(async () => {
  const schema = { types: [
    { name: 'seo', type: 'object', fields: [{ name: 'metaTitle', type: 'string' }, { name: 'metaDescription', type: 'string', title: 'Meta description' }] },
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'intro', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'seo', type: 'seo', title: 'SEO' }, { name: 'notes', type: 'string', visibility: 'private' }] },
  ] }
  const r = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema } })
  assert.equal(r.status, 200, r.text)
  const token = async (label: string, permissions: string[]) => (await call('POST', `/v1/projects/${pid}/tokens`, { body: { currentPassword: 'owner-password-1', label, permissions } })).json.secret as string
  agent = await token('Writer agent', ['content:read', 'content:write'])
  publisher = await token('Publisher agent', ['content:read', 'content:write', 'content:publish'])
  admin = await h.member('admin@safe.test', 'admin') as Who
  contributor = await h.member('contributor@safe.test', 'contributor') as Who
  viewer = await h.member('viewer@safe.test', 'viewer') as Who
})

test('a never-published human draft: the review shows the agent\'s field only; Approve keeps everything and publishes nothing', async () => {
  await write('a1', { title: 'My title', intro: 'My intro' })
  await agentEdit('a1', { 'seo.metaDescription': 'By the agent' })
  const t = (await task('a1')).json.task
  assert.deepEqual(t.details.changes, [{ path: 'seo.metaDescription', label: 'SEO › Meta description', before: null, after: 'By the agent' }])
  assert.equal(t.summary, 'Changed post: SEO › Meta description')
  assert.equal(t.details.created, false)
  assert.equal(t.details.reject.does, 'undo')
  assert.deepEqual(t.details.publishes, ['Title', 'Intro', 'SEO › Meta description'], 'what Publish would make public: the whole draft')
  const list = (await call('GET', `${T}?kind=draft_review`)).json.tasks.find((x: any) => x.id === tid('a1'))
  assert.equal(list.details.changes, undefined, 'a list leaves the values out')
  assert.deepEqual(list.details.changedFields, ['seo.metaDescription'])

  const dry = await decide('a1', 'approve', { dryRun: true })
  assert.equal(dry.outcome, 'The agent\'s change stays in the draft. Nothing is published.')
  assert.ok(draftOf('a1') && (await task('a1')).status === 200)
  const r = await decide('a1', 'approve')
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.task.status, 'approved')
  assert.equal(r.outcome, 'The agent\'s change stays in the draft. Nothing is published.')
  assert.equal(published('a1'), undefined, 'nothing is published')
  const d = draftOf('a1')!
  assert.deepEqual([d.title, d.intro, d.seo.metaDescription], ['My title', 'My intro', 'By the agent'])
  assert.ok(d._ai.reviewedAt, 'the person\'s approval is the review of the AI-written content')
  assert.equal((await task('a1')).status, 404)
  const ev = (await call('GET', `/v1/projects/${pid}/activity?pageSize=50`)).json.events.find((e: any) => e.action === 'agent.review_approved')
  assert.equal(ev.details.kind, 'approve')
  assert.match(ev.summary, /kept in the draft/)
})

test('Reject undoes the agent\'s change only: what a person wrote before and after it stays, and no empty object is left', async () => {
  await write('b1', { title: 'My title', intro: 'My intro' })
  await agentEdit('b1', { title: 'Agent title', seo: { metaTitle: 'Agent meta' } })
  await agentEdit('b1', { title: 'Agent title, again' })
  await edit('b1', { intro: 'My later intro' })
  const dry = await decide('b1', 'reject', { dryRun: true })
  assert.match(dry.outcome, /change to Title, SEO › Meta Title is undone\. Everything else stays/)
  const r = await decide('b1', 'reject')
  assert.equal(r.task?.status, 'rejected', JSON.stringify(r))
  const d = draftOf('b1')!
  assert.deepEqual([d.title, d.intro, d.seo], ['My title', 'My later intro', undefined])
  assert.equal(published('b1'), undefined)
  assert.equal((await task('b1')).status, 404)
})

test('a field a person changed after the agent is never overwritten', async () => {
  await write('c1', { title: 'My title', intro: 'My intro' })
  await agentEdit('c1', { title: 'Agent title', intro: 'Agent intro' })
  await edit('c1', { title: 'My better title' })
  const t = (await task('c1')).json.task
  assert.deepEqual(t.details.changes.map((c: any) => [c.path, !!c.edited]), [['title', true], ['intro', false]])
  assert.deepEqual(t.details.reject.kept, ['title'])
  assert.match(t.details.reject.text, /Title stays as somebody changed it after the agent/)
  assert.equal((await decide('c1', 'reject')).ok, true)
  assert.deepEqual([draftOf('c1')!.title, draftOf('c1')!.intro], ['My better title', 'My intro'])

  // Nothing left to undo: Reject says so and changes nothing; the task stays for the person.
  await write('c2', { title: 'My title' })
  await agentEdit('c2', { title: 'Agent title' })
  await edit('c2', { title: 'My better title' })
  for (const dryRun of [true, false]) {
    const r = await decide('c2', 'reject', { dryRun })
    assert.equal(r.error.code, 'review_cannot_undo')
    assert.equal(r.error.status, 409)
    assert.deepEqual(r.error.details.fields, ['title'])
    assert.ok(r.error.hint)
  }
  assert.equal(draftOf('c2')!.title, 'My better title')
  assert.equal((await task('c2')).status, 200)
  assert.equal((await decide('c2', 'approve')).ok, true)
  assert.equal(draftOf('c2')!.title, 'My better title')
})

test('a document the agent created: the Trash while nobody edited it, a person\'s text stays once they did', async () => {
  ok(await rpc(agent, 'create_document', { type: 'post', id: 'd1', attributes: { title: 'Agent post' } }))
  const t = (await task('d1')).json.task
  assert.deepEqual([t.details.created, t.details.reject.does, t.summary], [true, 'trash', 'New post: Title'])
  assert.match(t.details.reject.text, /moves to the Trash/)
  const r = await decide('d1', 'reject')
  assert.match(r.outcome, /moves to the Trash/)
  assert.equal(draftOf('d1'), undefined)
  assert.ok(app.store.trashItem!(ds(), 'd1'), 'it can be restored')

  ok(await rpc(agent, 'create_document', { type: 'post', id: 'd2', attributes: { title: 'Agent post', intro: 'Agent intro' } }))
  await edit('d2', { intro: 'My intro' })
  assert.equal((await task('d2')).json.task.details.reject.does, 'undo')
  assert.equal((await decide('d2', 'reject')).ok, true)
  assert.deepEqual([draftOf('d2')!.title, draftOf('d2')!.intro], [undefined, 'My intro'])
})

test('a draft that is only the agent\'s change to a published document is discarded; a person\'s draft under it stays', async () => {
  await write('e1', { title: 'Live' })
  await person([{ actionType: 'sanity.action.document.publish', publishedId: 'e1' }])
  await agentEdit('e1', { title: 'Agent title' })
  assert.equal((await task('e1')).json.task.details.reject.does, 'discard')
  assert.equal((await decide('e1', 'reject')).ok, true)
  assert.equal(draftOf('e1'), undefined)
  assert.equal(published('e1')!.title, 'Live')
  await edit('e1', { intro: 'My unpublished intro' })
  await agentEdit('e1', { title: 'Agent title' })
  assert.equal((await decide('e1', 'reject')).ok, true)
  assert.deepEqual([draftOf('e1')!.title, draftOf('e1')!.intro], ['Live', 'My unpublished intro'])
})

test('Publish is its own decision: content:publish, a valid draft, the revision the person looked at', async () => {
  await write('f1', { title: 'My title' })
  await agentEdit('f1', { intro: 'Agent intro' })
  // Without publish rights: approve or reject, never publish. A viewer and the agent itself decide nothing.
  const theirs = (await task('f1', contributor)).json.task
  assert.deepEqual([theirs.canDecide, theirs.publish.canDecide], [true, false])
  for (const dryRun of [true, false]) assert.equal((await decide('f1', 'publish', { who: contributor, dryRun })).error.status, 403)
  for (const decision of ['approve', 'reject', 'publish']) assert.equal((await decide('f1', decision, { who: viewer })).error.status, 403)
  for (const decision of ['approve', 'publish']) assert.equal((await decide('f1', decision, { token: agent })).error.status, 403)
  assert.equal(published('f1'), undefined)
  // The draft changed since the person looked: not decided unseen.
  const rev = (await task('f1')).json.task.details.rev
  await agentEdit('f1', { intro: 'Something else' })
  for (const decision of ['approve', 'reject', 'publish']) {
    const r = await decide('f1', decision, { rev })
    assert.deepEqual([r.error?.code, r.error?.status], ['revision_mismatch', 409], decision)
  }
  // Validation problems: listed on the task, refused by the publish and its dry run; Approve does not mind them.
  await person([{ actionType: 'sanity.action.document.edit', publishedId: 'f1', patch: { unset: ['title'] } }])
  const broken = (await task('f1')).json.task
  assert.deepEqual([broken.canDecide, broken.publish.canDecide, broken.details.problems[0].path], [true, false, 'title'])
  assert.equal((await decide('f1', 'publish', { dryRun: true })).error.code, 'validation_failed')
  assert.equal((await decide('f1', 'approve', { dryRun: true })).ok, true)
  await edit('f1', { title: 'My title' })
  const dry = await decide('f1', 'publish', { dryRun: true })
  assert.match(dry.outcome, /“My title” is published: 2 fields go live \(Title, Intro\)/)
  assert.equal(published('f1'), undefined)
  const r = await decide('f1', 'publish', { rev: (await task('f1')).json.task.details.rev })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.match(r.outcome, /was published/)
  assert.deepEqual([published('f1')!.title, published('f1')!.intro, draftOf('f1')], ['My title', 'Something else', undefined])
})

test('bulk: each draft on its own, nothing published; publish does not fit another kind', async () => {
  await write('g1', { title: 'Mine' }); await agentEdit('g1', { intro: 'x' })
  await write('g2', { title: 'Mine' }); await agentEdit('g2', { title: 'Agent' }); await edit('g2', { title: 'Mine again' })
  const ids = [tid('g1'), tid('g2')]
  const dry = await call('POST', `${T}/decide`, { body: { ids, decision: 'reject', dryRun: true } })
  assert.deepEqual(dry.json.results.map((r: any) => r.error?.code ?? 'ok'), ['ok', 'review_cannot_undo'])
  const r = await call('POST', `${T}/decide`, { body: { ids, decision: 'approve' }, ...as(contributor) })
  assert.equal(r.json.ok, 2, r.text)
  assert.ok(!published('g1') && !published('g2') && draftOf('g1') && draftOf('g2')!.title === 'Mine again')
  const wrong = await call('POST', `${T}/decide`, { body: { ids: ['step:nope', 'call:nope'], decision: 'publish' } })
  assert.ok(wrong.json.results.every((x: any) => [400, 404].includes(x.error.status)), wrong.text)
  assert.equal((await call('POST', `${T}/decide`, { body: { ids, decision: 'ship' } })).status, 400)
})

test('MCP decide_task: approve publishes nothing, publish is explicit; a writer agent decides neither', async () => {
  await write('h1', { title: 'Mine' }); await agentEdit('h1', { intro: 'Agent intro' })
  for (const decision of ['approve', 'publish']) assert.ok((await rpc(agent, 'decide_task', { id: tid('h1'), decision })).isError)
  assert.match(ok(await rpc(publisher, 'decide_task', { id: tid('h1'), decision: 'publish', dryRun: true })).outcome, /is published/)
  const a = ok(await rpc(publisher, 'decide_task', { id: tid('h1'), decision: 'approve' }))
  assert.match(a.outcome, /Nothing is published/)
  assert.ok(draftOf('h1') && !published('h1'))
  await agentEdit('h1', { intro: 'Agent intro 2' })
  assert.match(ok(await rpc(publisher, 'decide_task', { id: tid('h1'), decision: 'publish' })).outcome, /was published/)
  assert.equal(published('h1')!.intro, 'Agent intro 2')
})

test('approval rules: a rule for publishing covers Publish, not Approve; a change of the draft forgets the approvals', async () => {
  const RULES = `/v1/projects/${pid}/approval-rules`
  assert.equal((await call('PUT', RULES, { body: { rules: [{ id: 'two', actions: ['publish'], count: 2 }] } })).status, 200)
  await write('i1', { title: 'Mine' }); await agentEdit('i1', { intro: 'Agent intro' })
  const first = await decide('i1', 'publish')
  assert.equal(first.task.status, 'open', JSON.stringify(first))
  assert.match(first.outcome, /recorded \(1 of 2\)/)
  assert.equal(published('i1'), undefined)
  await agentEdit('i1', { intro: 'Agent intro, changed after the first approval' })
  assert.equal((await task('i1')).json.task.publish.approval.by.length, 0)
  assert.match((await decide('i1', 'publish', { who: admin })).outcome, /recorded \(1 of 2\)/, 'the approval of the old text does not count')
  assert.equal(published('i1'), undefined)
  assert.equal((await decide('i1', 'approve')).task.status, 'approved', 'one person accepts the change')
  assert.equal(published('i1'), undefined)
  assert.equal(stmt(app.admin.db, 'SELECT COUNT(*) AS n FROM task_approvals WHERE project_id = ?').get(pid)!.n, 0)
  assert.equal((await call('PUT', RULES, { body: { rules: [] } })).status, 200)
})

test('a change that is gone closes its task; private fields are only decided by who reads them', async () => {
  await write('j1', { title: 'Mine' }); await agentEdit('j1', { title: 'Agent', intro: 'Agent' })
  await edit('j1', { title: 'Mine' })
  assert.deepEqual((await task('j1')).json.task.details.changedFields, ['intro'])
  await person([{ actionType: 'sanity.action.document.edit', publishedId: 'j1', patch: { unset: ['intro'] } }])
  assert.equal((await task('j1')).status, 404)
  assert.equal((await decide('j1', 'approve')).error.status, 404)

  await write('j2', { title: 'Mine' })
  ok(await rpc(publisher, 'edit_document', { id: 'j2', set: { intro: 'x' } }))
  await edit('j2', { notes: 'secret' })
  const row = agents(app).store.proposalsOf(ds().id, ['j2']).get('j2')!
  agents(app).store.upsertProposal({ ...row, transactionId: 'x', change: { fields: { ...row.change!.fields, notes: { after: ['0'] } } } })
  const seen = (await call('GET', `${T}/${encodeURIComponent(tid('j2'))}`, { token: publisher })).json.task // no content:private-fields
  assert.deepEqual([seen.details.hiddenFields, seen.canDecide, JSON.stringify(seen).includes('secret')], [1, false, false])
  assert.equal((await decide('j2', 'approve', { token: publisher })).error.status, 403)
  assert.ok((await task('j2')).json.task.details.changedFields.includes('notes'), 'the owner reads private fields')
})

test('a review from before the change was recorded: Reject refuses to guess, Approve and Publish work', async () => {
  await write('k1', { title: 'Mine' }); await agentEdit('k1', { intro: 'Agent' })
  stmt(app.admin.db, 'UPDATE agent_proposals SET change = NULL WHERE document_id = ?').run('k1')
  const t = (await task('k1')).json.task
  assert.deepEqual([t.details.recorded, t.details.reject.does], [false, 'none'])
  const r = await decide('k1', 'reject')
  assert.deepEqual([r.error.code, r.error.details.reason], ['review_cannot_undo', 'not_recorded'])
  assert.equal(draftOf('k1')!.title, 'Mine')
  await agentEdit('k1', { intro: 'Agent, again' })
  assert.equal((await task('k1')).json.task.details.recorded, false, 'still unknown')
  assert.equal((await decide('k1', 'approve')).ok, true)
})
