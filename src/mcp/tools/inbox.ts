// TES-771: the one Inbox for agents (src/inbox/): list_inbox is a combined read (tasks, waiting threads, direct asks,
// updates, the person's own work and the counts in one answer); TES-879: update_inbox is its one write (read, unread,
// done, snooze), over POST /v1/projects/:pid/inbox/state. Review requests, saved view subscriptions and the email choice
// per kind are plain routes, reached with call_api (CONTRIBUTING § Agent tools: the budget). The Inbox belongs to the
// person a connection acts for; project tokens are refused (403 inbox_people_only). Approval rules: update_settings
// { section: "approvals" }.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { apiTool, str, bool, strs, pageProps, pageOf } from './_api.ts'
import { INBOX_TABS, inboxCounts, inboxTab, type InboxTab } from '../../inbox/service.ts'

registerToolProvider((tc): Tool[] => {
  const { app } = tc
  return [
    {
      name: 'list_inbox', toolset: 'collaboration', untrustedOutput: true, title: 'My Inbox', group: 'reviews', perm: 'content:read', annotations: { title: 'My Inbox', ...ANN.read },
      description: 'The Inbox of the person you act for. tab needs (default): what waits for them: tasks they may decide (decide_task), threads waiting for their answer, and review requests, agents\' questions and mentions until read; ' +
        'counts.needs is the one number the Studio shows. updates: their notifications (readAt null: unread). mine: their drafts, scheduled publishes, agent runs and asked tasks. Items: id, kind, title, summary, path (Studio), expiresAt, task. counts: true answers only the counts.',
      inputSchema: toolHelpers.obj({ tab: str('needs, updates or mine', { enum: [...INBOX_TABS] }), snoozed: bool('The snoozed items'), done: bool('updates: the done ones'), unread: bool('updates: unread only'),
        ...pageProps('Items', 50, 200), counts: bool('Only the counts') }),
      run: (a, ctx) => {
        if (a.counts === true) return inboxCounts(app, ctx.access)
        const r = inboxTab(app, ctx.access, { tab: (a.tab ?? 'needs') as InboxTab, snoozed: a.snoozed === true, done: a.done === true, unread: a.unread === true, limit: 200 })
        return 'items' in r ? { ...r, ...pageOf(r.items, a, 50, 200), total: r.total } : r
      },
    },
    apiTool(tc, {
      name: 'update_inbox', toolset: 'collaboration', title: 'Update my Inbox', group: 'reviews', perm: 'content:read', ann: 'update',
      description: 'Mark Inbox items (ids from list_inbox) of the person you act for: read (true | false), done (true | false: an update leaves the Inbox), or snoozeUntil (an ISO time; null wakes it). ' +
        'Reading a review request, an agent question or a mention takes it out of Needs you. Their own state only; changes nothing else. Answers { changed, ids }.',
      props: { ids: strs('Inbox item ids (1 to 200)'), read: bool('Mark read (true) or unread (false)'), done: bool('Mark done (true) or bring back (false)'), snoozeUntil: { type: ['string', 'null'], description: 'Snooze until this ISO time; null wakes it' } },
      required: ['ids'],
      call: (a, pid) => ({ method: 'POST', path: `/v1/projects/${pid}/inbox/state`, body: { ids: a.ids, ...(a.read !== undefined ? { read: a.read } : {}), ...(a.done !== undefined ? { done: a.done } : {}), ...(a.snoozeUntil !== undefined ? { snoozeUntil: a.snoozeUntil } : {}) } }),
    }),
  ]
})
