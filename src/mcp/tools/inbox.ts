// TES-771: the one Inbox for agents (src/inbox/): the person's Needs you, Updates and My work (list_inbox), snooze, done
// and read (update_inbox), review requests (send_review_request), saved view subscriptions (set_view_subscription) and the
// person's notification delivery per kind (get_notification_preferences, update_notification_preferences). The Inbox
// belongs to the person a connection acts for (a personal agent token or an OAuth connection); project tokens are
// refused (403 inbox_people_only). Approval rules: update_settings { section: "approvals" }.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { str, bool, int, strs } from './_api.ts'
import { INBOX_TABS, inboxCounts, inboxList, setInboxState, type InboxTab } from '../../inbox/service.ts'
import { requestReview, subscribeView, subscriptionsOf } from '../../inbox/jobs.ts'
import { notificationSettings, updateNotificationSettings, NOTIFICATION_KINDS } from '../../email/notifications.ts'
import { personOf as accountPrincipal } from '../api.ts'
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'

registerToolProvider((tc): Tool[] => {
  const { app } = tc
  return [
    {
      name: 'list_inbox', toolset: 'collaboration', untrustedOutput: true, title: 'My Inbox', group: 'reviews', perm: 'content:read', annotations: { title: 'My Inbox', ...ANN.read },
      description: 'The Inbox of the person you act for. tab needs (default): what waits for their decision (tasks they may decide, comment threads waiting for an answer; decide tasks with decide_task); ' +
        'updates: notifications (mentions, replies, review requests, reminders, agent questions, failed automation runs, …; readAt null = unread); mine: My work (their drafts with changes, scheduled publishes, agent runs, what they asked others to decide). ' +
        'Each item: id, kind, title, summary, createdAt, path (Studio path), expiresAt, task (needs). snoozed: true lists the snoozed items; done: true the done updates. counts: true returns only the counts (the bell).',
      inputSchema: toolHelpers.obj({ tab: str('needs, updates or mine', { enum: [...INBOX_TABS] }), snoozed: bool('List the snoozed items'), done: bool('updates: list the done ones'), unread: bool('updates: unread only'),
        limit: int('Items (default 100, max 200)', { minimum: 1, maximum: 200 }), counts: bool('Only the counts') }),
      run: (a, ctx) => (a.counts === true ? inboxCounts(app, ctx.access)
        : inboxList(app, ctx.access, { tab: (a.tab ?? 'needs') as InboxTab, snoozed: a.snoozed === true, done: a.done === true, unread: a.unread === true, limit: a.limit ?? 100 })),
    },
    {
      name: 'update_inbox', toolset: 'collaboration', title: 'Snooze, finish or read Inbox items', group: 'reviews', perm: 'content:read', annotations: { title: 'Snooze, finish or read Inbox items', ...ANN.update },
      policyFor: () => ({ group: 'reviews', readOnly: true }), // the person's own Inbox state; it changes no content
      description: 'Change the person\'s own state of Inbox items (ids from list_inbox, up to 200): snoozeUntil (ISO time: the item leaves its tab until then; null wakes it), done (true: the update leaves the Inbox; false brings it back), read (true | false). ' +
        'Deciding a task is decide_task, not this.',
      inputSchema: toolHelpers.obj({ ids: strs('Inbox item ids'), snoozeUntil: { type: ['string', 'null'], description: 'ISO time, or null to wake' }, done: bool('Done (true) or back (false)'), read: bool('Read (true) or unread (false)') }, ['ids']),
      run: (a, ctx) => setInboxState(app, ctx.access, a),
    },
    {
      name: 'send_review_request', toolset: 'collaboration', title: 'Ask people to review a document', group: 'content.write', perm: 'content:read', annotations: { title: 'Ask people to review a document', ...ANN.write },
      description: 'Ask members to review a document: each one who may read it gets a review request in their Inbox (and an email, by their choice). users: user ids or emails (list_members). note: what to look at. ' +
        'Returns asked and skipped (not_a_member, cannot_read).',
      inputSchema: toolHelpers.obj({ documentId: str('Published document id'), dataset: str('Dataset (default: the project\'s)'), users: strs('User ids or emails (1–20)'), note: str('What to look at (up to 500 characters)') }, ['documentId', 'users']),
      run: (a, ctx) => requestReview(app, ctx.access, a),
    },
    {
      name: 'set_view_subscription', toolset: 'collaboration', title: 'Follow a saved view', group: 'content.read', perm: 'content:read', annotations: { title: 'Follow a saved view', ...ANN.update },
      policyFor: () => ({ group: 'content.read', readOnly: true }),
      description: 'Notify the person when a document enters a saved view (list_views): on: true follows it (what matches now is not news), on: false stops. Without viewId: the views they follow.',
      inputSchema: toolHelpers.obj({ viewId: str('View id (list_views)'), dataset: str('Dataset (default: the project\'s)'), on: bool('Follow (true, default) or stop (false)') }),
      run: (a, ctx) => (typeof a.viewId === 'string' && a.viewId ? subscribeView(app, ctx.access, { viewId: a.viewId, dataset: a.dataset, on: a.on !== false }) : { subscriptions: subscriptionsOf(app, ctx.access) }),
    },
    {
      name: 'get_notification_preferences', toolset: 'collaboration', title: 'My notification preferences', group: 'settings', perm: 'content:read', annotations: { title: 'My notification preferences', ...ANN.read },
      description: 'How the person you act for hears about each notification kind by email: kinds [{ id, title, description, delivery: immediate | daily | off, digestible }], digestHour, timeZone. ' +
        'The Inbox shows every notification whatever the choice. Change it with update_notification_preferences.',
      inputSchema: toolHelpers.obj({}),
      run: () => {
        const p = accountPrincipal(tc, true)
        if (p.kind !== 'user') throw new SepareError(403, 'forbidden', 'This credential acts for no person', { hint: 'Use a personal agent token or an OAuth connection' })
        return notificationSettings(app, p.user)
      },
    },
    {
      name: 'update_notification_preferences', toolset: 'collaboration', title: 'Change my notification preferences', group: 'settings', perm: 'content:read', annotations: { title: 'Change my notification preferences', ...ANN.update },
      description: 'Change how the person you act for hears about notification kinds by email: delivery { "<kind>": "immediate" | "daily" | "off" } (daily: one digest a day at digestHour in timeZone; kinds with digestible false take immediate or off). ' +
        'Kinds left out keep their choice. The Inbox shows every notification whatever the choice. Needs a credential with write access; get_notification_preferences lists the kinds.',
      inputSchema: toolHelpers.obj({ delivery: { type: 'object', description: `{ kind: immediate | daily | off }; kinds: ${NOTIFICATION_KINDS.map((k) => k.id).join(', ')}`, additionalProperties: { type: 'string', enum: ['immediate', 'daily', 'off'] } },
        digestHour: { type: ['integer', 'null'], minimum: 0, maximum: 23, description: 'Hour of the daily digest (null: default 8)' }, timeZone: { type: ['string', 'null'], description: 'IANA time zone (null: default)' } }),
      run: (a) => {
        if (a.delivery === undefined && a.digestHour === undefined && a.timeZone === undefined) throw new SepareError(400, 'bad_request', 'Nothing to change', { hint: 'Send delivery { "<kind>": "immediate" | "daily" | "off" }, digestHour or timeZone' })
        if (a.delivery !== undefined && !isObj(a.delivery)) throw new SepareError(400, 'bad_request', 'delivery must be an object of kinds', { hint: '{ "review.waiting": "daily" }' })
        const p = accountPrincipal(tc, false)
        if (p.kind !== 'user') throw new SepareError(403, 'forbidden', 'This credential acts for no person', { hint: 'Use a personal agent token or an OAuth connection' })
        const r = updateNotificationSettings(app, p.user, { ...(a.delivery !== undefined ? { delivery: a.delivery } : {}), ...(a.digestHour !== undefined ? { digestHour: a.digestHour } : {}), ...(a.timeZone !== undefined ? { timeZone: a.timeZone } : {}) })
        app.activity.record({ action: 'user.notifications_updated', actor: { kind: 'user', id: p.user.id, label: p.user.email }, target: { type: 'user', id: p.user.id }, details: { delivery: a.delivery ?? null, digestHour: r.digestHour, timeZone: r.timeZone } })
        return r
      },
    },
  ]
})
