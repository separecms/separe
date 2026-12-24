// TES-819: the second batch of the digests module: the operations sources, the server's own digests (instance admins),
// sections from plugins, pausing every digest of a place, each recipient's own time zone and the Recent activity
// section for readers without activity:read. Mail goes to an in-memory transport.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MemoryTransport } from '../src/email/mailer.ts'
import { digests } from '../src/digest/service.ts'
import { definePlugin } from '../sdk/schema.js'
import { stmt } from '../src/store/sqlite/db.ts'
import { activityEvents } from './activity-helpers.ts'
import '../src/cli/local-server.ts' // separe digest without --url runs the server in-process

const plugin = definePlugin({
  name: 'digest-probe', version: '1.0.0',
  dashboardWidgets: [{
    name: 'weather', scope: 'project', title: 'Weather', description: 'The weather of the period.', category: 'marketing',
    data: () => ({ sunny: 3 }),
    digest: (ctx: any, _settings: Record<string, unknown>, period: { from: string; to: string; ms: number }) => ({
      empty: false, blocks: [{ kind: 'counts', counts: [{ label: 'Sunny days', value: 3 }] }, { kind: 'rows', rows: [{ label: 'Project', value: String(ctx.project?.name) }, { label: 'Days', value: String(Math.round(period.ms / 864e5)) }] }, { kind: 'bogus' }],
    }),
  }, {
    name: 'broken', scope: 'project', title: 'Broken', description: 'Throws.', category: 'marketing',
    digest: () => { throw new Error('boom') },
  }],
} as any)

const h = await securityHarness({}, { plugins: [plugin] })
after(() => h.cleanup())
const { app, call, pid } = h
const mail = new MemoryTransport()
app.identity.mailer.transport = mail
const V = `/v1/projects/${pid}`
const P = `/p/${pid}/v1`
const I = '/v1/instance'
const ok = async (p: Promise<{ status: number; text: string; json: any }>, status?: number) => { const r = await p; assert.ok(status ? r.status === status : r.status < 300, `${r.status} ${r.text}`); return r.json }
const sentTo = (addr: string) => mail.sent.filter((m) => [m.to].flat().includes(addr) && m.tag === 'digest')

let editor: Awaited<ReturnType<typeof h.member>>
let viewer: Awaited<ReturnType<typeof h.member>>
let admin: Awaited<ReturnType<typeof h.member>>
const base = { recipients: { mode: 'assigned', roles: ['editor', 'viewer'] }, schedule: { preset: 'daily', hour: 8, timeZone: 'Europe/Bratislava' } }

test('setup: the module, members, a type and documents', async () => {
  await ok(call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: true, 'workspace.comments': true } } }))
  await ok(call('PATCH', `${V}/plugins`, { body: { plugins: { 'digest-probe': true } } }))
  editor = await h.member('editor@src.test', 'editor')
  viewer = await h.member('viewer@src.test', 'viewer')
  admin = await h.member('admin@src.test', 'admin')
  await ok(call('POST', `${V}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } }))
  await ok(call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'post', title: 'Spring launch' } }] } }))
  await ok(call('POST', `${P}/data/mutate/production?publish=true`, { body: { mutations: [{ createOrReplace: { _id: 'p2', _type: 'post', title: 'Board memo' } }] } }))
})

// ------------------------------------------------------------------------------------------------ sources

test('the second batch of sources, each shown only to who may read it', async () => {
  const { sources } = await ok(call('GET', `${V}/digest-sources`))
  const ids = sources.map((s: { id: string }) => s.id)
  for (const id of ['ai-runs', 'ai-goals', 'automation-runs', 'comments-awaiting', 'ai-spend', 'email-delivery', 'digest-probe.weather']) assert.ok(ids.includes(id), id)
  const made = await ok(call('POST', `${V}/digests`, { body: { ...base, name: 'Operations', sections: [{ source: 'ai-spend' }, { source: 'email-delivery' }, { source: 'automation-runs' }, { source: 'ai-goals' }, { source: 'comments-awaiting' }, { source: 'ai-runs' }] } }), 201)
  const id = made.digest.id
  const asEditor = await ok(call('POST', `${V}/digests/${id}/preview`, { body: { as: editor.user.id } }))
  const outcome = (r: any, source: string) => r.sections.find((s: { source: string }) => s.source === source).outcome
  assert.equal(outcome(asEditor, 'ai-spend'), 'hidden', 'AI spend is for admins and analytics readers')
  assert.equal(outcome(asEditor, 'email-delivery'), 'hidden', 'the email log needs email:read')
  assert.equal(outcome(asEditor, 'ai-goals'), 'hidden', 'goals are for project admins')
  // Nothing happened: the sections a person may read are empty, and an all-empty digest is not sent.
  assert.equal(outcome(asEditor, 'comments-awaiting'), 'empty')
  const dry = await ok(call('POST', `${V}/digests/${id}/send`, { body: { dryRun: true } }))
  assert.equal(dry.wouldSend, 0)
  await ok(call('DELETE', `${V}/digests/${id}`))
})

test('email delivery: a failed email of the period is news for readers of the email log', async () => {
  const at = new Date().toISOString()
  app.email.store.insertMessage({ id: 'em_fail1', projectId: pid, status: 'failed', source: 'test', ref: null, tag: null, idempotencyKey: null, from: 'cms@test', replyTo: null, to: ['someone@example.com'], originalTo: null,
    subject: 'Your form', body: null, provider: 'smtp', providerMessageId: null, attempts: 1, nextAttemptAt: null, leaseUntil: null, error: { code: 'rejected', message: 'mailbox unavailable' }, transcript: null, sensitive: false,
    createdAt: at, sentAt: null, level: 'server', organizationId: null })
  const made = await ok(call('POST', `${V}/digests`, { body: { ...base, recipients: { mode: 'assigned', roles: ['admin'] }, name: 'Mail', sections: [{ source: 'email-delivery' }] } }), 201)
  const r = await ok(call('POST', `${V}/digests/${made.digest.id}/preview`, { body: { as: admin.user.id } }))
  assert.equal(r.sections[0].outcome, 'shown')
  assert.ok(r.markdown.includes('Your form'), r.markdown)
  assert.ok(r.markdown.includes('mailbox unavailable'))
  await ok(call('DELETE', `${V}/digests/${made.digest.id}`))
})

// ------------------------------------------------------------------------------------------------ plugins

test('plugins: a widget with digest() is a section; its blocks are checked, and a plugin that throws is left out', async () => {
  const made = await ok(call('POST', `${V}/digests`, { body: { ...base, name: 'Plugin', sections: [{ source: 'digest-probe.weather' }, { source: 'digest-probe.broken' }] } }), 201)
  const r = await ok(call('POST', `${V}/digests/${made.digest.id}/preview`, { body: { as: viewer.user.id } }))
  assert.equal(r.sections[0].outcome, 'shown')
  assert.equal(r.sections[1].outcome, 'error')
  assert.ok(r.markdown.includes('Sunny days'))
  assert.ok(r.markdown.includes('Security'), 'the plugin reads its project context')
  assert.ok(!r.markdown.includes('bogus'))
  // The plugin switched off in the project: its section is not available there.
  await ok(call('PATCH', `${V}/plugins`, { body: { plugins: { 'digest-probe': false } } }))
  const off = await ok(call('POST', `${V}/digests/${made.digest.id}/preview`, { body: { as: viewer.user.id } }))
  assert.notEqual(off.sections[0].outcome, 'shown')
  await ok(call('PATCH', `${V}/plugins`, { body: { plugins: { 'digest-probe': true } } }))
  await ok(call('DELETE', `${V}/digests/${made.digest.id}`))
})

// ------------------------------------------------------------------------------------------------ activity

test('Recent activity: a reader of the content without activity:read gets the content changes they may read', async () => {
  // The route: view=content answers editors (content:read) with content events only, names but no emails or IPs.
  assert.equal((await call('GET', `${V}/activity`, editor)).status, 403)
  const own = await ok(call('GET', `${V}/activity?view=content`, editor))
  assert.ok(own.events.length > 0)
  assert.ok(own.events.every((e: { category: string }) => e.category === 'content'))
  assert.ok(own.events.every((e: { ip?: unknown }) => !e.ip))
  assert.equal((await call('GET', `${V}/activity?view=content&category=auth`, editor)).status, 400)
  assert.equal((await call('GET', `${V}/activity?view=everything`, editor)).status, 400)
  assert.equal((await call('GET', `${V}/activity?view=content`, { anonymous: true })).status, 401)
  const t = await h.token(['analytics:read'])
  assert.equal((await call('GET', `${V}/activity?view=content`, { token: t })).status, 403, 'no content:read, no content changes')
  // The section: shown to the editor with the content changes.
  const made = await ok(call('POST', `${V}/digests`, { body: { ...base, name: 'Activity', sections: [{ source: 'activity' }] } }), 201)
  const r = await ok(call('POST', `${V}/digests/${made.digest.id}/preview`, { body: { as: editor.user.id } }))
  assert.equal(r.sections[0].outcome, 'shown')
  assert.ok(/Spring launch|Board memo/.test(r.markdown), r.markdown)
  assert.ok(!r.markdown.includes('/activity/'), 'no links to the activity log the editor cannot open')
  await ok(call('DELETE', `${V}/digests/${made.digest.id}`))
})

// ------------------------------------------------------------------------------------------------ pause

let weeklyId = ''
/** The digests' pause as the project sees it: its own, and the one in force. */
const pauses = async () => (await ok(call('GET', `${V}/notification-pauses`))).parts.digests
test('pause: every digest of a project at once; manual sends are refused, tests still work, resume lifts it', async () => {
  const made = await ok(call('POST', `${V}/digests`, { body: { ...base, name: 'Paused one', sections: [{ source: 'recently-edited' }] } }), 201)
  weeklyId = made.digest.id
  // Only administrators pause.
  assert.equal((await call('PUT', `${V}/notification-pauses`, { ...editor, body: { part: 'digests', paused: true } })).status, 403)
  assert.equal((await call('PUT', `${V}/notification-pauses`, { body: { part: 'digests', paused: 'yes' } })).status, 400)
  assert.equal((await call('PUT', `${V}/notification-pauses`, { body: { part: 'digests', paused: true, until: '2001-01-01' } })).status, 400)
  const p = await ok(call('PUT', `${V}/notification-pauses`, { body: { part: 'digests', paused: true } }))
  assert.equal(p.changed, true)
  assert.equal(p.own.level, 'project')
  const list = await ok(call('GET', `${V}/digests`))
  assert.equal((await pauses()).effective.level, 'project')
  assert.equal(list.digests[0].paused, true)
  const send = await call('POST', `${V}/digests/${weeklyId}/send`, { body: {} })
  assert.equal(send.status, 409)
  assert.equal(send.json.error.code, 'notifications_paused')
  assert.ok(send.json.error.hint)
  assert.equal((await call('POST', `${V}/digests/${weeklyId}/send`, { body: { dryRun: true } })).status, 200, 'a dry run still answers')
  assert.equal((await call('POST', `${V}/digests/${weeklyId}/test`, { body: {} })).status, 200, 'a test to yourself still works')
  // The scheduler skips it and plans the next run.
  mail.sent.length = 0
  const due = Date.now() - 1000
  stmt(app.admin.db, 'UPDATE digests SET next_run_at = ? WHERE id = ?').run(new Date(due).toISOString(), weeklyId)
  assert.equal(await digests(app).tick(Date.now()), 0)
  assert.equal(sentTo('viewer@src.test').length, 0)
  assert.ok(Date.parse(digests(app).store.get(weeklyId)!.nextRunAt!) > Date.now())
  assert.ok(activityEvents(app, { projectId: pid }).some((e: { action: string }) => e.action === 'notification.paused'))
  // Pausing again changes nothing; resuming lifts it.
  assert.equal((await ok(call('PUT', `${V}/notification-pauses`, { body: { part: 'digests', paused: true } }))).changed, false)
  assert.equal((await ok(call('PUT', `${V}/notification-pauses`, { body: { part: 'digests', paused: false } }))).changed, true)
  assert.ok(activityEvents(app, { projectId: pid }).some((e: { action: string }) => e.action === 'notification.resumed'))
  assert.equal((await call('POST', `${V}/digests/${weeklyId}/send`, { body: { dryRun: true } })).json.paused, undefined)
})

test('pause: an organization\'s reaches its projects and only its administrators lift it; until ends it by itself', async () => {
  const oid = app.admin.project(pid)!.organizationId
  const O = `/v1/organizations/${oid}`
  const until = new Date(Date.now() + 3600e3).toISOString()
  await ok(call('PUT', `${O}/notification-pauses`, { body: { part: 'digests', paused: true, until } }))
  const state = await pauses()
  assert.equal(state.own, null)
  assert.equal(state.effective.level, 'organization')
  const send = await call('POST', `${V}/digests/${weeklyId}/send`, { body: {} })
  assert.equal(send.json.error.code, 'notifications_paused')
  // Past `until`, the pause is over.
  const key = `notifications:paused:digests:organization:${oid}`
  app.admin.settings.set(key, { ...(app.admin.settings.get(key) as object), until: new Date(Date.now() - 1000).toISOString() })
  assert.equal((await pauses()).effective, null)
  await ok(call('PUT', `${O}/notification-pauses`, { body: { part: 'digests', paused: false } }))
})

// ------------------------------------------------------------------------------------------------ time zones

test('time zones: a person\'s own zone moves their copy to the hour in their zone; the preview says which zone', async () => {
  await ok(call('PATCH', '/v1/auth/notifications', { ...viewer, body: { timeZone: 'Asia/Tokyo' } }))
  const d = await ok(call('PATCH', `${V}/digests/${weeklyId}`, { body: { schedule: { preset: 'daily', hour: 8, timeZone: 'Europe/Bratislava' } } }))
  assert.equal(d.digest.schedule.recipientZones, true)
  const next = Date.parse(d.digest.nextRunAt)
  // The next run is whichever comes first, 08:00 in Tokyo or 08:00 in Bratislava: which one depends on the time of day
  // the test runs at, so the test follows the order instead of assuming it. One of them is always within 16 hours.
  const hourIn = (tz: string, t: number) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date(t))
  const tokyoFirst = hourIn('Asia/Tokyo', next) === '08'
  assert.ok(tokyoFirst || hourIn('Europe/Bratislava', next) === '08', d.digest.nextRunAt)
  assert.ok(next - Date.now() <= 16 * 3600e3 + 60e3, `the earlier of the two hours: ${d.digest.nextRunAt}`)
  // The editor's "Next runs": each run at 08:00 on the clock of the zone it is for, with who gets it then.
  assert.equal(d.upcoming.length, 3)
  assert.deepEqual(new Set(d.upcoming.map((x: { timeZone: string }) => x.timeZone)), new Set(['Asia/Tokyo', 'Europe/Bratislava']))
  for (const x of d.upcoming) {
    assert.match(x.local, /^\w{3} \d{1,2} \w{3}, 08:00$/, JSON.stringify(x))
    assert.equal(hourIn(x.timeZone, Date.parse(x.at)), '08')
    assert.equal(x.recipients, 1, 'the viewer in Tokyo, the editor in Bratislava')
  }
  assert.equal(d.upcoming[0].at, d.digest.nextRunAt)
  assert.deepEqual(d.nextRuns, d.upcoming.map((x: { at: string }) => x.at))
  const asViewer = await ok(call('POST', `${V}/digests/${weeklyId}/preview`, { body: { as: viewer.user.id } }))
  assert.equal(asViewer.period.timeZone, 'Asia/Tokyo')
  assert.match(asViewer.period.text, /\(Asia\/Tokyo\)$/)
  const asEditor = await ok(call('POST', `${V}/digests/${weeklyId}/preview`, { body: { as: editor.user.id } }))
  assert.equal(asEditor.period.timeZone, 'Europe/Bratislava')
  // The Tokyo run mails the viewer only; the Bratislava run the editor.
  const [first, second, secondZone] = tokyoFirst ? ['viewer@src.test', 'editor@src.test', 'Europe/Bratislava'] : ['editor@src.test', 'viewer@src.test', 'Asia/Tokyo']
  await ok(call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: 'p1', set: { title: 'Spring launch, v2' } } }] } }))
  mail.sent.length = 0
  stmt(app.admin.db, 'UPDATE digests SET next_run_at = ? WHERE id = ?').run(new Date(next).toISOString(), weeklyId)
  assert.equal(await digests(app).tick(next + 60_000), 1)
  assert.equal(sentTo(first).length, 1)
  assert.equal(sentTo(second).length, 0)
  const after = Date.parse(digests(app).store.get(weeklyId)!.nextRunAt!)
  assert.equal(hourIn(secondZone, after), '08')
  assert.equal(await digests(app).tick(after + 60_000), 1)
  assert.equal(sentTo(second).length, 1)
  assert.equal(sentTo(first).length, 1, `${first} is not mailed again at the hour in ${secondZone}`)
  // recipientZones: false sends everyone at the digest's hour.
  const off = await ok(call('PATCH', `${V}/digests/${weeklyId}`, { body: { schedule: { recipientZones: false } } }))
  assert.deepEqual(off.upcoming.map((x: { timeZone: string; recipients: number }) => [x.timeZone, x.recipients]), [['Europe/Bratislava', 2], ['Europe/Bratislava', 2], ['Europe/Bratislava', 2]])
  assert.equal(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Bratislava', hour: '2-digit', hourCycle: 'h23' }).format(new Date(off.digest.nextRunAt)), '08')
  assert.equal((await ok(call('POST', `${V}/digests/${weeklyId}/preview`, { body: { as: viewer.user.id } }))).period.timeZone, 'Europe/Bratislava')
  assert.equal((await call('PATCH', `${V}/digests/${weeklyId}`, { body: { schedule: { recipientZones: 'yes' } } })).status, 400)
  // Everyone in a zone of their own and no channel: the digest's own zone has no run (it would mail nobody at their time).
  await ok(call('PATCH', '/v1/auth/notifications', { ...editor, body: { timeZone: 'America/New_York' } }))
  const own = await ok(call('PATCH', `${V}/digests/${weeklyId}`, { body: { schedule: { recipientZones: true } } }))
  assert.deepEqual(new Set(own.upcoming.map((x: { timeZone: string }) => x.timeZone)), new Set(['Asia/Tokyo', 'America/New_York']), JSON.stringify(own.upcoming))
  assert.notEqual(hourIn('Europe/Bratislava', Date.parse(own.digest.nextRunAt)), '08')
  await ok(call('PATCH', '/v1/auth/notifications', { ...editor, body: { timeZone: null } }))
  await ok(call('PATCH', `${V}/digests/${weeklyId}`, { body: { schedule: { recipientZones: false } } }))
})

// ------------------------------------------------------------------------------------------------ instance

test('instance digests: instance admins only, with the server\'s sections, sent to the instance admins', async () => {
  assert.equal((await call('GET', `${I}/digests`, admin)).status, 403, 'a project admin is not an instance admin')
  assert.equal((await call('PUT', `${I}/notification-pauses`, { ...admin, body: { part: 'digests', paused: true } })).status, 403)
  const { sources } = await ok(call('GET', `${I}/digest-sources`))
  const ids = sources.map((s: { id: string }) => s.id)
  for (const id of ['instance-health', 'backups', 'storage', 'updates']) assert.ok(ids.includes(id), id)
  assert.equal((await call('POST', `${I}/digests`, { body: { name: 'Server', sections: [{ source: 'recently-edited' }], recipients: { mode: 'assigned', roles: ['admin'] }, schedule: { preset: 'daily', hour: 7 } } })).status, 400, 'project sources are not server sources')
  assert.equal((await call('POST', `${I}/digests`, { body: { name: 'Server', sections: [{ source: 'storage' }], recipients: { mode: 'assigned', roles: ['editor'] }, schedule: { preset: 'daily', hour: 7 } } })).status, 400, 'the instance role is admin')
  const made = await ok(call('POST', `${I}/digests`, { body: { name: 'Server week', sections: [{ source: 'instance-health' }, { source: 'storage' }, { source: 'updates' }, { source: 'backups' }], recipients: { mode: 'assigned', roles: ['admin'] }, schedule: { preset: 'weekly', hour: 7, weekday: 1 } } }), 201)
  assert.equal(made.digest.level, 'instance')
  assert.equal((await call('GET', `${V}/digests/${made.digest.id}`)).status, 404, 'a server digest is not a project digest')
  const r = await ok(call('POST', `${I}/digests/${made.digest.id}/preview`, { body: {} }))
  assert.deepEqual(r.recipients.map((x: { email: string }) => x.email), ['owner@sec.test'])
  assert.ok(r.subject.includes('Server week'))
  assert.equal(r.sections.find((s: { source: string }) => s.source === 'storage').outcome, 'shown')
  const mine = await ok(call('GET', '/v1/auth/digests'))
  assert.ok(mine.digests.some((d: { id: string }) => d.id === made.digest.id))
  assert.ok(!(await ok(call('GET', '/v1/auth/digests', admin))).digests.some((d: { id: string }) => d.id === made.digest.id))
  // The server's pause holds every digest of the server.
  await ok(call('PUT', `${I}/notification-pauses`, { body: { part: 'digests', paused: true } }))
  assert.equal((await pauses()).effective.level, 'instance')
  assert.equal((await call('POST', `${I}/digests/${made.digest.id}/send`, { body: {} })).json.error.code, 'notifications_paused')
  await ok(call('PUT', `${I}/notification-pauses`, { body: { part: 'digests', paused: false } }))
  await ok(call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: false } } }))
  assert.equal((await call('GET', `${I}/digests`)).json.error.code, 'module_disabled')
  await ok(call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: true } } }))
})

// ------------------------------------------------------------------------------------------------ MCP

test('MCP: call_api pauses and resumes the digests; a credential without admin is refused', async () => {
  const tool = async (token: string, name: string, args: Record<string, unknown>) => {
    const r = (await call('POST', '/mcp?toolsets=email', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json
    if (r.error) return { ok: false, data: r.error }
    const data = JSON.parse(r.result.content[0].text)
    return { ok: !r.result.isError, data }
  }
  const adminToken = await h.token(['admin'])
  const pause = (body: Record<string, unknown>) => ({ method: 'PUT', path: `${V}/notification-pauses`, body })
  const r = await tool(adminToken, 'call_api', pause({ part: 'digests', paused: true, until: new Date(Date.now() + 864e5).toISOString() }))
  assert.ok(r.ok, JSON.stringify(r.data))
  assert.equal(r.data.own.level, 'project')
  assert.ok(r.data.own.until)
  const back = await tool(adminToken, 'call_api', pause({ part: 'digests', paused: false }))
  assert.equal(back.data.own, null)
  const denied = await tool(await h.token(['content:read']), 'call_api', pause({ part: 'digests', paused: true }))
  assert.equal(denied.ok, false)
  assert.equal((await pauses()).own, null)
})

// ------------------------------------------------------------------------------------------------ CLI

test('CLI: separe digest list, preview and send, locally and over HTTP; a token without admin is refused', async () => {
  const { digestCli } = await import('../sdk/cli/digest.ts')
  const out: string[] = []
  const local = (args: string[]) => digestCli(args, (l) => out.push(l), { app, cwd: h.dir, error: (l) => out.push(l) })
  assert.equal(await local(['list', '--project', pid]), 0, out.join('\n'))
  assert.ok(out.some((l) => l.includes('Paused one') && l.includes(weeklyId)), out.join('\n'))
  out.length = 0
  assert.equal(await local(['preview', weeklyId, '--project', pid, '--as', viewer.user.id]), 0)
  assert.ok(out.some((l) => l.startsWith('Period:') && l.includes('Europe/Bratislava')), out.join('\n'))
  out.length = 0
  assert.equal(await local(['send', weeklyId, '--project', pid]), 1, 'a real send asks for --yes')
  assert.match(out.join('\n'), /confirmation_required/)
  out.length = 0
  assert.equal(await local(['send', weeklyId, '--project', pid, '--dry-run']), 0)
  assert.ok(out.some((l) => l.startsWith('Dry run: would send')))
  assert.equal(await local(['list', '--instance', '--json']), 0)
  assert.equal(await local(['list', '--instance', '--org', 'x']), 1)
  // Over HTTP with tokens.
  const viaHttp = ((url: string, init?: RequestInit) => h.http.request(url, init)) as (url: string, init?: RequestInit) => Promise<Response>
  const remote = (args: string[], token: string) => digestCli([...args, '--url', 'http://cms.test', '--project', pid, '--token', token], (l) => out.push(l), { fetch: viaHttp, cwd: h.dir, error: (l) => out.push(l) })
  out.length = 0
  assert.equal(await remote(['send', weeklyId, '--yes'], await h.token(['admin'])), 0, out.join('\n'))
  assert.ok(out.some((l) => l.startsWith('✓ Sent')))
  out.length = 0
  assert.equal(await remote(['list'], await h.token(['content:read'])), 1)
  assert.match(out.join('\n'), /forbidden|403/)
})
