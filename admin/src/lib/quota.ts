// 0.18 (WS-O2): organization quotas in words. `quota_exceeded` comes as 409 (projects, members, storage) or 429 (API
// requests this month), with details { quota, limit, usage }. describeError (lib/api.ts) uses this for every error
// card and toast; the organization screens show it as QuotaAlert.
import type { ApiError } from './api'

/** "12.3 MB": a storage quota in decimal units (quotas are entered in GB of 1,000,000,000 bytes). */
function quotaBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '–'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let i = 0
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++ }
  return `${i === 0 ? v : v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`
}
export const formatQuotaValue = (quota: string, v: number | null | undefined) => (quota === 'storageBytes' ? quotaBytes(v) : v === null || v === undefined ? '–' : v.toLocaleString('en'))

const NOUN: Record<string, string> = { projects: 'projects', members: 'members', storageBytes: 'storage', apiRequestsPerMonth: 'API requests per month' }

/** `quota_exceeded` in words: the quota, its limit and the usage. Null for any other error. */
export function quotaMessage(e: unknown): { title: string; description: string } | null {
  const err = e as ApiError | null
  if (!err || typeof err !== 'object' || err.code !== 'quota_exceeded') return null
  const d = (err.details ?? {}) as { quota?: string; limit?: number; usage?: number }
  const quota = d.quota ?? 'projects'
  const limit = d.limit !== undefined ? formatQuotaValue(quota, d.limit) : null
  const usage = d.usage !== undefined ? formatQuotaValue(quota, d.usage) : null
  const requests = quota === 'apiRequestsPerMonth'
  const title = !limit ? 'The organization has reached a quota'
    : quota === 'storageBytes' ? `The organization has reached its storage limit of ${limit}`
    : requests ? `The organization has used its ${limit} API requests for this month`
    : `The organization has reached its limit of ${limit} ${NOUN[quota] ?? quota}`
  const used = usage === null ? '' : requests ? `It has made ${usage} requests this month.` : `It uses ${usage} now.`
  const next = requests ? 'Requests are refused until next month, unless the instance administrator raises the limit.' : 'Only the instance administrator can raise the limit; ask them, or free up room first.'
  return { title, description: [used, next].filter(Boolean).join(' ') }
}
