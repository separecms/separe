// TES-819: the digests module (src/digest/service.ts, src/server/routes/digests.ts): digests a project or organization
// administrator defines, rendered for each recipient with their own access. Mail goes to an in-memory transport.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MemoryTransport, type EmailMessage } from '../src/email/mailer.ts'
import { digests } from '../src/digest/service.ts'
import { nextRuns, checkScheduleCron, lookback } from '../src/digest/schedule.ts'
import { scheduleLabel } from '../src/digest/definition.ts'
import { stmt } from '../src/store/sqlite/db.ts'
import { activityEvents } from './activity-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const mail = new MemoryTransport()
app.identity.mailer.transport = mail
const V = `/v1/projects/${pid}`
const P = `/p/${pid}/v1`
const ok = async (p: Promise<{ status: number; text: string; json: any }>, status?: number) => { const r = await p; assert.ok(status ? r.status === status : r.status < 300, `${r.status} ${r.text}`); return r.json }
const sentTo = (addr: string) => mail.sent.filter((m) => [m.to].flat().includes(addr) && m.tag === 'digest')
const header = (m: EmailMessage, name: string) => Object.entries(m.headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1]
const linkOf = (m: EmailMessage) => /^<(https?:\/\/[^>]+)>$/.exec(header(m, 'List-Unsubscribe') ?? '')?.[1]
const oneClick = (url: string) => call('POST', url, { anonymous: true, raw: 'List-Unsubscribe=One-Click', headers: { 'content-type': 'application/x-www-form-urlencoded' } })

let editor: Awaited<ReturnType<typeof h.member>>
let viewer: Awaited<ReturnType<typeof h.member>>
let admin: Awaited<ReturnType<typeof h.member>>

const weekly = {
  name: 'Weekly editorial digest',
  sections: [{ source: 'recently-edited', title: 'Edited this week' }, { source: 'health' }, { source: 'text', settings: { text: 'Have a good week.' } }],
  recipients: { mode: 'assigned', roles: ['editor', 'viewer'] },
  schedule: { preset: 'weekly', hour: 8, weekday: 1, timeZone: 'Europe/Bratislava' },
}

test('off by default: the routes answer 404 module_disabled until an instance admin turns the module on', async () => {
  const r = await call('GET', `${V}/digests`)
  assert.equal(r.status, 404)
  assert.equal(r.json.error.code, 'module_disabled')
  await ok(call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: true } } }))
  assert.deepEqual((await ok(call('GET', `${V}/digests`))).digests, [])
})

test('setup: members, a type and documents', async () => {
  editor = await h.member('editor@digest.test', 'editor')
  viewer = await h.member('viewer@digest.test', 'viewer')
  admin = await h.member('admin@digest.test', 'admin')
  await ok(call('POST', `${V}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } }))
  await ok(call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'post', title: 'Spring launch' } }, { create: { _id: 'p2', _type: 'post', title: 'Board memo' } }] } }))
})

test('only a project admin defines digests: editors, viewers and anonymous callers are refused', async () => {
  for (const who of [editor, viewer]) {
    assert.equal((await call('GET', `${V}/digests`, who)).status, 403)
    assert.equal((await call('POST', `${V}/digests`, { ...who, body: weekly })).status, 403)
    assert.equal((await call('GET', `${V}/digest-sources`, who)).status, 403)
  }
  assert.equal((await call('GET', `${V}/digests`, { anonymous: true })).status, 401)
  assert.equal((await call('GET', `${V}/digests`, admin)).status, 200)
})

test('the sources are dashboard widgets with a digest adapter, with their settings schema', async () => {
  const { sources } = await ok(call('GET', `${V}/digest-sources`))
  const ids = sources.map((s: { id: string }) => s.id)
  for (const id of ['tasks', 'recently-edited', 'activity', 'health', 'submissions', 'text']) assert.ok(ids.includes(id), id)
  assert.ok(!ids.includes('quick-links'), 'a widget without a digest adapter is not a source')
  assert.ok(sources.find((s: { id: string }) => s.id === 'recently-edited').settingsSchema)
})

test('checks: unknown source, bad settings, outsiders, too many runs a day, every weekday quiet', async () => {
  const bad = async (body: object, code: string) => { const r = await call('POST', `${V}/digests`, { body: { ...weekly, ...body } }); assert.equal(r.status, 400, r.text); assert.equal(r.json.error.code, code); assert.ok(r.json.error.hint) }
  await bad({ sections: [{ source: 'nope' }] }, 'digest_source_unknown')
  await bad({ sections: [{ source: 'recently-edited', settings: { limit: 'many' } }] }, 'digest_section_invalid')
  await bad({ sections: Array.from({ length: 13 }, () => ({ source: 'text' })) }, 'digest_limit_reached')
  const stranger = app.admin.createUser({ email: 'stranger@digest.test', name: 'Stranger', status: 'active' })
  await bad({ recipients: { mode: 'assigned', people: [stranger.id] } }, 'digest_recipient_not_member')
  await bad({ schedule: { preset: 'custom', cron: '*/10 * * * *' } }, 'digest_schedule_invalid')
  await bad({ schedule: { preset: 'daily', quietWeekdays: [0, 1, 2, 3, 4, 5, 6] } }, 'digest_schedule_invalid')
  assert.doesNotThrow(() => checkScheduleCron('0 8,12,16,20 * * *', 'UTC'))
  assert.throws(() => checkScheduleCron('0 8,10,12,16,20 * * *', 'UTC'), /more than 4 times a day/)
})

let weeklyId = ''
test('create: dryRun answers the preview and the next three runs without saving; then it is saved', async () => {
  const dry = await ok(call('POST', `${V}/digests`, { body: { ...weekly, dryRun: true } }))
  assert.equal(dry.dryRun, true)
  assert.equal(dry.nextRuns.length, 3)
  for (const t of dry.nextRuns) assert.equal(new Date(t).getUTCDay(), 1, 'weekly on Monday')
  assert.ok(dry.preview.subject.includes('Weekly editorial digest'))
  assert.deepEqual((await ok(call('GET', `${V}/digests`))).digests, [])
  const made = await ok(call('POST', `${V}/digests`, { body: weekly }), 201)
  weeklyId = made.digest.id
  assert.equal(made.digest.scheduleLabel, 'Weekly on Monday at 08:00 (Europe/Bratislava)')
  assert.ok(made.digest.nextRunAt)
  assert.equal(made.digest.sections[0].key, 's1')
  const ev = activityEvents(app, { projectId: pid }).find((e: { action: string }) => e.action === 'digest.created')
  assert.ok(ev, 'digest.created is recorded')
})

test('preview: as a recipient, each section shows only what that person may read', async () => {
  const mine = await ok(call('POST', `${V}/digests/${weeklyId}/preview`, { body: {} }))
  assert.equal(mine.sections.find((s: { source: string }) => s.source === 'health').outcome !== 'hidden', true, 'the owner sees project health')
  assert.equal(mine.recipients.length, 2)
  const asViewer = await ok(call('POST', `${V}/digests/${weeklyId}/preview`, { body: { as: viewer.user.id } }))
  assert.equal(asViewer.as.id, viewer.user.id)
  assert.equal(asViewer.sections.find((s: { source: string }) => s.source === 'health').outcome, 'hidden', 'a viewer does not see project health')
  assert.equal(asViewer.sections.find((s: { source: string }) => s.source === 'recently-edited').outcome, 'shown')
  assert.ok(asViewer.html.includes('Spring launch'))
  assert.ok(asViewer.markdown.includes('## Edited this week'))
  const outsider = await call('POST', `${V}/digests/${weeklyId}/preview`, { body: { as: admin.user.id } })
  assert.equal(outsider.status, 400)
  assert.equal(outsider.json.error.code, 'digest_recipient_not_member')
  assert.ok(activityEvents(app, { projectId: pid }).some((e: { action: string }) => e.action === 'digest.previewed'))
})

test('send: dryRun names who would get it; a real send mails each recipient with a link to unsubscribe from this digest', async () => {
  mail.sent.length = 0 // the invitations
  const dry = await ok(call('POST', `${V}/digests/${weeklyId}/send`, { body: { dryRun: true } }))
  assert.equal(dry.wouldSend, 2)
  assert.equal(mail.sent.length, 0)
  const r = await ok(call('POST', `${V}/digests/${weeklyId}/send`, { body: {} }))
  assert.equal(r.run.sent, 2)
  assert.equal(r.run.kind, 'manual')
  const [m] = sentTo('viewer@digest.test')
  assert.ok(m, 'the viewer got it')
  assert.match(m.subject, /^Weekly editorial digest: 2 updates · Security$/)
  assert.ok(!m.html!.includes('Project health'))
  assert.ok(linkOf(m), 'List-Unsubscribe')
  assert.equal(sentTo('owner@sec.test').length, 0, 'the owner is not a recipient')
})

test('test send: only to the caller, marked [Test], without an unsubscribe link', async () => {
  mail.sent.length = 0
  const r = await ok(call('POST', `${V}/digests/${weeklyId}/test`, { body: {} }))
  assert.equal(r.to, 'owner@sec.test')
  assert.equal(mail.sent.length, 1)
  assert.ok(mail.sent[0].subject.startsWith('[Test] '))
  assert.equal(header(mail.sent[0], 'List-Unsubscribe'), undefined)
})

test('a person unsubscribes with one click; an administrator cannot add them again; only they can', async () => {
  mail.sent.length = 0
  await ok(call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: 'p1', set: { title: 'Spring launch, final' } } }] } }))
  const prev = await ok(call('POST', `${V}/digests/${weeklyId}/send`, { body: {} }))
  const m = prev.deliveries.find((d: { userId: string }) => d.userId === editor.user.id)
  assert.equal(m.status, 'sent')
  const link = linkOf(sentTo('editor@digest.test')[0])!
  const page = await call('GET', link, { anonymous: true })
  assert.ok(page.text.includes('Weekly editorial digest'), 'the page names the digest')
  const done = await oneClick(link)
  assert.equal(done.status, 200)
  assert.deepEqual(done.json.kinds, [`digest:${weeklyId}`])
  // The admin names the editor again: still opted out.
  await ok(call('PATCH', `${V}/digests/${weeklyId}`, { body: { recipients: { mode: 'assigned', roles: ['editor', 'viewer'], people: [editor.user.id] } } }))
  const dry = await ok(call('POST', `${V}/digests/${weeklyId}/send`, { body: { dryRun: true } }))
  assert.equal(dry.recipients.find((x: { id: string }) => x.id === editor.user.id).outcome, 'opted_out')
  // Account › Notifications lists it, not received; the editor subscribes again.
  const mine = await ok(call('GET', '/v1/auth/digests', editor))
  const row = mine.digests.find((d: { id: string }) => d.id === weeklyId)
  assert.equal(row.receives, false)
  assert.equal(row.state, 'unsubscribed')
  await ok(call('PUT', `/v1/auth/digests/${weeklyId}/subscription`, { ...editor, body: { subscribed: true } }))
  const again = await ok(call('POST', `${V}/digests/${weeklyId}/send`, { body: { dryRun: true } }))
  assert.equal(again.recipients.find((x: { id: string }) => x.id === editor.user.id).outcome, 'skipped_empty', 'a recipient again (nothing new since the last digest)')
})

test('empty digests are skipped: a person whose sections have nothing to tell gets no email (a note alone does not count)', async () => {
  mail.sent.length = 0
  const made = await ok(call('POST', `${V}/digests`, { body: { name: 'Only a note', sections: [{ source: 'text', settings: { text: 'Hello' } }, { source: 'health' }], recipients: { mode: 'assigned', roles: ['viewer'] }, schedule: { preset: 'daily', hour: 7 } } }), 201)
  const r = await ok(call('POST', `${V}/digests/${made.digest.id}/send`, { body: {} }))
  assert.equal(r.run.sent, 0)
  assert.equal(r.deliveries[0].status, 'skipped_empty')
  assert.equal(mail.sent.length, 0)
  await ok(call('DELETE', `${V}/digests/${made.digest.id}`))
  assert.equal((await call('GET', `${V}/digests/${made.digest.id}`)).status, 404)
})

test('subscribe mode: members choose it in Account › Notifications; roles limit who may', async () => {
  const made = await ok(call('POST', `${V}/digests`, { body: { name: 'Daily agent report', sections: [{ source: 'recently-edited' }], recipients: { mode: 'subscribe', roles: ['editor'] }, schedule: { preset: 'daily', hour: 9 } } }), 201)
  const id = made.digest.id
  const forViewer = await ok(call('GET', '/v1/auth/digests', viewer))
  assert.ok(!forViewer.digests.some((d: { id: string }) => d.id === id), 'a viewer may not subscribe')
  assert.equal((await call('PUT', `/v1/auth/digests/${id}/subscription`, { ...viewer, body: { subscribed: true } })).status, 404)
  const forEditor = await ok(call('GET', '/v1/auth/digests', editor))
  assert.equal(forEditor.digests.find((d: { id: string }) => d.id === id).receives, false)
  await ok(call('PUT', `/v1/auth/digests/${id}/subscription`, { ...editor, body: { subscribed: true } }))
  const preview = await ok(call('POST', `${V}/digests/${id}/preview`, { body: {} }))
  assert.deepEqual(preview.recipients.map((r: { id: string }) => r.id), [editor.user.id])
  assert.equal((await call('PUT', `/v1/auth/digests/${id}/subscription`, { anonymous: true, body: { subscribed: true } })).status, 401)
})

test('the scheduler: a due digest runs once per cut-off, and the next run is set', async () => {
  mail.sent.length = 0
  const svc = digests(app)
  // Due in a minute; the scheduler runs a minute later (an edit before the cut-off is news).
  const due = Date.now() + 60_000
  stmt(app.admin.db, 'UPDATE digests SET next_run_at = ? WHERE id = ?').run(new Date(due).toISOString(), weeklyId)
  await ok(call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: 'p2', set: { title: 'Board memo, v2' } } }] } }))
  assert.equal(await svc.tick(Date.now()), 0, 'not due yet')
  assert.equal(await svc.tick(due + 60_000), 1)
  const sent = mail.sent.length
  assert.ok(sent >= 1)
  const d = svc.store.get(weeklyId)!
  assert.ok(Date.parse(d.nextRunAt!) > due + 60_000, 'the next run is after this one')
  // The same cut-off again (a second process): no run, no mail.
  assert.equal(svc.store.startRun(weeklyId, svc.store.lastRun(weeklyId)!.cutoff, 'scheduled', null), null)
  assert.equal(await svc.tick(due + 60_000), 0)
  assert.equal(mail.sent.length, sent)
  assert.ok(nextRuns(d.definition.schedule, Date.now(), 2).length === 2)
})

test('history: runs newest first, with each recipient and what happened', async () => {
  const r = await ok(call('GET', `${V}/digests/${weeklyId}/runs?pageSize=2`))
  assert.ok(r.total >= 3)
  assert.equal(r.runs.length, 2)
  assert.equal(r.runs[0].kind, 'scheduled')
  assert.ok(r.runs[0].deliveries.every((d: { user: { email: string } | null }) => d.user?.email))
  assert.equal((await call('GET', `${V}/digests/${weeklyId}/runs`, editor)).status, 403)
})

test('organization digests: administrators only, sources of the organization scope', async () => {
  const oid = app.admin.project(pid)!.organizationId
  const O = `/v1/organizations/${oid}`
  const { sources } = await ok(call('GET', `${O}/digest-sources`))
  assert.ok(sources.some((s: { id: string }) => s.id === 'projects'))
  const made = await ok(call('POST', `${O}/digests`, { body: { name: 'Organization week', sections: [{ source: 'projects' }, { source: 'activity' }], recipients: { mode: 'assigned', roles: ['administrator'] }, schedule: { preset: 'weekly', hour: 8, weekday: 1 } } }), 201)
  assert.equal(made.digest.level, 'organization')
  assert.equal((await call('GET', `${O}/digests`, editor)).status, 403)
  assert.equal((await call('GET', `${V}/digests/${made.digest.id}`)).status, 404, 'an organization digest is not a project digest')
  const preview = await ok(call('POST', `${O}/digests/${made.digest.id}/preview`, { body: {} }))
  assert.ok(preview.subject.includes('Organization week'))
})

test('the module switched off in the project hides its digests and their routes', async () => {
  await ok(call('PATCH', `${V}/modules`, { body: { modules: { notifications: false } } }))
  const r = await call('GET', `${V}/digests`)
  assert.equal(r.status, 404)
  assert.equal(r.json.error.code, 'module_disabled')
  const mine = await ok(call('GET', '/v1/auth/digests', editor))
  assert.ok(!mine.digests.some((d: { level: string }) => d.level === 'project'))
  await ok(call('PATCH', `${V}/modules`, { body: { modules: { notifications: null } } }))
})

test('the first period runs from the previous scheduled run; the label reads the quiet days Monday first', () => {
  const H = 3600e3
  const weekly = { preset: 'weekly' as const, hour: 8, weekday: 1, monthDay: 1, cron: '', timeZone: 'UTC', quietWeekdays: [] as number[] }
  // Wednesday 16 Dec 2026, 20:00 UTC: since Monday 14 Dec, 08:00.
  assert.equal(lookback(weekly, Date.parse('2026-12-16T20:00:00Z')), 2 * 24 * H + 12 * H)
  // The scheduled run itself covers the week before it.
  assert.equal(lookback(weekly, Date.parse('2026-12-21T08:00:00Z')), 7 * 24 * H)
  // A daily digest quiet at the weekend: the Monday run covers Friday 07:00 to Monday 07:00.
  const daily = { ...weekly, preset: 'daily' as const, hour: 7, quietWeekdays: [0, 6] }
  assert.equal(lookback(daily, Date.parse('2026-12-21T07:00:00Z')), 3 * 24 * H)
  assert.equal(scheduleLabel(daily), 'Daily at 07:00, not on Saturday or Sunday (UTC)')
})
