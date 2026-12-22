// The time series of a chart from the counts a server sends only for the hours or days that have some: AI › Usage and
// Server admin › Message log. Zeros where nothing happened: by hour when the server counted hours (72 hours or less), else
// by day, by week beyond 120 days. A period longer than its data starts at the first entry (`trimmedFrom`), but shows at
// least seven days, so a year with a fortnight of use is not a row of empty days. Buckets are UTC, and so are their labels.
import { formatDate } from '@/lib/time'

const HOUR = 3_600_000
const DAY = 86_400_000
const WEEK = 7 * DAY

export type BucketUnit = 'hour' | 'day' | 'week'
export interface Buckets<R> { rows: R[]; /** seconds */ interval: number; unit: BucketUnit; trimmedFrom: number | null }

const utcDay = (t: number) => Math.floor(t / DAY) * DAY
/** Weeks start on Monday (UTC). */
const utcWeek = (t: number) => { const d = utcDay(t); return d - ((new Date(d).getUTCDay() + 6) % 7) * DAY }

/** `data`: the counted hours or days (`t`: their start, epoch ms, oldest first); `zero` makes an empty row, `add` adds a count to it. */
export function timeBuckets<X, R>(data: { t: number; x: X }[], by: 'hour' | 'day', bounds: { from: number | null; to: number | null }, zero: (t: number) => R, add: (r: R, x: X) => void, now = Date.now()): Buckets<R> {
  const end = bounds.to !== null ? bounds.to - 1 : now
  const at = new Map(data.map((d) => [d.t, d.x]))
  const row = (t: number) => { const r = zero(t); const x = at.get(t); if (x) add(r, x); return r }
  const rows: R[] = []
  if (by === 'hour') {
    const start = Math.floor((bounds.from ?? data[0]?.t ?? end - 23 * HOUR) / HOUR) * HOUR
    for (let t = start; t <= end; t += HOUR) rows.push(row(t))
    return { rows, interval: 3600, unit: 'hour', trimmedFrom: null }
  }
  const last = utcDay(end)
  const first = data[0]?.t ?? last
  const periodStart = bounds.from !== null ? utcDay(bounds.from) : first
  let start = Math.max(periodStart, Math.min(first, last - 6 * DAY))
  if (last - start < 6 * DAY) start = Math.max(periodStart, last - 6 * DAY)
  const trimmedFrom = start > periodStart ? start : null
  if ((last - start) / DAY > 120) {
    const weeks = new Map<number, R>()
    for (let t = utcWeek(start); t <= last; t += WEEK) weeks.set(t, zero(t))
    for (const { t, x } of data) { const w = t < start ? undefined : weeks.get(utcWeek(t)); if (w) add(w, x) }
    return { rows: [...weeks.values()], interval: 7 * 86400, unit: 'week', trimmedFrom }
  }
  for (let t = start; t <= last; t += DAY) rows.push(row(t))
  return { rows, interval: 86400, unit: 'day', trimmedFrom }
}

const utcFmt = (o: Intl.DateTimeFormatOptions) => ({ format: (t: number) => formatDate(t, { ...o, timeZone: 'UTC' }) })
export const bucketDay = utcFmt({ month: 'short', day: 'numeric' })
const dayLong = utcFmt({ weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
/** Days and weeks are UTC buckets: their labels too (a browser west of UTC would show the day before). */
export const bucketLabel = (unit: BucketUnit) => unit === 'hour' ? undefined
  : unit === 'week' ? (t: number, long: boolean) => `${long ? 'Week of ' : ''}${(long ? dayLong : bucketDay).format(t)}`
  : (t: number, long: boolean) => (long ? dayLong : bucketDay).format(t)
/** "UTC days", for a chart's description. */
export const bucketWords = (unit: BucketUnit) => (unit === 'hour' ? 'hours' : unit === 'week' ? 'weeks from Monday, UTC' : 'UTC days')
