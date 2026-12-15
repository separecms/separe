// TES-835: two-factor authentication required by policy (src/auth/two-factor-policy.ts, src/server/routes/two-factor.ts).
import { api } from './api'
import { formatDate } from './time'
import type { Tone } from './tone'

export type TwoFactorState = 'not_required' | 'on' | 'grace' | 'overdue'
export type PolicyLevel = 'instance' | 'organization' | 'project'

/** What the policies ask of the person signed in (GET /v1/auth/me › twoFactorPolicy, GET /v1/auth/two-factor). */
export interface TwoFactorRequirement {
  required: boolean; enabled: boolean; state: TwoFactorState
  deadline: string | null; daysLeft: number | null
  sources: { level: PolicyLevel; id: string | null; name: string; roles: string[] | null; graceDays: number; deadline: string }[]
  snoozedUntil: string | null; prompt: boolean
}

export interface TwoFactorPolicy { required: boolean; roles: string[] | null; graceDays: number; since: string | null; updatedAt: string | null; updatedBy: string | null; /** TES-846: the demo's policy (its grace period starts again every third of it) */ demo?: boolean }
export interface TwoFactorPerson { id: string; email: string; name: string; role: string | null; roleId: string | null; twoFactor: boolean; covered: boolean; deadline: string | null; state: TwoFactorState; snoozedUntil: string | null; remindedAt: string | null }
export interface TwoFactorCounts { people: number; twoFactorOn: number; twoFactorOff: number; covered: number; coveredOff: number; overdue: number }
export interface TwoFactorLevelView {
  level: PolicyLevel; id: string | null; name: string
  policy: TwoFactorPolicy; roleOptions: { id: string; name: string }[]
  counts: TwoFactorCounts; people: TwoFactorPerson[]; truncated: boolean
  dryRun?: boolean; changed?: boolean
}
export interface PolicyChange { required: boolean; roles?: string[] | null; graceDays?: number; dryRun?: boolean }
export interface ReminderResult { dryRun?: boolean; sent: { id: string; email: string; required: boolean; deadline: string | null }[]; skipped: { id: string; email?: string; reason: 'not_here' | 'two_factor_on' | 'reminded_recently' }[] }

/** The API base of a level: '/v1/instance', '/v1/organizations/<id>' or '/v1/projects/<id>'. */
export const levelBase = (level: PolicyLevel, id?: string | null) => level === 'instance' ? '/v1/instance' : `/v1/${level === 'organization' ? 'organizations' : 'projects'}/${encodeURIComponent(id ?? '')}`
export const twoFactorKey = (level: PolicyLevel, id?: string | null) => ['two-factor', level, id ?? ''] as const

export const twoFactorApi = {
  level: (base: string) => api<TwoFactorLevelView>(`${base}/two-factor`),
  change: (base: string, body: PolicyChange) => api<TwoFactorLevelView>(`${base}/two-factor`, { method: 'PATCH', body }),
  remind: (base: string, body: { userIds?: string[]; dryRun?: boolean }) => api<ReminderResult>(`${base}/two-factor/reminders`, { body }),
  mine: () => api<TwoFactorRequirement>('/v1/auth/two-factor'),
  remindLater: () => api<TwoFactorRequirement>('/v1/auth/two-factor/remind-later', { method: 'POST' }),
}

/** The deadline as a date, in the Studio's date format. */
export const deadlineDate = (iso: string | null) => (iso ? formatDate(iso, { day: 'numeric', month: 'long', year: 'numeric' }) : '')
export const daysText = (n: number | null) => (n === null ? '' : n <= 0 ? 'less than a day left' : `${n} day${n === 1 ? '' : 's'} left`)
/** TES-846: days left before a deadline, a started day counting as one (day one of 90 shows 90), as the server counts them. */
export const daysLeft = (deadline: string | null) => (deadline ? Math.max(0, Math.ceil((Date.parse(deadline) - Date.now()) / 86_400_000)) : null)
/**
 * The chip of a members list for a person whom a policy requires to have two-factor authentication and who lacks it:
 * only the exception is shown, a warning during the grace period ("2FA: 4 days left"), an error after it.
 */
export function twoFactorChip(m: { twoFactor?: boolean; twoFactorRequired?: { state: TwoFactorState; deadline: string | null } }): { label: string; tone: Tone; title: string } | null {
  if (m.twoFactor !== false) return null
  const r = m.twoFactorRequired
  if (!r) return null // nobody requires it: not an exception
  if (r.state === 'overdue') return { label: '2FA off, overdue', tone: 'bad', title: 'The grace period has ended: they set it up at their next sign-in' }
  return { label: `2FA: ${daysText(daysLeft(r.deadline))}`, tone: 'warn', title: `Required by a policy; set it up by ${deadlineDate(r.deadline)}` } // TES-846: short, it shares the Status column
}
