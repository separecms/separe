// TES-556: restricted documents. A document shared with chosen people: every read path gives a member who is not
// invited nothing (no document, title, count, search hit, reference title, history, activity, Trash item), an invited
// member exactly their level, and project admins everything. Part 1: the model and the API (share, levels, who may
// change it, the private invariant, page trees). Part 2: the read paths, one test each.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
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
  { name: 'doc', type: 'document', tree: {}, perDocumentVisibility: true, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'body', type: 'text' }, { name: 'see', type: 'reference', to: [{ type: 'doc' }], weak: true }] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'see', type: 'reference', to: [{ type: 'doc' }], weak: true }] },
] }

let alice: Auth, bob: Auth, carol: Auth, admin2: Auth
let aliceId = '', bobId = '', carolId = '', danId = ''
let readToken = '', aliceAgent = '', bobAgent = '', carolAgent = ''

test('setup: a page tree, a public type, members with roles', async () => {
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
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
