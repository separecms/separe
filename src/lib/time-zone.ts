// Wall-clock time in an IANA time zone, without dependencies (automation schedules and delays, note reminders, the
// email digest, cron in src/lib/cron.ts).

/**
 * An ISO time as server text reads it, to the minute: "2026-12-17 12:02 UTC" (emails and the CLI). Text the Studio
 * shows carries no time of its own (TES-821): the time is data, and the Studio formats it in the reader's zone.
 */
export const utcMinute = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`
/** The same to the second: "2026-12-17 12:02:09 UTC" (an email's Details block, TES-750). */
export const utcSecond = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`
/** An instant as wall-clock text in a zone, to the second: "2026-12-17 13:02:09" (with localParts). */
export function zonedSecond(t: number, tz: string): string {
  const p = localParts(t, tz)
  const two = (n: number) => String(n).padStart(2, '0')
  return `${p.year}-${two(p.month)}-${two(p.day)} ${two(p.hour)}:${two(p.minute)}:${two(p.second)}`
}

/**
 * TES-821: the locale of the dates on a page the server renders for a browser (the preview page), picked as the Studio
 * picks it (admin/src/lib/time.ts): English words, with the order of day and month and the 12- or 24-hour clock of the
 * browser's first Accept-Language. An English language keeps its own locale; any other gets en-GB with a 24-hour
 * clock, en-US with a 12-hour one.
 */
export function dateLocaleOf(acceptLanguage: string | null | undefined): string {
  const first = (acceptLanguage ?? '').split(',')[0]?.split(';')[0]?.trim()
  if (!first || first === '*') return 'en-US'
  try {
    if (/^en(?:-|$)/i.test(first)) return Intl.DateTimeFormat.supportedLocalesOf([first])[0] ?? 'en-US'
    const cycle = new Intl.DateTimeFormat(first, { hour: 'numeric' }).resolvedOptions().hourCycle
    return cycle === 'h11' || cycle === 'h12' ? 'en-US' : 'en-GB'
  } catch { return 'en-US' }
}

/**
 * A moment for a reader, as the Studio writes it: "Dec 8, 2026, 9:05 AM CET" (`time`, in `timeZone` with its short
 * name) or the day "Dec 8, 2026" (a calendar day, never shifted by a zone). The ISO text when it is not a date.
 */
export function readerDate(iso: string, o: { locale: string; timeZone: string; time: boolean }): string {
  const t = Date.parse(o.time ? iso : `${iso.slice(0, 10)}T12:00:00Z`)
  if (!Number.isFinite(t)) return iso
  try {
    if (!o.time) return new Intl.DateTimeFormat(o.locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(t)
    const zone = o.timeZone === 'UTC' ? 'UTC' : new Intl.DateTimeFormat(o.locale, { timeZone: o.timeZone, timeZoneName: 'short' }).formatToParts(t).find((p) => p.type === 'timeZoneName')?.value ?? o.timeZone
    return `${new Intl.DateTimeFormat(o.locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: o.timeZone }).format(t)} ${zone}`
  } catch { return iso }
}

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
