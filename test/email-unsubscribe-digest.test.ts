// TES-530 (0.77): one-click unsubscribe and the daily digest.
//  - every email a person can turn off carries List-Unsubscribe (an HTTPS link) and List-Unsubscribe-Post (RFC 8058)
//    and the link in its footer; account and security mail, form notifications and typed-in addresses do not
//  - the link is signed for one person and one kind: a changed person, kind or signature does not work; GET only shows
//    a page with a button (mail scanners), POST unsubscribes (one click from the mail app, or the button) without a
//    session or CSRF token, and records user.unsubscribed; the email log and the sandbox never hand the link to others
//  - the digest: the settings (HTTP and MCP, with their denials), notices held instead of sent, one email a day at the
//    person's hour in their time zone, checked again at send time, once across two server processes
// Mail goes to an in-memory transport; nothing leaves the process.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { MemoryTransport, type EmailMessage } from '../src/email/mailer.ts'
import { automations } from '../src/automations/service.ts'
import { wantsEmail, deliveryOf, digestSchedule, DIGEST_KINDS } from '../src/email/notifications.ts'
import { unsubscribeToken, readUnsubscribeToken, unsubscribeUrl } from '../src/email/unsubscribe.ts'
import { runDigests } from '../src/digest/personal.ts'
import { lastDigestTime } from '../src/digest/schedule.ts'
import { sandboxed } from '../src/email/service.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { activityEvents } from './activity-helpers.ts'
import './all-modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const { app, call, pid } = h
const mail = new MemoryTransport()
app.identity.mailer.transport = mail
const P = `/p/${pid}/v1`
const V = `/v1/projects/${pid}`
const C = `${P}/comments/production`
const HOUR = 3600e3
const ok = async (p: Promise<{ status: number; text: string; json: any }>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const settle = () => new Promise((r) => setTimeout(r, 40))
const sentTo = (addr: string, tag?: string) => mail.sent.filter((m) => [m.to].flat().includes(addr) && (!tag || m.tag === tag))
const header = (m: EmailMessage, name: string) => Object.entries(m.headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1]
const linkOf = (m: EmailMessage) => /^<(https?:\/\/[^>]+)>$/.exec(header(m, 'List-Unsubscribe') ?? '')?.[1]
const owner = app.admin.userByEmail('owner@sec.test')!
const oneClick = (url: string, extra: Record<string, unknown> = {}) => call('POST', url, { anonymous: true, raw: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' }, ...extra })
const held = (userId: string) => stmt(app.admin.db, 'SELECT kind, item, batch, sent_at FROM notification_digest WHERE user_id = ? ORDER BY created_at').all(userId) as { kind: string; item: string; batch: string | null; sent_at: string | null }[]

let editor: Awaited<ReturnType<typeof h.member>>
let viewer: Awaited<ReturnType<typeof h.member>>
let reader: Awaited<ReturnType<typeof h.member>>

test('setup: members and a type with comments', async () => {
  editor = await h.member('editor@unsub.test', 'editor')
  viewer = await h.member('viewer@unsub.test', 'viewer')
  reader = await h.member('reader@unsub.test', 'viewer')
  await ok(call('POST', `${V}/schema/deploy`, { body: { schema: { types: [{ name: 'page', type: 'document', options: { comments: true }, fields: [{ name: 'title', type: 'string' }] }] } } }))
  await ok(call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'page', title: 'Spring sale plan' } }, { create: { _id: 'p2', _type: 'page', title: 'Board memo' } }] } }))
  await ok(call('PATCH', `${V}/email`, { body: { log: { storeBodies: true } } })) // bodies stay in the log (for the redaction check)
})

const mention = async (who: { user: { id: string } }, doc = 'p1', text = 'Look') => ok(call('POST', C, { ...editor, body: { documentId: doc, body: `${text} <@${who.user.id}>` } }))

// ------------------------------------------------------------------------------------------------ unsubscribe

test('mail a person can turn off carries List-Unsubscribe, List-Unsubscribe-Post and the footer link; account mail does not', async () => {
  await mention(viewer)
  await settle()
  const m = sentTo('viewer@unsub.test', 'comments.mention')
  assert.equal(m.length, 1)
  const url = linkOf(m[0])!
  assert.match(url, /^http:\/\/cms\.test\/v1\/email\/unsubscribe\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/)
  assert.equal(header(m[0], 'List-Unsubscribe-Post'), 'List-Unsubscribe=One-Click')
  assert.ok(m[0].text.includes(`Turn off mention emails: ${url}`), m[0].text)
  assert.ok(m[0].html!.includes(url))
  assert.ok(m[0].text.includes('Notification settings: http://cms.test/admin/account/notifications'))
  assert.deepEqual(readUnsubscribeToken(app, url.split('/').pop()!), { userId: viewer.user.id, kind: 'comments.mention' })
  // Account and security mail never: a password change notice.
  await ok(call('PATCH', '/v1/auth/me', { ...reader, body: { password: 'a-new-password-12', currentPassword: 'member-password-1' } }))
  await settle()
  const sec = sentTo('reader@unsub.test', 'security-notice')
  assert.equal(sec.length, 1)
  assert.equal(header(sec[0], 'List-Unsubscribe'), undefined)
  assert.doesNotMatch(sec[0].text, /unsubscribe/i)
  // Approvals, through notifyPerson: the same headers, for that kind.
  const svc = automations(app)
  const project = app.project(pid)
  const access = app.identity.userAccess(pid, owner)!
  svc.save({ access, project }, { id: 'unsub-approve', title: 'Unsub review', trigger: { type: 'manual' }, steps: [{ id: 'a', type: 'approval', with: { title: 'Ship it?', assignees: { roles: ['editor'] } } }] } as never)
  svc.enable({ access, project }, 'unsub-approve')
  await svc.run({ access, project }, 'unsub-approve', {})
  await settle()
  const ap = sentTo('editor@unsub.test', 'tasks.approval')
  assert.equal(ap.length, 1)
  assert.deepEqual(readUnsubscribeToken(app, linkOf(ap[0])!.split('/').pop()!), { userId: editor.user.id, kind: 'tasks.approval' })
})

test('the link is signed for one person and one kind: forged, swapped or broken links do not work', async () => {
  const good = unsubscribeToken(app, viewer.user.id, 'comments.reply')
  assert.deepEqual(readUnsubscribeToken(app, good), { userId: viewer.user.id, kind: 'comments.reply' })
  const [payload, sig] = good.split('.')
  const swap = (userId: string, kind: string) => `${Buffer.from(`${userId}\n${kind}`).toString('base64url')}.${sig}`
  for (const bad of [swap(editor.user.id, 'comments.reply'), swap(viewer.user.id, 'comments.mention'), `${payload}.${'A'.repeat(43)}`, `${payload}.${sig.slice(0, 42)}`, payload, '', 'x.y',
    unsubscribeToken(app, viewer.user.id, 'made.up'), `${'a'.repeat(500)}.${sig}`]) {
    assert.equal(readUnsubscribeToken(app, bad), null, bad.slice(0, 60))
    const g = await call('GET', `/v1/email/unsubscribe/${bad || 'x'}`, { anonymous: true })
    assert.equal(g.status, 404)
    assert.match(g.text, /This link does not work/)
    const p = await oneClick(`/v1/email/unsubscribe/${bad || 'x'}`)
    assert.equal(p.status, 404)
    assert.equal(p.json.error.code, 'invalid_unsubscribe_link')
    assert.ok(p.json.error.hint)
  }
  assert.equal(wantsEmail(app, viewer.user.id, 'comments.reply'), true)
  assert.equal(wantsEmail(app, editor.user.id, 'comments.reply'), true)
})

test('GET shows a confirmation page and changes nothing; the one-click POST unsubscribes without a session and is recorded', async () => {
  const url = unsubscribeUrl(app, viewer.user.id, 'comments.mention')
  for (let i = 0; i < 3; i++) { // a mail scanner fetching the link, twice, and a link preview
    const g = await call('GET', url, { anonymous: true })
    assert.equal(g.status, 200)
    assert.match(g.headers.get('content-type') ?? '', /text\/html/)
    assert.equal(g.headers.get('cache-control'), 'no-store')
    assert.equal(g.headers.get('referrer-policy'), 'no-referrer')
    assert.match(g.headers.get('content-security-policy') ?? '', /default-src 'none'/)
    assert.match(g.text, /<form method="post" action="\/v1\/email\/unsubscribe\/[^"]+"><input type="hidden" name="List-Unsubscribe" value="One-Click"><button type="submit">Unsubscribe<\/button>/)
    assert.doesNotMatch(g.text, /<script/)
  }
  assert.equal(wantsEmail(app, viewer.user.id, 'comments.mention'), true, 'a GET never unsubscribes')
  const r = await oneClick(url)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json, { unsubscribed: true, kind: 'comments.mention', kinds: ['comments.mention'] })
  assert.equal(wantsEmail(app, viewer.user.id, 'comments.mention'), false)
  assert.equal(wantsEmail(app, viewer.user.id, 'comments.reply'), true, 'only that kind')
  const ev = activityEvents(app, { action: 'user.unsubscribed' })
  assert.equal(ev.length, 1)
  assert.equal(ev[0].actor.id, viewer.user.id)
  assert.deepEqual(ev[0].details, { kind: 'comments.mention', kinds: ['comments.mention'], oneClick: true })
  // Again: still fine, nothing recorded twice. The browser's button gets the page.
  const again = await oneClick(url, { headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html' } })
  assert.equal(again.status, 200)
  assert.match(again.text, /“Comment mentions” emails were already off/)
  assert.equal(activityEvents(app, { action: 'user.unsubscribed' }).length, 1)
  // No more mention emails.
  await mention(viewer, 'p1', 'Again')
  await settle()
  assert.equal(sentTo('viewer@unsub.test', 'comments.mention').length, 1)
  await ok(call('PATCH', '/v1/auth/notifications', { ...viewer, body: { email: { 'comments.mention': true } } }))
})

test('a signed-in browser posting the page\'s form needs no CSRF token (the link is the authority)', async () => {
  const url = unsubscribeUrl(app, reader.user.id, 'comments.reply')
  const r = await call('POST', url, { cookie: reader.cookie, csrf: '', raw: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html,*/*' } })
  assert.equal(r.status, 200, r.text)
  assert.match(r.text, /You are unsubscribed/)
  assert.equal(wantsEmail(app, reader.user.id, 'comments.reply'), false)
  // Another person's signed-in session does not change whose link it is.
  const theirs = unsubscribeUrl(app, editor.user.id, 'comments.reply')
  await call('POST', theirs, { cookie: reader.cookie, csrf: reader.csrf, raw: '', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  assert.equal(wantsEmail(app, editor.user.id, 'comments.reply'), false, 'the link is the editor\'s')
  assert.equal(wantsEmail(app, reader.user.id, 'comments.reply'), false)
  await ok(call('PATCH', '/v1/auth/notifications', { ...reader, body: { email: { 'comments.reply': true } } }))
  await ok(call('PATCH', '/v1/auth/notifications', { ...editor, body: { email: { 'comments.reply': true } } }))
})

test('whoever reads the email log does not get the recipient\'s link; the sandbox removes it', async () => {
  const row = app.email.store.listMessages({ projectId: pid, source: ['notification'], limit: 50 }).find((m) => m.tag === 'comments.mention')!
  assert.ok(row.body?.text.includes('/v1/email/unsubscribe/'), 'stored for retries and resends')
  assert.ok(row.body?.headers?.['List-Unsubscribe'], 'the headers too')
  const d = await ok(call('GET', `${V}/email/messages/${row.id}`))
  assert.ok(d.body, 'the owner may read it')
  assert.doesNotMatch(d.body.text, /unsubscribe\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}/)
  assert.match(d.body.text, /unsubscribe\/\[redacted\]/)
  assert.doesNotMatch(d.body.html, /unsubscribe\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}/)
  const url = unsubscribeUrl(app, viewer.user.id, 'tasks.approval')
  const s = sandboxed({ to: 'viewer@unsub.test', subject: 'S', text: `Off: ${url}`, html: `<a href="${url}">Off</a>`, headers: { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', 'X-Other': '1' } }, ['viewer@unsub.test'], ['tester@unsub.test'])
  assert.equal(header(s, 'List-Unsubscribe'), undefined)
  assert.equal(header(s, 'List-Unsubscribe-Post'), undefined)
  assert.equal(header(s, 'X-Other'), '1')
  assert.ok(!s.text.includes(url) && !s.html!.includes(url))
})

// ------------------------------------------------------------------------------------------------ digest settings

test('digest settings: HTTP for the person\'s own session, every check before anything is saved', async () => {
  const d = await ok(call('GET', '/v1/auth/notifications', viewer))
  assert.deepEqual(Object.keys(d.digest).sort(), [...DIGEST_KINDS].sort())
  assert.ok(Object.values(d.digest).every((v) => v === false))
  assert.equal(d.digestHour, 8)
  assert.equal(d.timeZone, null)
  assert.deepEqual(d.digestTimeZone, { zone: 'UTC', source: 'instance' })
  assert.ok(d.kinds.find((k: any) => k.id === 'comments.mention').digestible)
  assert.equal(d.kinds.find((k: any) => k.id === 'automations.alert').digestible, false)
  for (const [body, code] of [
    [{ digest: { 'automations.alert': true } }, 'bad_request'], [{ digest: { 'nope.kind': true } }, 'bad_request'], [{ digest: { 'comments.mention': 'yes' } }, 'bad_request'], [{ digest: 'all' }, 'bad_request'],
    [{ digestHour: 24 }, 'bad_request'], [{ digestHour: 7.5 }, 'bad_request'], [{ digestHour: '8' }, 'bad_request'], [{ timeZone: 'Mars/Olympus' }, 'invalid_time_zone'], [{ timeZone: 42 }, 'invalid_time_zone'],
    [{ email: { 'tasks.approval': false }, digestHour: 99 }, 'bad_request'], [{ surprise: true }, 'bad_request'],
  ] as const) {
    const r = await call('PATCH', '/v1/auth/notifications', { ...viewer, body })
    assert.equal(r.status, 400, JSON.stringify(body))
    assert.equal(r.json.error.code, code, JSON.stringify(body))
    assert.ok(r.json.error.hint, JSON.stringify(body))
  }
  assert.equal(wantsEmail(app, viewer.user.id, 'tasks.approval'), true, 'a refused patch saves nothing')
  const on = await ok(call('PATCH', '/v1/auth/notifications', { ...viewer, body: { digest: true, digestHour: 6, timeZone: 'Europe/Bratislava' } }))
  assert.ok(Object.values(on.digest).every((v) => v === true))
  assert.equal(on.digestHour, 6)
  assert.deepEqual(on.digestTimeZone, { zone: 'Europe/Bratislava', source: 'person' })
  assert.equal(deliveryOf(app, viewer.user.id, 'comments.mention'), 'digest')
  assert.equal(deliveryOf(app, viewer.user.id, 'automations.alert'), 'now', 'alerts never wait')
  assert.equal(deliveryOf(app, editor.user.id, 'comments.mention'), 'now', 'one person\'s choice')
  const off = await ok(call('PATCH', '/v1/auth/notifications', { ...viewer, body: { digest: { 'submissions.assigned': false }, digestHour: null, timeZone: null } }))
  assert.equal(off.digest['submissions.assigned'], false)
  assert.equal(off.digest['comments.mention'], true)
  assert.equal(off.digestHour, 8)
  assert.equal(off.timeZone, null)
  const ev = activityEvents(app, { action: 'user.notifications_updated' }).find((e) => e.actor.id === viewer.user.id)!
  assert.equal((ev.details as any).digest['submissions.assigned'], false)
  // A token acts for nobody.
  const token = await h.token(['content:read', 'content:write'])
  assert.equal((await call('PATCH', '/v1/auth/notifications', { token, body: { digest: true } })).status, 401)
})

test('the digest\'s time zone: the person\'s, else the one their projects share, else UTC', async () => {
  const u = app.admin.userById(reader.user.id)!
  assert.deepEqual(digestSchedule(app, u), { hour: 8, timeZone: 'UTC', source: 'instance' })
  app.admin.updateProject(pid, { settings: { timeZone: 'America/New_York' } as never })
  assert.deepEqual(digestSchedule(app, u), { hour: 8, timeZone: 'America/New_York', source: 'project' })
  await ok(call('PATCH', '/v1/auth/notifications', { ...reader, body: { timeZone: 'Asia/Tokyo' } }))
  assert.deepEqual(digestSchedule(app, u), { hour: 8, timeZone: 'Asia/Tokyo', source: 'person' })
  await ok(call('PATCH', '/v1/auth/notifications', { ...reader, body: { timeZone: null } }))
  app.admin.updateProject(pid, { settings: { timeZone: undefined } as never })
})

test('the cut-off: the last time it was the hour in the zone, across a daylight saving change', () => {
  // Europe/Bratislava moves from CET (UTC+1) to CEST (UTC+2) on 2026-03-29 at 02:00.
  assert.equal(new Date(lastDigestTime(Date.parse('2026-03-29T10:00:00Z'), 8, 'Europe/Bratislava')).toISOString(), '2026-03-29T06:00:00.000Z')
  assert.equal(new Date(lastDigestTime(Date.parse('2026-03-29T05:00:00Z'), 8, 'Europe/Bratislava')).toISOString(), '2026-03-28T07:00:00.000Z')
  assert.equal(new Date(lastDigestTime(Date.parse('2026-11-20T08:00:00Z'), 8, 'UTC')).toISOString(), '2026-11-20T08:00:00.000Z', 'at the hour itself')
  assert.equal(new Date(lastDigestTime(Date.parse('2026-11-20T23:30:00Z'), 0, 'Asia/Tokyo')).toISOString(), '2026-11-20T15:00:00.000Z')
})

test('digest over MCP: a personal agent token with write access changes it; a read-only one cannot', async () => {
  let id = 0
  const tool = async (token: string, name: string, args: Record<string, unknown>) => {
    const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } } })).json
    const parsed = JSON.parse(r.result.content[0].text)
    return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
  }
  const writer = await h.member('writer@unsub.test', 'editor')
  const pat = await ok(call('POST', '/v1/auth/agent-tokens', { ...writer, body: { label: 'agent' } }))
  const set = await tool(pat.secret, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { digest: { 'tasks.approval': true }, digestHour: 17, timeZone: 'Europe/London' } })
  assert.ok(set.ok, JSON.stringify(set.data))
  assert.equal(set.data.digest['tasks.approval'], true)
  assert.equal(set.data.digestHour, 17)
  assert.equal(deliveryOf(app, writer.user.id, 'tasks.approval'), 'digest')
  const bad = await tool(pat.secret, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { digest: { 'server.alerts': true } } })
  assert.equal(bad.ok, false)
  assert.equal(bad.data.code, 'bad_request')
  const ro = await ok(call('POST', '/v1/auth/agent-tokens', { ...reader, body: { label: 'reader' } }))
  const denied = await tool(ro.secret, 'call_api', { method: 'PATCH', path: '/v1/auth/notifications', body: { digest: false } })
  assert.equal(denied.ok, false)
  assert.equal(denied.data.code, 'forbidden')
  assert.equal(deliveryOf(app, writer.user.id, 'tasks.approval'), 'digest')
  assert.equal(deliveryOf(app, reader.user.id, 'tasks.approval'), 'now', 'the read-only credential changed nothing')
  const read = await tool(pat.secret, 'call_api', { path: '/v1/auth/notifications' })
  assert.ok(read.ok)
  assert.equal(read.data.digest['tasks.approval'], true)
  assert.deepEqual(read.data.digestTimeZone, { zone: 'Europe/London', source: 'person' })
})

// ------------------------------------------------------------------------------------------------ the digest itself

test('the digest: held instead of sent, one email at the person\'s hour, checked again when it goes out', async () => {
  const hour = (new Date().getUTCHours() + 2) % 24 // never the hour that is just passing
  await ok(call('PATCH', '/v1/auth/notifications', { ...viewer, body: { digest: true, digestHour: hour, timeZone: 'UTC' } }))
  const before = sentTo('viewer@unsub.test').length
  await mention(viewer, 'p1', 'First')
  await mention(viewer, 'p2', 'Second')
  await mention(viewer, 'p1', 'Third')
  await settle()
  assert.equal(sentTo('viewer@unsub.test').length, before, 'no single emails')
  assert.equal(held(viewer.user.id).length, 3)
  // The document p2 goes away; the mention of p1 stays readable.
  await ok(call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ delete: { id: 'p2' } }] } }))
  // Before the hour: nothing goes.
  assert.equal(await runDigests(app, Date.now()), 0)
  assert.equal(sentTo('viewer@unsub.test', 'notifications.digest').length, 0)
  const later = Date.now() + 26 * HOUR
  assert.equal(await runDigests(app, later), 1)
  assert.equal(await runDigests(app, later + 60_000), 0, 'once')
  await settle()
  const d = sentTo('viewer@unsub.test', 'notifications.digest')
  assert.equal(d.length, 1)
  assert.match(d[0].subject, /^Daily digest: 3 notifications · cms\.test$/)
  assert.ok(d[0].text.includes('mentioned you in a comment on “Spring sale plan” (page)'), d[0].text)
  assert.ok(!d[0].text.includes('Board memo'), 'a document that is gone is not named')
  assert.ok(d[0].text.includes('mentioned you in a comment\nOpen:') || /mentioned you in a comment\n/.test(d[0].text), d[0].text)
  assert.ok(d[0].text.includes(`/admin/p/${pid}/production/content/page/p1?comment=`))
  assert.deepEqual(readUnsubscribeToken(app, linkOf(d[0])!.split('/').pop()!), { userId: viewer.user.id, kind: 'digest' })
  const row = app.email.store.listMessages({ projectId: null, source: ['notification'], limit: 20 }).find((m) => m.tag === 'notifications.digest')
  assert.ok(row, 'server mail, source notification (Server admin › Email)')
  assert.ok(held(viewer.user.id).every((r) => r.sent_at))
})

test('the digest drops what the person may no longer get, and sends nothing when nothing is left', async () => {
  await mention(viewer, 'p1', 'Fourth')
  await settle()
  await ok(call('PATCH', '/v1/auth/notifications', { ...viewer, body: { email: { 'comments.mention': false } } }))
  assert.equal(await runDigests(app, Date.now() + 52 * HOUR), 0)
  assert.equal(sentTo('viewer@unsub.test', 'notifications.digest').length, 1)
  await ok(call('PATCH', '/v1/auth/notifications', { ...viewer, body: { email: { 'comments.mention': true } } }))
  // Someone who left the project: their held items go.
  await mention(viewer, 'p1', 'Fifth')
  await settle()
  await ok(call('DELETE', `${V}/members/${viewer.user.id}`))
  assert.equal(await runDigests(app, Date.now() + 80 * HOUR), 0)
  assert.equal(sentTo('viewer@unsub.test', 'notifications.digest').length, 1)
  await ok(call('POST', `${V}/members`, { body: { email: 'viewer@unsub.test', role: 'viewer' } }))
})

test('two server processes on one database send one digest between them', async () => {
  const hour = (new Date().getUTCHours() + 2) % 24 // never the hour that is just passing
  await ok(call('PATCH', '/v1/auth/notifications', { ...editor, body: { digest: true, digestHour: hour, timeZone: 'UTC' } }))
  // The editor is mentioned by the owner.
  await ok(call('POST', C, { body: { documentId: 'p1', body: `Please check <@${editor.user.id}>` } }))
  await settle()
  assert.equal(held(editor.user.id).filter((r) => !r.sent_at).length, 1)
  const other = new App(loadConfig({ dataDir: h.dir, publicUrl: 'http://cms.test' }))
  other.identity.mailer.transport = mail
  const later = Date.now() + 26 * HOUR
  const [a, b] = await Promise.all([runDigests(app, later), runDigests(other, later)])
  assert.equal(a + b, 1)
  await settle()
  assert.equal(sentTo('editor@unsub.test', 'notifications.digest').length, 1)
  // Unsubscribing from the digest turns off the kinds it held.
  const d = sentTo('editor@unsub.test', 'notifications.digest')[0]
  const r = await oneClick(linkOf(d)!)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.kinds.sort(), [...DIGEST_KINDS].sort())
  for (const k of DIGEST_KINDS) assert.equal(wantsEmail(app, editor.user.id, k), false, k)
  assert.equal(wantsEmail(app, editor.user.id, 'automations.alert'), true)
  await ok(call('PATCH', '/v1/auth/notifications', { ...editor, body: { email: Object.fromEntries(DIGEST_KINDS.map((k) => [k, true])), digest: false, digestHour: null, timeZone: null } }))
})

test('a digest that could not be logged is tried again, with the same key', async () => {
  const hour = (new Date().getUTCHours() + 2) % 24 // never the hour that is just passing
  await ok(call('PATCH', '/v1/auth/notifications', { ...reader, body: { digest: true, digestHour: hour, timeZone: 'UTC' } }))
  await mention(reader)
  await settle()
  const send = app.email.send.bind(app.email)
  app.email.send = (async () => { throw new Error('database busy') }) as never
  const later = Date.now() + 26 * HOUR
  try { assert.equal(await runDigests(app, later), 0) } finally { app.email.send = send }
  assert.ok(held(reader.user.id).some((r) => !r.batch), 'released')
  assert.equal(await runDigests(app, later + 1000), 1)
  await settle()
  assert.equal(sentTo('reader@unsub.test', 'notifications.digest').length, 1)
  await ok(call('PATCH', '/v1/auth/notifications', { ...reader, body: { digest: false, digestHour: null, timeZone: null } }))
})

test('a disabled account gets no digest, now or later', async () => {
  const hour = (new Date().getUTCHours() + 2) % 24 // never the hour that is just passing
  const gone = await h.member('gone@unsub.test', 'viewer')
  await ok(call('PATCH', '/v1/auth/notifications', { ...gone, body: { digest: true, digestHour: hour, timeZone: 'UTC' } }))
  await mention(gone)
  await settle()
  app.admin.updateUser(gone.user.id, { status: 'disabled' })
  await runDigests(app, Date.now() + 26 * HOUR)
  app.admin.updateUser(gone.user.id, { status: 'active' })
  await runDigests(app, Date.now() + 52 * HOUR)
  await settle()
  assert.equal(sentTo('gone@unsub.test', 'notifications.digest').length, 0)
})

test('the headers reach SMTP and the API providers (no line breaks, only the allowed names)', async () => {
  const { buildMime } = await import('../src/email/mailer.ts')
  const url = unsubscribeUrl(app, viewer.user.id, 'tasks.approval')
  const mime = buildMime({ from: 'Separe <no-reply@cms.test>', to: 'viewer@unsub.test', subject: 'S', text: 'T', headers: { 'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', 'Bcc': 'evil@x.test' } })
  assert.ok(mime.includes(`\r\nList-Unsubscribe: <${url}>\r\n`))
  assert.ok(mime.includes('\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n'))
  assert.ok(!/\r\nBcc:/i.test(mime), 'other names are dropped')
  assert.throws(() => buildMime({ from: 'a@cms.test', to: 'b@cms.test', subject: 'S', text: 'T', headers: { 'List-Unsubscribe': '<https://x.test>\r\nBcc: evil@x.test' } }), /line breaks/)
})

test('guessing links is throttled per address (only links that do not work count)', async () => {
  for (let i = 0; i < 40; i++) await call('POST', `/v1/email/unsubscribe/${'x'.repeat(10)}.${'y'.repeat(43)}`, { anonymous: true, raw: '' })
  const r = await oneClick(`/v1/email/unsubscribe/${'z'.repeat(10)}.${'y'.repeat(43)}`)
  assert.equal(r.status, 429)
  assert.equal(r.json.error.code, 'rate_limited')
  // A link that works still works from that address.
  const g = await call('GET', unsubscribeUrl(app, viewer.user.id, 'tasks.approval'), { anonymous: true })
  assert.equal(g.status, 200)
  const p = await oneClick(unsubscribeUrl(app, viewer.user.id, 'tasks.approval'))
  assert.equal(p.status, 200, p.text)
  await ok(call('PATCH', '/v1/auth/notifications', { ...viewer, body: { email: { 'tasks.approval': true } } }))
})
