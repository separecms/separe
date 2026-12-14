// TES-771: the rows of the Inbox's Needs you and Updates (screens/inbox/InboxPage): one line per item, its kind, what it
// is about, how long it has waited or when it expires, and the approvals it still needs. The row opens the item (its task
// view, the document, the run); its own buttons snooze it, mark it done, or read or unread. Unread updates are bold.
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { AlarmClock, Bell, Bot, Check, Clock, Eye, ListChecks, MailOpen, Mail, MessageSquareReply, RotateCcw, TriangleAlert, Undo2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { inboxApi, refreshInbox, snoozeChoices, KIND_LABEL, type InboxItem, type InboxView } from '@/lib/inbox'
import { TASK_KIND_LABEL } from '@/components/tasks/AllTasks'
import type { TaskKind } from '@/lib/tasks'
import { fullDate } from '@/lib/time'
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge } from '@/components/app/ToneBadge'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

const ICON: Record<string, typeof Bell> = {
  task: ListChecks, thread: MessageSquareReply, 'review.waiting': ListChecks, 'review.requested': Eye, 'review.reminder': Clock,
  'agents.escalated': Bot, 'agents.goals': Bot, 'agents.run': Bot, 'automations.failed': TriangleAlert, 'views.matched': Eye,
}
export const itemKindLabel = (it: InboxItem): string =>
  it.source === 'task' ? TASK_KIND_LABEL[it.kind as TaskKind] ?? 'Task'
    : it.source === 'thread' ? (it.kind === 'thread.mention' ? 'Mention' : 'Reply')
    : KIND_LABEL[it.kind] ?? (it.kind.startsWith('discussions.') ? 'Discussion' : it.kind === 'notes.updated' ? 'Note' : it.kind === 'content.mention' ? 'Mention' : it.kind === 'comments.mention' ? 'Mention' : 'Reply')

/** The Studio address of an item. */
export const itemHref = (pid: string, it: Pick<InboxItem, 'dataset' | 'path'>) => `/p/${pid}/${encodeURIComponent(it.dataset)}/${it.path}`

export function InboxRows({ items, view, testId }: { items: InboxItem[]; view: InboxView; testId: string }) {
  return <ul className="divide-y rounded-lg border bg-card" data-testid={testId}>{items.map((it) => <InboxRow key={it.id} it={it} view={view} />)}</ul>
}

function InboxRow({ it, view }: { it: InboxItem; view: InboxView }) {
  const p = useProject()
  const qc = useQueryClient()
  const unread = it.tab === 'updates' && !it.readAt
  const Icon = ICON[it.source === 'notification' ? it.kind : it.source] ?? Bell
  const approval = it.task?.approval
  const change = async (c: Parameters<ReturnType<typeof inboxApi>['state']>[1]) => {
    try { await inboxApi(p.pid).state([it.id], c); refreshInbox(qc, p.pid) } catch (e) { toastError(e) }
  }
  const open = () => { if (unread) void inboxApi(p.pid).state([it.id], { read: true }).then(() => refreshInbox(qc, p.pid), () => undefined) }
  return (
    <li className="group flex items-start gap-3 px-3 py-2.5 hover:bg-accent/40" data-testid="inbox-item" data-id={it.id} data-kind={it.kind} data-read={it.tab === 'updates' ? String(!!it.readAt) : undefined}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', it.kind === 'automations.failed' ? 'text-destructive' : unread || it.tab === 'needs' ? 'text-primary' : 'text-muted-foreground')} aria-hidden />
      <Link to={itemHref(p.pid, it)} onClick={open} className="min-w-0 flex-1 space-y-0.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50" data-testid="inbox-item-link">
        <span className={cn('block truncate text-sm', unread || it.tab === 'needs' ? 'font-semibold' : 'text-foreground/90')}>{it.title}{unread && <span className="sr-only"> (unread)</span>}</span>
        {it.summary && <span className="line-clamp-1 block text-xs text-muted-foreground">{it.summary}</span>}
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
          <span>{itemKindLabel(it)}</span>
          <span title={fullDate(it.createdAt)}><TimeAgo date={it.createdAt} /></span>
          {it.expiresAt && <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400"><Clock className="size-3" aria-hidden />expires <TimeAgo date={it.expiresAt} /></span>}
          {it.snoozedUntil && <span className="inline-flex items-center gap-1"><AlarmClock className="size-3" aria-hidden />until {fullDate(it.snoozedUntil)}</span>}
        </span>
      </Link>
      {approval && <ToneBadge tone="info" className="mt-0.5 shrink-0 font-normal tabular-nums" data-testid="inbox-approvals" title={approval.approvers ? `Approvers: ${approval.approvers}` : undefined}>{approval.by.length} of {approval.need} approvals</ToneBadge>}
      <div className="flex shrink-0 items-center gap-0.5">
        {it.tab === 'updates' && view !== 'done' && (
          <IconButton label={unread ? 'Mark read' : 'Mark unread'} onClick={() => void change({ read: unread })} testId="inbox-read-toggle">{unread ? <MailOpen /> : <Mail />}</IconButton>
        )}
        {view === 'snoozed'
          ? <IconButton label="Wake now" onClick={() => void change({ snoozeUntil: null })} testId="inbox-wake"><RotateCcw /></IconButton>
          : view === 'open' && <SnoozeMenu onPick={(at) => void change({ snoozeUntil: at })} />}
        {it.tab === 'updates' && (view === 'done'
          ? <IconButton label="Move back to the Inbox" onClick={() => void change({ done: false })} testId="inbox-undone"><Undo2 /></IconButton>
          : <IconButton label="Done" onClick={() => void change({ done: true })} testId="inbox-done"><Check /></IconButton>)}
      </div>
    </li>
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
            <span className="text-xs text-muted-foreground">{c.at.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
