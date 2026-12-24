// TES-010: releases and scheduled publishing (/p/:pid/:ver/releases/:dataset/…, /p/:pid/:ver/schedules/:dataset/…).
// Reads need content:read. Release and version writes go through the Actions API (sanity.action.release.*,
// sanity.action.document.version.*); single-document schedules need content:publish. Checks live in the release service.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Ctx } from '../../content/service.ts'
import { SepareError, unauthorized } from '../../lib/errors.ts'
import { releases, type ReleaseState } from '../../releases/service.ts'
import { type Env, type Http, type Helpers } from './shared.ts'
import { readPaging, MAX_PAGE_SIZE, pageArray } from '../../lib/paging.ts' // TES-364
import { draftReleaseSummary } from '../../ai/release-summary.ts' // TES-770

/** TES-364: sort keys of the release list. */
const RELEASE_SORTS = ['created', 'title', 'state', 'publishAt', 'publishedAt'] as const

const STATES: ReleaseState[] = ['active', 'scheduled', 'published', 'archived']
const SCHEDULE_STATES = ['scheduled', 'done', 'failed', 'cancelled'] as const

export function registerReleases(http: Http, app: App, h: Helpers) {
  const { body } = h
  const r = http.scope({ base: '/p/:pid/:ver' })
  const svc = releases(app)

  const pctx = (c: Context<Env>): Ctx => {
    const ctx = h.pctx(c)
    if (ctx.access.principal.kind === 'anonymous') throw unauthorized('Releases need a token or a Studio session')
    c.header('Cache-Control', 'private, no-store')
    return ctx
  }
  const states = (v: string | undefined): ReleaseState[] | undefined => {
    if (!v) return undefined
    const list = v.split(',').map((s) => s.trim()).filter(Boolean)
    for (const s of list) if (!STATES.includes(s as ReleaseState)) throw new SepareError(400, 'bad_request', `state must be one of ${STATES.join(', ')}`)
    return list as ReleaseState[]
  }

  // Static paths first: they would otherwise match /releases/:dataset/:id (those ids are reserved).
  r.get('/releases/:dataset/membership', (c) => c.json(svc.membership(pctx(c))))
  r.get('/releases/:dataset/documents/:docId', (c) => c.json(svc.documentReleases(pctx(c), c.req.param('docId'))))

  r.get('/releases/:dataset', (c) => {
    const list = svc.list(pctx(c), { states: states(c.req.query('state')) })
    // TES-364: page / pageSize / sort (created, title, state, publishAt, publishedAt) / order, with `counts` per state of
    // the whole dataset (the Studio's tabs).
    const p = readPaging(c.req.query(), { sorts: RELEASE_SORTS, defaultSort: 'created', defaultPageSize: MAX_PAGE_SIZE })
    const { rows, ...info } = pageArray(list, p, { created: (r) => r.createdAt, title: (r) => r.title, state: (r) => r.state, publishAt: (r) => r.publishAt, publishedAt: (r) => r.publishedAt })
    const counts: Record<string, number> = {}
    for (const r of svc.list(pctx(c), {})) counts[r.state] = (counts[r.state] ?? 0) + 1
    // ?overview=true: what each release of the page does and whether it would publish (validates the open ones).
    if (c.req.query('overview') !== 'true') return c.json({ releases: rows, ...info, counts })
    const more = new Map(svc.overview(pctx(c), rows).map(({ id, ...x }) => [id, x]))
    return c.json({ releases: rows.map((x) => ({ ...x, ...more.get(x.id) })), ...info, counts })
  })
  r.get('/releases/:dataset/:id', (c) => c.json(svc.get(pctx(c), c.req.param('id'))))
  r.get('/releases/:dataset/:id/validation', (c) => c.json(svc.validate(pctx(c), c.req.param('id'))))

  r.get('/releases/:dataset/:id/documents/:docId', (c) => c.json(svc.version(pctx(c), c.req.param('id'), c.req.param('docId'))))
  // TES-770: "Write summary": the AI drafts what the release adds, changes and removes (content:read and ai:use; not
  // stored: sanity.action.release.edit with metadata.summary stores the edited text).
  r.post('/releases/:dataset/:id/summary/draft', async (c) => c.json({ draft: await draftReleaseSummary(app, pctx(c), c.req.param('id')) }))
  // 0.17: release and version writes are actions (POST /data/actions/:dataset, src/releases/actions.ts).

  // Single-document schedules.
  r.get('/schedules/:dataset', (c) => {
    const st = c.req.query('state')?.split(',').filter(Boolean)
    if (st?.some((s) => !(SCHEDULE_STATES as readonly string[]).includes(s))) throw new SepareError(400, 'bad_request', `state must be one of ${SCHEDULE_STATES.join(', ')}`)
    return c.json({ schedules: svc.listSchedules(pctx(c), { documentId: c.req.query('documentId'), states: st as never }) })
  })
  r.post('/schedules/:dataset', async (c) => c.json(svc.scheduleDocument(pctx(c), await body(c)), 201))
  r.delete('/schedules/:dataset/:id', (c) => c.json(svc.cancelSchedule(pctx(c), c.req.param('id'))))

}
