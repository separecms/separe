// TES-771: the one Inbox (GET/POST /v1/projects/:pid/inbox…): what waits for the person's decision (Needs you), what
// happened that concerns them (Updates: the bell's notifications), and My work; snooze, done and read per item; review
// requests; saved view subscriptions; the approval rules (GET/PUT /v1/projects/:pid/approval-rules).
// TES-843: one live stream per project (GET …/inbox/events, useInboxStream in the project layout) keeps the counts,
// the lists, the bell and the Tasks badge current without polling; they poll only while the stream is down.
import { useEffect, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api } from './api'
import { useEventStream } from './live-stream'
import { commentKeys, type CommentNotification } from './comments'
import type { Task } from './tasks'

export type InboxTab = 'needs' | 'updates' | 'mine'
export interface InboxItem {
  id: string
  tab: 'needs' | 'updates'
  source: 'task' | 'thread' | 'notification'
  kind: string
  title: string
  summary: string
  createdAt: string
  readAt?: string | null
  snoozedUntil?: string | null
  expiresAt?: string | null
  /** A Studio path inside the project and dataset (tasks?tab=…, content/<type>/<id>, …). */
  path: string
  dataset: string
  task?: Task
  notification?: CommentNotification
}
export interface InboxList { tab: InboxTab; items: InboxItem[]; total: number; counts: { open: number; unread: number; snoozed: number } }
export interface MyItem { id: string; title: string; summary?: string; at: string; path: string; dataset: string; status?: string }
export interface MyWork { waiting: number; drafts: MyItem[]; scheduled: MyItem[]; runs: MyItem[]; asked: MyItem[] }
export interface InboxCounts { needs: number; tasks: number; threads: number; updates: number; snoozed: number }
export type InboxView = 'open' | 'snoozed' | 'done'

export const RULE_ACTIONS = ['publish', 'schema', 'content', 'call', 'instruction', 'automation', 'knowledge'] as const
export const RISKS = ['low', 'medium', 'high'] as const
export interface ApprovalRule {
  id: string; title?: string; kinds?: string[]; actions?: string[]; types?: string[]; datasets?: string[]; risk?: (typeof RISKS)[number]
  approvers?: { roles?: string[]; users?: string[] }; count?: number
}
export interface ApprovalSettings { rules: ApprovalRule[]; remindAfterHours?: number }
export interface RulesAnswer { approvals: ApprovalSettings; dryRun?: boolean; affected?: { rule: string; tasks: { id: string; title: string }[] }[] }

const enc = encodeURIComponent
export function inboxApi(pid: string) {
  const base = `/v1/projects/${enc(pid)}/inbox`
  return {
    list: (tab: Exclude<InboxTab, 'mine'>, view: InboxView = 'open') => api<InboxList>(base, { query: { tab, snoozed: view === 'snoozed' ? 1 : undefined, done: view === 'done' ? 1 : undefined, limit: 200 } }),
    mine: () => api<{ tab: 'mine'; mine: MyWork }>(base, { query: { tab: 'mine' } }).then((r) => r.mine),
    counts: () => api<InboxCounts>(`${base}/counts`),
    /** Snooze until a time (null wakes it), done (true | false), read (true | false). */
    state: (ids: string[], change: { snoozeUntil?: string | null; done?: boolean; read?: boolean }) => api<{ changed: number }>(`${base}/state`, { method: 'POST', body: { ids, ...change } }),
    requestReview: (b: { dataset: string; documentId: string; users: string[]; note?: string }) =>
      api<{ asked: { id: string; name: string }[]; skipped: { user: string; reason: string }[] }>(`${base}/review-requests`, { method: 'POST', body: b }),
    subscriptions: () => api<{ subscriptions: { viewId: string; type: string; dataset: string }[] }>(`${base}/subscriptions`),
    subscribe: (b: { dataset: string; viewId: string; on: boolean }) => api<{ following: boolean }>(`${base}/subscriptions`, { method: 'PUT', body: b }),
    rules: () => api<RulesAnswer>(`/v1/projects/${enc(pid)}/approval-rules`),
    saveRules: (body: ApprovalSettings, dryRun = false) => api<RulesAnswer>(`/v1/projects/${enc(pid)}/approval-rules`, { method: 'PUT', body: { ...body, dryRun } }),
  }
}

export const inboxKeys = {
  all: (pid: string) => ['inbox', pid] as const,
  list: (pid: string, tab: InboxTab, view: InboxView) => ['inbox', pid, tab, view] as const,
  counts: (pid: string) => ['inbox', pid, 'counts'] as const,
  rules: (pid: string) => ['inbox', pid, 'rules'] as const,
  subscriptions: (pid: string) => ['inbox', pid, 'subscriptions'] as const,
}

// ------------------------------------------------------------------------------------------------ live (TES-843)
/** The projects whose Inbox stream is open in this tab (their queries stop polling). */
const live = new Set<string>()
const watchers = new Set<() => void>()
const setLive = (pid: string, on: boolean) => {
  if (live.has(pid) === on) return
  if (on) live.add(pid); else live.delete(pid)
  for (const w of watchers) w()
}
/** Is the project's Inbox stream open (the Inbox's queries need no polling then)? */
export const useInboxLive = (pid: string) => useSyncExternalStore((cb) => { watchers.add(cb); return () => { watchers.delete(cb) } }, () => live.has(pid))
/** How often an Inbox query polls: never while the stream is open, else every `ms`. */
export const usePoll = (pid: string, ms: number): number | false => (useInboxLive(pid) ? false : ms)

/** Is this browser tab in front? */
const useTabVisible = () => useSyncExternalStore((cb) => { document.addEventListener('visibilitychange', cb); return () => document.removeEventListener('visibilitychange', cb) }, () => document.visibilityState !== 'hidden')

/**
 * TES-843: the project's live Inbox (GET …/inbox/events). `welcome` and `inbox` carry the person's counts; on `inbox`
 * the lists, the bell and Tasks read again. While the stream is down the queries poll as before (60 s and on focus).
 * Only a tab in front holds the stream: a browser opens few connections per server over HTTP/1.1, and every tab already
 * holds the dataset's live stream. A tab that comes back opens it again, and `welcome` brings it up to date.
 */
export function useInboxStream(pid: string, enabled = true) {
  const qc = useQueryClient()
  const visible = useTabVisible()
  const mode = useEventStream(enabled && visible ? () => {
    const counts = (data: string) => qc.setQueryData(inboxKeys.counts(pid), (JSON.parse(data) as { counts: InboxCounts }).counts)
    return {
      url: () => `/v1/projects/${enc(pid)}/inbox/events`,
      on: {
        welcome: (d) => { counts(d); refreshLists(qc, pid) }, // a reconnect may have missed changes
        inbox: (d) => { counts(d); refreshLists(qc, pid) },
      },
      poll: () => qc.invalidateQueries({ queryKey: inboxKeys.counts(pid) }), pollMs: 60_000,
    }
  } : null, pid)
  useEffect(() => { setLive(pid, mode === 'live'); return () => setLive(pid, false) }, [pid, mode])
  return mode
}

/** The lists, the bell and the Tasks badge read again (not the counts: the stream brought them). */
function refreshLists(qc: QueryClient, pid: string) {
  void qc.invalidateQueries({ queryKey: inboxKeys.all(pid), predicate: (q) => q.queryKey[2] !== 'counts' && q.queryKey[2] !== 'rules' && q.queryKey[2] !== 'subscriptions' })
  void qc.invalidateQueries({ queryKey: commentKeys.notifications(pid) })
  void qc.invalidateQueries({ queryKey: ['tasks', pid] })
}

/**
 * The Inbox's numbers (one function on the server, src/inbox/service.ts inboxCounts): `needs` is Needs you (the tab, the
 * sidebar's Inbox badge, the bell's Needs you row, My work); `updates` the unread Updates (the bell's badge). Live from
 * the stream; every 60 s and on focus while it is down.
 */
export const useInboxCounts = (pid: string, enabled = true) => {
  const poll = usePoll(pid, 60_000)
  return useQuery({ queryKey: inboxKeys.counts(pid), queryFn: () => inboxApi(pid).counts(), enabled, refetchInterval: poll, refetchOnWindowFocus: poll !== false, retry: false })
}

/**
 * The bell: the Inbox's open Updates (snoozed and done ones left out), as notifications, and their unread count. The
 * same query as the Inbox page's Updates tab, so the bell, its badge and the tab never disagree.
 */
export const useBellNotifications = (pid: string) => {
  const poll = usePoll(pid, 60_000)
  return useQuery({
    queryKey: inboxKeys.list(pid, 'updates', 'open'), queryFn: () => inboxApi(pid).list('updates'), refetchInterval: poll, refetchOnWindowFocus: poll !== false, retry: false,
    select: (r) => ({ notifications: r.items.flatMap((i) => (i.notification ? [i.notification] : [])), unread: r.counts.unread }),
  })
}

/** After a change: the Inbox, its counts, the bell and the Tasks badge read again. */
export function refreshInbox(qc: QueryClient, pid: string) {
  void qc.invalidateQueries({ queryKey: inboxKeys.all(pid) })
  void qc.invalidateQueries({ queryKey: commentKeys.notifications(pid) })
  void qc.invalidateQueries({ queryKey: ['tasks', pid] })
}

/** Snooze choices: later today (3 hours), tomorrow at 9, next Monday at 9, in a week. */
export function snoozeChoices(now = new Date()): { id: string; label: string; at: Date }[] {
  const at9 = (d: Date) => { const x = new Date(d); x.setHours(9, 0, 0, 0); return x }
  const tomorrow = at9(new Date(now.getTime() + 864e5))
  const monday = at9(new Date(now.getTime() + (((8 - now.getDay()) % 7) || 7) * 864e5))
  return [
    { id: 'later', label: 'Later today', at: new Date(now.getTime() + 3 * 3600e3) },
    { id: 'tomorrow', label: 'Tomorrow', at: tomorrow },
    { id: 'monday', label: 'Next week', at: monday },
    { id: 'week', label: 'In a week', at: at9(new Date(now.getTime() + 7 * 864e5)) },
  ]
}

/** What a notification kind is, in a few words (Updates' filter and the row's label). */
export const KIND_LABEL: Record<string, string> = {
  'review.waiting': 'Needs your decision', 'review.requested': 'Review request', 'review.reminder': 'Reminder',
  'agents.escalated': 'Agent question', 'agents.goals': 'Agent goal report', 'agents.run': 'Agent action',
  'automations.failed': 'Failed automation', 'automations.message': 'Automation', 'views.matched': 'Saved view', // TES-857: a Notify people step
}
