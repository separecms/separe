// TES-824: one row of a dashboard's list of what waits (the organization's home: one row per document, the server's
// taskRowsOf groups its tasks; a project's Needs you, TES-879: one Inbox item): its title, what it needs, how many.
import { Link } from 'react-router'
import { ListChecks } from 'lucide-react'
import { TimeAgo } from '@/components/app/TimeAgo'
import { widgetRowLinkClass } from '@/components/dashboard/WidgetCard'

export interface TaskRowData { id: string; title: string; summary: string; createdAt: string; count?: number }

export function TaskRowLink({ task, to, context }: { task: TaskRowData; to: string; /** Before the summary: the project, or who asked. */ context?: string | null }) {
  const many = (task.count ?? 1) > 1
  return (
    <Link to={to} className={widgetRowLinkClass} data-count={task.count ?? 1}>
      <ListChecks className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{task.title}</span>
        <span className="block truncate text-xs text-muted-foreground">{[context, task.summary, many ? `${task.count} tasks` : null].filter(Boolean).join(' · ')}</span>
      </span>
      <TimeAgo date={task.createdAt} className="shrink-0 text-xs text-muted-foreground" />
    </Link>
  )
}
