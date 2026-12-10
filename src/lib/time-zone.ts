// Wall-clock time in an IANA time zone, without dependencies (automation schedules and delays, note reminders, the
// email digest, cron in src/lib/cron.ts).

/** An ISO time as server text reads it, to the minute: "2026-12-17 12:02 UTC" (emails, activity sentences, warnings). */
export const utcMinute = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`

const FORMATS = new Map<string, Intl.DateTimeFormat>()
function format(tz: string): Intl.DateTimeFormat {
  let f = FORMATS.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' })
    if (FORMATS.size > 200) FORMATS.clear()
    FORMATS.set(tz, f)
  }
  return f
}

/** Is `tz` a time zone this runtime knows? */
export function isTimeZone(tz: string): boolean {
  try { format(tz); return true } catch { return false }
}

const DOW: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
export interface LocalParts { year: number; month: number; day: number; hour: number; minute: number; second: number; dow: number }

/** Wall-clock parts of an instant in a zone (month 1–12, dow 0 = Sunday). */
export function localParts(t: number, tz: string): LocalParts {
  if (tz === 'UTC') {
    const d = new Date(t)
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(), dow: d.getUTCDay() }
  }
  const out: Record<string, string> = {}
  for (const p of format(tz).formatToParts(new Date(t))) out[p.type] = p.value
  return { year: Number(out.year), month: Number(out.month), day: Number(out.day), hour: Number(out.hour) % 24, minute: Number(out.minute), second: Number(out.second), dow: DOW[out.weekday] ?? 0 }
}

/** Offset of the zone from UTC at instant t, in ms. */
function offsetAt(t: number, tz: string): number {
  const p = localParts(t, tz)
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000
}

/** The instant of a wall-clock time in a zone (the earlier one when it occurs twice; shifted forward in a gap). */
export function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, second: number, ms: number, tz: string): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second, ms)
  let t = guess - offsetAt(guess, tz)
  const o2 = offsetAt(t, tz)
  t = guess - o2
  return t
}
