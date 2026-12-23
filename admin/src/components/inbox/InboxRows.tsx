// TES-771: the rows of the Inbox's Needs you and Updates (screens/inbox/InboxPage): one line per item, its kind, what it
// is about, how long it has waited or when it expires, and the approvals it still needs. The row opens the item (its task
// view, the document, the run) and marks an update read; its own buttons (on hover and focus) snooze it, mark it done,
// or (TES-853) mark an update read or unread again, whatever its kind (a mention, a reply, a note notice, a review request).
// Unread updates are bold. TES-879: a direct ask in Needs you (a review request, an agent question, a mention) is a
// notification too: opening it marks it read, and it leaves Needs you. An expiry is quiet until its last day (warn), then bad once it has passed.
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { AlarmClock, Bell, Bot, Check, Clock, Eye, ListChecks, Mail, MailOpen, MessageSquareReply, RotateCcw, ShieldAlert, TriangleAlert, Undo2, UserCheck, Workflow } from 'lucide-react'
import { useProject } from '@/lib/project'
import { inboxApi, refreshInbox, snoozeChoices, KIND_LABEL, type InboxItem, type InboxView } from '@/lib/inbox'
import { TASK_KIND_LABEL, taskKindLabel } from '@/components/tasks/AllTasks'
import { levelLabel, type OutsideTask } from '@/lib/approvals' // TES-890
import { shownApproval, type TaskKind } from '@/lib/tasks'
import { dayTime, fullDate } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge, TONE_TEXT } from '@/components/app/ToneBadge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const ICON: Record<string, typeof Bell> = {
  task: ListChecks, thread: MessageSquareReply, 'review.requested': Eye, 'review.decided': UserCheck,
  'agents.escalated': Bot, 'agents.goals': Bot, 'agents.run': Bot, 'automations.failed': TriangleAlert, 'automations.message': Workflow, 'views.matched': Eye,
  'server.signins': ShieldAlert, 'organizations.signins': ShieldAlert,
}
export const itemKindLabel = (it: InboxItem): string =>
  it.source === 'task' ? (it.task ? taskKindLabel(it.task) : TASK_KIND_LABEL[it.kind as TaskKind]) ?? 'Task'
    : it.source === 'thread' ? (it.kind === 'thread.mention' ? 'Mention' : 'Reply')
    : KIND_LABEL[it.kind] ?? (it.kind.startsWith('discussions.') ? 'Discussion' : it.kind === 'notes.updated' ? 'Note' : it.kind === 'content.mention' ? 'Mention' : it.kind === 'comments.mention' ? 'Mention' : 'Reply')

/** The Studio address of an item: in the project, or (a path with a leading slash) outside projects. */
export const itemHref = (pid: string, it: Pick<InboxItem, 'dataset' | 'path'>) => (it.path.startsWith('/') ? it.path : `/p/${pid}/${encodeURIComponent(it.dataset)}/${it.path}`)

export function InboxRows({ items, view, testId }: { items: InboxItem[]; view: InboxView; testId: string }) {
  return <ul className="divide-y rounded-lg border bg-card" data-testid={testId}>{items.map((it) => <InboxRow key={it.id} it={it} view={view} />)}</ul>
}

function InboxRow({ it, view }: { it: InboxItem; view: InboxView }) {
  const p = useProject()
  const qc = useQueryClient()
  const notice = it.source === 'notification' // an update, or an ask in Needs you (TES-879)
  const unread = notice && !it.readAt
  const Icon = ICON[it.source === 'notification' ? it.kind : it.source] ?? Bell
  const approvals = it.task ? shownApproval(it.task) : null // TES-931: to approve or to publish an agent's draft
  const approval = approvals?.a
  const change = async (c: Parameters<ReturnType<typeof inboxApi>['state']>[1]) => {
    try { await inboxApi(p.pid).state([it.id], c); refreshInbox(qc, p.pid) } catch (e) { toastError(e) }
  }
  const open = () => { if (unread) void inboxApi(p.pid).state([it.id], { read: true }).then(() => refreshInbox(qc, p.pid), () => undefined) }
  return (
    <li className="group flex items-start gap-3 px-3 py-2.5 hover:bg-accent/40" data-testid="inbox-item" data-id={it.id} data-kind={it.kind} data-read={notice ? String(!!it.readAt) : undefined}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', it.kind === 'automations.failed' ? 'text-destructive' : unread || it.tab === 'needs' ? 'text-primary' : 'text-muted-foreground')} aria-hidden />
      <Link to={itemHref(p.pid, it)} onClick={open} className="min-w-0 flex-1 space-y-0.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50" data-testid="inbox-item-link">
        <span className={cn('block truncate text-sm', unread || it.tab === 'needs' ? 'font-semibold' : 'text-foreground/90')}>{it.title}{unread && <span className="sr-only"> (unread)</span>}</span>
        {it.summary && <span className="line-clamp-1 block text-xs text-muted-foreground">{it.summary}</span>}
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span>{itemKindLabel(it)}</span>
          {it.outside && it.task && <span data-testid="inbox-item-level">{levelLabel((it.task as OutsideTask).level)}</span>}
          {it.task?.requestedBy?.label && <span data-testid="inbox-item-by">from {it.task.requestedBy.label}</span>}
          <span title={fullDate(it.createdAt)}><TimeAgo date={it.createdAt} /></span>
          {it.expiresAt && <Expiry at={it.expiresAt} />}
          {it.snoozedUntil && <span className="inline-flex items-center gap-1"><AlarmClock className="size-3" aria-hidden />until {fullDate(it.snoozedUntil)}</span>}
        </span>
      </Link>
      {approval && (it.kind !== 'publish_review' || approval.need > 1) && <ToneBadge tone="info" className="mt-0.5 shrink-0 font-normal tabular-nums" data-testid="inbox-approvals" title={approval.approvers ? `Approvers: ${approval.approvers}` : undefined}>{approval.by.length} of {approval.need} approvals{approvals?.publish ? ' to publish' : ''}</ToneBadge>}
      {/* Opening an update marks it read ("Mark all read" is in the header); a row keeps Snooze, Read or Unread and Done, shown on hover and focus. */}
      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 has-[[data-state=open]]:opacity-100">
        {view === 'snoozed'
          ? <IconButton label="Wake now" onClick={() => void change({ snoozeUntil: null })} testId="inbox-wake"><RotateCcw /></IconButton>
          : view === 'open' && <SnoozeMenu onPick={(at) => void change({ snoozeUntil: at })} />}
        {notice && (unread
          ? <IconButton label="Mark read" onClick={() => void change({ read: true })} testId="inbox-read"><MailOpen /></IconButton>
          : <IconButton label="Mark unread" onClick={() => void change({ read: false })} testId="inbox-unread"><Mail /></IconButton>)}
        {notice && (view === 'done'
          ? <IconButton label="Move back to the Inbox" onClick={() => void change({ done: false })} testId="inbox-undone"><Undo2 /></IconButton>
          : <IconButton label="Done" onClick={() => void change({ done: true })} testId="inbox-done"><Check /></IconButton>)}
      </div>
    </li>
  )
}

/** When a task expires: quiet while more than a day is left, warn on its last day, bad once it has passed. */
function Expiry({ at }: { at: string }) {
  const left = Date.parse(at) - Date.now()
  const tone = left <= 0 ? 'bad' : left < 864e5 ? 'warn' : 'plain'
  return (
    <span className={cn('inline-flex items-center gap-1', TONE_TEXT[tone])} data-testid="inbox-item-expires" data-tone={tone} title={fullDate(at)}>
      <Clock className="size-3" aria-hidden />{left <= 0 ? 'expired' : 'expires'} <TimeAgo date={at} />
    </span>
  )
}

function IconButton({ label, onClick, children, testId }: { label: string; onClick: () => void; children: ReactNode; testId: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={label} onClick={onClick} data-testid={testId}>{children}</Button></TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function SnoozeMenu({ onPick, size = 'icon-sm' }: { onPick: (at: string) => void; size?: 'icon-sm' | 'sm' }) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size={size} aria-label="Snooze" data-testid="inbox-snooze"><AlarmClock />{size === 'sm' && 'Snooze'}</Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>Snooze</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>Snooze until</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {snoozeChoices().map((c) => (
          <DropdownMenuItem key={c.id} onSelect={() => onPick(c.at.toISOString())} data-testid={`inbox-snooze-${c.id}`}>
            <span className="flex-1">{c.label}</span>
            <span className="text-xs text-muted-foreground">{dayTime(c.at)}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
