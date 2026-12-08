// TES-517 (B14): the list of a log screen. One component for every log (the email log, the AI log, automation runs,
// webhook deliveries): the filters in a toolbar, the paged DataTable (server paging and sorting from useTableState,
// rows that open their detail page, j / k between rows), and one line that says how long the log is kept, with a link
// to the one place that changes it (Settings › Data retention). A log screen brings its columns, filters and query.
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { Timer } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DataTable, type DataTableProps } from './data-table'

export interface LogListProps<T> extends DataTableProps<T> {
  /** The filters and actions above the list (search, selects, Refresh). */
  toolbar?: ReactNode
  /** A line between the toolbar and the list: the active scope ("Showing emails of run …"). */
  notice?: ReactNode
  /** How long entries are kept ("30 days") and where that is changed; omitted, no line is shown. */
  retention?: { kept: string; to?: string | null }
  testId?: string
  wrapperClassName?: string
}

export function LogList<T>({ toolbar, notice, retention, testId, wrapperClassName, footer, ...table }: LogListProps<T>) {
  const kept = retention && (
    <span className="inline-flex items-center gap-1.5" data-testid="log-retention">
      <Timer className="size-3.5 shrink-0" aria-hidden />Kept for {retention.kept}
      {retention.to && <>{' · '}<Link to={retention.to} className="rounded underline underline-offset-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">Data retention</Link></>}
    </span>
  )
  return (
    <div className={cn('space-y-4', wrapperClassName)} data-testid={testId}>
      {toolbar && <div className="flex flex-wrap items-center gap-2">{toolbar}</div>}
      {notice}
      <DataTable {...table} footer={footer || kept ? <span className="flex flex-wrap items-center gap-x-4 gap-y-1">{kept}{footer}</span> : undefined} />
    </div>
  )
}
