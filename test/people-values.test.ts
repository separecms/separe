// TES-476: person values for agents. read_page, query_view and the rows route add `people` (user id → name, avatar,
// former) next to the stored ids, as the caller may see people under the profile rules of 0.62:
//  - people in the project (Studio sessions) see the names members see; "Former member" for an account that is gone or
//    a person who left the project;
//  - a project token is a public viewer: a display name and avatar only from a public profile with public fields, never
//    the account name, and otherwise "Member" for every id, so person values tell it nothing about who is a member.
// Never an email. GROQ keeps the stored ids.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { readPage } from '../src/ai/knowledge.ts'

const h = await securityHarness()
const { call, http, pid, app } = h
after(() => h.cleanup())
const V = `/v1/projects/${pid}`
const ROWS = `${V}/datasets/production/views/default.handbook.table/rows`

const HANDBOOK = {
  name: 'handbook', type: 'document', title: 'Handbook page',
  editor: { mode: 'document', properties: ['owner', 'reviewers', 'approver', 'note'] },
  fields: [
    { name: 'title', type: 'string' },
    { name: 'owner', type: 'user', title: 'Owner' },
    { name: 'reviewers', type: 'user', title: 'Reviewers', options: { multiple: true } },
    { name: 'team', type: 'object', title: 'Team', fields: [{ name: 'lead', type: 'user', title: 'Lead' }] },
    { name: 'approver', type: 'user', title: 'Approver' },
    // A text field that happens to hold a user id is text, not a person.
    { name: 'note', type: 'string', title: 'Note' },
  ],
}

let rpcId = 0
const mcp = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await http.request('http://cms.test/mcp?toolsets=all', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }) })
  const j = await r.json() as any
  if (j.error) return { ok: false, data: j.error, text: JSON.stringify(j.error) }
  const text = j.result.content[0].text as string
  return { ok: !j.result.isError, data: JSON.parse(text), text }
}
const ref = (id: string) => ({ _type: 'userRef', id })
const as = (m: { cookie: string; csrf: string }) => ({ cookie: m.cookie, csrf: m.csrf })
const png = async () => new Uint8Array(await sharp({ create: { width: 90, height: 60, channels: 3, background: '#2B3FD8' } }).png().toBuffer())
const VIEW = { name: 'People', kind: 'table', columns: ['owner', 'reviewers', 'team', 'approver', 'note'] }

type Member = Awaited<ReturnType<typeof h.member>>
let ada: Member, unnamed: Member, leaver: Member, gone: Member, other: Member
let outsider = ''
let reader = '', writer = ''
const EMAILS = ['ada@people.test', 'unnamed@people.test', 'leaver@people.test', 'gone@people.test', 'other@people.test', 'outsider@people.test']
const noEmails = (text: string) => { for (const e of EMAILS) assert.ok(!text.includes(e), `no email in the answer (${e})`) }

before(async () => {
  setInstanceModules(app, onlyModules([]), { replace: true }) // the profiles module off first
  assert.equal((await call('POST', `${V}/schema/deploy`, { body: { schema: { types: [HANDBOOK, { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] }] } } })).status, 200)
  ada = await h.member('ada@people.test', 'editor')
  app.admin.updateUser(ada.user.id, { name: 'Ada Lovelace' })
  unnamed = await h.member('unnamed@people.test', 'viewer') // the harness names accounts by their email: never shown
  leaver = await h.member('leaver@people.test', 'viewer')
  app.admin.updateUser(leaver.user.id, { name: 'Lee Ver' })
  gone = await h.member('gone@people.test', 'viewer')
  other = await h.member('other@people.test', 'viewer')
  app.admin.updateUser(other.user.id, { name: 'Otto Text' })
  outsider = app.admin.createUser({ email: 'outsider@people.test', name: 'Outsider Person', passwordHash: 'x', status: 'active' }).id
  const r = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [
    { createOrReplace: { _id: 'hb-1', _type: 'handbook', title: 'Onboarding', owner: ref(ada.user.id), reviewers: [ref(unnamed.user.id), ref(leaver.user.id), ref(gone.user.id)],
      team: { lead: ref(other.user.id) },
      approver: ref(ada.user.id), note: outsider } },
  ] } })
  assert.equal(r.status, 200, r.text)
  // One leaves the project, one account is deleted.
  assert.ok((await call('DELETE', `${V}/members/${leaver.user.id}`)).status < 300)
  app.admin.deleteUser(gone.user.id)
  reader = await h.token(['content:read'])
  writer = await h.token(['content:read', 'content:write', 'content:publish'])
})

test('a member\'s Studio session: the names members see, nested values too, Former member; never an email', async () => {
  const r = await call('POST', ROWS, { ...as(other), body: { view: VIEW } })
  assert.equal(r.status, 200, r.text)
  const people = r.json.people
  assert.deepEqual(people[ada.user.id], { name: 'Ada Lovelace' })
  assert.deepEqual(people[unnamed.user.id], { name: 'Member' })
  assert.deepEqual(people[leaver.user.id], { name: 'Former member', former: true })
  assert.deepEqual(people[gone.user.id], { name: 'Former member', former: true })
  assert.deepEqual(people[other.user.id], { name: 'Otto Text' }, 'a person nested in an object')
  assert.equal(people[outsider], undefined, 'a text field is not a person')
  const row = r.json.rows.find((x: any) => x._id === 'hb-1')
  assert.deepEqual(row.values.owner, ref(ada.user.id), 'values stay as stored')
  assert.deepEqual(row.values.approver, ref(ada.user.id))
  noEmails(r.text)
  // read_page as the same person (the knowledge tools run with the caller's access).
  const page = readPage(app, app.identity.userAccess(pid, other.user)!, { id: 'hb-1', dataset: 'production' })
  assert.deepEqual(page.people, people)
  const props = Object.fromEntries(page.properties!.map((p) => [p.name, p]))
  assert.equal(props.owner.text, 'Ada Lovelace')
  assert.equal(props.reviewers.text, 'Member, Former member, Former member')
  assert.equal(props.approver.text, 'Ada Lovelace')
  assert.equal(props.note.text, outsider)
  assert.match(page.text, /Owner: Ada Lovelace/)
  noEmails(JSON.stringify(page))
})

test('a project token (profiles module off): one neutral label for every person, no former, no names', async () => {
  const r = await mcp(reader, 'get_document', { format: 'text',  id: 'hb-1', dataset: 'production' })
  assert.ok(r.ok, r.text)
  for (const u of [ada.user.id, unnamed.user.id, leaver.user.id, gone.user.id, other.user.id]) assert.deepEqual(r.data.people[u], { name: 'Member' }, u)
  assert.match(r.data.text, /Owner: Member/)
  for (const s of ['Ada Lovelace', 'Lee Ver', 'Otto Text', 'Former member']) assert.ok(!r.text.includes(s), s)
  noEmails(r.text)
  const q = await mcp(reader, 'query_view', { id: 'default.handbook.table', dataset: 'production', view: VIEW })
  assert.ok(q.ok, q.text)
  assert.deepEqual(q.data.people, r.data.people)
  // A view without people has no people key.
  const plain = await call('POST', ROWS, { token: reader, body: { view: { name: 'Titles', kind: 'table', columns: ['title'] } } })
  assert.equal(plain.status, 200, plain.text)
  assert.equal(plain.json.people, undefined)
})

test('the membership oracle: a token that writes ids of anyone learns nothing from people', async () => {
  const m = await call('POST', `/p/${pid}/v1/data/mutate/production`, { token: writer, body: { mutations: [
    { create: { _id: 'probe-1', _type: 'handbook', title: 'Member', owner: ref(ada.user.id) } },
    { create: { _id: 'probe-2', _type: 'handbook', title: 'Outsider', owner: ref(outsider) } },
    { create: { _id: 'probe-3', _type: 'handbook', title: 'Nobody', owner: ref('usr_doesnotexist') } },
  ] } })
  assert.equal(m.status, 200, m.text)
  const r = await call('POST', ROWS, { token: writer, body: { view: { name: 'x', kind: 'table', columns: ['owner'] } } })
  assert.equal(r.status, 200, r.text)
  const labels = [ada.user.id, outsider, 'usr_doesnotexist'].map((u) => JSON.stringify(r.json.people[u]))
  assert.deepEqual(new Set(labels), new Set([JSON.stringify({ name: 'Member' })]), labels.join(' '))
  assert.ok(!r.text.includes('Outsider Person'))
  // A project admin token sees as an admin (the profile rules give admins the members' view).
  const admin = await h.token(['admin'])
  const a = await call('POST', ROWS, { token: admin, body: { view: { name: 'x', kind: 'table', columns: ['owner'] } } })
  assert.deepEqual(a.json.people[ada.user.id], { name: 'Ada Lovelace' })
  assert.deepEqual(a.json.people[outsider], { name: 'Former member', former: true })
  await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: ['probe-1', 'probe-2', 'probe-3'].map((id) => ({ delete: { id: `drafts.${id}` } })) } })
})

test('a project token (profiles module on): a public profile\'s public display name and avatar, nothing else', async () => {
  setInstanceModules(app, onlyModules(['profiles']), { replace: true })
  const up = await call('PUT', '/v1/profiles/me/avatar', { ...as(ada), raw: await png(), headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 200, up.text)
  const vis = async (v: 'private' | 'members' | 'public') => assert.equal((await call('PATCH', '/v1/profiles/me', { ...as(ada), body: { displayName: 'Ada D', visibility: { avatar: v, displayName: v } } })).status, 200)
  const tokenSees = async () => (await call('POST', ROWS, { token: reader, body: { view: { name: 'x', kind: 'table', columns: ['owner'] } } })).json.people[ada.user.id]
  const sessionSees = async () => (await call('POST', ROWS, { ...as(other), body: { view: { name: 'x', kind: 'table', columns: ['owner'] } } })).json.people[ada.user.id]
  // The project profile is not public: the token gets the neutral label, whatever the fields say.
  for (const v of ['private', 'members', 'public'] as const) {
    await vis(v)
    assert.deepEqual(await tokenSees(), { name: 'Member' }, `fields ${v}, profile not public`)
  }
  // Public profile: only the fields that are public.
  assert.equal((await call('PATCH', `${V}/profiles/${ada.user.id}`, { body: { public: true } })).status, 200)
  await vis('private')
  assert.deepEqual(await tokenSees(), { name: 'Member' }, 'private fields')
  await vis('members')
  assert.deepEqual(await tokenSees(), { name: 'Member' }, 'members-only fields: no name, no avatar')
  await vis('public')
  const pub = await tokenSees()
  assert.equal(pub.name, 'Ada D')
  assert.match(pub.avatar, /\/v1\/profiles\/avatars\//)
  // Without a display name, the token never gets the account name.
  assert.equal((await call('PATCH', '/v1/profiles/me', { ...as(ada), body: { displayName: '' } })).status, 200)
  assert.equal((await tokenSees()).name, 'Member')
  // Members see what members see: the display name and avatar when members may see them, else the account name.
  await vis('members')
  const member = await sessionSees()
  assert.equal(member.name, 'Ada D')
  assert.match(member.avatar, /\/v1\/profiles\/avatars\//)
  await vis('private')
  assert.deepEqual(await sessionSees(), { name: 'Ada Lovelace' })
  setInstanceModules(app, onlyModules([]), { replace: true })
})

test('denials: no read access, no rows and no names; a type the caller cannot read names nobody', async () => {
  const writeOnly = await h.token(['content:create'], { types: { read: [], write: ['memo'] } })
  const denied = await call('POST', ROWS, { token: writeOnly, body: {} })
  assert.equal(denied.status, 403)
  noEmails(denied.text)
  assert.equal((await mcp(writeOnly, 'get_document', { format: 'text',  id: 'hb-1', dataset: 'production' })).ok, false)
  const anon = await call('POST', ROWS, { anonymous: true, body: {} })
  assert.ok(anon.status === 401 || anon.status === 403, `${anon.status}`)
  const scoped = await h.token(['content:read'], { types: { read: ['memo'] } })
  const rows = await call('POST', ROWS, { token: scoped, body: {} })
  assert.ok(rows.status === 403 || rows.status === 404 || (rows.status === 200 && rows.json.rows.length === 0 && rows.json.people === undefined), `${rows.status} ${rows.text.slice(0, 200)}`)
  const page = await mcp(scoped, 'get_document', { format: 'text',  id: 'hb-1', dataset: 'production' })
  assert.equal(page.ok, false)
})

test('GROQ keeps the stored ids', async () => {
  const q = await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent('*[_id == "hb-1"][0]{owner, reviewers}')}`, { token: reader })
  assert.equal(q.status, 200, q.text)
  assert.deepEqual(q.json.result.owner, ref(ada.user.id))
  assert.equal(q.json.result.reviewers.length, 3)
  noEmails(q.text)
})
