// The notifications module has three parts that send by themselves: the rules (with the automations' messages to
// channels), the digests and the chat app. Each can be paused on its own for a whole place (a holiday, an incident)
// without switching the module off or each rule and digest. One setting per place and part in the meta table:
//
//   notifications:paused:<rules|digests|chat>:<instance|organization|project>[:<id>]
//   { "until": "2026-12-31T23:00:00.000Z" | null, "by": "usr_…" | null, "at": "…", "reason": "upgrade" | null }
//
// A pause reaches down: the server's holds the part everywhere, an organization's its own and that of its projects, a
// project's its own. Each level lifts only its own. `until` ends a pause by itself. `reason: "upgrade"` marks a part
// that was off here while its former module was a switch of its own (migration 113): lifting it needs what turning a
// module on needs (src/auth/agent-boundaries.ts).
//
// While paused: rules match nothing and what waits in the queue stays there; scheduled digests are skipped (each
// person's period rolls into the next one they get); the chat app answers and posts nothing. What a person does by hand
// to check a setup (a channel's test, a digest to yourself, a connection's test) still works. A person's own
// notifications and daily digest (Account › Notifications) are core and never paused here.
import type { App } from '../server/context.ts'
import type { Level, Owner } from '../channels/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { moduleDisabled, moduleEnabled } from '../modules.ts'

export const PARTS = ['rules', 'digests', 'chat'] as const
export type Part = (typeof PARTS)[number]
const PART_TITLES: Record<Part, string> = { rules: 'notification rules', digests: 'digests', chat: 'chat app' }
export type Place = Pick<Owner, 'level' | 'projectId' | 'organizationId'>

export interface Pause {
  part: Part
  /** The place that paused: this level, or one above it. */
  level: Level
  id: string | null
  /** When the pause ends by itself (null: until someone resumes). */
  until: string | null
  /** Who paused (a user id; null for a token or an upgrade). */
  by: string | null
  at: string
  reason: 'upgrade' | null
}
/** This level's own pause, and the one in force (its own, or one above it that only that level lifts). */
export interface PauseState { own: Pause | null; effective: Pause | null }

const keyOf = (part: Part, level: Level, id: string | null) => `notifications:paused:${part}:${level}${id ? `:${id}` : ''}`
const idOf = (o: Place) => (o.level === 'project' ? o.projectId : o.level === 'organization' ? o.organizationId : null)

function stored(app: App, part: Part, level: Level, id: string | null, now: number): Pause | null {
  const v = app.admin.settings.get<Record<string, unknown>>(keyOf(part, level, id))
  if (!isObj(v) || typeof v.at !== 'string') return null
  const until = typeof v.until === 'string' ? v.until : null
  if (until && Date.parse(until) <= now) return null
  return { part, level, id, until, by: typeof v.by === 'string' ? v.by : null, at: v.at, reason: v.reason === 'upgrade' ? 'upgrade' : null }
}
/** The pause stored at this place itself (null: none, or it ended). */
export const ownPause = (app: App, part: Part, o: Place, now = Date.now()): Pause | null => stored(app, part, o.level, idOf(o), now)

/** The pause that holds a part at this place: the server's, then the organization's, then the project's. */
export function pauseFor(app: App, part: Part, o: Place, now = Date.now()): Pause | null {
  const instance = stored(app, part, 'instance', null, now)
  if (instance || o.level === 'instance') return instance
  const oid = o.level === 'organization' ? o.organizationId : app.admin.project(o.projectId!)?.organizationId ?? null
  const org = oid ? stored(app, part, 'organization', oid, now) : null
  if (org || o.level === 'organization') return org
  return stored(app, part, 'project', o.projectId, now)
}
/** A project as a place (null: the server). */
export const placeOf = (projectId: string | null): Place => ({ level: projectId ? 'project' : 'instance', projectId, organizationId: null })

/** Does the chat app work in this project: the module, the AI module its assistant needs, and no pause? */
export const chatOn = (app: App, projectId: string): boolean =>
  moduleEnabled(app, 'notifications', projectId) && moduleEnabled(app, 'ai', projectId) && !pauseFor(app, 'chat', placeOf(projectId))
/** Refuse with the reason chat does not work in a project (null: on the server): a module that is off, or a pause. */
export function requireChat(app: App, projectId: string | null) {
  for (const m of ['notifications', 'ai'] as const) if (!moduleEnabled(app, m, projectId ?? undefined)) throw moduleDisabled(m, projectId ?? undefined)
  const place = placeOf(projectId)
  const p = pauseFor(app, 'chat', place)
  if (p) throw pausedError(p, place.level)
}

/** 409 notifications_paused, for a place of this level. */
export function pausedError(p: Pause, level: Level): SepareError {
  const where = p.level === 'instance' ? 'this server' : p.level === level ? `this ${level}` : `its ${p.level}`
  const paused = p.part === 'chat' ? 'is' : 'are'
  return new SepareError(409, 'notifications_paused', `The ${PART_TITLES[p.part]} of ${where} ${paused} paused${p.until ? ` until ${p.until}` : ''}${p.reason === 'upgrade' ? ': the part was off here before an upgrade joined the modules' : ''}`, {
    details: { pause: p }, hint: p.level === level ? `Resume first: PUT …/notification-pauses { "part": "${p.part}", "paused": false } (Studio: Notifications). A test still works while paused` : `An administrator of the ${p.level === 'instance' ? 'server' : p.level} resumes it; a test still works while paused` })
}

export const pauseStates = (app: App, o: Place): Record<Part, PauseState> =>
  Object.fromEntries(PARTS.map((part) => [part, { own: ownPause(app, part, o), effective: pauseFor(app, part, o) }])) as Record<Part, PauseState>

/** Pause (`paused: true`, `until` optional) or resume one part of a place. Returns whether anything changed and the place's own pause now. */
export function setPause(app: App, o: Place, body: Record<string, unknown>, by: string | null): { part: Part; changed: boolean; pause: Pause | null } {
  const hint = '{ "part": "rules" | "digests" | "chat", "paused": true } pauses it here until you resume it; add "until": "2026-12-31T08:00:00Z" to end the pause by itself; { "part": …, "paused": false } resumes it'
  const bad = (message: string, field: string, h = hint) => new SepareError(400, 'bad_request', message, { details: { field }, hint: h })
  for (const k of Object.keys(body)) if (!['part', 'paused', 'until'].includes(k)) throw bad(`Unknown field "${k}"`, k)
  if (!(PARTS as readonly unknown[]).includes(body.part)) throw bad(`part must be one of ${PARTS.join(', ')}`, 'part')
  if (typeof body.paused !== 'boolean') throw bad('paused must be true or false', 'paused')
  const part = body.part as Part
  const key = keyOf(part, o.level, idOf(o))
  const prev = ownPause(app, part, o)
  if (!body.paused) {
    if (body.until !== undefined && body.until !== null) throw bad('until goes with paused: true', 'until')
    if (!prev) return { part, changed: false, pause: null }
    app.admin.settings.delete(key)
    return { part, changed: true, pause: null }
  }
  let until: string | null = null
  if (body.until !== undefined && body.until !== null && body.until !== '') {
    const t = typeof body.until === 'string' ? Date.parse(body.until) : NaN
    const open = 'Leave until out to pause until someone resumes it'
    if (!Number.isFinite(t)) throw bad('until must be an ISO date or time', 'until')
    if (t <= Date.now()) throw bad('until must be in the future', 'until', open)
    if (t > Date.now() + 366 * 864e5) throw bad('until is at most a year ahead', 'until', open)
    until = new Date(t).toISOString()
  }
  if (prev && prev.until === until) return { part, changed: false, pause: prev }
  const next = { until, by, at: nowIso(), reason: null }
  app.admin.settings.set(key, next)
  return { part, changed: true, pause: { part, level: o.level, id: idOf(o), ...next } }
}
