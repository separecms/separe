// TES-684: type locks (src/content/type-lock.ts), the type_locks module (404 module_disabled while it is off: the route
// gate in src/server/http.ts, src/modules.ts ROUTE_RULES).
//
//   GET    /v1/projects/:pid/type-locks          every document type that is locked or has a Studio override (content:read)
//   GET    /v1/projects/:pid/type-locks/:type    one type's lock, also an unlocked one (content:read)
//   PUT    /v1/projects/:pid/type-locks/:type    { locked, until?, note?, dryRun? }: the Studio override (admin)
//   DELETE /v1/projects/:pid/type-locks/:type    remove the override: the schema's options.locked decides again (admin; ?dryRun=true)
//
// MCP: set_type_locked (src/mcp/tools/type-locks.ts); agents read the state with call_api. Activity: type.locked, type.unlocked.
import type { Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import type { Access } from '../../auth/permissions.ts'
import { can, scopeReads } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { freezeBy } from '../../content/freeze.ts'
import { MAX_LOCK_NOTE, MAX_UNLOCK_MS, TYPE_LOCKS_KEY, lockOverrides, newOverride, projectTypeLocks, typeLock, typeLockOf, withOverride, type TypeLock } from '../../content/type-lock.ts'
import { ASSET_TYPES } from '../../schema/builtins.ts'

/** A lock as the API returns it; who locked it and the note only for people and admins (a token without admin sees neither). */
function lockView(app: App, a: Access, l: TypeLock) {
  const title = (() => { try { return app.schemas.get(a.projectId).get(l.type)?.title ?? l.type } catch { return l.type } })()
  const people = can(a, 'admin') || a.principal.kind === 'user' || a.principal.kind === 'personal'
  const o = l.override
  return {
    type: l.type, title, locked: l.locked, source: l.source, schema: l.schema,
    ...(l.unlockedUntil ? { unlockedUntil: l.unlockedUntil } : {}),
    override: o ? { locked: o.locked, ...(o.until ? { until: o.until } : {}), at: o.at, ...(people ? { by: o.by, ...(o.note ? { note: o.note } : {}) } : {}) } : null,
  }
}

/** The document type a lock route names: 404 for an unknown or unreadable one, 422 for a type that cannot be locked. */
function lockableType(app: App, a: Access, type: string) {
  const schema = app.schemas.get(a.projectId)
  const def = schema.documentTypes().find((t) => t.name === type)
  if (!def || !scopeReads(a, type) || ASSET_TYPES.has(type) || type.startsWith('separe.')) {
    throw new SepareError(404, 'not_found', `Document type "${type}" not found`, { hint: `Lockable types: ${schema.documentTypes().filter((t) => !t.form && scopeReads(a, t.name)).map((t) => t.name).join(', ') || 'none'} (GET /v1/projects/${a.projectId}/schema)` })
  }
  if (def.form) throw new SepareError(422, 'type_not_lockable', `"${type}" is a form type: it collects submissions and cannot be locked`, { details: { type }, hint: 'Close the form instead: form.enabled: false in the schema, or switch the Forms module off' })
  return def
}

export function registerTypeLocks(http: Http, app: App, h: Helpers) {
  const { access, need, body, bool } = h
  http.get('/v1/projects/:pid/type-locks', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    c.header('Cache-Control', 'private, no-store')
    const locks = [...projectTypeLocks(app, a.projectId).values()].filter((l) => scopeReads(a, l.type))
    return c.json({ types: locks.map((l) => lockView(app, a, l)), now: new Date().toISOString() })
  })
  http.get('/v1/projects/:pid/type-locks/:type', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    const type = c.req.param('type')
    lockableType(app, a, type)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ lock: lockView(app, a, typeLock(app, a.projectId, type)), now: new Date().toISOString() })
  })

  // Change the Studio override. locked: true locks the type (until an admin unlocks it); locked: false unlocks it, with
  // `until` for a while (the type must be locked, by the schema or the Studio; at most 30 days ahead).
  http.put('/v1/projects/:pid/type-locks/:type', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const type = c.req.param('type')
    const def = lockableType(app, a, type)
    const raw = await body(c)
    const b = isObj(raw) ? raw : {}
    const extra = Object.keys(b).filter((k) => !['locked', 'until', 'note', 'dryRun'].includes(k))
    const shape = 'Send { "locked": true, "note"?: "why" } to lock, { "locked": false } to unlock, or { "locked": false, "until": "2026-12-01T15:00:00Z" } to unlock for a while'
    if (extra.length) throw new SepareError(400, 'bad_request', `Unknown field(s): ${extra.join(', ')}`, { details: { fields: extra }, hint: shape })
    if (typeof b.locked !== 'boolean') throw new SepareError(400, 'bad_request', 'locked must be true or false', { hint: `${shape}. DELETE …/type-locks/${type} returns to the schema's options.locked` })
    if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > MAX_LOCK_NOTE)) throw new SepareError(400, 'bad_request', `note is a text of at most ${MAX_LOCK_NOTE} characters`, { hint: 'For example { "locked": true, "note": "Published policy versions; change them through Legal" }' })
    let until: string | undefined
    if (b.until !== undefined && b.until !== null) {
      if (b.locked) throw new SepareError(400, 'bad_request', 'until goes with locked: false (a temporary unlock)', { hint: shape })
      const t = typeof b.until === 'string' ? Date.parse(b.until) : NaN
      if (!Number.isFinite(t)) throw new SepareError(400, 'bad_request', 'until must be an ISO time, e.g. "2026-12-01T15:00:00Z"', { hint: shape })
      if (t <= Date.now()) throw new SepareError(422, 'until_in_past', `until ${new Date(t).toISOString()} is in the past`, { hint: 'Pick a time in the future, or unlock without until (it stays unlocked until an admin locks it again)' })
      if (t > Date.now() + MAX_UNLOCK_MS) throw new SepareError(422, 'until_too_far', 'A temporary unlock lasts at most 30 days', { details: { maxDays: MAX_UNLOCK_MS / 86_400_000 }, hint: 'Pick an earlier time, or unlock without until' })
      until = new Date(t).toISOString()
      const now = typeLock(app, a.projectId, type)
      if (!now.locked && !now.unlockedUntil) throw new SepareError(409, 'type_not_locked', `"${type}" is not locked, so it cannot be unlocked for a while`, { details: { type }, hint: `Lock it first ({ "locked": true }), or leave it unlocked. GET /v1/projects/${a.projectId}/type-locks/${type} shows its state` })
    }
    const dryRun = bool(c.req.query('dryRun')) || b.dryRun === true
    const before = typeLock(app, a.projectId, type)
    const project = app.project(a.projectId)
    const override = newOverride({ locked: b.locked, until, note: typeof b.note === 'string' ? b.note.trim() : undefined }, freezeBy(a))
    const prev = lockOverrides(project)[type]
    const changed = !prev || prev.locked !== override.locked || (prev.until ?? null) !== (override.until ?? null) || (prev.note ?? '') !== (override.note ?? '')
    if (!dryRun && changed) {
      app.admin.updateProject(a.projectId, { settings: { [TYPE_LOCKS_KEY]: withOverride(project, type, override) } as never })
      const after = typeLock(app, a.projectId, type)
      app.activity.record({ action: after.locked ? 'type.locked' : 'type.unlocked', projectId: a.projectId, actor: a, target: { type: 'type', id: type },
        details: { type, source: after.source, ...(until ? { until } : {}), ...(override.note ? { note: override.note } : {}), was: before.locked } })
    }
    const after = dryRun ? typeLockOf(type, def, changed ? override : prev) : typeLock(app, a.projectId, type)
    return c.json({ dryRun, changed, lock: lockView(app, a, after), previous: lockView(app, a, before) })
  })

  http.delete('/v1/projects/:pid/type-locks/:type', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const type = c.req.param('type')
    const def = lockableType(app, a, type)
    const dryRun = bool(c.req.query('dryRun'))
    const project = app.project(a.projectId)
    const before = typeLock(app, a.projectId, type)
    const changed = !!lockOverrides(project)[type]
    if (!dryRun && changed) {
      const rest = withOverride(project, type, null)
      app.admin.updateProject(a.projectId, { settings: { [TYPE_LOCKS_KEY]: Object.keys(rest).length ? rest : null } as never })
      const after = typeLock(app, a.projectId, type)
      app.activity.record({ action: after.locked ? 'type.locked' : 'type.unlocked', projectId: a.projectId, actor: a, target: { type: 'type', id: type },
        details: { type, source: after.source, reset: true, was: before.locked } })
    }
    const after = dryRun ? typeLockOf(type, def, undefined) : typeLock(app, a.projectId, type)
    return c.json({ dryRun, changed, lock: lockView(app, a, after), previous: lockView(app, a, before) })
  })
}

