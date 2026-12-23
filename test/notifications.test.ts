// The notifications module (src/notifications/): channels, rules and deliveries at three levels. A local HTTP
// receiver stands in for the chats and the SMS providers; nothing leaves the machine.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage } from 'node:http'
import { createHmac } from 'node:crypto'
import type { AddressInfo } from 'node:net'

process.env.SEPARE_SECRET_KEY ??= 'test-secret-key-for-notification-channels-0123'
const { securityHarness } = await import('./security-helpers.ts')
const { notifications } = await import('../src/notifications/service.ts')
const { setSmsApiBase } = await import('../src/channels/kinds/sms.ts')
const { quietUntil, inLevel } = await import('../src/notifications/rules.ts')
const { buildMessage, deliveryEvent } = await import('../src/notifications/render.ts')
const { PAUSE_AFTER_FAILURES, renderFor } = await import('../src/channels/registry.ts')
const { callApi } = await import('../src/mcp/dispatch.ts')

// ------------------------------------------------------------------------------------------- the local receiver
interface Hit { path: string; headers: IncomingMessage['headers']; body: string; json: any }
const hits: Hit[] = []
let answer = 200
const receiver = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => { body += c })
  req.on('end', () => {
    let json: any = null
    try { json = JSON.parse(body) } catch { json = Object.fromEntries(new URLSearchParams(body)) }
    hits.push({ path: req.url ?? '', headers: req.headers, body, json })
    res.writeHead(answer, { 'content-type': 'application/json' })
    res.end(req.url?.startsWith('/vonage') ? JSON.stringify({ messages: [{ status: '0' }] }) : JSON.stringify({ ok: answer < 300 }))
  })
})
await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`
setSmsApiBase({ twilio: `${base}/twilio`, vonage: `${base}/vonage` })

const h = await securityHarness()
const { app, call, pid } = h
const svc = notifications(app)
svc.allowPrivate = true
after(() => { setSmsApiBase(null); receiver.close(); h.cleanup() })

const P = `/v1/projects/${pid}`
const take = () => hits.splice(0)
/** Let heard entries be matched, then send what is due. */
const pump = async () => { await new Promise((r) => setTimeout(r, 30)); await svc.settle(); await svc.tick() }
const mutate = (mutations: unknown[]) => call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations } })
const publishPost = async (id: string, title: string) => {
  const r = await mutate([{ createOrReplace: { _id: id, _type: 'post', title } }])
  assert.equal(r.status, 200, r.text)
}

test('setup: a public and a private type', async () => {
  const r = await call('POST', `${P}/schema/deploy`, { body: { schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
  ] } } })
  assert.equal(r.status, 200, r.text)
})

test('off by default: the routes answer 404 module_disabled until the module is on', async () => {
  const r = await call('GET', `${P}/notification-channels`)
  assert.equal(r.status, 404, r.text)
  assert.equal(r.json.error.code, 'module_disabled')
  assert.equal((await call('GET', '/v1/instance/notification-rules')).status, 404)
  const on = await call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: true } } })
  assert.equal(on.status, 200, on.text)
  const x = await call('GET', `${P}/notification-channels`)
  assert.equal(x.status, 200, x.text)
  assert.deepEqual(x.json.channels, [])
})

test('denial: anonymous, an editor and a project admin of another level are refused', async () => {
  assert.equal((await call('GET', `${P}/notification-channels`, { anonymous: true })).status, 401)
  const ed = await h.member('editor@notify.test', 'editor')
  for (const [m, path] of [['GET', `${P}/notification-channels`], ['POST', `${P}/notification-rules`], ['GET', `${P}/notification-deliveries`]] as const) {
    const r = await call(m, path, { cookie: ed.cookie, csrf: ed.csrf, ...(m === 'POST' ? { body: { name: 'x' } } : {}) })
    assert.equal(r.status, 403, `${m} ${path}: ${r.text}`)
  }
  const admin = await h.member('admin@notify.test', 'admin')
  assert.equal((await call('GET', '/v1/instance/notification-channels', { cookie: admin.cookie, csrf: admin.csrf })).status, 403, 'a project admin is not a server admin')
  const oid = app.admin.project(pid)!.organizationId!
  const org = await call('GET', `/v1/organizations/${oid}/notification-channels`, { cookie: ed.cookie, csrf: ed.csrf })
  assert.ok(org.status === 403 || org.status === 404, org.text)
  // A token with read permissions only.
  const t = await h.token(['content:read'])
  assert.equal((await call('GET', `${P}/notification-rules`, { token: t })).status, 403)
})

let hook = ''
let secret = ''
test('a signed JSON webhook: the URL is never shown, the test message is signed', async () => {
  const bad = await call('POST', `${P}/notification-channels`, { body: { name: 'Hook', kind: 'webhook', url: 'ftp://x' } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_notification_channel')
  assert.ok(bad.json.error.hint)
  const r = await call('POST', `${P}/notification-channels`, { body: { name: 'Hook', kind: 'webhook', url: `${base}/hook/secret-path-123` } })
  assert.equal(r.status, 201, r.text)
  hook = r.json.channel.id
  secret = r.json.signingSecret
  assert.match(secret, /^whsec_/)
  assert.doesNotMatch(JSON.stringify(r.json.channel), /secret-path-123/)
  assert.equal(r.json.channel.target, `${base}/…`)
  const list = await call('GET', `${P}/notification-channels`)
  assert.doesNotMatch(list.text, /secret-path-123|whsec_/)
  assert.equal(list.json.channels[0].secrets.url.set, true)
  assert.equal(list.json.channels[0].secrets.url.hint, `${base}/…`, 'a URL\'s hint is its origin, never its last characters (a chat\'s token)')
  assert.doesNotMatch(list.text, /-123/)

  take()
  const t = await call('POST', `${P}/notification-channels/${hook}/test`)
  assert.equal(t.status, 200, t.text)
  assert.equal(t.json.ok, true, t.text)
  const [hit] = take()
  assert.equal(hit.path, '/hook/secret-path-123')
  assert.equal(hit.json.type, 'separe.notification')
  assert.equal(hit.json.test, true)
  assert.match(hit.json.title, /^Separe test:/)
  const [ts, v1] = String(hit.headers['separe-signature']).split(',').map((x) => x.split('=')[1])
  assert.equal(v1, createHmac('sha256', secret).update(`${ts}.${hit.body}`).digest('hex'), 'the signature is the content webhooks\' scheme')
  const log = await call('GET', `${P}/notification-deliveries?channel=${hook}`)
  assert.equal(log.json.deliveries[0].status, 'sent')
  assert.equal(log.json.deliveries[0].test, true)
})

let gchat = ''
let rule = ''
test('a rule sends a matching entry to Google Chat with a link back to the Studio', async () => {
  const c = await call('POST', `${P}/notification-channels`, { body: { name: 'Team chat', kind: 'google_chat', url: `${base}/chat` } })
  assert.equal(c.status, 201, c.text)
  assert.ok(c.json.warnings.length, 'a URL outside chat.googleapis.com is warned about')
  gchat = c.json.channel.id
  const bad = await call('POST', `${P}/notification-rules`, { body: { name: 'Posts', filters: { action: ['document.*'] }, channels: ['nch_nope'] } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_notification_rule')
  const noAction = await call('POST', `${P}/notification-rules`, { body: { name: 'Posts', filters: {}, channels: [gchat] } })
  assert.equal(noAction.status, 422, noAction.text)
  const r = await call('POST', `${P}/notification-rules`, { body: { name: 'Posts', filters: { action: ['document.*'], docType: ['post'] }, channels: [gchat] } })
  assert.equal(r.status, 201, r.text)
  rule = r.json.rule.id
  take()
  await publishPost('p1', 'Hello world')
  await pump()
  const got = take()
  assert.equal(got.length, 1, JSON.stringify(got.map((x) => x.json)))
  // A card in a thread of its document: Google Chat replies there, or starts it.
  assert.equal(got[0].path, '/chat?messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD')
  assert.deepEqual(Object.keys(got[0].json), ['fallbackText', 'cardsV2', 'thread'])
  assert.match(got[0].json.fallbackText, /Hello world/)
  assert.match(got[0].json.thread.threadKey, /^separe-[0-9a-f]{24}$/)
  const card = got[0].json.cardsV2[0].card
  assert.match(card.header.title, /Hello world/)
  assert.match(card.header.subtitle, / · /, 'the project and the organization')
  const widgets = card.sections[0].widgets
  assert.deepEqual(widgets.filter((w: any) => w.decoratedText).map((w: any) => w.decoratedText.topLabel), ['Who', 'What', 'When'])
  const button = widgets.find((w: any) => w.buttonList).buttonList.buttons[0]
  assert.equal(button.text, 'Open in Separe')
  assert.match(button.onClick.openLink.url, new RegExp(`^http://cms\\.test/admin/p/${pid}/production/activity/`))
  // The same document again: the same thread. The changed fields are a row, not a parenthesis in the title.
  await publishPost('p1', 'Hello world again')
  await pump()
  const again = take()
  assert.equal(again[0].json.thread.threadKey, got[0].json.thread.threadKey)
  app.activity.record({ action: 'notification.rule_updated', projectId: pid, target: { type: 'notification_rule', id: 'nrl_x', label: 'Team' }, details: { name: 'Team', fields: ['name', 'channels'] } })
  const ev = deliveryEvent(app.activity.store.latest({ projectId: pid }, 1)[0], null)
  const m = buildMessage([ev], 1, null, { project: 'Demo', organization: 'Org', rule: 'R' })
  assert.equal(m.title, 'Changed the notification rule “Team”')
  assert.deepEqual(m.facts!.find((f) => f.label === 'Changed'), { label: 'Changed', value: 'name, channels' })
})

test('a private type and other projects stay out; includePrivate lets the private type in', async () => {
  take()
  await mutate([{ createOrReplace: { _id: 'm1', _type: 'memo', title: 'Secret memo' } }])
  // A rule on every action of this project also does not see the memo.
  const all = await call('POST', `${P}/notification-rules`, { body: { name: 'All', filters: { action: ['*'] }, channels: [gchat] } })
  assert.equal(all.status, 201, all.text)
  await mutate([{ createOrReplace: { _id: 'm2', _type: 'memo', title: 'Another memo' } }])
  // Another project's entry.
  const p2 = await call('POST', '/v1/projects', { body: { name: 'Other' } })
  assert.equal(p2.status, 201, p2.text)
  app.activity.record({ action: 'project.updated', projectId: p2.json.project.id, target: { type: 'project', id: p2.json.project.id, label: 'Other' } })
  await pump()
  const texts = take().map((x) => JSON.stringify(x.json))
  assert.ok(!texts.some((t) => /memo/i.test(t)), texts.join('\n'))
  assert.ok(!texts.some((t) => /Other/.test(t)), 'another project\'s entry never reaches this project\'s rule')
  await call('DELETE', `${P}/notification-rules/${all.json.rule.id}`)

  const inc = await call('POST', `${P}/notification-rules`, { body: { name: 'Memos', filters: { action: ['document.*'], docType: ['memo'] }, channels: [gchat], includePrivate: true } })
  assert.equal(inc.status, 201, inc.text)
  await mutate([{ createOrReplace: { _id: 'm3', _type: 'memo', title: 'Shared memo' } }])
  await pump()
  const shared = take()
  assert.ok(shared.some((x) => /m3 \(memo\)/.test(JSON.stringify(x.json))), JSON.stringify(shared.map((x) => x.json)))
  await call('DELETE', `${P}/notification-rules/${inc.json.rule.id}`)
})

test('levels: an organization rule leaves out entries outside the organization (the outsiders\' server copies)', () => {
  const org = { level: 'organization' as const, organizationId: 'org_a', projectId: null }
  assert.equal(inLevel({ projectId: null, organizationId: null }, org), false)
  assert.equal(inLevel({ projectId: 'p', organizationId: 'org_b' }, org), false)
  assert.equal(inLevel({ projectId: 'p', organizationId: 'org_a' }, org), true)
  assert.equal(inLevel({ projectId: null, organizationId: null }, { level: 'instance', organizationId: null, projectId: null }), true)
})

test('form.submitted: a rule hears of a sent form only with private types included, and never gets what was written', async () => {
  const deploy = await call('POST', `${P}/schema/deploy`, { body: { message: 'a form', schema: { types: [
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
    { name: 'enquiry', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }, { name: 'message', type: 'text' }] },
  ] } } })
  assert.equal(deploy.status, 200, deploy.text)
  const rule = async (name: string, extra: object) => {
    const r = await call('POST', `${P}/notification-rules`, { body: { name, filters: { action: ['form.submitted'] }, channels: [gchat], ...extra } })
    assert.equal(r.status, 201, r.text)
    return r.json.rule?.id ?? r.json.id
  }
  const send = async () => { const r = await call('POST', `/p/${pid}/v1/forms/production/enquiry`, { anonymous: true, body: { email: 'lead@example.com', message: 'A secret wish' } }); assert.ok(r.status < 300, r.text) }
  const closed = await rule('Forms, private left out', {})
  take()
  await send(); await pump()
  assert.equal(take().length, 0, 'a submission is private: the rule without includePrivate stays silent')
  await call('DELETE', `${P}/notification-rules/${closed}`)
  const open = await rule('Forms', { includePrivate: true })
  const other = await rule('Another form', { includePrivate: true, filters: { action: ['form.submitted'], docType: ['memo'] } })
  await send()
  await mutate([{ createOrReplace: { _id: 'memo-form', _type: 'memo', title: 'Not a form' } }])
  await pump()
  const got = take()
  assert.equal(got.length, 1, 'one message: the created memo is not a sent form')
  assert.match(got[0].body, /New submission of enquiry/)
  assert.doesNotMatch(got[0].body, /lead@example|secret wish/)
  const preview = await call('POST', `${P}/notification-rules`, { body: { name: 'P', filters: { action: ['form.submitted'] }, channels: [gchat], includePrivate: true, dryRun: true } })
  assert.ok(preview.json.preview.matched >= 2 && preview.json.preview.entries.every((e: any) => e.action === 'form.submitted'), preview.text)
  const cat = await call('GET', `${P}/notification-rules/actions`)
  assert.ok(cat.json.groups.some((g: any) => g.actions.some((a: any) => a.action === 'form.submitted')))
  for (const id of [open, other]) await call('DELETE', `${P}/notification-rules/${id}`)
})

test('the preview (dryRun) saves nothing and shows what the rule would have sent', async () => {
  const before = (await call('GET', `${P}/notification-rules`)).json.rules.length
  const r = await call('POST', `${P}/notification-rules`, { body: { name: 'Preview', filters: { action: ['document.*'], docType: ['post'] }, channels: [gchat, hook], dryRun: true } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.dryRun, true)
  assert.ok(r.json.preview.matched >= 1)
  assert.ok(r.json.preview.entries.every((e: any) => e.action.startsWith('document.')))
  assert.ok(!r.json.preview.entries.some((e: any) => /memo/i.test(e.summary)), 'the preview leaves private types out too')
  const chat = r.json.preview.channels.find((c: any) => c.id === gchat)
  assert.ok(chat.payload.cardsV2)
  assert.equal(r.json.preview.channels.find((c: any) => c.id === hook).payload.type, 'separe.notification')
  assert.equal((await call('GET', `${P}/notification-rules`)).json.rules.length, before)
  const cat = await call('GET', `${P}/notification-rules/actions`)
  assert.equal(cat.status, 200)
  assert.ok(cat.json.groups.some((g: any) => g.actions.some((a: any) => a.action === 'document.published')))
})

test('a burst window collects entries into one message; the per-hour limit counts the rest', async () => {
  await call('PATCH', `${P}/notification-rules/${rule}`, { body: { batchSeconds: 60 } })
  take()
  await publishPost('b1', 'Burst one')
  await publishPost('b2', 'Burst two')
  await publishPost('b3', 'Burst three')
  await pump()
  assert.equal(take().length, 0, 'the burst waits')
  const now = svc.now
  svc.now = () => Date.now() + 61_000
  try { await svc.tick() } finally { svc.now = now }
  const got = take()
  assert.equal(got.length, 1)
  assert.match(JSON.stringify(got[0].json), /3 activity entries: Posts/)
  assert.match(JSON.stringify(got[0].json), /Burst one/)

  await call('PATCH', `${P}/notification-rules/${rule}`, { body: { batchSeconds: 0, maxPerHour: 1 } })
  take()
  await publishPost('l1', 'Limited one')
  await publishPost('l2', 'Limited two')
  await publishPost('l3', 'Limited three')
  await pump()
  // The rule already sent within the hour (the burst): every new entry is over the limit.
  assert.equal(take().length, 0)
  const skipped = await call('GET', `${P}/notification-deliveries?rule=${rule}&status=skipped`)
  assert.equal(skipped.json.deliveries.length, 1)
  assert.equal(skipped.json.deliveries[0].eventCount, 3)
  assert.match(skipped.json.deliveries[0].lastError, /^rate_limited/)
  await call('PATCH', `${P}/notification-rules/${rule}`, { body: { maxPerHour: null } })
})

test('quiet hours hold messages until they end', async () => {
  const q = { from: '22:00', to: '07:00', timeZone: 'UTC' }
  assert.equal(quietUntil(q, Date.parse('2026-12-14T12:00:00Z')), null)
  assert.equal(quietUntil(q, Date.parse('2026-12-14T23:30:00Z')), Date.parse('2026-12-15T07:00:00Z'))
  assert.equal(quietUntil(q, Date.parse('2026-12-15T03:00:00Z')), Date.parse('2026-12-15T07:00:00Z'))
  const bad = await call('PATCH', `${P}/notification-rules/${rule}`, { body: { quietHours: { from: '25:00', to: '07:00' } } })
  assert.equal(bad.status, 422)
  const nowH = new Date().getUTCHours()
  const always = { from: `${String((nowH + 23) % 24).padStart(2, '0')}:00`, to: `${String((nowH + 2) % 24).padStart(2, '0')}:00`, timeZone: 'UTC' }
  assert.equal((await call('PATCH', `${P}/notification-rules/${rule}`, { body: { quietHours: always } })).status, 200)
  take()
  await publishPost('q1', 'Quiet one')
  await pump()
  assert.equal(take().length, 0)
  const waiting = await call('GET', `${P}/notification-deliveries?rule=${rule}&status=pending`)
  assert.equal(waiting.json.deliveries.length, 1)
  assert.ok(Date.parse(waiting.json.deliveries[0].nextAttemptAt) > Date.now() + 3600_000 - 60_000)
  await call('PATCH', `${P}/notification-rules/${rule}`, { body: { quietHours: null } })
  const now = svc.now
  svc.now = () => Date.now() + 4 * 3600_000
  try { await svc.tick() } finally { svc.now = now }
  assert.ok(take().some((x) => /Quiet one/.test(JSON.stringify(x.json))))
})

test('a channel that keeps failing pauses itself, with an activity entry; resuming clears it', async () => {
  answer = 404
  take()
  for (let i = 0; i < PAUSE_AFTER_FAILURES; i++) {
    await publishPost(`f${i}`, `Failing ${i}`)
    await pump()
  }
  answer = 200
  const list = await call('GET', `${P}/notification-channels`)
  const c = list.json.channels.find((x: any) => x.id === gchat)
  assert.equal(c.state, 'paused', JSON.stringify(c))
  assert.match(c.pausedReason, /HTTP 404/)
  const ev = await call('GET', `/v1/projects/${pid}/activity?action=notification.channel_paused`)
  assert.ok((ev.json.events as any[]).some((e) => e.target?.id === gchat), ev.text)
  // While paused, deliveries wait.
  take()
  await publishPost('w1', 'While paused')
  await pump()
  assert.equal(take().length, 0)
  const resumed = await call('PATCH', `${P}/notification-channels/${gchat}`, { body: { paused: false } })
  assert.equal(resumed.status, 200, resumed.text)
  assert.equal(resumed.json.channel.state, 'active')
  // A failed delivery can be sent again.
  const failed = await call('GET', `${P}/notification-deliveries?channel=${gchat}&status=failed`)
  const retry = await call('POST', `${P}/notification-deliveries/${failed.json.deliveries[0].id}/retry`)
  assert.equal(retry.status, 200, retry.text)
})

test('SMS through Twilio and Vonage: E.164 numbers, the daily cap', async () => {
  const bad = await call('POST', `${P}/notification-channels`, { body: { name: 'Phones', kind: 'sms', provider: 'twilio', numbers: ['0900 123 456'], sender: '+15005550006', accountSid: `AC${'a'.repeat(32)}`, authToken: 'tok' } })
  assert.equal(bad.status, 422)
  assert.match(bad.json.error.message, /E\.164/)
  const tw = await call('POST', `${P}/notification-channels`, { body: { name: 'Phones', kind: 'sms', provider: 'twilio', numbers: ['+421 900 123 456', '+421900000001'], sender: '+15005550006', accountSid: `AC${'a'.repeat(32)}`, authToken: 'tok-123', dailyCap: 3 } })
  assert.equal(tw.status, 201, tw.text)
  assert.doesNotMatch(tw.text, /tok-123/)
  take()
  const t = await call('POST', `${P}/notification-channels/${tw.json.channel.id}/test`)
  assert.equal(t.json.ok, true, t.text)
  const got = take()
  assert.equal(got.length, 2)
  assert.equal(got[0].path, `/twilio/2010-04-01/Accounts/AC${'a'.repeat(32)}/Messages.json`)
  assert.equal(got[0].json.To, '+421900123456')
  assert.equal(got[0].headers.authorization, `Basic ${Buffer.from(`AC${'a'.repeat(32)}:tok-123`).toString('base64')}`)
  // Two sent today; a cap of 3 lets one more out, then skips.
  const t2 = await call('POST', `${P}/notification-channels/${tw.json.channel.id}/test`)
  assert.equal(t2.json.ok, false)
  assert.match(t2.json.error, /sms_daily_cap/)

  const vo = await call('POST', `${P}/notification-channels`, { body: { name: 'Vonage', kind: 'sms', provider: 'vonage', numbers: ['+421900123456'], sender: 'Separe', apiKey: 'abc123', apiSecret: 'sec' } })
  assert.equal(vo.status, 201, vo.text)
  take()
  const v = await call('POST', `${P}/notification-channels/${vo.json.channel.id}/test`)
  assert.equal(v.json.ok, true, v.text)
  assert.equal(take()[0].json.to, '421900123456')
})

test('TES-847: SMS short links: the text carries /n/<code>, which leads to the Studio link and nowhere else', async () => {
  const ch = await call('POST', `${P}/notification-channels`, { body: { name: 'Short phones', kind: 'sms', provider: 'vonage', numbers: ['+421900123456'], sender: 'Separe', apiKey: 'abc123', apiSecret: 'sec', shortLinks: true } })
  assert.equal(ch.status, 201, ch.text)
  assert.equal(ch.json.channel.config.shortLinks, true)
  take()
  const t = await call('POST', `${P}/notification-channels/${ch.json.channel.id}/test`)
  assert.equal(t.json.ok, true, t.text)
  const text = take()[0].json.text as string
  const m = /(https?:\/\/\S+)\/n\/([0-9a-z]+)$/i.exec(text)
  assert.ok(m, text)
  assert.equal(m![1], app.config.publicUrl.replace(/\/$/, ''))
  assert.doesNotMatch(text, /\/admin\//, 'the long Studio link is not in the text')
  const go = await h.http.request(`http://cms.test/n/${m![2]}`, { redirect: 'manual' }) as Response
  assert.equal(go.status, 302)
  assert.ok(go.headers.get('location')!.startsWith(`${app.config.publicUrl.replace(/\/$/, '')}/admin/`), go.headers.get('location')!)
  assert.equal(go.headers.get('cache-control'), 'no-store')
  // An unknown or malformed code, and a delivery whose link is not a Studio link: 404.
  for (const code of ['0000000000000000000z', 'x', '../admin']) {
    const r = await h.http.request(`http://cms.test/n/${encodeURIComponent(code)}`, { redirect: 'manual' }) as Response
    assert.equal(r.status, 404, code)
    assert.equal((await r.json()).error.code, 'short_link_not_found')
  }
  const d = svc.store.delivery(`ndl_${m![2]}`)!
  const { stmt } = await import('../src/store/sqlite/db.ts')
  stmt(svc.store.db, 'UPDATE notification_deliveries SET message = ? WHERE id = ?').run(JSON.stringify({ ...d.message, url: 'https://evil.example/' }), d.id)
  assert.equal((await h.http.request(`http://cms.test/n/${m![2]}`, { redirect: 'manual' }) as Response).status, 404, 'never a redirect off the Studio')
  // Without the option the text keeps the Studio link.
  await call('PATCH', `${P}/notification-channels/${ch.json.channel.id}`, { body: { shortLinks: false } })
  take()
  await call('POST', `${P}/notification-channels/${ch.json.channel.id}/test`)
  assert.match(take()[0].json.text, /\/admin\//)
  await call('DELETE', `${P}/notification-channels/${ch.json.channel.id}`)
})

test('email: typed-in addresses go through the email pipeline', async () => {
  const bad = await call('POST', `${P}/notification-channels`, { body: { name: 'Mail', kind: 'email', addresses: ['nope'] } })
  assert.equal(bad.status, 422)
  const m = await call('POST', `${P}/notification-channels`, { body: { name: 'Mail', kind: 'email', addresses: ['web-team@example.org'] } })
  assert.equal(m.status, 201, m.text)
  await call('POST', `${P}/notification-channels/${m.json.channel.id}/test`)
  const row = app.admin.db.prepare("SELECT source, recipients FROM email_messages WHERE source = 'channel'").get() as any
  assert.ok(row, 'the email log has the message')
})

test('formats: Google Chat cards, Slack, Teams and Discord payloads', () => {
  const m = { title: 'Published “Hello”', text: '', url: 'https://cms.example/admin/x', lines: [], more: 0, subtitle: 'Acme · Agency', thread: 'separe-abc',
    facts: [{ label: 'Who', value: 'Ann <users/all>' }, { label: 'When', value: '2026-12-14 09:30 UTC' }] }
  const meta = { id: 'd', test: false, rule: null, count: 1, events: [], imageUrl: 'https://cms.example/admin/brand/icon-192.png', publicUrl: 'https://cms.example' }
  const payload = (kind: 'google_chat' | 'slack' | 'teams' | 'discord', threads = true) => renderFor({ id: 'c', kind, config: { threads } }, m, meta).payload as any
  const chat = payload('google_chat')
  assert.equal(chat.cardsV2[0].card.header.imageUrl, meta.imageUrl)
  assert.equal(chat.cardsV2[0].card.sections[0].widgets[0].decoratedText.text, 'Ann &lt;users/all&gt;', 'card text is escaped HTML')
  assert.deepEqual(chat.thread, { threadKey: 'separe-abc' })
  assert.equal(payload('google_chat', false).thread, undefined)
  const slack = payload('slack')
  assert.ok(slack.text && Array.isArray(slack.blocks))
  assert.deepEqual(slack.blocks.find((b: any) => b.fields).fields.map((f: any) => f.text), ['*Who*\nAnn &lt;users/all&gt;', '*When*\n2026-12-14 09:30 UTC'])
  const teams = payload('teams')
  assert.equal(teams.type, 'message')
  assert.equal(teams.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive')
  assert.equal(teams.attachments[0].content.actions[0].url, m.url)
  assert.equal(teams.attachments[0].content.body.find((b: any) => b.type === 'FactSet').facts.length, 2)
  const discord = payload('discord')
  assert.ok(discord.content.length <= 2000)
  assert.deepEqual(discord.allowed_mentions, { parse: [] })
})

test('the server and an organization have their own channels and rules', async () => {
  const s = await call('POST', '/v1/instance/notification-channels', { body: { name: 'Ops', kind: 'slack', url: `${base}/slack` } })
  assert.equal(s.status, 201, s.text)
  assert.equal((await call('GET', `${P}/notification-channels`)).json.channels.some((c: any) => c.id === s.json.channel.id), false, 'levels do not mix')
  const cross = await call('POST', `${P}/notification-rules`, { body: { name: 'X', filters: { action: ['*'] }, channels: [s.json.channel.id] } })
  assert.equal(cross.status, 422, 'a rule sends to its own level\'s channels only')
  const oid = app.admin.project(pid)!.organizationId!
  const o = await call('POST', `/v1/organizations/${oid}/notification-channels`, { body: { name: 'Org chat', kind: 'discord', url: `${base}/discord` } })
  assert.equal(o.status, 201, o.text)
  const r = await call('POST', `/v1/organizations/${oid}/notification-rules`, { body: { name: 'Org publishes', filters: { action: ['document.*'], project: [pid] }, channels: [o.json.channel.id] } })
  assert.equal(r.status, 201, r.text)
  take()
  await publishPost('o1', 'Org sees this')
  await pump()
  assert.ok(take().some((x) => x.path === '/discord' && /Org sees this/.test(x.json.content)))
  await call('DELETE', `/v1/organizations/${oid}/notification-rules/${r.json.rule.id}`)
  // Deleting a channel removes it from the rules that used it.
  const d = await call('DELETE', `/v1/organizations/${oid}/notification-channels/${o.json.channel.id}`)
  assert.equal(d.status, 200, d.text)
})

test('TES-847: the project picker: an organization\'s rule names its own projects only; the catalog lists them', async () => {
  const oid = app.admin.project(pid)!.organizationId!
  const other = (await call('POST', '/v1/organizations', { body: { name: 'Elsewhere' } })).json.organization.id as string
  const foreign = (await call('POST', `/v1/organizations/${other}/projects`, { body: { name: 'Not ours' } })).json.project.id as string
  // An organization administrator who is not a server admin.
  const { hashPassword } = await import('../src/auth/password.ts')
  const ada = app.admin.createUser({ email: 'ada@orgadmin.test', name: 'Ada', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  app.identity.orgs.setMember(oid, ada.id, 'administrator')
  const who = await h.login('ada@orgadmin.test', 'member-password-1')
  const as = { cookie: who.cookie, csrf: who.csrf }
  const cat = await call('GET', `/v1/organizations/${oid}/notification-rules/actions`, as)
  assert.equal(cat.status, 200, cat.text)
  assert.ok(cat.json.projects.some((x: any) => x.id === pid && x.name), 'the organization\'s projects, with their names')
  assert.ok(!cat.json.projects.some((x: any) => x.id === foreign), 'not another organization\'s')
  assert.equal((await call('GET', `${P}/notification-rules/actions`)).json.projects, undefined, 'a project\'s rule picks no project')
  const ch = await call('POST', `/v1/organizations/${oid}/notification-channels`, { body: { name: 'Org picker chat', kind: 'webhook', url: `${base}/picker` }, ...as })
  assert.equal(ch.status, 201, ch.text)
  const rule = (filters: Record<string, string[]>) => call('POST', `/v1/organizations/${oid}/notification-rules`, { body: { name: 'Picked', filters: { action: ['document.*'], ...filters }, channels: [ch.json.channel.id], dryRun: true }, ...as })
  const denied = await rule({ project: [pid, foreign] })
  assert.equal(denied.status, 422)
  assert.equal(denied.json.error.code, 'invalid_notification_rule')
  assert.deepEqual(denied.json.error.details.unknown, [foreign])
  assert.ok(denied.json.error.hint)
  assert.equal((await rule({ 'not.project': [foreign] })).status, 422, 'a left-out project counts too')
  assert.equal((await rule({ project: [pid] })).status, 200)
  // The server's rules name any project.
  const all = await call('GET', '/v1/instance/notification-rules/actions')
  assert.ok(all.json.projects.some((x: any) => x.id === foreign) && all.json.projects.some((x: any) => x.id === pid))
  await call('DELETE', `/v1/organizations/${oid}/notification-channels/${ch.json.channel.id}`)
})

test('MCP: the tools reach the same routes, and are refused without the permission', async () => {
  const owner = { kind: 'user', user: app.admin.userByEmail('owner@sec.test')! } as never
  const r = await callApi(app, owner, { method: 'GET', path: `${P}/notification-rules` })
  assert.ok(Array.isArray(r.rules))
  const ed = app.admin.userByEmail('editor@notify.test')!
  await assert.rejects(callApi(app, { kind: 'user', user: ed } as never, { method: 'GET', path: `${P}/notification-channels` }), (e: any) => e.status === 403)
})
