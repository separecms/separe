// TES-773: quiet hours of an agent. A run nobody started by hand (an automation, a schedule, a standing goal) that
// would start inside the agent's quiet hours is queued with a due time at their end; a person's run starts at once.
// The hours are local times of the agent's time zone; from after to spans midnight (20:00 to 07:00).
import type { QuietHours } from '../agents.ts'
import { nextScheduleFire } from '../../automations/time.ts'

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/** The local minute of the day in a time zone. */
function localMinute(now: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now))
  const v = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0)
  return v('hour') * 60 + v('minute')
}

/** Whether `now` falls inside the quiet hours. */
export function inQuietHours(q: QuietHours | null | undefined, now: number): boolean {
  if (!q) return false
  const at = localMinute(now, q.timezone)
  const from = minutes(q.from)
  const to = minutes(q.to)
  return from < to ? at >= from && at < to : at >= from || at < to
}

/** When a run started now may begin: the end of the quiet hours (ISO), or null when it may begin now. */
export function quietUntil(q: QuietHours | null | undefined, now: number): string | null {
  if (!q || !inQuietHours(q, now)) return null
  const at = nextScheduleFire({ cron: `${Number(q.to.slice(3, 5))} ${Number(q.to.slice(0, 2))} * * *`, timezone: q.timezone }, now)
  return at ? new Date(at).toISOString() : null
}
