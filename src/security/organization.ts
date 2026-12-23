// The sign-ins of an organization's own members, for its administrators (Organization settings › Sign-ins). The security
// log is the server's: it holds attempts of everybody, with full addresses. What an administrator of one organization
// may see of it is decided here, never in the Studio:
//
//   - only sign-ins and failed attempts of current members, and only since they joined (SecurityStore.memberSignIns);
//     attempts for unknown accounts and for other people are not listed, and no number counts them
//   - an address as the organization's logs keep it (its IP policy), and never in full: a policy that keeps full
//     addresses covers the organization's own traffic, not the server's sign-ins. No host name, no user agent (only the
//     browser and the system read from it), and no id of the event, the session or the request
//   - the filters are the person, failed attempts and the period. A person the organization does not have answers like a
//     member without events; anything else, an address above all, is refused, so no filter can test a guess
import type { App } from '../server/context.ts'
import { badRequest } from '../lib/errors.ts'
import { readPaging, pageInfo } from '../lib/paging.ts'
import { rangeOut } from '../analytics/filters.ts'
import { deviceOf } from '../identity/device.ts'
import { privateIp } from '../lib/ip-privacy.ts'
import { securityLog } from './log.ts'
import { securitySettings } from './settings.ts'
import { readPeriod } from './report.ts'
import { eventLabel } from './view.ts'
import type { StoredEvent } from './store.ts'

const PARAMETERS = ['range', 'from', 'to', 'tz', 'user', 'result', 'page', 'pageSize', 'sort', 'order']

/** A page of the members' sign-ins (the last 7 days without a period). */
export function organizationSignIns(app: App, organizationId: string, q: Record<string, string | undefined>) {
  const unknown = Object.keys(q).filter((k) => !PARAMETERS.includes(k))
  const hint = `The parameters are ${PARAMETERS.join(', ')}`
  if (unknown.length) throw badRequest(`Unknown parameter ${unknown[0]}`, { parameters: unknown }, hint)
  if (q.result && q.result !== 'all' && q.result !== 'failed') throw badRequest('result must be all or failed', { result: q.result }, 'Pass result=failed for the failed attempts only')
  const { range, from, to } = readPeriod(q.range || q.from || q.to ? q : { ...q, range: '7d' })
  const p = readPaging(q, { sorts: ['time'], defaultPageSize: 50, maxPageSize: 200 })
  const log = securityLog(app)
  log.flush()
  const { events, total } = log.store.memberSignIns(organizationId, { from, to, userId: q.user || null, failed: q.result === 'failed' }, p)
  const people = new Map<string, { id: string; name: string; email: string }>()
  const person = (id: string) => {
    if (!people.has(id)) { const u = app.admin.userById(id); people.set(id, { id, name: u?.name ?? '', email: u?.email ?? '' }) }
    return people.get(id)!
  }
  return {
    signIns: events.map((e) => signInOut(app, organizationId, e, person(e.userId!))), ...pageInfo(p, total),
    range: rangeOut(range), retentionDays: securitySettings(app).retentionDays,
  }
}

function signInOut(app: App, organizationId: string, e: StoredEvent, user: { id: string; name: string; email: string }) {
  const { browser, os } = deviceOf(e.userAgent)
  return { time: e.time, lastTime: e.lastTime, count: e.count, user, result: e.result, label: eventLabel(e), method: e.method, factor: e.factor, client: { browser: e.userAgent ? browser : null, os }, address: shortAddress(app, organizationId, e), country: e.country }
}

/** An address as the organization's logs would keep it that day, shortened at least. */
function shortAddress(app: App, organizationId: string, e: StoredEvent): string | null {
  const mode = app.activity.ipMode?.(null, organizationId) ?? 'truncate'
  return privateIp(e.ip, mode === 'full' ? 'truncate' : mode, app.activity.ipKey(), e.time.slice(0, 10))
}
