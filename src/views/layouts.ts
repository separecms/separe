// TES-522: the layouts of a documents view after table, board, list and gallery, and the shape of the database header.
//   calendar   documents on a date or datetime field (`date`), by month or week
//   timeline   bars from a start field (`date`) to an end field (`endDate`, optional: one-day bars)
//   map        pins of a geopoint field (`geo`)
//   chart      a count, or the sum of a number field (`chart.sum`), grouped by a field (`chart.by`): select, boolean,
//              reference, list, the status, or a date by month; a bar or line chart (`chart.type`)
//   record     a form of the view's `columns` that creates documents of the type (the ordinary create action)
// The database header (a cover image, an image asset id, and a description, shown above the view tabs) belongs to the
// type, the same in every view (0.77; src/views/header.ts).
// The pure parts live here (what a layout needs, days and instants, chart buckets) so they are tested without a
// server; src/views/service.ts validates against the schema and runs the rows.
import { addDays, dayStart, localToday } from './relative.ts'

/** The layouts that place documents on dates (and read only the documents in a date range). */
export const DATED_LAYOUTS = ['calendar', 'timeline'] as const
/** Layouts whose rows are read in bulk (a month, a range, every pin) rather than page by page. */
export const BULK_LAYOUTS = ['calendar', 'timeline', 'map'] as const
export const CHART_TYPES = ['bar', 'line'] as const
export type ChartType = (typeof CHART_TYPES)[number]

/** The keys only some layouts take, with the layouts that take them. */
export const LAYOUT_KEYS: Record<'date' | 'endDate' | 'geo' | 'chart', readonly string[]> = {
  date: ['calendar', 'timeline'], endDate: ['timeline'], geo: ['map'], chart: ['chart'],
}

/** A chart view: what it groups by, what it measures and how it draws. */
export interface ViewChart { by: string; sum?: string; type?: ChartType }
/** The database header of a type: a cover image (an image asset id) and a description (plain text). */
export interface ViewHeader { cover?: string; description?: string }

/** One bar or point of a chart: the group's value, its label, how many documents, and the sum when the chart sums. */
export interface ChartBucket { value: unknown; label: string; count: number; sum?: number }
export interface ViewChartData {
  by: string
  measure: 'count' | 'sum'
  sum?: string
  type: ChartType
  /** In the field's order: list values, months in order, or the largest groups first. "No value" comes last. */
  buckets: ChartBucket[]
  /** Documents the chart counts (a document in two categories counts once here and in both buckets). */
  total: number
  /** Groups left out after the first MAX_BUCKETS, folded into the last bucket ("Other"). */
  other?: number
}

export const HEADER_LIMITS = { description: 2000 } as const
/** Limits of the bulk layouts and charts. */
export const LAYOUT_LIMITS = { rows: 1000, rangeDays: 400, buckets: 50, months: 240 } as const
/** An image asset id (`image-<hash>-<w>x<h>-<ext>`; `private-image-…` in a private type). */
export const IMAGE_ASSET = /^(private-)?image-[A-Za-z0-9]+-\d+x\d+-[a-z0-9]+$/
export const DAY = /^\d{4}-\d{2}-\d{2}$/

// ------------------------------------------------------------------------------------------------ days and instants

/**
 * The time a date or datetime value covers, as [start, end) in milliseconds: a date is its whole day in the time zone,
 * a datetime one minute. null when the value is not a date.
 */
export function spanOf(v: unknown, kind: 'date' | 'datetime', tz: string, cache: Map<string, number> = new Map()): [number, number] | null {
  if (typeof v !== 'string' || !v) return null
  if (kind === 'date' || (DAY.test(v))) {
    const d = v.slice(0, 10)
    if (!DAY.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) return null
    return [dayMs(d, tz, cache), dayMs(addDays(d, 1), tz, cache)]
  }
  const t = Date.parse(v)
  return Number.isFinite(t) ? [t, t + 60_000] : null
}
const dayMs = (d: string, tz: string, cache: Map<string, number>) => {
  let v = cache.get(d)
  if (v === undefined) { v = Date.parse(dayStart(d, tz)); cache.set(d, v) }
  return v
}

/**
 * Where a document sits: from its start to its end (a missing or earlier end: the start's own span). null when the
 * start is missing or not a date.
 */
export function rowSpan(start: unknown, end: unknown, kinds: { start: 'date' | 'datetime'; end?: 'date' | 'datetime' }, tz: string, cache?: Map<string, number>): [number, number] | null {
  const s = spanOf(start, kinds.start, tz, cache)
  if (!s) return null
  const e = end === undefined || end === null || !kinds.end ? null : spanOf(end, kinds.end, tz, cache)
  return [s[0], Math.max(s[1], e ? e[1] : s[1])]
}

/** A range of days [from, to] (inclusive) in a time zone as [start, end) milliseconds. */
export function rangeSpan(from: string, to: string, tz: string): [number, number] {
  return [Date.parse(dayStart(from, tz)), Date.parse(dayStart(addDays(to, 1), tz))]
}
export const overlaps = (a: [number, number], b: [number, number]) => a[0] < b[1] && a[1] > b[0]

/** Days from `from` to `to`, inclusive (0 when `to` is before `from`). */
export function dayCount(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
}

/** A valid IANA time zone, or null. */
export function timeZone(v: unknown): string | null {
  if (typeof v !== 'string' || !v || v.length > 64) return null
  try { new Intl.DateTimeFormat('en', { timeZone: v }); return v } catch { return null }
}

// ------------------------------------------------------------------------------------------------ map

/**
 * A pin's position from a geopoint value: a point { lat, lng }, or (other geometries, GeoJSON) the middle of its
 * positions. null when the value has no usable position.
 */
export function pointOf(v: unknown): { lat: number; lng: number } | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const ok = (lat: unknown, lng: unknown) => typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
  if (ok(o.lat, o.lng)) return { lat: o.lat as number, lng: o.lng as number }
  const ps: [number, number][] = []
  const walk = (c: unknown, depth: number) => {
    if (depth > 4 || !Array.isArray(c)) return
    if (c.length >= 2 && typeof c[0] === 'number' && typeof c[1] === 'number') { if (ok(c[1], c[0])) ps.push([c[0], c[1]]); return }
    for (const x of c) walk(x, depth + 1)
  }
  walk(o.coordinates, 0)
  if (!ps.length) return null
  const [w, s, e, n] = ps.reduce(([w, s, e, n], [x, y]) => [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)], [Infinity, Infinity, -Infinity, -Infinity])
  return { lat: (s + n) / 2, lng: (w + e) / 2 }
}

// ------------------------------------------------------------------------------------------------ chart

/** How a chart reads the group field: one value, a list of values, a reference, a date by month, or the status. */
export type ChartKind = 'value' | 'values' | 'reference' | 'references' | 'month' | 'boolean' | 'status'
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1] ?? m.slice(5, 7)} ${m.slice(0, 4)}`
const pad4 = (y: number) => String(y).padStart(4, '0')
const addMonth = (m: string) => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${pad4(y + 1)}-01` : `${pad4(y)}-${String(mo + 1).padStart(2, '0')}` }
/** Months from one 'YYYY-MM' to another (0 for the same month). */
const monthsBetween = (a: string, b: string) => { const [ya, ma] = a.split('-').map(Number); const [yb, mb] = b.split('-').map(Number); return (yb - ya) * 12 + (mb - ma) }
const key = (v: unknown) => JSON.stringify(v ?? null)
const refId = (v: unknown) => (v && typeof v === 'object' && typeof (v as { _ref?: unknown })._ref === 'string' ? ((v as { _ref: string })._ref).replace(/^drafts\./, '') : null)
const STATUS_TITLE: Record<string, string> = { draft: 'Draft', changed: 'Changed', published: 'Published' }

/**
 * The values a document adds to a chart's groups: [] means "No value". Dates group by month (a datetime in the time
 * zone); references by the referenced id.
 */
export function chartValues(v: unknown, kind: ChartKind, tz: string): unknown[] {
  if (v === undefined || v === null || v === '') return []
  switch (kind) {
    case 'month': {
      if (typeof v !== 'string') return []
      if (DAY.test(v.slice(0, 10)) && v.length === 10) return [v.slice(0, 7)]
      const t = Date.parse(v)
      return Number.isFinite(t) ? [localToday(t, tz).slice(0, 7)] : []
    }
    case 'reference': { const id = refId(v); return id ? [id] : [] }
    case 'references': return Array.isArray(v) ? [...new Set(v.map(refId).filter((x): x is string => !!x))] : []
    case 'values': return Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' || typeof x === 'number'))] : (typeof v === 'string' || typeof v === 'number' ? [v] : [])
    case 'boolean': return typeof v === 'boolean' ? [v] : []
    default: return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? [v] : []
  }
}

/**
 * The chart's buckets from each document's group values and number. `order` is the field's own order (list values,
 * yes / no, the statuses); without one the largest groups come first. Months run in order with empty months between.
 */
export function chartBuckets(docs: { values: unknown[]; n?: unknown }[], opts: { kind: ChartKind; sum: boolean; order?: { value: unknown; title: string }[]; labels?: Map<string, string> }): { buckets: ChartBucket[]; other?: number } {
  const by = new Map<string, ChartBucket>()
  const none: ChartBucket = { value: null, label: 'No value', count: 0, ...(opts.sum ? { sum: 0 } : {}) }
  const label = (v: unknown) => {
    if (opts.kind === 'month') return monthLabel(String(v))
    if (opts.kind === 'boolean') return v ? 'Yes' : 'No'
    if (opts.kind === 'status') return STATUS_TITLE[String(v)] ?? String(v)
    return opts.labels?.get(String(v)) ?? opts.order?.find((o) => key(o.value) === key(v))?.title ?? String(v)
  }
  for (const d of docs) {
    const n = typeof d.n === 'number' && Number.isFinite(d.n) ? d.n : 0
    const add = (b: ChartBucket) => { b.count++; if (opts.sum) b.sum = (b.sum ?? 0) + n }
    if (!d.values.length) { add(none); continue }
    for (const v of d.values) {
      const k = key(v)
      let b = by.get(k)
      if (!b) { b = { value: v, label: label(v), count: 0, ...(opts.sum ? { sum: 0 } : {}) }; by.set(k, b) }
      add(b)
    }
  }
  let list = [...by.values()]
  let other: number | undefined
  if (opts.kind === 'month') {
    list.sort((a, b) => String(a.value).localeCompare(String(b.value)))
    // Empty months between the first and the last, so a line runs through time, when they span at most
    // LAYOUT_LIMITS.months (a typo year a century off would add a thousand empty months: then only the data months).
    if (list.length > 1 && monthsBetween(String(list[0].value), String(list[list.length - 1].value)) < LAYOUT_LIMITS.months) {
      const filled: ChartBucket[] = []
      for (let m = String(list[0].value), i = 0; m <= String(list[list.length - 1].value); m = addMonth(m)) {
        const b = list[i] && String(list[i].value) === m ? list[i++] : { value: m, label: monthLabel(m), count: 0, ...(opts.sum ? { sum: 0 } : {}) }
        filled.push(b)
      }
      list = filled
    }
  } else if (opts.order?.length) {
    const rank = new Map(opts.order.map((o, i) => [key(o.value), i]))
    // Every value of the list shows, also with nothing in it; values outside the list follow.
    for (const o of opts.order) if (!by.has(key(o.value))) list.push({ value: o.value, label: o.title, count: 0, ...(opts.sum ? { sum: 0 } : {}) })
    list.sort((a, b) => (rank.get(key(a.value)) ?? Infinity) - (rank.get(key(b.value)) ?? Infinity) || b.count - a.count)
  } else {
    list.sort((a, b) => (opts.sum ? (b.sum ?? 0) - (a.sum ?? 0) : 0) || b.count - a.count || a.label.localeCompare(b.label))
  }
  if (opts.kind !== 'month' && list.length > LAYOUT_LIMITS.buckets) {
    const rest = list.slice(LAYOUT_LIMITS.buckets - 1)
    other = rest.length
    list = [...list.slice(0, LAYOUT_LIMITS.buckets - 1), { value: '__other', label: `Other (${rest.length})`, count: rest.reduce((n, b) => n + b.count, 0), ...(opts.sum ? { sum: rest.reduce((n, b) => n + (b.sum ?? 0), 0) } : {}) }]
  }
  if (none.count) list.push(none)
  if (opts.sum) for (const b of list) b.sum = Math.round((b.sum ?? 0) * 1e6) / 1e6
  return { buckets: list, ...(other ? { other } : {}) }
}
