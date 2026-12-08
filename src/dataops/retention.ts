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
