// TES-941: the message log of the whole server (GET /v1/instance/messages, …/stats, …/:id; src/email/message-log.ts):
// both sources in one list with shared statuses, the organization of a project's mail, the email of an email channel once,
// statistics that agree with the list, and who may read what (denials, agents, sign-in links, digests, notes).
// Runs on Postgres too (npm run test:pg).
process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-the-message-log-0123'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { emailService } from '../src/email/service.ts'
import { notifications } from '../src/notifications/service.ts'
import { MessageLogStore, redactError, statusOf, STATUS_WORDS } from '../src/email/message-log.ts'
import { EmailStore, MESSAGE_STATUSES, type MessageRow } from '../src/email/store.ts'
import { DELIVERY_STATUSES, type DeliveryStatus } from '../src/notifications/types.ts'
import type { ChannelKind, Message } from '../src/channels/types.ts'
import { newId } from '../src/lib/ids.ts'
import { agents } from '../src/agent/index.ts'
import { fromPersonal } from '../src/mcp/credential.ts'
import { callApi } from '../src/mcp/dispatch.ts'
import './all-modules.ts'

const h = await securityHarness()
const { app, call, pid } = h
after(() => h.cleanup())
const db = app.admin.db
const store = emailService(app).store
const channels = notifications(app).store
const me = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const ok = async (path: string, o: Parameters<typeof call>[2] = {}) => { const r = await call('GET', path, o); assert.equal(r.status, 200, `${path}: ${r.text}`); return r.json }
const L = '/v1/instance/messages'

// ------------------------------------------------------------------------------------------------ the data
const org1 = app.admin.project(pid)!.organizationId!
const made = await call('POST', '/v1/organizations', { body: { name: 'Second house' } })
assert.equal(made.status, 201, made.text)
const org2: string = (made.json.organization ?? made.json).id
const p2r = await call('POST', '/v1/projects', { body: { name: 'Shop', organizationId: org2 } })
assert.equal(p2r.status, 201, p2r.text)
const pid2: string = (p2r.json.project ?? p2r.json).id

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
const DAY = 24 * 60
function email(o: Partial<MessageRow> & { minutes: number }): string {
  const { minutes, ...m } = o
  const id = newId('eml')
  store.insertMessage({ id, projectId: null, status: 'sent', source: 'account', ref: null, tag: null, idempotencyKey: null, from: 'cms@example.test', replyTo: null, to: ['somebody@example.test'], originalTo: null, subject: 'Hello',
    body: { text: 'The body' }, provider: 'smtp', providerMessageId: null, attempts: 1, nextAttemptAt: null, leaseUntil: null, error: null, transcript: null, sensitive: false, createdAt: at(minutes), sentAt: null, level: 'server', organizationId: null, ...m })
  return id
}
const channel = (kind: ChannelKind, projectId: string | null, organizationId: string | null, name: string) =>
  channels.insertChannel({ organizationId, projectId, name, kind, config: kind === 'email' ? { addresses: ['team@example.test'] } : {}, secrets: {}, enabled: true, createdBy: null })
function delivery(channelId: string, status: DeliveryStatus, minutes: number, o: { title?: string; error?: string; test?: boolean; batchKey?: string } = {}): string {
  const message = { title: o.title ?? 'A post was published', text: 'by Ada', url: null, lines: [], more: 0 } as unknown as Message
  const id = channels.insertDelivery({ channelId, ruleId: null, status, batchKey: o.batchKey ?? null, events: [], eventCount: 1, message, nextAttemptAt: status === 'pending' ? at(-60) : null, error: o.error ?? null, test: o.test })
  db.prepare('UPDATE notification_deliveries SET created_at = ? WHERE id = ?').run(at(minutes), id)
  return id
}
db.prepare('DELETE FROM email_messages').run() // the setup's own mail

const slack = channel('slack', pid2, null, 'Newsroom')
const mailChannel = channel('email', pid, null, 'Editors by mail')
const orgHook = channel('webhook', null, org2, 'Status page')
const serverSms = channel('sms', null, null, 'On call')

const ids = {
  invite: email({ minutes: 5, projectId: pid, source: 'invite', tag: 'project-invite', subject: 'Join Security', to: ['new.person@example.test'], sensitive: true, body: { text: 'https://cms.test/admin/invite#token=abc' } }),
  inviteDevInbox: email({ minutes: 6, source: 'account', tag: 'password-reset', subject: 'Reset your password', to: ['ada@example.test'], sensitive: true, provider: 'capture', status: 'captured', body: { text: 'https://cms.test/admin/sign-in/link#ticket=abc' } }),
  reset: email({ minutes: 7, source: 'account', tag: 'password-reset', subject: 'Reset your password', to: ['bob@example.test'], sensitive: true, status: 'failed', error: { code: 'smtp', message: '550 5.1.1 <bob@example.test> unknown' } }),
  orgInvite: email({ minutes: 8, organizationId: org2, source: 'invite', subject: 'Join Second house', to: ['carol@example.test'] }),
  // Sent by the transport of organization 1, but the mail of a project of organization 2.
  shopBounce: email({ minutes: 9, projectId: pid2, organizationId: org1, source: 'automation', tag: 'order', subject: 'Your order', to: ['dan@example.test'], status: 'bounced', error: null }),
  shopFail1: email({ minutes: 10, projectId: pid2, source: 'automation', tag: 'order', subject: 'Order 1', to: ['eve@example.test'], status: 'failed', error: { code: 'x', message: 'Mailbox eve@example.test is full' } }),
  shopFail2: email({ minutes: 11, projectId: pid2, source: 'automation', tag: 'order', subject: 'Order 2', to: ['fay@example.test'], status: 'failed', error: { code: 'x', message: 'Mailbox fay@example.test is full' } }),
  shopDelivered: email({ minutes: 12, projectId: pid2, source: 'automation', tag: 'order', subject: 'Order 3', status: 'delivered' }),
  queued: email({ minutes: 13, projectId: pid, source: 'plugin', subject: 'Waiting', status: 'queued' }),
  suppressed: email({ minutes: 14, projectId: pid, source: 'plugin', subject: 'Not again', status: 'suppressed' }),
  old: email({ minutes: 40 * DAY, projectId: pid, source: 'plugin', subject: 'Long ago', status: 'failed', error: { code: 'x', message: 'Old error' } }),
  slackSent: delivery(slack, 'sent', 20),
  slackFail: delivery(slack, 'failed', 21, { title: 'The build is red', error: 'HTTP 404 from https://hooks.example.test/services/T1/B2' }),
  hook: delivery(orgHook, 'skipped', 22),
  sms: delivery(serverSms, 'failed', 23, { error: 'The number +421 900 123 456 is not valid' }),
  test: delivery(slack, 'sent', 24, { test: true, title: 'Test message' }),
  digest: delivery(slack, 'sent', 25, { batchKey: 'digest:abc', title: 'Weekly digest' }),
  byMail: delivery(mailChannel, 'sent', 30, { title: 'By mail' }),
  mailWaits: delivery(mailChannel, 'pending', 31, { title: 'Mail that waits' }),
}
const byMailEmail = email({ minutes: 30, projectId: pid, source: 'channel', ref: { channelId: mailChannel, deliveryId: ids.byMail }, idempotencyKey: `notification:${ids.byMail}:team@example.test`, to: ['team@example.test'], subject: 'By mail' })
const ALL = [...Object.entries(ids).filter(([k]) => k !== 'byMail').map(([, id]) => id), byMailEmail].sort()
const list = async (query = '') => (await ok(`${L}?pageSize=200${query && `&${query}`}`)).messages as any[]
const idsOf = async (query: string) => (await list(query)).map((m) => m.id).sort()
const same = async (query: string, want: string[]) => assert.deepEqual(await idsOf(query), [...want].sort(), query)

// ------------------------------------------------------------------------------------------------ the list
test('every status of both tables has a shared status', () => {
  for (const s of MESSAGE_STATUSES) assert.ok(Object.values(STATUS_WORDS).some((w) => w.email.includes(s)), s)
  for (const s of DELIVERY_STATUSES) assert.ok(Object.values(STATUS_WORDS).some((w) => w.channel.includes(s)), s)
  assert.equal(statusOf('email', 'bounced'), 'failed')
  assert.equal(statusOf('channel', 'pending'), 'waiting')
})

test('one list of both sources, newest first, with the place of each message', async () => {
  const r = await call('GET', `${L}?pageSize=200`)
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
  const rows = r.json.messages as any[]
  assert.deepEqual(rows.map((m) => m.id).sort(), ALL)
  assert.equal(r.json.total, ALL.length)
  assert.deepEqual(rows.map((m) => m.createdAt), rows.map((m) => m.createdAt).sort().reverse())
  const by = (id: string) => rows.find((m) => m.id === id)
  assert.deepEqual([by(ids.shopBounce).status, by(ids.shopBounce).originalStatus, by(ids.shopBounce).type], ['failed', 'bounced', 'email'])
  assert.deepEqual([by(ids.shopBounce).organization, by(ids.shopBounce).project.name, by(ids.shopBounce).level], [{ id: org2, name: 'Second house' }, 'Shop', 'project'], 'the organization is the project\'s, not the transport\'s')
  assert.deepEqual([by(ids.slackFail).type, by(ids.slackFail).channel.name, by(ids.slackFail).project.id, by(ids.slackFail).organization.id, by(ids.slackFail).to], ['slack', 'Newsroom', pid2, org2, null])
  assert.deepEqual([by(ids.hook).level, by(ids.hook).status, by(ids.sms).level], ['organization', 'skipped', 'server'])
})

test('an email channel\'s message shows once: its email, or the delivery while there is none', async () => {
  await same('q=mail', [byMailEmail, ids.mailWaits])
  await same('type=email&source=channel', [byMailEmail, ids.mailWaits])
})

test('filters, alone and together', async () => {
  const shop = [ids.shopBounce, ids.shopFail1, ids.shopFail2, ids.shopDelivered, ids.slackSent, ids.slackFail, ids.test, ids.digest]
  await same(`project=${pid2}`, shop)
  await same(`organization=${org2}`, [...shop, ids.orgInvite, ids.hook])
  await same(`project=${pid},${pid2}`, [...shop, ids.invite, ids.queued, ids.suppressed, ids.old, byMailEmail, ids.mailWaits])
  await same('level=server', [ids.inviteDevInbox, ids.reset, ids.sms])
  await same('level=server,organization', [ids.inviteDevInbox, ids.reset, ids.sms, ids.orgInvite, ids.hook])
  await same('type=slack,sms', [ids.slackSent, ids.slackFail, ids.test, ids.digest, ids.sms])
  await same('status=failed&range=30d', [ids.reset, ids.shopBounce, ids.shopFail1, ids.shopFail2, ids.slackFail, ids.sms])
  await same('status=waiting', [ids.queued, ids.mailWaits])
  await same('status=captured', [ids.inviteDevInbox])
  await same('status=captured&type=slack', [])
  await same('status=skipped', [ids.suppressed, ids.hook])
  await same('template=order&status=sent', [ids.shopDelivered])
  await same('source=test', [ids.test])
  await same('source=digest', [ids.digest])
  await same('recipient=EVE@', [ids.shopFail1])
  await same('q=red', [ids.slackFail])
  await same('q=title', []) // not the keys of the stored message
  await same('q=newsroom&status=failed', [ids.slackFail])
  await same(`from=${encodeURIComponent(at(41 * DAY))}&to=${encodeURIComponent(at(39 * DAY))}`, [ids.old])
  await same('project=nothere1', [])
  for (const bad of ['status=queued', 'type=pigeon', 'level=all', 'source=x', 'range=soon', 'sort=body', 'page=0']) assert.equal((await call('GET', `${L}?${bad}`)).status, 400, bad)
})

test('pages and sorts over both sources', async () => {
  const all = await list()
  const p = await ok(`${L}?page=2&pageSize=5`)
  assert.deepEqual(p.messages.map((m: any) => m.id), all.slice(5, 10).map((m) => m.id))
  assert.deepEqual([p.total, p.pages, p.page], [ALL.length, Math.ceil(ALL.length / 5), 2])
  for (const sort of ['status', 'subject', 'to', 'type', 'source', 'project']) {
    const up = await list(`sort=${sort}&order=asc`), down = await list(`sort=${sort}&order=desc`)
    assert.deepEqual(up.map((m) => m.id), down.map((m) => m.id).reverse(), sort)
  }
})

// ------------------------------------------------------------------------------------------------ statistics
test('the statistics agree with the list under the same filters', async () => {
  for (const q of ['', 'range=30d', `organization=${org2}`, `project=${pid2}&type=slack`, 'level=server,organization', 'status=failed', 'q=order']) {
    const rows = await list(q)
    const s = await ok(`${L}/stats?${q}`)
    const n = (f: (m: any) => boolean) => rows.filter(f).length
    assert.equal(s.total, rows.length, q)
    for (const k of ['sent', 'waiting', 'failed', 'skipped', 'captured']) assert.equal(s.byStatus[k], n((m) => m.status === k), `${q} ${k}`)
    for (const part of [s.series.buckets, s.places, s.types, s.sources]) assert.equal(part.reduce((t: number, x: any) => t + x.total, 0), rows.length, q)
    assert.equal(s.errors.reduce((t: number, x: any) => t + x.count, 0), n((m) => m.status === 'failed'), q)
  }
})

test('places with the most failures come first, errors are grouped and name nobody', async () => {
  const r = await call('GET', `${L}/stats?range=30d&compare=previous`)
  const s = r.json
  assert.equal(s.places[0].project.id, pid2)
  assert.deepEqual([s.places[0].byStatus.failed, s.places[0].organization.id, s.places[0].failureRate], [4, org2, 0.5])
  assert.deepEqual([s.previous.total, s.previous.byStatus.failed], [1, 1], 'the old message is in the period before')
  assert.equal(s.series.unit, 'day')
  assert.equal((await ok(`${L}/stats?range=24h`)).series.unit, 'hour')
  assert.deepEqual([s.errors[0].error, s.errors[0].count], ['Mailbox [address] is full', 2])
  for (const secret of ['example.test', '900 123', 'hooks.']) assert.ok(!r.text.includes(secret), secret)
})

test('redactError keeps the reason and drops addresses, links, numbers and ids', () => {
  assert.equal(redactError('550 5.1.1 <a.b@c.test>: unknown user'), '550 5.1.1 <[address]>: unknown user')
  assert.equal(redactError('POST https://hooks.test/x/SECRET answered 404'), 'POST [link] answered 404')
  assert.equal(redactError('+1 (555) 010-9999 is not reachable (code 21211)'), '[number] is not reachable (code 21211)')
})

// ------------------------------------------------------------------------------------------------ one message
test('one email and one channel message, with the way to send it again', async () => {
  const e = await ok(`${L}/${ids.shopFail1}`)
  assert.deepEqual([e.entry.project.id, e.message.to, e.body.text, e.sendAgain.path], [pid2, ['eve@example.test'], 'The body', `/v1/projects/${pid2}/email/messages/${ids.shopFail1}/resend`])
  assert.equal((await ok(`${L}/${ids.reset}`)).sendAgain.path, `/v1/instance/email/messages/${ids.reset}/resend`)
  assert.equal((await ok(`${L}/${ids.orgInvite}`)).sendAgain, null)
  const d = await ok(`${L}/${ids.slackFail}`)
  assert.deepEqual([d.entry.subject, d.delivery.message.text, d.delivery.status, d.sendAgain.path], ['The build is red', 'by Ada', 'failed', `/v1/projects/${pid2}/notification-deliveries/${ids.slackFail}/retry`])
  assert.ok(!('batchKey' in d.delivery) && !('progress' in d.delivery) && !JSON.stringify(d).includes('secrets'))
  assert.equal((await call('POST', d.sendAgain.path)).status, 200)
  db.prepare("UPDATE notification_deliveries SET status = 'failed', next_attempt_at = NULL, completed_at = ? WHERE id = ?").run(at(0), ids.slackFail)
  assert.equal((await ok(`${L}/${ids.slackSent}`)).sendAgain, null)
  for (const id of ['eml_missing', 'ndl_missing', 'x']) assert.equal((await call('GET', `${L}/${id}`)).status, 404)
})

test('sign-in links: the body only in the dev inbox, also for a project\'s invitation', async () => {
  assert.match((await ok(`${L}/${ids.inviteDevInbox}`)).body.text, /ticket=/)
  for (const id of [ids.invite, ids.reset]) {
    const r = await call('GET', `${L}/${id}`)
    assert.equal(r.json.body, null)
    assert.match(r.json.bodyHidden, /sign-in links/)
    assert.ok(!r.text.includes('token=abc'))
  }
})

test('a digest to another person: its body is theirs alone, here and in the account log, also after a resend', async () => {
  const other = app.admin.createUser({ email: 'reader@example.test', name: 'Reader', status: 'active' })
  const digest = (userId: string, o: Partial<MessageRow> = {}) => email({ minutes: 50 * DAY, source: 'notification', tag: 'notifications.digest', ref: { digest: 'x', userId, items: 1 }, body: { text: 'Salary review' }, ...o })
  const theirs = digest(other.id), mine = digest(me.id), failed = digest(other.id, { status: 'failed' }), defined = digest(other.id, { source: 'digest', tag: null, ref: { digestId: 'd', runId: 'r', userId: other.id } })
  const again = await call('POST', `/v1/instance/email/messages/${failed}/resend`)
  assert.equal(again.status, 200, again.text)
  for (const id of [theirs, defined, again.json.message.id]) {
    for (const path of [`${L}/${id}`, `/v1/instance/email/messages/${id}`]) {
      const r = await call('GET', path)
      assert.ok(r.status === 200 && !r.text.includes('Salary') && /only that person/.test(r.json.bodyHidden), `${path}: ${r.text}`)
    }
  }
  assert.equal((await ok(`${L}/${mine}`)).body.text, 'Salary review')
  for (const id of [theirs, mine, failed, defined, again.json.message.id]) db.prepare('DELETE FROM email_messages WHERE id = ?').run(id)
})

test('an email about another person\'s note: no body, masked recipients', async () => {
  const id = email({ minutes: 51 * DAY, projectId: pid, source: 'notification', ref: { type: 'separe.note', dataset: 'production', documentId: 'gone' }, to: ['reader@example.test'], body: { text: 'About the note “Salary”' } })
  const { NOTE_TYPE } = await import('../src/notes/model.ts')
  db.prepare('UPDATE email_messages SET ref = ? WHERE id = ?').run(JSON.stringify({ type: NOTE_TYPE, dataset: 'production', documentId: 'gone' }), id)
  const r = await call('GET', `${L}/${id}`)
  assert.ok(r.json.body === null && !r.text.includes('Salary') && !r.text.includes('reader@'), r.text)
  assert.deepEqual(r.json.entry.to, ['r***@example.test'])
  assert.equal(r.json.sendAgain, null)
  assert.deepEqual((await list('q=reader@example.test')).map((m) => [m.to, m.recipientsHidden]), [[['r***@example.test'], true]])
  db.prepare('DELETE FROM email_messages WHERE id = ?').run(id)
})

// ------------------------------------------------------------------------------------------------ who may read it
test('denials: only instance admins', async () => {
  const admin = await h.member('project.admin@sec.test', 'admin')
  const org = await h.member('org.admin@sec.test', 'viewer')
  app.identity.orgs.setMember(org1, org.user.id, 'administrator')
  const token = await h.token(['admin', 'content:read'])
  const instanceTokens: string[] = []
  for (const scope of ['read', 'ops']) {
    const r = await call('POST', '/v1/instance/tokens', { body: { label: scope, scope, expiresInDays: 1, currentPassword: 'owner-password-1' } })
    assert.ok(r.json?.secret, r.text)
    instanceTokens.push(r.json.secret)
  }
  for (const path of [L, `${L}/stats`, `${L}/${ids.slackFail}`, `${L}/${ids.shopFail1}`]) {
    assert.equal((await call('GET', path, { anonymous: true })).status, 401, path)
    assert.equal((await call('GET', path, { cookie: admin.cookie, csrf: admin.csrf })).status, 403, path)
    assert.equal((await call('GET', path, { cookie: org.cookie, csrf: org.csrf })).status, 403, path)
    assert.equal((await call('GET', path, { token })).status, 403, path)
    for (const t of instanceTokens) assert.equal((await call('GET', path, { token: t })).status, 403, path)
  }
})

const pat = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'ops agent' } })).json.secret as string
async function tool(name: string, args: Record<string, unknown>, token = pat): Promise<{ error: boolean; json: any; text: string }> {
  const r = await call('POST', '/mcp', { token, headers: { accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? r.text
  let json: any = null
  try { json = JSON.parse(text) } catch { /* an error text */ }
  return { error: !!r.json.result?.isError || !!r.json.error, json, text }
}

test('an agent: the log and its statistics, no sign-in links, masked recipients, no search by recipient', async () => {
  const l = await tool('list_email_messages', { scope: 'instance', everywhere: true, status: ['failed'], range: '30d', pageSize: 100 })
  assert.equal(l.json?.total, 6, l.text)
  const reset = l.json.messages.find((m: any) => m.id === ids.reset)
  assert.deepEqual([reset.to, reset.recipientsHidden, reset.error.message], [['b***@example.test'], true, '550 5.1.1 <b***@example.test> unknown'])
  const s = await tool('list_email_messages', { scope: 'instance', everywhere: true, stats: true, projects: [pid2] })
  assert.deepEqual([s.json.total, s.json.byStatus.failed, s.json.places.length], [8, 4, 1])
  const dev = await tool('get_email_message', { scope: 'instance', everywhere: true, id: ids.inviteDevInbox })
  assert.ok(dev.json.body === null && !dev.text.includes('ticket=') && !dev.text.includes('ada@'), dev.text)
  assert.equal((await tool('get_email_message', { scope: 'instance', everywhere: true, id: ids.slackFail })).json.delivery.status, 'failed')
  for (const args of [{ recipient: 'bob' }, { q: 'bob@example' }, { sort: 'to' }, { recipient: 'bob', stats: true }]) {
    const r = await tool('list_email_messages', { scope: 'instance', everywhere: true, ...args })
    assert.ok(r.error && /recipient address/.test(r.text), JSON.stringify(args) + r.text)
  }
  assert.equal((await tool('list_email_messages', { scope: 'instance', everywhere: true, q: 'bob' })).json.total, 0, 'a part of an address finds nothing')
  assert.ok((await tool('list_email_messages', { stats: true, project: pid })).error, 'stats belongs to everywhere')
  const project = await h.token(['admin', 'content:read'])
  assert.ok((await tool('list_email_messages', { scope: 'instance', everywhere: true }, project)).error, 'a project\'s token is refused')
})

test('an agent whose connection an organization turned off sees nothing of it', async () => {
  const off = await call('PATCH', `/v1/organizations/${org2}`, { body: { settings: { personalAgentAccess: false } } })
  assert.equal(off.status, 200, off.text)
  const l = await tool('list_email_messages', { scope: 'instance', everywhere: true, pageSize: 200 })
  assert.ok(l.json.total > 0 && l.json.messages.every((m: any) => m.organization?.id !== org2), l.text)
  assert.ok((await tool('list_email_messages', { scope: 'instance', everywhere: true, stats: true })).json.places.every((p: any) => p.organization?.id !== org2))
  assert.ok((await tool('get_email_message', { scope: 'instance', everywhere: true, id: ids.shopFail1 })).error)
  assert.equal((await list(`organization=${org2}`)).length, 10, 'the person still sees it')
  await call('PATCH', `/v1/organizations/${org2}`, { body: { settings: { personalAgentAccess: true } } })
})

test('a connection limited to some projects of an organization is not an instance admin: refused everywhere', async () => {
  const organizations = [{ id: org2, projects: [pid2] }]
  const made = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'Limited', scope: 'instance', organizations } })
  assert.equal(made.status, 201, made.text)
  // An OAuth connection is the same row with another kind; the limit is read from the row.
  const limits = { userId: me.id, scope: 'instance' as const, organizations: [{ organizationId: org2, projects: [pid2] }] }
  const oauth = agents(app).credentials.createPersonal({ ...limits, kind: 'oauth', label: 'Limited (OAuth)' })
  const wide = agents(app).credentials.createPersonal({ userId: me.id, scope: 'instance', kind: 'oauth', label: 'Wide (OAuth)' })
  // The same grant without the project limit reads the log, so the limit is what refuses.
  assert.equal(fromPersonal(app, me, agents(app).credentials.personal(wide.token.id)!, null).instancePrincipal() !== null, true)
  for (const id of [made.json.token.id as string, oauth.token.id]) {
    assert.equal(fromPersonal(app, me, agents(app).credentials.personal(id)!, null).instancePrincipal(), null, 'no way to act as the instance admin')
  }
  // Its own project and the one it may not enter alike: list, statistics and one message.
  for (const [name, args] of [['list_email_messages', {}], ['list_email_messages', { stats: true }], ['list_email_messages', { projects: [pid] }], ['get_email_message', { id: ids.shopFail1 }], ['get_email_message', { id: ids.queued }], ['get_email_message', { id: ids.slackFail }]] as const) {
    const r = await tool(name, { scope: 'instance', everywhere: true, ...args }, made.json.secret)
    assert.ok(r.error && r.text.includes('forbidden'), `${name} ${JSON.stringify(args)}: ${r.text}`)
    assert.ok(!/@example\.test|Your order|Second house|"total"/.test(r.text), r.text)
  }
  // The routes refuse the limited principal too, should one ever reach them.
  for (const path of [L, `${L}/stats`, `${L}/${ids.shopFail1}`, `${L}/${ids.queued}`]) {
    for (const id of [made.json.token.id as string, oauth.token.id]) {
      const principal = { kind: 'user' as const, user: me, agent: { kind: 'token' as const, tokenId: id, label: 'Limited', via: 'mcp' }, organizationProjects: { [org2]: [pid2] } }
      await assert.rejects(async () => callApi(app, principal as never, { method: 'GET', path }), (e: { status?: number }) => e.status === 403, path)
    }
  }
})

// ------------------------------------------------------------------------------------------------ switches, trash, plans
test('channel messages follow the notifications module; projects in the trash are left out', async () => {
  await call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: false } } })
  assert.ok((await list()).every((m) => m.kind === 'email'))
  assert.equal((await call('GET', `${L}/${ids.slackFail}`)).status, 404)
  await call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: true } } })
  db.prepare('UPDATE projects SET deleted_at = ? WHERE id = ?').run(at(0), pid2)
  assert.ok((await list()).every((m) => m.project?.id !== pid2))
  assert.equal((await call('GET', `${L}/${ids.shopFail1}`)).status, 404)
  assert.equal((await call('GET', `${L}/${ids.slackFail}`)).status, 404)
  db.prepare('UPDATE projects SET deleted_at = NULL WHERE id = ?').run(pid2)
  assert.equal((await list(`project=${pid2}`)).length, 8)
})

test('SQLite: a period reads both tables by time, an email channel\'s emails by their delivery', { skip: (db as { dialect?: string }).dialect === 'postgres' }, () => {
  const seen: string[] = []
  const probe = { prepare: (sql: string) => { seen.push(sql); return db.prepare(sql) } }
  new MessageLogStore(probe as never).count({ from: at(DAY) })
  const plan = (db.prepare(`EXPLAIN QUERY PLAN ${seen[0]}`).all(at(DAY), at(DAY)) as { detail: string }[]).map((r) => r.detail).join('\n')
  for (const index of ['email_messages_created', 'notification_deliveries_created', 'email_messages_delivery']) assert.match(plan, new RegExp(`SEARCH \\w+ USING (COVERING )?INDEX ${index}`), plan)
})

test('SQLite: the hourly limit counts a project\'s sent emails through their own index', { skip: (db as { dialect?: string }).dialect === 'postgres' }, () => {
  const { store } = emailService(app)
  const seen: string[] = []
  const probe = new Proxy(db, { get: (t, k) => (k === 'prepare' ? (sql: string) => { seen.push(sql); return t.prepare(sql) } : Reflect.get(t, k)) })
  const since = at(DAY)
  const n = new EmailStore(probe as never).sentSince(pid, since)
  assert.equal(n, Number((db.prepare('SELECT COUNT(*) AS n FROM email_messages WHERE project_id = ? AND sent_at >= ?').get(pid, since) as { n: number }).n))
  assert.equal(n, store.sentSince(pid, since))
  const plan = (db.prepare(`EXPLAIN QUERY PLAN ${seen[0]}`).all(pid, since) as { detail: string }[]).map((r) => r.detail).join('\n')
  assert.match(plan, /SEARCH email_messages USING COVERING INDEX email_messages_sent \(project_id=\? AND sent_at>\?\)/, plan)
})
