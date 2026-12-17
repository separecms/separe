// 0.18 (WS-O3): regression tests of the organization security audit (internal/security-audit-0.18.md). The generic
// route and tool walk is test/security-organizations-walk.test.ts; this file has one test per finding.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'
import { flushUsage, apiRequestsThisMonth } from '../src/organizations/usage.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call } = h
const PW = 'member-password-1'
const pwHash = await hashPassword(PW)
const person = async (email: string, extra: { isInstanceAdmin?: boolean } = {}) => {
  const user = app.admin.createUser({ email, name: email.split('@')[0], passwordHash: pwHash, status: 'active', ...extra })
  const s = await h.login(email, PW)
  return { user, opts: { cookie: s.cookie, csrf: s.csrf } as CallOpts }
}
const A = app.admin.project(h.pid)!.organizationId
const B = (await call('POST', '/v1/organizations', { body: { name: 'Bravo', slug: 'bravo' } })).json.organization.id as string
const bAdmin = await person('boss@bravo.test')
await call('POST', `/v1/organizations/${B}/members`, { body: { currentPassword: 'owner-password-1', email: 'boss@bravo.test', role: 'administrator' } })
const PB = (await call('POST', `/v1/organizations/${B}/projects`, { ...bAdmin.opts, body: { name: 'Bravo site' } })).json.project.id as string
const aAdmin = await person('admin@alpha.test')
await call('POST', `/v1/organizations/${A}/members`, { body: { currentPassword: 'owner-password-1', email: 'admin@alpha.test', role: 'administrator' } })
const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp', { token, body: { jsonrpc: '2.0', id: 1, method, params } }))

test('O3-01: an unknown dataset does not list the project\'s datasets (anyone could read them before the access check)', async () => {
  await call('POST', `/v1/projects/${PB}/datasets`, { ...bAdmin.opts, body: { name: 'bravo-internal', visibility: 'private' } })
  for (const opts of [{ anonymous: true }, aAdmin.opts] as CallOpts[]) {
    const r = await call('GET', `/p/${PB}/v1/data/query/nope?query=*`, opts)
    assert.equal(r.status, 404)
    assert.ok(!r.text.includes('bravo-internal'), r.text)
  }
})

test('O3-02: an instance-scope agent credential stops working when its user is no longer an instance admin', async () => {
  const ex = await person('ex-admin@alpha.test', { isInstanceAdmin: true })
  await call('POST', `/v1/organizations/${B}/members`, { body: { currentPassword: 'owner-password-1', email: 'ex-admin@alpha.test', role: 'administrator' } })
  const pat = await call('POST', '/v1/auth/agent-tokens', { ...ex.opts, body: { label: 'instance agent', currentPassword: PW } })
  assert.equal(pat.status, 201, pat.text)
  assert.equal(pat.json.token.organizationId ?? null, null, 'instance scope')
  const before = await rpc(pat.json.secret, 'tools/call', { name: 'list_projects', arguments: {} })
  assert.ok(before.text.includes(PB))
  // Demoted: still administrator of B (and a member of A's project through nothing), but the credential is not scoped.
  assert.equal((await call('PATCH', `/v1/instance/users/${ex.user.id}`, { body: { isInstanceAdmin: false } })).status, 200)
  const after = await rpc(pat.json.secret, 'tools/list')
  assert.equal(after.status, 401)
  assert.equal(after.json.error.data.code, 'invalid_token') // TES-747: the JSON-RPC envelope of every 401 on /mcp
  assert.match(after.json.error.data.hint, /organization/)
  // The credential object itself reaches nothing either (approval requests rebuild it without HTTP).
  const { fromPersonal } = await import('../src/mcp/credential.ts')
  const { agents } = await import('../src/agent/index.ts')
  const cred = fromPersonal(app, app.admin.userById(ex.user.id)!, agents(app).credentials.personal(pat.json.token.id)!, null)
  assert.deepEqual(cred.projects(), [])
  assert.equal(cred.organizationPrincipal(), null)
  assert.equal(cred.access(PB), null)
})

test('O3-03: adding an existing account from outside the organization invites it; the answer does not reveal the account', async () => {
  const outsider = await person('someone@bravo.test')
  await call('POST', `/v1/projects/${PB}/members`, { ...bAdmin.opts, body: { email: 'someone@bravo.test', role: 'editor' } }) // B knows them
  for (const [path, body] of [[`/v1/organizations/${A}/members`, { email: 'someone@bravo.test', role: 'member' }], [`/v1/projects/${h.pid}/members`, { email: 'someone@bravo.test', role: 'editor' }]] as const) {
    const existing = await call('POST', path, { ...aAdmin.opts, body })
    const unknown = await call('POST', path, { ...aAdmin.opts, body: { ...body, email: 'nobody@nowhere.test' } })
    assert.equal(existing.status, 201, existing.text)
    assert.equal(existing.json.member, null, `${path}: invited, not added`)
    assert.ok(!existing.text.includes(outsider.user.id) && !existing.text.includes('"someone"'), 'no user id or name')
    assert.deepEqual(Object.keys(existing.json).sort(), Object.keys(unknown.json).sort(), 'same shape as for an unknown address')
  }
  assert.equal(app.identity.orgs.role(A, outsider.user.id) ?? null, null)
  assert.equal(app.identity.store.grant(h.pid, outsider.user.id), undefined)
  // Someone the organization already knows is still added at once; the superadmin adds anyone directly.
  const known = await person('known@alpha.test')
  await call('POST', `/v1/organizations/${A}/members`, { body: { email: 'known@alpha.test', role: 'member' } })
  const add = await call('POST', `/v1/projects/${h.pid}/members`, { ...aAdmin.opts, body: { email: 'known@alpha.test', role: 'viewer' } })
  assert.equal(add.json.member?.id, known.user.id)
})

test('O3-04: refused requests do not count toward another organization\'s API quota', async () => {
  flushUsage(app)
  const before = apiRequestsThisMonth(app, B)
  for (let i = 0; i < 20; i++) {
    await call('GET', `/v1/projects/${PB}/members`, aAdmin.opts) // 403
    await call('GET', `/p/${PB}/v1/data/query/production?query=*&perspective=drafts`, { anonymous: true }) // 401/403
    await call('GET', `/v1/projects/${PB}/nothing-here`, aAdmin.opts) // 404
  }
  assert.equal(apiRequestsThisMonth(app, B), before)
  assert.equal((await call('GET', `/v1/projects/${PB}`, bAdmin.opts)).status, 200)
  assert.equal(apiRequestsThisMonth(app, B), before + 1, 'served requests still count')
})

test('O3-05: the members quota is checked again when an invitation is accepted', async () => {
  const C = (await call('POST', '/v1/organizations', { body: { name: 'Charlie', slug: 'charlie', quotas: { members: 2 } } })).json.organization.id as string
  // Two pending invitations for the one remaining seat (the superadmin is not a member).
  await person('c-admin@charlie.test')
  await call('POST', `/v1/organizations/${C}/members`, { body: { currentPassword: 'owner-password-1', email: 'c-admin@charlie.test', role: 'administrator' } })
  const i1 = await call('POST', `/v1/organizations/${C}/members`, { body: { email: 'one@charlie.test' } })
  const i2 = await call('POST', `/v1/organizations/${C}/members`, { body: { email: 'two@charlie.test' } })
  assert.equal(i1.status, 201); assert.equal(i2.status, 201)
  const ticket = (r: typeof i1) => new URLSearchParams(new URL(r.json.inviteUrl).hash.slice(1)).get('ticket')
  const ok = await call('POST', '/v1/auth/accept-invite', { anonymous: true, body: { ticket: ticket(i1), password: 'charlie-password-1' } })
  assert.equal(ok.status, 200, ok.text)
  const over = await call('POST', '/v1/auth/accept-invite', { anonymous: true, body: { ticket: ticket(i2), password: 'charlie-password-1' } })
  assert.equal(over.status, 409, over.text)
  assert.equal(over.json.error.code, 'quota_exceeded')
  assert.equal(app.identity.orgs.memberCount(C), 2)
  assert.equal(app.admin.userByEmail('two@charlie.test'), undefined, 'no account is left behind')
  // A project invitation into a full organization is refused on acceptance too.
  const pc = (await call('POST', `/v1/organizations/${C}/projects`, { body: { name: 'Charlie site' } })).json.project.id as string
  await call('PATCH', `/v1/organizations/${C}`, { body: { quotas: { members: null } } })
  const pi = await call('POST', `/v1/projects/${pc}/members`, { body: { email: 'three@charlie.test', role: 'viewer' } })
  await call('PATCH', `/v1/organizations/${C}`, { body: { quotas: { members: 2 } } })
  const p3 = await call('POST', '/v1/auth/accept-invite', { anonymous: true, body: { ticket: new URLSearchParams(new URL(pi.json.inviteUrl).hash.slice(1)).get('ticket'), password: 'charlie-password-1' } })
  assert.equal(p3.status, 409, p3.text)
})

test('O3-06: a transfer lists the project tokens that keep working', async () => {
  const P = (await call('POST', `/v1/organizations/${A}/projects`, { body: { name: 'Moving site' } })).json.project.id as string
  await call('POST', `/v1/projects/${P}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'website', role: 'viewer' } })
  const dry = await call('POST', `/v1/projects/${P}/transfer`, { body: { organizationId: B, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.projectTokens.map((t: any) => t.label), ['website'])
  assert.ok(dry.json.effects.some((e: string) => /^1 project token keeps working/.test(e)), dry.text) // TES-742: a proper plural
  assert.ok(!dry.json.effects.some((e: string) => e.includes('(s)')), dry.text)
})

test('O3-07: agents cannot grant, take away or remove the organization administrator role (TES-856: no member change at all)', async () => {
  const token = (await call('POST', `/v1/organizations/${A}/tokens`, { ...aAdmin.opts, body: { label: 'robot', role: 'administrator', currentPassword: PW } })).json.secret as string
  const m = await person('m@alpha.test')
  await call('POST', `/v1/organizations/${A}/members`, { body: { email: 'm@alpha.test', role: 'member' } })
  for (const [method, path, body] of [
    ['POST', `/v1/organizations/${A}/members`, { email: 'attacker@evil.test', role: 'administrator' }],
    ['PATCH', `/v1/organizations/${A}/members/${m.user.id}`, { role: 'administrator' }],
    ['PATCH', `/v1/organizations/${A}/members/${aAdmin.user.id}`, { role: 'member' }],
    ['DELETE', `/v1/organizations/${A}/members/${aAdmin.user.id}`, undefined],
  ] as const) {
    const r = await call(method, path, { token, ...(body ? { body } : {}) })
    assert.equal(r.status, 403, `${method} ${path}: ${r.text}`)
    assert.equal(r.json.error.code, 'studio_only')
    assert.match(r.json.error.details.url, new RegExp(`/admin/organizations/${A}/settings/members$`))
  }
  assert.equal(app.identity.orgs.role(A, aAdmin.user.id), 'administrator')
  // Members are a Studio area: other roles are refused to agents too; people change them and may grant administrator.
  const other = await call('PATCH', `/v1/organizations/${A}/members/${m.user.id}`, { token, body: { role: 'developer' } })
  assert.equal(other.json.error?.code, 'studio_only', other.text)
  assert.equal(app.identity.orgs.role(A, m.user.id), 'member')
  assert.equal((await call('PATCH', `/v1/organizations/${A}/members/${m.user.id}`, { ...aAdmin.opts, body: { role: 'developer' } })).status, 200)
  assert.equal((await call('PATCH', `/v1/organizations/${A}/members/${m.user.id}`, { ...aAdmin.opts, body: { currentPassword: 'member-password-1', role: 'administrator' } })).status, 200)
})

test('O3-08: a transfer checks the target organization\'s storage quota', async () => {
  const P = (await call('POST', `/v1/organizations/${A}/projects`, { body: { name: 'Heavy site' } })).json.project.id as string
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  const up = await call('POST', `/p/${P}/v1/assets/images/production`, { raw: png, headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, up.text)
  await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: { storageBytes: 10 } } })
  const r = await call('POST', `/v1/projects/${P}/transfer`, { body: { organizationId: B, dryRun: true } })
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.details.quota, 'storageBytes')
  await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: { storageBytes: null } } })
})

test('O3-08: a snapshot restore that brings assets back checks the storage quota', async () => {
  const P = (await call('POST', `/v1/organizations/${B}/projects`, { body: { name: 'Restore site' } })).json.project.id as string
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  const up = await call('POST', `/p/${P}/v1/assets/images/production`, { raw: png, headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, up.text)
  const snap = await call('POST', `/v1/projects/${P}/snapshots`, { body: { label: 'with asset' } })
  assert.equal(snap.status, 201, snap.text)
  const del = await call('DELETE', `/p/${P}/v1/assets/production/${up.json.document._id}?force=true`)
  assert.ok(del.status < 300, del.text)
  const used = (await call('GET', `/v1/organizations/${B}`)).json.usage.storageBytes as number
  await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: { storageBytes: used + 10 } } })
  try {
    const r = await call('POST', `/v1/projects/${P}/snapshots/${snap.json.snapshot.id}/restore`, { body: { dryRun: true, schema: false } })
    assert.equal(r.status, 409, r.text)
    assert.equal(r.json.error.details.quota, 'storageBytes')
  } finally { await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: { storageBytes: null } } }) }
  const ok = await call('POST', `/v1/projects/${P}/snapshots/${snap.json.snapshot.id}/restore`, { body: { dryRun: true, schema: false } })
  assert.equal(ok.status, 200, ok.text)
})
