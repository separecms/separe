// TES-530 (0.77): the new notices of the hourly `notices` job and the organization's email log.
//  - a webhook failing for 24 hours: the project's admins, once per streak (two processes, a new streak), never its URL
//    or secret, not for a webhook an admin switched off, the kind can be turned off
//  - an approval timing out within a day: one reminder to its approvers (the title only for readers), nothing once it
//    was decided or for short approvals, never held for the digest
//  - a newer release with security fixes: instance admins, once per release (two processes), opt-out
//  - the site's certificate expiring within 14 days and the address no longer pointing here: once per episode and host,
//    a blip is not an episode, a site that never pointed here is not reported; network calls are injected
//  - Organization settings › Email's log: the organization's own mail for its administrators, nobody else; masking
//    and the MCP scope
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { hashPassword } from '../src/auth/password.ts'
import { MemoryTransport, type EmailMessage } from '../src/email/mailer.ts'
import { automations } from '../src/automations/service.ts'
import { runNotices, canonicalIp, type SiteReading, type UpdateReading } from '../src/email/notices.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { nowIso } from '../src/lib/ids.ts'
import './all-modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const { app, call, pid } = h
const mail = new MemoryTransport()
app.identity.mailer.transport = mail
const V = `/v1/projects/${pid}`
const DAY = 864e5
const ok = async (p: Promise<{ status: number; text: string; json: any }>) => { const r = await p; assert.ok(r.status < 300, `${r.status} ${r.text}`); return r.json }
const settle = () => new Promise((r) => setTimeout(r, 40))
const sentTo = (addr: string, tag?: string) => mail.sent.filter((m) => [m.to].flat().includes(addr) && (!tag || m.tag === tag))
const header = (m: EmailMessage, name: string) => Object.entries(m.headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1]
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

let admin2: Awaited<ReturnType<typeof h.member>>
let editor: Awaited<ReturnType<typeof h.member>>

test('setup: an admin, an editor and a viewer', async () => {
  admin2 = await h.member('admin2@n77.test', 'admin')
  editor = await h.member('editor@n77.test', 'editor')
  await h.member('viewer@n77.test', 'viewer')
  await ok(call('POST', `${V}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } }))
})

// ------------------------------------------------------------------------------------------------ failing webhooks

/** A webhook whose receiver fails; `fail` records one failed attempt the way the worker does. */
async function failingHook(name: string, url = 'https://hooks.example.com/deploy?token=s3cr3t-in-url') {
  const hook = (await ok(call('POST', `${V}/hooks`, { body: { name, url, events: ['published'], dataset: 'production', headers: { Authorization: 'Bearer header-secret-1' } } }))).hook ?? null
  const id = hook?.id ?? app.admin.hooks(pid).find((x) => x.name === name)!.id
  const fail = (status = 502) => {
    app.admin.enqueueDelivery({ webhookId: id, transactionId: `tx-${Math.random()}`, documentId: 'd1', operation: 'published', body: '{}' })
    const d = stmt(app.admin.db, "SELECT id FROM webhook_deliveries WHERE webhook_id = ? AND status = 'pending' AND attempts = 0 ORDER BY created_at DESC LIMIT 1").get(id) as { id: string }
    app.admin.finishDelivery(d.id, false, { status, error: `HTTP ${status}`, webhookId: id, nextAttemptAt: null })
  }
  /** Move the start of the streak back (its day ends a day after it); the last failed attempt stays when it was. */
  const since = (iso: string) => stmt(app.admin.db, 'UPDATE webhooks SET failing_since = ?, failing_span_at = ? WHERE id = ?').run(iso, new Date(Date.parse(iso) + DAY).toISOString(), id)
  return { id, fail, since }
}

test('a webhook failing for 24 hours: the project\'s admins, once per streak, without its URL, headers or secret', async () => {
  const w = await failingHook('Vercel deploy')
  w.fail(); await new Promise((r) => setTimeout(r, 5)); w.fail(503)
  const row = app.admin.hook(pid, w.id)!
  assert.ok(row.failingSince, 'the streak began')
  assert.equal(row.consecutiveFailures, 2)
  // Not yet a day: nothing. A day later, without a failed attempt since: nothing either (the failures do not span a day).
  await runNotices(app, Date.now(), noDisk)
  await runNotices(app, Date.now() + DAY + 60_000, noDisk)
  await settle()
  assert.equal(sentTo('owner@sec.test', 'webhooks.failing').length, 0)
  // The streak began more than a day before the last failed attempt: it has failed for a day.
  w.since(new Date(Date.now() - DAY - 60_000).toISOString())
  const now = Date.now()
  await runNotices(app, now, noDisk)
  await runNotices(app, now + 3600e3, noDisk)
  await settle()
  const m = sentTo('owner@sec.test', 'webhooks.failing')
  assert.equal(m.length, 1)
  assert.equal(sentTo('admin2@n77.test', 'webhooks.failing').length, 1)
  assert.equal(sentTo('editor@n77.test', 'webhooks.failing').length, 0, 'editors do not administer webhooks')
  assert.equal(sentTo('viewer@n77.test', 'webhooks.failing').length, 0)
  assert.equal(m[0].subject, 'Webhook failing for a day · Security', 'no webhook name in the subject')
  assert.ok(m[0].text.includes('“Vercel deploy”'))
  assert.ok(m[0].text.includes('HTTP 503'))
  assert.ok(m[0].text.includes(`/admin/p/${pid}/production/settings/api/webhooks?hook=${w.id}`), m[0].text)
  for (const secret of ['hooks.example.com', 's3cr3t-in-url', 'header-secret-1', app.admin.hook(pid, w.id)!.secret]) {
    assert.ok(!m[0].text.includes(secret) && !m[0].html!.includes(secret), secret)
  }
  assert.ok(header(m[0], 'List-Unsubscribe'), 'a kind people can turn off')
  const logged = app.email.store.listMessages({ projectId: pid, source: ['notification'], limit: 50 }).filter((x) => x.tag === 'webhooks.failing')
  assert.equal(logged.length, 2, 'project mail, in the project\'s log')
  // A success ends the streak; a new streak a day long mails again.
  app.admin.finishDelivery((stmt(app.admin.db, 'SELECT id FROM webhook_deliveries WHERE webhook_id = ? LIMIT 1').get(w.id) as { id: string }).id, true, { status: 200, webhookId: w.id })
  assert.equal(app.admin.hook(pid, w.id)!.failingSince, null)
  // One failed attempt, however long ago, is not "failing for a day".
  w.fail()
  w.since(new Date(Date.now() - DAY - 1000).toISOString())
  await runNotices(app, Date.now(), noDisk)
  await settle()
  assert.equal(sentTo('owner@sec.test', 'webhooks.failing').length, 1)
  w.fail()
  await runNotices(app, Date.now(), noDisk)
  await settle()
  assert.equal(sentTo('owner@sec.test', 'webhooks.failing').length, 2)
})

test('failing webhooks: nobody of the project can be reached: its organization\'s administrators', async () => {
  const ada = app.admin.createUser({ email: 'ada@n77org.test', name: 'Ada', status: 'active' })
  const org = (await ok(call('POST', '/v1/organizations', { body: { name: 'N77 Org' } }))).organization.id as string
  app.identity.orgs.setMember(org, ada.id, 'administrator')
  const proj = (await ok(call('POST', `/v1/organizations/${org}/projects`, { body: { name: 'N77 project' } }))).project.id as string
  // The project's only admin has an address that cannot get mail (the CLI's local owner's kind of address).
  for (const m of app.admin.members(proj)) app.admin.removeMember(proj, m.id)
  const ghost = app.admin.createUser({ email: 'owner@separe', name: 'Local owner', status: 'active' })
  app.admin.setMember(proj, ghost.id, 'admin')
  const hook = (await ok(call('POST', `/v1/projects/${proj}/hooks`, { body: { name: 'Org hook', url: 'https://hooks.example.com/x', events: ['published'], dataset: 'production' } }))).hook
  const id = hook?.id ?? app.admin.hooks(proj).find((x) => x.name === 'Org hook')!.id
  for (let i = 0; i < 2; i++) {
    app.admin.enqueueDelivery({ webhookId: id, transactionId: `tx-${i}`, documentId: 'd1', operation: 'published', body: '{}' })
    const d = stmt(app.admin.db, "SELECT id FROM webhook_deliveries WHERE webhook_id = ? AND status = 'pending' AND attempts = 0 LIMIT 1").get(id) as { id: string }
    app.admin.finishDelivery(d.id, false, { status: 500, webhookId: id, nextAttemptAt: null })
  }
  stmt(app.admin.db, 'UPDATE webhooks SET failing_since = ?, failing_span_at = ? WHERE id = ?').run(new Date(Date.now() - 2 * DAY).toISOString(), new Date(Date.now() - DAY).toISOString(), id)
  await runNotices(app, Date.now(), noDisk)
  await settle()
  assert.equal(sentTo('ada@n77org.test', 'webhooks.failing').length, 1)
})

test('failing webhooks: two processes mail once; switched off by an admin: nothing; switched off by Separe after 50: reported', async () => {
  const a = await failingHook('Search index')
  a.fail(); a.fail(); a.since(new Date(Date.now() - 2 * DAY).toISOString())
  const other = new App(loadConfig({ dataDir: h.dir, publicUrl: 'http://cms.test' }))
  other.identity.mailer.transport = mail
  await Promise.all([runNotices(app, Date.now(), noDisk), runNotices(other, Date.now(), noDisk)])
  await settle()
  assert.equal(sentTo('owner@sec.test', 'webhooks.failing').filter((m) => m.text.includes('“Search index”')).length, 1)

  const off = await failingHook('Paused by hand')
  off.fail(); off.fail(); off.since(new Date(Date.now() - 2 * DAY).toISOString())
  await ok(call('PATCH', `${V}/hooks/${off.id}`, { body: { enabled: false } }))
  await runNotices(app, Date.now(), noDisk)
  await settle()
  assert.equal(sentTo('owner@sec.test', 'webhooks.failing').filter((m) => m.text.includes('Paused by hand')).length, 0)

  const auto = await failingHook('Auto paused')
  for (let i = 0; i < 50; i++) auto.fail()
  assert.equal(app.admin.hook(pid, auto.id)!.enabled, false, 'switched off after 50 failures')
  auto.since(new Date(Date.now() - 2 * DAY).toISOString())
  await runNotices(app, Date.now(), noDisk)
  await settle()
  const m = sentTo('owner@sec.test', 'webhooks.failing').filter((x) => x.text.includes('Auto paused'))
  assert.equal(m.length, 1)
  assert.match(m[0].text, /turned it off after 50 failures/)
  // Switching it on again starts afresh.
  await ok(call('PATCH', `${V}/hooks/${auto.id}`, { body: { enabled: true } }))
  assert.equal(app.admin.hook(pid, auto.id)!.failingSince, null)
  assert.equal(app.admin.hook(pid, auto.id)!.consecutiveFailures, 0)
})

test('failing webhooks: an admin who turned the kind off gets nothing; a streak whose emails could not be logged is tried again', async () => {
  await ok(call('PATCH', '/v1/auth/notifications', { ...admin2, body: { email: { 'webhooks.failing': false } } }))
  const w = await failingHook('Opted out')
  w.fail(); w.fail(); w.since(new Date(Date.now() - 2 * DAY).toISOString())
  const send = app.email.send.bind(app.email)
  app.email.send = (async () => { throw new Error('database busy') }) as never
  try { await runNotices(app, Date.now(), noDisk) } finally { app.email.send = send }
  assert.equal(sentTo('owner@sec.test', 'webhooks.failing').filter((m) => m.text.includes('Opted out')).length, 0)
  await runNotices(app, Date.now() + 1000, noDisk)
  await settle()
  assert.equal(sentTo('owner@sec.test', 'webhooks.failing').filter((m) => m.text.includes('Opted out')).length, 1, 'retried')
  assert.equal(sentTo('admin2@n77.test', 'webhooks.failing').filter((m) => m.text.includes('Opted out')).length, 0, 'turned off')
  await ok(call('PATCH', '/v1/auth/notifications', { ...admin2, body: { email: { 'webhooks.failing': true } } }))
  // The kind is listed for people who administer a project, not for an editor.
  assert.ok((await ok(call('GET', '/v1/auth/notifications', admin2))).kinds.some((k: any) => k.id === 'webhooks.failing'))
  assert.ok(!(await ok(call('GET', '/v1/auth/notifications', editor))).kinds.some((k: any) => k.id === 'webhooks.failing'))
})

// ------------------------------------------------------------------------------------------------ approval reminders

async function approval(id: string, o: { timeout?: string; assignees?: Record<string, unknown>; documentId?: string } = {}) {
  const svc = automations(app)
  const project = app.project(pid)
  const access = app.identity.userAccess(pid, owner)!
  svc.save({ access, project }, { id, title: `Review ${id}`, trigger: { type: 'manual' }, steps: [{ id: 'ok', type: 'approval', with: { title: 'Publish the secret launch page?', assignees: o.assignees ?? { roles: ['editor'] }, ...(o.timeout ? { timeout: o.timeout } : {}) } }] } as never)
  svc.enable({ access, project }, id)
  const r = await svc.run({ access, project }, id, {})
  assert.equal(r.status, 'waiting')
  await settle()
  const taskId = r.waiting!.taskId!
  if (o.documentId) stmt(app.admin.db, 'UPDATE automation_tasks SET document_id = ? WHERE id = ?').run(o.documentId, taskId)
  return { taskId, due: Date.parse(svc.store.task(taskId)!.dueAt!) }
}

test('approval reminder: once, a day before it times out, to the approvers; nothing once it was decided or for short ones', async () => {
  const a = await approval('remind-me', { timeout: 'P3D' })
  await runNotices(app, a.due - 2 * DAY, noDisk) // too early
  await settle()
  assert.equal(sentTo('editor@n77.test', 'tasks.approval.reminder').length, 0)
  await runNotices(app, a.due - 12 * 3600e3, noDisk)
  await runNotices(app, a.due - 11 * 3600e3, noDisk)
  await settle()
  const m = sentTo('editor@n77.test', 'tasks.approval.reminder')
  assert.equal(m.length, 1)
  assert.equal(m[0].subject, 'Approval due tomorrow: Review remind-me · Security')
  assert.ok(m[0].text.includes('Publish the secret launch page?'), 'no document: the title is shown')
  assert.ok(m[0].text.includes(`/admin/p/${pid}/production/inbox/tasks/${encodeURIComponent(a.taskId)}`))
  assert.equal(sentTo('viewer@n77.test', 'tasks.approval.reminder').length, 0, 'not an approver')
  assert.ok(header(m[0], 'List-Unsubscribe'))

  // Decided before the reminder: nothing.
  const b = await approval('decided', { timeout: 'P3D' })
  automations(app).store.closeTask(b.taskId, { status: 'approved', decidedBy: owner.id, decidedAt: nowIso() })
  await runNotices(app, b.due - 12 * 3600e3, noDisk)
  // A short approval (under two days): its first email is recent enough.
  const c = await approval('short', { timeout: 'P1D' })
  await runNotices(app, c.due - 6 * 3600e3, noDisk)
  await settle()
  assert.equal(sentTo('editor@n77.test', 'tasks.approval.reminder').length, 1)
})

test('approval reminder: the title only for readers of the document, never in the digest, turned off means none, two processes once', async () => {
  // The run's document is one the approver cannot read (it does not exist): the body leaves the title out.
  const a = await approval('hidden-title', { timeout: 'P3D', documentId: 'no-such-doc' })
  await ok(call('PATCH', '/v1/auth/notifications', { ...editor, body: { digest: { 'tasks.approval': true } } }))
  const other = new App(loadConfig({ dataDir: h.dir, publicUrl: 'http://cms.test' }))
  other.identity.mailer.transport = mail
  await Promise.all([runNotices(app, a.due - 12 * 3600e3, noDisk), runNotices(other, a.due - 12 * 3600e3, noDisk)])
  await settle()
  const m = sentTo('editor@n77.test', 'tasks.approval.reminder').filter((x) => x.subject.includes('hidden-title'))
  assert.equal(m.length, 1, 'right away, even with the digest on, and once')
  assert.ok(!m[0].text.includes('Publish the secret launch page?'), m[0].text)
  await ok(call('PATCH', '/v1/auth/notifications', { ...editor, body: { digest: false, email: { 'tasks.approval': false } } }))
  const b = await approval('opted-out', { timeout: 'P3D' })
  await runNotices(app, b.due - 12 * 3600e3, noDisk)
  await settle()
  assert.equal(sentTo('editor@n77.test', 'tasks.approval.reminder').filter((x) => x.subject.includes('opted-out')).length, 0)
  await ok(call('PATCH', '/v1/auth/notifications', { ...editor, body: { email: { 'tasks.approval': true } } }))
})

// ------------------------------------------------------------------------------------------------ security releases

test('a security release: instance admins, once per release, across two processes; opt-out; nothing without fixes', async () => {
  let reading: UpdateReading | null = { current: '0.76.0', versions: [{ version: '0.77.1', security: false }, { version: '0.77.0', security: false }] }
  const updates = async () => reading
  await runNotices(app, Date.now(), { ...noDisk, updates })
  await settle()
  assert.equal(sentTo('owner@sec.test', 'server.security').length, 0, 'no security fixes')
  reading = { current: '0.76.0', versions: [{ version: '0.78.0', security: true, fixes: ['Tokens are hashed'] }, { version: '0.77.1', security: false }, { version: '0.77.0', security: true }] }
  const other = new App(loadConfig({ dataDir: h.dir, publicUrl: 'http://cms.test' }))
  other.identity.mailer.transport = mail
  await Promise.all([runNotices(app, Date.now(), { ...noDisk, updates }), runNotices(other, Date.now(), { ...noDisk, updates })])
  await runNotices(app, Date.now() + 3600e3, { ...noDisk, updates })
  await settle()
  const m = sentTo('owner@sec.test', 'server.security')
  assert.equal(m.length, 1)
  assert.equal(m[0].subject, 'Security release: Separe 0.78.0 · cms.test')
  assert.ok(m[0].text.includes('Also with security fixes: 0.77.0.'))
  assert.ok(m[0].text.includes('Tokens are hashed'), 'what the release fixes')
  assert.ok(!/fixed in 0\.77\.0/i.test(m[0].text), 'no empty section for a release whose notes name nothing')
  assert.ok(m[0].text.includes('http://cms.test/admin/instance/updates'))
  assert.equal(sentTo('admin2@n77.test', 'server.security').length, 0, 'project admins do not run the server')
  assert.ok(app.email.store.listMessages({ projectId: null, source: ['system'], limit: 50 }).some((x) => x.tag === 'server.security'), 'Server admin › Email, source system')
  // The next one: another email; turned off: none.
  reading = { current: '0.76.0', versions: [{ version: '0.78.1', security: true }, ...reading.versions] }
  await runNotices(app, Date.now(), { ...noDisk, updates })
  await settle()
  assert.equal(sentTo('owner@sec.test', 'server.security').length, 2)
  await ok(call('PATCH', '/v1/auth/notifications', { body: { email: { 'server.security': false } } }))
  reading = { current: '0.76.0', versions: [{ version: '0.79.0', security: true }] }
  await runNotices(app, Date.now(), { ...noDisk, updates })
  await settle()
  assert.equal(sentTo('owner@sec.test', 'server.security').length, 2)
  await ok(call('PATCH', '/v1/auth/notifications', { body: { email: { 'server.security': true } } }))
  // The update check unavailable: nothing, and no error.
  reading = null
  await runNotices(app, Date.now(), { ...noDisk, updates })
})

// ------------------------------------------------------------------------------------------------ certificate and domain

const site = (r: Partial<SiteReading>): (() => Promise<SiteReading>) => async () => ({ host: 'cms.example.com', machine: 'web-1', certificateValidTo: new Date(Date.now() + 80 * DAY).toISOString(),
  dns: { addresses: ['203.0.113.7'], definitive: true }, serverIps: ['203.0.113.7'], ...r })

test('the certificate expiring within 14 days: one email per episode and host; renewed, then expiring again: another', async () => {
  const soon = new Date(Date.now() + 9 * DAY).toISOString()
  await runNotices(app, Date.now(), { ...noDisk, site: site({ certificateValidTo: soon }) })
  await runNotices(app, Date.now() + 3600e3, { ...noDisk, site: site({ certificateValidTo: soon }) })
  await runNotices(app, Date.now() + 7200e3, { ...noDisk, site: site({ certificateValidTo: soon, machine: 'web-2' }) }) // another machine, the same site
  await settle()
  const m = sentTo('owner@sec.test', 'server.certificate')
  assert.equal(m.length, 1)
  assert.equal(m[0].subject, 'Certificate expires in 9 days · cms.example.com')
  assert.ok(m[0].text.includes('http://cms.test/admin/instance/site'))
  assert.equal(sentTo('admin2@n77.test', 'server.certificate').length, 0)
  // The probe got no certificate (a firewall, no hairpin): nothing is concluded.
  await runNotices(app, Date.now(), { ...noDisk, site: site({ certificateValidTo: null }) })
  await runNotices(app, Date.now(), { ...noDisk, site: site({}) }) // renewed: the episode ends
  // Expiring again the same day (a flapping check): the episode opens quietly, at most one email a day.
  await runNotices(app, Date.now() + 3600e3, { ...noDisk, site: site({ certificateValidTo: soon }) })
  await settle()
  assert.equal(sentTo('owner@sec.test', 'server.certificate').length, 1, 'the cool-down')
  await runNotices(app, Date.now() + 2 * 3600e3, { ...noDisk, site: site({}) })
  await runNotices(app, Date.now() + 25 * 3600e3, { ...noDisk, site: site({ certificateValidTo: new Date(Date.now() - DAY).toISOString() }) })
  await settle()
  const all = sentTo('owner@sec.test', 'server.certificate')
  assert.equal(all.length, 2)
  assert.equal(all[1].subject, 'Certificate has expired · cms.example.com')
})

test('the site address no longer pointing here: after two checks, once per episode, per machine; never for a site that never pointed here', async () => {
  const elsewhere = { dns: { addresses: ['198.51.100.20'], definitive: true } }
  // A site behind a proxy (it never resolved to this server): never reported.
  for (let i = 0; i < 3; i++) await runNotices(app, Date.now() + i * 3600e3, { ...noDisk, site: site({ host: 'proxied.example.com', ...elsewhere }) })
  // Pointed here, then elsewhere: the first check waits, the next one an hour later reports it.
  let t = Date.now()
  await runNotices(app, t, { ...noDisk, site: site({}) })
  await runNotices(app, t += 60_000, { ...noDisk, site: site(elsewhere) })
  await settle()
  assert.equal(sentTo('owner@sec.test', 'server.domain').length, 0, 'one check is a blip')
  await runNotices(app, t += 3600e3, { ...noDisk, site: site(elsewhere) })
  await runNotices(app, t += 3600e3, { ...noDisk, site: site(elsewhere) })
  // A timeout says nothing either way.
  await runNotices(app, t += 3600e3, { ...noDisk, site: site({ dns: { addresses: [], definitive: false } }) })
  await settle()
  const m = sentTo('owner@sec.test', 'server.domain')
  assert.equal(m.length, 1)
  assert.equal(m[0].subject, 'Site address no longer points here · cms.example.com')
  assert.ok(m[0].text.includes('198.51.100.20') && m[0].text.includes('203.0.113.7') && m[0].text.includes('web-1'))
  // Another machine with its own addresses has its own episode; fixed and broken again: another email.
  await runNotices(app, t, { ...noDisk, site: site({ machine: 'web-2', serverIps: ['203.0.113.8'], dns: { addresses: ['203.0.113.8'], definitive: true } }) })
  await runNotices(app, t += 25 * 3600e3, { ...noDisk, site: site({}) }) // a day later (one email a day per condition)
  await runNotices(app, t += 60_000, { ...noDisk, site: site({ dns: { addresses: [], definitive: true } }) }) // NXDOMAIN
  await runNotices(app, t += 3600e3, { ...noDisk, site: site({ dns: { addresses: [], definitive: true } }) })
  await settle()
  const all = sentTo('owner@sec.test', 'server.domain')
  assert.equal(all.length, 2)
  assert.match(all[1].text, /resolves to no address at all/)
  // IPv6 is compared in one spelling: SEPARE_SERVER_IPS may write it out in full or in capitals.
  await runNotices(app, t += 3600e3, { ...noDisk, site: site({ host: 'v6.example.com', serverIps: ['2001:DB8:0:0::7'], dns: { addresses: ['2001:db8::7'], definitive: true } }) })
  await runNotices(app, t += 3600e3, { ...noDisk, site: site({ host: 'v6.example.com', serverIps: ['2001:DB8:0:0::7'], dns: { addresses: ['2001:db8::7'], definitive: true } }) })
  await settle()
  assert.equal(sentTo('owner@sec.test', 'server.domain').filter((x) => x.subject.includes('v6.example.com')).length, 0)
  assert.equal(canonicalIp('[2001:DB8:0000::7]'), '2001:db8::7')
  assert.equal(canonicalIp(' 203.0.113.7 '), '203.0.113.7')
})

// ------------------------------------------------------------------------------------------------ the organization's log

test('Organization settings › Email log: its own mail for its administrators; members, other organizations and project mail stay out', async () => {
  const pw = await hashPassword('member-password-1')
  const mk = async (email: string) => { const u = app.admin.createUser({ email, name: email.split('@')[0], passwordHash: pw, status: 'active' }); return { id: u.id, ...(await h.login(email, 'member-password-1')) } }
  const ada = await mk('ada@orglog.test')
  const mem = await mk('mem@orglog.test')
  const olga = await mk('olga@orglog-other.test')
  const acme = (await ok(call('POST', '/v1/organizations', { body: { currentPassword: 'owner-password-1', name: 'Log Acme', administratorEmail: 'ada@orglog.test' } }))).organization.id as string
  const other = (await ok(call('POST', '/v1/organizations', { body: { currentPassword: 'owner-password-1', name: 'Log Other', administratorEmail: 'olga@orglog-other.test' } }))).organization.id as string
  assert.equal((await call('POST', `/v1/organizations/${acme}/members`, { body: { email: 'mem@orglog.test', role: 'member' } })).status, 201)
  const proj = (await ok(call('POST', `/v1/organizations/${acme}/projects`, { cookie: ada.cookie, csrf: ada.csrf, body: { name: 'Acme log site' } }))).project.id as string
  // An invitation (account mail of the organization), a project email of its project, an invitation of the other one.
  await ok(call('POST', `/v1/organizations/${acme}/members`, { cookie: ada.cookie, csrf: ada.csrf, body: { email: 'newbie@orglog.test', role: 'member' } }))
  await ok(call('POST', `/v1/projects/${proj}/email/test`, { cookie: ada.cookie, csrf: ada.csrf, body: { to: 'ada@orglog.test' } }))
  await ok(call('POST', `/v1/organizations/${other}/members`, { cookie: olga.cookie, csrf: olga.csrf, body: { email: 'stranger@orglog-other.test', role: 'member' } }))
  await settle()
  const L = `/v1/organizations/${acme}/email/messages`
  const list = await ok(call('GET', L, { cookie: ada.cookie, csrf: ada.csrf }))
  assert.equal(list.total, 1, JSON.stringify(list.messages.map((m: any) => m.subject)))
  assert.equal(list.messages[0].source, 'invite')
  assert.deepEqual(list.messages[0].to, ['newbie@orglog.test'], 'administrators see who they invited')
  assert.ok(list.counts)
  assert.equal(list.messages.some((m: any) => m.projectId === proj), false, 'project mail stays in the project\'s log')
  const id = list.messages[0].id
  const one = await ok(call('GET', `${L}/${id}`, { cookie: ada.cookie, csrf: ada.csrf }))
  assert.equal(one.message.id, id)
  // Denied: a member, the other organization's administrator (also for this message), anonymous, a project token.
  for (const who of [{ cookie: mem.cookie, csrf: mem.csrf }, { cookie: olga.cookie, csrf: olga.csrf }]) {
    const r = await call('GET', L, who)
    assert.ok([403, 404].includes(r.status), r.text)
    assert.ok([403, 404].includes((await call('GET', `${L}/${id}`, who)).status))
  }
  assert.equal((await call('GET', `/v1/organizations/${other}/email/messages/${id}`, { cookie: olga.cookie, csrf: olga.csrf })).status, 404, 'not another organization\'s message')
  assert.equal((await call('GET', L, { anonymous: true })).status, 401)
  const projectToken = await h.token(['content:read', 'email:read', 'admin'])
  assert.ok([401, 403, 404].includes((await call('GET', L, { token: projectToken })).status))
  // An agent of the organization (an administrator token): the list, but never an invitation's body; masked recipients.
  const agent = (await ok(call('POST', `/v1/organizations/${acme}/tokens`, { cookie: ada.cookie, csrf: ada.csrf, body: { currentPassword: 'member-password-1', label: 'agent', role: 'administrator' } }))).secret as string
  const viaMcp = await tool(agent, 'list_email_messages', { scope: 'organization', organizationId: acme })
  assert.ok(viaMcp.ok, JSON.stringify(viaMcp.data))
  assert.equal(viaMcp.data.total, 1)
  assert.equal(viaMcp.data.messages[0].recipientsHidden, true)
  assert.doesNotMatch(viaMcp.data.messages[0].to[0], /^newbie@/)
  const detail = await tool(agent, 'get_email_message', { scope: 'organization', organizationId: acme, id })
  assert.ok(detail.ok, JSON.stringify(detail.data))
  assert.equal(detail.data.body, null)
  assert.match(detail.data.bodyHidden, /sign-in links/)
  const elsewhere = await tool(agent, 'list_email_messages', { scope: 'organization', organizationId: other })
  assert.equal(elsewhere.ok, false)
})

test('the email log tool\'s instance scope is for instance admins only', async () => {
  const pat = await ok(call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'root agent' } }))
  const editorPat = await ok(call('POST', '/v1/auth/agent-tokens', { ...editor, body: { currentPassword: 'member-password-1', label: 'editor agent' } }))
  const denied = await tool(editorPat.secret, 'list_email_messages', { scope: 'instance' })
  assert.equal(denied.ok, false)
  assert.equal(denied.data.code, 'forbidden')
  const r = await tool(pat.secret, 'list_email_messages', { scope: 'instance', source: ['system'] })
  assert.ok(r.ok, JSON.stringify(r.data))
  assert.ok(r.data.messages.some((m: any) => m.tag === 'server.security'), 'the server notices')
  const one = await tool(pat.secret, 'get_email_message', { scope: 'instance', id: r.data.messages[0].id })
  assert.ok(one.ok, JSON.stringify(one.data))
  assert.equal(one.data.message.id, r.data.messages[0].id)
})
