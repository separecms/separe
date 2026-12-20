// TES-493: "See as another user" (docs/guides/access-control/members.md#see-as-another-user). Who may start it (instance
// admins, organization administrators and project admins inside their scope; never tokens or agents, never a higher
// role, never nested), that the target's permissions apply exactly on ordinary routes (role, custom role type scope,
// private types, project and organization scope), read-only by default with the recorded switch, the time limit, the
// account and credential routes, the activity log ("<admin> as <user>"), sign-out, and whoami.
import { test, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'

process.env.SEPARE_UPDATE_CHECK = '0'

const { securityHarness } = await import('./security-helpers.ts')
type CallOpts = import('./security-helpers.ts').CallOpts
const { hashPassword } = await import('../src/auth/password.ts')
const { seeAsClock } = await import('../src/identity/see-as.ts')

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const PW = 'member-password-1'
const pwHash = await hashPassword(PW)
const person = async (email: string, extra: { isInstanceAdmin?: boolean; name?: string } = {}) => {
  const user = app.admin.createUser({ email, name: extra.name ?? email.split('@')[0], passwordHash: pwHash, status: 'active', isInstanceAdmin: extra.isInstanceAdmin })
  const s = await h.login(email, PW)
  return { user, opts: { cookie: s.cookie, csrf: s.csrf } as CallOpts }
}
const ok = (r: { status: number; text: string }, status = 200) => assert.equal(r.status, status, r.text)

// ---- Fixture: organization A (the setup's) with project P, organization B with project PB.
const A = app.admin.project(pid)!.organizationId
ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
] } } }))
ok(await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [
  { create: { _id: 'drafts.p1', _type: 'post', title: 'Draft post' } },
  { create: { _id: 'drafts.g1', _type: 'page', title: 'Draft page' } },
  { create: { _id: 'l1', _type: 'lead', email: 'lead@example.test' } },
] } }))
const role = await call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Post writer', permissions: ['content:read', 'content:write'], types: { write: ['post'] } } })
ok(role, 201)
const P2 = (await call('POST', '/v1/projects', { body: { name: 'Second' } })).json.project.id as string
const B = (await call('POST', '/v1/organizations', { body: { name: 'Bravo', slug: 'bravo' } })).json.organization.id as string
const PB = (await call('POST', `/v1/organizations/${B}/projects`, { body: { name: 'Bravo site' } })).json.project.id as string

const addMember = async (p: string, email: string, r: string) => ok(await call('POST', `/v1/projects/${p}/members`, { body: { currentPassword: 'owner-password-1', email, role: r } }), 201)
const viewer = await person('viewer@a.test', { name: 'Vera Viewer' })
const editor = await person('editor@a.test', { name: 'Edo Editor' })
const writer = await person('writer@a.test', { name: 'Wren Writer' })
const padmin = await person('padmin@a.test', { name: 'Petra Admin' })
const powner = await person('powner@a.test', { name: 'Olaf Owner' })
const oadmin = await person('oadmin@a.test', { name: 'Orga Admin' })
const badmin = await person('badmin@b.test', { name: 'Bravo Admin' })
const bmember = await person('bmember@b.test', { name: 'Bravo Member' })
const root2 = await person('root2@a.test', { isInstanceAdmin: true, name: 'Second Root' })
await addMember(pid, 'viewer@a.test', 'viewer')
await addMember(pid, 'editor@a.test', 'editor')
await addMember(P2, 'editor@a.test', 'admin') // admin elsewhere: must not show through a project admin's see-as
await addMember(pid, 'writer@a.test', role.json.role.id)
await addMember(pid, 'padmin@a.test', 'admin')
await addMember(pid, 'powner@a.test', 'owner')
ok(await call('POST', `/v1/organizations/${A}/members`, { body: { currentPassword: 'owner-password-1', email: 'oadmin@a.test', role: 'administrator' } }), 201)
ok(await call('POST', `/v1/organizations/${B}/members`, { body: { currentPassword: 'owner-password-1', email: 'badmin@b.test', role: 'administrator' } }), 201)
await addMember(PB, 'bmember@b.test', 'editor')

const start = (opts: CallOpts, body: Record<string, unknown>) => call('POST', '/v1/see-as', { ...opts, body })
const exit = (opts: CallOpts = {}) => call('DELETE', '/v1/see-as', opts)
const drafts = async (opts: CallOpts, p = pid) => {
  const r = await call('GET', `/p/${p}/v1/data/query/production?perspective=drafts&query=${encodeURIComponent('*[]{_id,_type}')}`, opts)
  return r.status === 200 ? (r.json.result as { _id: string; _type: string }[]).map((d) => d._type).sort() : r.json.error.code
}
const activity = () => app.admin.db.prepare('SELECT action, actor_id, actor_label, outcome, details, as_user_id FROM audit_log ORDER BY ts, id').all() as { action: string; actor_id: string; actor_label: string; outcome: string; details: string; as_user_id: string | null }[]
const ownerId = (await call('GET', '/v1/auth/me')).json.user.id as string
// A failed test must not leave the next one in the mode.
afterEach(() => { for (const x of app.identity.seeAs.listActive()) app.identity.seeAs.end(x, 'exit') })

test('off by default: the state is null, and tokens can read it', async () => {
  const r = await call('GET', '/v1/see-as')
  ok(r)
  assert.equal(r.json.seeAs, null)
  assert.deepEqual(r.json.active, [])
  const tok = await h.token(['content:read'])
  const t = await call('GET', '/v1/see-as', { token: tok })
  ok(t)
  assert.equal(t.json.seeAs, null)
  assert.equal(t.json.active, undefined, 'only instance admins list the active sessions')
  assert.equal((await call('GET', '/v1/see-as', { anonymous: true })).status, 401)
})

test('who may not start it: anonymous, tokens, agents, members, admins of other projects and organizations', async () => {
  assert.equal((await start({ anonymous: true }, { userId: viewer.user.id })).status, 401)
  // Tokens and agent credentials, even an instance admin's: people only (TES-856: Studio only, with the screen).
  const tok = await h.token(['admin'])
  const t = await start({ token: tok }, { userId: viewer.user.id, projectId: pid })
  assert.equal(t.status, 403); assert.equal(t.json.error.code, 'studio_only')
  assert.match(t.json.error.details.url, /\/admin\/instance\/users$/)
  for (const [method, body] of [['PATCH', { allowChanges: true }], ['DELETE', undefined]] as const) {
    const r = await call(method, '/v1/see-as', { token: tok, ...(body ? { body } : {}) })
    assert.equal(r.status, 403, `${method}: ${r.text}`); assert.equal(r.json.error.code, 'studio_only')
  }
  const pat = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'root agent' } })
  ok(pat, 201)
  const a = await start({ token: pat.json.secret }, { userId: viewer.user.id })
  assert.ok(a.status === 401 || a.status === 403, a.text)
  const rpc = await call('POST', '/mcp?toolsets=all', { token: pat.json.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'POST', path: '/v1/see-as', body: { userId: viewer.user.id }, confirm: true } } } })
  assert.ok(!rpc.text.includes('"startedAt"'), rpc.text)
  assert.equal(app.identity.seeAs.listActive().length, 0, 'no agent path starts it')
  // Members without admin.
  for (const who of [viewer, editor, writer]) {
    const r = await start(who.opts, { userId: padmin.user.id, projectId: pid })
    assert.equal(r.status, 403, r.text); assert.equal(r.json.error.code, 'forbidden')
  }
  // No scope named by someone who is not an instance admin.
  assert.equal((await start(padmin.opts, { userId: viewer.user.id })).status, 403)
  // An administrator of another organization, a project admin of another project.
  const other = await start(badmin.opts, { userId: viewer.user.id, organizationId: A })
  assert.equal(other.status, 403, other.text)
  const otherProject = await start(badmin.opts, { userId: viewer.user.id, projectId: pid })
  assert.equal(otherProject.status, 403, otherProject.text)
  // Their own organization, but a person who is not in it: not found (no account probing).
  const outsider = await start(badmin.opts, { userId: viewer.user.id, organizationId: B })
  assert.equal(outsider.status, 404, outsider.text)
  const notMember = await start(padmin.opts, { userId: bmember.user.id, projectId: pid })
  assert.equal(notMember.status, 404, notMember.text)
  // A project admin names a project where they are only... nothing.
  assert.equal((await start(padmin.opts, { userId: bmember.user.id, projectId: PB })).status, 403)
  assert.equal(app.identity.seeAs.listActive().length, 0)
})

test('a higher role than the admin may grant is refused; yourself and inactive accounts too', async () => {
  for (const [who, body, why] of [
    [padmin, { userId: powner.user.id, projectId: pid }, 'a project admin, the owner'],
    [padmin, { userId: root2.user.id, projectId: pid }, 'a project admin, an instance admin (not a member: not found)'],
    [oadmin, { userId: powner.user.id, organizationId: A }, 'an organization administrator, a project owner'],
  ] as const) {
    const r = await start(who.opts, body)
    if (why.includes('not found')) { assert.equal(r.status, 404, `${why}: ${r.text}`); continue }
    assert.equal(r.status, 403, `${why}: ${r.text}`)
    assert.equal(r.json.error.code, 'see_as_higher_role', why)
    assert.ok(r.json.error.hint)
  }
  // An instance admin who is a member of the project: still out of a project admin's reach.
  // Membership from before the account became an instance admin (the route refuses to add one now: instance_admin_not_member).
  app.admin.setMember(pid, root2.user.id, 'viewer')
  const r = await start(padmin.opts, { userId: root2.user.id, projectId: pid })
  assert.equal(r.json.error?.code, 'see_as_higher_role', r.text)
  const o = await start(oadmin.opts, { userId: root2.user.id, organizationId: A })
  assert.equal(o.json.error?.code, 'see_as_higher_role', o.text)
  assert.equal((await start({}, { userId: ownerId })).status, 400)
  const off = app.admin.createUser({ email: 'off@a.test', name: 'Off', passwordHash: pwHash, status: 'disabled' })
  assert.equal((await start({}, { userId: off.id })).status, 400)
  assert.equal((await start({}, { userId: 'usr_nope' })).status, 404)
  for (const minutes of [0, 4, 121, 1.5, 'x']) assert.equal((await start({}, { userId: viewer.user.id, minutes })).status, 400, String(minutes))
  assert.equal(app.identity.seeAs.listActive().length, 0)
})

test('an instance admin sees exactly what the user sees, read-only, and exits', async () => {
  const s = await start({}, { userId: viewer.user.id })
  ok(s, 201)
  assert.equal(s.json.seeAs.user.email, 'viewer@a.test')
  assert.equal(s.json.seeAs.admin.email, 'owner@sec.test')
  assert.equal(s.json.seeAs.scope, 'instance')
  assert.equal(s.json.seeAs.readOnly, true)
  assert.ok(s.json.seeAs.secondsLeft > 29 * 60 && s.json.seeAs.secondsLeft <= 30 * 60)
  assert.ok(!/password|totp|secret|hash/i.test(s.text), 'no credential of anyone in the answer')

  const me = await call('GET', '/v1/auth/me')
  ok(me)
  assert.equal(me.json.user.email, 'viewer@a.test')
  assert.equal(me.json.user.isInstanceAdmin, false)
  assert.equal(me.json.seeAs.admin.email, 'owner@sec.test')
  assert.deepEqual(me.json.projects.map((p: { id: string; role: string }) => [p.id, p.role]), [[pid, 'viewer']])
  // The viewer's rights on ordinary routes: no drafts, no instance screens, no members list, no private type.
  assert.equal((await call('GET', '/v1/instance/users')).status, 403)
  assert.equal((await call('GET', `/v1/projects/${pid}/tokens`)).status, 403)
  assert.equal((await call('GET', `/v1/projects/${P2}`)).status, 404) // TES-902: a project the viewer is not in
  // Exactly what the viewer's own session gets, route by route (same status, same body).
  for (const path of [`/v1/projects/${pid}`, '/v1/projects', `/v1/projects/${pid}/members`, `/v1/projects/${pid}/roles`, `/v1/projects/${pid}/schema`, `/v1/projects/${pid}/tokens`, `/v1/projects/${pid}/webhooks`,
    `/v1/projects/${P2}`, `/v1/organizations/${A}`, `/v1/organizations/${A}/members`, '/v1/organizations', '/v1/instance/sessions', '/v1/instance/invitations',
    `/p/${pid}/v1/data/query/production?perspective=drafts&query=${encodeURIComponent('*[] | order(_id) {_id,_type}')}`,
    `/p/${pid}/v1/data/query/production?perspective=raw&query=${encodeURIComponent('count(*[_type=="lead"])')}`,
    `/p/${P2}/v1/data/query/production?perspective=drafts&query=*`]) {
    const [mine, theirs] = [await call('GET', path), await call('GET', path, viewer.opts)]
    assert.equal(mine.status, theirs.status, path)
    const strip = (t: string) => t.replace(/"(ms|requestId|took|syncTags|cache)":("[^"]*"|[\d.]+|\[[^\]]*\])/g, '')
    assert.equal(strip(mine.text), strip(theirs.text), path)
  }
  // Read-only: a write the viewer could not make anyway, and one the mode alone refuses.
  const w = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _type: 'post', title: 'x' } }] } })
  assert.equal(w.status, 403); assert.equal(w.json.error.code, 'see_as_read_only')
  assert.match(w.json.error.hint, /Allow changes/)
  // Read-only POSTs still work.
  ok(await call('POST', `/p/${pid}/v1/data/query/production`, { body: { query: 'count(*)' } }))
  // Nested.
  const nested = await start({}, { userId: editor.user.id })
  assert.equal(nested.status, 409); assert.equal(nested.json.error.code, 'see_as_active')
  // The instance admin's list shows nothing while in the mode (the principal is the viewer).
  assert.equal((await call('GET', '/v1/see-as')).json.active, undefined)
  assert.equal((await call('GET', '/v1/see-as', root2.opts)).json.active.length, 1)
  assert.equal((await call('GET', '/v1/see-as', root2.opts)).json.seeAs, null, 'another session is not in the mode')

  const e = await exit()
  ok(e); assert.equal(e.json.ended, true)
  assert.equal((await call('GET', '/v1/auth/me')).json.user.email, 'owner@sec.test')
  assert.equal((await call('GET', '/v1/auth/me')).json.seeAs, undefined)
  ok(await call('GET', '/v1/instance/users'))
  assert.equal((await exit()).json.ended, false, 'exit is idempotent')
})

test('the account, sign-ins, sessions and credentials of the user are out of reach, with changes allowed too', async () => {
  ok(await start({}, { userId: editor.user.id, allowChanges: true }), 201)
  for (const [method, path, body] of [
    ['GET', '/v1/auth/account'], ['GET', '/v1/auth/sessions'], ['GET', '/v1/auth/sign-ins'], ['GET', '/v1/auth/agent-access'],
    ['PATCH', '/v1/auth/me', { password: 'new-password-123', currentPassword: 'x' }], ['PATCH', '/v1/auth/me', { name: 'Hacked' }],
    ['POST', '/v1/auth/email', { email: 'mine@evil.test', currentPassword: 'x' }], ['POST', '/v1/auth/2fa/setup', {}], ['POST', '/v1/auth/2fa/disable', {}],
    ['POST', '/v1/auth/sessions/revoke-others', {}], ['POST', '/v1/auth/agent-tokens', { label: 'as editor' }],
    ['POST', `/v1/projects/${P2}/tokens`, { label: 'minted', permissions: ['admin'] }],
    ['GET', '/oauth/authorize?client_id=x&response_type=code'],
  ] as const) {
    const r = await call(method, path, body ? { body } : {})
    assert.equal(r.status, 403, `${method} ${path}: ${r.text.slice(0, 200)}`)
    assert.equal(r.json.error.code, 'see_as_account_protected', `${method} ${path}`)
  }
  assert.equal(app.admin.userById(editor.user.id)!.name, 'Edo Editor')
  // With changes allowed the editor's own writes work, and are the editor's rights (admin in P2, editor in P).
  const w = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.seen', _type: 'post', title: 'As the editor' } }] } })
  ok(w)
  assert.equal((await call('POST', `/v1/projects/${pid}/members`, { body: { currentPassword: 'owner-password-1', email: 'viewer@a.test', role: 'admin' } })).json.error.code, 'forbidden')
  ok(await exit())
  const log = activity()
  const edit = log.find((x) => x.action.startsWith('document.') && x.details?.includes('"seeAs"'))
  assert.ok(edit, 'the write is in the activity log')
  assert.equal(edit!.actor_id, ownerId, 'the actor is the admin who really acted')
  assert.match(edit!.actor_label, / as Edo Editor$/)
  assert.equal(JSON.parse(edit!.details).seeAs.user.id, editor.user.id)
  const denied = log.filter((x) => x.action === 'request.denied' && x.details.includes('see_as_account_protected'))
  assert.ok(denied.length >= 5 && denied.every((x) => x.actor_id === ownerId && / as Edo Editor$/.test(x.actor_label)), 'refused writes are recorded as the admin')
  assert.ok(denied.every((x) => x.as_user_id === editor.user.id && JSON.parse(x.details).asUser.id === editor.user.id), 'and found by the filter actorKind=admin_as_user')
})

test('read-only by default; the switch for changes is explicit and recorded', async () => {
  ok(await start({}, { userId: editor.user.id }), 201)
  const create = () => call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'drafts.sw', _type: 'post', title: 'Switch' } }] } })
  assert.equal((await create()).json.error.code, 'see_as_read_only')
  assert.equal((await call('PATCH', '/v1/see-as', { body: {} })).status, 400)
  const on = await call('PATCH', '/v1/see-as', { body: { allowChanges: true } })
  ok(on); assert.equal(on.json.seeAs.readOnly, false)
  ok(await create())
  const off = await call('PATCH', '/v1/see-as', { body: { allowChanges: false } })
  ok(off); assert.equal(off.json.seeAs.readOnly, true)
  assert.equal((await create()).status, 403)
  ok(await exit())
  assert.equal((await call('PATCH', '/v1/see-as', { body: { allowChanges: true } })).json.error.code, 'see_as_not_active')
  const actions = activity().filter((x) => x.action.startsWith('see_as.')).map((x) => x.action)
  assert.deepEqual(actions.slice(-4), ['see_as.started', 'see_as.changes_allowed', 'see_as.changes_disallowed', 'see_as.ended'])
  const ended = activity().filter((x) => x.action === 'see_as.ended').pop()!
  assert.equal(ended.actor_id, ownerId)
  assert.ok(JSON.parse(ended.details).requests >= 5, 'the end records how many requests were made in the mode')
})

test('a custom role\'s type scope applies exactly (the same answers as the user\'s own session)', async () => {
  ok(await start({}, { userId: writer.user.id, allowChanges: true }), 201)
  assert.equal((await call('GET', '/v1/auth/me')).json.projects[0].customRole.name, 'Post writer')
  assert.deepEqual(await drafts({}), await drafts(writer.opts))
  const write = (opts: CallOpts, type: string) => call('POST', `/p/${pid}/v1/data/mutate/production?dryRun=true`, { ...opts, body: { mutations: [{ create: { _id: `drafts.scope-${type}`, _type: type, title: 'Scope' } }] } })
  const [page, own] = [await write({}, 'page'), await write(writer.opts, 'page')]
  assert.equal(own.status, 403, own.text)
  assert.equal(page.status, 403, 'the role writes posts only')
  assert.equal(page.json.error.code, own.json.error.code)
  assert.equal((await write({}, 'post')).status, (await write(writer.opts, 'post')).status)
  ok(await write({}, 'post'))
  ok(await exit())
  ok(await write({}, 'page'))
})

test('a project admin sees a member inside that project only', async () => {
  const s = await start(padmin.opts, { userId: editor.user.id, projectId: pid, allowChanges: true })
  ok(s, 201)
  assert.equal(s.json.seeAs.scope, 'project')
  assert.equal(s.json.seeAs.project.id, pid)
  const me = await call('GET', '/v1/auth/me', padmin.opts)
  assert.deepEqual(me.json.projects.map((p: { id: string }) => p.id), [pid], 'the editor is admin of another project: not in reach')
  assert.equal(me.json.user.email, 'editor@a.test')
  assert.ok(me.json.organizations.every((o: { role: unknown }) => o.role === null))
  const list = await call('GET', '/v1/projects', padmin.opts)
  assert.deepEqual(list.json.projects.map((p: { id: string }) => p.id), [pid])
  assert.equal((await call('GET', `/v1/projects/${P2}`, padmin.opts)).status, 403)
  assert.equal((await call('GET', `/v1/projects/${P2}/members`, padmin.opts)).status, 403)
  assert.equal(await drafts(padmin.opts, P2), 'forbidden')
  assert.equal((await call('GET', `/v1/organizations/${A}`, padmin.opts)).status, 404, 'organization screens are out of a project admin\'s reach')
  // The editor's rights in the project, not the admin's.
  assert.equal((await call('GET', `/v1/projects/${pid}/tokens`, padmin.opts)).status, 403)
  ok(await exit(padmin.opts))
  ok(await call('GET', `/v1/projects/${pid}/tokens`, padmin.opts))
  // Owners may see as owners.
  ok(await start(powner.opts, { userId: padmin.user.id, projectId: pid }), 201)
  ok(await exit(powner.opts))
})

test('an organization administrator sees a person inside that organization only', async () => {
  ok(await call('POST', `/v1/projects/${PB}/members`, { body: { currentPassword: 'owner-password-1', email: 'editor@a.test', role: 'admin' } }), 201)
  const s = await start(oadmin.opts, { userId: editor.user.id, organizationId: A })
  ok(s, 201)
  assert.equal(s.json.seeAs.scope, 'organization')
  const me = await call('GET', '/v1/auth/me', oadmin.opts)
  assert.deepEqual(me.json.projects.map((p: { id: string }) => p.id).sort(), [pid, P2].sort())
  assert.deepEqual(me.json.organizations.map((o: { id: string }) => o.id), [A])
  assert.equal(await drafts(oadmin.opts, PB), 'forbidden')
  assert.equal((await call('GET', `/v1/organizations/${B}`, oadmin.opts)).status, 404)
  // The editor is not an administrator of A: its member management is refused.
  for (const path of [`/v1/organizations/${A}/tokens`, `/v1/organizations/${A}/members`, `/v1/organizations/${A}/projects`]) {
    assert.equal((await call('GET', path, oadmin.opts)).status, (await call('GET', path, editor.opts)).status, path)
  }
  assert.equal((await call('GET', `/v1/organizations/${A}/tokens`, oadmin.opts)).status, 403)
  ok(await exit(oadmin.opts))
  ok(await call('GET', `/v1/organizations/${A}/tokens`, oadmin.opts))
})

test('the time limit ends the mode: one refused request, then the admin again', async () => {
  const real = seeAsClock.now
  try {
    ok(await start({}, { userId: viewer.user.id, minutes: 5 }), 201)
    seeAsClock.now = () => real() + 4 * 60e3
    assert.equal((await call('GET', '/v1/auth/me')).json.user.email, 'viewer@a.test')
    seeAsClock.now = () => real() + 5 * 60e3 + 1
    // Past the limit, before the session's next request: other admins and agents no longer see it as on.
    assert.equal((await call('GET', '/v1/see-as', root2.opts)).json.active.length, 0)
    assert.equal(app.identity.seeAs.activeOf(ownerId).length, 0)
    const r = await call('GET', '/v1/instance/users')
    assert.equal(r.status, 403); assert.equal(r.json.error.code, 'see_as_expired')
    assert.equal((await call('GET', '/v1/auth/me')).json.user.email, 'owner@sec.test')
    assert.equal(app.identity.seeAs.listActive().length, 0)
    const ended = activity().filter((x) => x.action === 'see_as.ended').pop()!
    assert.equal(JSON.parse(ended.details).reason, 'expired')
  } finally { seeAsClock.now = real }
})

test('losing the right ends the mode at the next request', async () => {
  ok(await start(padmin.opts, { userId: viewer.user.id, projectId: pid }), 201)
  ok(await call('PATCH', `/v1/projects/${pid}/members/${padmin.user.id}`, { body: { role: 'editor' } }))
  const r = await call('GET', '/v1/auth/me', padmin.opts)
  assert.equal(r.status, 403); assert.equal(r.json.error.code, 'see_as_expired')
  assert.equal((await call('GET', '/v1/auth/me', padmin.opts)).json.user.email, 'padmin@a.test')
  ok(await call('PATCH', `/v1/projects/${pid}/members/${padmin.user.id}`, { body: { currentPassword: 'owner-password-1', role: 'admin' } }))
})

test('signing out ends it, and a new sign-in starts as yourself', async () => {
  const s = await person('temp-root@a.test', { isInstanceAdmin: true, name: 'Temp Root' })
  ok(await start(s.opts, { userId: viewer.user.id }), 201)
  assert.equal((await call('GET', '/v1/see-as', root2.opts)).json.active.length, 1)
  ok(await call('POST', '/v1/auth/logout', s.opts))
  assert.equal(app.identity.seeAs.listActive().length, 0)
  assert.equal((await call('GET', '/v1/auth/me', s.opts)).status, 401)
  const log = activity()
  assert.equal(JSON.parse(log.filter((x) => x.action === 'see_as.ended').pop()!.details).reason, 'signed_out')
  const out = log.filter((x) => x.action === 'auth.logout').pop()!
  assert.equal(out.actor_id, s.user.id, 'the sign-out is the admin\'s')
  const again = await h.login('temp-root@a.test', PW)
  assert.equal((await call('GET', '/v1/auth/me', { cookie: again.cookie, csrf: again.csrf })).json.user.email, 'temp-root@a.test')
})

test('the live activity stream goes on in the mode and ends with it; a stream opened before the mode ends when it starts', async () => {
  const live = () => h.http.request(`http://cms.test/v1/projects/${P2}/activity/live`, { headers: { cookie: h.owner.cookie, accept: 'text/event-stream' } }) as Promise<Response>
  /** Read the stream until one of the events arrives; returns its name. */
  const next = async (reader: ReadableStreamDefaultReader<Uint8Array>, events: string[]): Promise<string> => {
    const dec = new TextDecoder()
    let text = ''
    for (;;) {
      const found = events.find((e) => text.includes(`event: ${e}`))
      if (found) return found
      const { done, value } = await reader.read()
      if (done) return 'closed'
      text += dec.decode(value, { stream: true })
    }
  }
  // The editor is an admin of the second project, so their view has its activity log.
  ok(await start({}, { userId: editor.user.id }), 201)
  const seen = await live()
  assert.equal(seen.status, 200, 'the stream opens as the person')
  const a = seen.body!.getReader()
  app.activity.hub.heartbeat()
  assert.equal(await next(a, ['ping', 'goaway']), 'ping', 'the stream goes on while the mode is on')
  ok(await exit())
  app.activity.hub.heartbeat()
  assert.equal(await next(a, ['goaway']), 'goaway', 'and ends with the mode')
  await a.cancel()
  // Opened as the admin: entering the mode ends it (the Studio opens a new one as the person).
  const mine = await live()
  assert.equal(mine.status, 200)
  const b = mine.body!.getReader()
  app.activity.hub.heartbeat()
  assert.equal(await next(b, ['ping', 'goaway']), 'ping')
  ok(await start({}, { userId: viewer.user.id }), 201)
  app.activity.hub.heartbeat()
  assert.equal(await next(b, ['goaway']), 'goaway')
  await b.cancel()
  ok(await exit())
})

test('in-process dispatch keeps the limits of the mode', async () => {
  const { callApi } = await import('../src/mcp/dispatch.ts')
  const tag = (readOnly: boolean) => ({ id: 'sas_test', admin: { id: ownerId, name: 'Owner', email: 'owner@sec.test' }, scope: 'instance' as const, scopeId: null, readOnly,
    startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60e3).toISOString() })
  const as = (readOnly: boolean) => ({ kind: 'user' as const, user: app.admin.userById(editor.user.id)!, seeAs: tag(readOnly) })
  const code = (c: string) => (e: unknown) => (e as { code?: string }).code === c
  const write = { method: 'POST' as const, path: `/p/${pid}/v1/data/mutate/production`, body: { mutations: [{ createOrReplace: { _id: 'drafts.inproc', _type: 'post', title: 'In process' } }] } }
  await assert.rejects(callApi(app, as(true), write), code('see_as_read_only'))
  await assert.rejects(callApi(app, as(false), { method: 'GET', path: '/v1/auth/sessions' }), code('see_as_account_protected'))
  await assert.rejects(callApi(app, as(false), { method: 'POST', path: `/v1/projects/${P2}/tokens`, body: { label: 'minted', permissions: ['admin'] } }), code('see_as_account_protected'))
  // Reads work, and with changes allowed the person's own writes do.
  assert.ok(Array.isArray((await callApi(app, as(true), { method: 'GET', path: `/p/${pid}/v1/data/query/production`, query: { query: '*[_type == "post"]{_id}', perspective: 'drafts' } })).result))
  await callApi(app, as(false), write)
})

test('whoami (MCP) reports the state and that agents cannot start it', async () => {
  const pat = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'whoami agent' } })
  ok(pat, 201)
  const who = async () => JSON.parse((await call('POST', '/mcp', { token: pat.json.secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami', arguments: {} } } })).json.result.content[0].text)
  let w = await who()
  assert.equal(w.seeAs.active, false); assert.equal(w.seeAs.canStart, false); assert.deepEqual(w.seeAs.studio, [])
  ok(await start({}, { userId: viewer.user.id }), 201)
  w = await who()
  assert.equal(w.user.email, 'owner@sec.test', 'the agent credential stays itself')
  assert.equal(w.seeAs.studio[0].user, 'viewer@a.test')
  assert.equal(w.seeAs.studio[0].readOnly, true)
  ok(await exit())
})
