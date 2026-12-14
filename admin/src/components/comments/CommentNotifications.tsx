// TES-521: the person's comment notifications in the project bar (a bell with the unread count): mentions and replies
// (TES-482 N3: and mentions in the text of a page, which open the page at the block)
// in threads they wrote in, newest first, grouped per thread (TES-824). A click opens the document at the comment and marks it read; "Mark all read";
// a link to the email switches (Account › Notifications). TES-482 (N3): always shown, since page
// mentions notify whether or not the comments module is on; while it is off the server lists page mentions only.
// feat/comment-attachments: a "Waiting for me" tab (the comments module on): the open threads of this dataset that wait
// for your answer (docs/guides/comments.md#waiting-for-me), oldest first, with who wrote and how long ago.
// TES-771: the bell is the Updates of the one Inbox (screens/inbox): it also lists the Inbox's notifications (review
// requests, reminders, agent questions, failed automation runs, saved view matches), says how many items wait for the
// person's decision, and opens the Inbox. Unread rows are bold.
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { AtSign, Bell, BellRing, Bot, CheckCheck, ChevronRight, Clock, Eye, FileText, Inbox, ListChecks, MessageSquareReply, NotebookPen, Settings2, TriangleAlert } from 'lucide-react'
import { useProject } from '@/lib/project'
import { refreshInbox, useBellNotifications, useInboxCounts } from '@/lib/inbox' // TES-771
import { groupNotifications, notificationsApi, useWaitingForMe, type CommentNotification, type Thread } from '@/lib/comments'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { BLOCK_PARAM } from '@/lib/links'
import { NOTE_TYPE } from '@/lib/notes' // TES-586
import { ago, fullDate } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { EmptyState } from '@/components/app/layout'
import { cn } from '@/lib/utils'

/** The Studio path of a notification's document: a note opens on the Notes screen (TES-586), anything else in Content. */
const docPath = (pid: string, d: { dataset: string; type: string; id: string }) => d.type === NOTE_TYPE
  ? `/p/${pid}/${encodeURIComponent(d.dataset)}/notes/${encodeURIComponent(d.id)}`
  : `/p/${pid}/${encodeURIComponent(d.dataset)}/content/${encodeURIComponent(d.type)}/${encodeURIComponent(d.id)}`

export function CommentNotifications() {
  const p = useProject()
  const on = p.moduleOn('comments')
  // TES-482 (N3): page mentions notify whether or not comments are on. TES-771: the list is the Inbox's open Updates.
  const q = useBellNotifications(p.pid)
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'all' | 'waiting'>('all')
  const waiting = useWaitingForMe(on)
  const waitingCount = waiting.data?.total ?? 0
  const unread = q.data?.unread ?? 0
  const needs = useInboxCounts(p.pid).data?.needs ?? 0 // TES-771: what waits for the person's decision (the Inbox's Needs you)
  const openInbox = (tab?: string) => { setOpen(false); navigate(`${p.to('inbox')}${tab ? `?tab=${tab}` : ''}`) }
  const goThread = (t: Thread) => {
    setOpen(false)
    navigate(`${docPath(p.pid, { dataset: t.dataset, type: t.documentType, id: t.documentId })}?comment=${encodeURIComponent(t.waiting?.commentId ?? t.id)}`)
  }
  const refresh = () => refreshInbox(qc, p.pid)
  /** Opens a notification; `thread` are the other notifications of its thread, marked read with it (TES-824). */
  const go = (n: CommentNotification, thread: CommentNotification[] = [n]) => {
    setOpen(false)
    const ids = thread.filter((x) => !x.readAt).map((x) => x.id)
    if (ids.length) void notificationsApi(p.pid).read({ ids }).then(refresh, () => undefined)
    // TES-771: an Inbox notification opens its own Studio path (a task, a run, a document, a view).
    if (n.inbox) { navigate(`/p/${p.pid}/${encodeURIComponent(n.document?.dataset ?? p.ds)}/${n.inbox.path}`); return }
    // TES-585: a post in a project discussion opens the discussion at the post.
    if (n.discussion) { navigate(`/p/${p.pid}/${encodeURIComponent(p.ds)}/discussions/${encodeURIComponent(n.discussion.id)}${n.comment ? `?post=${encodeURIComponent(n.comment.id)}` : ''}`); return }
    if (!n.document) return
    // TES-482 (N3): a mention in page text opens the page at its block; a comment opens the comment.
    const at = n.comment ? `?comment=${encodeURIComponent(n.comment.id)}` : n.mention?.block ? `?${BLOCK_PARAM}=${encodeURIComponent(n.mention.block)}` : ''
    navigate(`${docPath(p.pid, n.document)}${at}`)
  }
  const readAll = async () => { try { await notificationsApi(p.pid).read({ all: true }); await refresh() } catch (e) { toastError(e) } }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="relative" aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} data-testid="comment-notifications">
          <Bell />
          {unread > 0 && <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground tabular-nums" data-testid="comment-notifications-count">{unread > 99 ? '99+' : unread}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(24rem,calc(100vw-1rem))] p-0" data-testid="comment-notifications-panel">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <h2 className="flex-1 text-sm font-medium">Notifications</h2>
          {tab === 'all' && <Button variant="ghost" size="sm" disabled={!unread} onClick={() => void readAll()} data-testid="comment-notifications-read-all"><CheckCheck />Mark all read</Button>}
        </div>
        {needs > 0 && (
          <button type="button" onClick={() => openInbox()} data-testid="bell-needs"
            className="flex w-full items-center gap-2.5 border-b px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
            <ListChecks className="size-4 shrink-0 text-primary" aria-hidden />
            <span className="flex-1"><span className="font-semibold tabular-nums">{needs}</span> {needs === 1 ? 'item waits' : 'items wait'} for your decision</span>
            <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
          </button>
        )}
        {on && (
          <div className="border-b px-3 py-2">
            <Tabs value={tab} onValueChange={(v) => setTab(v as 'all' | 'waiting')}>
              <TabsList className="w-full">
                <TabsTrigger value="all" className="flex-1" data-testid="notifications-tab-all">All{unread > 0 && <span className="text-xs text-muted-foreground tabular-nums">{unread}</span>}</TabsTrigger>
                <TabsTrigger value="waiting" className="flex-1 gap-1.5" data-testid="notifications-tab-waiting"><Clock className="size-3.5" aria-hidden />Waiting for me{waitingCount > 0 && <span className="rounded-full bg-primary px-1.5 text-[10px] font-semibold text-primary-foreground tabular-nums" data-testid="waiting-count">{waitingCount > 99 ? '99+' : waitingCount}</span>}</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        )}
        <div className="max-h-[min(28rem,70vh)] overflow-y-auto">
          {tab === 'waiting' && on ? <WaitingList q={waiting} onPick={goThread} />
            : q.error ? <ErrorState size="compact" className="m-3" error={q.error} onRetry={() => q.refetch()} />
            : !q.data ? <div className="space-y-2 p-3" aria-busy="true" aria-label="Loading notifications">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12" />)}</div>
            : !q.data.notifications.length ? <EmptyState size="compact" icon={Bell} title="No notifications" className="py-8">{on ? 'When someone mentions you in a page or a comment, or replies in a thread you wrote in, it shows here.' : 'When someone mentions you in a page, it shows here.'}{p.moduleOn('notes') ? ' So do changes, comments and reminders of notes you follow.' : ''}</EmptyState>
            : (
              <ul className="divide-y">
                {groupNotifications(q.data.notifications).map((g) => <NotificationThread key={g.key} items={g.items} onPick={go} />)}
              </ul>
            )}
        </div>
        <div className="flex gap-1 border-t px-3 py-2">
          <Button variant="ghost" size="sm" className="flex-1 justify-start" onClick={() => openInbox('updates')} data-testid="bell-open-inbox"><Inbox />Open Inbox</Button>
          <Button variant="ghost" size="sm" onClick={() => { setOpen(false); navigate('/account/notifications') }}><Settings2 />Email settings</Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * TES-824: one thread in the bell: its newest notification, and the earlier ones of the same thread (a discussion, a
 * comment thread, a note, a page) behind "N more in this thread". Opening any of them marks the thread read.
 */
function NotificationThread({ items, onPick }: { items: CommentNotification[]; onPick: (n: CommentNotification, thread: CommentNotification[]) => void }) {
  const [expanded, setExpanded] = useState(false)
  const [first, ...rest] = items
  const unread = items.some((x) => !x.readAt)
  return (
    <li data-testid="notification-thread" data-count={items.length}>
      <NotificationRow n={first} unread={unread} onPick={() => onPick(first, items)} />
      {rest.length > 0 && (
        <>
          <Button variant="ghost" size="xs" className="mb-1.5 ml-9 text-muted-foreground" aria-expanded={expanded} onClick={() => setExpanded((x) => !x)} data-testid="notification-thread-more">
            <ChevronRight className={cn('transition-transform', expanded && 'rotate-90')} />{rest.length} more in this thread
          </Button>
          {expanded && <ul className="border-t border-dashed pl-6">{rest.map((n) => <li key={n.id}><NotificationRow n={n} unread={!n.readAt} onPick={() => onPick(n, items)} /></li>)}</ul>}
        </>
      )}
    </li>
  )
}

/** TES-771: the icon of an Inbox notification's kind. */
const INBOX_ICON: Record<string, typeof Bell> = { 'review.waiting': ListChecks, 'review.requested': Eye, 'review.reminder': Clock, 'agents.escalated': Bot, 'agents.goals': Bot, 'agents.run': Bot, 'automations.failed': TriangleAlert, 'views.matched': Eye }

export function NotificationRow({ n, unread, onPick }: { n: CommentNotification; unread: boolean; onPick: () => void }) {
  if (n.inbox) {
    const Icon = INBOX_ICON[n.inbox.kind] ?? Bell
    return (
      <button type="button" onClick={onPick} data-testid="comment-notification" data-reason="inbox" data-kind={n.inbox.kind} data-read={n.readAt ? 'true' : 'false'}
        className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
        <Icon className={cn('mt-0.5 size-4 shrink-0', n.inbox.kind === 'automations.failed' ? 'text-destructive' : 'text-primary')} aria-hidden />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className={cn('block text-sm', unread ? 'font-semibold' : 'text-foreground/90')}>{n.inbox.title}</span>
          {n.inbox.text && <span className="line-clamp-2 block text-xs text-muted-foreground">{n.inbox.text}</span>}
          <time dateTime={n.createdAt} title={fullDate(n.createdAt)} className="block text-xs text-muted-foreground">{ago(n.createdAt)}{!n.readAt && <span className="sr-only">, unread</span>}</time>
        </span>
      </button>
    )
  }
  const author = n.comment?.author ?? n.mention?.author ?? n.note?.author
  const excerpt = n.comment?.excerpt ?? n.mention?.excerpt ?? n.note?.excerpt ?? ''
  return (
    <button type="button" onClick={onPick} data-testid="comment-notification" data-reason={n.reason} data-discussion={n.discussion?.id} data-read={n.readAt ? 'true' : 'false'}
      className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
      {n.reason === 'note' ? (n.note?.kind === 'reminder' ? <BellRing className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /> : n.document?.icon ? <span className="w-4 shrink-0 text-center text-sm leading-5" aria-hidden data-testid="notification-note-icon">{n.document.icon}</span> : <NotebookPen className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />)
        : n.reason === 'text_mention' ? <FileText className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
        : n.reason === 'mention' ? <AtSign className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /> : <MessageSquareReply className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className={cn('block text-sm', unread ? '[&_.font-medium]:font-semibold font-medium' : 'text-foreground/90')}>{n.reason === 'note' && n.note?.kind === 'reminder'
          ? <>Reminder: <span className="font-medium">{n.document?.title}</span></>
          : <><span className="font-medium">{author?.name ?? 'Someone'}</span> {n.discussion ? (n.reason === 'mention' ? 'mentioned you in the discussion' : 'replied in the discussion') : n.reason === 'note' ? (n.note?.kind === 'comment' ? 'commented on' : `updated${n.note?.count ? ` (${n.note.count} saves)` : ''}`) : n.reason === 'text_mention' ? 'mentioned you in' : n.reason === 'mention' ? 'mentioned you on' : 'replied on'} <span className="font-medium">{n.discussion ? `“${n.discussion.title}”` : n.document?.title}</span></>}</span>
        {excerpt && <span className="line-clamp-2 block text-xs text-muted-foreground">{excerpt}</span>}
        <time dateTime={n.createdAt} title={fullDate(n.createdAt)} className="block text-xs text-muted-foreground">{ago(n.createdAt)}{!n.readAt && <span className="sr-only">, unread</span>}</time>
      </span>
    </button>
  )
}

function WaitingList({ q, onPick }: { q: ReturnType<typeof useWaitingForMe>; onPick: (t: Thread) => void }) {
  if (q.error) return <ErrorState size="compact" className="m-3" error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <div className="space-y-2 p-3" aria-busy="true" aria-label="Loading">{[0, 1].map((i) => <Skeleton key={i} className="h-12" />)}</div>
  if (!q.data.threads.length) return <EmptyState size="compact" icon={Clock} title="Nothing waits for you" className="py-8" data-testid="waiting-empty">Threads where someone mentioned you, or answered a thread you started, show here until you reply or resolve them.</EmptyState>
  return (
    <ul className="divide-y" data-testid="waiting-list">
      {q.data.threads.map((t) => (
        <li key={t.id}>
          <button type="button" onClick={() => onPick(t)} data-testid="waiting-item" data-reason={t.waiting?.reason}
            className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
            {t.waiting?.reason === 'mention' ? <AtSign className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden /> : <MessageSquareReply className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />}
            <span className="min-w-0 flex-1 space-y-0.5">
              <span className="block text-sm"><span className="font-medium">{t.waiting?.author.name ?? 'Someone'}</span> {t.waiting?.reason === 'mention' ? 'is waiting for you on' : 'answered your thread on'} <span className="font-medium">{t.documentTitle ?? t.documentId}</span></span>
              {t.waiting?.excerpt && <span className="line-clamp-2 block text-xs text-muted-foreground">{t.waiting.excerpt}</span>}
              {t.waiting && <time dateTime={t.waiting.at} title={fullDate(t.waiting.at)} className="block text-xs text-muted-foreground">Waiting {ago(t.waiting.at).replace(/ ago$/, '')}</time>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
