// TES-835: two-factor authentication required by policy. The resolution over three levels (the strictest wins), the
// grace period and "Remind me tomorrow", the forced setup after the deadline (API, MCP and the Studio's answers), agent
// credentials, the compliance view and reminders, the notices, and every denial.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MemoryTransport, Mailer } from '../src/email/mailer.ts'
import { base32Decode, totp } from '../src/auth/crypto.ts'
import { INSTANCE_KEY, nextPolicy, requirementFor, twoFactorChanged } from '../src/auth/two-factor-policy.ts'
import { toEvent } from '../src/activity/store.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const { app, call, pid } = h
const mem = new MemoryTransport()
app.identity.mailer = new Mailer(mem, 'Separe <no-reply@cms.test>')
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms))
const mailsTo = (to: string, tag: string) => mem.sent.filter((m) => [m.to].flat().includes(to) && m.tag === tag)
const events = (action: string) => (app.admin.db.prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY ts DESC, id DESC').all(action) as Record<string, unknown>[]).map(toEvent) as any[]
const oid = app.identity.orgs.ofProject(pid)!
const as = (m: { cookie: string; csrf: string }) => ({ cookie: m.cookie, csrf: m.csrf })
/** A day in the past (a policy whose grace period ended): rewrite `since` of a stored policy. */
function backdate(level: 'organization' | 'project', id: string, days: number) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  if (level === 'organization') { const o = app.identity.orgs.get(id)!; app.identity.orgs.update(id, { settings: { ...o.settings, twoFactor: { ...(o.settings as any).twoFactor, since } } as never }) }
  else { const p = app.project(id); app.admin.updateProject(id, { settings: { twoFactor: { ...(p.settings as any).twoFactor, since } } as never }) }
  // Memberships made in the same test are newer than `since`: their start counts. Move them back too.
  app.admin.db.prepare('UPDATE memberships SET created_at = ?').run(since)
  app.admin.db.prepare('UPDATE organization_members SET created_at = ?').run(since)
  twoFactorChanged(app)
}

let editor: Awaited<ReturnType<typeof h.member>>
let viewer: Awaited<ReturnType<typeof h.member>>
let devAdmin: Awaited<ReturnType<typeof h.member>>
let editorPat = ''

test('setup: an editor, a viewer and a project admin', async () => {
  editor = await h.member('editor@tf.test', 'editor')
  viewer = await h.member('viewer@tf.test', 'viewer')
  devAdmin = await h.member('padmin@tf.test', 'admin')
  // The editor's agent token from before any policy: it keeps working throughout.
  const t = await call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'editor agent' } })
  assert.equal(t.status, 201, t.text)
  editorPat = t.json.secret
})

test('policy shape: validation, the grace period restarts only when the roles change', () => {
  assert.throws(() => nextPolicy('organization', null, { required: true, roles: ['owner'] }, null), /Unknown role/)
  assert.throws(() => nextPolicy('instance', null, { required: true, roles: ['editor'] }, null), /Unknown role/)
  assert.throws(() => nextPolicy('instance', null, { required: true, graceDays: 91 }, null), /graceDays/)
  assert.throws(() => nextPolicy('instance', null, { required: true, roles: [] }, null), /roles/)
  assert.throws(() => nextPolicy('instance', null, { required: 'yes' }, null), /required/)
  assert.equal(nextPolicy('instance', null, { required: false }, null), null)
  const p = nextPolicy('organization', null, { required: true, roles: ['developer', 'administrator'] }, 'u1')!
  assert.deepEqual(p.roles, ['administrator', 'developer'])
  assert.equal(p.graceDays, 7)
  const old = { ...p, since: '2026-01-01T00:00:00.000Z' }
  assert.equal(nextPolicy('organization', old, { graceDays: 3 }, 'u1')!.since, old.since, 'a new grace length keeps the start')
  assert.notEqual(nextPolicy('organization', old, { roles: null }, 'u1')!.since, old.since, 'new roles start it again')
})

test('denials: only the level\'s administrators read or change a policy; the project settings route refuses it', async () => {
  for (const m of [editor, viewer]) {
    assert.equal((await call('GET', '/v1/instance/two-factor', as(m))).status, 403)
    assert.equal((await call('PATCH', '/v1/instance/two-factor', { ...as(m), body: { required: true } })).status, 403)
    assert.equal((await call('POST', '/v1/instance/two-factor/reminders', { ...as(m), body: {} })).status, 403)
    assert.equal((await call('GET', `/v1/organizations/${oid}/two-factor`, as(m))).status, 403)
    assert.equal((await call('PATCH', `/v1/organizations/${oid}/two-factor`, { ...as(m), body: { required: true } })).status, 403)
    assert.equal((await call('GET', `/v1/projects/${pid}/two-factor`, as(m))).status, 403)
    assert.equal((await call('PATCH', `/v1/projects/${pid}/two-factor`, { ...as(m), body: { required: true } })).status, 403)
    assert.equal((await call('POST', `/v1/projects/${pid}/two-factor/reminders`, { ...as(m), body: {} })).status, 403)
    assert.equal((await call('GET', `/v1/projects/${pid}/members?twoFactor=off`, as(m))).status, 403)
  }
  assert.equal((await call('GET', '/v1/instance/two-factor', { anonymous: true })).status, 401)
  // A project admin is not an organization administrator.
  assert.equal((await call('GET', `/v1/organizations/${oid}/two-factor`, as(devAdmin))).status, 403)
  const viaSettings = await call('PATCH', `/v1/projects/${pid}`, { body: { settings: { twoFactor: { roles: null, graceDays: 0, since: '2020-01-01T00:00:00.000Z' } } } })
  assert.equal(viaSettings.status, 400)
  assert.match(viaSettings.json.error.hint, /two-factor/)
  // A read-only project token is no admin.
  const read = await h.token(['content:read'])
  assert.equal((await call('GET', `/v1/projects/${pid}/two-factor`, { token: read })).status, 403)
})

test('a dry run lists who is affected and stores nothing', async () => {
  const dry = await call('PATCH', `/v1/projects/${pid}/two-factor`, { body: { required: true, roles: ['editor'], graceDays: 7, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.changed, true)
  const ed = dry.json.people.find((p: any) => p.email === 'editor@tf.test')
  assert.equal(ed.covered, true)
  assert.equal(ed.state, 'grace')
  assert.equal(dry.json.people.find((p: any) => p.email === 'viewer@tf.test').covered, false)
  assert.equal(dry.json.counts.coveredOff, 1)
  assert.equal((app.project(pid).settings as unknown as Record<string, unknown>).twoFactor, undefined)
  assert.equal((await call('GET', `/v1/projects/${pid}/two-factor`)).json.policy.required, false)
  const bad = await call('PATCH', `/v1/projects/${pid}/two-factor`, { body: { required: true, roles: ['nope'], dryRun: true } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'unknown_role')
})

test('grace period: the prompt, Remind me tomorrow, the banner data; work goes on; no new agent credentials', async () => {
  const r = await call('PATCH', `/v1/projects/${pid}/two-factor`, { body: { required: true, roles: ['editor'], graceDays: 7 } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.policy.required, true)
  assert.deepEqual(r.json.policy.roles, ['editor'])
  const ev = events('auth.2fa.policy_updated')[0]
  assert.equal(ev.projectId, pid)
  assert.equal(ev.details.affected, 1)

  const me = await call('GET', '/v1/auth/me', as(editor))
  assert.equal(me.json.twoFactorPolicy.state, 'grace')
  assert.equal(me.json.twoFactorPolicy.prompt, true)
  assert.ok(me.json.twoFactorPolicy.daysLeft >= 6 && me.json.twoFactorPolicy.daysLeft <= 7)
  assert.equal(me.json.twoFactorPolicy.sources[0].level, 'project')
  assert.ok(me.json.projects.length > 0, 'the grace period changes nothing else')
  assert.equal((await call('GET', '/v1/auth/me', as(viewer))).json.twoFactorPolicy, undefined, 'the viewer is not covered')
  assert.equal((await call('GET', `/v1/projects/${pid}`, as(editor))).status, 200)

  const later = await call('POST', '/v1/auth/two-factor/remind-later', as(editor))
  assert.equal(later.status, 200, later.text)
  assert.equal(later.json.prompt, false)
  assert.ok(Date.parse(later.json.snoozedUntil) - Date.now() > 23 * 3600e3)
  assert.equal((await call('GET', '/v1/auth/two-factor', as(editor))).json.prompt, false)
  // Not covered: nothing to postpone. Tokens: no prompt.
  assert.equal((await call('POST', '/v1/auth/two-factor/remind-later', as(viewer))).json.error.code, 'two_factor_not_pending')
  assert.equal((await call('POST', '/v1/auth/two-factor/remind-later', { token: editorPat })).status >= 400, true)

  // No new personal agent tokens or app connections; the old token keeps working.
  const pat = await call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'second' } })
  assert.equal(pat.status, 403)
  assert.equal(pat.json.error.code, 'two_factor_required')
  const approve = await call('POST', '/v1/oauth/requests/nope/approve', { ...as(editor), body: {} })
  assert.equal(approve.json.error.code, 'two_factor_required')
  assert.equal((await call('POST', '/v1/auth/agent-tokens', { ...as(viewer), body: { label: 'viewer agent' } })).status, 201, 'others are not affected')
})

test('the strictest wins: an organization policy past its deadline forces the setup', async () => {
  const r = await call('PATCH', `/v1/organizations/${oid}/two-factor`, { body: { required: true, roles: ['member'], graceDays: 3 } })
  assert.equal(r.status, 200, r.text)
  assert.equal(events('auth.2fa.policy_updated')[0].organizationId, oid)
  backdate('organization', oid, 10)
  const req = requirementFor(app, editor.user)
  assert.equal(req.state, 'overdue')
  assert.equal(req.sources[0].level, 'organization', 'the earliest deadline first')
  assert.equal(req.sources.length, 2)

  // The Studio's answer: the person and the policy, no projects or organizations.
  const me = await call('GET', '/v1/auth/me', as(editor))
  assert.equal(me.status, 200)
  assert.equal(me.json.twoFactorPolicy.state, 'overdue')
  assert.deepEqual(me.json.projects, [])
  assert.deepEqual(me.json.organizations, [])
  // Nothing else opens: the API, the project API, organization routes, MCP over the session cookie, OAuth consent.
  for (const [m, path] of [['GET', `/v1/projects/${pid}`], ['GET', '/v1/projects'], ['GET', `/p/${pid}/v1/data/query/production?query=*`], ['GET', `/v1/organizations/${oid}`],
    ['GET', '/v1/auth/agent-access'], ['PATCH', '/v1/auth/me'], ['POST', '/v1/auth/two-factor/remind-later'], ['POST', '/mcp'], ['POST', '/v1/oauth/requests/x/approve'], ['GET', '/v1/auth/notifications']] as const) {
    const res = await call(m, path, { ...as(editor), body: m === 'GET' ? undefined : {}, headers: path === '/mcp' ? { accept: 'application/json, text/event-stream' } : {} })
    assert.equal(res.status, 403, `${m} ${path}: ${res.status} ${res.text}`)
    assert.equal(res.json.error.code, 'two_factor_setup_required', `${m} ${path}`)
  }
  // The Studio's files still load (the setup screen is part of the Studio).
  assert.notEqual((await call('GET', '/admin/', as(editor))).status, 403)
  // The existing agent token keeps working: tokens are not sessions.
  const mcp = await call('POST', '/mcp', { token: editorPat, headers: { accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.equal(mcp.status, 200, mcp.text)

  // The setup itself works (password step-up), then everything opens again.
  const setup = await call('POST', '/v1/auth/2fa/setup', { ...as(editor), body: { currentPassword: 'member-password-1' } })
  assert.equal(setup.status, 200, setup.text)
  const on = await call('POST', '/v1/auth/2fa/enable', { ...as(editor), body: { code: totp(base32Decode(setup.json.secret)) } })
  assert.equal(on.status, 200, on.text)
  assert.equal((await call('GET', `/v1/projects/${pid}`, as(editor))).status, 200)
  assert.equal((await call('GET', '/v1/auth/me', as(editor))).json.twoFactorPolicy.state, 'on')
})

test('signing out works past the deadline; an admin reset sends a notice and the setup is asked again', async () => {
  // The viewer is a member of the organization too (role member): overdue now.
  assert.equal(requirementFor(app, viewer.user).state, 'overdue')
  const out = await call('POST', '/v1/auth/logout', as(viewer))
  assert.equal(out.status, 200)
  // The admin resets the editor's two-factor authentication: a notice goes out, and the editor is overdue again.
  const reset = await call('DELETE', `/v1/instance/users/${editor.user.id}/2fa`, { body: { currentPassword: 'owner-password-1' } })
  assert.equal(reset.status, 200, reset.text)
  await settle()
  const notice = mailsTo('editor@tf.test', 'security-notice').find((m) => /was reset/.test(m.subject))
  assert.ok(notice, 'the reset notice')
  assert.match(notice!.text, /set it up again the next time you sign in/)
  assert.equal(requirementFor(app, editor.user).state, 'overdue')
  const again = await h.login('editor@tf.test', 'member-password-1')
  assert.equal(again.status, 200)
  assert.equal((await call('GET', `/v1/projects/${pid}`, { cookie: again.cookie, csrf: again.csrf })).json.error.code, 'two_factor_setup_required')
})

test('compliance: counts, who lacks it, members filters and the required chip data', async () => {
  const org = await call('GET', `/v1/organizations/${oid}/two-factor`)
  assert.equal(org.status, 200, org.text)
  assert.ok(org.json.counts.coveredOff >= 2)
  assert.ok(org.json.people.every((p: any) => !p.twoFactor))
  assert.deepEqual(org.json.roleOptions.map((r: any) => r.id), ['administrator', 'developer', 'member'])
  const off = await call('GET', `/v1/projects/${pid}/members?twoFactor=off`)
  assert.equal(off.status, 200, off.text)
  assert.ok(off.json.members.every((m: any) => m.twoFactor === false))
  const ed = off.json.members.find((m: any) => m.email === 'editor@tf.test')
  assert.equal(ed.twoFactorRequired.state, 'overdue')
  const orgMembers = await call('GET', `/v1/organizations/${oid}/members?twoFactor=off`)
  assert.equal(orgMembers.status, 200, orgMembers.text)
  assert.ok(orgMembers.json.members.length >= 2 && orgMembers.json.members.every((m: any) => m.twoFactor === false))
  const users = await call('GET', '/v1/instance/users?twoFactor=off')
  assert.ok(users.json.users.every((u: any) => !u.twoFactor))
  assert.equal((await call('GET', '/v1/instance/users?twoFactor=maybe')).status, 400)
})

test('reminders: a dry run, one email a day per person, an activity entry', async () => {
  const before = mem.sent.length
  const dry = await call('POST', `/v1/projects/${pid}/two-factor/reminders`, { body: { dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.ok(dry.json.sent.some((s: any) => s.email === 'editor@tf.test'))
  await settle()
  assert.equal(mem.sent.length, before, 'a dry run sends nothing')
  const r = await call('POST', `/v1/projects/${pid}/two-factor/reminders`, { body: { userIds: [editor.user.id, 'usr_nobody'] } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.sent.map((s: any) => s.email), ['editor@tf.test'])
  assert.equal(r.json.skipped[0].reason, 'not_here')
  await settle()
  const mail = mailsTo('editor@tf.test', 'two-factor-reminder').at(-1)
  assert.ok(mail)
  assert.match(mail!.text, /requires two-factor authentication/)
  const second = await call('POST', `/v1/projects/${pid}/two-factor/reminders`, { body: { userIds: [editor.user.id] } })
  assert.equal(second.json.skipped[0].reason, 'reminded_recently')
  assert.equal(events('auth.2fa.reminders_sent')[0].details.count, 1)
  assert.ok((await call('GET', `/v1/projects/${pid}/two-factor`)).json.people.find((p: any) => p.email === 'editor@tf.test').remindedAt)
})

test('the server level: instance admins only; over MCP an agent reads it, and changing it is Studio only (TES-856)', async () => {
  const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'policy agent' } }))
  assert.equal(pat.status, 201, pat.text)
  let rid = 0
  const tool = async (token: string, name: string, args: Record<string, unknown>) => {
    const r = (await call('POST', '/mcp?toolsets=all', { token, headers: { accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } } })).json
    if (r.error) return { ok: false, data: r.error }
    const parsed = JSON.parse(r.result.content[0].text)
    return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
  }
  // The policy is Studio only for agents: refused with the screen, also as a dry run or with confirm.
  for (const extra of [{ dryRun: true }, {}, { confirm: true }]) {
    const r = await tool(pat.json.secret, 'update_settings', { scope: 'instance', section: 'twoFactor', value: { required: true, roles: ['admin'], graceDays: 14 }, ...extra })
    assert.equal(r.ok, false, JSON.stringify(r.data))
    assert.equal(r.data.code, 'studio_only')
    assert.match(r.data.details.url, /\/admin\/instance\/sign-in$/)
  }
  assert.equal(app.admin.settings.get(INSTANCE_KEY), undefined)
  // A person sets it in the Studio; the agent reads it.
  const set = await call('PATCH', '/v1/instance/two-factor', { body: { required: true, roles: ['admin'], graceDays: 14 } })
  assert.equal(set.status, 200, set.text)
  assert.equal(events('auth.2fa.policy_updated')[0].details.level, 'instance')
  const read = await tool(pat.json.secret, 'get_settings', { scope: 'instance', section: 'twoFactor' })
  assert.deepEqual(read.data.policy.roles, ['admin'])
  // Reminders are a person's too: call_api is refused, also as a dry run.
  const rem = await tool(pat.json.secret, 'call_api', { method: 'POST', path: `/v1/projects/${pid}/two-factor/reminders`, body: { dryRun: true } })
  assert.equal(rem.data.code, 'studio_only', JSON.stringify(rem.data))
  // An editor's credential: no instance section.
  const viewerPat = (await call('POST', '/v1/auth/agent-tokens', { ...as(viewer), body: { label: 'viewer 2' } }))
  if (viewerPat.status === 201) {
    const denied = await tool(viewerPat.json.secret, 'update_settings', { scope: 'instance', section: 'twoFactor', value: { required: false } })
    assert.equal(denied.ok, false)
  }
  // Turning the policies off ends the requirement.
  for (const path of ['/v1/instance/two-factor', `/v1/organizations/${oid}/two-factor`, `/v1/projects/${pid}/two-factor`]) assert.equal((await call('PATCH', path, { body: { required: false } })).status, 200)
  assert.equal(requirementFor(app, editor.user).required, false)
})

test('recovery codes: a notice when 3 or fewer are left', async () => {
  const setup = await call('POST', '/v1/auth/2fa/setup', { body: { currentPassword: 'owner-password-1' } })
  const on = await call('POST', '/v1/auth/2fa/enable', { body: { code: totp(base32Decode(setup.json.secret)) } })
  assert.equal(on.status, 200, on.text)
  const codes: string[] = on.json.recoveryCodes
  const owner = app.admin.userByEmail('owner@sec.test')!
  const before = mailsTo('owner@sec.test', 'security-notice').length
  for (const c of codes.slice(0, 6)) assert.equal(app.identity.verifySecondFactor(owner.id, { recoveryCode: c }), 'recovery')
  await settle()
  assert.equal(mailsTo('owner@sec.test', 'security-notice').length, before, '4 left: no notice yet')
  app.identity.verifySecondFactor(owner.id, { recoveryCode: codes[6] })
  await settle()
  const low = mailsTo('owner@sec.test', 'security-notice').at(-1)!
  assert.match(low.subject, /Only 3 recovery codes left/)
  assert.match(low.text, /Make new codes/)
})

// ---------------------------------------------------------------------------------------------------- TES-846

/** Store a policy that started `days` ago (as if it had been on that long), straight in the level's settings. */
function policySince(level: 'instance' | 'organization' | 'project', roles: string[] | null, graceDays: number, days: number, extra: Record<string, unknown> = {}) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const p = { roles, graceDays, since, updatedAt: since, updatedBy: null, ...extra }
  if (level === 'instance') app.admin.settings.set(INSTANCE_KEY, p)
  else if (level === 'organization') { const o = app.identity.orgs.get(oid)!; app.identity.orgs.update(oid, { settings: { ...o.settings, twoFactor: p } as never }) }
  else app.admin.updateProject(pid, { settings: { twoFactor: p } as never })
  twoFactorChanged(app)
}
const aged = (days: number) => {
  const at = new Date(Date.now() - days * 86_400_000).toISOString()
  app.admin.db.prepare('UPDATE memberships SET created_at = ?').run(at)
  app.admin.db.prepare('UPDATE organization_members SET created_at = ?').run(at)
  app.admin.db.prepare("UPDATE users SET created_at = ? WHERE email <> 'owner@sec.test'").run(at)
}
const sourceOf = (u: { id: string }, level: string) => { twoFactorChanged(app); return requirementFor(app, app.admin.userById(u.id)!).sources.find((s) => s.level === level) }
const dayMs = 86_400_000

test('TES-846: a role the policy covers, taken later, gets the whole grace period (not overdue at once)', async () => {
  const late = await h.member('late@tf.test', 'viewer')
  aged(60) // everyone joined 60 days ago; the policies below started 30 days ago with 14 days of grace
  // The server: made an instance admin today.
  policySince('instance', ['admin'], 14, 30)
  assert.equal(requirementFor(app, app.admin.userById(late.user.id)!).required, false, 'not an instance admin yet')
  app.admin.updateUser(late.user.id, { isInstanceAdmin: true })
  let s = sourceOf(late.user, 'instance')!
  assert.ok(Math.abs(Date.parse(s.deadline) - (Date.now() + 14 * dayMs)) < 60_000, `the deadline counts from becoming an admin: ${s.deadline}`)
  const r = requirementFor(app, app.admin.userById(late.user.id)!)
  assert.equal(r.state, 'grace')
  assert.equal(r.daysLeft, 14, 'day one of 14 shows 14')
  // The compliance view agrees.
  const inst = await call('GET', '/v1/instance/two-factor')
  assert.equal(inst.json.people.find((p: any) => p.email === 'late@tf.test').state, 'grace')
  app.admin.updateUser(late.user.id, { isInstanceAdmin: false })
  // A policy of everyone counts from the account, whatever the role: the old account is past it.
  policySince('instance', null, 14, 30)
  assert.equal(requirementFor(app, app.admin.userById(late.user.id)!).state, 'overdue')
  assert.equal((await call('PATCH', '/v1/instance/two-factor', { body: { required: false } })).status, 200)

  // The project: a viewer made editor today, under a policy of editors that started 30 days ago.
  policySince('project', ['editor'], 7, 30)
  assert.equal(requirementFor(app, app.admin.userById(late.user.id)!).required, false)
  const role = await call('PATCH', `/v1/projects/${pid}/members/${late.user.id}`, { body: { role: 'editor' } })
  assert.equal(role.status, 200, role.text)
  s = sourceOf(late.user, 'project')!
  assert.ok(Math.abs(Date.parse(s.deadline) - (Date.now() + 7 * dayMs)) < 60_000, `from the role change: ${s.deadline}`)
  assert.equal(requirementFor(app, app.admin.userById(late.user.id)!).state, 'grace')
  const proj = await call('GET', `/v1/projects/${pid}/two-factor`)
  assert.equal(proj.json.people.find((p: any) => p.email === 'late@tf.test').state, 'grace')
  // The same role again changes nothing; the editor who has had the role all along is overdue.
  await call('PATCH', `/v1/projects/${pid}/members/${late.user.id}`, { body: { role: 'editor' } })
  assert.equal(sourceOf(late.user, 'project')!.deadline, s.deadline)
  assert.equal(requirementFor(app, app.admin.userById(editor.user.id)!).state, 'overdue')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/two-factor`, { body: { required: false } })).status, 200)

  // The organization: a member made developer today.
  policySince('organization', ['developer'], 7, 30)
  const orgRole = await call('PATCH', `/v1/organizations/${oid}/members/${late.user.id}`, { body: { role: 'developer' } })
  assert.equal(orgRole.status, 200, orgRole.text)
  s = sourceOf(late.user, 'organization')!
  assert.ok(Math.abs(Date.parse(s.deadline) - (Date.now() + 7 * dayMs)) < 60_000, `from the role change: ${s.deadline}`)
  assert.equal((await call('PATCH', `/v1/organizations/${oid}/two-factor`, { body: { required: false } })).status, 200)
})

test('TES-846: the members export follows the two-factor filter (admins only)', async () => {
  const on = await call('GET', `/v1/projects/${pid}/members/export?format=json&twoFactor=on`)
  assert.equal(on.status, 200, on.text)
  assert.ok(on.json.members.length >= 1 && on.json.members.every((m: any) => m.twoFactor === true), 'the owner set it up')
  const off = await call('GET', `/v1/projects/${pid}/members/export?format=json&twoFactor=off`)
  assert.ok(off.json.members.some((m: any) => m.email === 'editor@tf.test') && off.json.members.every((m: any) => m.twoFactor === false))
  assert.equal(on.json.count + off.json.count, (await call('GET', `/v1/projects/${pid}/members/export?format=json`)).json.count)
  const csv = await call('GET', `/v1/projects/${pid}/members/export?format=csv&twoFactor=off`)
  assert.equal(csv.status, 200)
  assert.ok(!/owner@sec\.test/.test(csv.text) && /editor@tf\.test/.test(csv.text))
  assert.equal((await call('GET', `/v1/projects/${pid}/members/export?twoFactor=maybe`)).status, 400)
  const reader = await h.member('reader@tf.test', 'editor')
  const denied = await call('GET', `/v1/projects/${pid}/members/export?twoFactor=off`, as(reader))
  assert.equal(denied.status, 403, 'only project admins see who has two-factor authentication')
  assert.equal(events('member.exported')[0].details.twoFactor, 'off')
})

test('TES-846: the demo policy starts its grace period again every third of it; a change through the API makes it ordinary', async () => {
  policySince('project', ['editor'], 90, 400, { demo: true })
  const r = requirementFor(app, app.admin.userById(editor.user.id)!)
  assert.equal(r.state, 'grace', '400 days after the seed the demo still waits')
  assert.ok(r.daysLeft! > 60 && r.daysLeft! <= 90, String(r.daysLeft))
  const view = await call('GET', `/v1/projects/${pid}/two-factor`)
  assert.equal(view.json.policy.demo, true)
  const saved = await call('PATCH', `/v1/projects/${pid}/two-factor`, { body: { graceDays: 30 } })
  assert.equal(saved.status, 200, saved.text)
  assert.equal(saved.json.policy.demo, undefined, 'an ordinary policy now')
  assert.equal((app.project(pid).settings as any).twoFactor.demo, undefined)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/two-factor`, { body: { required: false } })).status, 200)
})

test('TES-853: a role change applies at once (the cached answer does not wait out its 30 seconds)', async () => {
  const promoted = await h.member('promoted@tf.test', 'viewer')
  const now = () => requirementFor(app, app.admin.userById(promoted.user.id)!).required
  // The project: a policy of editors; the viewer's answer is cached, then the role changes through the API.
  policySince('project', ['editor'], 7, 1)
  assert.equal(now(), false, 'a viewer is not covered (and the answer is cached)')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/members/${promoted.user.id}`, { body: { role: 'editor' } })).status, 200)
  assert.equal(now(), true, 'made editor: covered at once')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/members/${promoted.user.id}`, { body: { role: 'viewer' } })).status, 200)
  assert.equal(now(), false, 'back to viewer: free at once')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/two-factor`, { body: { required: false } })).status, 200)
  // The organization: a policy of developers.
  policySince('organization', ['developer'], 7, 1)
  assert.equal(now(), false)
  assert.equal((await call('PATCH', `/v1/organizations/${oid}/members/${promoted.user.id}`, { body: { role: 'developer' } })).status, 200)
  assert.equal(now(), true, 'made developer: covered at once')
  assert.equal((await call('PATCH', `/v1/organizations/${oid}/two-factor`, { body: { required: false } })).status, 200)
  // The server: a policy of instance admins.
  policySince('instance', ['admin'], 7, 1)
  assert.equal(now(), false)
  app.admin.updateUser(promoted.user.id, { isInstanceAdmin: true })
  assert.equal(now(), true, 'made an instance admin: covered at once')
  app.admin.updateUser(promoted.user.id, { isInstanceAdmin: false })
  assert.equal(now(), false)
  assert.equal((await call('PATCH', `/v1/instance/two-factor`, { body: { required: false } })).status, 200)
})
