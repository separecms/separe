// TES-771: the one Inbox (src/inbox/service.ts), review requests and saved view subscriptions (src/inbox/jobs.ts);
// the approval rules have their own file (./approvals.ts). The Inbox belongs to a person: a Studio session or a person's agent credential;
// project tokens are refused (403 inbox_people_only). MCP: list_inbox, call_api on these routes.
// Guide: docs/guides/inbox.md.
//
//   GET  /v1/projects/:pid/inbox                ?tab=needs|updates|mine&snoozed=&done=&unread=&limit=
//   GET  /v1/projects/:pid/inbox/counts         the bell and the Tasks badge
//   GET  /v1/projects/:pid/inbox/events         TES-843: the person's live Inbox (Server-Sent Events: welcome, inbox)
//   POST /v1/projects/:pid/inbox/state          { ids, snoozeUntil?, done?, read? }
//   POST /v1/projects/:pid/inbox/review-requests { dataset?, documentId, users, note? }
//   GET  /v1/projects/:pid/inbox/subscriptions  the saved views the person follows
//   PUT  /v1/projects/:pid/inbox/subscriptions  { dataset?, viewId, on }
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError } from '../../lib/errors.ts'
import { assertWritable } from '../../content/archive.ts'
import { INBOX_TABS, inboxCounts, inboxPulse, inboxTab, inboxPerson, setInboxState, type InboxTab } from '../../inbox/service.ts'
import { INBOX_LIVE, inboxLive, type InboxSubscriber } from '../../inbox/live.ts'
import { can, personOf } from '../../auth/permissions.ts'
import { principalRecheck, sseStream } from '../sse.ts'
import { requestReview, subscribeView, subscriptionsOf } from '../../inbox/jobs.ts'
import { type Env, type Http, type Helpers, queryInt } from './shared.ts'

export function registerInbox(http: Http, app: App, h: Helpers) {
  const acc = (c: Context<Env>) => {
    const a = h.access(c, c.req.param('pid')!)
    if (a.principal.kind === 'anonymous') throw new SepareError(401, 'unauthorized', 'Authentication required', { hint: 'Sign in: the Inbox belongs to a person' })
    h.need(a, 'content:read')
    c.header('Cache-Control', 'private, no-store')
    return a
  }
  const person = (c: Context<Env>) => { const a = acc(c); inboxPerson(a); return a }

  http.get('/v1/projects/:pid/inbox', (c) => {
    const a = person(c)
    const q = c.req.query()
    const tab = (q.tab || 'needs') as InboxTab
    if (!INBOX_TABS.includes(tab)) throw new SepareError(400, 'bad_request', `tab must be one of ${INBOX_TABS.join(', ')}`, { hint: 'needs (what waits for your decision), updates (notifications) or mine (My work)' })
    return c.json(inboxTab(app, a, { tab, snoozed: h.bool(q.snoozed), done: h.bool(q.done), unread: h.bool(q.unread), limit: queryInt(q.limit, { def: 100, max: 200 }) }))
  })
  http.get('/v1/projects/:pid/inbox/counts', (c) => c.json(inboxCounts(app, person(c))))
  // TES-843: the person's Inbox as Server-Sent Events (src/inbox/live.ts): `welcome` and `inbox` carry the person's own
  // counts; the Studio reads its lists again on `inbox`. The reader is checked again on every heartbeat: the same
  // person, still a reader of the project.
  http.get('/v1/projects/:pid/inbox/events', (c) => {
    const a = person(c)
    const userId = inboxPerson(a)
    const hub = inboxLive(app)
    const slot = hub.admit(`user:${userId}`)
    if (!slot) {
      const hint = 'Close Studio tabs you no longer use; GET …/inbox/counts answers the same numbers'
      throw new SepareError(429, 'too_many_connections', `Too many open Inbox streams (at most ${INBOX_LIVE.maxPerUser} per person)`, { details: { limit: INBOX_LIVE.maxPerUser }, hint, headers: { 'Retry-After': '10' } })
    }
    try {
      const current = principalRecheck(app, c, (p) => p)
      const accessNow = () => {
        const pr = current()
        if (!pr) return null
        const now = app.identity.access(pr, a.projectId)
        return personOf(now) === userId && can(now, 'content:read') ? now : null
      }
      return sseStream(c, {
        slot, maxAgeMs: INBOX_LIVE.maxAgeMs, closeEvent: 'reconnect',
        check: () => { try { return !!accessNow() } catch { return false } },
        open: (sink) => {
          let sig = ''
          const refresh = () => {
            const now = accessNow()
            if (!now) return
            const p = inboxPulse(app, now)
            if (p.sig === sig) return
            sig = p.sig
            sink.send('inbox', { type: 'inbox', counts: p.counts, at: new Date().toISOString() })
          }
          const sub: InboxSubscriber = { projectId: a.projectId, userId, refresh, close: sink.close, beat: () => { sink.beat(); try { refresh() } catch { /* the next beat tries again */ } } }
          const unsubscribe = hub.subscribe(sub)
          const first = inboxPulse(app, a)
          sig = first.sig
          sink.send('welcome', { type: 'welcome', counts: first.counts, heartbeatSeconds: INBOX_LIVE.heartbeatMs / 1000, at: new Date().toISOString() })
          return unsubscribe
        },
      })
    } catch (e) { slot.release(); throw e }
  })
  http.post('/v1/projects/:pid/inbox/state', async (c) => c.json(setInboxState(app, person(c), await h.body(c))))
  http.post('/v1/projects/:pid/inbox/review-requests', async (c) => {
    const a = acc(c)
    assertWritable(app.admin, a.projectId)
    return c.json(requestReview(app, a, await h.body(c)))
  })
  http.get('/v1/projects/:pid/inbox/subscriptions', (c) => c.json({ subscriptions: subscriptionsOf(app, person(c)) }))
  http.put('/v1/projects/:pid/inbox/subscriptions', async (c) => c.json(subscribeView(app, person(c), await h.body(c))))
}
