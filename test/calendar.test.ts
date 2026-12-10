// TES-501: the publishing calendar (the `calendar` module). Off by default: routes 404 module_disabled, no MCP tools,
// feeds answer 404. On: what the calendar lists (schedules, releases, planned drafts, published content), the filters
// (type, status, kind, author with "@me", release, language, a saved database view, relative periods), the empty days,
// moving entries with the permissions and checks of the write behind them (and dry runs), planned drafts, no saved
// calendar views (TES-517 C11), the private iCal feed (secret, revoke, the person's access) and a denial test for each path.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { MODULES, moduleEnabled, moduleForPath, setInstanceModules, onlyModules } from '../src/modules.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { foldLine, icalText, toIcal } from '../src/calendar/ical.ts'
import { zonedInstant } from '../src/calendar/service.ts'
import { redactPath } from '../src/lib/redact.ts'
import { activityEvents } from './activity-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const CAL = `${P}/calendar/production`
const A = `${P}/data/actions/production`

const rpc = async (token: string, method: string, params?: unknown) =>
  (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })).json.result
const tool = async (token: string, name: string, args: unknown = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  return { isError: !!r.isError, out: r.structuredContent ?? JSON.parse(r.content[0].text) }
}
const as = (m: { cookie: string; csrf: string }) => ({ cookie: m.cookie, csrf: m.csrf })
const day = (offset: number) => new Date(Date.now() + offset * 86400e3).toISOString().slice(0, 10)
const at = (offset: number, hour = 9) => `${day(offset)}T${String(hour).padStart(2, '0')}:00:00.000Z`
const ids = (r: { json: any }) => (r.json.entries as any[]).map((e) => e.id).sort()
const act = async (actions: unknown[], opts: Record<string, unknown> = {}) => {
  const r = await h.call('POST', A, { ...opts, body: { actions } })
  assert.equal(r.status, 200, r.text)
  return r.json
}
const activity = (action: string) => activityEvents(h.app, { projectId: h.pid, action })

const SCHEMA = { types: [
  // dates.planned: its own planning field; dates.published: the publish date.
  { name: 'post', type: 'document', i18n: 'document', options: { dates: { published: 'publishedAt', planned: 'plannedFor' } }, fields: [
    { name: 'title', type: 'string' }, { name: 'publishedAt', type: 'datetime' }, { name: 'plannedFor', type: 'date' }, { name: 'owner', type: 'user' },
    { name: 'stage', type: 'string', options: { list: ['idea', 'writing'] } },
  ] },
  // Only a published date: a never-published draft's published date is its plan.
  { name: 'news', type: 'document', options: { dates: { published: 'date' } }, fields: [{ name: 'title', type: 'string' }, { name: 'date', type: 'datetime' }] },
  // No dates at all: published content shows at its last publish; nothing to plan.
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'memo', type: 'document', visibility: 'private', options: { dates: { planned: 'due' } }, fields: [{ name: 'title', type: 'string' }, { name: 'due', type: 'date' }] },
  { name: 'settings', type: 'document', singleton: true, options: { dates: { planned: 'due' } }, fields: [{ name: 'title', type: 'string' }, { name: 'due', type: 'date' }] },
] }

let editor: Awaited<ReturnType<typeof h.member>>
let contributor: Awaited<ReturnType<typeof h.member>>
let viewer: Awaited<ReturnType<typeof h.member>>
let scoped: Awaited<ReturnType<typeof h.member>>
let ownerId = ''
let scheduleId = ''
let releaseId = ''
let plannedRelease = ''

test('the schema option: options.dates.planned names a date or datetime field of its own', () => {
  const errors = (dates: unknown, fields: unknown[] = [{ name: 'a', type: 'date' }, { name: 'b', type: 'datetime' }, { name: 't', type: 'string' }]) =>
    checkSchema({ types: [{ name: 'x', type: 'document', options: { dates }, fields }] }).map((e) => e.message)
  assert.deepEqual(errors({ planned: 'a' }), [])
  assert.deepEqual(errors({ planned: 'b', published: 'a' }), [])
  assert.match(errors({ planned: 't' })[0], /dates\.planned must be a date or datetime field/)
  assert.match(errors({ planned: 'nope' })[0], /not a field of this type/)
  assert.match(errors({ planned: 'a', published: 'a' })[0], /dates\.planned and dates\.published must be different fields/)
  assert.match(errors({ planned: 'b', updated: 'b' }).join(' '), /dates\.planned and dates\.updated must be different fields/)
})

test('setup: schema, members, content with schedules, releases and planned dates', async () => {
  const d = await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(d.status, 200, d.text)
  editor = await h.member('edith@sec.test', 'editor')
  contributor = await h.member('conrad@sec.test', 'contributor')
  viewer = await h.member('vera@sec.test', 'viewer')
  const role = await h.call('POST', `${V}/roles`, { body: { name: 'News desk', permissions: ['content:read', 'content:write', 'content:publish'], types: { read: ['news'], write: ['news'] } } })
  assert.equal(role.status, 201, role.text)
  scoped = await h.member('nina@sec.test', role.json.role.id)
  ownerId = h.app.admin.userByEmail('owner@sec.test')!.id
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { create: { _id: 'drafts.post-sched', _type: 'post', title: 'Scheduled post', owner: { _type: 'userRef', id: editor.user.id } } },
    { create: { _id: 'drafts.post-plan', _type: 'post', title: 'Planned post', plannedFor: day(5), owner: { _type: 'userRef', id: ownerId }, stage: 'writing' } },
    { create: { _id: 'drafts.post-de', _type: 'post', title: 'Geplanter Beitrag', plannedFor: day(6), _lang: 'de', stage: 'idea' } },
    { create: { _id: 'drafts.post-live', _type: 'post', title: 'Live post', publishedAt: at(-3) } },
    { create: { _id: 'drafts.news-plan', _type: 'news', title: 'Planned news', date: at(8, 14) } },
    { create: { _id: 'drafts.page-live', _type: 'page', title: 'About' } },
    { create: { _id: 'drafts.page-rel', _type: 'page', title: 'Pricing' } },
    { create: { _id: 'drafts.memo-1', _type: 'memo', title: 'Board memo', due: day(4) } },
  ] } })
  assert.equal(m.status, 200, m.text)
  await act([{ actionType: 'sanity.action.document.publish', publishedId: 'post-live' }, { actionType: 'sanity.action.document.publish', publishedId: 'page-live' }])
  const s = await h.call('POST', `${P}/schedules/production`, { body: { documentId: 'post-sched', action: 'publish', at: at(3, 10) } })
  assert.equal(s.status, 201, s.text)
  scheduleId = s.json.id
  releaseId = (await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'Winter launch' } }])).releases[0].id
  await act([{ actionType: 'sanity.action.document.version.create', publishedId: 'page-rel', versionId: `versions.${releaseId}.page-rel` }])
  await act([{ actionType: 'sanity.action.release.schedule', releaseId, publishAt: at(7, 8) }])
  plannedRelease = (await act([{ actionType: 'sanity.action.release.create', metadata: { title: 'Spring plan', releaseType: 'scheduled', intendedPublishAt: at(12, 8) } }])).releases[0].id
})

test('calendar is a module, off by default (also on instances that stored a module list before it existed)', async () => {
  assert.ok(MODULES.includes('calendar'))
  assert.equal(moduleEnabled(h.app, 'calendar', h.pid), false)
  const row = (await h.call('GET', '/v1/instance/modules')).json.modules.find((m: any) => m.name === 'calendar')
  assert.deepEqual([row.enabled, row.source, typeof row.title, typeof row.whenOff], [false, 'default', 'string', 'string'])
  setInstanceModules(h.app, onlyModules(['automations', 'analytics']), { replace: true })
  assert.equal(moduleEnabled(h.app, 'calendar', h.pid), false, 'a stored list without it keeps it off')
  assert.deepEqual(moduleForPath(`/p/${h.pid}/v1/calendar-feed/cal_x.ics`), { module: 'calendar', projectId: h.pid })
  assert.equal(moduleForPath('/v1/calendar/feeds'), null, 'a person can always list and revoke their feeds')
})

test('while off: every project route and the feed answer 404 module_disabled; MCP has no calendar tools', async () => {
  for (const [method, path] of [['GET', CAL], ['POST', `${CAL}/reschedule`], ['POST', `${CAL}/plan`],
    ['GET', `${P}/calendar-feed/cal_abcdefghijklmnopqrstuvwxyz.ics`], ['GET', `${V}/calendar/feeds`], ['POST', `${V}/calendar/feeds`]] as const) {
    const r = await h.call(method, path, { body: method === 'GET' ? undefined : {} })
    assert.equal(r.status, 404, `${method} ${path}: ${r.text}`)
    assert.equal(r.json.error.code, 'module_disabled')
    assert.equal(r.json.error.details.module, 'calendar')
    assert.match(r.json.error.hint, /"calendar": true/)
  }
  const names = (await rpc(await h.token(['admin']), 'tools/list')).tools.map((t: any) => t.name)
  for (const n of ['list_calendar', 'reschedule_calendar_entry']) assert.ok(!names.includes(n), n)
  assert.equal((await h.call('GET', '/v1/calendar/feeds')).status, 200, 'the account list stays')
})

test('on: the calendar lists schedules, releases, planned drafts and published content', async () => {
  setInstanceModules(h.app, onlyModules(['calendar']), { replace: true })
  const r = await h.call('GET', `${CAL}?from=${day(-7)}&to=${day(20)}&tz=UTC`)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(r.json.range, { from: day(-7), to: day(20), timezone: 'UTC', today: day(0) })
  assert.deepEqual(ids(r), [`schedule:${scheduleId}`, `release:${releaseId}`, `release:${plannedRelease}`, 'planned:post-plan', 'planned:post-de', 'planned:news-plan', 'planned:memo-1', 'published:post-live', 'published:page-live'].sort())
  const by = Object.fromEntries(r.json.entries.map((e: any) => [e.id, e]))
  const sch = by[`schedule:${scheduleId}`]
  assert.deepEqual([sch.kind, sch.status, sch.at, sch.date, sch.allDay, sch.title, sch.type, sch.documentId, sch.can.reschedule], ['publish', 'scheduled', at(3, 10), day(3), false, 'Scheduled post', 'post', 'post-sched', true])
  assert.deepEqual(sch.authors.sort(), [editor.user.id, ownerId].sort(), 'the person in the user field and who scheduled it')
  const rel = by[`release:${releaseId}`]
  assert.deepEqual([rel.kind, rel.status, rel.at, rel.title, rel.type, rel.releaseId, rel.documentCount, rel.can.reschedule], ['release', 'scheduled', at(7, 8), 'Winter launch', null, releaseId, 1, true])
  assert.deepEqual([by[`release:${plannedRelease}`].status, by[`release:${plannedRelease}`].date], ['planned', day(12)])
  const plan = by['planned:post-plan']
  assert.deepEqual([plan.kind, plan.status, plan.date, plan.allDay, plan.field, plan.can.reschedule], ['planned', 'planned', day(5), true, 'plannedFor', true])
  assert.deepEqual([by['planned:post-de'].lang, by['planned:news-plan'].field, by['planned:news-plan'].at, by['planned:news-plan'].allDay], ['de', 'date', at(8, 14), false])
  const live = by['published:post-live']
  assert.deepEqual([live.kind, live.status, live.at, live.field, live.can.reschedule], ['published', 'published', at(-3), 'publishedAt', false])
  assert.match(live.can.reason, /published date/)
  assert.deepEqual([by['published:page-live'].field, by['published:page-live'].date], [null, day(0)], 'without a published date field: the last publish')
  assert.equal(by[`release:${releaseId}`].releases[0], releaseId)
  assert.equal(r.json.days[day(5)], 1)
  assert.equal(r.json.total, 9)
  assert.equal(r.json.truncated, false)
  // A scheduled draft is one entry (the schedule), also when it carries a planned date.
  assert.ok(!ids(r).includes('planned:post-sched'))
  // Types that can be planned: a planning date, no singleton.
  assert.deepEqual(r.json.planning.map((p: any) => `${p.type}:${p.field}:${p.fieldType}`).sort(), ['memo:due:date', 'news:date:datetime', 'post:plannedFor:date'])
})

test('empty days: from today on, days with nothing planned, scheduled or in a release', async () => {
  const r = await h.call('GET', `${CAL}?from=${day(-2)}&to=${day(9)}&tz=UTC`)
  const busy = [3, 4, 5, 6, 7, 8].map(day)
  assert.deepEqual(r.json.emptyDays, [0, 1, 2, 9].map(day), 'past days are not listed; published content does not fill a day')
  for (const d of busy) assert.ok(!r.json.emptyDays.includes(d), d)
  const posts = await h.call('GET', `${CAL}?from=${day(0)}&to=${day(9)}&tz=UTC&type=post`)
  assert.deepEqual(posts.json.emptyDays, [0, 1, 2, 4, 7, 8, 9].map(day), 'the gaps follow the filters')
})

test('filters: type, status, kind, author and "@me", release, language, limit', async () => {
  const q = async (qs: string, opts = {}) => ids(await h.call('GET', `${CAL}?from=${day(-7)}&to=${day(20)}&tz=UTC&${qs}`, opts))
  assert.deepEqual(await q('type=news,page'), ['planned:news-plan', 'published:page-live'].sort())
  assert.deepEqual(await q('status=scheduled'), [`schedule:${scheduleId}`, `release:${releaseId}`].sort())
  assert.deepEqual(await q('kind=release'), [`release:${releaseId}`, `release:${plannedRelease}`].sort())
  assert.deepEqual(await q('kind=planned&type=post'), ['planned:post-plan', 'planned:post-de'].sort())
  assert.deepEqual(await q(`author=${editor.user.id}`), [`schedule:${scheduleId}`])
  assert.deepEqual(await q('author=@me&kind=planned'), ['planned:post-plan'], '"@me" is the caller')
  assert.deepEqual(await q('author=@me', as(editor)), [`schedule:${scheduleId}`])
  assert.deepEqual(await q('author=@me', { token: await h.token(['content:read']) }), [], 'a project token is nobody')
  assert.deepEqual(await q(`release=${releaseId}`), [`release:${releaseId}`])
  assert.deepEqual(await q('lang=de&kind=planned&type=post'), ['planned:post-de'])
  const limited = await h.call('GET', `${CAL}?from=${day(-7)}&to=${day(20)}&limit=2`)
  assert.deepEqual([limited.json.entries.length, limited.json.total, limited.json.truncated], [2, 9, true])
  for (const bad of ['status=nope', 'kind=nope', 'limit=0']) assert.equal((await h.call('GET', `${CAL}?${bad}`)).status, 400, bad)
})

test('ranges: relative periods, the default, and 400 invalid_calendar_range', async () => {
  const within = await h.call('GET', `${CAL}?within=next_7_days&tz=UTC`)
  assert.deepEqual([within.json.range.from, within.json.range.to], [day(0), day(7)])
  const def = await h.call('GET', `${CAL}?tz=UTC`)
  assert.deepEqual([def.json.range.from, def.json.range.to], [day(0), day(30)])
  for (const bad of ['from=2026-13-40&to=2026-12-01', `from=${day(5)}&to=${day(1)}`, 'from=2026-01-01&to=2028-01-01', 'within=whenever', `within=this_week&from=${day(0)}`]) {
    const r = await h.call('GET', `${CAL}?${bad}`)
    assert.equal(r.status, 400, bad)
    assert.equal(r.json.error.code, 'invalid_calendar_range')
    assert.ok(r.json.error.hint)
  }
  assert.equal((await h.call('GET', `${CAL}?tz=Mars/Olympus`)).json.error.code, 'invalid_timezone')
})

test('a saved database view narrows the calendar to the documents it matches', async () => {
  const v = await h.call('PUT', `/v1/views/documents/writing?scope=project:${h.pid}&dataset=production`, { body: { type: 'post', name: 'Writing', kind: 'table', filter: [{ field: 'stage', op: '==', value: 'writing' }] } })
  assert.equal(v.status, 201, v.text)
  assert.deepEqual(ids(await h.call('GET', `${CAL}?from=${day(-7)}&to=${day(20)}&view=writing`)), ['planned:post-plan'])
  const mine = await h.call('PUT', `/v1/views/documents/mine?scope=project:${h.pid}&dataset=production`, { body: { type: 'post', name: 'Mine', filter: [{ field: 'owner', op: '==', value: '@me' }] } })
  assert.equal(mine.status, 201, mine.text)
  assert.deepEqual(ids(await h.call('GET', `${CAL}?from=${day(-7)}&to=${day(20)}&view=mine`, as(editor))), [`schedule:${scheduleId}`], '"@me" in the view is whoever reads the calendar')
  assert.equal((await h.call('GET', `${CAL}?view=nope`)).status, 404)
  assert.equal((await h.call('GET', `${CAL}?view=writing`, as(scoped))).status, 404, 'a view of a type outside the caller\'s scope is not found')
})

test('access: no credential, no content:read, type scopes and private types', async () => {
  assert.equal((await h.call('GET', CAL, { anonymous: true })).status, 401)
  assert.equal((await h.call('GET', CAL, { token: await h.token(['content:create'], { types: { read: ['*'], write: ['memo'] } }) })).status, 403)
  const range = `from=${day(-7)}&to=${day(20)}&tz=UTC`
  // A custom role that reads only news: no posts, pages or memos, and releases count only what it sees.
  const s = await h.call('GET', `${CAL}?${range}`, as(scoped))
  assert.deepEqual(ids(s), [`release:${releaseId}`, `release:${plannedRelease}`, 'planned:news-plan'].sort())
  assert.equal(s.json.entries.find((e: any) => e.id === `release:${releaseId}`).documentCount, 0)
  assert.deepEqual(s.json.planning.map((p: any) => p.type), ['news'])
  assert.ok(!s.text.includes('Scheduled post') && !s.text.includes('Board memo'))
  // A token without the private grant never sees the private type; with it, it does.
  const plain = await h.call('GET', `${CAL}?${range}`, { token: await h.token(['content:read']) })
  assert.ok(!ids(plain).includes('planned:memo-1'))
  assert.ok(!plain.text.includes('Board memo'))
  const granted = await h.call('GET', `${CAL}?${range}`, { token: await h.token(['content:read'], { types: { read: ['*', 'memo'] } }) })
  assert.ok(ids(granted).includes('planned:memo-1'))
  // A viewer sees everything a member reads, and may move nothing.
  const v = await h.call('GET', `${CAL}?${range}`, as(viewer))
  assert.equal(v.json.entries.length, 9)
  assert.ok(v.json.entries.every((e: any) => e.can.reschedule === false && e.can.reason))
  assert.deepEqual(v.json.planning, [])
  // A contributor moves planned drafts and planned releases, not schedules or scheduled releases.
  const c = Object.fromEntries((await h.call('GET', `${CAL}?${range}`, as(contributor))).json.entries.map((e: any) => [e.id, e.can.reschedule]))
  assert.deepEqual([c[`schedule:${scheduleId}`], c[`release:${releaseId}`], c[`release:${plannedRelease}`], c['planned:post-plan']], [false, false, true, true])
})

test('reschedule a schedule: dry run first, content:publish, a future time; the activity log records it', async () => {
  const move = (body: unknown, opts = {}) => h.call('POST', `${CAL}/reschedule`, { ...opts, body })
  const entry = `schedule:${scheduleId}`
  const dry = await move({ entry, to: day(9), timezone: 'UTC', dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual([dry.json.dryRun, dry.json.kind, dry.json.from, dry.json.to, dry.json.date], [true, 'publish', at(3, 10), at(9, 10), day(9)], 'a day keeps the time of day')
  assert.equal(h.app.admin.db.prepare('SELECT run_at FROM document_schedules WHERE id = ?').get(scheduleId)!.run_at, at(3, 10), 'a dry run writes nothing')
  assert.equal(activity('schedule.rescheduled').length, 0)
  // Denials: a contributor may not publish, a viewer neither; a scoped role does not even find it.
  for (const m of [contributor, viewer]) {
    const r = await move({ entry, to: day(9), dryRun: true }, as(m))
    assert.equal(r.status, 403, r.text)
  }
  const hidden = await move({ entry, to: day(9) }, as(scoped))
  assert.deepEqual([hidden.status, hidden.json.error.code], [404, 'schedule_not_found'])
  const past = await move({ entry, to: day(-1) })
  assert.deepEqual([past.status, past.json.error.code], [422, 'publish_at_in_past'])
  assert.equal((await move({ entry, to: 'tomorrow' })).json.error.code, 'invalid_time')
  assert.equal((await move({ entry: 'schedule:sch_nope', to: day(9) })).json.error.code, 'calendar_entry_not_found')
  assert.equal((await move({ entry: 'nonsense', to: day(9) })).status, 400)
  const ok = await move({ entry, to: `${day(9)}T15:30`, timezone: 'UTC' }, as(editor))
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual([ok.json.dryRun, ok.json.to, ok.json.schedule.runAt, ok.json.schedule.state], [false, `${day(9)}T15:30:00.000Z`, `${day(9)}T15:30:00.000Z`, 'scheduled'])
  const ev = activity('schedule.rescheduled')
  assert.equal(ev.length, 1)
  assert.match(ev[0].summary ?? '', /Moved the scheduled publishing/)
  assert.deepEqual([ev[0].details!.from, ev[0].details!.to], [at(3, 10), `${day(9)}T15:30:00.000Z`])
  // The scheduler publishes at the new time, not the old one.
  const { releases } = await import('../src/releases/service.ts')
  assert.deepEqual(releases(h.app).runDue(new Date(Date.parse(at(4)))).schedules, [])
})

test('reschedule a release: a scheduled one stays scheduled and is validated; a planned one only changes its plan', async () => {
  const move = (body: unknown, opts = {}) => h.call('POST', `${CAL}/reschedule`, { ...opts, body })
  const dry = await move({ entry: `release:${releaseId}`, to: day(10), timezone: 'UTC', dryRun: true })
  assert.deepEqual([dry.status, dry.json.from, dry.json.to, dry.json.release.state], [200, at(7, 8), at(10, 8), 'scheduled'])
  assert.equal((await h.call('GET', `${P}/releases/production/${releaseId}`)).json.publishAt, at(7, 8))
  const denied = await move({ entry: `release:${releaseId}`, to: day(10) }, as(contributor))
  assert.equal(denied.status, 403, 'a scheduled release needs content:publish')
  // A type-scoped publisher cannot move a release that holds documents outside its scope.
  const outside = await move({ entry: `release:${releaseId}`, to: day(10) }, as(scoped))
  assert.deepEqual([outside.status, outside.json.error.code], [403, 'type_not_allowed'])
  assert.equal((await move({ entry: `release:${releaseId}`, to: day(-2) })).json.error.code, 'publish_at_in_past')
  const ok = await move({ entry: `release:${releaseId}`, to: day(10), timezone: 'UTC' }, as(editor))
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual([ok.json.release.state, ok.json.release.publishAt], ['scheduled', at(10, 8)])
  const ev = activity('release.rescheduled')
  assert.equal(ev.length, 1)
  assert.deepEqual([ev[0].details!.from, ev[0].details!.to], [at(7, 8), at(10, 8)])
  // A planned (active) release: content:write is enough, and it stays active.
  const plan = await move({ entry: `release:${plannedRelease}`, to: day(14), timezone: 'UTC' }, as(contributor))
  assert.equal(plan.status, 200, plan.text)
  assert.deepEqual([plan.json.release.state, plan.json.release.publishAt], ['active', at(14, 8)])
  assert.equal((await move({ entry: `release:${plannedRelease}`, to: day(14) }, as(viewer))).status, 403)
  assert.equal((await move({ entry: 'release:nope', to: day(14) })).json.error.code, 'release_not_found')
})

test('reschedule a planned draft: its date field is edited; published content does not move', async () => {
  const move = (body: unknown, opts = {}) => h.call('POST', `${CAL}/reschedule`, { ...opts, body })
  const dry = await move({ entry: 'planned:post-plan', to: day(11), dryRun: true })
  assert.deepEqual([dry.status, dry.json.from, dry.json.to, dry.json.field], [200, day(5), day(11), 'plannedFor'])
  assert.equal(h.app.store.load(h.app.dataset(h.app.project(h.pid))).get('drafts.post-plan')!.plannedFor, day(5))
  assert.equal((await move({ entry: 'planned:post-plan', to: day(11) }, as(viewer))).status, 403)
  const hidden = await move({ entry: 'planned:post-plan', to: day(11) }, as(scoped))
  assert.deepEqual([hidden.status, hidden.json.error.code], [404, 'calendar_entry_not_found'], 'a document outside the caller\'s read scope is not found')
  const memo = await move({ entry: 'planned:memo-1', to: day(11) }, { token: await h.token(['content:read', 'content:write']) })
  assert.deepEqual([memo.status, memo.json.error.code], [404, 'calendar_entry_not_found'], 'a private document is not found without the grant')
  const ok = await move({ entry: 'planned:post-plan', to: `${day(11)}T10:00:00Z` }, as(contributor))
  assert.equal(ok.status, 200, ok.text)
  assert.equal(h.app.store.load(h.app.dataset(h.app.project(h.pid))).get('drafts.post-plan')!.plannedFor, day(11), 'a date field takes the day')
  const news = await move({ entry: 'planned:news-plan', to: day(13), timezone: 'UTC' })
  assert.equal(news.json.to, at(13, 14), 'a datetime field keeps its time of day')
  const ev = activity('calendar.rescheduled')
  assert.equal(ev.length, 2)
  assert.deepEqual([ev.at(-1)!.details!.field, ev.at(-1)!.details!.from, ev.at(-1)!.details!.to].sort(), ['plannedFor', day(5), day(11)].sort())
  const fixed = await move({ entry: 'published:post-live', to: day(2) })
  assert.deepEqual([fixed.status, fixed.json.error.code], [422, 'calendar_entry_fixed'])
  assert.ok(fixed.json.error.hint)
  assert.equal((await move({ entry: 'planned:nope', to: day(2) })).json.error.code, 'calendar_entry_not_found')
})

test('plan a draft on a day: an ordinary create with the planning date set', async () => {
  const plan = (body: unknown, opts = {}) => h.call('POST', `${CAL}/plan`, { ...opts, body })
  const dry = await plan({ type: 'post', date: day(15), title: 'Dry idea', dryRun: true })
  assert.deepEqual([dry.status, dry.json.dryRun, dry.json.field, dry.json.value], [200, true, 'plannedFor', day(15)])
  assert.ok(!ids(await h.call('GET', `${CAL}?from=${day(15)}&to=${day(15)}&tz=UTC`)).length, 'a dry run creates nothing')
  const made = await plan({ type: 'post', date: day(15), title: 'Year in review', lang: 'de' }, as(contributor))
  assert.equal(made.status, 201, made.text)
  const doc = h.app.store.load(h.app.dataset(h.app.project(h.pid))).get(`drafts.${made.json.documentId}`)!
  assert.deepEqual([doc._type, doc.title, doc.plannedFor, doc._lang], ['post', 'Year in review', day(15), 'de'])
  assert.deepEqual(ids(await h.call('GET', `${CAL}?from=${day(15)}&to=${day(15)}&tz=UTC`)), [made.json.entry])
  const timed = await plan({ type: 'news', date: day(16), title: 'Launch day', timezone: 'UTC' })
  assert.equal(timed.json.value, at(16, 9), 'a datetime field gets 09:00 in the time zone')
  // Denials and types that cannot be planned.
  assert.equal((await plan({ type: 'post', date: day(15) }, as(viewer))).status, 403)
  const outside = await plan({ type: 'post', date: day(15) }, as(scoped))
  assert.deepEqual([outside.status, outside.json.error.code], [404, 'not_found'])
  assert.deepEqual((await plan({ type: 'page', date: day(15) })).json.error.code, 'calendar_type_not_plannable')
  assert.deepEqual((await plan({ type: 'settings', date: day(15) })).json.error.code, 'calendar_type_not_plannable')
  assert.equal((await plan({ type: 'nope', date: day(15) })).status, 404)
  assert.equal((await plan({ type: 'post', date: 'someday' })).json.error.code, 'invalid_time')
})

test('TES-517 C11: no saved calendar views (the kind is unknown)', async () => {
  for (const [method, path] of [['GET', '/v1/views/calendar'], ['PUT', '/v1/views/calendar/posts']] as const) {
    const r = await h.call(method, `${path}?scope=project:${h.pid}&dataset=production`, { ...as(editor), body: method === 'PUT' ? { name: 'Posts', mode: 'list' } : undefined })
    assert.deepEqual([r.status, r.json.error.code], [400, 'bad_request'], `${method} ${path}: ${r.text}`)
    assert.match(r.json.error.hint, /documents, activity, analytics/)
  }
  const out = await tool(await h.token(['admin']), 'list_views', { kind: 'calendar' })
  assert.equal(out.isError, true, 'the MCP kind enum has no calendar')
})

let feedUrl = ''
let feedId = ''
test('the iCal feed: a secret URL per person, with that person\'s access', async () => {
  // People only: a token has its own credential.
  const tok = await h.call('POST', `${V}/calendar/feeds`, { token: await h.token(['admin']), body: {} })
  assert.deepEqual([tok.status, tok.json.error.code], [403, 'calendar_feed_people_only'])
  assert.equal((await h.call('POST', `${V}/calendar/feeds`, { anonymous: true, body: {} })).status, 401)
  const made = await h.call('POST', `${V}/calendar/feeds`, { ...as(scoped), body: { name: 'News desk' } })
  assert.equal(made.status, 201, made.text)
  feedUrl = made.json.url
  feedId = made.json.feed.id
  assert.match(feedUrl, new RegExp(`^http://cms\\.test/p/${h.pid}/v1/calendar-feed/cal_[A-Za-z0-9_-]{30,}\\.ics$`))
  const secret = /calendar-feed\/(cal_[^.]+)\.ics/.exec(feedUrl)![1]
  assert.equal(made.json.feed.prefix, secret.slice(0, 10))
  // The secret is stored hashed and never listed again.
  const stored = h.app.admin.db.prepare('SELECT * FROM calendar_feeds WHERE id = ?').get(feedId) as any
  assert.ok(!JSON.stringify(stored).includes(secret))
  const mine = await h.call('GET', '/v1/calendar/feeds', as(scoped))
  assert.deepEqual(mine.json.feeds.map((f: any) => [f.id, f.name, f.projectId, f.active]), [[feedId, 'News desk', h.pid, true]])
  assert.ok(!mine.text.includes(secret))
  assert.deepEqual((await h.call('GET', '/v1/calendar/feeds', as(editor))).json.feeds, [], 'feeds are private to their owner')
  // The feed itself needs no other credential, is read-only and holds only what the person may read.
  const ics = await h.call('GET', feedUrl, { anonymous: true })
  assert.equal(ics.status, 200, ics.text)
  assert.match(ics.headers.get('content-type') ?? '', /^text\/calendar/)
  assert.equal(ics.headers.get('cache-control'), 'private, no-store')
  assert.equal(ics.headers.get('x-robots-tag'), 'noindex, nofollow', 'TES-765: its own noindex, with the server-wide nofollow')
  assert.match(ics.text, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/)
  assert.match(ics.text, /SUMMARY:Planned: Planned news/)
  assert.match(ics.text, /SUMMARY:Release: Winter launch/)
  for (const hidden of ['Scheduled post', 'Planned post', 'Board memo', 'About']) assert.ok(!ics.text.includes(hidden), hidden)
  assert.equal((await h.call('POST', feedUrl, { anonymous: true, body: {} })).status, 404, 'read-only')
  // The owner's feed holds everything a member reads, private types included.
  const own = await h.call('POST', `${V}/calendar/feeds`, { body: { filter: { kinds: ['planned', 'publish'] } } })
  const full = await h.call('GET', own.json.url, { anonymous: true })
  assert.match(full.text, /SUMMARY:Publish: Scheduled post/)
  assert.match(full.text, /SUMMARY:Planned: Board memo/)
  assert.ok(!full.text.includes('Winter launch'), 'the feed applies its filter')
  assert.match(full.text, /DTSTART;VALUE=DATE:\d{8}\r\nDTEND;VALUE=DATE:\d{8}/, 'date fields are all-day events')
  // Unknown secrets, another project and a malformed address look the same.
  for (const bad of [feedUrl.replace(secret, `${secret.slice(0, -4)}AAAA`), feedUrl.replace(`/p/${h.pid}/`, '/p/otherproj/'), feedUrl.replace('.ics', ''), `${P}/calendar-feed/x.ics`]) {
    const r = await h.call('GET', bad, { anonymous: true })
    assert.equal(r.status, 404, bad)
  }
  assert.equal(activity('calendar.feed_created').length, 2)
})

test('the feed follows the person\'s access at once, and revoking it ends it', async () => {
  // Narrow the role: the feed loses what the person no longer reads.
  h.app.admin.updateUser(scoped.user.id, { status: 'disabled' })
  assert.equal((await h.call('GET', feedUrl, { anonymous: true })).status, 404, 'a disabled account has no feed')
  h.app.admin.updateUser(scoped.user.id, { status: 'active' })
  assert.equal((await h.call('GET', feedUrl, { anonymous: true })).status, 200)
  // Nobody revokes someone else's feed.
  assert.equal((await h.call('DELETE', `/v1/calendar/feeds/${feedId}`, as(editor))).status, 404)
  assert.equal((await h.call('DELETE', `/v1/calendar/feeds/${feedId}`, { token: await h.token(['admin']) })).status, 403)
  // While the module is off the feed is closed, and the owner can still revoke it.
  setInstanceModules(h.app, onlyModules([]), { replace: true })
  const off = await h.call('GET', feedUrl, { anonymous: true })
  assert.deepEqual([off.status, off.json.error.code], [404, 'module_disabled'])
  assert.equal((await h.call('GET', '/v1/calendar/feeds', as(scoped))).json.feeds[0].active, false)
  const rev = await h.call('DELETE', `/v1/calendar/feeds/${feedId}`, as(scoped))
  assert.deepEqual([rev.status, rev.json.revoked], [200, feedId])
  setInstanceModules(h.app, onlyModules(['calendar']), { replace: true })
  assert.equal((await h.call('GET', feedUrl, { anonymous: true })).status, 404, 'revoked')
  assert.equal(activity('calendar.feed_revoked').length, 1)
  // A removed member's feed is closed too.
  const gone = await h.call('POST', `${V}/calendar/feeds`, { ...as(viewer), body: {} })
  assert.equal((await h.call('GET', gone.json.url, { anonymous: true })).status, 200)
  assert.equal((await h.call('DELETE', `${V}/members/${viewer.user.id}`)).status, 200)
  assert.equal((await h.call('GET', gone.json.url, { anonymous: true })).status, 404)
  // At most ten feeds per person and project.
  for (let i = 0; i < 9; i++) assert.equal((await h.call('POST', `${V}/calendar/feeds`, { body: { name: `Feed ${i}` } })).status, 201)
  assert.equal((await h.call('POST', `${V}/calendar/feeds`, { body: {} })).json.error.code, 'too_many_calendar_feeds')
})

test('feeds: nobody makes one as someone else (see as another user), and the request log never keeps the secret', async () => {
  const start = await h.call('POST', '/v1/see-as', { body: { userId: editor.user.id, projectId: h.pid } })
  assert.equal(start.status, 201, start.text)
  assert.equal((await h.call('PATCH', '/v1/see-as', { body: { allowChanges: true } })).status, 200)
  const made = await h.call('POST', `${V}/calendar/feeds`, { body: {} })
  assert.deepEqual([made.status, made.json.error.code], [403, 'calendar_feed_people_only'])
  assert.match(made.json.error.hint, /See as another user/)
  assert.equal((await h.call('GET', '/v1/calendar/feeds')).status, 200, 'the list (names and prefixes, never secrets) stays readable')
  assert.equal((await h.call('DELETE', '/v1/see-as')).status, 200)
  assert.equal(redactPath('/p/:pid/:ver/calendar-feed/:token', `/p/${h.pid}/v1/calendar-feed/cal_abcdefghijklmnopqrstuvwxyz012345.ics`), `/p/${h.pid}/v1/calendar-feed/[redacted]`)
})

test('MCP: list_calendar, reschedule_calendar_entry with a dry run; planning a draft is create_document; annotated; the project switch hides them', async () => {
  const token = await h.token(['content:read', 'content:write', 'content:publish'])
  const tools = (await rpc(token, 'tools/list')).tools as any[]
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
  assert.deepEqual([byName.list_calendar.annotations.readOnlyHint, byName.reschedule_calendar_entry.annotations.readOnlyHint, byName.reschedule_calendar_entry.annotations.destructiveHint], [true, false, false])
  assert.ok(!byName.plan_document, 'TES-517: plan_document is gone (create_document with the planning date)')
  for (const n of ['list_calendar', 'reschedule_calendar_entry']) assert.ok(byName[n].title && byName[n].description.length > 80, n)
  const listed = await tool(token, 'list_calendar', { from: day(-7), to: day(30), tz: 'UTC', kinds: ['publish', 'release'] })
  assert.equal(listed.isError, false)
  assert.deepEqual(listed.out.entries.map((e: any) => e.id).sort(), [`schedule:${scheduleId}`, `release:${releaseId}`, `release:${plannedRelease}`].sort())
  // SIZE-5: one page of entries (default 50); days still counts the whole range.
  assert.deepEqual([listed.out.page, listed.out.pageSize, listed.out.total, listed.out.pages], [1, 50, 3, 1])
  const p2 = await tool(token, 'list_calendar', { from: day(-7), to: day(30), tz: 'UTC', kinds: ['publish', 'release'], pageSize: 2, page: 2 })
  assert.deepEqual([p2.out.entries.length, p2.out.pages, p2.out.total], [1, 2, 3])
  assert.equal(Object.values(p2.out.days as Record<string, number>).reduce((n, x) => n + x, 0), 3)
  assert.equal((await tool(token, 'list_calendar', { limit: 5 })).isError, true, 'limit is no argument: page and pageSize')
  assert.ok(!JSON.stringify((await tool(token, 'list_calendar', { from: day(-7), to: day(30) })).out).includes('Board memo'), 'no private type without the grant')
  const dry = await tool(token, 'reschedule_calendar_entry', { entry: `schedule:${scheduleId}`, when: day(20), timezone: 'UTC', dryRun: true })
  assert.deepEqual([dry.isError, dry.out.dryRun, dry.out.to], [false, true, `${day(20)}T15:30:00.000Z`])
  const moved = await tool(token, 'reschedule_calendar_entry', { entry: `schedule:${scheduleId}`, when: day(20), timezone: 'UTC' })
  assert.deepEqual([moved.isError, moved.out.schedule.runAt], [false, `${day(20)}T15:30:00.000Z`])
  const readOnly = await tool(await h.token(['content:read']), 'reschedule_calendar_entry', { entry: `schedule:${scheduleId}`, when: day(21) })
  assert.equal(readOnly.isError, true)
  // Planning a draft: the planning list names the date field, create_document sets it, and the calendar shows it.
  const planning = (await tool(token, 'list_calendar', { from: day(0), to: day(30) })).out.planning as { type: string; field: string }[]
  assert.equal(planning.find((x) => x.type === 'post')?.field, 'plannedFor')
  const planned = await tool(token, 'create_document', { type: 'post', attributes: { title: 'From an agent', plannedFor: day(18) } })
  assert.equal(planned.isError, false, JSON.stringify(planned.out).slice(0, 300))
  assert.ok(JSON.stringify((await tool(token, 'list_calendar', { from: day(17), to: day(19), tz: 'UTC' })).out.entries).includes('From an agent'), 'the planned draft is on the calendar')
  // Off for this project: the tools are gone and the routes answer 404.
  assert.equal((await h.call('PATCH', `${V}/modules`, { body: { modules: { calendar: false } } })).status, 200)
  assert.ok(!(await rpc(token, 'tools/list')).tools.some((t: any) => t.name === 'list_calendar'))
  assert.equal((await h.call('GET', CAL)).json.error.code, 'module_disabled')
  assert.equal((await h.call('PATCH', `${V}/modules`, { body: { modules: { calendar: true } } })).status, 200)
  assert.equal((await h.call('GET', CAL)).status, 200)
})

test('an archived project is read-only on the calendar too', async () => {
  assert.equal((await h.call('POST', `${V}/archive`)).status, 200)
  const r = await h.call('GET', `${CAL}?from=${day(-7)}&to=${day(30)}`)
  assert.ok(r.json.entries.length > 0 && r.json.entries.every((e: any) => e.can.reschedule === false))
  assert.deepEqual(r.json.planning, [])
  for (const body of [{ entry: `schedule:${scheduleId}`, to: day(22) }, { entry: `release:${releaseId}`, to: day(22) }, { entry: 'planned:post-plan', to: day(22) }]) {
    assert.equal((await h.call('POST', `${CAL}/reschedule`, { body })).json.error.code, 'project_archived', body.entry)
  }
  assert.equal((await h.call('POST', `${CAL}/plan`, { body: { type: 'post', date: day(22) } })).json.error.code, 'project_archived')
  assert.equal((await h.call('POST', `${V}/archive`, { body: { archived: false } })).status, 200)
})

test('iCal: text is escaped, long lines are folded at 75 octets, times are UTC', () => {
  assert.equal(icalText('a;b,c\\d\ne'), 'a\\;b\\,c\\\\d\\ne')
  const folded = foldLine(`SUMMARY:${'é'.repeat(100)}`)
  for (const line of folded.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, String(Buffer.byteLength(line)))
  assert.equal(folded.replace(/\r\n /g, ''), `SUMMARY:${'é'.repeat(100)}`)
  const entry = { id: 'schedule:sch_1', kind: 'publish', status: 'scheduled', at: '2026-12-01T09:00:00.000Z', date: '2026-12-01', allDay: false, title: 'Hello, world; again', type: 'post', typeTitle: 'Post',
    documentId: 'p1', releaseId: null, releases: [], lang: null, sites: [], authors: [], field: null, can: { reschedule: true } } as const
  const ics = toIcal([entry as never], { name: 'Editorial', uidDomain: 'abc', now: '2026-11-17T00:00:00.000Z', urlOf: () => 'https://cms.test/admin/p/abc/production/content/post/p1' })
  assert.match(ics, /UID:schedule:sch_1@abc\.separe\r\n/)
  assert.match(ics, /DTSTART:20261201T090000Z\r\nDTEND:20261201T093000Z\r\n/)
  assert.match(ics, /SUMMARY:Publish: Hello\\, world\\; again\r\n/)
  assert.match(ics, /URL:https:\/\/cms\.test\/admin\/p\/abc\/production\/content\/post\/p1\r\n/)
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'))
})

test('times in a time zone: a day and a wall clock, across a clock change', () => {
  assert.equal(zonedInstant('2026-12-01', 9, 0, 'Europe/Bratislava'), '2026-12-01T08:00:00.000Z')
  assert.equal(zonedInstant('2026-07-01', 9, 0, 'Europe/Bratislava'), '2026-07-01T07:00:00.000Z')
  assert.equal(zonedInstant('2026-03-29', 9, 0, 'Europe/Bratislava'), '2026-03-29T07:00:00.000Z', 'the day the clocks go forward')
  assert.equal(zonedInstant('2026-10-25', 9, 0, 'Europe/Bratislava'), '2026-10-25T08:00:00.000Z', 'the day the clocks go back')
  assert.equal(zonedInstant('2026-12-01', 9, 30, 'UTC'), '2026-12-01T09:30:00.000Z')
})

test('feeds end with the person\'s other sessions: sign out everywhere, and an administrator ending them', async () => {
  // A feed URL is a credential of its own: whatever signs out the person's other devices closes it too.
  const own = await h.call('POST', `${V}/calendar/feeds`, { ...as(editor), body: { name: 'Phone' } })
  assert.equal(own.status, 201, own.text)
  assert.equal((await h.call('GET', own.json.url, { anonymous: true })).status, 200)
  const out = await h.call('POST', '/v1/auth/sessions/revoke-others', as(editor))
  assert.equal(out.status, 200, out.text)
  assert.equal((await h.call('GET', own.json.url, { anonymous: true })).status, 404, 'sign out everywhere closes the feed')
  assert.deepEqual((await h.call('GET', '/v1/calendar/feeds', as(editor))).json.feeds, [])
  // The current session stays, so the person makes a new feed; an administrator ending the sessions closes that one.
  const again = await h.call('POST', `${V}/calendar/feeds`, { ...as(editor), body: { name: 'Laptop' } })
  assert.equal(again.status, 201, again.text)
  const admin = await h.call('POST', `/v1/instance/users/${editor.user.id}/sessions/revoke`)
  assert.equal(admin.status, 200, admin.text)
  assert.equal((await h.call('GET', again.json.url, { anonymous: true })).status, 404, 'an administrator ending the sessions closes the feed')
})
