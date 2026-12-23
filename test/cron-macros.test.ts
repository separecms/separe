// TES-678: one cron parser (src/lib/cron.ts) with the standard meaning of the macros everywhere
// (@daily 00:00).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { parseSchedule } from '../src/dataops/retention.ts'
import { nextScheduleFire, parseCron as automationCron } from '../src/automations/time.ts'

const h = await securityHarness()
test.after(() => h.cleanup())

test('the macros mean the same through both entry points: backup schedules (UTC) and automation schedules (UTC by default)', () => {
  const from = Date.parse('2026-11-06T10:17:30Z') // a Friday
  const want: Record<string, string> = {
    '@hourly': '2026-11-06T11:00:00.000Z', '@daily': '2026-11-07T00:00:00.000Z', '@midnight': '2026-11-07T00:00:00.000Z',
    '@weekly': '2026-11-08T00:00:00.000Z', '@monthly': '2026-12-01T00:00:00.000Z', '@yearly': '2027-01-01T00:00:00.000Z',
  }
  for (const [macro, at] of Object.entries(want)) {
    assert.equal(parseSchedule(macro).next(new Date(from)).toISOString(), at, `backup ${macro}`)
    assert.equal(new Date(nextScheduleFire({ cron: macro }, from)!).toISOString(), at, `automation ${macro}`)
  }
  // An automation keeps its time zone: @daily is local midnight there.
  assert.equal(new Date(nextScheduleFire({ cron: '@daily', timezone: 'Europe/Bratislava' }, from)!).toISOString(), '2026-11-06T23:00:00.000Z')
})

test('one grammar: names, Sunday as 0 or 7, ranges ending at 7; each caller keeps its error', () => {
  const from = new Date('2026-11-06T10:17:30Z') // Friday
  assert.equal(parseSchedule('0 9 * * 7').next(from).toISOString(), '2026-11-08T09:00:00.000Z', '7 is Sunday only')
  assert.equal(parseSchedule('0 9 * * sun').next(from).toISOString(), '2026-11-08T09:00:00.000Z')
  assert.equal(new Date(nextScheduleFire({ cron: '0 9 * * 7' }, from.getTime())!).toISOString(), '2026-11-08T09:00:00.000Z', '7 is Sunday only, not every day')
  assert.deepEqual([...automationCron('0 9 * * 5-7').dow].sort(), [0, 5, 6], '5-7 is Friday to Sunday')
  assert.deepEqual([...automationCron('0 9 * * 7').dow], [0])
  assert.throws(() => parseSchedule('61 * * * *'), (e: any) => e.status === 400 && e.code === 'bad_schedule' && /out of range/.test(e.message))
  assert.throws(() => parseSchedule('daily'), (e: any) => e.code === 'bad_schedule' && /Invalid schedule "daily"/.test(e.message))
  assert.throws(() => parseSchedule('0 0 30 2 *').next(from), (e: any) => e.code === 'bad_schedule' && /never fires/.test(e.message))
  assert.throws(() => automationCron('61 * * * *'), (e: any) => e.status === 422 && e.code === 'invalid_cron' && e.message === 'Invalid cron "61 * * * *": "61" is out of range 0-59')
  assert.throws(() => automationCron('0 9 * * 8'), (e: any) => e.code === 'invalid_cron' && /out of range 0-6/.test(e.message))
  assert.equal(nextScheduleFire({ cron: '0 0 30 2 *' }, from.getTime()), null)
})
