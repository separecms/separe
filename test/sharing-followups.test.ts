// TES-850: the follow-ups of the review of restricted documents (TES-556) and locks (TES-852). Knowledge entries cited
// from restricted documents are read only by readers of every restricted source; the hidden-id filters of search,
// activity and the Trash take any number of ids (one JSON parameter, not one per id); comment reactions and resolving
// take the comment level; a release that holds documents the caller may not open is refused as a whole (403
// release_hidden_documents with the count) and its counts leave them out; agent runs are capped at their starter's
// access; run logs do not name hidden documents; a restricted page is never saved as a template; a tree copied as a whole
// inherits from its copied root; routes answer a hidden id as they answer a missing one. Snapshots: sharing-snapshots.
import './all-modules.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { ENTRY_TYPE } from '../src/knowledge/model.ts'
import { redactorFor, RESTRICTED_TEXT } from '../src/automations/redact.ts'
import { tx, stmt } from '../src/store/sqlite/db.ts'
import type { Ctx } from '../src/content/types.ts'
import type { Access } from '../src/auth/permissions.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const M = `/v1/projects/${h.pid}`
const slug = (current: string) => ({ _type: 'slug', current })
const ref = (id: string) => ({ _type: 'reference', _ref: id })
type Auth = { token?: string; cookie?: string; csrf?: string; anonymous?: boolean }
const act = (actions: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions } })
const mut = (mutations: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/mutate/production`, { ...auth, body: { mutations } })
const create = (type: string, id: string, attributes: Record<string, unknown>, publish = true) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } },
  ...(publish ? [{ actionType: 'sanity.action.document.publish', publishedId: id }] : []),
]
const share = (id: string, body: Record<string, unknown>, auth: Auth = {}) => h.call('PATCH', `${P}/access/production/${id}`, { ...auth, body })
const query = async (q: string, auth: Auth, perspective = 'drafts') => {
  const r = await h.call('POST', `${P}/data/query/production`, { ...auth, body: { query: q, perspective } })
  assert.equal(r.status, 200, r.text)
  return r.json.result
}
const project = () => h.app.project(h.pid)
const ds = () => h.app.dataset(project(), 'production')
const accessOf = (userId: string): Access => h.app.identity.access({ kind: 'user', user: h.app.admin.userById(userId)! }, h.pid)
const ctxOf = (userId: string): Ctx => ({ project: project(), ds: ds(), access: accessOf(userId) })

const SCHEMA = { types: [
  { name: 'doc', type: 'document', tree: {}, perDocumentVisibility: true, options: { comments: true, templates: true }, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'body', type: 'text' }] },
] }

let alice: Auth, bob: Auth, carol: Auth
let aliceId = '', bobId = '', carolId = ''

test('setup: pages, a restricted page with a child, a locked page; members', async () => {
  const dep = await h.call('POST', `${M}/schema/deploy`, { body: { schema: SCHEMA } }); assert.equal(dep.status, 200, dep.text)
  const a = await h.member('alice@fu.test', 'editor'); alice = a; aliceId = a.user.id
  const b = await h.member('bob@fu.test', 'editor'); bob = b; bobId = b.user.id
  const c = await h.member('carol@fu.test', 'editor'); carol = c; carolId = c.user.id
  const w = await act([
    ...create('doc', 'secret', { title: 'SECRET MERGER', slug: slug('secret'), body: 'zebracorn' }),
    ...create('doc', 'secret-kid', { title: 'SECRET MERGER KID', slug: slug('secret-kid'), parent: ref('secret') }),
    ...create('doc', 'policy', { title: 'Travel policy', slug: slug('policy') }),
    ...create('doc', 'open', { title: 'Open page', slug: slug('open') }),
  ], alice)
  assert.equal(w.status, 200, w.text)
  assert.equal((await share('secret', { restricted: true, add: [{ user: carolId, level: 'view' }] }, alice)).status, 200)
  assert.equal((await share('policy', { generalAccess: 'view' }, alice)).status, 200)
})

// ------------------------------------------------------------------------------------------------ 1. knowledge entries

test('knowledge: an entry cites a restricted page: only readers of the page read it; a lock changes nothing; citing needs read access', async () => {
  const kb = await h.call('PUT', `${M}/knowledge`, { body: { bases: [{ name: 'Handbook', dataset: 'production', sources: [{ dataset: 'production', filter: '_type == "doc"' }] }] } })
  assert.equal(kb.status, 200, kb.text)
  const entry = (id: string, cites: string[]) => ({ createOrReplace: { _id: id, _type: ENTRY_TYPE, title: id, slug: slug(id), summary: `About ${id}`,
    citations: cites.map((d, i) => ({ _key: `c${i}`, _type: 'knowledgeCitation', document: d })) } })
  const w = await mut([entry('kb-secret', ['secret']), entry('kb-kid', ['open', 'secret-kid']), entry('kb-policy', ['policy']), entry('kb-open', ['open'])])
  assert.equal(w.status, 200, w.text)
  const entries = async (who: Auth) => (await query(`*[_type == "${ENTRY_TYPE}"]._id`, who)).sort()
  assert.deepEqual(await entries(bob), ['kb-open', 'kb-policy'], 'Bob reads no entry built from the restricted pages (also one below them)')
  assert.deepEqual(await entries(carol), ['kb-kid', 'kb-open', 'kb-policy', 'kb-secret'])
  assert.deepEqual(await entries(alice), ['kb-kid', 'kb-open', 'kb-policy', 'kb-secret'])
  // The entry type is private: no entry for anonymous readers of the public dataset.
  assert.deepEqual(await query(`*[_type == "${ENTRY_TYPE}"]._id`, { anonymous: true }, 'published'), [])
  // The knowledge routes and the search follow.
  const outline = await h.call('GET', `${M}/knowledge/handbook/outline`, bob)
  assert.equal(outline.status, 200, outline.text)
  assert.equal(JSON.stringify(outline.json).includes('kb-secret'), false, outline.text)
  assert.equal((await h.call('GET', `${M}/knowledge/handbook/entries/kb-secret`, bob)).status, 404)
  assert.equal((await h.call('GET', `${M}/knowledge/handbook/entries/kb-secret`, carol)).status, 200)
  // Bob cannot cite what he cannot read (as if it did not exist), in a new entry or an edit.
  const no = await mut([entry('kb-bob', ['secret'])], bob)
  assert.equal(no.status, 404, no.text)
  assert.equal(no.json.error.code, 'not_found')
  const edit = await mut([{ patch: { id: 'kb-open', insert: { after: 'citations[-1]', items: [{ _key: 'x', _type: 'knowledgeCitation', document: 'secret' }] } } }], bob)
  assert.equal(edit.status, 404, edit.text)
  // Carol (view on the page) may cite it; the entry is then read by the page's readers only.
  assert.equal((await mut([entry('kb-carol', ['secret'])], carol)).status, 200)
  assert.equal((await entries(bob)).includes('kb-carol'), false)
  // Opening the page opens its entries.
  assert.equal((await share('secret', { restricted: false }, alice)).status, 200)
  assert.deepEqual(await entries(bob), ['kb-carol', 'kb-kid', 'kb-open', 'kb-policy', 'kb-secret'])
  assert.equal((await share('secret', { restricted: true, add: [{ user: carolId, level: 'view' }] }, alice)).status, 200)
  assert.deepEqual(await entries(bob), ['kb-open', 'kb-policy'])
})

// --------------------------------------------------------------------------------- 3. any number of hidden ids (SQL)

test('search, activity and the Trash work with more hidden ids than SQL has parameters', async () => {
  const db = h.app.admin.db
  const now = new Date().toISOString()
  tx(db, () => {
    for (let i = 0; i < 20_000; i++) stmt(db, 'INSERT INTO restricted_documents (project_id, dataset_id, doc_id, restricted_by, created_at) VALUES (?,?,?,?,?)').run(h.pid, ds().id, `ghost-${i}`, aliceId, now)
  })
  try {
    assert.ok(h.app.content.hiddenIn(ctxOf(bobId)).size >= 20_000)
    const s = await h.call('GET', `${P}/search/production?q=zebracorn`, bob)
    assert.equal(s.status, 200, s.text)
    assert.equal(JSON.stringify(s.json).includes('SECRET'), false)
    // A project token without a person: every restricted page is hidden from it (Bob's role has no activity:read).
    const token = await h.token(['content:read', 'activity:read'])
    const a = await h.call('GET', `${M}/activity?dataset=production`, { token })
    assert.equal(a.status, 200, a.text)
    assert.equal(JSON.stringify(a.json).includes('SECRET'), false)
    const t = await h.call('GET', `${P}/trash/production`, bob)
    assert.equal(t.status, 200, t.text)
  } finally {
    stmt(db, "DELETE FROM restricted_documents WHERE dataset_id = ? AND doc_id LIKE 'ghost-%'").run(ds().id)
  }
})

// ------------------------------------------------------------------------------------------------ 5. comments

test('comments: reacting and resolving take the comment level (view reads the discussion only)', async () => {
  const C = `${P}/comments/production`
  const onSecret = await h.call('POST', C, { ...alice, body: { documentId: 'secret', body: 'For the board' } })
  assert.equal(onSecret.status, 201, onSecret.text)
  const onPolicy = await h.call('POST', C, { ...alice, body: { documentId: 'policy', body: 'Locked for the audit' } })
  assert.equal(onPolicy.status, 201, onPolicy.text)
  const sid = onSecret.json.comment.id, pid = onPolicy.json.comment.id
  // Carol has view on the restricted page; Bob reads the page locked at view.
  for (const [who, id, label] of [[carol, sid, 'Carol on the restricted page'], [bob, pid, 'Bob on the locked page']] as const) {
    const th = await h.call('GET', `${C}/${id}`, who)
    assert.equal(th.status, 200, th.text)
    assert.equal(th.json.thread.comments[0].can.react, false, label)
    const r = await h.call('POST', `${C}/${id}/reactions`, { ...who, body: { emoji: '👍' } })
    assert.equal(r.status, 403, `${label}: ${r.text}`)
    const res = await h.call('POST', `${C}/${id}/resolve`, { ...who, body: { resolved: true } })
    assert.equal(res.status, 403, `${label}: ${res.text}`)
  }
  // Bob, who may not open the restricted page, gets the answer of a missing comment.
  assert.equal((await h.call('POST', `${C}/${sid}/reactions`, { ...bob, body: { emoji: '👍' } })).status, 404)
  // With the comment level both work.
  assert.equal((await share('secret', { add: [{ user: carolId, level: 'comment' }] }, alice)).status, 200)
  assert.equal((await h.call('POST', `${C}/${sid}/reactions`, { ...carol, body: { emoji: '👍' } })).status, 200)
  assert.equal((await h.call('POST', `${C}/${sid}/resolve`, { ...carol, body: { resolved: true } })).status, 200)
  assert.equal((await h.call('GET', `${C}/${sid}`, carol)).json.thread.comments[0].can.react, true)
  assert.equal((await share('secret', { add: [{ user: carolId, level: 'view' }] }, alice)).status, 200)
})

// ------------------------------------------------------------------------------------------------ 6. releases

test('releases: hidden documents are left out of the counts; publishing a release that holds them is refused with how many', async () => {
  assert.equal((await act([{ actionType: 'sanity.action.release.create', releaseId: 'q3', metadata: { title: 'Q3' } }], alice)).status, 200)
  const version = (id: string, title: string) => act([{ actionType: 'sanity.action.document.version.create', versionId: `versions.q3.${id}`, publishedId: id, document: { _id: `versions.q3.${id}`, _type: 'doc', title, slug: slug(id) } }], alice)
  assert.equal((await version('secret', 'SECRET MERGER (final)')).status, 200)
  assert.equal((await version('open', 'Open page (Q3)')).status, 200)
  const list = async (who: Auth) => (await h.call('GET', `${P}/releases/production`, who)).json.releases.find((r: { id: string }) => r.id === 'q3')
  assert.equal((await list(alice)).documentCount, 2)
  assert.equal((await list(bob)).documentCount, 1, 'Bob counts what he may open')
  assert.equal((await h.call('GET', `${P}/releases/production/q3`, bob)).json.documentCount, 1)
  // The validation report says how many and never which.
  const v = await h.call('GET', `${P}/releases/production/q3/validation`, bob)
  assert.equal(v.status, 200, v.text)
  assert.equal(v.json.error.code, 'release_hidden_documents')
  assert.equal(JSON.stringify(v.json).includes('secret'), false, v.text)
  for (const [actionType, extra] of [['sanity.action.release.publish', {}], ['sanity.action.release.schedule', { publishAt: new Date(Date.now() + 3600_000).toISOString() }], ['sanity.action.release.archive', {}]] as const) {
    const r = await act([{ actionType, releaseId: 'q3', ...extra }], bob)
    assert.equal(r.status, 403, `${actionType}: ${r.text}`)
    assert.equal(r.json.error.code, 'release_hidden_documents')
    assert.equal(r.json.error.details.hidden, 1)
    assert.match(r.json.error.hint, /open every document/)
    assert.equal(JSON.stringify(r.json).includes('secret'), false)
  }
  // Someone who may open every document publishes it.
  const ok = await act([{ actionType: 'sanity.action.release.publish', releaseId: 'q3' }], alice)
  assert.equal(ok.status, 200, ok.text)
})

// ------------------------------------------------------------------------------------------------ 7. agents, run logs, templates

test('agent runs: an admin-role access capped at its starter reads no restricted page the starter may not', () => {
  const ann = h.app.admin.createUser({ email: 'ann@fu.test', name: 'Ann', status: 'active' })
  h.app.admin.setMember(h.pid, ann.id, 'admin')
  const adminCtx = ctxOf(ann.id)
  const secret = h.app.store.load(ds()).get('secret')!
  assert.equal(h.app.content.canRead(adminCtx, secret), true)
  const capped: Ctx = { ...adminCtx, access: { ...adminCtx.access, sharingCap: [{ admin: false, person: bobId }] } }
  assert.equal(h.app.content.canRead(capped, secret), false, 'the run reads as Bob may')
  assert.ok(h.app.content.hiddenIn(capped).has('secret'))
  assert.equal(h.app.sharing.refusal(capped, h.app.store.load(ds()).get('policy')!, 'edit')?.code, 'document_locked')
  const byCarol: Ctx = { ...adminCtx, access: { ...adminCtx.access, sharingCap: [{ admin: false, person: carolId }] } }
  assert.equal(h.app.content.canRead(byCarol, secret), true)
  assert.equal(h.app.sharing.refusal(byCarol, secret, 'edit')?.code, 'document_view_only', 'and at most at the starter\'s level')
})

test('run logs: a hidden page\'s title is replaced in any text, its id marks the run as hidden', () => {
  const redact = redactorFor(h.app, project(), accessOf(bobId))
  const title = String(h.app.store.load(ds()).get('secret')!.title)
  const out = redact({ message: `Published "${title}" and SECRET MERGER KID`, list: ['Open page'] }) as { message: string; list: string[] }
  assert.equal(out.message, `Published "${RESTRICTED_TEXT}" and ${RESTRICTED_TEXT}`)
  assert.deepEqual(out.list, ['Open page'])
  assert.equal(redact.hiddenDoc('secret'), true)
  assert.equal(redact.hiddenDoc('drafts.secret-kid'), true)
  assert.equal(redact.hiddenDoc('open'), false)
  const forCarol = redactorFor(h.app, project(), accessOf(carolId))
  assert.equal((forCarol({ m: title }) as { m: string }).m, title)
})

test('templates: a restricted page (or one with restricted pages below it) is not saved as a template; a locked one is', async () => {
  const viaService = () => h.app.content.actions(ctxOf(aliceId), [{ actionType: 'saveAsTemplate', id: 'secret' }])
  assert.throws(viaService, (e: any) => e.code === 'restricted_document_template' && e.status === 409 && /unshare_document/.test(e.hint))
  const below = await act(create('doc', 'parent-open', { title: 'Parent', slug: slug('parent-open') }), alice)
  assert.equal(below.status, 200)
  const moved = await mut([{ patch: { id: 'secret', set: { parent: ref('parent-open') } } }], alice)
  assert.equal(moved.status, 200, moved.text)
  assert.throws(() => h.app.content.actions(ctxOf(aliceId), [{ actionType: 'saveAsTemplate', id: 'parent-open' }]), (e: any) => e.code === 'restricted_document_template' && /children: false/.test(e.hint))
  h.app.content.actions(ctxOf(aliceId), [{ actionType: 'saveAsTemplate', id: 'parent-open', newId: 'tpl-parent', children: false }])
  h.app.content.actions(ctxOf(aliceId), [{ actionType: 'saveAsTemplate', id: 'policy', newId: 'tpl-policy' }])
  assert.ok(h.app.store.load(ds()).get('drafts.tpl-policy'))
  assert.equal(h.app.sharing.rows(ds()).has('tpl-policy'), false, 'a template of a locked page is not locked')
})

// ------------------------------------------------------------------------------------------------ 8. tree copies

test('a tree copied as a whole: the pages below the copied root inherit from it, not a list of their own', async () => {
  // A restricted template with pages below it, as saving a restricted page tree as a template made them (each page
  // with a copy of the list); one page below has a stricter list of its own.
  h.app.content.actions(ctxOf(aliceId), [{ actionType: 'saveAsTemplate', id: 'open', newId: 'tpl-open' }])
  h.app.content.mutate(ctxOf(aliceId), [
    { createOrReplace: { _id: 'drafts.tpl-open-kid', _type: 'doc', title: 'Template kid', parent: ref('tpl-open'), _template: true } },
    { createOrReplace: { _id: 'drafts.tpl-open-strict', _type: 'doc', title: 'Template strict', parent: ref('tpl-open'), _template: true } },
  ])
  const db = h.app.admin.db, now = new Date().toISOString()
  const list = (id: string, people: [string, string][]) => {
    stmt(db, 'INSERT INTO restricted_documents (project_id, dataset_id, doc_id, restricted_by, created_at) VALUES (?,?,?,?,?)').run(h.pid, ds().id, id, aliceId, now)
    for (const [u, lv] of people) stmt(db, 'INSERT INTO document_access (project_id, dataset_id, doc_id, user_id, level, added_by, created_at) VALUES (?,?,?,?,?,?,?)').run(h.pid, ds().id, id, u, lv, aliceId, now)
  }
  tx(db, () => {
    list('tpl-open', [[aliceId, 'full'], [carolId, 'edit']])
    list('tpl-open-kid', [[aliceId, 'full'], [carolId, 'edit']])
    list('tpl-open-strict', [[aliceId, 'full']])
  })
  h.app.content.actions(ctxOf(aliceId), [{ actionType: 'useTemplate', template: 'tpl-open', id: 'from-tpl' }])
  const raw = h.app.store.load(ds())
  const below = [...raw.values()].filter((d) => (d.parent as { _ref?: string } | undefined)?._ref === 'from-tpl')
  const kid = below.find((d) => d.title === 'Template kid')!, strict = below.find((d) => d.title === 'Template strict')!
  assert.ok(kid && strict, 'the pages below were copied')
  const rows = h.app.sharing.rows(ds())
  assert.ok(rows.has('from-tpl'), 'the copied root keeps the restriction')
  assert.equal(rows.has(kid._id.replace(/^drafts\./, '')), false, 'the page below inherits from the copied root')
  assert.ok(rows.has(strict._id.replace(/^drafts\./, '')), 'a stricter list of its own is kept')
  assert.equal(h.app.content.canRead(ctxOf(bobId), kid), false)
  assert.equal(h.app.content.canRead(ctxOf(carolId), kid), true)
  assert.equal(h.app.content.canRead(ctxOf(carolId), strict), false)
  // Sharing the copied root with Bob shares the pages that inherit from it.
  assert.equal((await share('from-tpl', { add: [{ user: bobId, level: 'view' }] }, alice)).status, 200)
  assert.equal(h.app.content.canRead(ctxOf(bobId), h.app.store.load(ds()).get(kid._id)!), true)
})

// ------------------------------------------------------------------------------------------------ 9. existence oracles

test('routes answer a hidden id exactly as a missing one', async () => {
  const paths = (id: string) => [
    `${P}/data/doc/production/${id}`,
    `${P}/data/info/production/${id}`,
    `${P}/data/backlinks/production/${id}`,
    `${P}/data/integrity/production/${id}`,
    `${P}/data/history/production/documents/${id}`,
    `${P}/data/history/production/documents/${id}/diff`,
    `${P}/data/translations/production/${id}`,
    `${P}/passages/production/${id}`,
    `${P}/access/production/${id}`,
    `${P}/access/production/${id}/people`,
    `${P}/releases/production/documents/${id}`,
    `${P}/comments/production?documentId=${id}`,
    `${P}/preview/production/doc/${id}`,
    `${P}/trash/production/${id}`,
    `${M}/activity/documents/${id}?dataset=production`,
  ]
  const hidden = paths('secret-kid'), missing = paths('no-such-page')
  const differ: string[] = []
  for (let i = 0; i < hidden.length; i++) {
    const a = await h.call('GET', hidden[i], bob), b = await h.call('GET', missing[i], bob)
    const norm = (t: string, id: string) => t.split(id).join('<id>').replace(/"(rev|_rev|etag|at|time|generatedAt)":"[^"]*"/g, '')
    if (a.status !== b.status || (a.status >= 400 && a.json?.error?.code !== b.json?.error?.code) || (a.status < 400 && norm(a.text, 'secret-kid') !== norm(b.text, 'no-such-page'))) {
      differ.push(`${hidden[i]}: ${a.status} ${a.text.slice(0, 160)} vs ${b.status} ${b.text.slice(0, 160)}`)
    }
  }
  assert.deepEqual(differ, [])
  // Ids are unique in a dataset: a new document (or a release version of one) with a taken id, or a page placed under a
  // page the writer cannot open, is refused. That says the id is taken, and nothing more (documented: generated ids).
  const taken = await h.call('POST', `${P}/data/actions/production?dryRun=true`, { ...bob, body: { actions: [{ actionType: 'sanity.action.document.version.create', versionId: 'versions.rq.secret-kid', publishedId: 'secret-kid', document: { _id: 'versions.rq.secret-kid', _type: 'doc', title: 'x' } }] } })
  const under = await h.call('POST', `${P}/data/mutate/production?dryRun=true`, { ...bob, body: { mutations: [{ create: { _id: 'k-1', _type: 'doc', title: 'x', parent: ref('secret-kid') } }] } })
  for (const r of [taken, under]) {
    assert.ok(r.status === 404 || r.status === 403, r.text)
    assert.equal(/SECRET|zebracorn/.test(r.text), false, r.text)
  }
})

test('write paths answer a hidden id exactly as a missing one (dry runs)', async () => {
  const at = new Date(Date.now() + 3600_000).toISOString()
  const actions = (id: string): unknown[][] => [
    [{ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set: { title: 'x' } } }],
    [{ actionType: 'sanity.action.document.publish', publishedId: id }],
    [{ actionType: 'sanity.action.document.unpublish', publishedId: id }],
    [{ actionType: 'sanity.action.document.delete', publishedId: id }],
    [{ actionType: 'sanity.action.document.discard', draftId: `drafts.${id}` }],
    [{ actionType: 'separe.action.document.duplicate', publishedId: id, newId: `${id}-copy` }],
    [{ actionType: 'separe.action.document.visibility', publishedId: id, visibility: 'public' }],
    [{ actionType: 'separe.action.document.translate', publishedId: id, language: 'de' }],
  ]
  const others = (id: string): [string, string, Record<string, unknown>][] => [
    ['POST', `${P}/data/mutate/production?dryRun=true`, { mutations: [{ patch: { id, set: { title: 'x' } } }] }],
    ['POST', `${P}/comments/production`, { documentId: id, body: 'hello', dryRun: true }],
    ['POST', `${P}/schedules/production`, { documentId: id, action: 'publish', at, dryRun: true }],
    ['PATCH', `${P}/access/production/${id}`, { add: [{ user: carolId, level: 'view' }], dryRun: true }],
    ['POST', `${P}/calendar/production/reschedule?dryRun=true`, { entry: `planned:${id}`, to: '2027-01-05' }],
    ['POST', `${M}/preview-links`, { document: id, dataset: 'production', dryRun: true }],
  ]
  assert.equal((await act([{ actionType: 'sanity.action.release.create', releaseId: 'rq', metadata: { title: 'RQ' } }], bob)).status, 200)
  const differ: string[] = []
  const same = (label: string, a: { status: number; json: any; text: string }, b: { status: number; json: any; text: string }) => {
    if (a.status !== b.status || a.json?.error?.code !== b.json?.error?.code) differ.push(`${label}: ${a.status} ${a.text.slice(0, 200)} vs ${b.status} ${b.text.slice(0, 200)}`)
  }
  const hiddenActions = actions('secret-kid'), missingActions = actions('no-such-page')
  for (let i = 0; i < hiddenActions.length; i++) {
    same(JSON.stringify(hiddenActions[i]).slice(0, 80), await h.call('POST', `${P}/data/actions/production?dryRun=true`, { ...bob, body: { actions: hiddenActions[i] } }),
      await h.call('POST', `${P}/data/actions/production?dryRun=true`, { ...bob, body: { actions: missingActions[i] } }))
  }
  const hiddenOther = others('secret-kid'), missingOther = others('no-such-page')
  for (let i = 0; i < hiddenOther.length; i++) {
    const [method, path, body] = hiddenOther[i], [, path2, body2] = missingOther[i]
    same(`${method} ${path}`, await h.call(method, path, { ...bob, body }), await h.call(method, path2, { ...bob, body: body2 }))
  }
  assert.deepEqual(differ, [])
  // Ids are unique in a dataset: a new document (or a release version of one) with a taken id, or a page placed under a
  // page the writer cannot open, is refused. That says the id is taken, and nothing more (documented: generated ids).
  const taken = await h.call('POST', `${P}/data/actions/production?dryRun=true`, { ...bob, body: { actions: [{ actionType: 'sanity.action.document.version.create', versionId: 'versions.rq.secret-kid', publishedId: 'secret-kid', document: { _id: 'versions.rq.secret-kid', _type: 'doc', title: 'x' } }] } })
  const under = await h.call('POST', `${P}/data/mutate/production?dryRun=true`, { ...bob, body: { mutations: [{ create: { _id: 'k-1', _type: 'doc', title: 'x', parent: ref('secret-kid') } }] } })
  for (const r of [taken, under]) {
    assert.ok(r.status === 404 || r.status === 403, r.text)
    assert.equal(/SECRET|zebracorn/.test(r.text), false, r.text)
  }
})
