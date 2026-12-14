// TES-556: restricted documents. A document shared with chosen people: every read path gives a member who is not
// invited nothing (no document, title, count, search hit, reference title, history, activity, Trash item), an invited
// member exactly their level, and project admins everything. Part 1: the model and the API (share, levels, who may
// change it, the private invariant, page trees). Part 2: the read paths, one test each.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { visibleTo } from '../src/notifications/rules.ts'
import { eventFor } from '../src/live/index.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { structureService } from '../src/structure/service.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
setInstanceModules(h.app, onlyModules(['comments', 'notifications', 'preview_links']), { replace: true })
const P = `/p/${h.pid}/v1`
const slug = (current: string) => ({ _type: 'slug', current })
const ref = (id: string) => ({ _type: 'reference', _ref: id })
type Auth = { token?: string; cookie?: string; csrf?: string; anonymous?: boolean }
const anon: Auth = { anonymous: true }
const query = async (q: string, auth: Auth, perspective = 'drafts') => {
  const r = await h.call('POST', `${P}/data/query/production`, { ...auth, body: { query: q, perspective } })
  assert.equal(r.status, 200, r.text)
  return r.json.result
}
const act = (actions: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions } })
const create = (type: string, id: string, attributes: Record<string, unknown>, publish = true) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes: { _type: type, ...attributes } },
  ...(publish ? [{ actionType: 'sanity.action.document.publish', publishedId: id }] : []),
]
const access = (id: string, auth: Auth = {}) => h.call('GET', `${P}/access/production/${id}`, auth)
const share = (id: string, body: Record<string, unknown>, auth: Auth = {}) => h.call('PATCH', `${P}/access/production/${id}`, { ...auth, body })
const tool = async (auth: Auth, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', `/mcp?project=${h.pid}&toolsets=all`, { ...auth, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project: h.pid, ...args } } } })
  assert.equal(r.status, 200, r.text)
  return { error: r.json.result.isError as boolean, text: r.json.result.content[0].text as string }
}

const SCHEMA = { types: [
  { name: 'doc', type: 'document', tree: {}, perDocumentVisibility: true, options: { comments: true }, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'body', type: 'text' }, { name: 'see', type: 'reference', to: [{ type: 'doc' }], weak: true }] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'see', type: 'reference', to: [{ type: 'doc' }], weak: true }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
] }

let alice: Auth, bob: Auth, carol: Auth, admin2: Auth
let aliceId = '', bobId = '', carolId = '', danId = ''
let readToken = '', aliceAgent = '', bobAgent = '', carolAgent = ''

test('setup: a page tree, a public type, members with roles', async () => {
  const dep = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } }); assert.equal(dep.status, 200, dep.text)
  const w = await act([
    ...create('doc', 'handbook', { title: 'Handbook', slug: slug('handbook') }),
    ...create('doc', 'team', { title: 'SECRET TEAM PLAN', slug: slug('team'), body: 'zebracorn budget', parent: ref('handbook') }),
    ...create('doc', 'pay', { title: 'SECRET PAY', slug: slug('pay'), body: 'salary bands', parent: ref('team') }),
    ...create('doc', 'intro', { title: 'Intro', slug: slug('intro'), parent: ref('handbook'), see: ref('team') }),
    ...create('post', 'news', { title: 'News', see: ref('team') }),
  ])
  assert.equal(w.status, 200, w.text)
  const a = await h.member('alice@sec.test', 'editor'); alice = a; aliceId = a.user.id
  const b = await h.member('bob@sec.test', 'editor'); bob = b; bobId = b.user.id
  const c = await h.member('carol@sec.test', 'editor'); carol = c; carolId = c.user.id
  const d = await h.member('dan@sec.test', 'viewer'); danId = d.user.id
  admin2 = await h.member('admin2@sec.test', 'admin')
  readToken = await h.token(['content:read'], { types: { read: null } })
  void bobId; void danId
  // Alice's agent credential (a personal token acting for her).
  const agent = async (who: Auth, label: string) => {
    const pt = await h.call('POST', '/v1/auth/agent-tokens', { ...who, body: { label, currentPassword: 'member-password-1', types: { read: ['*', 'doc'] } } })
    assert.equal(pt.status, 201, pt.text)
    return pt.json.secret as string
  }
  aliceAgent = await agent(alice, 'alice agent')
  bobAgent = await agent(bob, 'bob agent')
  carolAgent = await agent(carol, 'carol agent')
})

// ------------------------------------------------------------------------------------------------ the model and the API

test('restricting: the caller gets full, invited people their level; the page becomes private; dry run changes nothing', async () => {
  const dry = await share('team', { restricted: true, add: [{ user: carolId, level: 'view' }], dryRun: true }, alice)
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(dry.json.people.map((p: { userId: string; level: string }) => [p.userId, p.level]).sort(), [[aliceId, 'full'], [carolId, 'view']].sort())
  assert.equal((await access('team', bob)).json.restricted, false, 'a dry run changes nothing')
  const r = await share('team', { restricted: true, add: [{ user: 'carol@sec.test', level: 'view' }] }, alice)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.restricted, true)
  assert.equal(r.json.own, true)
  assert.equal(r.json.visibility, 'private')
  assert.equal(r.json.level, 'full')
  // A restricted page never reaches the public: it is private (and so is the page below it).
  assert.deepEqual(await query('*[_id in ["team", "pay", "handbook"]]._id', anon, 'published'), ['handbook'])
})

test('levels: who may read, comment, edit and change access', async () => {
  // Bob (an editor, not invited): the document does not exist for him.
  assert.equal((await access('team', bob)).status, 404)
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'team', patch: { set: { title: 'x' } } }], bob)).status, 404)
  // Carol (view): reads it, cannot edit it, cannot change who has access.
  const c = await access('team', carol)
  assert.equal(c.status, 200, c.text)
  assert.equal(c.json.level, 'view')
  assert.equal(c.json.canManage, false)
  const e = await act([{ actionType: 'sanity.action.document.edit', publishedId: 'team', patch: { set: { title: 'x' } } }], carol)
  assert.equal(e.status, 403, e.text)
  assert.equal(e.json.error.code, 'document_view_only')
  const s = await share('team', { add: [{ user: bobId, level: 'view' }] }, carol)
  assert.equal(s.status, 403)
  assert.equal(s.json.error.code, 'sharing_forbidden')
  // Alice (full) edits it and raises Carol to edit.
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'team', patch: { set: { body: 'zebracorn budget v2' } } }], alice)).status, 200)
  assert.equal((await share('team', { add: [{ user: carolId, level: 'edit' }] }, alice)).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'team', patch: { set: { body: 'zebracorn budget v3' } } }], carol)).status, 200)
  // A project admin reads and manages every restricted document.
  const ad = await access('team', admin2)
  assert.equal(ad.json.level, 'full')
  assert.equal(ad.json.canManage, true)
})

test('pages below a restricted page are restricted to the same people; moving one out needs full access', async () => {
  const pay = await access('pay', carol)
  assert.equal(pay.status, 200, pay.text)
  assert.deepEqual({ restricted: pay.json.restricted, own: pay.json.own, from: pay.json.inheritedFrom }, { restricted: true, own: false, from: 'team' })
  assert.equal((await access('pay', bob)).status, 404)
  // Carol (edit) may move the draft (the published page stays where it is and holds the draft to its list), but not
  // publish the move: that opens the page.
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'pay', patch: { set: { parent: ref('handbook') } } }], carol)).status, 200)
  assert.equal((await access('pay', bob)).status, 404, 'the moved draft is still restricted')
  const mv = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'pay' }], carol)
  assert.equal(mv.status, 403, mv.text)
  assert.equal(mv.json.error.code, 'sharing_forbidden')
  const dis = await act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.pay' }], carol)
  assert.equal(dis.status, 200, dis.text)
  // Bob cannot create a page inside the restricted section (he cannot even see its parent).
  const inside = await act(create('doc', 'bob-child', { title: 'Bob child', slug: slug('bob-child'), parent: ref('team') }, false), bob)
  assert.ok(inside.status === 404 || inside.status === 403 || inside.status === 422, inside.text)
  // A page made public below the restricted page leaves the restriction: only with full access.
  const pub = await act([{ actionType: 'separe.action.document.visibility', publishedId: 'pay', visibility: 'public' }], carol)
  assert.equal(pub.status, 403, pub.text)
})

test('a restricted document stays private: making it public is refused, also for admins', async () => {
  const r = await act([{ actionType: 'separe.action.document.visibility', publishedId: 'team', visibility: 'public' }])
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.code, 'restricted_document_public')
  const n = await act([{ actionType: 'separe.action.document.visibility', publishedId: 'team', visibility: null }])
  assert.equal(n.status, 409, n.text)
})

test('documents that cannot be private cannot be restricted; people must be members; levels are checked', async () => {
  const p = await share('news', { restricted: true })
  assert.equal(p.status, 422, p.text)
  assert.equal(p.json.error.code, 'sharing_not_available')
  const outsider = h.app.admin.createUser({ email: 'out@sec.test', name: 'Out', status: 'active' })
  const m = await share('team', { add: [{ user: outsider.id, level: 'view' }] }, alice)
  assert.equal(m.status, 422, m.text)
  assert.equal(m.json.error.code, 'not_a_member')
  const l = await share('team', { add: [{ user: carolId, level: 'owner' }] }, alice)
  assert.equal(l.status, 400)
  assert.equal(l.json.error.code, 'invalid_access_level')
  assert.equal((await share('team', { restricted: true }, anon)).status, 401)
  // The last person with full access stays.
  const last = await share('team', { remove: [aliceId] }, alice)
  assert.equal(last.status, 409, last.text)
  assert.equal(last.json.error.code, 'sharing_last_full')
})

test('a token without a person never reads a restricted document; an agent credential reads as its person', async () => {
  const r = await query('*[_id in ["team", "drafts.team", "pay"]]._id', { token: readToken })
  assert.deepEqual(r, [])
  assert.equal(JSON.parse((await tool({ token: aliceAgent }, 'query', { query: '*[_id == "team"]._id' })).text).result[0], 'team')
  assert.deepEqual(JSON.parse((await tool({ token: bobAgent }, 'query', { query: '*[_id == "team"]._id' })).text).result, [])
})

// ------------------------------------------------------------------------------------------------ read paths

const SECRET = /SECRET|zebracorn|salary/

test('read path: GROQ (lists, counts, by id, references, dereferences) through the caller\'s view', async () => {
  for (const persp of ['drafts', 'raw', 'published']) {
    assert.deepEqual(await query('*[_type == "doc"]._id | order(@ asc)', bob, persp), persp === 'raw' ? ['drafts.intro', 'handbook', 'intro'].filter((x) => x !== 'drafts.intro') : ['handbook', 'intro'])
    assert.equal(await query('count(*[_type == "doc"])', bob, persp), 2)
  }
  assert.deepEqual(await query('*[_type == "doc"]._id | order(@ asc)', carol), ['handbook', 'intro', 'pay', 'team'])
  assert.deepEqual(await query('*[_id == "intro"][0]{ "t": see->title }', bob), { t: null })
  assert.deepEqual(await query('*[_id == "news"][0]{ "t": see->title }', bob), { t: null })
  assert.deepEqual(await query('*[_id == "team"]', bob), [])
  assert.equal(JSON.stringify(await query('*', bob, 'raw')).match(SECRET), null)
  // Admins and invited people see the reference.
  assert.deepEqual(await query('*[_id == "intro"][0]{ "t": see->title }', carol), { t: 'SECRET TEAM PLAN' })
})

test('read path: views and the values kept with them follow writes and access changes (TES-757 carried caches)', async () => {
  const docs = (who: Auth) => query('*[_type == "doc"]._id | order(@ asc)', who)
  const tree = async (who: Auth) => JSON.stringify((await h.call('GET', `${P}/tree/production/doc`, who)).json)
  // Warm every cache, then write elsewhere: the carried views must still hide the restricted pages.
  assert.deepEqual(await docs(bob), ['handbook', 'intro'])
  assert.equal((await tree(bob)).match(SECRET), null)
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', draftId: 'drafts.intro', publishedId: 'intro', patch: { set: { title: 'Intro 2' } } }])).status, 200)
  assert.deepEqual(await docs(bob), ['handbook', 'intro'])
  assert.equal((await tree(bob)).match(SECRET), null)
  // A write to the restricted page itself (by someone invited) tells Bob nothing.
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', draftId: 'drafts.team', publishedId: 'team', patch: { set: { body: 'zebracorn budget 2' } } }], carol)).status, 200)
  assert.deepEqual(await docs(bob), ['handbook', 'intro'])
  assert.equal((await tree(bob)).match(SECRET), null)
  // Sharing with Bob opens it at once, without a content write; taking him off hides it again.
  assert.equal((await share('team', { add: [{ user: bobId, level: 'view' }] }, alice)).status, 200)
  assert.deepEqual(await docs(bob), ['handbook', 'intro', 'pay', 'team'])
  assert.match(await tree(bob), SECRET)
  assert.equal((await share('team', { remove: [bobId] }, alice)).status, 200)
  assert.deepEqual(await docs(bob), ['handbook', 'intro'])
  assert.equal((await tree(bob)).match(SECRET), null)
  // Clean up the drafts the test made.
  assert.equal((await act([{ actionType: 'sanity.action.document.discard', draftId: 'drafts.intro' }, { actionType: 'sanity.action.document.discard', draftId: 'drafts.team' }])).status, 200)
})

test('read path: documents by id, info, backlinks, history, revisions', async () => {
  const ids = await h.call('GET', `${P}/data/doc/production/team,pay,intro`, bob)
  assert.equal(ids.status, 200)
  assert.equal(JSON.stringify(ids.json).match(SECRET), null)
  assert.equal((await h.call('GET', `${P}/data/info/production/team`, bob)).status, 404)
  assert.equal((await h.call('GET', `${P}/data/info/production/pay`, bob)).status, 404)
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/team`, bob)).status, 404)
  assert.equal((await h.call('GET', `${P}/data/backlinks/production/team`, bob)).status, 404)
  // Backlinks of a page Bob reads do not name the restricted page that links to it.
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', publishedId: 'team', patch: { set: { see: ref('intro') } } }], alice)).status, 200)
  const bl = await h.call('GET', `${P}/data/backlinks/production/intro`, bob)
  assert.equal(bl.status, 200, bl.text)
  assert.equal(JSON.stringify(bl.json).match(SECRET), null)
  assert.ok(!JSON.stringify(bl.json).includes('"team"'))
  // Carol reads its history.
  assert.equal((await h.call('GET', `${P}/data/history/production/documents/team`, carol)).status, 200)
})

test('read path: MCP get_document, query, search_documents', async () => {
  const bob = { token: bobAgent }, carol = { token: carolAgent }
  const g = await tool(bob, 'get_document', { id: 'team' })
  assert.equal(g.error, true)
  assert.equal(g.text.match(SECRET), null)
  const q = await tool(bob, 'query', { query: '*[_type == "doc"]{title, body}' })
  assert.equal(q.text.match(SECRET), null)
  const s = JSON.parse((await tool(bob, 'search_documents', { q: 'zebracorn', perspective: 'drafts' })).text)
  assert.deepEqual([s.hits.length, s.total], [0, 0])
  const cs = JSON.parse((await tool(carol, 'search_documents', { q: 'zebracorn', perspective: 'drafts' })).text)
  assert.ok(cs.hits.length > 0)
  assert.equal((await tool(carol, 'get_document', { id: 'team' })).error, false)
})

test('read path: search (hits, totals, typo corrections) and the public API', async () => {
  for (const persp of ['drafts', 'published']) {
    for (const q of ['zebracorn', 'zebracorm', 'zebra', 'salary']) {
      const s = await h.call('GET', `${P}/search/production?q=${q}&perspective=${persp}&facets=type`, bob)
      assert.equal(s.status, 200, s.text)
      assert.deepEqual([s.json.total, s.json.hits.length, s.json.corrections ?? []], [0, 0, []], s.text)
      assert.ok(!JSON.stringify(s.json.facets ?? {}).includes('"doc"'), s.text)
    }
    const c = await h.call('GET', `${P}/search/production?q=zebracorn&perspective=${persp}`, carol)
    assert.ok(c.json.hits.some((x: { id: string }) => x.id === 'team'), c.text)
    const pub = await h.call('GET', `${P}/search/production?q=zebracorn&perspective=published`, anon)
    assert.deepEqual([pub.json.total, pub.json.hits.length], [0, 0])
  }
  // The search across projects too.
  const all = await h.call('GET', '/v1/search?q=zebracorn', bob)
  assert.equal(all.status, 200, all.text)
  assert.equal(JSON.stringify(all.json).match(/SECRET|salary/), null)
})

test('read path: the page tree, and tree moves that never name or renumber a hidden page', async () => {
  const t = await h.call('GET', `${P}/tree/production/doc`, bob)
  assert.equal(t.status, 200, t.text)
  assert.equal(JSON.stringify(t.json).match(SECRET), null)
  assert.ok(!/"(team|pay)"/.test(JSON.stringify(t.json)), t.text)
  const c = await h.call('GET', `${P}/tree/production/doc`, carol)
  assert.ok(JSON.stringify(c.json).includes('SECRET TEAM PLAN'))
  // Bob moves "intro" among the pages he reads: the answer's order does not list the restricted pages.
  const mv = await h.call('POST', `${P}/tree/production/doc/move`, { ...bob, body: { id: 'intro', parent: 'handbook', index: 0 } })
  assert.equal(mv.status, 200, mv.text)
  assert.ok(!/"(team|pay)"/.test(JSON.stringify(mv.json)), mv.text)
})

test('read path: comments (reading needs view, writing the comment level)', async () => {
  const eve = await h.member('eve@sec.test', 'editor')
  assert.equal((await share('team', { add: [{ user: eve.user.id, level: 'view' }] }, alice)).status, 200)
  const C = `${P}/comments/production`
  const a = await h.call('POST', C, { ...alice, body: { documentId: 'team', body: 'zebracorn remark' } })
  assert.equal(a.status, 201, a.text)
  const v = await h.call('POST', C, { ...eve, body: { documentId: 'team', body: 'hello' } })
  assert.equal(v.status, 403, v.text)
  assert.equal(v.json.error.code, 'document_view_only')
  assert.equal((await h.call('GET', `${C}?documentId=team`, eve)).status, 200)
  assert.equal((await h.call('POST', C, { ...bob, body: { documentId: 'team', body: 'hello' } })).status, 404)
  assert.equal((await h.call('GET', `${C}?documentId=team`, bob)).status, 404)
  const all = await h.call('GET', C, bob)
  assert.equal(JSON.stringify(all.json).match(SECRET), null)
  assert.equal((await share('team', { add: [{ user: eve.user.id, level: 'comment' }] }, alice)).status, 200)
  assert.equal((await h.call('POST', C, { ...eve, body: { documentId: 'team', body: 'hello' } })).status, 201)
})

test('read path: the Trash (list, totals, facets, item) and the activity of deleted restricted pages', async () => {
  const w = await act([
    ...create('doc', 'vault', { title: 'SECRET VAULT', slug: slug('vault') }),
    ...create('doc', 'vault-kid', { title: 'SECRET VAULT KID', slug: slug('vault-kid'), parent: ref('vault') }),
  ], alice)
  assert.equal(w.status, 200, w.text)
  assert.equal((await share('vault', { restricted: true }, alice)).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.document.delete', publishedId: 'vault-kid' }], alice)).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.document.delete', publishedId: 'vault' }], alice)).status, 200)
  const b = await h.call('GET', `${P}/trash/production`, bob)
  assert.equal(b.status, 200, b.text)
  assert.equal(JSON.stringify(b.json).match(SECRET), null)
  assert.equal(b.json.total, 0, b.text)
  assert.ok(!JSON.stringify(b.json.facets).includes('"doc"'), b.text)
  assert.equal((await h.call('GET', `${P}/trash/production/vault`, bob)).status, 404)
  assert.equal((await h.call('GET', `${P}/trash/production/vault-kid`, bob)).status, 404)
  const a = await h.call('GET', `${P}/trash/production`, alice)
  assert.deepEqual(a.json.items.map((i: { id: string }) => i.id).sort(), ['vault', 'vault-kid'])
  // The activity of the deleted pages: not for Bob.
  for (const id of ['vault', 'vault-kid']) assert.equal((await h.call('GET', `/v1/projects/${h.pid}/activity/documents/${id}?dataset=production`, bob)).status, 404)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/activity/documents/vault?dataset=production`, alice)).status, 200)
  // Restoring needs access too.
  assert.equal((await h.call('POST', `${P}/trash/production/restore`, { ...bob, body: { ids: ['vault'] } })).json?.restored?.length ?? 0, 0)
})

test('read path: the activity log (lists, bulk entries, per document) for a reader without access', async () => {
  const tok = await h.token(['content:read', 'activity:read'], { types: { read: null } })
  const r = await h.call('GET', `/v1/projects/${h.pid}/activity?limit=200`, { token: tok })
  assert.equal(r.status, 200, r.text)
  assert.equal(JSON.stringify(r.json).match(SECRET), null, 'no restricted title in the log')
  assert.ok(!/"(team|pay|vault|vault-kid)"/.test(JSON.stringify(r.json.events ?? r.json.items ?? r.json)), 'no restricted id in the log')
  const ad = await h.call('GET', `/v1/projects/${h.pid}/activity?limit=200`, admin2)
  assert.ok(JSON.stringify(ad.json).includes('"team"'), 'an admin reads it all')
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/activity/documents/team?dataset=production`, bob)).status, 404)
  const intro = await h.call('GET', `/v1/projects/${h.pid}/activity/documents/intro?dataset=production`, bob)
  assert.equal(intro.status, 200, intro.text)
  assert.equal(JSON.stringify(intro.json).match(SECRET), null)
})

test('read path: notification channels never carry a restricted document, includePrivate or not', () => {
  const rule = { level: 'project' as const, organizationId: null, projectId: h.pid, includePrivate: true }
  const none = () => ({ types: new Set<string>(), datasets: new Set<string>() })
  const restricted = () => new Set(['team', 'pay'])
  const one = { id: 'e1', projectId: h.pid, dataset: 'production', target: { type: 'document', id: 'drafts.team', label: 'SECRET TEAM PLAN' }, docType: 'doc', details: {} }
  assert.equal(visibleTo(one as never, rule as never, none, restricted), null)
  const bulk = { ...one, target: { type: 'documents', id: null, label: null }, docType: null, details: { documents: [{ id: 'team', type: 'doc', title: 'SECRET TEAM PLAN' }, { id: 'intro', type: 'doc', title: 'Intro' }] } }
  const seen = visibleTo(bulk as never, rule as never, none, restricted)
  assert.ok(seen)
  assert.equal(JSON.stringify(seen).match(SECRET), null)
  assert.ok(JSON.stringify(seen).includes('Intro'))
})

test('read path: the live stream (SSE and MCP wait_for_changes) tells a reader without access nothing', () => {
  const project = h.app.project(h.pid)
  const ds = h.app.dataset(project, 'production')
  const as = (email: string) => h.app.identity.userAccess(h.pid, h.app.admin.userByEmail(email)!)!
  const rec = { seq: 1, id: 'x-1', at: new Date().toISOString(), projectId: h.pid, datasetId: ds.id, dataset: 'production', changes: [{ id: 'drafts.team', type: 'doc', private: false, visibility: 'private' as const }], author: 'u', agent: null }
  assert.equal(eventFor(h.app, { ctx: { project, ds, access: as('bob@sec.test') }, perspective: 'drafts' } as never, rec as never), null)
  const c = eventFor(h.app, { ctx: { project, ds, access: as('carol@sec.test') }, perspective: 'drafts' } as never, rec as never)
  assert.ok(c && c.documentIds.includes('drafts.team'), JSON.stringify(c))
})

test('copies keep the restriction: a duplicate of a restricted page is restricted to the same people', async () => {
  const d = await act([{ actionType: 'separe.action.document.duplicate', publishedId: 'team', newId: 'team-copy' }], alice)
  assert.equal(d.status, 200, d.text)
  assert.equal((await access('team-copy', bob)).status, 404)
  const c = await access('team-copy', carol)
  assert.equal(c.status, 200, c.text)
  assert.equal(c.json.own, true)
  assert.deepEqual(await query('*[_id in ["team-copy", "drafts.team-copy"]]._id', bob), [])
})

test('a schema change may not open restricted documents', async () => {
  const open = { types: SCHEMA.types.map((t) => (t.name === 'doc' ? { ...t, perDocumentVisibility: false } : t)) }
  const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: open } })
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.code, 'restricted_documents_in_type')
  const flat = { types: SCHEMA.types.map((t) => (t.name === 'doc' ? { ...t, tree: undefined } : t)) }
  const f = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: flat } })
  assert.equal(f.status, 409, f.text)
})

test('MCP: get_document_access, share_document and unshare_document (annotations, dry runs, denials)', async () => {
  const list = await h.call('POST', `/mcp?project=${h.pid}&toolsets=all`, { token: aliceAgent, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const tools = new Map((list.json.result.tools as { name: string; annotations: Record<string, unknown> }[]).map((t) => [t.name, t.annotations]))
  assert.equal(tools.get('get_document_access')?.readOnlyHint, true)
  assert.equal(tools.get('share_document')?.readOnlyHint, false)
  assert.equal(tools.get('share_document')?.idempotentHint, true)
  assert.equal(tools.get('unshare_document')?.destructiveHint, true)
  const a = JSON.parse((await tool({ token: aliceAgent }, 'get_document_access', { id: 'team' })).text)
  assert.equal(a.restricted, true)
  const mine = JSON.parse((await tool({ token: bobAgent }, 'get_document_access', {})).text)
  assert.ok(!JSON.stringify(mine).includes('"team"'), 'Bob\'s list has no restricted document he is not invited to')
  const b = await tool({ token: bobAgent }, 'get_document_access', { id: 'team' })
  assert.equal(b.error, true)
  assert.equal(b.text.match(SECRET), null)
  // Bob cannot invite himself.
  const self = await tool({ token: bobAgent }, 'share_document', { id: 'team', add: [{ user: bobId, level: 'view' }] })
  assert.equal(self.error, true)
  // A dry run changes nothing.
  const dry = JSON.parse((await tool({ token: aliceAgent }, 'share_document', { id: 'team', add: [{ user: 'bob@sec.test', level: 'view' }], dryRun: true })).text)
  assert.equal(dry.dryRun, true)
  assert.equal((await access('team', bob)).status, 404)
  // Share, then unshare.
  assert.equal((await tool({ token: aliceAgent }, 'share_document', { id: 'team', add: [{ user: 'bob@sec.test', level: 'view' }] })).error, false)
  assert.equal((await access('team', bob)).status, 200)
  assert.equal((await tool({ token: aliceAgent }, 'unshare_document', { id: 'team', remove: ['bob@sec.test'] })).error, false)
  assert.equal((await access('team', bob)).status, 404)
  // A project token has no person: it cannot share.
  const t = await h.call('PATCH', `${P}/access/production/handbook`, { token: readToken, body: { restricted: true } })
  assert.ok(t.status === 403, t.text)
})

test('the people picker: members who read the document\'s type, not already invited; only for who may change access', async () => {
  const a = await h.call('GET', `${P}/access/production/team/people`, alice)
  assert.equal(a.status, 200, a.text)
  const ids = a.json.people.map((p: { id: string }) => p.id)
  assert.ok(ids.includes(bobId))
  assert.ok(!ids.includes(carolId) && !ids.includes(aliceId))
  assert.equal((await h.call('GET', `${P}/access/production/team/people?q=bob`, alice)).json.people.length, 1)
  assert.equal((await h.call('GET', `${P}/access/production/team/people`, bob)).status, 404)
  assert.equal((await h.call('GET', `${P}/access/production/team/people`, carol)).status, 403)
})

// ------------------------------------------------------------------------------------- the coordinator's security review

async function readSse(res: Response, until: (events: { event: string; data: any }[]) => boolean, ms = 3000) {
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const events: { event: string; data: any }[] = []
  const deadline = Date.now() + ms
  while (Date.now() < deadline && !until(events)) {
    const r = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((ok) => setTimeout(() => ok({ done: true, value: undefined }), deadline - Date.now()))])
    if (r.done) break
    buf += dec.decode(r.value)
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2)
      const e: any = { event: 'message' }
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) e.event = line.slice(7)
        else if (line.startsWith('data: ')) e.data = JSON.parse(line.slice(6))
      }
      if (e.data !== undefined) events.push(e)
    }
  }
  await reader.cancel()
  return events
}

test('B1: the activity live stream hides a document restricted after it opened, and the pages added below it', async () => {
  assert.equal((await act(create('doc', 'live-x', { title: 'Live open', slug: slug('live-x') }))).status, 200)
  const tok = await h.token(['content:read', 'activity:read'], { types: { read: null } })
  const open = (headers: Record<string, string>) => h.http.request(`http://cms.test/v1/projects/${h.pid}/activity/live`, { headers }) as Promise<Response>
  const outsider = await open({ authorization: `Bearer ${tok}` })
  const owner = await open({ cookie: h.owner.cookie })
  assert.equal(outsider.status, 200)
  const kid = (ev: { event: string; data: any }[]) => ev.some((e) => e.event === 'activity' && e.data?.target?.id === 'live-kid')
  const out = readSse(outsider, kid, 2500)
  const all = readSse(owner, kid, 2500)
  assert.equal((await share('live-x', { restricted: true })).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.document.edit', draftId: 'drafts.live-x', publishedId: 'live-x', patch: { set: { title: 'SECRET live edit' } } }])).status, 200)
  assert.equal((await act(create('doc', 'live-kid', { title: 'SECRET live kid', slug: slug('live-kid'), parent: ref('live-x') }))).status, 200)
  const seen = (await out).filter((e) => e.event === 'activity')
  assert.equal(JSON.stringify(seen).match(SECRET), null, 'no restricted title on the stream')
  assert.ok(!/live-x|live-kid/.test(JSON.stringify(seen)), 'no restricted id on the stream: ' + JSON.stringify(seen.map((e) => [e.data.action, e.data.dataset, e.data.change, e.data.ts, e.data.target])))
  const ad = JSON.stringify((await all).filter((e) => e.event === 'activity'))
  assert.ok(ad.includes('live-kid') && ad.includes('live-x'), 'who may read it gets the events')
})

test('B2: a dataset copy and a promotion keep the restriction (also of a page that only inherits it)', async () => {
  const qIn = async (ds: string, q: string, who: Auth) => {
    const r = await h.call('POST', `${P}/data/query/${ds}`, { ...who, body: { query: q, perspective: 'drafts' } })
    assert.equal(r.status, 200, r.text)
    return r.json.result
  }
  const dry = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/copy`, { body: { to: 'copied', dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.ok(dry.json.wouldCopy.restricted >= 1, 'the dry run says how many keep their people')
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets/production/copy`, { body: { to: 'copied' } })).status, 201)
  assert.deepEqual(await qIn('copied', '*[_id in ["team", "pay"]]._id', bob), [])
  assert.equal((await h.call('GET', `${P}/access/copied/team`, bob)).status, 404)
  assert.deepEqual((await qIn('copied', '*[_id in ["team", "pay"]]._id | order(@ asc)', carol)), ['pay', 'team'])
  // A promotion of the page below alone: it keeps the people it inherits, though its parent stays behind.
  const pd = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/promote`, { body: { to: 'promoted', ids: ['pay'], createTarget: true, dryRun: true } })
  assert.equal(pd.status, 200, pd.text)
  assert.equal(pd.json.restricted, 1)
  const pr = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/promote`, { body: { to: 'promoted', ids: ['pay'], createTarget: true } })
  assert.equal(pr.status, 200, pr.text)
  assert.deepEqual(await qIn('promoted', '*[_id == "pay"]._id', bob), [])
  assert.deepEqual(await qIn('promoted', '*[_id == "pay"]._id', carol), ['pay'])
  // A whole promotion into an existing dataset.
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets/production/promote`, { body: { to: 'copied' } })).status, 200)
  assert.deepEqual(await qIn('copied', '*[_id in ["team", "pay"]]._id', bob), [])
})

test('S1: form submissions cannot be restricted (Submissions read them by form)', async () => {
  assert.equal((await act(create('lead', 'lead-1', { email: 'a@b.test' }))).status, 200)
  const r = await share('lead-1', { restricted: true })
  assert.equal(r.status, 422, r.text)
  assert.equal(r.json.error.code, 'sharing_not_available')
})

test('S2: Structure badges and dynamic sources count and name only what the reader may open', async () => {
  const structure = { items: [
    { kind: 'type', type: 'doc', badge: 'count' },
    { kind: 'type', type: 'post', badge: { query: 'count(*[_type == "doc" && title match "SECRET*"])' } },
    { kind: 'dynamic', id: 'titles', title: 'By title', source: { distinct: { type: 'doc', field: 'title' } }, child: { kind: 'type', type: 'doc', filter: 'title == $value' } },
  ] }
  // In process, with the structure as a preview (the same resolver as GET …/structure/<dataset>/resolve).
  const project = h.app.project(h.pid)
  const ds = h.app.dataset(project)
  const as = (id: string) => ({ project, ds, access: h.app.identity.access({ kind: 'user', user: h.app.admin.userById(id)! }, h.pid) })
  const resolve = (path: string[], id: string) => structureService(h.app).resolve(as(id), path, { structure } as never)
  const badges = (id: string) => Object.fromEntries((resolve([], id).panes[0] as any).items.map((i: any) => [i.id, i.badge?.count]))
  // Carol first, so a value cached for her would reach Bob.
  const c = badges(carolId), b = badges(bobId)
  assert.ok(c.post > 0, 'the invited reader counts the restricted pages')
  assert.equal(b.post, 0, 'the reader without access counts none')
  assert.ok(b.doc < c.doc)
  assert.match(JSON.stringify(resolve(['titles'], carolId)), SECRET)
  assert.equal(JSON.stringify(resolve(['titles'], bobId)).match(SECRET), null)
})

test('S3: a preview link to a restricted document: 403 below full access, and never a link that opens it', async () => {
  const r = await h.call('POST', `/v1/projects/${h.pid}/preview-links`, { ...carol, body: { document: 'team', expiresInDays: 1 } })
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'sharing_forbidden')
  // Full access does not make one either: a link reads as nobody, and nobody outside the list opens the page.
  const full = await h.call('POST', `/v1/projects/${h.pid}/preview-links`, { ...alice, body: { document: 'team', expiresInDays: 1 } })
  assert.equal(full.status, 400, full.text)
  assert.equal(full.json.error.code, 'invalid_preview_link')
})
