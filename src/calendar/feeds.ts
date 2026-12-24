// TES-501: private iCal feeds of the publishing calendar (000_baseline.sql, table calendar_feeds). A person makes a feed
// for a project and subscribes to its secret URL in a calendar app (which cannot send a token). The secret is stored
// hashed and shown once. Each read of the feed runs the calendar as that person, with the access they have at that
// moment: a removed member, a disabled account or a narrowed role changes the feed at once, and content the person may
// not read is never in it. A feed is read-only; revoking deletes the row (the calendar's Subscribe dialog).
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { User } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { newId, nowIso, randomSecret, sha256 } from '../lib/ids.ts'
import { stmt, runDeferred } from '../store/sqlite/db.ts'
import { can } from '../auth/permissions.ts'
import { personalAccessFresh } from '../auth/sso/reach.ts' // TES-582
import { addDays, localToday } from '../views/relative.ts'
import { calendar, checkCalendarFilter, type CalendarEntry, type CalendarFilter } from './service.ts'
import { toIcal } from './ical.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

export interface CalendarFeed {
  id: string
  projectId: string
  dataset: string
  name: string
  /** The first characters of the secret, to tell feeds apart. */
  prefix: string
  filter: CalendarFilter
  createdAt: string
  lastUsedAt: string | null
}
export const FEED_LIMITS = { perProject: 10, name: 80, daysBack: 30, daysAhead: 365 } as const
const SECRET = /^cal_[A-Za-z0-9_-]{20,80}$/

type Row = { id: string; user_id: string; project_id: string; dataset: string; name: string; token_hash: string; token_prefix: string; filter: string; created_at: string; last_used_at: string | null }
const toFeed = (r: Row): CalendarFeed => {
  let filter: CalendarFilter = {}
  try { filter = JSON.parse(r.filter) } catch { /* an unreadable filter: no filter */ }
  return { id: r.id, projectId: r.project_id, dataset: r.dataset, name: r.name, prefix: r.token_prefix, filter, createdAt: r.created_at, lastUsedAt: r.last_used_at }
}

export class CalendarFeeds {
  app: App
  constructor(app: App) { this.app = app }
  get #db() { return this.app.admin.db }

  /** The feed's address. The secret is part of the path, so it is only ever shown to its owner, once. */
  url(projectId: string, secret: string): string {
    return `${this.app.config.publicUrl}/p/${projectId}/v1/calendar-feed/${secret}.ics`
  }

  /** A person's feeds, in one project or everywhere. */
  list(userId: string, projectId?: string): CalendarFeed[] {
    const rows = (projectId
      ? stmt(this.#db, 'SELECT * FROM calendar_feeds WHERE user_id = ? AND project_id = ? ORDER BY created_at, id').all(userId, projectId)
      : stmt(this.#db, `SELECT * FROM calendar_feeds WHERE user_id = ? AND ${notInTrash()} ORDER BY project_id, created_at, id`).all(userId)) as Row[]
    return rows.map(toFeed)
  }

  /** Make a feed of the calendar of `ctx` (the person's own access there; content:read is checked by the caller). */
  create(user: User, ctx: Ctx, input: { name?: unknown; filter?: unknown }): { feed: CalendarFeed; url: string } {
    if (!can(ctx.access, 'content:read', ctx.ds.name)) throw new SepareError(403, 'forbidden', 'A calendar feed needs content:read in the dataset')
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : `${ctx.project.name} calendar`
    if (name.length > FEED_LIMITS.name || /[\r\n]/.test(name)) throw new SepareError(400, 'bad_request', `name must be one line of up to ${FEED_LIMITS.name} characters`)
    const filter = checkCalendarFilter(input.filter)
    if (filter.view) calendar(this.app).views.get(ctx, filter.view) // 404 unless the person may read the view's type
    const count = stmt(this.#db, 'SELECT COUNT(*) AS n FROM calendar_feeds WHERE user_id = ? AND project_id = ?').get(user.id, ctx.project.id) as { n: number | bigint }
    if (Number(count.n) >= FEED_LIMITS.perProject) {
      throw new SepareError(409, 'too_many_calendar_feeds', `At most ${FEED_LIMITS.perProject} calendar feeds per person and project`, { hint: 'Revoke a feed you no longer use (Account › Calendar feeds, DELETE /v1/calendar/feeds/<id>)' })
    }
    const secret = `cal_${randomSecret(32)}`
    const id = newId('cfd')
    const now = nowIso()
    stmt(this.#db, 'INSERT INTO calendar_feeds (id, user_id, project_id, dataset, name, token_hash, token_prefix, filter, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, user.id, ctx.project.id, ctx.ds.name, name, sha256(secret), secret.slice(0, 10), JSON.stringify(filter), now)
    this.app.activity.record({ action: 'calendar.feed_created', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, target: { type: 'calendar_feed', id, label: name }, details: { filter } })
    return { feed: { id, projectId: ctx.project.id, dataset: ctx.ds.name, name, prefix: secret.slice(0, 10), filter, createdAt: now, lastUsedAt: null }, url: this.url(ctx.project.id, secret) }
  }

  /** Revoke one of the person's own feeds: its URL stops working at once. */
  revoke(user: User, id: string): CalendarFeed {
    const r = stmt(this.#db, 'SELECT * FROM calendar_feeds WHERE id = ? AND user_id = ?').get(id, user.id) as Row | undefined
    if (!r) throw new SepareError(404, 'calendar_feed_not_found', `Calendar feed ${id.slice(0, 80)} not found`, { hint: 'GET /v1/calendar/feeds lists yours' })
    stmt(this.#db, 'DELETE FROM calendar_feeds WHERE id = ?').run(r.id)
    this.app.activity.record({ action: 'calendar.feed_revoked', projectId: r.project_id, dataset: r.dataset, actor: this.app.identity.access({ kind: 'user', user }, r.project_id), target: { type: 'calendar_feed', id: r.id, label: r.name } })
    return toFeed(r)
  }

  /**
   * The feed behind a secret as an iCalendar file, or null when there is none to serve: an unknown or revoked secret,
   * another project, a person who is gone, disabled or no longer reads the dataset. All of them look the same outside.
   */
  render(projectId: string, secret: string, now = Date.now()): { body: string; feed: CalendarFeed } | null {
    if (!SECRET.test(secret)) return null
    const r = stmt(this.#db, 'SELECT * FROM calendar_feeds WHERE token_hash = ?').get(sha256(secret)) as Row | undefined
    if (!r || r.project_id !== projectId) return null
    const user = this.app.admin.userById(r.user_id)
    if (!user || user.status !== 'active') return null
    const project = this.app.admin.project(projectId)
    const ds = project && this.app.admin.dataset(projectId, r.dataset)
    if (!project || !ds) return null
    if (!personalAccessFresh(this.app, user.id, project.organizationId)) return null // TES-582: the organization requires single sign-on and the person did not sign in there lately
    const ctx: Ctx = { project, ds, access: this.app.identity.access({ kind: 'user', user }, projectId) }
    if (!can(ctx.access, 'content:read', ds.name)) return null
    const feed = toFeed(r)
    const svc = calendar(this.app)
    const today = localToday(now, svc.timezone(ctx))
    let entries: CalendarEntry[]
    try {
      entries = svc.list(ctx, { ...feed.filter, from: addDays(today, -FEED_LIMITS.daysBack), to: addDays(today, FEED_LIMITS.daysAhead), limit: 5000 }, now).entries
    } catch (e) {
      // A filter that no longer fits (a deleted saved view, a type out of the person's reach) serves an empty calendar, not an error page.
      if (!(e instanceof SepareError) || e.status >= 500) throw e
      entries = []
    }
    if (!r.last_used_at || now - Date.parse(r.last_used_at) > 10 * 60_000) runDeferred(this.#db, 'UPDATE calendar_feeds SET last_used_at = ? WHERE id = ?', new Date(now).toISOString(), r.id) // TES-460: never fails the feed
    const studio = `${this.app.config.publicUrl}/admin/p/${projectId}/${encodeURIComponent(ds.name)}`
    const body = toIcal(entries, {
      name: feed.name, uidDomain: projectId, now: new Date(now).toISOString(),
      urlOf: (e) => (e.kind === 'release' && e.releaseId ? `${studio}/releases/${encodeURIComponent(e.releaseId)}` : e.documentId && e.type ? `${studio}/content/${encodeURIComponent(e.type)}/${encodeURIComponent(e.documentId)}` : `${studio}/calendar`),
    })
    return { body, feed }
  }
}
