// TES-821: dates and times one way. Every date and time the Studio shows goes through admin/src/lib/time.ts, whose
// locale follows the browser (TES-748): the order of day and month and the 12- or 24-hour clock. These tests run its
// helpers in both clocks, the parsers of the one DateTimeInput, the time-zone arithmetic, the server's preview page
// dates, and a guard that no other Studio file formats a date on its own.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  dateLocale, dateOnly, dateRange, dayIn, dayTime, firstDayOfWeek, formatDate, formatTimeOfDay, fullDate, longDay, monthYear, parseDay,
  parseTime, shortDate, timeOnly, wallClock, zoneName, zoneOffset, zonedToUtc,
} from '../admin/src/lib/time.ts'
import { dateLocaleOf, readerDate } from '../src/lib/time-zone.ts'

const AT = '2026-12-08T09:05:03Z'
// ICU writes narrow and thin spaces ("9:05\u202fAM", "Dec 1\u2009–\u20098"); compare the text as people read it.
const plain = (s: string) => s.replace(/[\u2009\u202f\u00a0]/g, ' ')
const equal = (actual: string, expected: string, msg = `${JSON.stringify(plain(actual))} should be ${JSON.stringify(expected)}`) => assert.equal(plain(actual), expected, msg)
const utc = { timeZone: 'UTC' }

test('the locale follows the browser: English keeps its own, others by their clock', () => {
  assert.equal(dateLocale('en-US'), 'en-US')
  assert.equal(dateLocale('en-GB'), 'en-GB')
  assert.equal(dateLocale('sk-SK'), 'en-GB') // a 24-hour clock: day first
  assert.equal(dateLocale('de'), 'en-GB')
  assert.equal(dateLocale(undefined), 'en-US')
  assert.equal(dateLocale('not a locale!'), 'en-US')
})

test('one format per kind, in a 12-hour and a 24-hour browser', () => {
  const us = 'en-US', gb = 'en-GB'
  equal(fullDate(AT, utc, us), 'Dec 8, 2026, 9:05 AM')
  equal(fullDate(AT, utc, gb), '8 Dec 2026, 09:05')
  equal(fullDate(AT, { ...utc, seconds: true }, gb), '8 Dec 2026, 09:05:03')
  equal(dateOnly(AT, utc, us), 'Dec 8, 2026')
  equal(dateOnly(AT, utc, gb), '8 Dec 2026')
  equal(timeOnly(AT, utc, us), '9:05 AM')
  equal(timeOnly(AT, utc, gb), '09:05')
  equal(monthYear(AT, false, utc, us), 'December 2026')
  equal(longDay('2026-12-08', {}, gb), 'Tuesday, 8 December 2026')
  // Spelled-out hours follow the clock as the time style does: no "09:05 AM", no "9:05" in a 24-hour browser.
  equal(formatDate(AT, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', ...utc }, us), 'Dec 8, 9:05 AM')
  equal(formatDate(AT, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...utc }, gb), '8 Dec, 09:05')
  equal(formatDate(null), '')
  equal(formatDate('not a date'), '')
})

test('a calendar day is the same day in every zone', () => {
  for (const timeZone of ['Pacific/Kiritimati', 'America/Adak', 'UTC']) {
    equal(dateOnly('2026-12-08', { timeZone }, 'en-US'), 'Dec 8, 2026')
    equal(fullDate('2026-12-08', { timeZone }, 'en-US'), 'Dec 8, 2026', 'a day has no time')
  }
})

test('short dates add the year only in another year, and the time when asked', () => {
  const year = new Date().getFullYear()
  equal(shortDate(`${year}-03-04`, {}, 'en-US'), 'Mar 4')
  equal(shortDate(`${year - 1}-03-04`, {}, 'en-GB'), `4 Mar ${year - 1}`)
  equal(shortDate(`${year}-03-04T15:30:00Z`, { time: true, ...utc }, 'en-US'), 'Mar 4, 3:30 PM')
  equal(shortDate(`${year}-03-04`, { time: true }, 'en-US'), 'Mar 4', 'a day has no time')
  equal(dayTime(new Date().toISOString()), timeOnly(new Date().toISOString()), 'today: the time alone')
})

test('ranges', () => {
  equal(dateRange('2026-12-01', '2026-12-08', {}, 'en-US'), 'Dec 1 – 8, 2026')
  equal(dateRange('2026-12-01', '2026-12-08', {}, 'en-GB'), '1–8 Dec 2026')
  equal(dateRange('2026-12-01T09:00:00Z', '2026-12-01T17:00:00Z', { time: true, ...utc }, 'en-GB'), '1 Dec 2026, 09:00–17:00')
  equal(dateRange('2026-12-01', null, {}, 'en-US'), 'From Dec 1, 2026')
  equal(dateRange(null, '2026-12-08', {}, 'en-US'), 'Until Dec 8, 2026')
  equal(dateRange(null, null), '')
})

test('typed dates and times (the DateTimeInput)', () => {
  for (const s of ['2026-12-08', '2026-12-8', 'Dec 8, 2026', 'December 8 2026', '8 Dec 2026', '8. december 2026', '8th Dec 2026']) assert.equal(parseDay(s, 'en-GB'), '2026-12-08', s)
  assert.equal(parseDay('12/8/2026', 'en-US'), '2026-12-08')
  assert.equal(parseDay('8/12/2026', 'en-GB'), '2026-12-08')
  assert.equal(parseDay('8.12.2026', 'en-US'), '2026-12-08', 'dots are day first')
  for (const s of ['2026-02-30', '13/13/2026', 'Smarch 3 2026', '', '2026']) assert.equal(parseDay(s, 'en-US'), null, s)
  assert.equal(parseTime('9:05'), '09:05')
  assert.equal(parseTime('0930'), '09:30')
  assert.equal(parseTime('21'), '21:00')
  assert.equal(parseTime('9:05 pm'), '21:05')
  assert.equal(parseTime('9.05PM'), '21:05')
  assert.equal(parseTime('12am'), '00:00')
  assert.equal(parseTime('12:30 p.m.'), '12:30')
  assert.equal(parseTime('18:45:10', true), '18:45:10')
  assert.equal(parseTime('18:45', true), '18:45:00')
  for (const s of ['25:00', '9:60', '13 pm', 'noon', '']) assert.equal(parseTime(s), null, s)
  equal(formatTimeOfDay('14:30', 'en-US'), '2:30 PM')
  equal(formatTimeOfDay('14:30', 'en-GB'), '14:30')
  equal(formatTimeOfDay('14:30:15', 'en-GB'), '14:30:15')
  equal(formatTimeOfDay('nope'), '')
})

test('time zones: offsets, wall-clock time, days and short names', () => {
  assert.equal(zoneOffset(Date.parse('2026-12-08T12:00:00Z'), 'Europe/Berlin'), 60)
  assert.equal(zoneOffset(Date.parse('2026-07-08T12:00:00Z'), 'Europe/Berlin'), 120)
  assert.equal(zoneOffset(Date.now(), 'Not/A_Zone'), 0)
  assert.equal(wallClock('2026-12-08T09:05:00Z', 'Europe/Berlin'), '2026-12-08T10:05')
  assert.equal(new Date(zonedToUtc('2026-12-08T10:05', 'Europe/Berlin')).toISOString(), '2026-12-08T09:05:00.000Z')
  assert.equal(new Date(zonedToUtc('2026-03-29T03:30', 'Europe/Berlin')).toISOString(), '2026-03-29T01:30:00.000Z', 'after the DST switch')
  assert.ok(Number.isNaN(zonedToUtc('yesterday', 'UTC')))
  assert.equal(dayIn('Pacific/Auckland', '2026-12-08T13:00:00Z'), '2026-12-09')
  equal(zoneName('UTC'), 'UTC')
  equal(zoneName('Europe/Berlin', '2026-12-08T12:00:00Z', 'en-GB'), 'CET')
  assert.equal(firstDayOfWeek('en-US'), 0)
  assert.equal(firstDayOfWeek('en-GB'), 1)
})

test('the preview page writes dates as the Studio does, in the reader\'s order (server)', () => {
  assert.equal(dateLocaleOf('en-GB,en;q=0.9'), 'en-GB')
  assert.equal(dateLocaleOf('sk-SK,sk;q=0.9,en;q=0.8'), 'en-GB')
  assert.equal(dateLocaleOf(undefined), 'en-US')
  equal(readerDate('2026-11-01T09:00:00Z', { locale: 'en-GB', timeZone: 'Europe/Berlin', time: true }), '1 Nov 2026, 10:00 CET')
  equal(readerDate('2026-11-01T09:00:00Z', { locale: 'en-US', timeZone: 'UTC', time: true }), 'Nov 1, 2026, 9:00 AM UTC')
  equal(readerDate('2027-01-15', { locale: 'en-US', timeZone: 'Pacific/Kiritimati', time: false }), 'Jan 15, 2027')
  equal(readerDate('soon', { locale: 'en-US', timeZone: 'UTC', time: true }), 'soon')
})

// ------------------------------------------------------------------------------------------------ the guard
const ROOT = new URL('../admin/src/', import.meta.url).pathname
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [] })
/** Patterns that format a date outside lib/time.ts. Numbers keep toLocaleString; a Date never does. */
const FORBIDDEN: [RegExp, string][] = [
  [/toLocaleDateString\(/, 'toLocaleDateString'],
  [/toLocaleTimeString\(/, 'toLocaleTimeString'],
  [/\bnew Intl\.DateTimeFormat\(|\bIntl\.DateTimeFormat\(\)/, 'Intl.DateTimeFormat'],
  [/\bDATE_LOCALE\b/, 'DATE_LOCALE'],
  [/Date\([^)]*\)\.toLocaleString\(/, 'a Date\'s toLocaleString'],
  [/toLocaleString\((?:'default'|undefined|DATE_LOCALE)?,?\s*\{[^}]*\b(?:month|weekday|hour|dateStyle|timeStyle)\b/, 'toLocaleString with date options'],
  [/type=["'](?:date|time|datetime-local)["']/, 'a native date or time input'],
]
test('no Studio file formats a date or uses a native date input on its own (use lib/time.ts and DateTimeInput)', () => {
  const bad: string[] = []
  for (const f of files(ROOT)) {
    const rel = relative(ROOT, f)
    if (rel === 'lib/time.ts') continue
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return
      for (const [re, what] of FORBIDDEN) if (re.test(line)) bad.push(`${rel}:${i + 1} ${what}`)
    })
  }
  assert.deepEqual(bad, [])
})
