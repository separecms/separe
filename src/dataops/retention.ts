// Schedule expressions of project backups (cron in UTC, or a fixed interval) and grandfather-father-son retention.
import { SepareError } from '../lib/errors.ts'
import { CronError, expandCron, nextCron, parseCron } from '../lib/cron.ts'

// ------------------------------------------------------------------ schedules

const HINT = 'Use "@every 6h", "0 3 * * *" (03:00 UTC) or another 5-field cron in UTC; @daily is 00:00 UTC'

/**
 * Supported expressions (src/lib/cron.ts; always UTC):
 *   "@every 30m" | "@every 6h" | "@every 1d"   fixed interval (minimum 5 minutes)
 *   "@hourly" | "@daily" | "@weekly" | "@monthly" | "@yearly"   standard cron: minute 0, 00:00 UTC, Sunday, the 1st
 *   "m h dom mon dow"                           5-field cron: *, lists (1,2), ranges (1-5), steps (*\/15, 0-30/5), names
 */
export function parseSchedule(expr: string): { next(from: Date): Date; describe: string } {
  const e = expr.trim()
  const every = /^@every\s+(\d+)\s*(m|min|h|d)$/i.exec(e)
  if (every) {
    const n = Number(every[1]), unit = every[2].toLowerCase()
    const ms = n * (unit.startsWith('m') ? 60e3 : unit === 'h' ? 3600e3 : 864e5)
    if (ms < 5 * 60e3) throw new SepareError(400, 'bad_schedule', 'Intervals must be at least 5 minutes')
    return { next: (from) => new Date(from.getTime() + ms), describe: `every ${n}${unit[0]}` }
  }
  let c: ReturnType<typeof parseCron>
  try { c = parseCron(e) } catch (err) {
    if (err instanceof CronError) throw new SepareError(400, 'bad_schedule', `Invalid schedule "${expr}": ${err.why}`, { hint: HINT })
    throw err
  }
  return {
    describe: expandCron(e),
    next(from: Date) {
      const t = nextCron(c, from.getTime(), 'UTC')
      if (t === null) throw new SepareError(400, 'bad_schedule', `Schedule "${expr}" never fires`)
      return new Date(t)
    },
  }
}

// ------------------------------------------------------------------ retention

export interface Retention { keepLast?: number; keepHourly?: number; keepDaily?: number; keepWeekly?: number; keepMonthly?: number }

export function checkRetention(r: unknown): Retention {
  if (r === undefined || r === null) return {}
  if (typeof r !== 'object' || Array.isArray(r)) throw new SepareError(400, 'bad_request', 'retention must be an object')
  const out: Retention = {}
  for (const [k, v] of Object.entries(r)) {
    if (!['keepLast', 'keepHourly', 'keepDaily', 'keepWeekly', 'keepMonthly'].includes(k)) throw new SepareError(400, 'bad_request', `Unknown retention rule ${k}`)
    if (v === null || v === undefined || v === '') continue
    const n = Number(v)
    if (!Number.isInteger(n) || n < 0 || n > 10000) throw new SepareError(400, 'bad_request', `${k} must be a whole number`)
    ;(out as Record<string, number>)[k] = n
  }
  return out
}

const isoWeek = (d: Date) => {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const day = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - day)
  const y0 = new Date(Date.UTC(t.getUTCFullYear(), 0, 1))
  return `${t.getUTCFullYear()}-W${Math.ceil(((t.getTime() - y0.getTime()) / 864e5 + 1) / 7)}`
}

/** Which snapshots a policy keeps (restic semantics: newest per bucket, for the N most recent buckets). Empty policy keeps all. */
export function applyRetention<T extends { id: string; createdAt: string }>(items: T[], r: Retention): { keep: T[]; remove: T[] } {
  if (!Object.values(r).some((v) => typeof v === 'number')) return { keep: items, remove: [] }
  const sorted = [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const keep = new Set<string>()
  sorted.slice(0, r.keepLast ?? 0).forEach((s) => keep.add(s.id))
  const bucket = (n: number | undefined, key: (d: Date) => string) => {
    if (!n) return
    const seen = new Set<string>()
    for (const s of sorted) {
      const k = key(new Date(s.createdAt))
      if (seen.has(k)) continue
      if (seen.size >= n) break
      seen.add(k)
      keep.add(s.id)
    }
  }
  bucket(r.keepHourly, (d) => d.toISOString().slice(0, 13))
  bucket(r.keepDaily, (d) => d.toISOString().slice(0, 10))
  bucket(r.keepWeekly, isoWeek)
  bucket(r.keepMonthly, (d) => d.toISOString().slice(0, 7))
  return { keep: sorted.filter((s) => keep.has(s.id)), remove: sorted.filter((s) => !keep.has(s.id)) }
}

// ------------------------------------------------------------------ when a retention ends

const HORIZON_MS = 100 * 365 * 864e5
/** The rules that keep one snapshot per period: the period of a time, and the first moment after it (UTC). */
const PERIODS: { rule: keyof Retention; key: (d: Date) => string; end: (d: Date) => number }[] = [
  { rule: 'keepHourly', key: (d) => d.toISOString().slice(0, 13), end: (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours() + 1) },
  { rule: 'keepDaily', key: (d) => d.toISOString().slice(0, 10), end: (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) },
  { rule: 'keepWeekly', key: isoWeek, end: (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 8 - (d.getUTCDay() || 7)) },
  { rule: 'keepMonthly', key: (d) => d.toISOString().slice(0, 7), end: (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1) },
]

/**
 * When each snapshot would go if the backups went on by `cron` from `from`: the run whose retention removes it, counted
 * for every rule that keeps it now, the latest one. The newest snapshot of a period counts as that period's until its
 * end, though a later run would replace it: there are no later ones. null: never (no rules, or in more than 100 years).
 */
export function retentionEnds<T extends { id: string; createdAt: string }>(items: T[], r: Retention, cron: string, from: Date): Map<string, string | null> {
  const never = new Map(items.map((s) => [s.id, null as string | null]))
  if (!Object.values(r).some((v) => typeof v === 'number')) return never
  let schedule: ReturnType<typeof parseSchedule>
  try { schedule = parseSchedule(cron) } catch { return never }
  const after = (ms: number): number => { try { return schedule.next(new Date(ms)).getTime() } catch { return Infinity } } // it never fires again
  /** The times of the first runs, or of the first run of each new period, as far as they are asked for. */
  const runs = (step: (last: number) => number) => {
    const at: number[] = []
    return (n: number): number => { // the n-th, from 1
      while (at.length < n) { const t = step(at.at(-1) ?? NaN); if (!(t - from.getTime() < HORIZON_MS)) return Infinity; at.push(t) }
      return at[n - 1]
    }
  }
  const sorted = [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const end = new Map<string, number>(sorted.map((s) => [s.id, from.getTime()])) // what no rule keeps goes with the next run
  const keep = (id: string, t: number) => end.set(id, Math.max(end.get(id)!, t))
  const run = runs((last) => after(Number.isNaN(last) ? from.getTime() : last))
  sorted.slice(0, r.keepLast ?? 0).forEach((s, i) => keep(s.id, run(r.keepLast! - i)))
  for (const p of PERIODS) {
    const n = r[p.rule]
    if (!n || !sorted.length) continue
    const newest = new Date(sorted[0].createdAt)
    const period = runs((last) => after((Number.isNaN(last) ? Math.max(from.getTime() + 1, p.end(newest)) : p.end(new Date(last))) - 1))
    const seen = new Set<string>()
    for (const s of sorted) {
      const k = p.key(new Date(s.createdAt))
      if (seen.has(k)) continue
      if (seen.size >= n) break
      keep(s.id, period(n - seen.size))
      seen.add(k)
    }
  }
  return new Map([...end].map(([id, t]) => [id, Number.isFinite(t) ? new Date(t).toISOString() : null]))
}
