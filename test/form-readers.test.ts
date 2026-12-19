// TES-865: form submissions are visitors' personal data. Reading (and writing) the documents of a form type needs
// content:private-fields besides content:read: viewers, read tokens and custom roles without it read none, by any path
// (GROQ, documents by id, history, search, the activity log, the Trash, exports, backlinks, dataset counts, MCP, the
// Inbox routes). Contributors and up, and custom roles or tokens that grant it, read them. Other private types keep
// their rule (content:read is enough). The public intake is unchanged.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { readTarToMap } from '../src/dataops/tar.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
type Auth = { token?: string; cookie?: string; csrf?: string }
const owner: Auth = {}
const SECRET = 'VISITOR-PHONE-0915-555'
const HANDBOOK = 'HANDBOOK-ON-CALL-RULES'

const SCHEMA = { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'handbook', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }] },
  { name: 'contact', type: 'document', title: 'Contact requests', visibility: 'private', form: { enabled: true },
    fields: [{ name: 'name', type: 'string' }, { name: 'email', type: 'email' }, { name: 'message', type: 'text' }, { name: 'about', type: 'reference', to: [{ type: 'post' }] }] },
] }

const query = async (q: string, auth: Auth, perspective = 'raw') => {
  const r = await h.call('POST', `${P}/data/query/production`, { ...auth, body: { query: q, perspective } })
  assert.equal(r.status, 200, r.text)
  return r.json.result
}
const mcp = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { project: h.pid, ...args } } } })
  return { error: r.json.result?.isError as boolean, text: String(r.json.result?.content?.[0]?.text ?? JSON.stringify(r.json)), json: r.json }
}

/** Readers that must not see submissions, and readers that must. */
const deny: Record<string, Auth> = {}
const allow: Record<string, Auth> = {}

test('setup: a form with submissions, a private handbook, and the readers', async () => {
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(d.status, 200, d.text)
  const w = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'Hello' } },
    { actionType: 'sanity.action.document.publish', publishedId: 'p1' },
    { actionType: 'sanity.action.document.create', publishedId: 'hb1', attributes: { _type: 'handbook', title: 'On call', body: HANDBOOK } },
    { actionType: 'sanity.action.document.publish', publishedId: 'hb1' },
    // Project admins may add a submission by hand (TES-826); visitors send theirs through the form below.
    { actionType: 'sanity.action.document.create', publishedId: 'sub1', attributes: { _type: 'contact', name: 'Visitor', email: 'visitor@example.test', message: SECRET, about: { _type: 'reference', _ref: 'p1' } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'sub1' },
    { actionType: 'sanity.action.document.create', publishedId: 'sub2', attributes: { _type: 'contact', name: 'Gone', email: 'gone@example.test', message: `${SECRET}-trashed` } },
    { actionType: 'sanity.action.document.publish', publishedId: 'sub2' },
  ] } })
  assert.equal(w.status, 200, w.text)
  // The public intake is unchanged: an anonymous visitor submits.
  const sub = await h.call('POST', `${P}/forms/production/contact`, { anonymous: true, headers: { 'x-forwarded-for': '203.0.113.7' }, body: { name: 'Web', email: 'web@example.test', message: `${SECRET}-web` } })
  assert.equal(sub.status, 201, sub.text)
  const del = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: 'sub2' }] } })
  assert.equal(del.status, 200, del.text)

  const viewer = await h.member('viewer@forms.test', 'viewer')
  deny.viewer = { cookie: viewer.cookie, csrf: viewer.csrf }
  // A read token of the viewer role whose type scope names the form: the scope is not enough.
  deny.readToken = { token: await h.token(undefined as never, { role: 'viewer', types: { read: ['*', 'contact', 'handbook'] } }) }
  // A custom permission list with content:read and the whole type scope, but no content:private-fields.
  deny.scopedToken = { token: await h.token(['content:read', 'activity:read'], { types: { read: null, write: null } }) }
  const reader = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Reader', permissions: ['content:read'] } })
  assert.equal(reader.status, 201, reader.text)
  const r1 = await h.member('reader@forms.test', reader.json.role.id)
  deny.customRole = { cookie: r1.cookie, csrf: r1.csrf }

  const contributor = await h.member('contributor@forms.test', 'contributor')
  allow.contributor = { cookie: contributor.cookie, csrf: contributor.csrf }
  const pii = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Lead desk', permissions: ['content:read', 'content:private-fields'] } })
  assert.equal(pii.status, 201, pii.text)
  const r2 = await h.member('desk@forms.test', pii.json.role.id)
  allow.customRole = { cookie: r2.cookie, csrf: r2.csrf }
  allow.token = { token: await h.token(['content:read', 'content:private-fields', 'activity:read'], { types: { read: ['*', 'contact', 'handbook'] } }) }
  allow.owner = owner
})

test('GROQ: no form document by type, by id, count(), references() or a sub-query, in any perspective', async () => {
  for (const [who, auth] of Object.entries(deny)) {
    for (const perspective of ['raw', 'drafts', 'published']) {
      assert.deepEqual(await query('*[_type == "contact"]._id', auth, perspective), [], `${who} ${perspective}`)
      assert.equal(await query('*[_id == "sub1"][0]', auth, perspective), null, `${who} ${perspective}`)
      assert.equal(await query('count(*[_type == "contact"])', auth, perspective), 0, `${who} ${perspective}`)
    }
    assert.deepEqual(await query('*[_id == "p1"][0]{"refs": *[references(^._id)]._id}', auth), { refs: [] }, who)
    assert.deepEqual(await query('{"n": count(*[_type == "contact"]), "any": *[message match "VISITOR*"]._id}', auth), { n: 0, any: [] }, who)
    // Other private types keep their rule: content:read reads them.
    assert.equal(await query('*[_id == "hb1"][0].body', auth), HANDBOOK, who)
  }
  for (const [who, auth] of Object.entries(allow)) {
    assert.ok((await query('count(*[_type == "contact"])', auth)) >= 2, who)
    assert.equal(await query('*[_id == "sub1"][0].message', auth), SECRET, who)
    assert.deepEqual(await query('*[_id == "p1"][0]{"refs": *[references(^._id)]._id}', auth), { refs: ['sub1'] }, who)
  }
})

test('the query cache never hands one audience the other\'s result', async () => {
  const q = 'count(*[_type == "contact"])'
  assert.ok((await query(q, allow.contributor, 'published')) >= 2)
  assert.equal(await query(q, deny.viewer, 'published'), 0)
  assert.ok((await query(q, allow.contributor, 'published')) >= 2)
})

test('documents by id, history and backlinks', async () => {
  for (const [who, auth] of Object.entries(deny)) {
    const doc = await h.call('GET', `${P}/data/doc/production/sub1`, auth)
    assert.ok(!doc.text.includes(SECRET), `${who}: ${doc.text.slice(0, 200)}`)
    const hist = await h.call('GET', `${P}/data/history/production/documents/sub1`, auth)
    assert.equal(hist.status, 404, `${who}: ${hist.text.slice(0, 200)}`)
    const back = await h.call('GET', `${P}/data/backlinks/production/p1?perspective=drafts`, auth)
    assert.equal(back.status, 200, back.text)
    assert.ok(!back.text.includes('sub1'), `${who}: backlinks ${back.text.slice(0, 200)}`)
  }
  for (const [who, auth] of Object.entries(allow)) {
    assert.ok((await h.call('GET', `${P}/data/doc/production/sub1`, auth)).text.includes(SECRET), who)
    assert.equal((await h.call('GET', `${P}/data/history/production/documents/sub1`, auth)).status, 200, who)
    assert.ok((await h.call('GET', `${P}/data/backlinks/production/p1?perspective=drafts`, auth)).text.includes('sub1'), who)
  }
})

test('the Inbox: no forms listed, and 403 form_submissions_forbidden with a hint for the form\'s submissions', async () => {
  for (const [who, auth] of Object.entries(deny)) {
    const forms = await h.call('GET', `${P}/forms/production`, auth)
    assert.equal(forms.status, 200, forms.text)
    assert.deepEqual(forms.json.forms, [], who)
    const all = await h.call('GET', `${P}/forms/production/submissions?q=visitor`, auth)
    assert.ok(all.status !== 200 || all.json.total === 0, `${who}: ${all.text.slice(0, 200)}`)
    const list = await h.call('GET', `${P}/forms/production/contact/submissions`, auth)
    assert.equal(list.status, 403, `${who}: ${list.text}`)
    assert.equal(list.json.error.code, 'form_submissions_forbidden', who)
    assert.equal(list.json.error.details.required, 'content:private-fields')
    assert.match(list.json.error.hint, /content:private-fields/)
    const form = await h.call('GET', `/v1/projects/${h.pid}/forms/contact`, auth)
    assert.equal(form.status, 403, `${who}: ${form.text}`)
  }
  for (const [who, auth] of Object.entries(allow)) {
    const forms = await h.call('GET', `${P}/forms/production`, auth)
    assert.deepEqual(forms.json.forms.map((f: { type: string }) => f.type), ['contact'], who)
    const list = await h.call('GET', `${P}/forms/production/contact/submissions`, auth)
    assert.equal(list.status, 200, `${who}: ${list.text}`)
    assert.ok(list.json.total >= 2, who)
  }
  // Callers without content:read keep getting "not found" (the type is not theirs to know).
  assert.equal((await h.call('GET', `${P}/forms/production/contact/submissions`, { anonymous: true })).status, 401)
})

test('search, dataset counts, the Trash and the activity log leave submissions out', async () => {
  for (const [who, auth] of Object.entries(deny)) {
    // Form types are not indexed at all (src/search/extract.ts isIndexedType); this guards the rule if that changes.
    const s = await h.call('GET', `${P}/search/production?q=${encodeURIComponent('Visitor')}&perspective=drafts`, auth)
    assert.equal(s.status, 200, `${who}: ${s.text}`)
    assert.ok(!s.text.includes('sub1') && !s.text.includes(SECRET), `${who}: search ${s.text.slice(0, 300)}`)
    const detail = await h.call('GET', `/v1/projects/${h.pid}/datasets/production`, auth)
    assert.equal(detail.status, 200, detail.text)
    assert.ok(!detail.json.documents.types.some((t: { type: string }) => t.type === 'contact'), `${who}: dataset counts`)
    const trash = await h.call('GET', `${P}/trash/production`, auth)
    assert.equal(trash.status, 200, trash.text)
    assert.ok(!trash.text.includes('sub2'), `${who}: Trash ${trash.text.slice(0, 300)}`)
    assert.notEqual((await h.call('GET', `${P}/trash/production/sub2`, auth)).status, 200, `${who}: a Trash entry`)
  }
  const detail = await h.call('GET', `/v1/projects/${h.pid}/datasets/production`, allow.contributor)
  assert.ok(detail.json.documents.types.some((t: { type: string }) => t.type === 'contact'), 'contributor: dataset counts')
  // Deleted submissions never reach the Trash (their deletes are erasures), so the Trash check above is a guard only.
  // The activity log (activity:read): the same token with and without content:private-fields.
  const events = async (auth: Auth) => JSON.stringify((await h.call('GET', `/v1/projects/${h.pid}/activity?pageSize=200`, auth)).json)
  const hidden = await events(deny.scopedToken)
  assert.ok(hidden.includes('p1'), 'the log reads other documents')
  assert.ok(!hidden.includes('"sub1"') && !hidden.includes('"sub2"'), `activity without the permission: ${hidden.slice(0, 300)}`)
  assert.ok((await events(allow.token)).includes('sub1'), 'activity with the permission')
})

test('exports carry submissions only for exporters who read them', async () => {
  const exported = async (token: string) => {
    const res = await h.http.request(`http://cms.test/v1/projects/${h.pid}/export?dataset=production&assets=false`, { headers: { authorization: `Bearer ${token}` } })
    assert.equal(res.status, 200)
    const files = await readTarToMap((async function* () { yield new Uint8Array(await res.arrayBuffer()) })())
    return files.get('data.ndjson')!.toString()
  }
  const out = await exported(deny.scopedToken.token!)
  assert.ok(out.includes('Hello') && !out.includes(SECRET), 'without content:private-fields')
  assert.ok((await exported(allow.token.token!)).includes(SECRET), 'with content:private-fields')
})

test('writes: a writer without content:private-fields gets 403 form_submissions_forbidden', async () => {
  const writer = await h.token(['content:read', 'content:write', 'content:publish'], { types: { read: null, write: null } })
  // A submission it cannot read does not exist for it (as for every read path); a new one is refused by name.
  const r = await h.call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ patch: { id: 'sub1', set: { message: 'overwritten' } } }] } })
  assert.equal(r.status, 404, r.text)
  const c = await h.call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ createOrReplace: { _id: 'sub9', _type: 'contact', name: 'Fake' } }] } })
  assert.equal(c.status, 403, c.text)
  assert.equal(c.json.error.code, 'form_submissions_forbidden')
  assert.match(c.json.error.hint, /content:private-fields/)
  assert.equal(h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production')).get('sub1')!.message, SECRET, 'unchanged')
  // Its other writes work.
  const ok = await h.call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ patch: { id: 'p1', set: { title: 'Hello again' } } }] } })
  assert.equal(ok.status, 200, ok.text)
  // The Inbox triage too.
  const triage = await h.call('PATCH', `${P}/forms/production/contact/submissions`, { token: writer, body: { ids: ['sub1'], status: 'resolved' } })
  assert.equal(triage.status, 403, triage.text)
  assert.equal(triage.json.error.code, 'form_submissions_forbidden')
  // With the permission it may.
  const granted = await h.token(['content:read', 'content:write', 'content:publish', 'content:private-fields'], { types: { read: null, write: null } })
  const g = await h.call('POST', `${P}/data/mutate/production`, { token: granted, body: { mutations: [{ patch: { id: 'sub1', set: { name: 'Visitor (called back)' } } }] } })
  assert.equal(g.status, 200, g.text)
})

test('MCP: no forms tools, empty queries and a hint that names content:private-fields', async () => {
  const t = deny.readToken.token!
  const list = await h.call('POST', '/mcp?toolsets=all', { token: t, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  const names = list.json.result.tools.map((x: { name: string }) => x.name)
  assert.ok(!names.includes('list_submissions'), 'list_submissions is not offered')
  const held = await mcp(t, 'list_submissions', { type: 'contact' })
  assert.ok(held.text.includes('content:private-fields'), held.text)
  const q = await mcp(t, 'query', { query: 'count(*[_type == "contact"])', perspective: 'raw' })
  assert.equal(q.error, false, q.text)
  assert.match(q.text, /"result":\s*0/)
  const ctx = await mcp(t, 'get_project_context')
  assert.equal(ctx.error, false, ctx.text)
  const pc = JSON.parse(ctx.text).privateContent
  assert.ok(pc.readable.includes('handbook') && pc.notGranted.includes('contact'), JSON.stringify(pc))
  assert.deepEqual(pc.needsPrivateFields, ['contact'])
  // With the permission: the tool lists the submissions.
  const ok = await mcp(allow.token.token!, 'list_submissions', { type: 'contact' })
  assert.equal(ok.error, false, ok.text)
  assert.ok(ok.text.includes(SECRET))
})
