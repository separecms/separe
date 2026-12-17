// TES-819: when digests go out. Two kinds of schedule share these helpers:
//   - the personal daily digest (./personal.ts): one hour of the day in the person's time zone (lastDigestTime,
//     nextDigestTime), DST-safe: days are stepped by the calendar date in the zone, never by 24 hours;
//   - an admin-defined digest (./definition.ts): a preset (daily, weekly, monthly at an hour) or a cron expression in a
//     time zone, with quiet weekdays. At most MAX_RUNS_PER_DAY runs a day: faster than that is an alert, and alerts
//     belong to the notifications module (rules to channels).
import { SepareError } from '../lib/errors.ts'
import { zonedToUtc } from '../lib/time-zone.ts'
import { nextScheduleFire, parseCron, checkZone } from '../automations/time.ts'

const DAY = 864e5

/** Wall-clock date and time of an instant in a zone (`weekday`: 0 is Sunday). */
export function local(t: number, tz: string): { year: number; month: number; day: number; hour: number; minute: number; weekday: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]))
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day), hour: Number(p.hour) % 24, minute: Number(p.minute), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) }
}

/**
 * The instant when it is `hour`:00 on a calendar date in `tz`: the first one when the hour happens twice (the clocks
 * go back: one digest a day), and in a gap (the clocks go forward) the instant zonedToUtc moves it to.
 */
function hourOn(year: number, month: number, day: number, hour: number, tz: string): number {
  const t = zonedToUtc(year, month, day, hour, 0, 0, 0, tz)
  const same = (x: number) => { const l = local(x, tz); return l.year === year && l.month === month && l.day === day && l.hour === hour && l.minute === 0 }
  return Math.min(t, ...[3600e3, 1800e3].map((d) => t - d).filter(same))
}

/**
 * The last time at or before `now` when it was `hour`:00 in `tz`: the personal digest's cut-off. Days are stepped back
 * by the calendar date in the zone, never by 24 hours (a day is 23 or 25 hours long when the clocks change).
 */
export function lastDigestTime(now: number, hour: number, tz: string): number {
  const today = local(now, tz)
  for (const back of [0, 1, 2]) {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day - back))
    const t = hourOn(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, tz)
    if (t <= now) return t
  }
  return now - DAY
}

/** The next personal digest time after `now` (an approval due before it, with a margin, does not wait for it). */
export function nextDigestTime(now: number, hour: number, tz: string): number {
  const today = local(now, tz)
  for (const ahead of [0, 1, 2]) {
    const d = new Date(Date.UTC(today.year, today.month - 1, today.day + ahead))
    const t = hourOn(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), hour, tz)
    if (t > now) return t
  }
  return now + DAY
}

// ------------------------------------------------------------------------------------------------ defined digests

export const SCHEDULE_PRESETS = ['daily', 'weekly', 'monthly', 'custom'] as const
export type SchedulePreset = (typeof SCHEDULE_PRESETS)[number]
/** At most this many runs a day (in the schedule's zone). */
export const MAX_RUNS_PER_DAY = 4
/** The longest period one digest covers. */
export const MAX_PERIOD_MS = 31 * DAY

/** A defined digest's schedule, as stored (./definition.ts checks it). */
export interface DigestSchedule {
  preset: SchedulePreset
  /** daily, weekly, monthly: the hour (0–23) in `timeZone`. */
  hour: number
  /** weekly: the weekday, 0 (Sunday) to 6. */
  weekday: number
  /** monthly: the day of the month, 1 to 28 (every month has it). */
  monthDay: number
  /** custom: a five-field cron expression; for the presets it is built from them. */
  cron: string
  /** An IANA time zone. */
  timeZone: string
  /** Weekdays (0 Sunday … 6 Saturday) with no run: a run that falls on one moves to the next day that is not quiet, and its period with it. */
  quietWeekdays: number[]
  /**
   * Daily, weekly and monthly: a person who set their own time zone (Account › Notifications) gets it at `hour` in
   * their zone, quiet weekdays too (default true; a custom cron always runs in `timeZone`).
   */
  recipientZones?: boolean
}

/** The cron expression of a schedule: the preset's, or the custom one. */
export function scheduleCron(s: Pick<DigestSchedule, 'preset' | 'hour' | 'weekday' | 'monthDay' | 'cron'>): string {
  if (s.preset === 'daily') return `0 ${s.hour} * * *`
  if (s.preset === 'weekly') return `0 ${s.hour} * * ${s.weekday}`
  if (s.preset === 'monthly') return `0 ${s.hour} ${s.monthDay} * *`
  return s.cron
}

/** The next run strictly after `after`, skipping quiet weekdays; null when the cron never fires. */
export function nextRun(s: DigestSchedule, after: number): number | null {
  const cron = scheduleCron(s)
  const quiet = new Set(s.quietWeekdays)
  let t = after
  for (let i = 0; i < 500; i++) {
    const next = nextScheduleFire({ cron, timezone: s.timeZone }, t)
    if (next === null) return null
    if (!quiet.has(local(next, s.timeZone).weekday)) return next
    t = next
  }
  return null
}

/** The next `n` runs after `after` (previews and the upsert dry run). */
export function nextRuns(s: DigestSchedule, after: number, n: number): string[] {
  const out: string[] = []
  let t = after
  for (let i = 0; i < n; i++) {
    const next = nextRun(s, t)
    if (next === null) break
    out.push(new Date(next).toISOString())
    t = next
  }
  return out
}

/**
 * The first digest of a recipient covers the time since the previous scheduled run: a scheduled run (`at` is its own
 * run time) covers one interval, the Monday run of a daily digest quiet at the weekend covers the weekend, and a
 * preview or a send by hand covers what happened since the schedule last fired. At least an hour, at most the period
 * cap; a day when the schedule never fired in that window.
 */
export function lookback(s: DigestSchedule, at: number): number {
  let prev: number | null = null
  for (let t = at - MAX_PERIOD_MS, i = 0; i < 200; i++) {
    const n = nextRun(s, t)
    if (n === null || n >= at) break
    prev = n
    t = n
  }
  return Math.min(MAX_PERIOD_MS, Math.max(3600e3, prev === null ? DAY : at - prev))
}

const scheduleError = (message: string, hint: string, details?: Record<string, unknown>) =>
  new SepareError(400, 'digest_schedule_invalid', message, { ...(details ? { details } : {}), hint })

/**
 * Check a cron expression and zone for a digest: it parses (422 invalid_cron, invalid_timezone) and fires at most
 * MAX_RUNS_PER_DAY times on any day of the next four weeks.
 */
export function checkScheduleCron(cron: string, timeZone: string): void {
  parseCron(cron)
  checkZone(timeZone)
  const perDay = new Map<string, number>()
  let t = Date.now()
  for (let i = 0; i < MAX_RUNS_PER_DAY * 28 + 1; i++) {
    const next = nextScheduleFire({ cron, timezone: timeZone }, t)
    if (next === null || next > Date.now() + 28 * DAY) break
    const l = local(next, timeZone)
    const key = `${l.year}-${l.month}-${l.day}`
    const n = (perDay.get(key) ?? 0) + 1
    if (n > MAX_RUNS_PER_DAY) {
      throw scheduleError(`The schedule "${cron}" runs more than ${MAX_RUNS_PER_DAY} times a day`, `A digest goes out at most ${MAX_RUNS_PER_DAY} times a day (for example "0 8,12,16,20 * * *"). For each change as it happens, use a notification rule (the notifications module)`, { cron, max: MAX_RUNS_PER_DAY })
    }
    perDay.set(key, n)
    t = next
  }
}
