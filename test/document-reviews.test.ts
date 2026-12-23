// TES-584: the review before a document goes live (src/inbox/document-reviews.ts, src/agent/publish-review.ts).
//   - every way to publish crosses one gate: with a rule each answers 409 review_required (or keeps the change in the
//     draft), without a rule nothing changes; what is exempt, and why
//   - an approval is for one content: a later change of the draft asks again; authors do not approve; the approvers are
//     checked when it goes live
//   - the exception: an administrator signed in to the Studio, with a reason, recorded; never an agent or a token
//   - who asks and who decides, denials included; required and recommended rules of the levels above
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness, type Res } from './security-helpers.ts'
import { decideTask } from './task-helpers.ts'
import { dataops } from '../src/dataops/service.ts'
import { ensureDataset, promotionReview } from '../src/dataops/core.ts'
import { releases } from '../src/releases/service.ts'
import { restoreOne } from '../src/content/trash.ts'
import { applyPatches } from '../src/tree/service.ts'
import { upsertDocuments } from '../src/content/upsert.ts'
import { importArchive } from '../src/dataops/import.ts'
import { localAdapter } from '../src/dataops/migrate.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { inboxCounts } from '../src/inbox/service.ts'
import { runApprovedBy } from '../src/ai/provenance.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
type Who = { cookie: string; csrf: string; user: { id: string } }
const as = (w: Who) => ({ cookie: w.cookie, csrf: w.csrf })
const oid = app.admin.project(pid)!.organizationId
const T = `/v1/projects/${pid}/tasks`
const D = `/p/${pid}/v1/data`
const AT = { project: `/v1/projects/${pid}/approval-rules`, organization: `/v1/organizations/${oid}/approval-rules`, instance: '/v1/instance/approval-rules' }
let ann: Who, ben: Who, cat: Who, admin: Who, writer: Who
let token = '', agent = ''
const ds = (name = 'production') => app.dataset(app.project(pid), name)
const ctxOf = (w: Who, name = 'production') => ({ project: app.project(pid), ds: ds(name), access: app.identity.access({ kind: 'user', user: app.admin.userById(w.user.id)! } as never, pid) })
const set = async (rules: unknown[], level: keyof typeof AT = 'project', o: object = {}) => { const r = await call('PUT', AT[level], { body: { rules, ...o } }); assert.equal(r.status, 200, r.text) }
const RULE = { id: 'four-eyes', review: true, types: ['post'], approvers: { roles: ['editor'] } }
const actions = (list: unknown[], o: object = {}, more: object = {}) => call('POST', `${D}/actions/production`, { ...o, body: { actions: list, ...more } })
const edit = async (w: Who, id: string, title: string, type = 'post') => {
  const has = app.store.load(ds()).has(id) || app.store.load(ds()).has(`drafts.${id}`)
  const r = await actions([has ? { actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { title } } } : { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, title } }], as(w))
  assert.equal(r.status, 200, r.text)
}
const publish = (o: object, id: string, more: object = {}) => actions([{ actionType: 'sanity.action.document.publish', publishedId: id }], o, more)
const ask = async (w: Who, id: string, more: object = {}) => { const r = await actions([{ actionType: 'separe.action.document.requestReview', publishedId: id, ...more }], as(w)); assert.equal(r.status, 200, r.text); return r.json.reviews[0] }
const decide = (w: Who, taskId: string, decision: string, comment?: string) => decideTask(call, T, taskId, { ...as(w), body: { decision, comment } })
const live = (id: string, name = 'production') => app.store.load(ds(name)).get(id)?.title
const refused = (r: Res, code = 'review_required', status = 409) => { assert.equal(r.status, status, r.text); assert.equal(r.json.error.code, code, r.text) }
const throwsReview = (f: () => unknown) => assert.throws(f, (e: any) => e.code === 'review_required' && e.status === 409 && !!e.hint)
const info = (w: Who, id: string) => (app.content.documentInfo(ctxOf(w), id) as { review?: any }).review

before(async () => {
  const types = [...['post', 'page'].map((name) => ({ name, type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'image', type: 'image' }, { name: 'link', type: 'reference', to: [{ type: 'topic' }] }] })),
    { name: 'topic', type: 'document', taxonomy: { hierarchical: true }, fields: [] }, { name: 'chapter', type: 'document', tree: {}, fields: [{ name: 'title', type: 'string' }] }]
  types.push({ name: 'article', type: 'document', i18n: 'document', translationSync: true, fields: [{ name: 'title', type: 'string' }, { name: 'code', type: 'string', options: { translate: 'copy' } }] } as never)
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types } } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'de', title: 'German' }], defaultLanguage: 'en' } } })).status, 200)
  ann = await h.member('ann@review.test', 'editor') as Who
  ben = await h.member('ben@review.test', 'editor') as Who
  cat = await h.member('cat@review.test', 'editor') as Who
  admin = await h.member('admin@review.test', 'admin') as Who
  writer = await h.member('writer@review.test', 'contributor') as Who
  token = await h.token(['content:read', 'content:write', 'content:publish'])
  agent = await h.token(['admin'])
})

test('without a rule nothing changes: no state, no request, publishing as before', async () => {
  await edit(ann, 'free', 'One')
  assert.equal(info(ann, 'free'), undefined)
  refused(await actions([{ actionType: 'separe.action.document.requestReview', publishedId: 'free' }], as(ann)), 'review_not_needed')
  assert.equal((await publish(as(ann), 'free')).status, 200)
  assert.equal((await publish({ token }, 'free')).status, 200)
})

test('ask, approve, publish; a change after it asks again', async () => {
  await set([RULE])
  await edit(ann, 'p1', 'One')
  assert.equal(info(ann, 'p1').state, 'none')
  const no = await publish(as(ann), 'p1')
  refused(no)
  assert.match(no.json.error.hint, /requestReview/)
  assert.deepEqual(no.json.error.details.documents, [{ id: 'p1', type: 'post' }])
  refused(await publish(as(ann), 'p1', { dryRun: true }))
  const dry = await actions([{ actionType: 'separe.action.document.requestReview', publishedId: 'p1' }], as(ann), { dryRun: true })
  assert.equal(dry.json.reviews[0].dryRun, true, dry.text)
  assert.equal(info(ann, 'p1').state, 'none')
  const asked = await ask(ann, 'p1', { note: 'The new price' })
  assert.equal(asked.created, true)
  assert.equal((await ask(ann, 'p1')).created, false, 'the same content is asked about once')
  const taskId = asked.review.taskId
  assert.equal(inboxCounts(app, ctxOf(ben).access).needs, 1, 'an approver finds it in Needs you')
  assert.equal(inboxCounts(app, ctxOf(ann).access).needs, 0, 'the author does not')
  const task = (await call('GET', `${T}/${encodeURIComponent(taskId)}`, as(ben))).json.task
  assert.deepEqual(task.details.changes.map((c: any) => [c.path, c.before, c.after]), [['title', null, 'One']])
  assert.equal(task.details.note, 'The new price')
  assert.equal(task.approval.mayApprove, true)
  assert.equal((await decide(ann, taskId, 'approve')).json.error.code, 'review_own_change')
  const ok = await decide(ben, taskId, 'approve')
  assert.equal(ok.json.task?.status, 'approved', JSON.stringify(ok.json))
  assert.equal(live('p1'), undefined, 'approving publishes nothing')
  assert.deepEqual([info(ann, 'p1').state, info(ann, 'p1').approvedBy], ['approved', ['ben@review.test']])
  await edit(ann, 'p1', 'Two')
  assert.equal(info(ann, 'p1').state, 'changed')
  refused(await publish(as(ann), 'p1'))
  await edit(ann, 'p1', 'One')
  refused(await publish(as(ann), 'p1'))
  const again = await ask(ann, 'p1')
  assert.equal((await decide(ben, again.review.taskId, 'approve')).json.task.status, 'approved')
  const done = await publish(as(ann), 'p1')
  assert.equal(done.status, 200, done.text)
  assert.equal(live('p1'), 'One')
})

test('approve and publish; reject with a comment; withdraw; who may not decide', async () => {
  await set([RULE])
  await edit(writer, 'p2', 'Draft')
  const a = await ask(writer, 'p2')
  assert.equal((await decide(writer, a.review.taskId, 'approve')).status, 403)
  assert.equal((await decide(admin, a.review.taskId, 'approve')).json.error.code, 'approval_rule_forbids', 'the rule names editors')
  for (const t of [token, agent]) assert.equal((await decideTask(call, T, a.review.taskId, { token: t, body: { decision: 'approve' } })).json.error.code, 'human_required')
  const no = await decide(ben, a.review.taskId, 'reject', 'Say what changed')
  assert.equal(no.json.task.status, 'rejected', JSON.stringify(no.json))
  assert.deepEqual([info(writer, 'p2').state, info(writer, 'p2').comment], ['rejected', 'Say what changed'])
  assert.equal(stmt(app.admin.db, "SELECT COUNT(*) AS n FROM inbox_notifications WHERE user_id = ? AND kind = 'review.decided'").get(writer.user.id)!.n, 1)
  await edit(writer, 'p2', 'Better')
  const b = await ask(writer, 'p2')
  assert.equal((await decide(ben, b.review.taskId, 'cancel')).status, 403)
  assert.equal((await decide(writer, b.review.taskId, 'cancel')).json.task.status, 'cancelled')
  const c = await ask(writer, 'p2')
  const done = await decide(ben, c.review.taskId, 'publish')
  assert.equal(done.json.task?.status, 'approved', JSON.stringify(done.json))
  assert.equal(live('p2'), 'Better')
  assert.equal((await decide(cat, c.review.taskId, 'approve')).json.error.code, 'task_closed')
  await set([])
  assert.equal(info(ann, 'p2'), undefined)
})

test('several people edited: none of them approves; two approvals; an approver who lost the role does not count', async () => {
  await set([{ ...RULE, count: 2 }])
  await edit(writer, 'p3', 'A')
  await edit(ann, 'p3', 'B')
  const dan = await h.member('dan@review.test', 'editor') as Who
  const a = await ask(writer, 'p3')
  assert.equal((await decide(ann, a.review.taskId, 'approve')).json.error.code, 'review_own_change')
  const first = await decide(ben, a.review.taskId, 'publish')
  assert.equal(first.json.task?.status, 'open', JSON.stringify(first.json))
  assert.equal(live('p3'), undefined)
  assert.equal((await decide(ben, a.review.taskId, 'approve')).json.error.code, 'already_approved')
  assert.equal((await decide(dan, a.review.taskId, 'approve')).json.task.status, 'approved')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/members/${dan.user.id}`, { body: { role: 'viewer' } })).status, 200)
  refused(await publish(as(ann), 'p3'))
  assert.equal((await call('PATCH', `/v1/projects/${pid}/members/${dan.user.id}`, { body: { role: 'editor' } })).status, 200)
  assert.equal((await publish(as(ann), 'p3')).status, 200)
})

test('who created an API token does not approve what it wrote, also after the token is gone', async () => {
  await set([{ ...RULE, approvers: { roles: ['editor', 'admin'] } }])
  const made = await call('POST', `/v1/projects/${pid}/tokens`, { ...as(admin), body: { label: 'Importer', permissions: ['content:read', 'content:write'] } })
  assert.equal(made.status, 201, made.text)
  const secret = made.json.secret ?? made.json.token.secret, id = made.json.id ?? made.json.token.id
  const write = async (doc: string) => { const r = await actions([{ actionType: 'sanity.action.document.create', publishedId: doc, attributes: { _type: 'post', title: 'By token' } }], { token: secret }); assert.equal(r.status, 200, r.text) }
  await write('tk1'); await write('tk2'); await write('tk3')
  const a = await ask(ann, 'tk1')
  assert.equal((await decide(admin, a.review.taskId, 'approve')).json.error.code, 'review_own_change')
  assert.equal((await decide(ben, a.review.taskId, 'publish')).json.task?.status, 'approved')
  assert.equal(live('tk1'), 'By token')
  // In a release too: the version starts from the token's draft.
  const rel = releases(app).create(ctxOf(cat) as never, { title: 'Token', releaseType: 'asap' })
  releases(app).putVersion(ctxOf(cat) as never, rel.id, 'tk3', {})
  const b = await ask(ann, 'tk3', { releaseId: rel.id })
  assert.equal((await decide(admin, b.review.taskId, 'approve')).json.error.code, 'review_own_change')
  // Deleting the token does not hide who created it.
  assert.ok((await call('DELETE', `/v1/projects/${pid}/tokens/${id}`, as(admin))).status < 300)
  const c = await ask(ann, 'tk2')
  assert.equal((await decide(admin, c.review.taskId, 'approve')).json.error.code, 'review_own_change')
  assert.equal((await decide(ben, c.review.taskId, 'approve')).json.task?.status, 'approved')
})

test('the exception: an administrator with a reason, recorded; never a member, a token or an agent; a rule can forbid it', async () => {
  await set([RULE])
  await edit(admin, 'p4', 'Now')
  const why = { reviewException: { reason: 'Legal is away' } }
  refused(await publish(as(ann), 'p4', why), 'review_exception_forbidden', 403)
  refused(await publish({ token }, 'p4', why), 'review_exception_forbidden', 403)
  refused(await publish({ token: agent }, 'p4', why), 'review_exception_forbidden', 403)
  refused(await publish(as(admin), 'p4', { reviewException: { reason: '  ' } }), 'review_reason_required', 400)
  refused(await publish(as(admin), 'p4', { reviewException: 'because' }), 'review_reason_required', 400)
  assert.equal(info(admin, 'p4').exception, true)
  assert.equal(info(ann, 'p4').exception, false)
  await set([{ ...RULE, exception: false }])
  refused(await publish(as(admin), 'p4', why), 'review_exception_forbidden', 403)
  await set([RULE])
  const ok = await publish(as(admin), 'p4', why)
  assert.equal(ok.status, 200, ok.text)
  const log = (await call('GET', `/v1/projects/${pid}/activity?action=review.exception`)).json
  assert.match(JSON.stringify(log), /Legal is away/)
})

test('every way to publish meets the rule', async (t) => {
  await set([])
  await edit(ann, 'live', 'Old')
  assert.equal((await publish(as(ann), 'live')).status, 200)
  await set([RULE])
  await edit(ann, 'live', 'New')
  await t.test('mutate API', async () => {
    refused(await call('POST', `${D}/mutate/production`, { ...as(admin), body: { mutations: [{ patch: { id: 'live', set: { title: 'X' } } }] } }))
    refused(await call('POST', `${D}/mutate/production`, { token, body: { mutations: [{ create: { _id: 'direct', _type: 'post', title: 'X' } }] } }))
    assert.equal((await call('POST', `${D}/mutate/production`, { token, body: { mutations: [{ create: { _id: 'direct-page', _type: 'page', title: 'X' } }] } })).status, 200, 'a type no rule covers')
  })
  await t.test('API tokens and agents', async () => { refused(await publish({ token }, 'live')); refused(await publish({ token: agent }, 'live')) })
  await t.test('bulk: per document', async () => {
    await edit(ann, 'bulk-page', 'P', 'page')
    const r = await call('POST', `${D}/bulk/production`, { ...as(ann), body: { ids: ['live', 'bulk-page'], action: 'publish' } })
    assert.equal(r.status, 200, r.text)
    assert.match(JSON.stringify(r.json), /review_required/)
    assert.equal(live('live'), 'Old'); assert.equal(live('bulk-page'), 'P')
  })
  await t.test('upsert with publish', () => {
    const run = () => upsertDocuments(app, ctxOf(ann) as never, { type: 'post', documents: [{ _id: 'up1', title: 'Up' }], publish: true } as never)
    try { assert.match(JSON.stringify(run()), /review_required/) } catch (e: any) { assert.match(JSON.stringify([e.code, e.details]), /review_required/) }
    assert.equal(live('up1'), undefined)
  })
  await t.test('content service writes (plugins, automations, translations)', () => {
    throwsReview(() => app.content.actions(ctxOf(ann) as never, [{ actionType: 'publish', id: 'live' }] as never))
    throwsReview(() => app.content.mutate(ctxOf(ann) as never, [{ patch: { id: 'live', set: { title: 'X' } } }] as never))
  })
  await t.test('a commit past the pipeline is refused by the store guard', () => {
    const d = app.store.load(ds()).get('live')!
    throwsReview(() => app.content.commit(ctxOf(admin) as never, { transactionId: 'tx-raw', author: 'x', upserts: [{ ...d, title: 'Raw', _rev: 'tx-raw' }], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 1 } as never, {}))
  })
  await t.test('promotion: refused, passes for approved content, and with the exception', async () => {
    await set([])
    assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging' } })).status, 201)
    const put = (title: string) => app.content.mutate(ctxOf(admin, 'staging') as never, [{ createOrReplace: { _id: 'live', _type: 'post', title } }] as never)
    put('Staged')
    await set([{ ...RULE, datasets: ['production'] }])
    const promote = (body: object) => call('POST', `/v1/projects/${pid}/datasets/staging/promote`, { ...as(admin), body: { to: 'production', ids: ['live'], ...body } })
    refused(await promote({ dryRun: true })); refused(await promote({}))
    assert.equal(live('live'), 'Old')
    const ok = await promote({ reviewException: { reason: 'Moved by hand' } })
    assert.equal(ok.status, 200, ok.text)
    assert.equal(live('live'), 'Staged')
    await set([RULE])
  })
  await t.test('archive import: the document is left out, as a draft it comes in', async () => {
    const imp = (as: string) => importArchive(app, ctxOf(admin) as never, { format: 'ndjson', datasets: new Map([['', [{ _id: 'imp', _type: 'post', title: 'Imported' }]]]), assets: new Map(), tmpDir: '', cleanup() {} } as never, { as })
    const r = await imp('published') as any
    assert.deepEqual(r.items.filter((x: any) => x.id === 'imp').map((x: any) => [x.status, x.reason]), [['error', 'review_required']])
    assert.equal(live('imp'), undefined)
    await imp('draft')
    assert.equal(live('drafts.imp'), 'Imported')
  })
  await t.test('tree moves keep the change in the draft', async () => {
    await set([])
    await edit(ann, 'ch', 'C', 'chapter'); await publish(as(ann), 'ch')
    await set([{ id: 'ch', review: true, types: ['chapter'] }])
    applyPatches(app, ctxOf(ann) as never, app.store.load(ds()), [{ id: 'ch', set: { title: 'Moved' }, unset: [] }] as never, [])
    assert.equal(live('ch'), 'C'); assert.equal(live('drafts.ch'), 'Moved')
    await set([RULE])
  })
  await t.test('content migrations by the server operator are exempt; clean-ups too', async () => {
    await localAdapter(app, pid).mutate('production', [{ patch: { id: 'live', set: { title: 'Migrated' } } }] as never, { dryRun: false } as never)
    assert.equal(live('live'), 'Migrated')
  })
  await t.test('taxonomy merge', async () => {
    await set([])
    const c = ctxOf(admin) as never
    app.content.mutate(c, [{ create: { _id: 't1', _type: 'topic', title: 'T1', slug: { _type: 'slug', current: 't1' } } }, { create: { _id: 't2', _type: 'topic', title: 'T2', slug: { _type: 'slug', current: 't2' } } }, { createOrReplace: { _id: 'tagged', _type: 'post', title: 'Tagged', link: { _type: 'reference', _ref: 't1' } } }] as never)
    await set([RULE])
    const merge = (more: object = {}) => call('POST', `/v1/projects/${pid}/taxonomies/production/merge`, { ...as(admin), body: { source: 't1', target: 't2', ...more } })
    const r = await merge()
    if (r.status !== 404) { refused(r); assert.equal((await merge({ reviewException: { reason: 'Tidy up' } })).status, 200) }
  })
})

test('releases and schedules: the approval is for what goes out, checked when planned and when it runs', async () => {
  await set([RULE])
  const svc = releases(app)
  const c = (w: Who) => ctxOf(w) as never
  await edit(writer, 'r1', 'In release')
  const rel = svc.create(c(ann), { title: 'Spring', releaseType: 'asap' })
  svc.putVersion(c(ann), rel.id, 'r1')
  throwsReview(() => svc.publish(c(ann), rel.id))
  const soon = new Date(Date.now() + 3_600_000).toISOString()
  throwsReview(() => svc.schedule(c(ann), rel.id, { publishAt: soon }))
  assert.equal(svc.validate(c(ann), rel.id).documents[0].errors.some((e: any) => e.code === 'review_required'), true)
  const a = await ask(ann, 'r1', { releaseId: rel.id })
  assert.equal((await decide(ben, a.review.taskId, 'publish')).status, 400, 'a version goes live with its release')
  assert.equal((await decide(ben, a.review.taskId, 'approve')).json.task.status, 'approved')
  svc.schedule(c(ann), rel.id, { publishAt: soon })
  // The rule changes before it runs: nobody who approved is an approver any more.
  await set([{ ...RULE, approvers: { users: [cat.user.id] } }])
  const failed = svc.runDue(new Date(Date.now() + 7_200_000))
  assert.equal(failed.releases.find((x) => x.id === rel.id)?.error, 'review_required')
  await set([RULE])
  svc.publish(c(ann), rel.id)
  assert.equal(live('r1'), 'In release')
  // A changed version closes its open request.
  await edit(writer, 'r2', 'V1')
  const rel2 = svc.create(c(ann), { title: 'Later', releaseType: 'asap' })
  svc.putVersion(c(ann), rel2.id, 'r2')
  const b = await ask(ann, 'r2', { releaseId: rel2.id })
  svc.putVersion(c(ben), rel2.id, 'r2', { patch: { set: { title: 'V2' } } })
  assert.equal((await decide(cat, b.review.taskId, 'approve')).json.error.code, 'task_closed')
  const b2 = await ask(ann, 'r2', { releaseId: rel2.id })
  assert.equal((await decide(ben, b2.review.taskId, 'approve')).json.error.code, 'review_own_change', 'who changed the version is an author')
  // A single document's schedule.
  await edit(ann, 's1', 'Sched')
  throwsReview(() => svc.scheduleDocument(c(ann), { documentId: 's1', at: soon }))
  const s = await ask(ann, 's1')
  await decide(ben, s.review.taskId, 'approve')
  svc.scheduleDocument(c(ann), { documentId: 's1', at: soon })
  await edit(ann, 's1', 'Changed after')
  const run = svc.runDue(new Date(Date.now() + 7_200_000))
  assert.deepEqual(run.schedules.map((x) => x.error), ['review_required'])
  assert.equal(live('s1'), undefined)
  // With the exception the schedule goes out as it was.
  svc.scheduleDocument(c(admin), { documentId: 's1', at: soon, reviewException: { reason: 'Agreed by phone' } })
  assert.deepEqual(svc.runDue(new Date(Date.now() + 7_200_000)).schedules.map((x) => x.ok), [true])
  assert.equal(live('s1'), 'Changed after')
  // Revert with publish: an administrator, or content that was approved.
  await set([])
  await edit(ann, 'rv', 'Old'); await publish(as(ann), 'rv')
  const rel3 = svc.create(c(ann), { title: 'Swap', releaseType: 'asap' })
  svc.putVersion(c(ann), rel3.id, 'rv', { patch: { set: { title: 'New' } } })
  svc.publish(c(ann), rel3.id)
  await set([RULE])
  throwsReview(() => svc.revert(c(cat), rel3.id, { publish: true }))
  assert.equal(live('rv'), 'New')
  svc.revert(c(admin), rel3.id, { publish: true })
  assert.equal(live('rv'), 'Old')
})

test('unpublish and delete are not held without takedown; publishing again of approved content passes; Trash', async () => {
  await set([RULE])
  await edit(ann, 'u1', 'Kept')
  const a = await ask(ann, 'u1')
  await decide(ben, a.review.taskId, 'publish')
  assert.equal((await actions([{ actionType: 'sanity.action.document.unpublish', publishedId: 'u1' }], as(ann))).status, 200)
  refused(await publish(as(ann), 'u1'))
  await set([])
  await publish(as(ann), 'u1')
  await edit(ann, 'u2', 'Never approved'); await publish(as(ann), 'u2')
  await set([RULE])
  assert.equal((await actions([{ actionType: 'sanity.action.document.delete', publishedId: 'u1' }, { actionType: 'sanity.action.document.delete', publishedId: 'u2' }], as(ann))).status, 200)
  assert.equal(restoreOne(app, ctxOf(ann) as never, 'u1').restoredAs, 'published', 'its content was approved')
  const asDraft = restoreOne(app, ctxOf(ann) as never, 'u2')
  assert.equal(asDraft.restoredAs, 'draft')
  assert.ok(asDraft.warnings!.some((w) => w.code === 'review_required'))
  await actions([{ actionType: 'sanity.action.document.delete', publishedId: 'u2' }], as(ann))
  await edit(ann, 'u3', 'x')
})

test('an agent\'s draft: publishing it from its review counts the approvals of the rule', async () => {
  await set([{ ...RULE, approvers: { roles: ['editor'] } }])
  const r = await actions([{ actionType: 'sanity.action.document.create', publishedId: 'ag1', attributes: { _type: 'post', title: 'By the agent' } }], { token })
  assert.equal(r.status, 200, r.text)
  const id = 'review:production:ag1'
  assert.equal((await decide(admin, id, 'publish')).json.error.code, 'approval_rule_forbids')
  const ok = await decide(ben, id, 'publish')
  assert.equal(ok.json.task?.status, 'approved', JSON.stringify(ok.json))
  assert.equal(live('ag1'), 'By the agent')
})

test('an approved held call that publishes: whoever approved it is the review, for the draft they saw', async () => {
  await set([{ ...RULE, hold: true, approvers: { roles: ['editor'] } }])
  const mcp = async (name: string, args: object) => { const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } }); return JSON.parse(r.json.result?.content[0].text ?? JSON.stringify(r.json)) }
  await edit(ann, 'held', 'Held')
  await edit(ann, 'held2', 'Held')
  const a = await mcp('run_document_actions', { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'held' }] }), b = await mcp('run_document_actions', { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'held2' }] })
  assert.equal(a.status, 'approval_required', JSON.stringify(a))
  await new Promise((r) => setTimeout(r, 5))
  await edit(ann, 'held2', 'Changed since')
  assert.equal((await decide(ben, `call:${a.approval.id}`, 'approve')).json.task?.status, 'approved')
  assert.equal(live('held'), 'Held')
  assert.equal((await decide(ben, `call:${b.approval.id}`, 'approve')).json.task?.status, 'failed')
  assert.equal(live('held2'), undefined)
  // The author approving the agent's publish of their own draft is no review.
  await edit(ann, 'held3', 'Mine')
  const c = await mcp('run_document_actions', { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'held3' }] })
  await decide(ann, `call:${c.approval.id}`, 'approve')
  assert.equal(live('held3'), undefined)
})

test('an approved held call is a review only of what the call shows, and never by who wrote it', async () => {
  await set([RULE])
  const svc = releases(app)
  const tag = { via: 'mcp', name: 'Helper' } as never
  // An agent connected by ann: her account is its author.
  const base = ctxOf(ann)
  const agentCtx = { ...base, access: { ...base.access, agent: tag } } as never
  const held = (by: Who, run: () => unknown) => runApprovedBy({ userId: by.user.id, tag, heldAt: new Date(Date.now() + 1000).toISOString(), task: 'call:none' }, run as never)
  const write = (id: string) => () => app.content.mutate(agentCtx, [{ createOrReplace: { _id: id, _type: 'post', title: 'Straight in' } }] as never)
  throwsReview(() => held(ann, write('own-call')))
  held(ben, write('other-call'))
  assert.equal(live('other-call'), 'Straight in')
  // The call names a release, not the content: the versions have their own review.
  await edit(writer, 'own-rel', 'Draft')
  const rel = svc.create(ctxOf(ben) as never, { title: 'Held', releaseType: 'asap' })
  svc.putVersion(ctxOf(ben) as never, rel.id, 'own-rel', { patch: { set: { title: 'By ben' } } })
  throwsReview(() => held(ben, () => svc.publish(agentCtx, rel.id)))
  assert.equal(live('own-rel'), undefined)
  // A promotion names another dataset, not its content.
  const p = app.project(pid)
  await set([])
  app.content.mutate({ ...ctxOf(ben), ds: ensureDataset(app, pid, 'staging') } as never, [{ create: { _id: 'own-promo', _type: 'post', title: 'By ben' } }] as never)
  const doc = app.store.load(ds('staging')).get('own-promo')!
  await set([RULE])
  throwsReview(() => held(ben, () => promotionReview(app, p, ds(), [doc], new Map(), { access: (agentCtx as any).access }, 'system')))
})

test('a translation edited in the write that syncs it is reviewed like any edit', async () => {
  await set([])
  const m = (w: Who, mutations: unknown[]) => call('POST', `${D}/mutate/production`, { ...as(w), body: { mutations } })
  assert.equal((await m(ann, [{ create: { _id: 'src', _type: 'article', title: 'Source', code: 'A' } }, { create: { _id: 'tr', _type: 'article', _translationOf: 'src', _lang: 'de', title: 'Quelle', code: 'A' } }])).status, 200)
  await set([{ ...RULE, types: ['article'] }])
  // The source is written unchanged; the translation changes a synced field (put back by the sync) and its own title.
  for (const list of [
    [{ patch: { id: 'src', set: { code: 'A' } } }, { patch: { id: 'tr', set: { code: 'B', title: 'Not reviewed' } } }],
    [{ patch: { id: 'tr', set: { code: 'B', title: 'Not reviewed' } } }, { patch: { id: 'src', set: { code: 'A' } } }],
  ]) refused(await m(ann, list))
  assert.equal(live('tr'), 'Quelle')
})

test('replacing a file: published documents under a rule are refused, scope "drafts" changes their drafts', async () => {
  await set([])
  const png = async (color: string) => ({ ...as(ann), raw: new Uint8Array(await sharp({ create: { width: 20, height: 20, channels: 3, background: color } }).png().toBuffer()) as BodyInit, headers: { 'content-type': 'image/png' } })
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=a.png`, await png('#a00'))
  assert.equal(up.status, 201, up.text)
  const file = up.json.document._id
  assert.equal((await call('POST', `${D}/mutate/production`, { ...as(ann), body: { mutations: [{ create: { _id: 'pic', _type: 'post', title: 'Pic', image: { _type: 'image', asset: { _type: 'reference', _ref: file } } } }] } })).status, 200)
  await set([RULE])
  const path = `/p/${pid}/v1/assets/production/${file}/replace?filename=b.png`
  refused(await call('POST', path, await png('#0a0')))
  const used = () => (app.store.load(ds()).get('pic') as any).image.asset._ref
  assert.equal(used(), file)
  const r = await call('POST', `${path}&scope=drafts`, await png('#0a0'))
  assert.equal(r.status, 201, r.text)
  assert.equal(used(), file)
  assert.equal((app.store.load(ds()).get('drafts.pic') as any).image.asset._ref, r.json.newId)
})

test('the revert of an agent run: an administrator brings back what was live, others ask', async () => {
  await set([])
  await edit(ann, 'run', 'Before'); await publish(as(ann), 'run')
  await set([RULE])
  // What src/ai/runtime/revert.ts sends.
  const back = (w: Who, tag?: object) => { const c = ctxOf(w); return app.content.mutate({ ...c, access: { ...c.access, ...(tag ? { agent: tag, principal: { ...c.access.principal, agent: { kind: 'personal', id: 'c', label: 'x' } } } : {}) } } as never, [{ createOrReplace: { _id: 'run', _type: 'post', title: 'Back' } }] as never, { strict: false, review: { restore: true } }) }
  throwsReview(() => back(ann))
  throwsReview(() => back(admin, { via: 'mcp', name: 'Helper' }))
  assert.equal(live('run'), 'Before')
  back(admin)
  assert.equal(live('run'), 'Back')
})

test('a rule for "*" is refused: it would cover nothing', async () => {
  for (const k of ['types', 'datasets']) refused(await call('PUT', AT.project, { body: { rules: [{ ...RULE, [k]: ['*'] }] } }), 'invalid_approval_rules', 400)
})

test('snapshot restore brings the data back as it was', async () => {
  await set([])
  await edit(ann, 'snap', 'Before'); await publish(as(ann), 'snap')
  const s = await dataops(app).snapshots.create(pid, { datasets: ['production'], label: 'x' } as never)
  await edit(ann, 'snap', 'After'); await publish(as(ann), 'snap')
  await set([RULE])
  await dataops(app).snapshots.restore(pid, s.id, { author: admin.user.id, confirm: true } as never)
  assert.equal(live('snap'), 'Before')
})

test('levels: a recommended rule is switched off or replaced below; a required one is not', async () => {
  await set([])
  await set([{ ...RULE, enforcement: 'recommended' }], 'organization')
  await edit(ann, 'lv', 'L')
  refused(await publish(as(ann), 'lv'))
  const seenRules = (await call('GET', AT.project)).json.inherited
  assert.deepEqual(seenRules.map((r: any) => [r.level, r.id, r.enforcement, r.state]), [['organization', 'four-eyes', 'recommended', 'on']])
  await set([], 'project', { off: ['organization:four-eyes'] })
  assert.equal((await call('GET', AT.project)).json.inherited[0].state, 'off')
  assert.equal(info(ann, 'lv'), undefined)
  await set([{ id: 'ours', review: true, types: ['post'], approvers: { roles: ['admin'] }, replaces: 'organization:four-eyes' }])
  assert.equal(info(ann, 'lv').approvers, 'admin')
  await set([RULE], 'organization')
  const bad = await call('PUT', AT.project, { body: { rules: [], off: ['organization:four-eyes'] } })
  refused(bad, 'invalid_approval_rules', 400)
  assert.ok(info(ann, 'lv').rules.includes('organization:four-eyes'), 'a rule made required holds again')
  for (const r of [{ id: 'x', hold: true, enforcement: 'recommended' }, { id: 'x', review: true, kinds: ['tool_call'] }, { id: 'x', count: 2, exception: false }]) {
    refused(await call('PUT', AT.organization, { body: { rules: [r] } }), 'invalid_approval_rules', 400)
  }
  await set([], 'organization'); await set([])
})

test('who may ask, and what an outsider sees', async () => {
  await set([RULE])
  const viewer = await h.member('viewer@review.test', 'viewer') as Who
  await edit(ann, 'w1', 'W')
  refused(await actions([{ actionType: 'separe.action.document.requestReview', publishedId: 'w1' }], as(viewer)), 'forbidden', 403)
  refused(await actions([{ actionType: 'separe.action.document.requestReview', publishedId: 'nope' }], as(ann)), 'not_found', 404)
  const pages = await h.token(['content:read', 'content:write'], { types: { read: ['page'], write: ['page'] } })
  const out = await actions([{ actionType: 'separe.action.document.requestReview', publishedId: 'w1' }], { token: pages })
  assert.ok(out.status === 404 || out.status === 403, out.text)
  const a = await ask(ann, 'w1')
  assert.equal((await call('GET', `${T}/${encodeURIComponent(a.review.taskId)}`, { token: pages })).status, 404)
  const byToken = await actions([{ actionType: 'separe.action.document.requestReview', publishedId: 'w1' }], { token })
  assert.equal(byToken.json.reviews[0].created, false, 'an agent asks and follows too')
  await edit(ann, 'bad', 'ok')
  assert.equal((await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'bad', patch: { unset: ['title'] } }], as(ann))).status, 200)
  refused(await actions([{ actionType: 'separe.action.document.requestReview', publishedId: 'bad' }], as(ann)), 'validation_failed', 422)
})
