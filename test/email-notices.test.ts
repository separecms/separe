// TES-530: the review of every email. A person's notification switches (HTTP and MCP, with their denials), the notices
// that were missing (approvals waiting, failed scheduled publishing, expiring tokens, the disk almost full, quotas near
// their limit), the links that name the dataset, the alert recipients who can open what they are told about, and the
// invitation rate limit. Mail goes to an in-memory transport; nothing leaves the process.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MemoryTransport, type EmailMessage } from '../src/email/mailer.ts'
import { automations } from '../src/automations/service.ts'
import { releases } from '../src/releases/service.ts'
import { runNotices, approvers } from '../src/email/notices.ts'
import { wantsEmail, NOTIFICATION_KINDS } from '../src/email/notifications.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on

const h = await securityHarness()
test.after(() => h.cleanup())
const { app, call, pid } = h
const mail = new MemoryTransport()
app.identity.mailer.transport = mail // the pipeline stays: invitations are counted in the email log
const P = `/p/${pid}/v1`
const V = `/v1/projects/${pid}`
type Auth = { token?: string; cookie?: string; csrf?: string }
const ok = async (p: Promise<{ status: number; text: string; json: any }>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const settle = () => new Promise((r) => setTimeout(r, 30))
const sentTo = (addr: string, tag?: string) => mail.sent.filter((m) => [m.to].flat().includes(addr) && (!tag || m.tag === tag))
const log = (projectId: string | null, source: string) => app.email.store.listMessages({ projectId, source: [source], limit: 200 }) as unknown as { to: string[]; subject: string; tag: string | null; source: string; ref: any }[]
const owner = app.admin.userByEmail('owner@sec.test')!

let editor: Awaited<ReturnType<typeof h.member>>
let editor2: Awaited<ReturnType<typeof h.member>>
let viewer: Awaited<ReturnType<typeof h.member>>

test('setup: an editor, a second editor, a viewer and a schema', async () => {
  editor = await h.member('editor@notices.test', 'editor')
  editor2 = await h.member('editor2@notices.test', 'editor')
  viewer = await h.member('viewer@notices.test', 'viewer')
  await ok(call('POST', `${V}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }] }] } } }))
})

// ------------------------------------------------------------------------------------------------ notification settings

test('notification settings: each person reads and changes their own; kinds of admins only for admins; bad input and other principals are refused', async () => {
  const mine = await ok(call('GET', '/v1/auth/notifications'))
  assert.ok(mine.kinds.every((k: any) => k.email === true), 'every kind is on by default')
  assert.ok(mine.kinds.some((k: any) => k.id === 'server.alerts'), 'the instance admin sees server alerts')
  const theirs = await ok(call('GET', '/v1/auth/notifications', editor))
  assert.ok(!theirs.kinds.some((k: any) => k.id === 'server.alerts' || k.id === 'organizations.quota'), 'not for people who do not run the server or an organization')
  assert.ok(theirs.kinds.some((k: any) => k.id === 'tasks.approval'))

  const off = await ok(call('PATCH', '/v1/auth/notifications', { ...editor2, body: { email: { 'tasks.approval': false } } }))
  assert.equal(off.email['tasks.approval'], false)
  assert.equal(wantsEmail(app, editor2.user.id, 'tasks.approval'), false)
  assert.equal(wantsEmail(app, editor.user.id, 'tasks.approval'), true, 'one person\'s switch is theirs alone')
  assert.equal((await ok(call('GET', '/v1/auth/notifications', editor2))).email['tasks.approval'], false)

  for (const body of [{}, { email: { 'nope.kind': false } }, { email: { 'tasks.approval': 'no' } }, { email: [] }]) {
    const r = await call('PATCH', '/v1/auth/notifications', { ...editor, body })
    assert.equal(r.status, 400, JSON.stringify(body))
    assert.equal(r.json.error.code, 'bad_request')
    assert.ok(r.json.error.hint)
  }
  assert.equal((await call('GET', '/v1/auth/notifications', { anonymous: true })).status, 401)
  const token = await h.token(['content:read'])
  assert.equal((await call('GET', '/v1/auth/notifications', { token })).status, 401)
  assert.equal((await call('PATCH', '/v1/auth/notifications', { token, body: { email: { 'tasks.approval': false } } })).status, 401)
  assert.throws(() => wantsEmail(app, editor.user.id, 'made.up'), /Unknown notification kind/)
  assert.ok(NOTIFICATION_KINDS.every((k) => /^[a-z]+\.[a-z]+$/.test(k.id)), 'kinds are <area>.<event>')
})

test('notification settings over MCP: a personal agent token with write access reads and changes its person\'s; a project token acts for nobody', async () => {
  const pat = await ok(call('POST', '/v1/auth/agent-tokens', { ...editor, body: { label: 'agent' } }))
  let id = 0
  const tool = async (token: string, name: string, args: Record<string, unknown>) => {
    const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } } })).json
    if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}` } }
    const parsed = JSON.parse(r.result.content[0].text)
    return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
  }
  const read = await tool(pat.secret, 'call_api', { path: '/v1/auth/notifications' })
  assert.ok(read.ok, JSON.stringify(read.data))
  assert.equal(read.data.email['submissions.assigned'], true)
  assert.ok((await tool(pat.secret, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { email: { 'submissions.assigned': false } } })).ok)
  assert.equal(wantsEmail(app, editor.user.id, 'submissions.assigned'), false)
  assert.ok((await tool(pat.secret, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { email: { 'submissions.assigned': true } } })).ok)
  assert.equal(wantsEmail(app, editor.user.id, 'submissions.assigned'), true)
  const projectToken = await h.token(['content:read', 'admin'])
  const denied = await tool(projectToken, 'call_api', { path: '/v1/auth/notifications' })
  assert.equal(denied.ok, false)
  assert.equal(denied.data.code, 'forbidden')
  assert.match(denied.data.hint, /personal agent token/)
  assert.equal((await tool(projectToken, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { email: { 'submissions.assigned': false } } })).ok, false)
  assert.equal(wantsEmail(app, editor.user.id, 'submissions.assigned'), true)
})

// ------------------------------------------------------------------------------------------------ approvals

test('approval waiting: its assignees get one email each with the Tasks link; not those who turned it off, not other roles; nobody named falls back to owners and admins', async () => {
  const svc = automations(app)
  const ownerA = app.identity.userAccess(pid, owner)!
  const project = app.project(pid)
  const flow = (id: string, assignees: Record<string, unknown>) => {
    svc.save({ access: ownerA, project }, { id, title: `Review ${id}`, trigger: { type: 'manual' }, steps: [{ id: 'ok', type: 'approval', with: { title: 'Ship the spring sale?', assignees } }] } as never)
    svc.enable({ access: ownerA, project }, id)
  }
  flow('approve-editors', { roles: ['editor'] })
  const r = await svc.run({ access: ownerA, project }, 'approve-editors', {})
  assert.equal(r.status, 'waiting')
  await settle()
  const toEditor = sentTo('editor@notices.test', 'tasks.approval')
  assert.equal(toEditor.length, 1)
  assert.equal(toEditor[0].subject, 'Approval waiting: Review approve-editors · Security') // never the task title
  assert.ok(toEditor[0].text.includes('Ship the spring sale?'), 'no document: the body names the task')
  assert.ok(toEditor[0].text.includes(`http://cms.test/admin/p/${pid}/production/inbox/tasks/${encodeURIComponent(r.waiting!.taskId!)}`), toEditor[0].text)
  assert.ok(toEditor[0].text.includes('http://cms.test/admin/account/notifications'), 'it says where to turn it off')
  assert.equal(sentTo('editor2@notices.test', 'tasks.approval').length, 0, 'editor2 turned approvals off')
  assert.equal(sentTo('viewer@notices.test', 'tasks.approval').length, 0, 'not an assignee')
  assert.equal(sentTo('owner@sec.test', 'tasks.approval').length, 0, 'owners may decide, but are not named')
  const row = log(pid, 'notification').find((m) => m.tag === 'tasks.approval')!
  assert.ok(row, 'in the project\'s email log as a notification')
  // A role nobody has: the owners and admins hear about it, so the approval does not time out unseen.
  flow('approve-nobody', { roles: ['translator'] })
  await svc.run({ access: ownerA, project }, 'approve-nobody', {})
  await settle()
  assert.equal(sentTo('owner@sec.test', 'tasks.approval').length, 1)
  assert.deepEqual(approvers(app, pid, { users: ['VIEWER@notices.test'] }).map((u) => u.email), ['viewer@notices.test'], 'by email, case-insensitive')
})

// ------------------------------------------------------------------------------------------------ scheduled publishing

test('a failed scheduled publish emails the person who scheduled it, with the document title they may read; not after they left', async () => {
  const actions = (auth: Auth, list: unknown[]) => ok(call('POST', `${P}/data/actions/production`, { ...auth, body: { actions: list } }))
  await actions(editor, [{ actionType: 'sanity.action.document.create', publishedId: 's1', attributes: { _type: 'post', title: 'Spring sale' } }, { actionType: 'sanity.action.document.publish', publishedId: 's1' }])
  await actions(editor, [{ actionType: 'sanity.action.document.edit', publishedId: 's1', patch: { set: { title: 'Spring sale v2' } } }, { actionType: 'sanity.action.document.edit', publishedId: 's1', patch: { unset: ['title'] } }])
  await actions(editor, [{ actionType: 'sanity.action.document.edit', publishedId: 's1', patch: { set: { title: 'Spring sale v2' } } }])
  // A draft that fails validation when the schedule runs: the title goes again just before.
  await ok(call('POST', `${P}/schedules/production`, { ...editor, body: { documentId: 's1', action: 'publish', at: new Date(Date.now() + 3600e3).toISOString() } }))
  await actions(editor, [{ actionType: 'sanity.action.document.edit', publishedId: 's1', patch: { unset: ['title'] } }])
  const run = releases(app).runDue(new Date(Date.now() + 7200e3))
  assert.equal(run.schedules.length, 1)
  assert.equal(run.schedules[0].ok, false)
  await settle()
  const m = sentTo('editor@notices.test', 'publishing.failed')
  assert.equal(m.length, 1)
  assert.match(m[0].subject, /^Scheduled publish failed: .* · Security$/)
  assert.ok(m[0].text.includes(`/admin/p/${pid}/production/inbox?tab=tasks&view=schedules`))
  assert.equal(sentTo('owner@sec.test', 'publishing.failed').length, 0, 'only the person who scheduled it')

  // Someone who left the project gets nothing.
  await ok(call('POST', `${P}/schedules/production`, { ...editor2, body: { documentId: 's1', action: 'publish', at: new Date(Date.now() + 3600e3).toISOString() } }))
  await ok(call('DELETE', `${V}/members/${editor2.user.id}`))
  releases(app).runDue(new Date(Date.now() + 7200e3))
  await settle()
  assert.equal(sentTo('editor2@notices.test', 'publishing.failed').length, 0)
})

// ------------------------------------------------------------------------------------------------ periodic notices

test('expiring tokens: one email per token to its owner or creator, 7 days ahead, never twice', async () => {
  const soon = await ok(call('POST', '/v1/auth/agent-tokens', { ...editor, body: { label: 'Claude Desktop', expiresInDays: 30 } }))
  await ok(call('POST', '/v1/auth/agent-tokens', { ...editor, body: { label: 'Later', expiresInDays: 60 } }))
  const inst = await ok(call('POST', '/v1/instance/tokens', { body: { currentPassword: 'owner-password-1', label: 'Monitoring', scope: 'ops', expiresInDays: 32 } }))
  // 25 days later: the first and the server token expire within the week, the other one does not.
  const later = Date.now() + 25 * 864e5
  await runNotices(app, later, { disk: () => null })
  await runNotices(app, later, { disk: () => null })
  await settle()
  const toEditor = sentTo('editor@notices.test', 'tokens.expiring')
  assert.deepEqual(toEditor.map((m) => m.subject), [`Token expires on ${soon.token.expiresAt.slice(0, 10)}: Claude Desktop · your account`])
  assert.ok(toEditor[0].text.includes('http://cms.test/admin/account/connections'))
  const toOwner = sentTo('owner@sec.test', 'tokens.expiring')
  assert.equal(toOwner.length, 1, JSON.stringify(toOwner.map((m) => m.subject)))
  assert.match(toOwner[0].subject, /Monitoring · cms\.test$/)
  assert.ok(inst)
  assert.ok(log(null, 'system').some((m) => m.tag === 'tokens.expiring'), 'server mail: Server admin › Email, source system')
})

test('disk almost full: instance admins get one email per episode; it opens again only after the disk had room', async () => {
  const GB = 1024 ** 3
  let free = 1 * GB
  const disk = () => ({ free, total: 40 * GB, path: '/var/lib/separe', host: 'web-1' })
  await runNotices(app, Date.now(), { disk })
  await runNotices(app, Date.now(), { disk })
  await settle()
  assert.equal(sentTo('owner@sec.test', 'server.disk').length, 1)
  assert.equal(sentTo('editor@notices.test', 'server.disk').length, 0, 'not for people who do not run the server')
  free = 2.5 * GB // between the thresholds: the episode stays open
  await runNotices(app, Date.now(), { disk })
  free = 10 * GB
  await runNotices(app, Date.now(), { disk })
  free = 1 * GB
  await runNotices(app, Date.now() + 25 * 3600e3, { disk }) // TES-530 (0.77): a day later (one email a day per condition)
  await settle()
  const all = sentTo('owner@sec.test', 'server.disk')
  assert.equal(all.length, 2)
  assert.match(all[1].subject, /^Disk almost full: 1\.0 GB left · web-1$/)
  // Turned off: nothing.
  await ok(call('PATCH', '/v1/auth/notifications', { body: { email: { 'server.alerts': false } } }))
  free = 10 * GB; await runNotices(app, Date.now() + 26 * 3600e3, { disk })
  free = 1 * GB; await runNotices(app, Date.now() + 52 * 3600e3, { disk })
  await settle()
  assert.equal(sentTo('owner@sec.test', 'server.disk').length, 2)
  await ok(call('PATCH', '/v1/auth/notifications', { body: { email: { 'server.alerts': true } } }))
})

test('organization quotas: administrators hear once when storage passes 90%, again only after it dropped under 80%', async () => {
  const org = app.identity.orgs.create({ name: 'Quota Org', slug: 'quota-org', quotas: { storageBytes: 1000 } })
  const admin = app.admin.createUser({ email: 'orgadmin@notices.test', name: 'Org admin', status: 'active' })
  app.identity.orgs.setMember(org.id, admin.id, 'administrator')
  const member = app.admin.createUser({ email: 'orgmember@notices.test', name: 'Org member', status: 'active' })
  app.identity.orgs.setMember(org.id, member.id, 'member')
  let used = 950
  const usage = { storageBytes: () => used }
  await runNotices(app, Date.now(), { disk: () => null, usage })
  await runNotices(app, Date.now(), { disk: () => null, usage })
  await settle()
  const m = sentTo('orgadmin@notices.test', 'organizations.quota')
  assert.equal(m.length, 1)
  assert.equal(m[0].subject, 'Storage quota at 95% · Quota Org')
  assert.ok(m[0].text.includes(`/admin/organizations/${org.id}/settings/usage`))
  assert.equal(sentTo('orgmember@notices.test', 'organizations.quota').length, 0, 'members are not told')
  used = 500
  await runNotices(app, Date.now(), { disk: () => null, usage })
  used = 990
  await runNotices(app, Date.now() + 25 * 3600e3, { disk: () => null, usage }) // a day later: one email a day per condition
  await settle()
  assert.equal(sentTo('orgadmin@notices.test', 'organizations.quota').length, 2)
})

// ------------------------------------------------------------------------------------------------ links and limits

test('links name the dataset: form notifications and Submission assignments open the form\'s own dataset', async () => {
  app.admin.createDataset(pid, 'staging', 'public')
  const notices: EmailMessage[] = []
  const { setFormNotifier } = await import('../src/forms/notify.ts')
  setFormNotifier({ async notify(n) { notices.push({ to: n.to, subject: '', text: n.studioUrl }) } })
  const { submitForm } = await import('../src/forms/submit.ts')
  const { saveFormSettings } = await import('../src/forms/settings.ts')
  await ok(call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }] },
    { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'name', type: 'string' }], form: { enabled: true } },
  ] } } }))
  saveFormSettings(app, pid, 'lead', { notify: { emails: ['sales@notices.test'] } } as never)
  const project = app.project(pid)
  const sub = await submitForm(app, project, app.admin.dataset(pid, 'staging')!, 'lead', { fields: { name: 'Jane' }, files: [], ip: '203.0.113.9', userAgent: 'test', origin: null, selfOrigin: 'http://cms.test', access: resolveAccess({ kind: 'anonymous' }, pid, () => undefined) })
  await settle()
  assert.equal(notices.length, 1)
  assert.match(notices[0].text, new RegExp(`/admin/p/${pid}/staging/submissions/lead/`))
  // Assigning it to the editor: one email with the staging Inbox link; turned off, none.
  const id = (sub as { id: string }).id
  await ok(call('PATCH', `/p/${pid}/v1/forms/staging/lead/submissions`, { body: { ids: [id], assignee: editor.user.id } }))
  await settle()
  const m = sentTo('editor@notices.test', 'submissions.assigned')
  assert.equal(m.length, 1)
  assert.ok(m[0].text.includes(`/admin/p/${pid}/staging/submissions/lead/${id}`), m[0].text)
  assert.ok(m[0].text.includes('/admin/account/notifications'))
  assert.ok(!m[0].text.includes('Jane'), 'never the submitted data')
  await ok(call('PATCH', '/v1/auth/notifications', { ...editor2, body: { email: { 'submissions.assigned': false } } }))
  await ok(call('POST', `/v1/projects/${pid}/members`, { body: { email: 'editor2@notices.test', role: 'editor' } }))
  await ok(call('PATCH', `/p/${pid}/v1/forms/staging/lead/submissions`, { body: { ids: [id], assignee: editor2.user.id } }))
  await settle()
  assert.equal(sentTo('editor2@notices.test', 'submissions.assigned').length, 0)
})

test('invitations: at most 5 emails an hour to one address in one place, then 429 with a hint', async () => {
  for (let i = 0; i < 5; i++) assert.ok((await call('POST', `${V}/invitations`, { body: { email: 'new@notices.test', role: 'viewer' } })).status < 300)
  const r = await call('POST', `${V}/invitations`, { body: { email: 'new@notices.test', role: 'viewer' } })
  assert.equal(r.status, 429)
  assert.equal(r.json.error.code, 'rate_limited')
  assert.match(r.json.error.hint, /Wait \d+ minutes/)
  assert.ok((await call('POST', `${V}/invitations`, { body: { email: 'other@notices.test', role: 'viewer' } })).status < 300, 'another address is not limited')
})

test('security notices link to the person\'s sessions', async () => {
  await ok(call('PATCH', '/v1/auth/me', { ...viewer, body: { password: 'a-new-password-12', currentPassword: 'member-password-1' } }))
  await settle()
  const m = sentTo('viewer@notices.test', 'security-notice')
  assert.equal(m.length, 1)
  assert.ok(m[0].text.includes('Review your sessions: http://cms.test/admin/account/sessions'))
})
