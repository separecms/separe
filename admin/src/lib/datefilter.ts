// 0.29: date filters of the desk's document lists. The server filters (the clause joins the list's GROQ filter, so
// counts and pages follow it). Presets use the browser's local calendar: "Today" is local midnight to midnight.
// No path aliases on purpose (only ./time.ts, which imports nothing): test/document-dates.test.ts runs these functions
// against a real server.
import { dateOnly, dateRange as formatRange } from './time.ts'

export type DatePreset = 'today' | '7d' | '30d' | 'year' | 'custom'
/** `from` / `to` (custom ranges): local calendar days, both inclusive, either may be open. */
export interface DateFilter { field: string; preset: DatePreset; from?: string; to?: string }
export interface DateFieldOption { field: string; label: string; kind: 'date' | 'datetime' }

/** TES-824: the one set of date presets: the document lists' date filter and the media library's upload date. */
export const DATE_PRESETS: { id: Exclude<DatePreset, 'custom'>; label: string }[] = [
  { id: 'today', label: 'Today' }, { id: '7d', label: 'Last 7 days' }, { id: '30d', label: 'Last 30 days' }, { id: 'year', label: 'This year' },
]

const DAY = /^\d{4}-\d{2}-\d{2}$/
const FIELD = /^_?[A-Za-z][A-Za-z0-9_]{0,63}$/

interface TypeLike { name: string; fields: { name: string; type: string; title?: string; localized?: boolean }[]; options?: { dates?: { published?: string; updated?: string } } }

/**
 * Dates a list can filter and sort by: the types' published and updated date fields (options.dates; shared by every
 * type of a mixed list), then Created and Updated (system).
 */
export function dateFieldOptions(types: TypeLike[]): DateFieldOption[] {
  const out: DateFieldOption[] = []
  for (const [role, label] of [['published', 'Published date'], ['updated', 'Updated date']] as const) {
    const names = new Set(types.map((t) => t.options?.dates?.[role]))
    const name = names.size === 1 ? [...names][0] : undefined
    if (!name || !types.length) continue
    const f = types[0].fields.find((x) => x.name === name)
    if (!f || f.localized || (f.type !== 'date' && f.type !== 'datetime')) continue
    out.push({ field: name, label, kind: f.type === 'date' ? 'date' : 'datetime' })
  }
  out.push({ field: '_createdAt', label: 'Created', kind: 'datetime' }, { field: '_updatedAt', label: 'Last edited', kind: 'datetime' })
  return out
}

const pad = (n: number) => String(n).padStart(2, '0')
/** A local calendar day as YYYY-MM-DD. */
export const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const parseDay = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }

/** The local range [from, to) of a filter; null bounds are open. Null when the filter matches everything. */
export function dateRange(f: DateFilter, now: Date = new Date()): { from: Date | null; to: Date | null } | null {
  const today = startOfDay(now)
  switch (f.preset) {
    case 'today': return { from: today, to: addDays(today, 1) }
    case '7d': return { from: addDays(today, -6), to: addDays(today, 1) }
    case '30d': return { from: addDays(today, -29), to: addDays(today, 1) }
    case 'year': return { from: new Date(now.getFullYear(), 0, 1), to: new Date(now.getFullYear() + 1, 0, 1) }
    case 'custom': {
      const from = f.from && DAY.test(f.from) ? parseDay(f.from) : null
      const to = f.to && DAY.test(f.to) ? addDays(parseDay(f.to), 1) : null
      return from || to ? { from, to } : null
    }
  }
}

/**
 * The GROQ clause for a filter (joined to the list filter with &&) and its parameters. datetime values (and the system
 * dates) are compared as instants with dateTime(); date fields as calendar days. Null when nothing is filtered.
 */
export function dateClause(f: DateFilter | null, kind: 'date' | 'datetime', now: Date = new Date()): { filter: string; params: Record<string, string> } | null {
  if (!f || !FIELD.test(f.field)) return null
  const r = dateRange(f, now)
  if (!r) return null
  const parts: string[] = []
  const params: Record<string, string> = {}
  const value = kind === 'date' ? f.field : `dateTime(${f.field})`
  const bound = (d: Date) => (kind === 'date' ? localDay(d) : d.toISOString())
  if (r.from) { parts.push(`${value} >= $_dateFrom`); params._dateFrom = bound(r.from) }
  if (r.to) { parts.push(`${value} < $_dateTo`); params._dateTo = bound(r.to) }
  return { filter: parts.join(' && '), params }
}

/** URL form: "publishedAt:7d" or "publishedAt:2026-11-01..2026-11-12" (either side may be empty). */
export function formatDateFilter(f: DateFilter | null): string | null {
  if (!f) return null
  return f.preset === 'custom' ? `${f.field}:${f.from ?? ''}..${f.to ?? ''}` : `${f.field}:${f.preset}`
}

export function parseDateFilter(s: string | null | undefined): DateFilter | null {
  if (!s) return null
  const i = s.indexOf(':')
  const field = s.slice(0, i), rest = s.slice(i + 1)
  if (i < 1 || !FIELD.test(field)) return null
  if (DATE_PRESETS.some((p) => p.id === rest)) return { field, preset: rest as DatePreset }
  const m = /^(\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2})?$/.exec(rest)
  if (!m || (!m[1] && !m[2])) return null
  return { field, preset: 'custom', ...(m[1] ? { from: m[1] } : {}), ...(m[2] ? { to: m[2] } : {}) }
}

/** A preset or a custom range in words: "Last 7 days", "Jan 1 – 31, 2001", "Jan 1, 2001". */
export function datePresetLabel(f: { preset: DatePreset; from?: string; to?: string }): string {
  if (f.preset !== 'custom') return DATE_PRESETS.find((p) => p.id === f.preset)?.label ?? f.preset
  if (f.from && f.from === f.to) return dateOnly(f.from) || f.from
  return formatRange(f.from || null, f.to || null) || 'Custom range'
}

/** Short label of an active filter, e.g. "Published date · Last 7 days" or "Created · 1 Nov – 12 Nov 2026". */
export function describeDateFilter(f: DateFilter, options: DateFieldOption[]): string {
  const label = options.find((o) => o.field === f.field)?.label ?? f.field
  return `${label} · ${datePresetLabel(f)}`
}
