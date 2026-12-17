// TES-819: pause every digest of a place at once (a holiday, an incident, a migration), without switching each one
// off. Stored as one setting per place (`digests:paused:<level>[:<id>]` in the meta table, no migration):
//
//   { "until": "2026-12-31T23:00:00.000Z" | null, "by": "usr_…", "at": "2026-12-17T10:00:00.000Z" }
//
// A pause reaches down: the server's (instance admins) pauses every defined digest of the server, an organization's
// pauses its own digests and those of its projects, a project's its own. While a digest is paused its scheduled runs
// are skipped (each person's period rolls into the next digest they get, as with quiet days) and a send by hand is
// refused (409 digests_paused); a test to yourself still works. `until` ends the pause by itself. A person's own daily
// digest (Account › Notifications) is core and never paused here.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import type { DigestLevel, DigestOwner } from './definition.ts'

export interface DigestPause {
  /** The place that paused: this level's own pause, or a level above it. */
  level: DigestLevel
  id: string | null
  /** When the pause ends by itself (null: until someone resumes). */
  until: string | null
  /** Who paused (a user id; null for a token). */
  by: string | null
  at: string
}

const key = (level: DigestLevel, id: string | null) => `digests:paused:${level}${id ? `:${id}` : ''}`

/** The pause stored at one place (null: none, or it ended). */
export function ownPause(app: App, level: DigestLevel, id: string | null, now = Date.now()): DigestPause | null {
  const v = app.admin.settings.get<Record<string, unknown>>(key(level, id))
  if (!isObj(v) || typeof v.at !== 'string') return null
  const until = typeof v.until === 'string' ? v.until : null
  if (until && Date.parse(until) <= now) return null
  return { level, id, until, by: typeof v.by === 'string' ? v.by : null, at: v.at }
}

/** The pause that holds a digest of this place: the server's, then the organization's, then the project's. */
export function pauseFor(app: App, o: Pick<DigestOwner, 'level' | 'projectId' | 'organizationId'>, now = Date.now()): DigestPause | null {
  const instance = ownPause(app, 'instance', null, now)
  if (instance || o.level === 'instance') return instance
  const oid = o.level === 'organization' ? o.organizationId : app.admin.project(o.projectId!)?.organizationId ?? null
  const org = oid ? ownPause(app, 'organization', oid, now) : null
  if (org || o.level === 'organization') return org
  return ownPause(app, 'project', o.projectId, now)
}

/** Pause (`paused: true`, `until` optional) or resume the digests of a place. Returns the place's own pause after the change. */
export function setPause(app: App, o: DigestOwner, body: Record<string, unknown>, by: string | null): { changed: boolean; pause: DigestPause | null } {
  const hint = '{ "paused": true } pauses every digest here until you resume them; { "paused": true, "until": "2026-12-31T08:00:00Z" } until then; { "paused": false } resumes them'
  for (const k of Object.keys(body)) if (!['paused', 'until'].includes(k)) throw new SepareError(400, 'bad_request', `Unknown field "${k}"`, { details: { field: k }, hint })
  if (typeof body.paused !== 'boolean') throw new SepareError(400, 'bad_request', 'paused must be true or false', { hint })
  const id = o.level === 'project' ? o.projectId : o.level === 'organization' ? o.organizationId : null
  const prev = ownPause(app, o.level, id)
  if (!body.paused) {
    if (body.until !== undefined && body.until !== null) throw new SepareError(400, 'bad_request', 'until goes with paused: true', { hint })
    if (!prev) return { changed: false, pause: null }
    app.admin.settings.delete(key(o.level, id))
    return { changed: true, pause: null }
  }
  let until: string | null = null
  if (body.until !== undefined && body.until !== null && body.until !== '') {
    const t = typeof body.until === 'string' ? Date.parse(body.until) : NaN
    if (!Number.isFinite(t)) throw new SepareError(400, 'bad_request', 'until must be an ISO date or time', { details: { field: 'until' }, hint })
    if (t <= Date.now()) throw new SepareError(400, 'bad_request', 'until must be in the future', { details: { field: 'until' }, hint: 'Leave until out to pause until someone resumes the digests' })
    if (t > Date.now() + 366 * 864e5) throw new SepareError(400, 'bad_request', 'until is at most a year ahead', { details: { field: 'until' }, hint: 'Leave until out to pause until someone resumes the digests' })
    until = new Date(t).toISOString()
  }
  if (prev && prev.until === until) return { changed: false, pause: prev }
  const pause: DigestPause = { level: o.level, id, until, by, at: nowIso() }
  app.admin.settings.set(key(o.level, id), { until, by, at: pause.at })
  return { changed: true, pause }
}
