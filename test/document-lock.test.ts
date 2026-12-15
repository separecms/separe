// TES-852: locked documents. A document's list with a general access of "view" or "comment": everyone in the project
// reads it by their role, exactly as if it had no list (lists, GROQ, search, the page tree, the website), but only the
// people on the list with edit or full, and project admins, change it. Every write path refuses everyone else (and
// every token without a person) with 403 document_locked and a hint; dry runs too. Comments follow the general access.
// Pages below a locked page follow it. Unlocking removes the list.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { releases } from '../src/releases/service.ts'
import type { Ctx } from '../src/content/types.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
setInstanceModules(h.app, onlyModules(['comments', 'notifications', 'preview_links']), { replace: true })
const P = `/p/${h.pid}/v1`
const slug = (current: string) => ({ _type: 'slug', current })
const ref = (id: string) => ({ _type: 'reference', _ref: id })
type Auth = { token?: string; cookie?: string; csrf?: string; anonymous?: boolean }
const act = (actions: unknown[], auth: Auth = {}, q = '') => h.call('POST', `${P}/data/actions/production${q}`, { ...auth, body: { actions } })
const mut = (mutations: unknown[], auth: Auth = {}, q = '') => h.call('POST', `${P}/data/mutate/production${q}`, { ...auth, body: { mutations } })
const create = (type: string, id: string, attributes: Record<string, unknown>, publish = true) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } },
  ...(publish ? [{ actionType: 'sanity.action.document.publish', publishedId: id }] : []),
]
const edit = (id: string, set: Record<string, unknown>) => ({ actionType: 'sanity.action.document.edit', publishedId: id, patch: { set } })
const access = (id: string, auth: Auth = {}) => h.call('GET', `${P}/access/production/${id}`, auth)
const share = (id: string, body: Record<string, unknown>, auth: Auth = {}) => h.call('PATCH', `${P}/access/production/${id}`, { ...auth, body })
const query = async (q: string, auth: Auth, perspective = 'drafts') => {
  const r = await h.call('POST', `${P}/data/query/production`, { ...auth, body: { query: q, perspective } })
  assert.equal(r.status, 200, r.text)
  return r.json.result
}
const tool = async (auth: Auth, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', `/mcp?project=${h.pid}&toolsets=all`, { ...auth, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project: h.pid, ...args } } } })
  assert.equal(r.status, 200, r.text)
  const text = r.json.result.content[0].text as string
  return { error: r.json.result.isError as boolean, text, json: (() => { try { return JSON.parse(text) } catch { return null } })() }
}
const locked = (r: { status: number; json: any; text: string }, label: string) => {
  assert.equal(r.status, 403, `${label}: ${r.text}`)
  assert.equal(r.json.error.code, 'document_locked', `${label}: ${r.text}`)
  assert.match(r.json.error.hint, /full access|project admin/, label)
}
const isLocked = (e: any) => e?.code === 'document_locked'

const SCHEMA = { types: [
  // A public page tree: a lock needs no private type.
  { name: 'page', type: 'document', tree: {}, options: { comments: true }, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'body', type: 'text' }] },
  { name: 'memo', type: 'document', perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }] },
] }

let alice: Auth, bob: Auth, carol: Auth
let aliceId = '', bobId = '', carolId = ''
let writer = '', aliceAgent = '', bobAgent = ''
const project = () => h.app.project(h.pid)
const ds = () => h.app.dataset(project(), 'production')
const ctxOf = (userId: string): Ctx => ({ project: project(), ds: ds(), access: h.app.identity.access({ kind: 'user', user: h.app.admin.userById(userId)! }, h.pid) })
const docs = () => h.app.store.load(ds())

test('setup: a public page tree, members, a content token and agent credentials', async () => {
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  const w = await act([
    ...create('page', 'policy', { title: 'Travel policy', slug: slug('policy'), body: 'Book trains first.' }),
    ...create('page', 'policy-faq', { title: 'Travel FAQ', slug: slug('policy-faq'), parent: ref('policy') }),
    ...create('page', 'other', { title: 'Other page', slug: slug('other') }),
    ...create('memo', 'memo1', { title: 'Memo' }),
  ])
  assert.equal(w.status, 200, w.text)
  const a = await h.member('alice@lock.test', 'editor'); alice = a; aliceId = a.user.id
  const b = await h.member('bob@lock.test', 'editor'); bob = b; bobId = b.user.id
  const c = await h.member('carol@lock.test', 'editor'); carol = c; carolId = c.user.id
  writer = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'])
  const agent = async (who: Auth, label: string) => {
    const pt = await h.call('POST', '/v1/auth/agent-tokens', { ...who, body: { label, currentPassword: 'member-password-1' } })
    assert.equal(pt.status, 201, pt.text)
    return pt.json.secret as string
  }
  aliceAgent = await agent(alice, 'alice agent')
  bobAgent = await agent(bob, 'bob agent')
})

test('lock: a dry run changes nothing; the locker gets full; any type can be locked and its visibility stays', async () => {
  const dry = await share('policy', { generalAccess: 'view', dryRun: true }, alice)
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual([dry.json.dryRun, dry.json.locked, dry.json.restricted, dry.json.generalAccess], [true, true, false, 'view'])
  assert.equal((await access('policy', bob)).json.locked, false, 'a dry run changes nothing')
  const r = await share('policy', { generalAccess: 'view' }, alice)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual([r.json.locked, r.json.restricted, r.json.own, r.json.level, r.json.visibility], [true, false, true, 'full', undefined])
  assert.deepEqual(r.json.people.map((p: any) => [p.userId, p.level]), [[aliceId, 'full']])
  // Restricting a public type is refused, a lock is not: it hides nothing.
  const nope = await share('other', { restricted: true }, alice)
  assert.equal(nope.json.error.code, 'sharing_not_available')
  const toRestricted = await share('policy', { generalAccess: 'restricted' }, alice)
  assert.equal(toRestricted.status, 422, toRestricted.text)
  // Only someone who may publish the type locks, and a token without a person cannot.
  const viewer = await h.member('vera@lock.test', 'viewer')
  assert.equal((await share('other', { generalAccess: 'view' }, viewer)).status, 403)
  assert.equal((await share('other', { generalAccess: 'view' }, { token: writer })).json.error.code, 'sharing_needs_person')
  assert.equal((await share('other', { generalAccess: 'edit' }, alice)).json.error.code, 'invalid_general_access')
  assert.equal((await share('other', { generalAccess: 'view', restricted: false }, alice)).status, 400)
  const acts = (await h.call('GET', `/v1/projects/${h.pid}/activity?pageSize=20`)).json.events as { action: string }[]
  assert.ok(acts.some((e) => e.action === 'document_access.locked'), 'document_access.locked recorded')
})

test('reads are exactly as without a lock: lists, GROQ, the page tree, the website, the access route', async () => {
  assert.deepEqual(await query('*[_type == "page"]._id | order(@ asc)', bob), ['other', 'policy', 'policy-faq'])
  assert.deepEqual(await query('*[_type == "page"]._id | order(@ asc)', { anonymous: true }, 'published'), ['other', 'policy', 'policy-faq'])
  assert.deepEqual(await query('*[_type == "page"]._id | order(@ asc)', { token: writer }), ['other', 'policy', 'policy-faq'])
  assert.equal(h.app.content.hiddenIn(ctxOf(bobId)).size, 0, 'nothing is hidden from Bob')
  assert.ok(h.app.content.readsEverything(ctxOf(bobId)))
  const b = await access('policy', bob)
  assert.equal(b.status, 200, b.text)
  assert.deepEqual([b.json.level, b.json.canEdit, b.json.locked, b.json.canManage], ['view', false, true, false])
  const kid = await access('policy-faq', bob)
  assert.deepEqual([kid.json.locked, kid.json.own, kid.json.inheritedFrom], [true, false, 'policy'])
  const list = await h.call('GET', `${P}/access/production`, bob)
  assert.deepEqual(list.json.documents.map((d: any) => [d.id, d.locked, d.restricted, d.canEdit]), [['policy', true, false, false], ['policy-faq', true, false, false]])
  const tree = await h.call('GET', `${P}/tree/production/page`, bob)
  if (tree.status === 200) assert.match(tree.text, /policy-faq/)
})

test('every write path refuses who may not edit with 403 document_locked; dry runs too', async () => {
  const at = (id: string) => docs().get(id)
  const before = at('policy')!._rev
  locked(await act([edit('policy', { title: 'x' })], bob), 'edit')
  locked(await act([edit('policy', { title: 'x' })], bob, '?dryRun=true'), 'edit dry run')
  locked(await mut([{ patch: { id: 'policy', set: { title: 'x' } } }], bob), 'patch')
  locked(await mut([{ createOrReplace: { _id: 'policy', _type: 'page', title: 'over' } }], bob), 'create over an existing id')
  locked(await mut([{ createOrReplace: { _id: 'drafts.policy', _type: 'page', title: 'draft over' } }], bob), 'a draft of it')
  locked(await act([{ actionType: 'sanity.action.document.unpublish', publishedId: 'policy' }], bob), 'unpublish')
  locked(await act([{ actionType: 'sanity.action.document.delete', publishedId: 'policy' }], bob), 'delete')
  // Bulk edits skip the locked document with its code; the others go ahead.
  const bulk = await h.call('POST', `${P}/data/bulk/production`, { ...bob, body: { ids: ['policy', 'other'], action: 'unpublish', dryRun: true } })
  assert.equal(bulk.json.results.find((r: any) => r.id === 'policy').code, 'document_locked', bulk.text)
  // The in-process actions (the Studio, plugins, automations, document actions use them): history restore, duplicate over, publish.
  for (const [label, a] of [
    ['history restore', { actionType: 'restore', id: 'policy', revision: before }], ['edit', { actionType: 'edit', id: 'policy', patch: { set: { title: 'x' } } }],
  ] as const) {
    assert.throws(() => h.app.content.actions(ctxOf(bobId), [a as never]), isLocked, label)
    assert.throws(() => h.app.content.actions(ctxOf(bobId), [a as never], { dryRun: true }), isLocked, `${label} dry run`)
  }
  // Pages below the locked page follow it, and a new page inside the locked section is refused.
  locked(await act([edit('policy-faq', { title: 'x' })], bob), 'a page below')
  locked(await act(create('page', 'bob-kid', { title: 'Bob kid', slug: slug('bob-kid'), parent: ref('policy') }, false), bob), 'a new page inside')
  // Moving another page into the locked section is refused too.
  locked(await act([edit('other', { parent: ref('policy') })], bob), 'a move inside')
  // Tokens without a person never edit it; an agent credential edits as its person.
  locked(await act([edit('policy', { title: 'x' })], { token: writer }), 'a content token')
  const viaMcp = await tool({ token: bobAgent }, 'edit_document', { id: 'policy', set: { title: 'x' } })
  assert.ok(viaMcp.error && /document_locked/.test(viaMcp.text), viaMcp.text)
  const viaAlice = await tool({ token: aliceAgent }, 'edit_document', { id: 'policy', set: { body: 'Book trains first. Fly over 800 km.' } })
  assert.equal(viaAlice.error, false, viaAlice.text)
  locked(await act([{ actionType: 'sanity.action.document.publish', publishedId: 'policy' }], bob), "publishing Alice's draft")
  locked(await act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.policy' }], bob), 'discarding the draft')
  assert.throws(() => h.app.content.actions(ctxOf(bobId), [{ actionType: 'publish', id: 'policy' } as never], { dryRun: true }), isLocked, 'publish dry run')
  assert.equal((await act([{ actionType: 'sanity.action.document.publish', publishedId: 'policy' }], alice)).status, 200, 'Alice publishes')
  // Bob still edits everything else.
  assert.equal((await act([edit('other', { body: 'still writable' })], bob)).status, 200)
  assert.equal(at('policy')!.title, 'Travel policy')
})

test('the Trash: restoring a deleted locked document needs edit; its lock comes back with it', async () => {
  assert.equal((await act(create('page', 'gone', { title: 'Gone', slug: slug('gone') }), alice)).status, 200)
  assert.equal((await share('gone', { generalAccess: 'view' }, alice)).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.document.delete', publishedId: 'gone' }], alice)).status, 200)
  locked(await h.call('POST', `${P}/trash/production/restore`, { ...bob, body: { id: 'gone', dryRun: true } }), 'trash restore dry run')
  locked(await h.call('POST', `${P}/trash/production/restore`, { ...bob, body: { id: 'gone' } }), 'trash restore')
  const r = await h.call('POST', `${P}/trash/production/restore`, { ...alice, body: { id: 'gone' } })
  assert.equal(r.status, 200, r.text)
  assert.equal((await access('gone', bob)).json.locked, true)
})

test('imports through the write pipeline refuse a locked document', async () => {
  const nd = JSON.stringify({ _id: 'policy', _type: 'page', title: 'Imported over' }) + '\n'
  const r = await h.call('POST', `${P}/import/production?conflict=overwrite&as=published`, { ...bob, raw: nd, headers: { 'content-type': 'application/x-ndjson' } })
  assert.ok(r.status === 403 || (r.status < 300 && JSON.stringify(r.json).includes('document_locked')), r.text)
  assert.equal(docs().get('policy')!.title, 'Travel policy')
})

test('releases: a version needs edit, and so does publishing or scheduling a release that holds one', async () => {
  assert.equal((await act([{ actionType: 'sanity.action.release.create', releaseId: 'rel1', metadata: { title: 'R1' } }], alice)).status, 200)
  const version = (who: Auth) => act([{ actionType: 'sanity.action.document.version.create', versionId: 'versions.rel1.policy', publishedId: 'policy', document: { _id: 'versions.rel1.policy', _type: 'page', title: 'Travel policy 2027', slug: slug('policy') } }], who)
  locked(await version(bob), 'a release version')
  assert.equal((await version(alice)).status, 200, 'Alice adds it')
  locked(await act([{ actionType: 'sanity.action.release.publish', releaseId: 'rel1' }], bob), 'publishing the release')
  locked(await act([{ actionType: 'sanity.action.release.schedule', releaseId: 'rel1', publishAt: new Date(Date.now() + 3600_000).toISOString() }], bob), 'scheduling the release')
  assert.equal(docs().get('policy')!.title, 'Travel policy')
})

test('schedules: made by who may edit; they run while that person may still edit, and fail otherwise', async () => {
  const at = new Date(Date.now() + 60_000).toISOString()
  locked(await h.call('POST', `${P}/schedules/production`, { ...bob, body: { documentId: 'policy', action: 'unpublish', at } }), 'a schedule by Bob')
  // Alice adds Carol with edit; Carol drafts and schedules a publish. Alice's schedule of the same kind runs below.
  assert.equal((await share('policy', { add: [{ user: carolId, level: 'edit' }] }, alice)).status, 200)
  assert.equal((await act([edit('policy', { body: 'Carol was here' })], carol)).status, 200)
  const s = await h.call('POST', `${P}/schedules/production`, { ...carol, body: { documentId: 'policy', action: 'publish', at } })
  assert.equal(s.status, 201, s.text)
  // Carol loses edit before it runs: the scheduler refuses it in her name.
  assert.equal((await share('policy', { add: [{ user: carolId, level: 'view' }] }, alice)).status, 200)
  const svc = releases(h.app)
  const failed = svc.runDue(new Date(Date.now() + 120_000))
  assert.deepEqual(failed.schedules.map((x) => [x.id, x.ok, x.error]), [[s.json.id, false, 'document_locked']])
  assert.notEqual(docs().get('policy')!.body, 'Carol was here')
  // Alice's schedule runs: she may edit it.
  const a = await h.call('POST', `${P}/schedules/production`, { ...alice, body: { documentId: 'policy', action: 'publish', at } })
  assert.equal(a.status, 201, a.text)
  const ok = svc.runDue(new Date(Date.now() + 120_000))
  assert.deepEqual(ok.schedules.map((x) => [x.id, x.ok]), [[a.json.id, true]])
  assert.equal(docs().get('policy')!.body, 'Carol was here')
})

test('comments follow the general access: view reads the discussion, comment also writes in it', async () => {
  const C = `${P}/comments/production`
  assert.equal((await h.call('POST', C, { ...alice, body: { documentId: 'policy', body: 'Locked for the audit' } })).status, 201)
  assert.equal((await h.call('GET', `${C}?documentId=policy`, bob)).status, 200)
  const no = await h.call('POST', C, { ...bob, body: { documentId: 'policy', body: 'hello' } })
  locked(no, 'a comment on a view lock')
  // Carol (view on the list) neither; with general access comment everyone comments.
  assert.equal((await share('policy', { generalAccess: 'comment' }, alice)).status, 200)
  assert.equal((await h.call('POST', C, { ...bob, body: { documentId: 'policy', body: 'hello' } })).status, 201)
  assert.equal((await access('policy', bob)).json.level, 'comment')
  locked(await act([edit('policy', { title: 'x' })], bob), 'a comment lock still refuses edits')
  assert.equal((await share('policy', { generalAccess: 'view' }, alice)).status, 200)
})

test('changing the list needs full; editors on the list edit; a person on the list keeps the higher of their level and the general access', async () => {
  const s = await share('policy', { add: [{ user: bobId, level: 'edit' }] }, carol)
  assert.equal(s.json.error.code, 'sharing_forbidden')
  assert.equal((await share('policy', { generalAccess: 'comment' }, carol)).json.error.code, 'sharing_forbidden')
  assert.equal((await share('policy', { add: [{ user: bobId, level: 'edit' }] }, alice)).status, 200)
  assert.equal((await act([edit('policy', { title: 'Travel policy (2027)' })], bob)).status, 200)
  assert.equal((await act([edit('policy-faq', { title: 'Travel FAQ (2027)' })], bob)).status, 200, 'and the pages below')
  assert.equal((await share('policy', { remove: [bobId] }, alice)).status, 200)
  // A project admin always edits and manages it.
  const admin2 = await h.member('admin2@lock.test', 'admin')
  assert.equal((await act([edit('policy', { body: 'Admin edit' })], admin2)).status, 200)
  assert.equal((await access('policy', admin2)).json.canManage, true)
})

test('copies of a locked document are not locked; dataset copies keep the lock', async () => {
  const d = await act([{ actionType: 'separe.action.document.duplicate', publishedId: 'policy', newId: 'policy-copy' }], bob)
  assert.equal(d.status, 200, d.text)
  assert.equal((await access('policy-copy', bob)).json.locked, false)
  assert.equal((await act([edit('policy-copy', { title: 'Mine' })], bob)).status, 200)
  const dry = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/copy`, { body: { to: 'copied', dryRun: true } })
  assert.ok(dry.json.wouldCopy.restricted >= 1, dry.text)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets/production/copy`, { body: { to: 'copied' } })).status, 201)
  const c = await h.call('GET', `${P}/access/copied/policy`, bob)
  assert.deepEqual([c.json.locked, c.json.generalAccess, c.json.canEdit], [true, 'view', false], c.text)
  const r = await h.call('POST', `${P}/data/actions/copied`, { ...bob, body: { actions: [edit('policy', { title: 'x' })] } })
  locked(r, 'the copy in the other dataset')
})

test('a restricted document can be locked instead (it stays private); a lock can be restricted when the type allows it', async () => {
  assert.equal((await share('memo1', { restricted: true }, alice)).status, 200)
  assert.equal((await access('memo1', bob)).status, 404)
  const l = await share('memo1', { generalAccess: 'view' }, alice)
  assert.equal(l.status, 200, l.text)
  assert.deepEqual([l.json.locked, l.json.restricted], [true, false])
  assert.equal((await access('memo1', bob)).json.level, 'view')
  assert.deepEqual(await query('*[_id == "memo1"]._id', { anonymous: true }, 'published'), [], 'still private: off the website')
  const back = await share('memo1', { generalAccess: 'restricted' }, alice)
  assert.equal(back.status, 200, back.text)
  assert.equal((await access('memo1', bob)).status, 404)
})

test('unlock: the dry run says who edits again; then everyone edits by their role', async () => {
  const dry = await share('policy', { restricted: false, dryRun: true }, alice)
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual([dry.json.locked, dry.json.dryRun], [false, true])
  assert.ok(dry.json.editBack.count >= 2 && dry.json.editBack.names.includes('bob@lock.test'), JSON.stringify(dry.json.editBack))
  assert.ok(!dry.json.editBack.names.includes('alice@lock.test'), 'not who edits already')
  locked(await act([edit('policy', { title: 'x' })], bob), 'still locked after the dry run')
  // Only full unlocks.
  assert.equal((await share('policy', { restricted: false }, carol)).json.error.code, 'sharing_forbidden')
  const u = await share('policy', { restricted: false }, alice)
  assert.equal(u.status, 200, u.text)
  assert.deepEqual([u.json.locked, u.json.generalAccess], [false, null])
  assert.equal((await act([edit('policy', { title: 'Travel policy' })], bob)).status, 200)
  assert.equal((await act([edit('policy-faq', { title: 'Travel FAQ' })], { token: writer })).status, 200, 'the pages below too')
  const acts = (await h.call('GET', `/v1/projects/${h.pid}/activity?pageSize=30`)).json.events as { action: string }[]
  assert.ok(acts.some((e) => e.action === 'document_access.unlocked'), 'document_access.unlocked recorded')
})

test('MCP: share_document locks, get_document_access says so, unshare_document unlocks (dry runs, denials)', async () => {
  const dry = await tool({ token: aliceAgent }, 'share_document', { id: 'other', generalAccess: 'view', dryRun: true })
  assert.equal(dry.error, false, dry.text)
  assert.equal(dry.json.locked, true)
  assert.equal((await access('other', bob)).json.locked, false)
  const l = await tool({ token: aliceAgent }, 'share_document', { id: 'other', generalAccess: 'view' })
  assert.equal(l.json.locked, true, l.text)
  const g = await tool({ token: bobAgent }, 'get_document_access', { id: 'other' })
  assert.deepEqual([g.json.locked, g.json.canEdit, g.json.generalAccess], [true, false, 'view'])
  const deny = await tool({ token: bobAgent }, 'unshare_document', { id: 'other', open: true })
  assert.ok(deny.error && /sharing_forbidden/.test(deny.text), deny.text)
  const tl = await tool({ token: writer }, 'share_document', { id: 'policy', generalAccess: 'view' })
  assert.ok(tl.error && /sharing_needs_person/.test(tl.text), tl.text)
  const u = await tool({ token: aliceAgent }, 'unshare_document', { id: 'other', open: true })
  assert.equal(u.json.locked, false, u.text)
})

test('a schema change keeps the lock of pages that inherit it: the page tree cannot go', async () => {
  assert.equal((await share('policy', { generalAccess: 'view' }, alice)).status, 200)
  const flat = { types: SCHEMA.types.map((t) => (t.name === 'page' ? { ...t, tree: undefined } : t)) }
  const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: flat } })
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.code, 'restricted_documents_in_type')
})
