// TES-798, TES-799: the from/to period of a list route (the AI runs, form submissions): ISO dates or times, checked
// once here so every list answers a bad value the same way. A bare date in `to` includes that whole day (UTC).
import { SepareError } from './errors.ts'

const DAY = 86_400_000

export interface Period { from: string | null; to: string | null }

/** `from` and `to` (ISO 8601) as ISO times, or 400 bad_request with a hint. Either may be left out. */
export function readPeriod(q: { from?: unknown; to?: unknown }): Period {
  const one = (v: unknown, name: 'from' | 'to'): string | null => {
    if (v === undefined || v === null || v === '') return null
    const t = typeof v === 'string' ? Date.parse(v) : NaN
    if (!Number.isFinite(t)) {
      throw new SepareError(400, 'bad_request', `${name} must be an ISO 8601 date or time`, { details: { [name]: String(v).slice(0, 40) }, hint: `For example ${name}=2026-11-01 or ${name}=2026-11-14T08:00:00Z` })
    }
    // A date alone in `to` means "until the end of that day".
    return new Date(name === 'to' && /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? t + DAY - 1 : t).toISOString()
  }
  const from = one(q.from, 'from'), to = one(q.to, 'to')
  if (from && to && from > to) throw new SepareError(400, 'bad_request', 'from must be before to', { details: { from, to }, hint: 'For example from=2026-11-01&to=2026-11-30' })
  return { from, to }
}

/** Whether an ISO time is inside the period (both ends included). */
export const inPeriod = (at: string, p: Period) => (!p.from || at >= p.from) && (!p.to || at <= p.to)
