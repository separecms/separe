// TES-522: where a calendar or timeline view is (which month or week, which zoom) and the days its rows are read for.
// Small and pure (no imports): the desk's list loads it with ViewBody, the layouts' own helpers are in layoutNav.ts.
// Weeks start on Monday, as in the calendar module (lib/calendar.ts rangeOf), whose grid the calendar layout reuses.

export type CalendarMode = 'month' | 'week'
export type TimelineZoom = 'week' | 'month' | 'quarter'
export interface LayoutNav { date: string; mode: CalendarMode; zoom: TimelineZoom }

const parse = (d: string) => { const [y, m, day] = d.split('-').map(Number); return Date.UTC(y, m - 1, day) }
const fmt = (t: number) => new Date(t).toISOString().slice(0, 10)
export const plusDays = (d: string, n: number) => fmt(parse(d) + n * 86_400_000)
export const plusMonths = (d: string, n: number) => { const [y, m] = d.split('-').map(Number); return fmt(Date.UTC(y, m - 1 + n, 1)) }
/** Monday of a day's week. */
export const mondayOf = (d: string) => plusDays(d, -((new Date(parse(d)).getUTCDay() + 6) % 7))
export const daysFrom = (from: string, to: string) => Math.round((parse(to) - parse(from)) / 86_400_000)

/** The days a calendar shows around a day: the whole weeks of its month, or its week. */
export function calendarRange(mode: CalendarMode, date: string): { from: string; to: string } {
  if (mode === 'week') { const from = mondayOf(date); return { from, to: plusDays(from, 6) } }
  const first = `${date.slice(0, 8)}01`
  const last = plusDays(plusMonths(first, 1), -1)
  return { from: mondayOf(first), to: plusDays(mondayOf(last), 6) }
}

/**
 * The days a timeline shows around a day: two weeks from its Monday (week), the month with a week on each side
 * (month), or the quarter's three months with a week on each side (quarter).
 */
export function timelineRange(zoom: TimelineZoom, date: string): { from: string; to: string } {
  if (zoom === 'week') { const from = mondayOf(date); return { from, to: plusDays(from, 13) } }
  if (zoom === 'month') { const first = `${date.slice(0, 8)}01`; return { from: mondayOf(first), to: plusDays(plusMonths(first, 1), 6) } }
  const [y, m] = date.split('-').map(Number)
  const first = fmt(Date.UTC(y, Math.floor((m - 1) / 3) * 3, 1))
  return { from: mondayOf(first), to: plusDays(plusMonths(first, 3), 6) }
}

/** Today in a time zone. */
export function today(tz: string): string {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()) } catch { return new Date().toISOString().slice(0, 10) }
}
