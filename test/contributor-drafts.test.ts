// TES-956: what a contributor (who cannot publish) may do with a draft, and nothing more.
//   - ask for a review where no rule asks for one; whoever may publish the document answers
//   - delete a draft they created themselves that was never published; the server decides from its own records
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type Res } from './security-helpers.ts'
import { decideTask } from './task-helpers.ts'
import { releases } from '../src/releases/service.ts'
import { stmt } from '../src/store/sqlite/db.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
type Who = { cookie: string; csrf: string; user: { id: string } }
const as = (w: Who) => ({ cookie: w.cookie, csrf: w.csrf })
const T = `/v1/projects/${pid}/tasks`
const D = `/p/${pid}/v1/data`
const ds = () => app.dataset(app.project(pid), 'production')
const ctxOf = (w: Who) => ({ project: app.project(pid), ds: ds(), access: app.identity.access({ kind: 'user', user: app.admin.userById(w.user.id)! } as never, pid) })
const actions = (list: unknown[], o: object = {}, more: object = {}) => call('POST', `${D}/actions/production`, { ...o, body: { actions: list, ...more } })
const ok = (r: Res) => { assert.equal(r.status, 200, r.text); return r }
const refused = (r: Res, code: string, status: number) => { assert.equal(r.status, status, r.text); assert.equal(r.json.error.code, code, r.text) }
const create = async (o: object, id: string, type = 'post', fields: object = {}) => {
  const r = ok(await actions([{ actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, title: id, ...fields } }], o))
  // Two people writing in one millisecond leave open who created the draft, and the server then refuses: the next write comes later.
  const t = Date.now()
  while (Date.now() === t) await new Promise((done) => setTimeout(done, 1))
  return r
}
const edit = (o: object, id: string, title: string) => actions([{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { title } } }], o)
const act = (name: string, id: string, o: object, more: object = {}) => actions([{ actionType: `sanity.action.document.${name}`, publishedId: id, ...more }], o)
const del = (id: string, o: object, more: object = {}) => act('delete', id, o, more)
const ask = (id: string, o: object, more: object = {}) => actions([{ actionType: 'separe.action.document.requestReview', publishedId: id, ...more }], o)
const decide = (w: Who, taskId: string, decision: string) => decideTask(call, T, taskId, { ...as(w), body: { decision } })
const info = (w: Who, id: string) => app.content.documentInfo(ctxOf(w) as never, id) as { review?: any; mayDelete?: true }
const exists = (id: string) => app.store.load(ds()).has(id) || app.store.load(ds()).has(`drafts.${id}`)
const kept = (r: Res, id: string) => { refused(r, 'forbidden', 403); assert.ok(exists(id), `${id} stays`) }
let writer: Who, other: Who, editor: Who, editor2: Who, viewer: Who, scoped: Who
let agent = ''

before(async () => {
  const types = [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'about', type: 'reference', to: [{ type: 'post' }] }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] }, { name: 'secret', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] }]
  ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types } } }))
  writer = await h.member('writer@drafts.test', 'contributor') as Who
  other = await h.member('other@drafts.test', 'contributor') as Who
  editor = await h.member('editor@drafts.test', 'editor') as Who
  editor2 = await h.member('editor2@drafts.test', 'editor') as Who
  viewer = await h.member('viewer@drafts.test', 'viewer') as Who
  scoped = await h.member('scoped@drafts.test', 'contributor') as Who
  agent = await h.token(['content:read', 'content:write'])
})

test('a contributor asks for a review without a rule; whoever may publish answers', async () => {
  await create(as(writer), 'r1')
  assert.deepEqual([info(writer, 'r1').review.mayAsk, info(writer, 'r1').review.required, info(writer, 'r1').review.state], [true, false, 'none'])
  assert.equal(info(editor, 'r1').review, undefined, 'who may publish needs nobody')
  const r = ok(await ask('r1', as(writer), { note: 'Ready?' }))
  const id = r.json.reviews[0].review.taskId
  assert.equal(ok(await ask('r1', as(other))).json.reviews[0].created, false, 'asked about once')
  assert.deepEqual([info(editor, 'r1').review.state, info(editor, 'r1').review.required, info(editor, 'r1').review.note], ['open', false, 'Ready?'])
  refused(await decide(writer, id, 'approve'), 'forbidden', 403)
  refused(await decide(other, id, 'publish'), 'forbidden', 403)
  assert.equal((await decideTask(call, T, id, { token: agent, body: { decision: 'approve' } })).status, 403)
  assert.equal((await call('GET', `${T}/${encodeURIComponent(id)}`, as(editor))).json.task.canDecide, true)
  assert.equal((await decide(editor, id, 'approve')).json.task?.status, 'approved')
  assert.equal(info(writer, 'r1').review.state, 'approved')
  kept(await act('publish', 'r1', as(writer)), 'r1') // an approval gives nobody the right to publish
  ok(await edit(as(writer), 'r1', 'Changed'))
  assert.equal(info(writer, 'r1').review.state, 'changed')
  // An editor who changed the draft may answer too: they could publish it themselves.
  ok(await edit(as(editor), 'r1', 'Corrected'))
  const again = ok(await ask('r1', as(writer))).json.reviews[0].review.taskId
  assert.equal((await decide(editor, again, 'publish')).json.task?.status, 'approved')
  assert.ok(app.store.load(ds()).has('r1'))
  // The request holds nothing up: publishing closes it.
  await create(as(writer), 'r2')
  ok(await ask('r2', as(writer)))
  ok(await act('publish', 'r2', as(editor)))
  assert.equal(info(writer, 'r2').review, undefined)
})

test('an approval nobody had to give does not satisfy a rule made later by itself', async () => {
  await create(as(writer), 'r3')
  await edit(as(editor), 'r3', 'By the editor')
  const id = ok(await ask('r3', as(writer))).json.reviews[0].review.taskId
  await decide(editor, id, 'approve')
  const rules = (list: unknown[]) => call('PUT', `/v1/projects/${pid}/approval-rules`, { body: { rules: list } })
  ok(await rules([{ id: 'four-eyes', review: true, types: ['post'] }]))
  refused(await act('publish', 'r3', as(editor2)), 'review_required', 409)
  ok(await rules([]))
})

test('nobody else asks without a rule', async () => {
  await create(as(writer), 'n1')
  refused(await ask('n1', as(editor)), 'review_not_needed', 409)
  refused(await ask('n1', { token: agent }), 'review_not_needed', 409)
  refused(await ask('n1', as(viewer)), 'forbidden', 403)
  assert.equal((await ask('n1', { anonymous: true })).status, 401)
  const pages = await h.token(['content:read', 'content:write'], { types: { read: ['page'], write: ['page'] } })
  assert.ok([403, 404].includes((await ask('n1', { token: pages })).status))
  refused(await ask('n1', as(writer), { action: 'delete' }), 'review_nothing_to_publish', 409)
  ok(await act('publish', 'n1', as(editor)))
  refused(await ask('n1', as(writer)), 'review_nothing_to_publish', 409)
  for (const action of ['unpublish', 'delete']) refused(await ask('n1', as(writer), { action }), 'review_not_needed', 409)
})

test('a contributor deletes the draft they created, and it goes to the Trash', async () => {
  await create(as(writer), 'd1')
  ok(await edit(as(writer), 'd1', 'Again'))
  assert.equal(info(writer, 'd1').mayDelete, true)
  assert.equal(info(other, 'd1').mayDelete, undefined)
  assert.equal(info(editor, 'd1').mayDelete, undefined, 'who may publish deletes anyway')
  assert.equal(ok(await actions([{ actionType: 'sanity.action.document.delete', publishedId: 'd1' }], as(writer), { dryRun: true })).json.dryRun, true)
  assert.ok(exists('d1'))
  ok(await del('d1', as(writer)))
  assert.equal(exists('d1'), false)
  assert.ok(app.store.trashItem(ds(), 'd1'))
  // Somebody else edited it since: it is still theirs.
  await create(as(writer), 'd2')
  ok(await edit(as(editor), 'd2', 'Edited'))
  ok(await del('d2', as(writer)))
})

test('another person\'s draft, an agent\'s, and one whose creator nobody knows stay', async () => {
  await create(as(other), 'o1')
  ok(await edit(as(writer), 'o1', 'I edited it'))
  assert.equal(info(writer, 'o1').mayDelete, undefined)
  kept(await del('o1', as(writer)), 'o1')
  await create({ token: agent }, 'o2')
  kept(await del('o2', as(writer)), 'o2')
  kept(await del('o2', { token: agent }), 'o2') // agents and tokens keep their own rules
  await create(as(editor), 'o3')
  kept(await del('o3', as(writer)), 'o3')
  // What the document or the request says about its creator counts for nothing.
  await create(as(other), 'o4', 'page', { _createdBy: writer.user.id, author: writer.user.id })
  kept(await del('o4', as(writer), { author: writer.user.id, createdBy: writer.user.id }), 'o4')
  // The assistant in the person's own session is not the person.
  const c = ctxOf(writer)
  const tagged = { ...c, access: { ...c.access, principal: { ...c.access.principal, agent: { kind: 'personal', id: 'x', label: 'x' } }, agent: { via: 'mcp', name: 'Helper' } } }
  app.content.actions(tagged as never, [{ actionType: 'create', type: 'post', id: 'o5', attributes: { title: 'By my agent' } }])
  kept(await del('o5', as(writer)), 'o5')
  await create(as(writer), 'o6')
  assert.throws(() => app.content.actions(tagged as never, [{ actionType: 'delete', id: 'o6' }]), { code: 'forbidden' })
  // No record of the creation (a dataset that was copied or restored): no.
  stmt(app.admin.db, "UPDATE transactions SET created_at = '2020-01-01T00:00:00.000Z' WHERE document_ids LIKE '%drafts.o6\"%'").run()
  kept(await del('o6', as(writer)), 'o6')
})

test('a document that was published once stays, also when its history is gone', async () => {
  for (const id of ['p1', 'p2']) {
    await create(as(writer), id)
    ok(await act('publish', id, as(editor)))
  }
  kept(await del('p1', as(writer)), 'p1')
  ok(await act('unpublish', 'p1', as(editor)))
  assert.ok(!app.store.load(ds()).has('p1'))
  assert.equal(info(writer, 'p1').mayDelete, undefined)
  kept(await del('p1', as(writer)), 'p1')
  ok(await act('unpublish', 'p2', as(editor)))
  app.store.purgeHistory(ds(), ['p2'])
  kept(await del('p2', as(writer)), 'p2')
  // Deleted and created again by somebody else under the same id.
  await create(as(writer), 'p3'); ok(await del('p3', as(writer))); await create(as(other), 'p3')
  kept(await del('p3', as(writer)), 'p3')
})

test('type scopes, private types, restricted documents, references, releases and locks still apply', async () => {
  const role = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Pages only', permissions: ['content:read', 'content:write'], types: { read: ['*'], write: ['page'] } } })
  await create(as(scoped), 's1')
  await create(as(scoped), 's2', 'page')
  if (role.status < 300) {
    ok(await call('PATCH', `/v1/projects/${pid}/members/${scoped.user.id}`, { body: { role: role.json.role?.id ?? role.json.id } }))
    assert.equal(info(scoped, 's1').mayDelete, undefined)
    const r = await del('s1', as(scoped)); assert.equal(r.status, 403, r.text); assert.ok(exists('s1'))
    ok(await del('s2', as(scoped)))
  } else assert.fail(role.text)
  assert.ok([401, 403, 404].includes((await del('s1', { anonymous: true })).status))
  const writeOnly = await h.token(['content:create'], { types: { write: ['secret'] } })
  assert.equal((await del('s1', { token: writeOnly })).status, 403)
  await create(as(editor), 'x1', 'secret')
  assert.ok([403, 404].includes((await del('x1', as(writer))).status))
  // Another document points at it; force is not theirs to use.
  await create(as(writer), 'f1'); await create(as(writer), 'f2', 'post', { about: { _type: 'reference', _ref: 'f1' } })
  kept(await del('f1', as(writer), { force: true }), 'f1')
  // In an open release, or waiting for a schedule.
  await create(as(writer), 'g1'); await create(as(writer), 'g2')
  const svc = releases(app)
  const rel = svc.create(ctxOf(editor) as never, { title: 'Soon', releaseType: 'asap' })
  svc.putVersion(ctxOf(editor) as never, rel.id, 'g1', { from: 'draft' })
  kept(await del('g1', as(writer)), 'g1')
  svc.archive(ctxOf(editor) as never, rel.id)
  ok(await del('g1', as(writer)))
  svc.scheduleDocument(ctxOf(editor) as never, { documentId: 'g2', action: 'publish', at: new Date(Date.now() + 3_600_000).toISOString() })
  kept(await del('g2', as(writer)), 'g2')
  // Nothing else opened: publishing, unpublishing and bulk trash stay with who may publish.
  await create(as(writer), 'z1')
  refused(await act('publish', 'z1', as(writer)), 'forbidden', 403)
  refused(await act('unpublish', 'z1', as(writer)), 'forbidden', 403)
})
