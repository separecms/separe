// TES-530, the independent review of review/emails: the defects it found, each pinned by a test.
//  1. a read-only agent never changes a person's email switches (call_api /v1/auth/notifications, TES-645); "See as" cannot reach them
//  2. several hosts on one database: one disk episode per host and data path
//  3. a short-lived token is not "expiring soon" the moment it is created; organization tokens, disabled people,
//     suspended organizations
//  4. a scheduled release's failure goes to who scheduled it
//  5. approval emails: never the task title in the subject; the body names it only for people who may read the document;
//     organization administrators in the fallback
//  6. list_email_messages knows every source
//  7. the invitation limit counts the email log (case, +tags, organizations), resends have their own allowance, 429 has Retry-After
// and the minor ones: episodes retried after a failed send, the quota switch only for organization administrators,
// orphaned rows, the automation-paused opt-out, the failed-publish error hidden with the title.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MemoryTransport } from '../src/email/mailer.ts'
import { automations } from '../src/automations/service.ts'
import { automationAlerts } from '../src/automations/alerts.ts'
import { releases } from '../src/releases/service.ts'
import { runNotices, approvers, notifyPublishFailed } from '../src/email/notices.ts'
import { wantsEmail } from '../src/email/notifications.ts'
import { SOURCES } from '../src/email/store.ts'
import './all-modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const { app, call, pid } = h
const mail = new MemoryTransport()
app.identity.mailer.transport = mail // the pipeline stays: invitations are counted in the email log
const V = `/v1/projects/${pid}`
const P = `/p/${pid}/v1`
const DAY = 864e5
const GB = 1024 ** 3
const ok = async (p: Promise<{ status: number; text: string; json: any }>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const settle = () => new Promise((r) => setTimeout(r, 40))
const sentTo = (addr: string, tag?: string) => mail.sent.filter((m) => [m.to].flat().includes(addr) && (!tag || m.tag === tag))
const owner = app.admin.userByEmail('owner@sec.test')!
const noDisk = { disk: () => null }
let rpcId = 0
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })).json
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}

let editor: Awaited<ReturnType<typeof h.member>>
let scheduler: Awaited<ReturnType<typeof h.member>>

test('setup', async () => {
  await ok(call('POST', `${V}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'body', type: 'string' }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  ] } } }))
  editor = await h.member('editor@review.test', 'editor')
  scheduler = await h.member('scheduler@review.test', 'editor')
})

// ------------------------------------------------------------------------------------------------ 1. agents and See as

test('agents: a read-only credential is refused (the reviewer\'s probe); a project token acts for nobody', async () => {
  const reader = await ok(call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'reader', permissions: ['content:read'] } }))
  const r = await tool(reader.secret, 'call_api', { path: '/v1/auth/notifications' })
  assert.ok(r.ok, JSON.stringify(r.data))
  assert.equal(r.data.email['server.alerts'], true)
  const w = await tool(reader.secret, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { email: { 'server.alerts': false, 'tokens.expiring': false } } })
  assert.equal(w.ok, false)
  assert.equal(w.data.code, 'forbidden')
  assert.equal(w.data.hint, 'A read-only credential cannot change notification settings; use Account › Notifications or a credential with write access')
  assert.equal(wantsEmail(app, owner.id, 'server.alerts'), true)
  const projectToken = await h.token(['content:read', 'content:write', 'admin'])
  for (const method of ['GET', 'PATCH']) {
    const d = await tool(projectToken, 'call_api', { method, path: '/v1/auth/notifications', ...(method === 'PATCH' ? { body: { email: { 'server.alerts': false } } } : {}) })
    assert.equal(d.ok, false, method)
    assert.equal(d.data.code, 'forbidden')
    assert.match(d.data.hint, /personal agent token/)
  }
  assert.equal(wantsEmail(app, owner.id, 'server.alerts'), true)
})

const auditOf = () => {
  ;(app.admin.db as unknown as { flush?: () => void }).flush?.()
  return (app.admin.db.prepare("SELECT details, via FROM audit_log WHERE action = 'user.notifications_updated' ORDER BY ts, id").all() as { details: string; via: string | null }[]).map((r) => ({ ...JSON.parse(r.details), via: r.via }))
}

test('agents: a personal agent token with write access changes its person\'s switches, recorded with via mcp and the credential; the HTTP path records it too', async () => {
  const full = await ok(call('POST', '/v1/auth/agent-tokens', { ...editor, body: { label: 'Editor laptop' } }))
  const w = await tool(full.secret, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { email: { 'tasks.approval': false } } })
  assert.ok(w.ok, JSON.stringify(w.data))
  assert.equal(w.data.email['tasks.approval'], false)
  assert.equal(wantsEmail(app, editor.user.id, 'tasks.approval'), false)
  const last = auditOf().find((e) => e.credential?.id === full.token.id)!
  assert.ok(last, 'recorded')
  assert.equal(last.via, 'mcp')
  assert.deepEqual([last.credential.kind, last.credential.label, last.email['tasks.approval']], ['personal', 'Editor laptop', false])
  assert.equal((await tool(full.secret, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { email: { 'nope.kind': false } } })).data.code, 'bad_request')
  assert.ok((await tool(full.secret, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { email: { 'tasks.approval': true } } })).ok)
  // "Ask before every change" holds it for a person.
  const careful = await ok(call('POST', '/v1/auth/agent-tokens', { ...editor, body: { label: 'Careful', policy: { requireApproval: ['writes'] } } }))
  const held = await tool(careful.secret, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { email: { 'tasks.approval': false } } })
  assert.equal(held.data.status, 'approval_required', JSON.stringify(held.data))
  assert.equal(wantsEmail(app, editor.user.id, 'tasks.approval'), true)
  // A person in the Studio: recorded too.
  await ok(call('PATCH', '/v1/auth/notifications', { body: { email: { 'tokens.expiring': false } } }))
  assert.ok(auditOf().some((e) => !e.credential && e.email['tokens.expiring'] === false), 'the Studio change is recorded')
  await ok(call('PATCH', '/v1/auth/notifications', { body: { email: { 'tokens.expiring': true } } }))
})

test('agents: an OAuth connection with write access changes the switches; one that only reads is refused', async () => {
  const REDIRECT = 'http://127.0.0.1:43111/callback'
  const clientId = (await call('POST', '/oauth/register', { anonymous: true, body: { client_name: 'Claude Code', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })).json.client_id as string
  const { createHash, randomBytes } = await import('node:crypto')
  const connect = async (permissions: string[]) => {
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', scope: 'content:read content:write', resource: `http://cms.test/mcp?project=${pid}` })
    const a = await call('GET', `/oauth/authorize?${q}`, { anonymous: true })
    assert.equal(a.status, 302, a.text)
    const requestId = new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
    const approved = await call('POST', `/v1/oauth/requests/${encodeURIComponent(requestId)}/approve`, { ...scheduler, body: { organizations: '*', permissions } })
    assert.equal(approved.status, 200, approved.text)
    const code = new URL(approved.json.redirectTo).searchParams.get('code')!
    const tok = await h.http.request('http://cms.test/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId }).toString() })
    return ((await tok.json()) as { access_token: string }).access_token
  }
  const writer = await connect(['content:write'])
  const w = await tool(writer, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { email: { 'submissions.assigned': false } } })
  assert.ok(w.ok, JSON.stringify(w.data))
  assert.equal(wantsEmail(app, scheduler.user.id, 'submissions.assigned'), false)
  const last = auditOf().find((e) => /Claude Code/.test(e.credential?.label ?? ''))!
  assert.ok(last, JSON.stringify(auditOf()))
  assert.equal(last.via, 'mcp')
  assert.equal(last.email['submissions.assigned'], false)
  const readerOnly = await connect([])
  const r = await tool(readerOnly, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { email: { 'submissions.assigned': true } } })
  assert.equal(r.ok, false, JSON.stringify(r.data))
  assert.match(r.data.hint, /read-only credential/)
  assert.equal(wantsEmail(app, scheduler.user.id, 'submissions.assigned'), false)
})

test('"See as another user" cannot read or change that user\'s switches', async () => {
  const s = await call('POST', '/v1/see-as', { body: { userId: editor.user.id } })
  assert.equal(s.status, 201, s.text)
  try {
    for (const [method, body] of [['GET', undefined], ['PATCH', { email: { 'tasks.approval': false } }]] as const) {
      const r = await call(method, '/v1/auth/notifications', { body })
      assert.equal(r.status, 403, r.text)
      assert.equal(r.json.error.code, 'see_as_account_protected')
    }
  } finally { await call('DELETE', '/v1/see-as') }
  assert.equal(wantsEmail(app, editor.user.id, 'tasks.approval'), true)
})

test('the organization quota switch is only for people who administer an organization', async () => {
  const mine = await ok(call('GET', '/v1/auth/notifications'))
  const administers = app.identity.orgs.forUser(owner.id).some((o) => o.role === 'administrator')
  assert.equal(mine.kinds.some((k: any) => k.id === 'organizations.quota'), administers)
  assert.ok(mine.kinds.some((k: any) => k.id === 'server.alerts'))
  // An instance admin who administers no organization: server alerts, no quotas.
  const root2 = await h.member('root2@review.test', 'viewer')
  app.admin.updateUser(root2.user.id, { isInstanceAdmin: true })
  for (const o of app.identity.orgs.forUser(root2.user.id)) if (o.role === 'administrator') app.identity.orgs.setMember(o.organization.id, root2.user.id, 'member')
  const theirs = await ok(call('GET', '/v1/auth/notifications', root2))
  assert.ok(theirs.kinds.some((k: any) => k.id === 'server.alerts'))
  assert.ok(!theirs.kinds.some((k: any) => k.id === 'organizations.quota'))
  // Made an administrator of an organization: the switch appears.
  const o = app.identity.orgs.create({ name: 'Root2 Org', slug: 'root2-org' })
  app.identity.orgs.setMember(o.id, root2.user.id, 'administrator')
  assert.ok((await ok(call('GET', '/v1/auth/notifications', root2))).kinds.some((k: any) => k.id === 'organizations.quota'))
})

// ------------------------------------------------------------------------------------------------ 2. disks of several hosts

test('two hosts on one database: one email for the low disk, naming its host, not one an hour', async () => {
  const hostA = () => ({ free: 1 * GB, total: 40 * GB, path: '/a', host: 'web-a' })
  const hostB = () => ({ free: 20 * GB, total: 40 * GB, path: '/b', host: 'web-b' })
  let t = Date.now()
  for (let hour = 0; hour < 4; hour++) {
    await runNotices(app, t, { disk: hostA })
    await runNotices(app, t + 1, { disk: hostB })
    t += 3600_000
  }
  await settle()
  const m = sentTo('owner@sec.test', 'server.disk')
  assert.equal(m.length, 1)
  assert.match(m[0].subject, /· web-a$/)
  assert.ok(m[0].text.includes('web-a'))
})

test('a disk episode whose email could not be logged is tried again on the next check', async () => {
  const disk = () => ({ free: 1 * GB, total: 40 * GB, path: '/c', host: 'web-c' })
  const send = app.email.send.bind(app.email)
  app.email.send = (async () => { throw new Error('database busy') }) as never
  try { await runNotices(app, Date.now(), { disk }) } finally { app.email.send = send }
  assert.equal(sentTo('owner@sec.test', 'server.disk').filter((m) => m.subject.endsWith('web-c')).length, 0)
  await runNotices(app, Date.now() + 1000, { disk })
  await settle()
  assert.equal(sentTo('owner@sec.test', 'server.disk').filter((m) => m.subject.endsWith('web-c')).length, 1)
})

// ------------------------------------------------------------------------------------------------ 3. tokens

test('expiring tokens: not right after a short-lived token is made; organization tokens; disabled people and suspended organizations get nothing', async () => {
  const before = mail.sent.length
  await ok(call('POST', '/v1/auth/agent-tokens', { ...editor, body: { label: 'Short', expiresInDays: 3 } }))
  await runNotices(app, Date.now(), noDisk)
  await settle()
  assert.equal(mail.sent.slice(before).filter((m) => m.tag === 'tokens.expiring').length, 0, 'a token made to live 3 days is not news')

  const org = app.identity.orgs.create({ name: 'Tokens Org', slug: 'tokens-org' })
  const orgAdmin = app.admin.createUser({ email: 'orgadmin@review.test', name: 'Org admin', status: 'active' })
  app.identity.orgs.setMember(org.id, orgAdmin.id, 'administrator')
  const gone = app.admin.createUser({ email: 'gone@review.test', name: 'Left', status: 'active' }) // created the token, is no administrator
  app.identity.orgs.createToken({ organizationId: org.id, label: 'CI deploys', role: 'developer', createdBy: gone.id, expiresAt: new Date(Date.now() + 30 * DAY).toISOString() })
  const disabled = app.admin.createUser({ email: 'disabled@review.test', name: 'Disabled', status: 'disabled' })
  const { agents } = await import('../src/agent/index.ts')
  agents(app).credentials.createPersonal({ userId: disabled.id, label: 'Old', scope: 'organizations', expiresAt: new Date(Date.now() + 30 * DAY).toISOString() })
  const susp = app.identity.orgs.create({ name: 'Suspended Org', slug: 'suspended-org' })
  const suspAdmin = app.admin.createUser({ email: 'suspadmin@review.test', name: 'Susp admin', status: 'active' })
  app.identity.orgs.setMember(susp.id, suspAdmin.id, 'administrator')
  app.identity.orgs.createToken({ organizationId: susp.id, label: 'Frozen', role: 'developer', createdBy: suspAdmin.id, expiresAt: new Date(Date.now() + 30 * DAY).toISOString() })
  app.identity.orgs.update(susp.id, { suspended: { at: new Date().toISOString(), by: owner.id } })

  await runNotices(app, Date.now() + 25 * DAY, noDisk)
  await settle()
  const toAdmin = sentTo('orgadmin@review.test', 'tokens.expiring')
  assert.equal(toAdmin.length, 1, 'the creator administers nothing there: the organization\'s administrators are told')
  assert.match(toAdmin[0].subject, /CI deploys · Tokens Org$/)
  assert.ok(toAdmin[0].text.includes(`/admin/organizations/${org.id}/settings/tokens`))
  assert.equal(sentTo('gone@review.test').length, 0)
  assert.equal(sentTo('disabled@review.test').length, 0, 'a disabled account gets no mail')
  assert.equal(sentTo('suspadmin@review.test').length, 0, 'a suspended organization sends nothing')
})

// ------------------------------------------------------------------------------------------------ 4. releases

test('a scheduled release that fails emails who scheduled it, not who created it', async () => {
  const project = app.project(pid)
  const ds = app.admin.dataset(pid, 'production')!
  const ctxOf = (u: { id: string }) => ({ project, ds, access: app.identity.userAccess(pid, app.admin.userById(u.id)!)! })
  const svc = releases(app)
  const rel = svc.create(ctxOf(editor.user), { title: 'Spring' }) as any
  const id = rel.id ?? rel.release?.id
  svc.putVersion(ctxOf(editor.user), id, 'r1', { type: 'post', document: { _type: 'post', title: 'Hello' } } as never)
  svc.schedule(ctxOf(scheduler.user), id, { publishAt: new Date(Date.now() + 3600e3).toISOString() })
  await ok(call('POST', `${V}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'body', type: 'string', validation: { required: true } }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  ] } } }))
  const out = svc.runDue(new Date(Date.now() + 7200e3))
  assert.equal(out.releases.find((r) => r.id === id)?.ok, false)
  await settle()
  assert.equal(sentTo('scheduler@review.test', 'publishing.failed').length, 1)
  assert.equal(sentTo('editor@review.test', 'publishing.failed').length, 0)
  assert.match(sentTo('scheduler@review.test', 'publishing.failed')[0].text, /you scheduled it/)
  // Back to the old schema.
  await ok(call('POST', `${V}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'body', type: 'string' }] },
    { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  ] } } }))
})

test('a failed publish whose document the recipient may not read hides the title and the error', async () => {
  const project = app.project(pid)
  const ds = app.admin.dataset(pid, 'production')!
  notifyPublishFailed(app, project, ds, { scheduledBy: editor.user.id, key: 'probe-hidden', action: 'publish', error: 'title "Secret plan" is required', path: 'tasks?tab=schedules', what: () => null })
  await settle()
  const m = sentTo('editor@review.test', 'publishing.failed').find((x) => x.subject.includes('a document'))!
  assert.ok(m, 'sent with a generic name')
  assert.ok(!m.text.includes('Secret plan') && !m.subject.includes('Secret plan'))
})

// ------------------------------------------------------------------------------------------------ 5. approvals

test('approval emails: the subject never has the task title; the body names it only for people who may read the document', async () => {
  const role = await ok(call('POST', `${V}/roles`, { body: { name: 'Pages only', permissions: ['content:read', 'content:write'], types: { read: ['page'], write: ['page'] } } }))
  await h.member('pages@review.test', role.role.id)
  await ok(call('POST', `${P}/data/actions/production`, { body: { actions: [
    { actionType: 'sanity.action.document.create', publishedId: 'secret', attributes: { _type: 'post', title: 'Secret plan' } }, { actionType: 'sanity.action.document.publish', publishedId: 'secret' }] } }))
  const svc = automations(app)
  const ownerA = app.identity.userAccess(pid, owner)!
  const project = app.project(pid)
  svc.save({ access: ownerA, project }, { id: 'review-approval', title: 'Launch review', trigger: { type: 'manual', on: ['document'], types: ['post'] },
    steps: [{ id: 'ok', type: 'approval', with: { title: { expr: '"Publish " + $trigger.document.title + "?"' }, assignees: { roles: ['Pages only', 'editor'] } } }] } as never)
  svc.enable({ access: ownerA, project }, 'review-approval')
  await svc.run({ access: ownerA, project }, 'review-approval', { documentId: 'secret' })
  await settle()
  const scoped = sentTo('pages@review.test', 'tasks.approval')
  assert.equal(scoped.length, 1)
  assert.equal(scoped[0].subject, 'Approval waiting: Launch review · Security')
  assert.ok(!scoped[0].text.includes('Secret plan'), 'a person who cannot read posts does not learn the title')
  const reader = sentTo('editor@review.test', 'tasks.approval')
  assert.equal(reader.length, 1)
  assert.equal(reader[0].subject, 'Approval waiting: Launch review · Security')
  assert.ok(reader[0].text.includes('Publish Secret plan?'))
  const rows = app.email.store.listMessages({ projectId: pid, source: ['notification'], limit: 50 }) as unknown as { subject: string }[]
  assert.ok(rows.length >= 2 && rows.every((r) => !r.subject.includes('Secret plan')), 'the email log never shows the title')
})

test('approval fallback: with no project owner or admin, the organization\'s administrators who may decide', async () => {
  const org = app.identity.orgs.create({ name: 'Fallback Org', slug: 'fallback-org' })
  const orgAdmin = app.admin.createUser({ email: 'fallback-admin@review.test', name: 'FA', status: 'active' })
  app.identity.orgs.setMember(org.id, orgAdmin.id, 'administrator')
  const someone = app.admin.createUser({ email: 'someone@review.test', name: 'S', status: 'active' })
  const p2 = app.admin.createProject({ name: 'Ownerless', ownerId: someone.id, organizationId: org.id })
  app.admin.removeMember(p2.id, someone.id)
  app.admin.setMember(p2.id, someone.id, 'editor')
  assert.deepEqual(approvers(app, p2.id, { roles: ['translator'] }).map((u) => u.email), ['fallback-admin@review.test'])
})

// ------------------------------------------------------------------------------------------------ 6. sources

test('list_email_messages accepts every source of the log', async () => {
  const t = await h.token(['email:read', 'content:read'])
  const list = await call('POST', '/mcp?toolsets=all', { token: t, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/list' } })
  const def = list.json.result.tools.find((x: any) => x.name === 'list_email_messages')
  const en = def.inputSchema.properties.source.enum ?? def.inputSchema.properties.source.items?.enum
  assert.deepEqual([...en].sort(), [...SOURCES].sort())
  for (const source of ['system', 'notification']) assert.ok((await tool(t, 'list_email_messages', { source: [source] })).ok, source)
})

// ------------------------------------------------------------------------------------------------ 7. invitations

test('invitation limit: counted in the email log across case and +tags; resends have their own allowance; organizations too; 429 has Retry-After', async () => {
  const inv = (email: string) => call('POST', `${V}/invitations`, { body: { email, role: 'viewer' } })
  for (const email of ['Ann@review.test', 'ann+1@review.test', 'ANN+2@Review.test', 'ann@review.test', 'ann+x@review.test']) assert.ok((await inv(email)).status < 300, email)
  const r = await inv('ann+6@review.test')
  assert.equal(r.status, 429, r.text)
  assert.equal(r.json.error.code, 'rate_limited')
  assert.ok(Number(r.headers.get('retry-after')) > 0)
  // The counting is in the log, not in this process's memory: a fresh limiter changes nothing.
  ;(app.identity as any).limits = { ...(app.identity as any).limits }
  assert.equal((await inv('ann+7@review.test')).status, 429)

  // Resends of one invitation: their own allowance of 3 an hour.
  const b = await ok(inv('bob@review.test'))
  const iid = b.invitation.id
  for (let i = 0; i < 3; i++) assert.ok((await call('POST', `${V}/invitations/${iid}/resend`)).status < 300, `resend ${i}`)
  const fourth = await call('POST', `${V}/invitations/${iid}/resend`)
  assert.equal(fourth.status, 429, fourth.text)
  assert.ok(Number(fourth.headers.get('retry-after')) > 0)
  assert.ok((await inv('carol@review.test')).status < 300, 'other addresses are not limited')

  // Organizations count their own invitations.
  const org = app.identity.orgs.list().find((o) => o.id === app.project(pid).organizationId)!
  const oinv = (email: string) => call('POST', `/v1/organizations/${org.id}/members`, { body: { email, role: 'member' } })
  for (let i = 0; i < 5; i++) assert.ok((await oinv(`dan+${i}@review.test`)).status < 300, `org ${i}`)
  assert.equal((await oinv('DAN@review.test')).status, 429)
})

// ------------------------------------------------------------------------------------------------ minor

test('automation paused: an owner who turned automation alerts off gets nothing, the others do', async () => {
  const admin2 = await h.member('admin2@review.test', 'admin')
  await ok(call('PATCH', '/v1/auth/notifications', { ...admin2, body: { email: { 'automations.alert': false } } }))
  automationAlerts(app).paused(app.project(pid), 'review-approval', 'Launch review', { code: 'run_as_lost', message: 'Jane left the project.', at: new Date().toISOString() })
  await automationAlerts(app).idle()
  assert.equal(sentTo('owner@sec.test', 'automation.paused').length, 1)
  assert.equal(sentTo('admin2@review.test', 'automation.paused').length, 0)
})

test('deleting a person or an organization removes their notification rows', async () => {
  const u = app.admin.createUser({ email: 'temp@review.test', name: 'Temp', status: 'active' })
  app.admin.settings.set(`notify:${u.id}`, { email: { 'tasks.approval': false } })
  const r = await call('DELETE', `/v1/instance/users/${u.id}`)
  assert.ok(r.status < 300, r.text)
  assert.equal(app.admin.settings.raw(`notify:${u.id}`, { fresh: true }), undefined)

  const org = app.identity.orgs.create({ name: 'Doomed', slug: 'doomed', quotas: { storageBytes: 100 } })
  await runNotices(app, Date.now(), { disk: () => null, usage: { storageBytes: () => 95 } })
  assert.ok(app.admin.settings.raw(`notice:quota:${org.id}:storageBytes`, { fresh: true }))
  const d = await call('DELETE', `/v1/organizations/${org.id}`)
  assert.ok(d.status < 300, d.text)
  assert.equal(app.admin.settings.raw(`notice:quota:${org.id}:storageBytes`, { fresh: true }), undefined)
})
