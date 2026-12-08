// TES-281: time for automation triggers and delays, without dependencies: cron in the trigger's time zone (schedule
// trigger; the parser is src/lib/cron.ts), ISO-8601 durations (date.relative offsets, delay steps) and wall-clock
// arithmetic in an IANA zone (src/lib/time-zone.ts).
import { SepareError } from '../lib/errors.ts'
import { isTimeZone, localParts, zonedToUtc } from '../lib/time-zone.ts'
import { CronError, nextCron, parseCron as readCron, type Cron } from '../lib/cron.ts'

export type { Cron }

const MINUTE = 60_000

// ------------------------------------------------------------------ time zones
/** Throws a 422 for unknown IANA zones. */
export function checkZone(tz: string | undefined | null): string {
  const z = tz || 'UTC'
  if (!isTimeZone(z)) throw new SepareError(422, 'invalid_timezone', `Unknown time zone "${z}"`, { hint: 'Use an IANA name such as Europe/Bratislava, America/New_York or UTC' })
  return z
}

// ------------------------------------------------------------------ ISO-8601 durations
export interface Duration { sign: 1 | -1; years: number; months: number; weeks: number; days: number; hours: number; minutes: number; seconds: number }
const DURATION_RE = /^([+-])?P(?:(\d+(?:\.\d+)?)Y)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/

export function parseDuration(s: unknown, field = 'duration'): Duration {
  const m = typeof s === 'string' ? DURATION_RE.exec(s.trim()) : null
  if (!m || s === 'P' || /T$/.test(String(s))) {
    throw new SepareError(422, 'invalid_duration', `${field} must be an ISO-8601 duration such as "P1D", "PT2H" or "-P1D" (before)`, { details: { value: s } })
  }
  const n = (i: number) => (m[i] ? Number(m[i]) : 0)
  return { sign: m[1] === '-' ? -1 : 1, years: n(2), months: n(3), weeks: n(4), days: n(5), hours: n(6), minutes: n(7), seconds: n(8) }
}

/** Approximate length in ms (calendar parts at their usual length); used for limits and fixed delays. */
export function durationMs(d: Duration): number {
  return d.sign * (((d.years * 365 + d.months * 30 + d.weeks * 7 + d.days) * 24 + d.hours) * 3_600_000 + d.minutes * MINUTE + d.seconds * 1000)
}

/**
 * Add a duration to an instant: years, months, weeks and days on the wall clock of `tz` (so "P1D" keeps the local time
 * across a DST change), hours, minutes and seconds as elapsed time.
 */
export function addDuration(t: number, d: Duration, tz = 'UTC'): number {
  let out = t
  if (d.years || d.months || d.weeks || d.days) {
    const p = localParts(t, tz)
    const ms = t - Math.floor(t / 1000) * 1000
    const months = d.sign * (d.years * 12 + d.months)
    const y = p.year + Math.floor((p.month - 1 + months) / 12)
    const mo = ((p.month - 1 + months) % 12 + 12) % 12 + 1
    const lastDay = new Date(Date.UTC(y, mo, 0)).getUTCDate()
    const day = Math.min(p.day, lastDay) // Jan 31 + P1M = Feb 28/29
    const base = Date.UTC(y, mo - 1, day) + d.sign * (d.weeks * 7 + d.days) * 864e5
    const b = new Date(base)
    out = zonedToUtc(b.getUTCFullYear(), b.getUTCMonth() + 1, b.getUTCDate(), p.hour, p.minute, p.second, ms, tz)
  }
  return out + d.sign * ((d.hours * 60 + d.minutes) * MINUTE + d.seconds * 1000)
}

/** A date or date-time value as an instant: "2026-12-01" is local midnight in `tz`. Null when it is not a date. */
export function dateValue(v: unknown, tz = 'UTC'): number | null {
  if (typeof v !== 'string' || !v) return null
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  if (d) return zonedToUtc(Number(d[1]), Number(d[2]), Number(d[3]), 0, 0, 0, 0, tz)
  const t = Date.parse(v)
  return Number.isFinite(t) ? t : null
}

// ------------------------------------------------------------------ cron (src/lib/cron.ts; the macros mean standard cron)
const cronError = (source: string, why: string) => new SepareError(422, 'invalid_cron', `Invalid cron "${source}": ${why}`, {
  hint: 'Five fields: minute hour day-of-month month day-of-week, e.g. "0 7 * * 1" (Mondays 07:00) or "*/15 9-17 * * mon-fri"; macros @hourly @daily @weekly @monthly',
})

/** A schedule trigger's cron; 422 invalid_cron when it cannot be read. */
export function parseCron(source: string): Cron {
  try { return readCron(source) } catch (e) {
    if (e instanceof CronError) throw cronError(String(source ?? '').trim(), e.why)
    throw e
  }
}

/** Next fire time of a schedule trigger after `after`: cron in a zone, or every N minutes (aligned to the epoch). */
export function nextScheduleFire(trigger: { cron?: string; everyMinutes?: number; timezone?: string }, after: number): number | null {
  if (trigger.cron) return nextCron(parseCron(trigger.cron), after, checkZone(trigger.timezone))
  const n = Number(trigger.everyMinutes)
  if (!Number.isFinite(n) || n < 1) throw new SepareError(422, 'invalid_schedule', 'A schedule trigger needs cron or everyMinutes (at least 1)', { hint: '{ "type": "schedule", "cron": "0 7 * * 1", "timezone": "Europe/Bratislava" } or { "everyMinutes": 15 }' })
  const step = Math.round(n) * MINUTE
  return (Math.floor(after / step) + 1) * step
}
