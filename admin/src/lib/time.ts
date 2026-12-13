/**
 * TES-748, TES-821: every date and time the Studio shows goes through this file, so one screen never shows the same
 * moment in two formats. The words stay English, but the order of day and month and the 12- or 24-hour clock follow
 * the browser, as its own controls do. An English browser keeps its own locale (en-US, en-GB, en-AU…); any other gets
 * British English (day first) when it uses a 24-hour clock, US English when it uses a 12-hour one.
 *
 * A value is an ISO string, epoch milliseconds or a Date. A bare calendar day ("2026-12-08") is a day, not an instant:
 * it is shown as that day in every time zone. Times show in the browser's zone unless a caller passes `timeZone`; a
 * zone is named (zoneName, the short name the browser uses) only where it differs from the browser's.
 *
 * Also here: the time-zone arithmetic the Studio needs (the browser's zone, offsets, wall-clock time in a zone), so no
 * screen builds its own Intl.DateTimeFormat. test/studio-time.test.ts runs this file under Node and checks that no
 * other Studio file formats a date on its own.
 */
export const DATE_LOCALE = dateLocale(typeof navigator === 'undefined' ? undefined : navigator.language)
export function dateLocale(browser: string | undefined): string {
  if (!browser) return 'en-US'
  try {
    if (/^en(?:-|$)/i.test(browser)) return Intl.DateTimeFormat.supportedLocalesOf([browser])[0] ?? 'en-US'
    const cycle = new Intl.DateTimeFormat(browser, { hour: 'numeric' }).resolvedOptions().hourCycle
    return cycle === 'h11' || cycle === 'h12' ? 'en-US' : 'en-GB'
  } catch { return 'en-US' }
}

export type When = string | number | Date | null | undefined
export interface ZoneOption { /** An IANA zone; the browser's by default. Ignored for a calendar day. */ timeZone?: string }
export interface TimeOptions extends ZoneOption { /** Show seconds too. */ seconds?: boolean }

const DAY = /^\d{4}-\d{2}-\d{2}$/
/** The instant of a value (a calendar day at its noon in UTC); null when there is none or it is invalid. */
function instant(v: When): Date | null {
  if (v === null || v === undefined || v === '') return null
  const d = typeof v === 'string' && DAY.test(v) ? new Date(`${v}T12:00:00Z`) : v instanceof Date ? v : new Date(v)
  return Number.isNaN(d.getTime()) ? null : d
}
const isDay = (v: When) => typeof v === 'string' && DAY.test(v)

/** Formatters are built once per locale, zone and options. */
const CACHE = new Map<string, Intl.DateTimeFormat>()
function formatter(locale: string, o: Intl.DateTimeFormatOptions, strict = false): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(o)}`
  let f = CACHE.get(key)
  if (!f) {
    // An unknown zone falls back to the browser's for display; `strict` (arithmetic) throws instead.
    try { f = new Intl.DateTimeFormat(locale, o) } catch (e) { if (strict) throw e; f = new Intl.DateTimeFormat(locale, { ...o, timeZone: undefined }) }
    if (CACHE.size > 500) CACHE.clear()
    CACHE.set(key, f)
  }
  return f
}
const hour12 = (locale: string) => { const c = formatter(locale, { hour: 'numeric' }).resolvedOptions().hourCycle; return c === 'h11' || c === 'h12' }
/** The hour as the locale's own time style writes it ("9:05 AM", "09:05"), for formats spelled out field by field. */
const hourStyle = (locale: string): 'numeric' | '2-digit' => (hour12(locale) ? 'numeric' : '2-digit')

/**
 * The one formatter: a value with Intl options, in the Studio's locale (`locale` only for tests). A calendar day is
 * formatted in UTC so it never moves to the day before or after. '' for no value or an invalid one.
 */
export function formatDate(v: When, o: Intl.DateTimeFormatOptions = {}, locale = DATE_LOCALE): string {
  const d = instant(v)
  if (!d) return ''
  const opts: Intl.DateTimeFormatOptions = { ...o }
  if (isDay(v)) opts.timeZone = 'UTC'
  if (opts.hour === 'numeric' || opts.hour === '2-digit') opts.hour = hourStyle(locale)
  return formatter(locale, opts).format(d)
}

/** "Dec 8, 2026, 9:05 AM" / "8 Dec 2026, 09:05": a moment in full. A calendar day shows as a date. */
export const fullDate = (v: When, o: TimeOptions = {}, locale = DATE_LOCALE): string =>
  isDay(v) ? dateOnly(v, o, locale) : formatDate(v, { dateStyle: 'medium', timeStyle: o.seconds ? 'medium' : 'short', timeZone: o.timeZone }, locale)
/** "Dec 8, 2026" / "8 Dec 2026". */
export const dateOnly = (v: When, o: ZoneOption = {}, locale = DATE_LOCALE): string => formatDate(v, { dateStyle: 'medium', timeZone: o.timeZone }, locale)
/** "9:05 AM" / "09:05" (with seconds: "9:05:00 AM" / "09:05:00"). */
export const timeOnly = (v: When, o: TimeOptions = {}, locale = DATE_LOCALE): string => formatDate(v, { timeStyle: o.seconds ? 'medium' : 'short', timeZone: o.timeZone }, locale)
/**
 * "Dec 8" / "8 Dec", with the year when it is not this year ("Dec 8, 2025"), and with `time` the time too
 * ("Dec 8, 9:05 AM"). For rows and cards where a full date is too long.
 */
export function shortDate(v: When, o: TimeOptions & { time?: boolean; year?: boolean } = {}, locale = DATE_LOCALE): string {
  const d = instant(v)
  if (!d) return ''
  const thisYear = d.getFullYear() === new Date().getFullYear()
  const time = o.time && !isDay(v)
  return formatDate(v, { month: 'short', day: 'numeric', ...(o.year || !thisYear ? { year: 'numeric' } : {}), ...(time ? { hour: 'numeric', minute: '2-digit', ...(o.seconds ? { second: '2-digit' } : {}) } : {}), timeZone: o.timeZone }, locale)
}
/** The time alone when the moment is today, else the short date with the time: "9:05 AM", "Dec 8, 9:05 AM". */
export function dayTime(v: When, o: ZoneOption = {}, locale = DATE_LOCALE): string {
  const d = instant(v)
  if (!d) return ''
  const zone = o.timeZone ?? browserZone()
  return dayIn(zone, d) === dayIn(zone) ? timeOnly(d, o, locale) : shortDate(d, { ...o, time: true }, locale)
}
/** "December 2026" (or "Dec 2026" with `short`). */
export const monthYear = (v: When, short = false, o: ZoneOption = {}, locale = DATE_LOCALE): string => formatDate(v, { month: short ? 'short' : 'long', year: 'numeric', timeZone: o.timeZone }, locale)
/** "Monday, December 8, 2026" / "Monday 8 December 2026": a day in full (headings). */
export const longDay = (v: When, o: ZoneOption = {}, locale = DATE_LOCALE): string => formatDate(v, { dateStyle: 'full', timeZone: o.timeZone }, locale)

/**
 * A range: "Dec 1 – 8, 2026" / "1–8 Dec 2026", with `time` "Dec 1, 2026, 9:00 AM – 5:00 PM". One side alone reads
 * "From Dec 1, 2026" or "Until Dec 8, 2026"; neither is ''.
 */
export function dateRange(from: When, to: When, o: ZoneOption & { time?: boolean } = {}, locale = DATE_LOCALE): string {
  const a = instant(from), b = instant(to)
  const days = (!a || isDay(from)) && (!b || isDay(to))
  const opts: Intl.DateTimeFormatOptions = o.time && !days ? { dateStyle: 'medium', timeStyle: 'short', timeZone: o.timeZone } : { dateStyle: 'medium', timeZone: days ? 'UTC' : o.timeZone }
  const one = (d: Date) => formatter(locale, opts).format(d)
  if (a && b) {
    if (b.getTime() < a.getTime()) return `${one(a)} – ${one(b)}`
    try { return formatter(locale, opts).formatRange(a, b) } catch { return `${one(a)} – ${one(b)}` }
  }
  if (a) return `From ${one(a)}`
  if (b) return `Until ${one(b)}`
  return ''
}

// ------------------------------------------------------------------------------------------------ relative
const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31536e6], ['month', 2592e6], ['week', 6048e5], ['day', 864e5], ['hour', 36e5], ['minute', 6e4], ['second', 1e3]]
export function ago(iso?: string | null): string {
  if (!iso) return ''
  const diff = new Date(iso).getTime() - Date.now()
  if (Math.abs(diff) < 5e3) return 'just now'
  for (const [unit, ms] of UNITS) if (Math.abs(diff) >= ms || unit === 'second') return rtf.format(Math.round(diff / ms), unit)
  return ''
}
/** "in 25 s", "in 4 min": when something waiting happens (C4: a debounced webhook delivery). */
export function inTime(iso: string): string {
  const s = Math.max(1, Math.round((Date.parse(iso) - Date.now()) / 1000))
  return s < 90 ? `in ${s} s` : `in ${Math.round(s / 60)} min`
}

// ------------------------------------------------------------------------------------------------ time zones
/** The browser's IANA zone ("Europe/Berlin"); UTC when the engine does not say. */
export function browserZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' }
}
/** Is `tz` a zone this browser knows? */
export function validZone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true } catch { return false }
}
/** Every zone the browser knows, UTC first. */
export function allZones(): string[] {
  try { return ['UTC', ...(Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone').filter((z) => z !== 'UTC')] } catch { return ['UTC', browserZone()] }
}
/** The short name of a zone at a moment, as the browser writes it: "CET", "GMT+1", "EST", "UTC". */
export function zoneName(tz = browserZone(), at: When = new Date(), locale = DATE_LOCALE): string {
  if (tz === 'UTC') return 'UTC'
  try { return formatter(locale, { timeZone: tz, timeZoneName: 'short' }, true).formatToParts(instant(at) ?? new Date()).find((p) => p.type === 'timeZoneName')?.value ?? tz } catch { return tz }
}
/** A zone's offset from UTC at an instant, in minutes (east positive); 0 for an unknown zone. */
export function zoneOffset(ms: number, tz: string): number {
  if (tz === 'UTC') return 0
  try {
    const p = Object.fromEntries(formatter('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }, true)
      .formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
    const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second))
    return Math.round((local - Math.floor(ms / 1000) * 1000) / 60_000)
  } catch { return 0 }
}
/** The wall-clock time of an instant in a zone: "2026-12-08T10:05" (minutes; date and time inputs take it apart). */
export const wallClock = (v: When, tz = browserZone()): string => {
  const d = instant(v) ?? new Date()
  return new Date(d.getTime() + zoneOffset(d.getTime(), tz) * 60_000).toISOString().slice(0, 16)
}
/** The calendar day of an instant in a zone (today by default): "2026-12-08". */
export const dayIn = (tz = browserZone(), at: When = new Date()): string => wallClock(at, tz).slice(0, 10)
/** A wall-clock time ("2026-12-08T10:05", or a day "2026-12-08" for its midnight) in a zone → epoch ms; NaN when invalid. */
export function zonedToUtc(local: string, tz = browserZone()): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(local)
  if (!m) return NaN
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0))
  const first = naive - zoneOffset(naive, tz) * 60_000
  return naive - zoneOffset(first, tz) * 60_000 // the second pass settles DST transitions
}

// ------------------------------------------------------------------------------------------------ typed values
const pad = (n: number) => String(n).padStart(2, '0')
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const validDay = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate() && y >= 1000 && y <= 9999
const ymd = (y: number, m: number, d: number) => (validDay(y, m, d) ? `${y}-${pad(m)}-${pad(d)}` : null)
/**
 * A day as a person types it → "YYYY-MM-DD", or null: ISO ("2026-12-08"), a month name in either order ("Dec 8, 2026",
 * "8 December 2026") or numbers in the locale's order ("12/8/2026" in en-US, "8/12/2026" or "8.12.2026" day first).
 */
export function parseDay(text: string, locale = DATE_LOCALE): string | null {
  const s = text.trim().toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ')
  if (!s) return null
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s)
  if (m) return ymd(+m[1], +m[2], +m[3])
  const month = (w: string) => { const i = MONTHS.indexOf(w.slice(0, 3)); return i < 0 ? 0 : i + 1 }
  m = /^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)? (\d{4})$/.exec(s)
  if (m && month(m[1])) return ymd(+m[3], month(m[1]), +m[2])
  m = /^(\d{1,2})(?:st|nd|rd|th)?\.? ([a-z]+)\.? (\d{4})$/.exec(s)
  if (m && month(m[2])) return ymd(+m[3], month(m[2]), +m[1])
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s)
  if (m) {
    const dayFirst = s.includes('.') || formatter(locale, { day: 'numeric', month: 'numeric' }).formatToParts(new Date(Date.UTC(2026, 11, 8))).findIndex((p) => p.type === 'day') === 0
    return dayFirst ? ymd(+m[3], +m[2], +m[1]) : ymd(+m[3], +m[1], +m[2])
  }
  return null
}
/**
 * A time of day as a person types it → "HH:mm" (or "HH:mm:ss" with `seconds`), or null: "14:30", "9:05", "0930",
 * "9", "9:05 pm", "9.05pm", "12am".
 */
export function parseTime(text: string, seconds = false): string | null {
  const s = text.trim().toLowerCase().replace(/\s+/g, '')
  const m = /^(\d{1,2})(?:[:.]?(\d{2}))?(?:[:.](\d{2}))?([ap])?\.?m?\.?$/.exec(s)
  if (!m) return null
  let h = +m[1]
  const min = +(m[2] ?? 0), sec = +(m[3] ?? 0)
  if (m[4]) { if (h < 1 || h > 12) return null; h = (h % 12) + (m[4] === 'p' ? 12 : 0) }
  if (h > 23 || min > 59 || sec > 59) return null
  return `${pad(h)}:${pad(min)}${seconds ? `:${pad(sec)}` : ''}`
}
/** A time of day ("14:30" or "14:30:15") as the locale writes it: "2:30 PM" / "14:30". '' when invalid. */
export function formatTimeOfDay(hhmm: string | null | undefined, locale = DATE_LOCALE): string {
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(hhmm ?? '')
  if (!m) return ''
  const d = new Date(Date.UTC(2000, 0, 1, +m[1], +m[2], +(m[3] ?? 0)))
  return formatter(locale, { timeStyle: m[3] !== undefined ? 'medium' : 'short', timeZone: 'UTC' }).format(d)
}
/** The first day of the week in the Studio's locale (0 Sunday, 1 Monday), for calendars. */
export function firstDayOfWeek(locale = DATE_LOCALE): 0 | 1 {
  try {
    const l = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } }
    const first = (l.getWeekInfo?.() ?? l.weekInfo)?.firstDay
    if (first !== undefined) return first === 7 ? 0 : 1
  } catch { /* older engines */ }
  return /^en(-(US|CA|PH))?$/i.test(locale) ? 0 : 1
}
/** A Date's local calendar day ("2026-12-08"), for the date picker's calendar. */
export const localYmd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
/** "2026-12-08" → a Date at local midnight, for the date picker's calendar; undefined when invalid. */
export const ymdToLocal = (s: string | null | undefined): Date | undefined => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s ?? '')
  return m && validDay(+m[1], +m[2], +m[3]) ? new Date(+m[1], +m[2] - 1, +m[3]) : undefined
}
