// TES-771: the one Inbox (src/inbox/service.ts), review requests, saved view subscriptions (src/inbox/jobs.ts) and the
// approval rules (src/inbox/rules.ts). The Inbox belongs to a person: a Studio session or a person's agent credential;
// project tokens are refused (403 inbox_people_only). MCP: list_inbox, update_inbox, send_review_request,
// set_view_subscription, update_settings { section: "approvals" }. Guide: docs/guides/inbox.md.
//
//   GET  /v1/projects/:pid/inbox                ?tab=needs|updates|mine&snoozed=&done=&unread=&limit=
//   GET  /v1/projects/:pid/inbox/counts         the bell and the Tasks badge
//   POST /v1/projects/:pid/inbox/state          { ids, snoozeUntil?, done?, read? }
//   POST /v1/projects/:pid/inbox/review-requests { dataset?, documentId, users, note? }
//   GET  /v1/projects/:pid/inbox/subscriptions  the saved views the person follows
//   PUT  /v1/projects/:pid/inbox/subscriptions  { dataset?, viewId, on }
//   GET  /v1/projects/:pid/approval-rules       members read them (the Inbox shows them)
//   PUT  /v1/projects/:pid/approval-rules       admins; { rules, remindAfterHours?, dryRun? }
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError } from '../../lib/errors.ts'
import { assertWritable } from '../../content/archive.ts'
import { INBOX_TABS, inboxCounts, inboxList, inboxPerson, setInboxState, type InboxTab } from '../../inbox/service.ts'
import { requestReview, subscribeView, subscriptionsOf } from '../../inbox/jobs.ts'
import { approvalSettings, DEFAULT_REMIND_AFTER_HOURS, RISKS, RULE_ACTIONS, saveApprovalSettings, taskFacts } from '../../inbox/rules.ts'
import { listTasks } from '../../agent/tasks.ts'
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
    return c.json(inboxList(app, a, { tab, snoozed: h.bool(q.snoozed), done: h.bool(q.done), unread: h.bool(q.unread), limit: queryInt(q.limit, { def: 100, max: 200 }) }))
  })
  http.get('/v1/projects/:pid/inbox/counts', (c) => c.json(inboxCounts(app, person(c))))
  http.post('/v1/projects/:pid/inbox/state', async (c) => c.json(setInboxState(app, person(c), await h.body(c))))
  http.post('/v1/projects/:pid/inbox/review-requests', async (c) => {
    const a = acc(c)
    assertWritable(app.admin, a.projectId)
    return c.json(requestReview(app, a, await h.body(c)))
  })
  http.get('/v1/projects/:pid/inbox/subscriptions', (c) => c.json({ subscriptions: subscriptionsOf(app, person(c)) }))
  http.put('/v1/projects/:pid/inbox/subscriptions', async (c) => c.json(subscribeView(app, person(c), await h.body(c))))

  // ---------------------------------------------------------------- approval rules
  const about = { actions: RULE_ACTIONS, risks: RISKS, defaultRemindAfterHours: DEFAULT_REMIND_AFTER_HOURS }
  http.get('/v1/projects/:pid/approval-rules', (c) => {
    const a = acc(c)
    const s = approvalSettings(app, a.projectId)
    return c.json({ approvals: { ...s, remindAfterHours: s.remindAfterHours ?? DEFAULT_REMIND_AFTER_HOURS }, ...about })
  })
  http.put('/v1/projects/:pid/approval-rules', async (c) => {
    const a = acc(c)
    h.need(a, 'admin')
    const b = await h.body(c)
    const dryRun = h.bool(c.req.query('dryRun')) || (typeof b === 'object' && b !== null && (b as { dryRun?: unknown }).dryRun === true)
    if (!dryRun) assertWritable(app.admin, a.projectId)
    const r = saveApprovalSettings(app, a, b, { dryRun, openTasks: () => listTasks(app, a, { status: 'open', limit: 500 }).tasks.map((t) => ({ id: t.id, title: t.title, facts: taskFacts(t) })) })
    return c.json({ ...r, ...about })
  })
}
