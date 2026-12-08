// The one cron parser (TES-678): schedule triggers of automations (src/automations/time.ts, in the trigger's time zone)
// and project backup schedules (src/dataops/retention.ts, in UTC). Each caller turns a CronError into its own error.
//
//   minute hour day-of-month month day-of-week    *, lists (1,2), ranges (1-5), steps (*\/15, 0-30/5, 5/10),
//                                                 month names jan–dec, day names sun–sat; day 0 and 7 are Sunday
//   @hourly 0 * * * *   @daily, @midnight 0 0 * * *   @weekly 0 0 * * 0   @monthly 0 0 1 * *   @yearly, @annually 0 0 1 1 *
//
// When both day fields are restricted, a day matches either (standard cron).
import { localParts, zonedToUtc } from './time-zone.ts'

const MINUTE = 60_000

export interface Cron { minute: Set<number>; hour: Set<number>; dom: Set<number>; month: Set<number>; dow: Set<number>; domAny: boolean; dowAny: boolean; source: string }

/** A cron expression that cannot be read; `why` says what is wrong. */
export class CronError extends Error {
  why: string
  constructor(why: string) { super(why); this.why = why }
}

export const CRON_MACROS: Readonly<Record<string, string>> = {
  '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *',
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

function field(part: string, min: number, max: number, names?: string[]): Set<number> {
  const out = new Set<number>()
  const days = names === DAYS
  const value = (s: string): number => {
    const i = names?.indexOf(s.toLowerCase()) ?? -1
    if (i >= 0) return i + (names === MONTHS ? 1 : 0)
    if (!/^\d+$/.test(s)) throw new CronError(`"${s}" is not a number`)
    return Number(s)
  }
  for (const item of part.split(',')) {
    const [range, stepStr] = item.split('/')
    const step = stepStr === undefined ? 1 : Number(stepStr)
    if (!Number.isInteger(step) || step < 1) throw new CronError(`bad step in "${item}"`)
    let lo: number, hi: number
    if (range === '*') { lo = min; hi = max }
    else if (range.includes('-')) { const [a, b] = range.split('-'); lo = value(a); hi = value(b) }
    else { lo = value(range); hi = stepStr === undefined ? lo : max }
    // Day of week: 7 is Sunday too, alone (7) or at the end of a range (5-7).
    if (lo < min || hi > max + (days ? 1 : 0) || lo > hi) throw new CronError(`"${item}" is out of range ${min}-${max}`)
    for (let v = lo; v <= hi; v += step) out.add(days && v === 7 ? 0 : v)
  }
  return out
}

/** Read a cron expression or macro (case-insensitive macros and names). Throws CronError. */
export function parseCron(source: string): Cron {
  const src = String(source ?? '').trim()
  const expanded = CRON_MACROS[src.toLowerCase()] ?? src
  const parts = expanded.split(/\s+/)
  if (parts.length !== 5) throw new CronError(`expected 5 fields, got ${parts.length}`)
  return {
    minute: field(parts[0], 0, 59), hour: field(parts[1], 0, 23), dom: field(parts[2], 1, 31),
    month: field(parts[3], 1, 12, MONTHS), dow: field(parts[4], 0, 6, DAYS),
    domAny: parts[2] === '*', dowAny: parts[4] === '*', source: src,
  }
}

/** The 5-field form of an expression (a macro expanded), as written otherwise. */
export const expandCron = (source: string): string => { const src = String(source ?? '').trim(); return CRON_MACROS[src.toLowerCase()] ?? src }

/** The first fire time strictly after `after` (ms) on the wall clock of `tz`, or null when it never matches (30 February). */
export function nextCron(c: Cron, after: number, tz = 'UTC'): number | null {
  let t = Math.floor(after / MINUTE) * MINUTE + MINUTE
  for (let i = 0; i < 200_000; i++) {
    const p = localParts(t, tz)
    const dayOk = c.domAny && c.dowAny ? true : c.domAny ? c.dow.has(p.dow) : c.dowAny ? c.dom.has(p.day) : c.dom.has(p.day) || c.dow.has(p.dow)
    // TES-612: on to the next local midnight by the calendar date, not by elapsed time: a day is 23 or 25 hours long
    // when the clocks change, and counting minutes would land at 01:00 and miss matches in hour 0.
    if (!c.month.has(p.month) || !dayOk) { t = Math.max(zonedToUtc(p.year, p.month, p.day + 1, 0, 0, 0, 0, tz), t + MINUTE); continue }
    if (!c.hour.has(p.hour)) { t += (60 - p.minute) * MINUTE; continue }
    if (!c.minute.has(p.minute)) { t += MINUTE; continue }
    return t
  }
  return null
}
