// 0.34 (TES-365): archived months. Events older than the retention period move out of the database into one
// compressed file per month (also copied to the backup targets). This lists them (month, events, size), downloads a
// file, and "Search this month" opens the events view on it with the same filters, read-only.
import { Link, useLocation } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Archive, Download, Lock, Search } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { activityKeys, type ArchiveMonth } from '@/lib/activity'
import { fmtBytes, fmtExact, fmtMonth } from '@/lib/analytics-filters'
import { ago } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/app/common'
import { DataTable, type Column } from '@/components/app/data-table'
import { useActivitySource } from './source'

export function ArchivePanel() {
  const src = useActivitySource()
  const loc = useLocation()
  const q = useQuery({ queryKey: activityKeys.of(src.key, 'archive'), queryFn: () => src.api.archive(), retry: false })
  const denied = q.error instanceof ApiError && q.error.status === 403
  /** The events view on one archived month, keeping the other filters. */
  const searchPath = (month: string) => {
    const qs = new URLSearchParams(loc.search)
    for (const k of ['range', 'from', 'to', 'page', 'live']) qs.delete(k)
    qs.set('archive', month)
    return { pathname: src.path(), search: `?${qs}` }
  }
  const columns: Column<ArchiveMonth>[] = [
    { id: 'month', header: 'Month', primary: true, cell: (m) => <span className="font-medium">{fmtMonth(m.month, true)}</span> },
    ...(src.scope !== 'project' ? [{ id: 'scope', header: 'Of', showFrom: 'sm' as const, className: 'text-xs text-muted-foreground', cell: (m: ArchiveMonth) => (m.scope === 'instance' ? 'The server' : m.scope?.startsWith('org_') ? 'The organization' : src.projectName?.(m.scope ?? '') ?? m.scope ?? '–') }] : []),
    { id: 'events', header: 'Events', align: 'right', className: 'tabular-nums', cell: (m) => fmtExact(m.events) },
    { id: 'size', header: 'Size', align: 'right', showFrom: 'sm', className: 'tabular-nums text-muted-foreground', cell: (m) => fmtBytes(m.bytes) },
    { id: 'targets', header: 'Copied to', showFrom: 'lg', className: 'text-xs text-muted-foreground', cell: (m) => (m.targets.length ? m.targets.join(', ') : 'This server only') },
    { id: 'created', header: 'Archived', showFrom: 'md', className: 'whitespace-nowrap text-xs text-muted-foreground', cell: (m) => (m.createdAt ? ago(m.createdAt) : '–') },
    {
      id: 'actions', header: <span className="sr-only">Actions</span>, align: 'right', cell: (m) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" asChild><Link to={searchPath(m.month)} data-testid={`archive-search-${m.month}`}><Search /><span className="hidden sm:inline">Search this month</span></Link></Button>
          {<Button size="sm" variant="ghost" asChild><a href={src.api.archiveUrl(m)} download aria-label={`Download ${fmtMonth(m.month, true)}`} data-testid={`archive-download-${m.month}`}><Download /><span className="hidden md:inline">Download</span></a></Button>}
        </div>
      ),
    },
  ]
  if (denied) return <EmptyState icon={Lock} title="Admins only" variant="card">Archived activity is available to the admins of this {src.scope === 'instance' ? 'server' : src.scope}.</EmptyState>
  return (
    <div className="space-y-3" data-testid="activity-archive">
      <p className="max-w-3xl text-sm text-muted-foreground">
        Events older than the retention period leave the database and are kept here, one compressed file per month (<span className="font-mono text-xs">.ndjson.gz</span>, one event per line, the export's format).
        {q.data?.retentionDays && (q.data.archiveEnabled
          ? <> Events stay in the database for {q.data.retentionDays} days; archive files are kept {q.data.archiveMonths ? `for ${q.data.archiveMonths} months` : 'forever'}.</>
          : <> Archiving is off: events older than {q.data.retentionDays} days are deleted. Files archived earlier stay {q.data.archiveMonths ? `until they are ${q.data.archiveMonths} months old` : 'until you delete them'}.</>)}
        {q.data?.filtered && <> Downloads hold only the events you may read.</>}
        {src.settingsTab && <> Retention and archiving are in <Link className="underline underline-offset-4" to={src.path('settings')}>Settings</Link>.</>}
      </p>
      <DataTable label="Archived months" columns={columns} rows={q.data?.months} rowKey={(m) => `${m.month}:${m.scope ?? ''}`} itemLabel="months" maxHeight={null}
        loading={q.isLoading} error={denied ? undefined : q.error} onRetry={() => q.refetch()}
        rowProps={(m) => ({ 'data-month': m.month })}
        empty={<EmptyState icon={Archive} title="No archived months yet">Events are archived once they are older than the retention period (90 days by default).</EmptyState>} />
    </div>
  )
}
