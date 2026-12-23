// TES-973: a review rule with `takedown` also holds unpublishing and deleting a published document
// (src/inbox/document-reviews.ts).
//   - off by default: a rule without it holds publishing only
//   - with it, every way to take a published document down answers 409 review_required and changes nothing
//   - an approval is for one action, on the version that is live, for one time; who asked does not give it, and an
//     approval to publish never lets a document be taken down (or the other way round)
//   - the exception is an administrator's, with a reason; never an agent's or a token's
//   - a level below cannot loosen a required rule
import './all-modules.ts'
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type Res } from './security-helpers.ts'
import { decideTask } from './task-helpers.ts'
import { ensureDataset, replaceDataset } from '../src/dataops/core.ts'
import { releases } from '../src/releases/service.ts'
import { restoreOne } from '../src/content/trash.ts'
import { runApprovedBy } from '../src/ai/provenance.ts'
import { stmt } from '../src/store/sqlite/db.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
type Who = { cookie: string; csrf: string; user: { id: string } }
const as = (w: Who) => ({ cookie: w.cookie, csrf: w.csrf })
const oid = app.admin.project(pid)!.organizationId
const T = `/v1/projects/${pid}/tasks`
const D = `/p/${pid}/v1/data`
const AT = { project: `/v1/projects/${pid}/approval-rules`, organization: `/v1/organizations/${oid}/approval-rules` }
let ann: Who, ben: Who, cat: Who, admin: Who, writer: Who
let token = ''
const ds = (name = 'production') => app.dataset(app.project(pid), name)
const ctxOf = (w: Who, name = 'production') => ({ project: app.project(pid), ds: ds(name), access: app.identity.access({ kind: 'user', user: app.admin.userById(w.user.id)! } as never, pid) }) as never
const put = (rules: unknown[], level: keyof typeof AT = 'project', o: object = {}) => call('PUT', AT[level], { body: { rules, ...o } })
const set = async (rules: unknown[], level: keyof typeof AT = 'project', o: object = {}) => { const r = await put(rules, level, o); assert.equal(r.status, 200, r.text) }
const TYPES = ['post', 'topic', 'chapter']
const PUBLISHING = { id: 'four-eyes', review: true, types: TYPES, approvers: { roles: ['editor'] } }
const RULE = { ...PUBLISHING, takedown: true }
const actions = (list: unknown[], o: object = {}, more: object = {}) => call('POST', `${D}/actions/production`, { ...o, body: { actions: list, ...more } })
const mutate = (mutations: unknown[], o: object = {}, more: object = {}) => call('POST', `${D}/mutate/production`, { ...o, body: { mutations, ...more } })
const down = (how: 'unpublish' | 'delete', id: string, o: object, more: object = {}) => actions([{ actionType: `sanity.action.document.${how}`, publishedId: id }], o, more)
const ask = (w: Who, id: string, action: string, more: object = {}) => actions([{ actionType: 'separe.action.document.requestReview', publishedId: id, action, ...more }], as(w))
const asked = async (w: Who, id: string, action: string, more: object = {}): Promise<string> => { const r = await ask(w, id, action, more); assert.equal(r.status, 200, r.text); return r.json.reviews[0].review.taskId }
const decide = (w: Who, taskId: string, decision: string) => decideTask(call, T, taskId, { ...as(w), body: { decision } })
const allow = async (id: string, action: 'unpublish' | 'delete') => { const r = await decide(ben, await asked(ann, id, action), 'approve'); assert.equal(r.json.task?.status, 'approved', JSON.stringify(r.json)) }
const isLive = (id: string, name = 'production') => app.store.load(ds(name)).has(id)
const info = (w: Who, id: string) => (app.content.documentInfo(ctxOf(w), id) as { review?: any }).review
const refused = (r: Res, code = 'review_required', status = 409) => { assert.equal(r.status, status, r.text); assert.equal(r.json.error.code, code, r.text) }
const throwsReview = (f: () => unknown) => assert.throws(f, (e: any) => e.code === 'review_required' && e.status === 409 && !!e.hint)
/** A published document, written with no rule in force; then the rule. */
const live = async (ids: string[], type = 'post', extra: object = {}, rules: unknown[] = [RULE]) => {
  await set([]); await set([], 'organization')
  const r = await mutate(ids.map((_id) => ({ createOrReplace: { _id, _type: type, title: type === 'topic' ? _id : 'Live', ...extra } })), as(ann))
  assert.equal(r.status, 200, r.text)
  await set(rules)
}

before(async () => {
  const types = [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'topic', type: 'reference', to: [{ type: 'topic' }] }] }, { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'topic', type: 'document', taxonomy: { hierarchical: true }, fields: [] }, { name: 'chapter', type: 'document', tree: {}, fields: [{ name: 'title', type: 'string' }] }]
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types } } })).status, 200)
  ann = await h.member('ann@down.test', 'editor') as Who
  ben = await h.member('ben@down.test', 'editor') as Who
  cat = await h.member('cat@down.test', 'editor') as Who
  admin = await h.member('admin@down.test', 'admin') as Who
  writer = await h.member('writer@down.test', 'contributor') as Who
  token = await h.token(['content:read', 'content:write', 'content:publish'])
})

test('without the switch a review rule holds publishing only', async () => {
  await live(['off1', 'off2'], 'post', {}, [PUBLISHING])
  assert.equal(info(ann, 'off1').takedown, undefined)
  refused(await ask(ann, 'off1', 'unpublish'), 'review_not_needed')
  assert.equal((await down('unpublish', 'off1', as(ann))).status, 200)
  assert.equal((await down('delete', 'off2', { token })).status, 200)
})

test('the switch belongs to a review rule, and is a yes or a no', async () => {
  refused(await put([{ id: 'x', count: 2, takedown: true }]), 'invalid_approval_rules', 400)
  refused(await put([{ ...PUBLISHING, takedown: 'yes' }]), 'invalid_approval_rules', 400)
  await set([RULE])
  assert.equal((await call('GET', AT.project)).json.approvals.rules[0].takedown, true)
  await set([{ ...RULE, takedown: false }])
  assert.equal((await call('GET', AT.project)).json.approvals.rules[0].takedown, undefined)
})

test('every way to take a published document down is refused, and nothing changes', async () => {
  await live(['w1', 'w2'])
  for (const who of [as(ann), as(admin), { token }]) for (const how of ['unpublish', 'delete'] as const) {
    const r = await down(how, 'w1', who)
    refused(r)
    assert.equal(r.json.error.details.action, how)
    assert.deepEqual(r.json.error.details.documents, [{ id: 'w1', type: 'post', action: how }])
    assert.match(r.json.error.hint, new RegExp(`"action": "${how}"`))
    refused(await down(how, 'w1', who, { dryRun: true }))
  }
  refused(await mutate([{ delete: { id: 'w1' } }], as(ann)))
  refused(await mutate([{ delete: { query: '*[_type == "post"]' } }], as(ann)))
  // Deleted and created again in one request: the content that is live changed.
  refused(await mutate([{ delete: { id: 'w1' } }, { create: { _id: 'w1', _type: 'post', title: 'Other' } }], as(ann)))
  // … or its type did.
  refused(await mutate([{ delete: { id: 'w1' } }, { create: { _id: 'w1', _type: 'page', title: 'Live' } }], as(ann)))
  // What an unpublish leaves tells it from a delete, whatever was sent.
  assert.equal((await mutate([{ create: { _id: 'drafts.w1', _type: 'post', title: 'Kept' } }, { delete: { id: 'w1' } }], as(ann))).json.error.details.action, 'unpublish')
  for (const action of ['unpublish', 'trash']) {
    const r = await call('POST', `${D}/bulk/production`, { ...as(ann), body: { ids: ['w1', 'w2'], action } })
    assert.equal(r.status, 200, r.text)
    assert.match(r.text, /review_required/, action)
  }
  assert.ok(isLive('w1') && isLive('w2'))
  assert.equal((await down('delete', 'w1', { anonymous: true })).status, 401)
})

test('deleting a page from the tree, merging a term away', async () => {
  await live(['c1'], 'chapter')
  refused(await call('POST', `/p/${pid}/v1/tree/production/chapter/delete`, { ...as(ann), body: { id: 'c1' } }))
  refused(await call('POST', `/p/${pid}/v1/tree/production/chapter/delete`, { ...as(ann), body: { id: 'c1', reviewException: { reason: 'x' } } }), 'review_exception_forbidden', 403)
  assert.ok(isLive('c1'))
  assert.equal((await call('POST', `/p/${pid}/v1/tree/production/chapter/delete`, { ...as(admin), body: { id: 'c1', reviewException: { reason: 'Gone' } } })).status, 200)
  await live(['t1', 't2'], 'topic')
  const merge = { source: 't1', target: 't2' }
  const r = await call('POST', `/p/${pid}/v1/taxonomies/production/topic/merge`, { ...as(ann), body: merge })
  refused(r)
  assert.ok(isLive('t1'))
})

test('releases and schedules: refused when planned, and checked again when they run', async () => {
  await live(['r1', 'r2', 's1', 's2'])
  const svc = releases(app)
  const at = new Date(Date.now() + 3_600_000).toISOString(), later = new Date(Date.now() + 7_200_000)
  const rel = svc.create(ctxOf(ann), { title: 'Away', releaseType: 'asap' })
  svc.putVersion(ctxOf(ann), rel.id, 'r1', { action: 'unpublish' })
  const report = svc.publish(ctxOf(ann), rel.id, { dryRun: true }) as any
  assert.equal(report.valid, false, JSON.stringify(report))
  throwsReview(() => svc.publish(ctxOf(ann), rel.id))
  throwsReview(() => svc.schedule(ctxOf(ann), rel.id, { publishAt: at }))
  refused(await ask(ann, 'r1', 'delete', { releaseId: rel.id }), 'bad_request', 400)
  refused(await ask(ann, 'r2', 'unpublish', { releaseId: rel.id }), 'review_nothing_to_publish')
  // The review of the version in the release is of what the release does with it, and holds for that release alone.
  const id = await asked(ann, 'r1', 'unpublish', { releaseId: rel.id })
  assert.equal((await decide(ben, id, 'publish')).status, 400)
  assert.equal((await decide(ben, id, 'approve')).json.task?.status, 'approved')
  refused(await down('unpublish', 'r1', as(ann)))
  const other = svc.create(ctxOf(ann), { title: 'Another', releaseType: 'asap' })
  svc.putVersion(ctxOf(ann), other.id, 'r1', { action: 'unpublish' })
  throwsReview(() => svc.publish(ctxOf(ann), other.id))
  svc.publish(ctxOf(ann), rel.id)
  assert.equal(isLive('r1'), false)

  throwsReview(() => svc.scheduleDocument(ctxOf(ann), { documentId: 's1', action: 'unpublish', at }))
  await allow('s1', 'unpublish')
  const s = svc.scheduleDocument(ctxOf(ann), { documentId: 's1', action: 'unpublish', at })
  // Published again with other content meanwhile: the approval was for the version that was live.
  await set([]); assert.equal((await mutate([{ patch: { id: 's1', set: { title: 'New' } } }], as(ann))).status, 200); await set([RULE])
  assert.deepEqual(svc.runDue(later).schedules, [{ id: s.id, ok: false, error: 'review_required' }])
  assert.ok(isLive('s1'))
  // An administrator plans it with a reason; it holds when the scheduler runs.
  assert.throws(() => svc.scheduleDocument(ctxOf(ann), { documentId: 's2', action: 'unpublish', at, reviewException: { reason: 'x' } }), { code: 'review_exception_forbidden' })
  const e = svc.scheduleDocument(ctxOf(admin), { documentId: 's2', action: 'unpublish', at, reviewException: { reason: 'The offer ends' } })
  assert.deepEqual(svc.runDue(later).schedules, [{ id: e.id, ok: true }])
  assert.equal(isLive('s2'), false)
})

test('a promotion and an import that remove what is live, and a commit that skips the pipeline', async () => {
  await live(['m1'])
  ensureDataset(app, pid, 'staging')
  const promote = (body: object) => call('POST', `/v1/projects/${pid}/datasets/staging/promote`, { body: { to: 'production', ...body } })
  refused(await promote({ mode: 'all', dryRun: true }))
  refused(await promote({ mode: 'all' }))
  refused(await promote({ deleteMissing: true }))
  const keep = [...app.store.load(ds()).values()].filter((d) => d._id !== 'm1')
  throwsReview(() => replaceDataset(app, app.project(pid), ds(), keep, { author: ann.user.id, kind: 'import' }))
  const w = { transactionId: 'tx-direct', author: 'system', upserts: [], deletes: ['m1'], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 1 }
  throwsReview(() => app.store.commit(ds(), w as never))
  assert.ok(isLive('m1'))
  // A restore of the dataset as it was is no edit.
  replaceDataset(app, app.project(pid), ds(), keep, { author: admin.user.id, kind: 'restore' })
  assert.equal(isLive('m1'), false)
})

test('ask, approve, take down: one action, one version, one time', async () => {
  await live(['a1', 'a2', 'a3'])
  const id = await asked(ann, 'a1', 'unpublish', { note: 'The offer ended' })
  assert.equal((await ask(cat, 'a1', 'unpublish')).json.reviews[0].created, false, 'asked about once')
  const task = (await call('GET', `${T}/${encodeURIComponent(id)}`, as(ben))).json.task
  assert.deepEqual([task.details.action, task.details.note, task.details.changes, task.canDecide], ['unpublish', 'The offer ended', [], true])
  assert.match(task.summary, /^Unpublish /)
  assert.equal((await decide(ann, id, 'approve')).json.error.code, 'review_own_change')
  assert.equal((await decide(writer, id, 'approve')).status, 403)
  assert.equal((await decide(admin, id, 'approve')).json.error.code, 'approval_rule_forbids')
  assert.equal((await decide(ben, id, 'approve')).json.task?.status, 'approved')
  assert.ok(isLive('a1'), 'approving takes nothing down')
  assert.deepEqual([info(ann, 'a1').takedown.unpublish.state, info(ann, 'a1').takedown.delete.state], ['approved', 'none'])
  refused(await down('delete', 'a1', as(ann)))
  // A draft of the document changes nothing about it.
  assert.equal((await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'a1', patch: { set: { title: 'Draft' } } }], as(ann))).status, 200)
  // It lets the document go down, never its draft go live.
  refused(await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'a1' }], as(ann)))
  assert.equal((await down('unpublish', 'a1', as(ann))).status, 200)
  // Published again, it asks again.
  await set([]); assert.equal((await mutate([{ createOrReplace: { _id: 'a1', _type: 'post', title: 'Live' } }], as(ann))).status, 200); await set([RULE])
  refused(await down('unpublish', 'a1', as(ann)))
  // Another version goes live: the approval is for the old one.
  await allow('a2', 'delete')
  await set([]); assert.equal((await mutate([{ patch: { id: 'a2', set: { title: 'New' } } }], as(ann))).status, 200); await set([RULE])
  assert.equal(info(ann, 'a2').takedown.delete.state, 'changed')
  refused(await down('delete', 'a2', as(ann)))
  // Approve and do it in one step; the Trash brings it back as a draft (it was never approved to be live).
  const del = await asked(ann, 'a3', 'delete')
  assert.equal((await decide(ann, del, 'publish')).json.error.code, 'review_own_change')
  assert.equal((await decide(ben, del, 'publish')).json.task?.status, 'approved')
  assert.equal(isLive('a3'), false)
  assert.equal(restoreOne(app, ctxOf(ann), 'a3').restoredAs, 'draft')
})

test('an approval to publish is none to take down, and an approved takedown none to publish', async () => {
  await live(['b1'])
  assert.equal((await actions([{ actionType: 'sanity.action.document.edit', publishedId: 'b1', patch: { set: { title: 'Better' } } }], as(ann))).status, 200)
  const r = await actions([{ actionType: 'separe.action.document.requestReview', publishedId: 'b1' }], as(ann))
  await decide(ben, r.json.reviews[0].review.taskId, 'publish')
  assert.equal(app.store.load(ds()).get('b1')!.title, 'Better')
  refused(await down('unpublish', 'b1', as(ann)))
  await live(['b2'])
  await allow('b2', 'unpublish')
  assert.equal((await down('unpublish', 'b2', as(ann))).status, 200)
  refused(await actions([{ actionType: 'sanity.action.document.publish', publishedId: 'b2' }], as(ann)))
})

test('several approvers, and approvers whose rights went away', async () => {
  await live(['n1'], 'post', {}, [{ ...RULE, count: 2 }])
  const id = await asked(writer, 'n1', 'delete')
  assert.equal((await decide(ben, id, 'publish')).json.task?.status, 'open')
  assert.ok(isLive('n1'))
  assert.equal((await decide(cat, id, 'approve')).json.task?.status, 'approved')
  await set([{ ...RULE, count: 3 }])
  refused(await down('delete', 'n1', as(ann)))
  await set([{ ...RULE, count: 2 }])
  assert.equal((await down('delete', 'n1', as(ann))).status, 200)
})

test('the exception: an administrator with a reason, recorded; nobody else', async () => {
  await live(['e1', 'e2'])
  const reason = { reviewException: { reason: 'A wrong price' } }
  refused(await down('unpublish', 'e1', as(ann), reason), 'review_exception_forbidden', 403)
  refused(await down('unpublish', 'e1', { token: await h.token(['admin']) }, reason), 'review_exception_forbidden', 403)
  refused(await down('unpublish', 'e1', as(admin), { reviewException: { reason: ' ' } }), 'review_reason_required', 400)
  assert.equal((await down('unpublish', 'e1', as(admin), reason)).status, 200)
  const row = stmt(app.admin.db, "SELECT details FROM audit_log WHERE action = 'review.exception' AND target_id = 'e1'").get() as { details: string }
  assert.deepEqual([JSON.parse(row.details).reason, JSON.parse(row.details).action], ['A wrong price', 'unpublish'])
  await set([{ ...RULE, exception: false }])
  refused(await down('delete', 'e2', as(admin), reason), 'review_exception_forbidden', 403)
  assert.equal(info(admin, 'e2').takedown.delete.exception, false)
})

test('a held call that deletes: who approved it is the review of the version they saw, never the person behind the agent', async () => {
  await live(['h1', 'h2'])
  const tag = { via: 'mcp', name: 'Helper' } as never
  const base = ctxOf(ann) as any
  const agentCtx = { ...base, access: { ...base.access, agent: tag } } as never
  const held = (by: Who, heldAt: number, id: string) => runApprovedBy({ userId: by.user.id, tag, heldAt: new Date(heldAt).toISOString(), task: 'call:none' }, () => app.content.actions(agentCtx, [{ actionType: 'delete', id }]) as never)
  throwsReview(() => app.content.actions(agentCtx, [{ actionType: 'delete', id: 'h1' }]))
  throwsReview(() => held(ann, Date.now() + 1000, 'h1'))
  throwsReview(() => held(ben, Date.now() - 60_000, 'h2'))
  held(ben, Date.now() + 1000, 'h1')
  assert.equal(isLive('h1'), false)
})

test('levels: a required rule of the organization holds with its switch; a project only adds', async () => {
  await live(['l1', 'l2'], 'post', {}, [])
  await set([RULE], 'organization')
  refused(await put([{ ...PUBLISHING, replaces: 'organization:four-eyes' }]), 'invalid_approval_rules', 400)
  refused(await put([], 'project', { off: ['organization:four-eyes'] }), 'invalid_approval_rules', 400)
  await set([{ ...PUBLISHING, takedown: false }])
  refused(await down('delete', 'l1', as(ann)))
  // The project turns the switch on for a rule the organization asks only for publishing.
  await set([PUBLISHING], 'organization')
  await set([])
  assert.equal((await down('unpublish', 'l1', as(ann))).status, 200)
  await set([{ id: 'ours', review: true, takedown: true, types: ['post'], approvers: { roles: ['editor'] } }])
  const r = await down('delete', 'l2', as(ann))
  refused(r)
  assert.deepEqual(r.json.error.details.rules, ['ours'], 'only the rules that hold a takedown count for it')
  // A recommended rule is replaced as a whole.
  await set([]); await set([{ ...RULE, enforcement: 'recommended' }], 'organization')
  await set([{ ...PUBLISHING, replaces: 'organization:four-eyes' }])
  assert.equal((await down('delete', 'l2', as(ann))).status, 200)
  await set([]); await set([], 'organization')
})

test('who may ask, and what an outsider learns', async () => {
  await live(['q1'])
  const viewer = await h.member('viewer@down.test', 'viewer') as Who
  refused(await ask(viewer, 'q1', 'delete'), 'forbidden', 403)
  refused(await ask(ann, 'q1', 'archive'), 'bad_request', 400)
  refused(await ask(ann, 'nope', 'delete'), 'not_found', 404)
  const pages = await h.token(['content:read', 'content:write'], { types: { read: ['page'], write: ['page'] } })
  const out = await actions([{ actionType: 'separe.action.document.requestReview', publishedId: 'q1', action: 'delete' }], { token: pages })
  assert.ok(out.status === 404 || out.status === 403, out.text)
  const id = await asked(writer, 'q1', 'delete')
  assert.equal((await call('GET', `${T}/${encodeURIComponent(id)}`, { token: pages })).status, 404)
  assert.equal((await decide(writer, id, 'cancel')).json.task?.status, 'cancelled')
  assert.equal(info(writer, 'q1').takedown.delete.state, 'none')
  // A draft that was never published has nothing to take down.
  assert.equal((await actions([{ actionType: 'sanity.action.document.create', publishedId: 'q2', attributes: { _type: 'post', title: 'Draft' } }], as(ann))).status, 200)
  refused(await ask(ann, 'q2', 'delete'), 'review_nothing_to_publish')
  assert.equal((await down('delete', 'q2', as(ann))).status, 200)
})
