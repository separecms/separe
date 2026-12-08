// TES-501: the publishing calendar in the Studio (server: src/calendar/, src/server/routes/calendar.ts): types, the
// API client, query keys, day arithmetic for the month and week grids, and the colours of entries (by status, TES-517 C11). The screens are in
// screens/calendar/.
import type { QueryClient } from '@tanstack/react-query'
import { api } from './api'
import type { Release } from './releases'
import { DATE_LOCALE } from '@/lib/time'

export const CALENDAR_KINDS = ['publish', 'unpublish', 'release', 'planned', 'published', 'embargo'] as const
export type CalendarKind = (typeof CALENDAR_KINDS)[number]
export const CALENDAR_STATUSES = ['planned', 'scheduled', 'failed', 'published'] as const
export type CalendarStatus = (typeof CALENDAR_STATUSES)[number]
export const CALENDAR_MODES = ['month', 'week', 'list'] as const
export type CalendarMode = (typeof CALENDAR_MODES)[number]

export interface CalendarFilter {
  types?: string[]; sites?: string[]; languages?: string[]; authors?: string[]; statuses?: CalendarStatus[]; kinds?: CalendarKind[]; releases?: string[]
  /** A saved database view of a type: only documents its filters match. */
  view?: string
}
export interface CalendarEntry {
  id: string; kind: CalendarKind; status: CalendarStatus; at: string; date: string; allDay: boolean; title: string
  type: string | null; typeTitle: string | null; documentId: string | null; releaseId: string | null; releases: string[]
  lang: string | null; sites: string[]; authors: string[]; field: string | null; documentCount?: number; error?: string
  can: { reschedule: boolean; reason?: string }
  /** TES-522: a calendar view's own words (its documents' publication status and date field), instead of the publishing kinds. */
  labels?: { status: string; kind: string; short: string }
}
export interface PlanningType { type: string; title: string; field: string; fieldType: 'date' | 'datetime' }
export interface CalendarAnswer {
  range: { from: string; to: string; timezone: string; today: string }
  entries: CalendarEntry[]; days: Record<string, number>; emptyDays: string[]; planning: PlanningType[]; total: number; truncated: boolean
}
export interface CalendarFeed { id: string; projectId: string; projectName: string; dataset: string; name: string; prefix: string; filter: CalendarFilter; createdAt: string; lastUsedAt: string | null; active: boolean }
export interface MoveResult { dryRun: boolean; entry: string; kind: string; from: string | null; to: string; date: string; timezone: string; release?: Release }
export interface PlanResult { dryRun: boolean; documentId: string | null; type: string; field: string; value: string; date: string; entry: string | null }

export const FILTER_KEYS = ['types', 'sites', 'languages', 'authors', 'statuses', 'kinds', 'releases'] as const
/** The query parameter of each filter (the calendar route and this page's URL use the same names). */
export const FILTER_PARAM: Record<(typeof FILTER_KEYS)[number], string> = { types: 'type', sites: 'site', languages: 'lang', authors: 'author', statuses: 'status', kinds: 'kind', releases: 'release' }
export const filterCount = (f: CalendarFilter) => FILTER_KEYS.reduce((n, k) => n + (f[k]?.length ? 1 : 0), 0) + (f.view ? 1 : 0)
export const cleanFilter = (f: CalendarFilter): CalendarFilter => {
  const out: CalendarFilter = {}
  for (const k of FILTER_KEYS) if (f[k]?.length) (out as Record<string, string[]>)[k] = [...f[k]!]
  if (f.view) out.view = f.view
  return out
}
export const filterQuery = (f: CalendarFilter): Record<string, string | undefined> => ({
  ...Object.fromEntries(FILTER_KEYS.map((k) => [FILTER_PARAM[k], f[k]?.length ? f[k]!.join(',') : undefined])), view: f.view || undefined,
})

export const calendarKeys = {
  all: (pid: string, ds: string) => ['calendar', pid, ds] as const,
  list: (pid: string, ds: string, q: unknown) => ['calendar', pid, ds, 'list', q] as const,
  feeds: (pid: string) => ['calendar-feeds', pid] as const,
}
export const invalidateCalendar = (qc: QueryClient, pid: string, ds: string) => qc.invalidateQueries({ queryKey: calendarKeys.all(pid, ds) })

export function calendarApi(pid: string, ds: string) {
  const base = `/p/${pid}/v1/calendar/${encodeURIComponent(ds)}`
  return {
    list: (q: { from: string; to: string; tz: string }, f: CalendarFilter) => api<CalendarAnswer>(base, { query: { ...q, ...filterQuery(f) } }),
    move: (entry: string, to: string, timezone: string, dryRun = false) => api<MoveResult>(`${base}/reschedule`, { method: 'POST', body: { entry, to, timezone, dryRun } }),
    plan: (body: { type: string; date: string; title?: string; lang?: string; site?: string; timezone: string }) => api<PlanResult>(`${base}/plan`, { method: 'POST', body }),
    feeds: () => api<{ feeds: CalendarFeed[] }>(`/v1/projects/${pid}/calendar/feeds`).then((r) => r.feeds),
    createFeed: (body: { name?: string; filter?: CalendarFilter }) => api<{ feed: CalendarFeed; url: string }>(`/v1/projects/${pid}/calendar/feeds`, { method: 'POST', body: { dataset: ds, ...body } }),
  }
}
export const revokeFeed = (id: string) => api(`/v1/calendar/feeds/${encodeURIComponent(id)}`, { method: 'DELETE' })

// ---------------------------------------------------------------- days (plain YYYY-MM-DD strings, no time zone)
export const addDays = (date: string, days: number): string => {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}
export const addMonths = (date: string, months: number): string => {
  const [y, m] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 10)
}
/** Monday of the week of a day. */
export const weekStart = (date: string): string => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7))
export const monthStart = (date: string): string => `${date.slice(0, 8)}01`
export const monthEnd = (date: string): string => addDays(addMonths(date, 1), -1)
export const daysBetween = (from: string, to: string): string[] => {
  const out: string[] = []
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) out.push(d)
  return out
}
/** The day of an instant in a time zone. */
export const dateIn = (iso: string, tz: string): string => {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso)) } catch { return iso.slice(0, 10) }
}
/** Today in a time zone. */
export const todayIn = (tz: string): string => {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()) } catch { return new Date().toISOString().slice(0, 10) }
}
/** The days a mode shows around a day: whole weeks of the month, one week, or the month. */
export function rangeOf(mode: CalendarMode, date: string): { from: string; to: string } {
  if (mode === 'week') { const from = weekStart(date); return { from, to: addDays(from, 6) } }
  if (mode === 'list') return { from: monthStart(date), to: monthEnd(date) }
  const from = weekStart(monthStart(date))
  const last = monthEnd(date)
  return { from, to: addDays(weekStart(last), 6) }
}
export const stepDate = (mode: CalendarMode, date: string, dir: 1 | -1): string => (mode === 'week' ? addDays(date, 7 * dir) : addMonths(date, dir))
const utc = (date: string) => new Date(`${date}T12:00:00Z`)
const fmt = (date: string, o: Intl.DateTimeFormatOptions) => utc(date).toLocaleDateString(DATE_LOCALE, { timeZone: 'UTC', ...o })
export const dayLabel = (date: string) => fmt(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
export const shortDay = (date: string) => fmt(date, { weekday: 'short', month: 'short', day: 'numeric' })
export const weekdayName = (date: string, long = false) => fmt(date, { weekday: long ? 'long' : 'short' })
export function rangeLabel(mode: CalendarMode, date: string): string {
  if (mode !== 'week') return fmt(date, { month: 'long', year: 'numeric' })
  const from = weekStart(date), to = addDays(from, 6)
  const sameMonth = from.slice(0, 7) === to.slice(0, 7)
  return `${fmt(from, { month: 'short', day: 'numeric' })} – ${fmt(to, sameMonth ? { day: 'numeric' } : { month: 'short', day: 'numeric' })}, ${to.slice(0, 4)}`
}
/** "09:00" in a time zone. */
export const timeIn = (iso: string, tz: string): string => {
  try { return new Date(iso).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }) } catch { return iso.slice(11, 16) }
}

// ---------------------------------------------------------------- labels and colours
export const KIND_LABEL: Record<CalendarKind, string> = { publish: 'Scheduled publish', unpublish: 'Scheduled unpublish', release: 'Release', planned: 'Planned draft', published: 'Published', embargo: 'Embargo ends' }
export const KIND_SHORT: Record<CalendarKind, string> = { publish: 'Publish', unpublish: 'Unpublish', release: 'Release', planned: 'Planned', published: 'Published', embargo: 'Embargo' }
export const STATUS_LABEL: Record<CalendarStatus, string> = { planned: 'Planned', scheduled: 'Scheduled', failed: 'Failed', published: 'Published' }
export interface Tone { chip: string; bar: string; swatch: string }
// Written out in full so Tailwind sees every class.
export const STATUS_TONE: Record<CalendarStatus, Tone> = {
  planned: { chip: 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300', bar: 'bg-amber-500', swatch: 'bg-amber-500' },
  scheduled: { chip: 'border-violet-500/30 bg-violet-500/10 text-violet-800 dark:text-violet-300', bar: 'bg-violet-500', swatch: 'bg-violet-500' },
  failed: { chip: 'border-red-500/40 bg-red-500/10 text-red-800 dark:text-red-300', bar: 'bg-red-500', swatch: 'bg-red-500' },
  published: { chip: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300', bar: 'bg-emerald-500', swatch: 'bg-emerald-500' },
}
