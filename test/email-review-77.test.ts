// TES-530 (0.77), the independent review of feat/emails-2: each defect it found, pinned by a test.
//  1. no email log (project, organization, server; HTTP and MCP) hands out the unsubscribe token: not in the body, the
//     headers or the transcript
//  2. debug transcripts of every transport carry no token
//  3. an approval waits for the digest only when the digest comes well before its deadline, and is dropped from the
//     digest once it was decided
//  4. the server log never shows an account email's body (a sign-in link) to an agent, also in dev-inbox mode
// and the minor ones: a calendar day of 23 hours, unknown kinds in held rows, one email a day per condition (flapping),
// the certificate of another host, a security notice nobody could get, a concurrent settings change, Submissions type
// check at digest time, the token kept out of the server log and the firewall log, the network checks' gating.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'
import { MemoryTransport, ResendTransport, PostmarkTransport, SesTransport, MailgunTransport, SendgridTransport, BrevoTransport, LogTransport, type EmailMessage } from '../src/email/mailer.ts'
import { automations } from '../src/automations/service.ts'
import { runDigests, holdForDigest } from '../src/digest/personal.ts'
import { lastDigestTime, nextDigestTime } from '../src/digest/schedule.ts'
import { runNotices, realMeasure, certificateCovers } from '../src/email/notices.ts'
import { unsubscribeUrl } from '../src/email/unsubscribe.ts'
import { redactUnsubscribePath, redactBody } from '../src/email/redact.ts'
import { updateNotificationSettings, wantsEmail } from '../src/email/notifications.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { nowIso } from '../src/lib/ids.ts'
import './all-modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const { app, call, pid } = h
const mail = new MemoryTransport()
app.identity.mailer.transport = mail
const P = `/p/${pid}/v1`
const V = `/v1/projects/${pid}`
const HOUR = 3600e3
const DAY = 24 * HOUR
const TOKEN = /unsubscribe\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}/
const ok = async (p: Promise<{ status: number; text: string; json: any }>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const settle = () => new Promise((r) => setTimeout(r, 50))
const sentTo = (addr: string, tag?: string) => mail.sent.filter((m) => [m.to].flat().includes(addr) && (!tag || m.tag === tag))
const owner = app.admin.userByEmail('owner@sec.test')!
const noDisk = { disk: () => null }
let rpcId = 0
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result?.content?.[0]?.text
  let data: any
  try { data = JSON.parse(text) } catch { data = text }
  return { ok: !r.result?.isError && !r.error, data: r.result?.isError ? data?.error ?? data : data }
}
let editor: Awaited<ReturnType<typeof h.member>>
let viewer: Awaited<ReturnType<typeof h.member>>
let rootPat = ''

test('setup: members, a commented type, bodies and debug transcripts kept in the log', async () => {
  editor = await h.member('editor@rev77.test', 'editor')
  viewer = await h.member('viewer@rev77.test', 'viewer')
  await ok(call('POST', `${V}/schema/deploy`, { body: { schema: { types: [
    { name: 'page', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] },
    { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'name', type: 'string' }], form: { enabled: true } },
  ] } } }))
  await ok(call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'page', title: 'Plan' } }] } }))
  await ok(call('PATCH', `${V}/email`, { body: { log: { storeBodies: true }, debug: { minutes: 60 } } }))
  rootPat = (await ok(call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'root agent' } }))).secret
})

// ------------------------------------------------------------------------------------------------ 1. the email logs

test('1. the project log: no token in the body, the headers or the transcript (HTTP and MCP)', async () => {
  await ok(call('POST', `${P}/comments/production`, { ...editor, body: { documentId: 'p1', body: `Look <@${viewer.user.id}>` } }))
  await settle()
  const row = app.email.store.listMessages({ projectId: pid, source: ['notification'], limit: 50 }).find((m) => m.tag === 'comments.mention')!
  assert.match(JSON.stringify(row.body), TOKEN, 'stored for retries (headers included)')
  const d = await ok(call('GET', `${V}/email/messages/${row.id}`))
  assert.ok(d.body?.headers?.['List-Unsubscribe'], 'the header is shown')
  assert.doesNotMatch(JSON.stringify(d), TOKEN)
  const viaMcp = await tool(rootPat, 'get_email_message', { project: pid, id: row.id })
  assert.ok(viaMcp.ok, JSON.stringify(viaMcp.data))
  assert.doesNotMatch(JSON.stringify(viaMcp.data), TOKEN)
})

test('1. the server log and the organization log: no token in the body or the headers (HTTP and MCP)', async () => {
  // A server notice with a token: an expiring personal token of the owner.
  await ok(call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'Expiring', expiresInDays: 30 } }))
  await runNotices(app, Date.now() + 25 * DAY, noDisk)
  await settle()
  const sys = app.email.store.listMessages({ projectId: null, source: ['system'], limit: 50 }).find((m) => m.tag === 'tokens.expiring')!
  assert.ok(sys)
  // The harness keeps no body of server mail after it is sent: keep one, as the dev inbox would.
  stmt(app.admin.db, 'UPDATE email_messages SET body = ? WHERE id = ?').run(JSON.stringify({ text: `x ${unsubscribeUrl(app, owner.id, 'tokens.expiring')}`, headers: { 'List-Unsubscribe': `<${unsubscribeUrl(app, owner.id, 'tokens.expiring')}>` } }), sys.id)
  const d = await ok(call('GET', `/v1/instance/email/messages/${sys.id}`))
  assert.ok(d.body)
  assert.doesNotMatch(JSON.stringify(d), TOKEN)
  const viaMcp = await tool(rootPat, 'get_email_message', { scope: 'instance', id: sys.id })
  assert.ok(viaMcp.ok, JSON.stringify(viaMcp.data))
  assert.doesNotMatch(JSON.stringify(viaMcp.data), TOKEN)
  // The organization's own mail: an organization token notice.
  const ada = app.admin.createUser({ email: 'ada@rev77.test', name: 'Ada', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  const org = (await ok(call('POST', '/v1/organizations', { body: { name: 'Rev Org' } }))).organization.id as string
  app.identity.orgs.setMember(org, ada.id, 'administrator')
  const id = 'eml_revorg1'
  app.email.store.insertMessage({ id, projectId: null, status: 'sent', source: 'system', ref: null, tag: 'organizations.quota', idempotencyKey: null, from: 'a@cms.test', replyTo: null, to: ['ada@rev77.test'], originalTo: null,
    subject: 'Storage quota at 95% · Rev Org', body: { text: `t ${unsubscribeUrl(app, ada.id, 'organizations.quota')}`, html: `<a href="${unsubscribeUrl(app, ada.id, 'organizations.quota')}">x</a>`, headers: { 'List-Unsubscribe': `<${unsubscribeUrl(app, ada.id, 'organizations.quota')}>` } },
    provider: 'memory', providerMessageId: null, attempts: 1, nextAttemptAt: null, leaseUntil: null, error: null, transcript: [`> ${unsubscribeUrl(app, ada.id, 'organizations.quota')}`], sensitive: false, createdAt: nowIso(), sentAt: nowIso(), level: 'server', organizationId: org })
  const s = await h.login('ada@rev77.test', 'member-password-1')
  const o = await ok(call('GET', `/v1/organizations/${org}/email/messages/${id}`, { cookie: s.cookie, csrf: s.csrf }))
  assert.ok(o.body?.headers)
  assert.doesNotMatch(JSON.stringify(o), TOKEN)
  const viaOrg = await tool(rootPat, 'get_email_message', { scope: 'organization', organizationId: org, id })
  assert.ok(viaOrg.ok, JSON.stringify(viaOrg.data))
  assert.doesNotMatch(JSON.stringify(viaOrg.data), TOKEN)
  assert.deepEqual(redactBody({ text: 'a', headers: { 'List-Unsubscribe': `<${unsubscribeUrl(app, ada.id, 'organizations.quota')}>`, 'X-Other': '1' } }).headers, { 'List-Unsubscribe': '<http://cms.test/v1/email/unsubscribe/[redacted]>', 'X-Other': '1' })
})

// ------------------------------------------------------------------------------------------------ 2. transcripts

test('2. debug transcripts of every transport carry no token; neither does the stored transcript', async () => {
  const url = unsubscribeUrl(app, 'usr_x', 'comments.mention')
  const orig = globalThis.fetch
  globalThis.fetch = (async (_u: unknown, init?: { body?: unknown }) => new Response(JSON.stringify({ id: 'x', MessageId: 'x', MessageID: 'x', messageId: '<x@y>', echo: String(init?.body ?? '') }), { status: 200 })) as typeof fetch
  try {
    for (const t of [new ResendTransport('k'), new PostmarkTransport('k'), new SesTransport({ region: 'eu-west-1', accessKeyId: 'A', secretAccessKey: 'S' }), new MailgunTransport('k', 'd.test'), new SendgridTransport('k'), new BrevoTransport('k')]) {
      const lines: string[] = []
      await t.send({ from: 'a@b.test', to: 'c@d.test', subject: 's', text: `t ${url}`, html: `<a href="${url}">x</a>`, headers: { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } }, { trace: (l) => lines.push(l) })
      assert.ok(lines.length, t.name)
      assert.ok(!lines.some((l) => TOKEN.test(l)), `${t.name}: ${lines.find((l) => TOKEN.test(l))}`)
    }
  } finally { globalThis.fetch = orig }
  // The project is in debug mode: its log keeps the transcript of a transport that traces the whole message.
  const echo = { name: 'memory', async send(m: EmailMessage & { from: string }, o: { trace?: (l: string) => void } = {}) { o.trace?.(m.text); o.trace?.(JSON.stringify(m.headers)); return {} } }
  app.identity.mailer.transport = echo
  try {
    await ok(call('POST', `${P}/comments/production`, { ...editor, body: { documentId: 'p1', body: `Traced <@${viewer.user.id}>` } }))
    await settle()
  } finally { app.identity.mailer.transport = mail }
  const rows = app.email.store.listMessages({ projectId: pid, limit: 50 }).filter((r) => r.transcript?.length)
  assert.ok(rows.length, 'a transcript was kept')
  assert.ok(rows.some((r) => JSON.stringify(r.transcript).includes('unsubscribe/[redacted]')), JSON.stringify(rows.map((r) => r.transcript)))
  for (const r of rows) assert.doesNotMatch(JSON.stringify(r.transcript), TOKEN)
})

test('the server log and the firewall log keep no token', async () => {
  const url = unsubscribeUrl(app, viewer.user.id, 'comments.reply')
  const out: string[] = []
  const log = console.log
  console.log = (...a: unknown[]) => { out.push(a.join(' ')) }
  try { await new LogTransport().send({ from: 'a@b.test', to: 'c@d.test', subject: 's', text: `Turn off: ${url}` }) } finally { console.log = log }
  assert.ok(out.join('\n').includes('unsubscribe/[redacted]'))
  assert.doesNotMatch(out.join('\n'), TOKEN)
  assert.equal(redactUnsubscribePath(`/v1/email/unsubscribe/${url.split('/').pop()}`), '/v1/email/unsubscribe/[redacted]')
  assert.equal(redactUnsubscribePath('/v1/email/unsubscribe/guess?x=1'), '/v1/email/unsubscribe/[redacted]?x=1')
  assert.equal(redactUnsubscribePath('/v1/projects/x'), '/v1/projects/x')
})

// ------------------------------------------------------------------------------------------------ 3. approvals and the digest

async function approval(id: string, timeout: string) {
  const svc = automations(app)
  const project = app.project(pid)
  const access = app.identity.userAccess(pid, owner)!
  svc.save({ access, project }, { id, title: `Review ${id}`, trigger: { type: 'manual' }, steps: [{ id: 'ok', type: 'approval', with: { title: 'Ship it?', assignees: { roles: ['editor'] }, timeout } }] } as never)
  svc.enable({ access, project }, id)
  const r = await svc.run({ access, project }, id, {})
  await settle()
  return r.waiting!.taskId!
}

test('3. an approval due before the next digest goes out now; one decided before the digest is dropped from it', async () => {
  const hour = (new Date().getUTCHours() + 2) % 24
  await ok(call('PATCH', '/v1/auth/notifications', { ...editor, body: { digest: { 'tasks.approval': true }, digestHour: hour, timeZone: 'UTC' } }))
  await approval('quick', 'PT1H')
  assert.equal(sentTo('editor@rev77.test', 'tasks.approval').filter((m) => m.subject.includes('quick')).length, 1, 'a one-hour approval does not wait for the digest')
  const slow = await approval('slow', 'P5D')
  assert.equal(sentTo('editor@rev77.test', 'tasks.approval').filter((m) => m.subject.includes('slow')).length, 0, 'five days: it waits')
  const held = (stmt(app.admin.db, 'SELECT item FROM notification_digest WHERE user_id = ? AND sent_at IS NULL').all(editor.user.id) as { item: string }[]).map((r) => JSON.parse(r.item))
  assert.ok(held.some((i) => i.taskId === slow && i.deadline), JSON.stringify(held))
  automations(app).store.closeTask(slow, { status: 'approved', decidedBy: owner.id, decidedAt: nowIso() })
  assert.equal(await runDigests(app, Date.now() + 26 * HOUR), 0, 'nothing left: no digest')
  assert.equal(sentTo('editor@rev77.test', 'notifications.digest').length, 0)
  // Still open: it is in the digest.
  await approval('open', 'P5D')
  assert.equal(await runDigests(app, Date.now() + 26 * HOUR), 1)
  await settle()
  assert.ok(sentTo('editor@rev77.test', 'notifications.digest')[0].text.includes('“Review open” waits for your decision'))
  await ok(call('PATCH', '/v1/auth/notifications', { ...editor, body: { digest: false, digestHour: null, timeZone: null } }))
})

// ------------------------------------------------------------------------------------------------ 4. agents and sign-in links

test('4. an agent never reads an account email\'s body in the server log, also in dev-inbox mode; a person may there', async () => {
  const id = 'eml_revinvite'
  app.email.store.insertMessage({ id, projectId: null, status: 'captured', source: 'invite', ref: null, tag: 'invite', idempotencyKey: null, from: 'a@cms.test', replyTo: null, to: ['newbie@rev77.test'], originalTo: null,
    subject: 'You have been invited to Separe', body: { text: 'Accept: http://cms.test/admin/accept#ticket=secret-ticket' }, provider: 'capture', providerMessageId: null, attempts: 1, nextAttemptAt: null, leaseUntil: null,
    error: null, transcript: null, sensitive: true, createdAt: nowIso(), sentAt: nowIso(), level: 'server', organizationId: null })
  const person = await ok(call('GET', `/v1/instance/email/messages/${id}`))
  assert.match(person.body.text, /secret-ticket/, 'the dev inbox shows it to the instance admin')
  const agent = await tool(rootPat, 'get_email_message', { scope: 'instance', id })
  assert.ok(agent.ok, JSON.stringify(agent.data))
  assert.equal(agent.data.body, null)
  assert.match(agent.data.bodyHidden, /agents never/)
  assert.doesNotMatch(JSON.stringify(agent.data), /secret-ticket/)
})

test('the organization log hides a failed invitation\'s kept body from its administrators too', async () => {
  const ada = app.admin.userByEmail('ada@rev77.test')!
  const org = app.identity.orgs.forUser(ada.id).find((o) => o.role === 'administrator')!.organization.id
  const id = 'eml_revorginv'
  app.email.store.insertMessage({ id, projectId: null, status: 'failed', source: 'invite', ref: null, tag: 'invite', idempotencyKey: null, from: 'a@cms.test', replyTo: null, to: ['someone@rev77.test'], originalTo: null,
    subject: 'You\'re invited to Rev Org on Separe', body: { text: 'Accept: http://cms.test/admin/accept#ticket=org-ticket' }, provider: 'smtp', providerMessageId: null, attempts: 5, nextAttemptAt: null, leaseUntil: null,
    error: { code: 'email_send_failed', message: 'x' }, transcript: null, sensitive: true, createdAt: nowIso(), sentAt: null, level: 'server', organizationId: org })
  const s = await h.login('ada@rev77.test', 'member-password-1')
  const d = await ok(call('GET', `/v1/organizations/${org}/email/messages/${id}`, { cookie: s.cookie, csrf: s.csrf }))
  assert.equal(d.body, null)
  assert.match(d.bodyHidden, /dev inbox/)
  assert.deepEqual(d.message.to, ['someone@rev77.test'], 'administrators still see who they invited')
})

// ------------------------------------------------------------------------------------------------ minor ones

test('a day of 23 hours: the cut-off steps back by the calendar date', () => {
  // 2026-03-30 00:30 in Bratislava, after the 23-hour 29th: the cut-off is the 29th at 08:00 (06:00 UTC), not the 28th.
  assert.equal(new Date(lastDigestTime(Date.parse('2026-03-29T22:30:00Z'), 8, 'Europe/Bratislava')).toISOString(), '2026-03-29T06:00:00.000Z')
  assert.equal(new Date(lastDigestTime(Date.parse('2026-03-09T04:30:00Z'), 8, 'America/New_York')).toISOString(), '2026-03-08T12:00:00.000Z')
  // The hour that happens twice (the clocks go back): its first time, once a day.
  assert.equal(new Date(lastDigestTime(Date.parse('2026-10-25T01:30:00Z'), 2, 'Europe/Bratislava')).toISOString(), '2026-10-25T00:00:00.000Z')
  assert.equal(new Date(lastDigestTime(Date.parse('2026-10-25T00:30:00Z'), 2, 'Europe/Bratislava')).toISOString(), '2026-10-25T00:00:00.000Z')
  assert.equal(new Date(nextDigestTime(Date.parse('2026-03-28T22:30:00Z'), 8, 'Europe/Bratislava')).toISOString(), '2026-03-29T06:00:00.000Z')
})

test('a held row of a kind that no longer exists is skipped, the rest go out', async () => {
  const hour = (new Date().getUTCHours() + 2) % 24
  await ok(call('PATCH', '/v1/auth/notifications', { ...viewer, body: { digest: true, digestHour: hour, timeZone: 'UTC' } }))
  holdForDigest(app, viewer.user.id, 'retired.kind', pid, 'retired:1', { line: 'Old', url: 'http://cms.test/admin/' })
  await ok(call('POST', `${P}/comments/production`, { ...editor, body: { documentId: 'p1', body: `Again <@${viewer.user.id}>` } }))
  await settle()
  assert.equal(await runDigests(app, Date.now() + 26 * HOUR), 1)
  await settle()
  const d = sentTo('viewer@rev77.test', 'notifications.digest')
  assert.equal(d.length, 1)
  assert.ok(!d[0].text.includes('Old'))
  await ok(call('PATCH', '/v1/auth/notifications', { ...viewer, body: { digest: false, digestHour: null, timeZone: null } }))
})

test('a submission assignment in the digest needs read access to the form\'s submissions when it goes out', async () => {
  const hour = (new Date().getUTCHours() + 2) % 24
  const role = await ok(call('POST', `${V}/roles`, { body: { name: 'Pages only', permissions: ['content:read'], types: { read: ['page'] } } }))
  const pages = await h.member('pages@rev77.test', role.role.id)
  await ok(call('PATCH', '/v1/auth/notifications', { ...pages, body: { digest: true, digestHour: hour, timeZone: 'UTC' } }))
  holdForDigest(app, pages.user.id, 'submissions.assigned', pid, 'assign:x', { line: 'Someone assigned a Lead submission to you', url: 'http://cms.test/admin/', dataset: 'production', formType: 'lead' })
  assert.equal(await runDigests(app, Date.now() + 52 * HOUR), 0, 'a role that reads pages only cannot read the submissions')
  holdForDigest(app, owner.id, 'submissions.assigned', pid, 'assign:y', { line: 'Someone assigned a Lead submission to you', url: 'http://cms.test/admin/', dataset: 'production', formType: 'lead' })
  await ok(call('PATCH', '/v1/auth/notifications', { body: { digest: true, digestHour: hour, timeZone: 'UTC' } }))
  assert.equal(await runDigests(app, Date.now() + 52 * HOUR), 1, 'the owner can')
  await ok(call('PATCH', '/v1/auth/notifications', { body: { digest: false, digestHour: null, timeZone: null } }))
})

test('one email a day per condition: a disk that flaps all day mails once', async () => {
  const GB = 1024 ** 3
  let free = 1 * GB
  const disk = () => ({ free, total: 40 * GB, path: '/flap', host: 'web-flap' })
  let t = Date.now()
  for (let i = 0; i < 6; i++) {
    free = 1 * GB; await runNotices(app, t += HOUR, { disk })
    free = 20 * GB; await runNotices(app, t += HOUR, { disk })
  }
  await settle()
  assert.equal(sentTo('owner@sec.test', 'server.disk').filter((m) => m.subject.endsWith('web-flap')).length, 1)
  free = 1 * GB; await runNotices(app, t + DAY, { disk })
  await settle()
  assert.equal(sentTo('owner@sec.test', 'server.disk').filter((m) => m.subject.endsWith('web-flap')).length, 2, 'the next day')
})

test('only the site\'s own certificate counts', () => {
  assert.equal(certificateCovers(['cms.example.com'], 'cms.example.com'), true)
  assert.equal(certificateCovers(['*.example.com'], 'cms.example.com'), true)
  assert.equal(certificateCovers(['*.example.com'], 'a.cms.example.com'), false)
  assert.equal(certificateCovers(['*.example.com'], 'example.com'), false)
  assert.equal(certificateCovers(['other.example.org', '203.0.113.7'], 'cms.example.com'), false)
  assert.equal(certificateCovers([], 'cms.example.com'), false)
})

test('a security release nobody could be told about yet is told later', async () => {
  const updates = async () => ({ current: '0.76.0', versions: [{ version: '0.90.0', security: true }] })
  stmt(app.admin.db, 'UPDATE users SET email = ? WHERE id = ?').run('root@separe', owner.id) // no instance admin with a working address
  try { await runNotices(app, Date.now(), { ...noDisk, updates }) } finally { stmt(app.admin.db, 'UPDATE users SET email = ? WHERE id = ?').run('owner@sec.test', owner.id) }
  assert.equal(app.admin.settings.raw('notice:security:0.90.0', { fresh: true }), undefined, 'not marked as told')
  await runNotices(app, Date.now(), { ...noDisk, updates })
  await settle()
  assert.equal(sentTo('owner@sec.test', 'server.security').filter((m) => m.subject.includes('0.90.0')).length, 1)
})

test('a settings change and an unsubscribe at the same moment both land', async () => {
  const s = app.admin.settings
  const cas = s.compareAndSet.bind(s)
  let raced = false
  // Another process writes between this one's read and its write: the first compare-and-set fails, the second lands.
  s.compareAndSet = (key: string, expected: string | null, value: string) => {
    if (!raced && key === `notify:${editor.user.id}`) { raced = true; cas(key, expected, JSON.stringify({ email: { 'comments.reply': false } })) ; return false }
    return cas(key, expected, value)
  }
  try { updateNotificationSettings(app, app.admin.userById(editor.user.id)!, { email: { 'submissions.assigned': false } }) } finally { s.compareAndSet = cas }
  assert.equal(raced, true)
  assert.equal(wantsEmail(app, editor.user.id, 'submissions.assigned'), false)
  assert.equal(wantsEmail(app, editor.user.id, 'comments.reply'), false, 'the other write is kept')
  await ok(call('PATCH', '/v1/auth/notifications', { ...editor, body: { email: { 'submissions.assigned': true, 'comments.reply': true } } }))
})

test('the network checks run only where they apply: no site check without the install script, no update request with SEPARE_UPDATE_CHECK=0', async () => {
  const orig = globalThis.fetch
  let fetched = 0
  globalThis.fetch = (async () => { fetched++; throw new Error('no network in tests') }) as typeof fetch
  const prev = process.env.SEPARE_UPDATE_CHECK
  process.env.SEPARE_UPDATE_CHECK = '0'
  try {
    const m = await realMeasure(app)
    assert.equal(await m.site!(), null, 'no Caddy and no SEPARE_SERVER_IPS: no certificate probe, no DNS')
    assert.equal(await m.updates!(), null, 'the update check is off')
    assert.equal(fetched, 0)
  } finally {
    globalThis.fetch = orig
    if (prev === undefined) delete process.env.SEPARE_UPDATE_CHECK; else process.env.SEPARE_UPDATE_CHECK = prev
  }
})

test('approvals too short for a reminder are settled, so 200 of them never hide a later one', async () => {
  const short = await approval('short-a', 'P1D')
  await runNotices(app, Date.now() + 12 * HOUR, noDisk)
  const row = stmt(app.admin.db, 'SELECT reminded_at FROM automation_tasks WHERE id = ?').get(short) as { reminded_at: string | null }
  assert.ok(row.reminded_at, 'claimed without an email')
  assert.equal(sentTo('editor@rev77.test', 'tasks.approval.reminder').filter((m) => m.subject.includes('short-a')).length, 0)
})

const unused: EmailMessage | null = null
void unused
