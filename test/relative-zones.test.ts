// The days of views and the calendar use one formatter per time zone. They answer what a new formatter answers each time,
// over clock changes and at the ends of the world's zones; and the calendar, which formats only the times near the asked
// days, lists exactly the entries whose day falls into them.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { dayStart, localToday } from '../src/views/relative.ts'

const h = await securityHarness()
after(() => h.cleanup())
const ZONES = ['UTC', 'Europe/Bratislava', 'America/New_York', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'America/Sao_Paulo']
const fresh = (ms: number, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms))

test('localToday and dayStart: the same as a new formatter, over the clock changes of a year', () => {
  // Zones in turns, so an answer of the zone before would show.
  for (let ms = Date.UTC(2026, 0, 1); ms < Date.UTC(2027, 0, 1); ms += 19 * 3600_000 + 1_234_567) for (const tz of ZONES) assert.equal(localToday(ms, tz), fresh(ms, tz), `${ms} ${tz}`)
  for (const tz of ZONES) for (const day of ['2026-03-08', '2026-03-29', '2026-04-05', '2026-10-04', '2026-10-25', '2026-11-01', '2026-12-31']) {
    const start = Date.parse(dayStart(day, tz))
    assert.equal(fresh(start, tz), day, `${tz} ${day} starts in the day`)
    assert.notEqual(fresh(start - 1, tz), day, `${tz} ${day} starts at its first moment`)
  }
  const now = Date.UTC(2026, 5, 1, 12)
  assert.equal(localToday(now, 'No/Such_Zone'), '2026-06-01', 'an unknown zone: the UTC day, every time')
  assert.equal(localToday(now, 'No/Such_Zone'), '2026-06-01')
  // Far more names than are kept (any upper or lower case is a zone name).
  for (let i = 0; i < 500; i++) { const tz = [...'europe/bratislava'].map((c, k) => ((i >> (k % 9)) & 1 ? c.toUpperCase() : c)).join(''); assert.equal(localToday(now, tz), '2026-06-01') }
})

test('the calendar lists the entries of the asked days, at both ends, in every zone', async () => {
  const { app, call, pid } = h
  const deployed = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'news', type: 'document', options: { dates: { published: 'when' } }, fields: [{ name: 'title', type: 'string' }, { name: 'when', type: 'datetime' }] },
    { name: 'event', type: 'document', options: { dates: { published: 'day' } }, fields: [{ name: 'title', type: 'string' }, { name: 'day', type: 'date' }] },
  ] } } })
  assert.equal(deployed.status, 200, deployed.text)
  // One document every three hours for 12 days around the asked ones (over the change to summer time), and one a day.
  const times = Array.from({ length: 96 }, (_, i) => Date.UTC(2026, 2, 23) + i * 3 * 3600_000)
  const days = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2026, 2, 23 + i)).toISOString().slice(0, 10))
  const w = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [
    ...times.map((t, i) => ({ create: { _id: `n${i}`, _type: 'news', title: `N${i}`, when: new Date(t).toISOString() } })),
    ...days.map((d) => ({ create: { _id: `e-${d}`, _type: 'event', title: d, day: d } })),
    { create: { _id: 'never', _type: 'news', title: 'No date' } },
  ] } })
  assert.equal(w.status, 200, w.text)
  const [from, to] = ['2026-03-27', '2026-03-30']
  for (const tz of ZONES) {
    app.admin.updateProject(pid, { settings: { ...app.admin.project(pid)!.settings, timeZone: tz } as never })
    const r = await call('GET', `/p/${pid}/v1/calendar/production?from=${from}&to=${to}`)
    assert.equal(r.status, 200, r.text)
    const got = r.json.entries.map((e: any) => [e.documentId, e.date]).sort()
    const want = [...times.map((t, i) => [`n${i}`, fresh(t, tz)]), ...days.map((d) => [`e-${d}`, d])].filter(([, d]) => d >= from && d <= to).sort()
    assert.ok(want.length >= 35, `${want.length}`)
    assert.deepEqual(got, want, tz)
  }
})
