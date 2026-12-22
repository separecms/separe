// TES-798, TES-799: the period of a list (AI runs, Submissions, the email logs) and of the AI pages. The URL keeps the
// period as the filter bar's PeriodPicker writes it (`range` a preset, or `from` / `to` ISO instants, and `tz`); the API
// takes ISO `from` / `to` (src/lib/period.ts on the server). A list starts at Any time (no period in the URL).
import { useCallback, useMemo } from 'react'
import { useSearchParams } from '@/lib/search-params'
import { browserTz, RANGES, utcToZoned, zonedToUtc } from './analytics-filters'

export interface PeriodState { range: string | null; from?: string; to?: string; tz: string }

/** The presets of the AI pages and the lists (the server's AI routes take the same ids as ?range=). */
export const LIST_RANGES = RANGES.filter((r) => ['24h', '7d', '30d', '90d', '1y', 'today', 'yesterday', 'thisMonth', 'lastMonth'].includes(r.id))

const SPAN: Record<string, number> = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000, '90d': 90 * 86_400_000, '1y': 365 * 86_400_000 }
/**
 * The period as instants (epoch ms; to null = now), for the routes that take only from and to, and for the charts. `now`
 * is the current minute, so a query key built from it stays the same between renders.
 */
export function periodBounds(f: Pick<PeriodState, 'range' | 'from' | 'to' | 'tz'>, now = Math.floor(Date.now() / 60_000) * 60_000): { from: number | null; to: number | null } {
  if (!f.range) return { from: f.from ? Date.parse(f.from) : null, to: f.to ? Date.parse(f.to) : null }
  if (SPAN[f.range]) return { from: now - SPAN[f.range], to: null }
  const wall = utcToZoned(now, f.tz)
  const today = zonedToUtc(`${wall.slice(0, 10)}T00:00`, f.tz)
  const month = zonedToUtc(`${wall.slice(0, 7)}-01T00:00`, f.tz)
  if (f.range === 'today') return { from: today, to: null }
  if (f.range === 'yesterday') return { from: zonedToUtc(`${utcToZoned(today - 1, f.tz).slice(0, 10)}T00:00`, f.tz), to: today }
  if (f.range === 'thisMonth') return { from: month, to: null }
  if (f.range === 'lastMonth') return { from: zonedToUtc(`${utcToZoned(month - 1, f.tz).slice(0, 7)}-01T00:00`, f.tz), to: month }
  return { from: null, to: null }
}
/** The period as ISO from/to (the API's parameters). */
export function periodQuery(f: Pick<PeriodState, 'range' | 'from' | 'to' | 'tz'>): { from?: string; to?: string } {
  const b = periodBounds(f)
  return { ...(b.from !== null ? { from: new Date(b.from).toISOString() } : {}), ...(b.to !== null ? { to: new Date(b.to).toISOString() } : {}) }
}

/** A list's period from the URL: a known preset, else a custom from / to, else `initial` (a preset; null: Any time). */
export function readListPeriod(params: URLSearchParams, initial: string | null = null): PeriodState {
  const r = params.get('range')
  const range = r && LIST_RANGES.some((x) => x.id === r) ? r : params.get('from') || params.get('to') ? null : initial
  return { range, from: range ? undefined : params.get('from') || undefined, to: range ? undefined : params.get('to') || undefined, tz: params.get('tz') || browserTz }
}

/** The list's period from and to the URL, its API query, and the PeriodPicker's onChange (a change goes to page 1). */
export function useListPeriod(initial: string | null = null) {
  const [params, setParams] = useSearchParams()
  const value = useMemo(() => readListPeriod(params, initial), [params, initial])
  // The current minute keys the query: a relative preset moves on at most once a minute.
  const minute = Math.floor(Date.now() / 60_000)
  const query = useMemo(() => periodQuery(value), [value, minute]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = useCallback((patch: { range?: string | null; from?: string | null; to?: string | null; tz?: string | null }) => setParams((cur) => {
    const n = new URLSearchParams(cur)
    for (const k of ['range', 'from', 'to', 'tz'] as const) {
      const v = patch[k]
      if (v === undefined) continue
      if (v) n.set(k, v); else n.delete(k)
    }
    if (n.get('range') === initial) n.delete('range')
    n.delete('page')
    return n
  }, { replace: true }), [setParams, initial])
  return { value, query, set, active: !!(value.range || value.from || value.to), clear: () => set({ range: null, from: null, to: null }) }
}
