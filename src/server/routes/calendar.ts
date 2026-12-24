// TES-501: the publishing calendar (core since TES-888; src/calendar/, docs/guides/calendar.md).
//   GET    /p/:pid/:ver/calendar/:dataset                 the entries of a range, filtered                      (content:read)
//   POST   /p/:pid/:ver/calendar/:dataset/reschedule      { entry, to, timezone?, dryRun? } move an entry       (the write behind it)
//   POST   /p/:pid/:ver/calendar/:dataset/plan            { type, date, title?, lang?, site?, attributes?, dryRun? } a planned draft (content:write on the type)
//   GET    /p/:pid/:ver/calendar-feed/:token              a private iCal feed (`<secret>.ics`; no other credential)
//   GET | POST /v1/projects/:pid/calendar/feeds           the caller's feeds in the project; make one (people only)
//   GET    /v1/calendar/feeds                             the caller's feeds everywhere
//   DELETE /v1/calendar/feeds/:id                         revoke one
// The Studio lists and revokes feeds in the calendar's Subscribe dialog (TES-517 C11). The two account routes let a
// feed be found and revoked over the API, and signing out everywhere revokes a person's feeds too.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import type { User } from '../../store/types.ts'
import { SepareError, unauthorized } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { calendar, CALENDAR_LIMITS, type CalendarQuery } from '../../calendar/service.ts'
import { CalendarFeeds } from '../../calendar/feeds.ts'
import { assertCallerLive } from '../../auth/credential-recovery.ts' // TES-597 (review M1)
import { assertFullSession } from '../../auth/sso/reach.ts' // TES-582
import { userReaches } from '../../auth/permissions.ts'
import { type Env, type Http, type Helpers, checkApiVersion, queryInt } from './shared.ts'

export function registerCalendar(http: Http, app: App, h: Helpers) {
  const { body, bool } = h
  const svc = calendar(app)
  const feeds = new CalendarFeeds(app)
  const r = http.scope({ base: '/p/:pid/:ver' })

  const pctx = (c: Context<Env>): Ctx => {
    const ctx = h.pctx(c)
    if (ctx.access.principal.kind === 'anonymous') throw unauthorized('The calendar needs a token or a Studio session')
    c.header('Cache-Control', 'private, no-store')
    return ctx
  }
  const list = (v: string | undefined) => (v === undefined || v === '' ? undefined : v.split(',').map((s) => s.trim()).filter(Boolean))
  const object = async (c: Context<Env>, hint: string) => {
    const b = await body(c)
    if (!isObj(b)) throw new SepareError(400, 'bad_request', 'Body must be an object', { hint })
    return b
  }

  // ================================================================ the feed (the secret is the credential)
  r.get('/calendar-feed/:token', { fromAnywhere: true }, (c) => {
    checkApiVersion(c.req.param('ver'))
    const m = /^(.+)\.ics$/.exec(c.req.param('token'))
    const out = m ? feeds.render(c.req.param('pid')!, m[1]) : null
    if (!out) throw new SepareError(404, 'not_found', 'Calendar feed not found', { hint: 'The feed link was revoked or mistyped: copy it again from the Studio\'s calendar (Subscribe)' })
    return c.body(out.body, 200, {
      'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'inline; filename="calendar.ics"',
      'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer',
    })
  })

  // ================================================================ the calendar
  r.get('/calendar/:dataset', (c) => {
    const ctx = pctx(c)
    const q = c.req.query()
    const query: CalendarQuery = {
      from: q.from || undefined, to: q.to || undefined, within: q.within || undefined, tz: q.tz || undefined,
      types: list(q.type), sites: list(q.site), languages: list(q.lang), authors: list(q.author), statuses: list(q.status) as never, kinds: list(q.kind) as never,
      releases: list(q.release), view: q.view || undefined,
      ...(q.limit !== undefined && q.limit !== '' ? { limit: queryInt(q.limit, { def: CALENDAR_LIMITS.entries, max: CALENDAR_LIMITS.maxEntries }) } : {}),
      ...(q.page ? { page: queryInt(q.page, { def: 1, max: 100_000 }) } : {}), ...(q.pageSize ? { pageSize: queryInt(q.pageSize, { def: 50, max: CALENDAR_LIMITS.maxEntries }) } : {}),
    }
    return c.json(svc.list(ctx, query))
  })

  r.post('/calendar/:dataset/reschedule', { dryRun: true }, async (c) => {
    const ctx = pctx(c)
    const b = await object(c, 'Body: { "entry": "schedule:sch_…" | "release:<id>" | "planned:<documentId>", "to": "2026-12-01" | "2026-12-01T09:00" | "2026-12-01T09:00:00Z", "timezone"?: "Europe/Bratislava", "dryRun"?: true }')
    return c.json(svc.reschedule(ctx, { entry: b.entry, to: b.to, timezone: b.timezone }, { dryRun: bool(c.req.query('dryRun')) || b.dryRun === true }))
  })

  r.post('/calendar/:dataset/plan', { dryRun: true, whilePaused: true }, async (c) => {
    const ctx = pctx(c)
    const b = await object(c, 'Body: { "type": "post", "date": "2026-12-01", "title"?: "…", "lang"?, "site"?, "attributes"?: { … }, "timezone"?, "dryRun"?: true }')
    const dryRun = bool(c.req.query('dryRun')) || b.dryRun === true
    const out = svc.plan(ctx, b, { dryRun })
    return c.json(out, dryRun ? 200 : 201)
  })


  // ================================================================ feeds: a person's own
  /** A feed belongs to a person. Tokens and agents have their own credentials, and nobody makes a feed as someone else. */
  const person = (c: Context<Env>, write: boolean): User => {
    const p = c.get('principal')
    if (p.kind === 'anonymous') throw unauthorized()
    if (p.kind !== 'user' || p.agent || (write && (p.seeAs || c.get('internal')))) {
      throw new SepareError(403, 'calendar_feed_people_only', 'Only a person signed in to the Studio has calendar feeds', {
        hint: p.kind === 'user' && p.seeAs ? 'Exit "See as another user" first: a feed is made and revoked by its owner' : 'Tokens and agents read the calendar with their own credential: GET /p/<project>/v1/calendar/<dataset> (MCP list_calendar)',
      })
    }
    return p.user
  }
  const view = (f: ReturnType<CalendarFeeds['list']>[number]) => {
    const project = app.admin.project(f.projectId)
    return { ...f, projectName: project?.name ?? f.projectId, active: !!project }
  }

  http.get('/v1/projects/:pid/calendar/feeds', (c) => {
    const a = h.access(c, c.req.param('pid'))
    h.need(a, 'content:read')
    const user = person(c, false)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ feeds: feeds.list(user.id, a.projectId).map(view) })
  })
  http.post('/v1/projects/:pid/calendar/feeds', async (c) => {
    const a = h.access(c, c.req.param('pid'))
    h.need(a, 'content:read')
    const user = person(c, true)
    const b = await object(c, 'Body: { "dataset"?: "production", "name"?: "Editorial calendar", "filter"?: { types?, sites?, languages?, authors?, statuses?, kinds?, releases?, view? } }')
    const project = app.project(a.projectId)
    const ds = app.dataset(project, typeof b.dataset === 'string' && b.dataset ? b.dataset : undefined)
    h.need(a, 'content:read', ds.name)
    assertCallerLive(c, app) // TES-597 (review M1): a feed URL is a lasting credential too
    const out = feeds.create(user, { project, ds, access: a }, { name: b.name, filter: b.filter })
    c.header('Cache-Control', 'private, no-store')
    return c.json({ feed: view(out.feed), url: out.url }, 201)
  })
  /** TES-582: a session limited to one organization sees and revokes the feeds of its projects only. */
  const reached = (user: User, f: { projectId: string }) => userReaches(user, app.identity.orgs.ofProject(f.projectId))
  http.get('/v1/calendar/feeds', (c) => {
    const user = person(c, false)
    c.header('Cache-Control', 'private, no-store')
    return c.json({ feeds: feeds.list(user.id).filter((f) => reached(user, f)).map(view) })
  })
  http.delete('/v1/calendar/feeds/:id', (c) => {
    const user = person(c, true)
    if (feeds.list(user.id).some((f) => f.id === c.req.param('id') && !reached(user, f))) assertFullSession(app, user)
    const f = feeds.revoke(user, c.req.param('id'))
    return c.json({ ok: true, revoked: f.id })
  })
}
