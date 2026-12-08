// TES-522: the calendar and timeline layouts' date helpers: stepping and labelling a timeline, and moving a stored date
// or datetime value by days (a datetime keeps its wall-clock time). Pure (only layoutRange.ts), so
// test/pages-database.test.ts runs it under Node. The ranges themselves are in layoutRange.ts (the desk loads that one).
import { daysFrom, plusDays, plusMonths, timelineRange, type TimelineZoom } from './layoutRange.ts'
import { DATE_LOCALE } from '../../lib/time.ts'

export { daysFrom, plusDays, timelineRange }
export type { CalendarMode, LayoutNav, TimelineZoom } from './layoutRange.ts'

export const TIMELINE_ZOOMS: { id: TimelineZoom; label: string }[] = [{ id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }, { id: 'quarter', label: 'Quarter' }]
/** Pixels per day at each zoom (a quarter shows weeks). */
export const DAY_PX: Record<TimelineZoom, number> = { week: 72, month: 28, quarter: 9 }

/** The day a timeline moves to with "earlier" or "later". */
export const stepTimeline = (zoom: TimelineZoom, date: string, dir: 1 | -1) => (zoom === 'week' ? plusDays(date, 7 * dir) : plusMonths(date, (zoom === 'month' ? 1 : 3) * dir))
/** "November 2026", "Q4 2026" or "Nov 16 – 29, 2026". */
export function timelineLabel(zoom: TimelineZoom, date: string): string {
  const d = (s: string, o: Intl.DateTimeFormatOptions) => new Date(`${s}T12:00:00Z`).toLocaleDateString(DATE_LOCALE, { timeZone: 'UTC', ...o })
  if (zoom === 'quarter') return `Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1} ${date.slice(0, 4)}`
  if (zoom === 'month') return d(date, { month: 'long', year: 'numeric' })
  const r = timelineRange('week', date)
  return `${d(r.from, { month: 'short', day: 'numeric' })} – ${d(r.to, r.from.slice(0, 7) === r.to.slice(0, 7) ? { day: 'numeric' } : { month: 'short', day: 'numeric' })}, ${r.to.slice(0, 4)}`
}

const DAY = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000

/** A time zone's offset from UTC at an instant, in minutes (east positive). */
export function zoneOffset(ms: number, tz: string): number {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
    const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second))
    return Math.round((local - Math.floor(ms / 1000) * 1000) / 60_000)
  } catch { return 0 }
}

/** The day of an instant in a time zone. */
const dayIn = (ms: number, tz: string) => new Date(ms + zoneOffset(ms, tz) * 60_000).toISOString().slice(0, 10)

/**
 * An instant written the way `like` is written: with or without milliseconds and seconds, in UTC (`Z`) or in the same
 * fixed offset (`+05:00`), so a moved value keeps its shape.
 */
function formatLike(like: string, ms: number): string {
  const m = /T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(like)
  const zone = m?.[3] && m[3].toUpperCase() !== 'Z' ? m[3] : null
  const offset = zone ? (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2))) : 0
  let iso = new Date(ms + offset * 60_000).toISOString() // YYYY-MM-DDTHH:mm:ss.sssZ, in the value's own offset
  if (!m?.[1]) iso = iso.slice(0, 16) + iso.slice(23)
  else if (!m[2]) iso = iso.slice(0, 19) + iso.slice(23)
  return zone ? iso.replace(/Z$/, zone) : iso
}

/**
 * A date or datetime value moved by whole days. A datetime keeps its wall-clock time in the time zone, its seconds
 * and milliseconds and the way it is written; across a change of summer time the UTC instant moves by 23 or 25
 * hours. A time that does not exist on the new day (inside the spring-forward gap) moves forward by the gap.
 * null when the value is not a date.
 */
export function shiftValue(v: unknown, days: number, kind: 'date' | 'datetime', tz: string): string | null {
  if (typeof v !== 'string' || !v) return null
  if (kind === 'date' || DAY.test(v)) { const d = v.slice(0, 10); return DAY.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) ? plusDays(d, days) : null }
  const t = Date.parse(v)
  if (Number.isNaN(t)) return null
  const guess = t + days * DAY_MS
  const before = zoneOffset(t, tz)
  const after = zoneOffset(guess, tz)
  const moved = guess + (before - after) * 60_000
  // In the gap the corrected instant falls back to the old offset: keep the 24-hour step (the later wall-clock time).
  return formatLike(v, zoneOffset(moved, tz) === after ? moved : guess)
}

/** A value on another day: a date is the day; a datetime keeps its time of day (a new one starts at 09:00 in the zone). */
export function valueOnDay(v: unknown, day: string, kind: 'date' | 'datetime', tz: string): string | null {
  if (kind === 'date') return day
  const from = dayOfValue(v, tz)
  if (typeof v === 'string' && v.length > 10 && from) return shiftValue(v, daysFrom(from, day), 'datetime', tz)
  // 09:00 on the day in the zone (the offset of that moment, checked twice for a change of summer time).
  const naive = Date.parse(`${day}T09:00:00Z`)
  let ms = naive - zoneOffset(naive, tz) * 60_000
  ms = naive - zoneOffset(ms, tz) * 60_000
  return new Date(ms).toISOString()
}

/** The day of a stored value in the time zone (a date is its own day). */
export function dayOfValue(v: unknown, tz: string): string | null {
  if (typeof v !== 'string' || !v) return null
  if (v.length === 10 && DAY.test(v)) return v
  const t = Date.parse(v)
  return Number.isNaN(t) ? null : dayIn(t, tz)
}
