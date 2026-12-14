// TES-771: the one Inbox for agents (src/inbox/): list_inbox is a combined read (tasks, waiting threads, notifications,
// the person's own work and the counts in one answer). Snooze, done and read, review requests, saved view subscriptions
// and the email choice per kind are plain routes, reached with call_api (CONTRIBUTING § Agent tools: the budget). The
// Inbox belongs to the person a connection acts for; project tokens are refused (403 inbox_people_only). Approval
// rules: update_settings { section: "approvals" }.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { str, bool, pageProps, pageOf } from './_api.ts'
import { INBOX_TABS, inboxCounts, inboxTab, type InboxTab } from '../../inbox/service.ts'

registerToolProvider((tc): Tool[] => {
  const { app } = tc
  return [
    {
      name: 'list_inbox', toolset: 'collaboration', untrustedOutput: true, title: 'My Inbox', group: 'reviews', perm: 'content:read', annotations: { title: 'My Inbox', ...ANN.read },
      description: 'The Inbox of the person you act for. tab needs (default): tasks they may decide (decide_task) and threads waiting for their answer; updates: their notifications (readAt null: unread); ' +
        'mine: their drafts, scheduled publishes, agent runs and the tasks they asked for. Items: id, kind, title, summary, path (Studio), expiresAt, task. counts: true answers only the counts. ' +
        'Snooze, done, read: call_api POST /v1/projects/:pid/inbox/state { ids, snoozeUntil | done | read }.',
      inputSchema: toolHelpers.obj({ tab: str('needs, updates or mine', { enum: [...INBOX_TABS] }), snoozed: bool('The snoozed items'), done: bool('updates: the done ones'), unread: bool('updates: unread only'),
        ...pageProps('Items', 50, 200), counts: bool('Only the counts') }),
      run: (a, ctx) => {
        if (a.counts === true) return inboxCounts(app, ctx.access)
        const r = inboxTab(app, ctx.access, { tab: (a.tab ?? 'needs') as InboxTab, snoozed: a.snoozed === true, done: a.done === true, unread: a.unread === true, limit: 200 })
        return 'items' in r ? { ...r, ...pageOf(r.items, a, 50, 200), total: r.total } : r
      },
    },
  ]
})
