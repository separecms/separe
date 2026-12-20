// TES-743, TES-749: the boundaries between the clients (organizations) of one server, from a tester who played an
// agency hosting several clients. Each test reproduces a finding: F1 (other clients' people and tokens in the activity
// log), F2 (slug probing), F3 (project and dataset probing), F4 (members' account details), F7 (deleting another
// project's token id), F8 (hidden document ids through writes) and the wording of F10 and F11.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call } = h
const PW = 'member-password-1'
const pwHash = await hashPassword(PW)
const person = (email: string, name = email.split('@')[0]) => app.admin.createUser({ email, name, passwordHash: pwHash, status: 'active' })
const as = (s: { cookie: string; csrf: string }) => ({ cookie: s.cookie, csrf: s.csrf })

// Client A: the harness project (its organization), a private dataset, a member with a low role.
const PA = h.pid
const A = app.admin.project(PA)!.organizationId!
void A
assert.equal((await call('POST', `/v1/projects/${PA}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status, 201)
assert.equal((await call('POST', `/v1/projects/${PA}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'contract', type: 'document', fields: [{ name: 'title', type: 'string' }] },
] } } })).status, 200)
const viewer = await h.member('carol@client-a.test', 'viewer')
const aToken = await h.token(['content:read', 'content:write'], { label: 'Alpha website' })

// Client B: its own organization, administrator, member, project and tokens.
const B = (await call('POST', '/v1/organizations', { body: { name: 'Client Bravo', slug: 'client-bravo' } })).json.organization.id as string
person('badmin@client-b.test', 'Bravo Admin')
await call('POST', `/v1/organizations/${B}/members`, { body: { currentPassword: 'owner-password-1', email: 'badmin@client-b.test', role: 'administrator' } })
const bAdmin = await h.login('badmin@client-b.test', PW)
const PB = (await call('POST', `/v1/organizations/${B}/projects`, { ...as(bAdmin), body: { name: 'Bravo site' } })).json.project.id as string
person('bob@client-b.test', 'Bob Bravo')
await call('POST', `/v1/projects/${PB}/members`, { ...as(bAdmin), body: { email: 'bob@client-b.test', role: 'editor' } })
const bob = await h.login('bob@client-b.test', PW)
const bToken = (await call('POST', `/v1/projects/${PB}/tokens`, { ...as(bAdmin), body: { currentPassword: PW, label: 'Bravo secret site token', role: 'editor' } })).json
const bOrgToken = (await call('POST', `/v1/organizations/${B}/tokens`, { ...as(bAdmin), body: { currentPassword: PW, label: 'Bravo org robot', role: 'administrator' } })).json

/** A project id nobody has. */
const NOPE = 'zzzzzzzz'
/** The body of an error without the parts that name the id asked for. */
const shape = (r: { status: number; json: any }, id: string, other: string) => ({ status: r.status, body: JSON.stringify(r.json).split(id).join('<id>').split(other).join('<id>') })

// ---------------------------------------------------------------------------------------------------------------- F3

test('F3: a project of another organization answers like an unknown one (sessions, project and organization tokens)', async () => {
  const callers = [{ label: 'bob', o: as(bob) }, { label: 'badmin', o: as(bAdmin) }, { label: 'B project token', o: { token: bToken.secret } }, { label: 'B organization token', o: { token: bOrgToken.secret } }]
  const routes = ['', '/members', '/tokens', '/roles', '/activity', '/schema', '/datasets', '/invitations', '/sites']
  for (const { label, o } of callers) {
    for (const r of routes) {
      const real = await call('GET', `/v1/projects/${PA}${r}`, o)
      const unknown = await call('GET', `/v1/projects/${NOPE}${r}`, o)
      assert.equal(real.status, 404, `${label} GET /v1/projects/<A>${r}: ${real.status} ${real.text}`)
      assert.deepEqual(shape(real, PA, NOPE), shape(unknown, NOPE, PA), `${label} ${r}`)
    }
    // Writes too: nothing about roles, owners or drafts of a project the caller is not in.
    const write = await call('POST', `/v1/projects/${PA}/members`, { ...o, body: { email: 'x@y.test', role: 'viewer' } })
    const writeUnknown = await call('POST', `/v1/projects/${NOPE}/members`, { ...o, body: { email: 'x@y.test', role: 'viewer' } })
    assert.deepEqual(shape(write, PA, NOPE), shape(writeUnknown, NOPE, PA), `${label} POST members`)
  }
})

test('F3: members with a low role keep the precise answer and its hint', async () => {
  const r = await call('GET', `/v1/projects/${PA}/tokens`, as(viewer))
  assert.equal(r.status, 403)
  assert.equal(r.json.error.details.required, 'admin')
})

test('F3: the delivery API of a public project: anonymous callers read the public dataset, private datasets answer like missing ones', async () => {
  const anonymous = { anonymous: true }
  const priv = await call('GET', `/p/${PA}/v1/data/query/staging?query=*[]`, anonymous)
  const missing = await call('GET', `/p/${PA}/v1/data/query/nosuchds?query=*[]`, anonymous)
  assert.equal(priv.status, 404, priv.text)
  assert.deepEqual(shape(priv, 'staging', 'nosuchds'), shape(missing, 'nosuchds', 'staging'))
  const doc = await call('GET', `/p/${PA}/v1/data/doc/staging/x`, anonymous)
  assert.deepEqual(shape(doc, 'staging', 'nosuchds'), shape(missing, 'nosuchds', 'staging'))
  assert.equal((await call('GET', `/p/${PA}/v1/data/query/production?query=count(*)`, anonymous)).status, 200)
  // A write without a credential: sign in (the route's 401), nothing about the project.
  assert.equal((await call('POST', `/p/${PA}/v1/data/mutate/production`, { ...anonymous, body: { mutations: [{ create: { _type: 'post', title: 'x' } }] } })).status, 401)
  // A member of the project keeps the dataset's real answer.
  const m = await call('GET', `/p/${PA}/v1/data/query/staging?query=*[]&perspective=drafts`, as(viewer))
  assert.equal(m.status, 200, m.text)
})

test('TES-902: people and tokens outside a public project get the answer of an unknown project on its delivery API', async () => {
  // Client A's organization with a person who is in another of its projects, not in PA: outside PA too.
  const sibling = (await call('POST', `/v1/organizations/${A}/projects`, { body: { name: 'Alpha sibling' } })).json.project.id as string
  person('sib@client-a.test', 'Sibling Member')
  assert.equal((await call('POST', `/v1/projects/${sibling}/members`, { body: { email: 'sib@client-a.test', role: 'editor' } })).status, 201)
  const sib = await h.login('sib@client-a.test', PW)
  const outsiders = [{ label: 'bob', o: as(bob) }, { label: 'B project token', o: { token: bToken.secret } }, { label: 'B organization token', o: { token: bOrgToken.secret } }, { label: 'same organization, other project', o: as(sib) }]
  const requests: { method: string; path: string; body?: unknown }[] = [
    { method: 'GET', path: '/v1/data/query/staging?query=*[]' },
    { method: 'GET', path: '/v1/data/query/nosuchds?query=*[]' },
    { method: 'GET', path: '/v1/data/doc/staging/x' },
    { method: 'GET', path: '/v1/data/query/production?query=*[]&perspective=drafts' },
    { method: 'GET', path: '/v1/assets/production' },
    { method: 'GET', path: '/v1/forms/production/submissions' }, // the shape of a form intake path, but a read
    { method: 'POST', path: '/v1/data/mutate/production', body: { mutations: [{ create: { _type: 'post', title: 'x' } }] } },
    { method: 'POST', path: '/v1/data/upsert/production', body: { _type: 'post', _id: 'x', title: 'x' } },
  ]
  for (const { label, o } of outsiders) {
    for (const r of requests) {
      const real = await call(r.method, `/p/${PA}${r.path}`, { ...o, body: r.body })
      const unknown = await call(r.method, `/p/${NOPE}${r.path}`, { ...o, body: r.body })
      assert.equal(real.status, 404, `${label} ${r.method} /p/<A>${r.path}: ${real.text}`)
      assert.equal(real.json.error.code, 'not_found')
      assert.deepEqual(shape(real, PA, NOPE), shape(unknown, NOPE, PA), `${label} ${r.method} ${r.path}`)
      assert.doesNotMatch(real.text, /draft|content:publish|role|permission|Type post/i)
    }
    // The management API answers the same, and the published content of the public dataset stays readable (by design).
    const project = await call('GET', `/v1/projects/${PA}`, o)
    assert.deepEqual(shape(project, PA, NOPE), shape(await call('GET', `/v1/projects/${NOPE}`, o), NOPE, PA), label)
    assert.equal((await call('GET', `/p/${PA}/v1/data/query/production?query=count(*)`, o)).status, 200, label)
  }
  // Insiders keep the precise refusal: a member with too low a role, and the project's own read token.
  const lowRole = await call('POST', `/p/${PA}/v1/data/mutate/production`, { ...as(viewer), body: { mutations: [{ create: { _type: 'post', title: 'x' } }] } })
  assert.deepEqual([lowRole.status, lowRole.json.error.code], [403, 'forbidden'], lowRole.text)
  const reader = await h.token(['content:read'], { label: 'Alpha reader' })
  const tokenWrite = await call('POST', `/p/${PA}/v1/data/mutate/production`, { token: reader, body: { mutations: [{ create: { _type: 'post', title: 'x' } }] } })
  assert.deepEqual([tokenWrite.status, tokenWrite.json.error.code], [403, 'forbidden'], tokenWrite.text)
  assert.equal((await call('GET', `/v1/projects/${PA}/tokens`, as(sib))).status, 404, 'the management API: the sibling project\'s member is outside')
})

test('F3: a project without a public dataset is invisible to outsiders, on every route', async () => {
  // Client B's project: make its only dataset private.
  assert.equal((await call('PATCH', `/v1/projects/${PB}/datasets/production`, { ...as(bAdmin), body: { visibility: 'private' } })).status, 200)
  try {
    for (const o of [{ anonymous: true }, as(viewer), { token: aToken }]) {
      for (const path of ['/v1/data/query/production?query=*[]', '/v1/data/query/nosuchds?query=*[]', '/v1/data/doc/production/x', '/v1/assets/production', '/v1/search/production?q=x']) {
        const real = await call('GET', `/p/${PB}${path}`, o)
        const unknown = await call('GET', `/p/${NOPE}${path}`, o)
        assert.deepEqual(shape(real, PB, NOPE), shape(unknown, NOPE, PB), `GET /p/<B>${path}`)
      }
      const real = await call('GET', `/v1/projects/${PB}`, o)
      const unknown = await call('GET', `/v1/projects/${NOPE}`, o)
      assert.deepEqual(shape(real, PB, NOPE), shape(unknown, NOPE, PB))
    }
  } finally {
    await call('PATCH', `/v1/projects/${PB}/datasets/production`, { ...as(bAdmin), body: { visibility: 'public' } })
  }
})

test('F10: a valid project token on instance routes gets 403, anonymous callers 401', async () => {
  for (const path of ['/v1/instance/users', '/v1/instance/activity', '/v1/instance/invitations']) {
    assert.equal((await call('GET', path, { token: aToken })).status, 403, path)
    assert.equal((await call('GET', path, { token: bOrgToken.secret })).status, 403, path)
    assert.equal((await call('GET', path, { anonymous: true })).status, 401, path)
  }
})

// ---------------------------------------------------------------------------------------------------------------- F1

const settle = async () => { await new Promise((ok) => setTimeout(ok, 30)); (app.admin.db as unknown as { flush?: () => void }).flush?.() }

test('F1: a refused write of another organization\'s people and tokens is in the project\'s log without their identity', async () => {
  const write = (o: Record<string, unknown>, ua = 'probe-agent/1.0') => call('POST', `/p/${PA}/v1/data/mutate/production`, { ...o, headers: { 'user-agent': ua }, body: { mutations: [{ create: { _type: 'post', title: 'x' } }] } })
  // TES-902: the outsiders are answered as for an unknown project (404); the refusal is recorded all the same.
  assert.equal((await write(as(bob))).status, 404)
  assert.equal((await write({ token: bToken.secret })).status, 404)
  assert.equal((await write({ token: bOrgToken.secret })).status, 404)
  // A member of the project with too low a role stays named (an insider).
  const lowRole = await write(as(viewer), 'member-browser/1.0')
  assert.equal(lowRole.status, 403)
  await settle()
  const identity = ['Bob Bravo', 'bob@client-b.test', 'Bravo Admin', 'badmin@client-b.test', 'Bravo secret site token', 'Bravo org robot', bToken.token.id, bOrgToken.token.id, 'probe-agent',
    app.admin.listUsers().find((u) => u.email === 'bob@client-b.test')!.id]
  const leaks = (text: string) => identity.filter((s) => text.includes(s))
  const reads = [
    `/v1/projects/${PA}/activity?pageSize=500`, `/v1/projects/${PA}/activity?action=request.denied`, `/v1/projects/${PA}/activity/facets?facets=actor,ip,client`,
    `/v1/projects/${PA}/activity/export?format=json`, `/v1/projects/${PA}/activity/export?format=csv`, `/v1/projects/${PA}/activity?q=Bravo`,
    `/v1/organizations/${A}/activity?pageSize=500`, `/v1/organizations/${A}/activity/export?format=json`,
  ]
  for (const path of reads) {
    const r = await call('GET', path)
    assert.ok(r.status < 300, `${path}: ${r.status} ${r.text}`)
    assert.deepEqual(leaks(r.text), [], `${path}: ${leaks(r.text).length ? JSON.stringify((r.json.events ?? []).filter((e: any) => leaks(JSON.stringify(e)).length)) : ''}`)
  }
  const project = (await call('GET', `/v1/projects/${PA}/activity?action=request.denied&pageSize=50`)).json.events as any[]
  const outside = project.filter((e) => e.details?.outside)
  assert.ok(outside.length >= 3, JSON.stringify(project))
  assert.deepEqual(new Set(outside.map((e) => e.actor.label)), new Set(['Someone outside this organization', 'A token from outside this organization']))
  assert.ok(outside.every((e) => e.actor.id === null && e.ip === null && e.userAgent === null))
  for (const e of outside) assert.equal((await call('GET', `/v1/projects/${PA}/activity/${e.id}`)).json.event?.actor?.id ?? null, null)
  assert.ok(project.some((e) => e.actor.label === 'carol@client-a.test'), 'the member stays named')
  // The instance log (the instance admin) keeps the full identity, outside any project or organization.
  const instance = (await call('GET', '/v1/instance/activity?action=request.denied&pageSize=100')).json.events as any[]
  const full = instance.filter((e) => e.projectId === null && e.details?.project === PA)
  // (and Bravo's administrator: the refused POST …/members of F3, a management write answered as for an unknown project)
  assert.deepEqual(new Set(full.map((e) => e.actor.label)), new Set(['Bob Bravo', 'Bravo secret site token', 'Bravo org robot', 'Bravo Admin']))
  // Client B's own log does not hold the attempt either.
  const bLog = await call('GET', `/v1/organizations/${B}/activity?action=request.denied&pageSize=100`, as(bAdmin))
  assert.equal(bLog.status, 200)
  assert.ok(!bLog.text.includes(PA))
})

// ---------------------------------------------------------------------------------------------------------------- F7

test('F7: deleting a token or CORS origin id that is not the project\'s answers 404 and records nothing', async () => {
  const before = (await call('GET', `/v1/projects/${PB}/activity?action=token.deleted`, as(bAdmin))).json.total
  const aTokenId = (await call('GET', `/v1/projects/${PA}/tokens`)).json.tokens.find((t: any) => t.label === 'Alpha website').id
  const r = await call('DELETE', `/v1/projects/${PB}/tokens/${aTokenId}`, as(bAdmin))
  assert.equal(r.status, 404, r.text)
  assert.equal((await call('DELETE', `/v1/projects/${PB}/tokens/tok_doesnotexist`, as(bAdmin))).status, 404)
  assert.equal((await call('GET', '/v1/auth/me', { token: aToken })).status, 200, 'A\'s token still works')
  await settle()
  assert.equal((await call('GET', `/v1/projects/${PB}/activity?action=token.deleted`, as(bAdmin))).json.total, before)
  // CORS origins: the same.
  assert.equal((await call('POST', `/v1/projects/${PA}/cors`, { body: { origin: 'https://alpha.test' } })).status, 201)
  const aCors = (await call('GET', `/v1/projects/${PA}/cors`)).json.origins[0].id
  assert.equal((await call('DELETE', `/v1/projects/${PB}/cors/${aCors}`, as(bAdmin))).status, 404)
  assert.equal((await call('GET', `/v1/projects/${PA}/cors`)).json.origins.length, 1)
  // The project's own token is deleted as before.
  const own = (await call('GET', `/v1/projects/${PB}/tokens`, as(bAdmin))).json.tokens.find((t: any) => t.label === 'Bravo secret site token').id
  assert.equal((await call('DELETE', `/v1/projects/${PB}/tokens/${own}`, as(bAdmin))).status, 200)
})

// ---------------------------------------------------------------------------------------------------------------- F8

test('F8: a write to the id of a document hidden by a type scope does not say that the id exists', async () => {
  const role = await call('POST', `/v1/projects/${PA}/roles`, { body: { name: 'Post editor', permissions: ['content:read', 'content:write'], types: { read: ['post'], write: ['post'] } } })
  assert.equal(role.status, 201, role.text)
  const alice = await h.member('alice@client-a.test', role.json.role.id)
  const mutate = (mutations: unknown[], o: Record<string, unknown> = as(alice)) => call('POST', `/p/${PA}/v1/data/mutate/production`, { ...o, body: { mutations } })
  assert.equal((await mutate([{ createOrReplace: { _id: 'contract-1', _type: 'contract', title: 'Secret terms' } }], {})).status, 200)
  for (const m of [{ createOrReplace: { _id: 'contract-1', _type: 'post', title: 'x' } }, { createIfNotExists: { _id: 'contract-1', _type: 'post', title: 'x' } },
    { create: { _id: 'contract-1', _type: 'post', title: 'x' } }, { createOrReplace: { _id: 'drafts.contract-1', _type: 'post', title: 'x' } }]) {
    const r = await mutate([m])
    assert.equal(r.status, 403, `${JSON.stringify(m)}: ${r.text}`)
    assert.equal(r.json.error.code, 'forbidden')
    assert.doesNotMatch(r.text, /exist|"contract"|none/)
  }
  // A free id is written; the hidden document is unchanged.
  assert.equal((await mutate([{ createOrReplace: { _id: 'drafts.post-free', _type: 'post', title: 'Mine' } }])).status, 200)
  const doc = (await call('GET', `/p/${PA}/v1/data/doc/production/contract-1`)).json.documents[0]
  assert.equal(doc.title, 'Secret terms')
  assert.equal(doc._type, 'contract')
})

// ---------------------------------------------------------------------------------------------------------------- F4

test('F4: a member without admin gets names and roles of the others, not their account details', async () => {
  const ACCOUNT = ['status', 'isInstanceAdmin', 'twoFactor', 'createdAt', 'lastLoginAt', 'emailVerifiedAt']
  const owner = app.admin.userByEmail('owner@sec.test')!
  const list = await call('GET', `/v1/projects/${PA}/members`, as(viewer))
  assert.equal(list.status, 200, list.text)
  const row = list.json.members.find((m: any) => m.id === owner.id)
  assert.ok(row, 'the owner is listed')
  for (const k of ACCOUNT) assert.equal(k in row, false, `${k} is not for a viewer`)
  assert.deepEqual([row.role, typeof row.name, 'email' in row], ['owner', 'string', false], 'TES-865: a viewer keeps names and roles (pickers, assignees), not emails')
  assert.equal(typeof list.json.members.find((m: any) => m.email !== undefined)?.email, 'string', 'the viewer\'s own email')
  // The member page and both export formats follow the same rule.
  const one = await call('GET', `/v1/projects/${PA}/members/${owner.id}`, as(viewer))
  assert.equal(one.status, 200, one.text)
  for (const k of ACCOUNT) assert.equal(k in one.json.member, false, `${k} on the member page`)
  const json = await call('GET', `/v1/projects/${PA}/members/export?format=json`, as(viewer))
  for (const k of ACCOUNT) assert.equal(k in json.json.members.find((m: any) => m.id === owner.id), false, `${k} in the JSON export`)
  const csv = await call('GET', `/v1/projects/${PA}/members/export?format=csv`, as(viewer))
  const header = csv.text.replace(/^﻿/, '').split(/\r?\n/)[0]
  for (const k of ['status', 'lastSignIn', 'twoFactor']) assert.equal(header.split(',').includes(k), false, `${k} in the CSV export`)
  // Sorting by a hidden field does not order by it either: the sort keys are what the caller sees.
  assert.equal((await call('GET', `/v1/projects/${PA}/members?sort=email`, as(viewer))).status, 200)
  // An admin sees the accounts.
  const full = (await call('GET', `/v1/projects/${PA}/members`)).json.members.find((m: any) => m.id === owner.id)
  for (const k of ACCOUNT) assert.ok(k in full, `${k} for an admin`)
})

// ---------------------------------------------------------------------------------------------------------------- F2

test('F2: only the instance admin changes an organization slug, so a taken slug names no other organization', async () => {
  const O = `/v1/organizations/${B}`
  const aSlug = app.identity.orgs.get(A)!.slug
  // An administrator of B: the slug of another organization and a free one answer the same refusal (no slug_taken).
  const taken = await call('PATCH', O, { ...as(bAdmin), body: { slug: aSlug } })
  const free = await call('PATCH', O, { ...as(bAdmin), body: { slug: 'nobody-has-this-one' } })
  assert.equal(taken.status, 403)
  assert.deepEqual([taken.status, taken.json], [free.status, free.json])
  assert.equal(taken.json.error.details.required, 'instance:admin')
  assert.equal((await call('PATCH', O, { token: bOrgToken.secret, body: { slug: aSlug } })).status, 403)
  // The current slug may be sent with a rename (a form that saves every field); the name is theirs to change.
  const renamed = await call('PATCH', O, { ...as(bAdmin), body: { name: 'Client Bravo Ltd', slug: 'client-bravo' } })
  assert.equal(renamed.status, 200, renamed.text)
  assert.equal(renamed.json.organization.name, 'Client Bravo Ltd')
  // The instance admin, who lists every organization anyway, changes it and gets the suggestion when it is taken.
  assert.equal((await call('PATCH', O, { body: { slug: aSlug } })).json.error.code, 'slug_taken')
  assert.equal((await call('PATCH', O, { body: { slug: 'client-bravo-2' } })).json.organization.slug, 'client-bravo-2')
})

// ------------------------------------------------------------------------------------------------------- F11 wording

test('F11: a quota the request would pass says so, with a hint for that quota', async () => {
  const { quotaExceeded } = await import('../src/organizations/access.ts')
  const over = quotaExceeded('storageBytes', 60, 23, 409, 270)
  assert.equal(over.message, "This would pass the organization's storage quota: 23 of 60 bytes used, and this adds 270 bytes")
  assert.deepEqual(over.details, { quota: 'storageBytes', limit: 60, usage: 23, adding: 270 })
  assert.match(over.hint!, /^Delete files/)
  const full = quotaExceeded('projects', 2, 2)
  assert.equal(full.message, "The organization's project quota is used up (2 of 2)")
  assert.match(full.hint!, /^Archive or transfer a project/)
  assert.match(quotaExceeded('members', 3, 3).hint!, /^Remove a member/)
  assert.match(quotaExceeded('apiRequestsPerMonth', 10, 10, 429).hint!, /next month/)
  // Over HTTP: B's project quota, full.
  assert.equal((await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: { projects: 1 } } })).status, 200)
  const r = await call('POST', `/v1/organizations/${B}/projects`, { ...as(bAdmin), body: { name: 'One too many' } })
  assert.deepEqual([r.status, r.json.error.code, r.json.error.message], [409, 'quota_exceeded', "The organization's project quota is used up (1 of 1)"])
  assert.equal((await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: null } })).status, 200)
})

test('F10: a token of the project learns that transfers are not for agents, not that its project is missing', async () => {
  // TES-856: a transfer is Studio only; the token reaches its project, so it hears studio_only with the Studio address.
  const r = await call('POST', `/v1/projects/${PA}/transfer`, { token: aToken, body: { organizationId: B, dryRun: true } })
  assert.deepEqual([r.status, r.json.error.code], [403, 'studio_only'], r.text)
  assert.match(r.json.error.details.url, new RegExp(`/admin/p/${PA}/production/settings/data/transfer$`))
  // Another organization's token still learns nothing about this project.
  const other = await call('POST', `/v1/projects/${PA}/transfer`, { token: bOrgToken.secret, body: { organizationId: B, dryRun: true } })
  assert.equal(other.status, 404, other.text)
})

test('F11: organization_required does not tell a superadmin who belongs to no organization that they belong to several', async () => {
  app.admin.createUser({ email: 'root2@agency.test', name: 'Second admin', passwordHash: pwHash, status: 'active', isInstanceAdmin: true })
  const s = await h.login('root2@agency.test', PW)
  const r = await call('POST', '/v1/projects', { ...as(s), body: { name: 'Where does it go' } })
  assert.equal(r.json.error.code, 'organization_required', r.text)
  assert.equal(r.json.error.message, 'Name the organization: the server has several and you are a member of none')
})
