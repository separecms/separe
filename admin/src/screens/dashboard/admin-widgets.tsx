// TES-661: the project admins' widgets of the project dashboard: Project health and Backups. Each one draws what its
// server data provider returns (useWidgetData: GET …/widgets/:id/data, the same an agent reads with get_widget_data)
// inside the shared WidgetCard, with its loading, error and empty states. The server shows them to project admins only
// (src/dashboards/widgets/project.ts); ../../components/dashboard/registry.tsx maps the ids to them.
import { Link } from 'react-router'
import { AlertTriangle, ArrowRight, CheckCircle2, DatabaseBackup, HeartPulse, OctagonAlert } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useWidgetData } from '@/lib/dashboards'
import { ago, fullDate } from '@/lib/time'
import { formatBytes, plural } from '@/lib/format'
import { WidgetCard, widgetRowLinkClass } from '@/components/dashboard/WidgetCard'
import { TONE_TEXT } from '@/lib/tone'
import { cn } from '@/lib/utils'

/** The project's widget data, read from the dataset the dashboard shows. */
function useProjectWidget<T>(widget: string) {
  const p = useProject()
  return useWidgetData<T>('project', p.pid, widget, { dataset: p.ds })
}


interface HealthIssue { id: string; level: 'warning' | 'error'; title: string; detail: string; href: string }

/** Failing emails, webhooks or backups, an archived project: each issue links to the screen that fixes it. */
export function HealthWidget() {
  const p = useProject()
  const q = useProjectWidget<{ status: 'ok' | 'warning' | 'error' | 'setup'; issues: HealthIssue[] }>('health')
  const issues = q.data?.issues ?? []
  return (
    <WidgetCard id="dashboard-health" title="Project health" icon={HeartPulse} flush loading={q.isLoading && 2} error={q.error} onRetry={() => q.refetch()}
      empty={q.data && !issues.length && <span className="flex items-center gap-2" data-testid="dashboard-health-ok"><CheckCircle2 className={cn('size-4 shrink-0', TONE_TEXT.ok)} aria-hidden />Emails, webhooks and backups have no failures.</span>}>
      <ul className="divide-y" data-testid="dashboard-health-issues">
        {issues.map((i) => (
          <li key={i.id}>
            <Link to={p.to(...i.href.split('/'))} className={widgetRowLinkClass}>
              {i.level === 'error' ? <OctagonAlert className="size-4 shrink-0 text-destructive" aria-label="Error" /> : <AlertTriangle className={cn('size-4 shrink-0', TONE_TEXT.warn)} aria-label="Warning" />}
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{i.title}</span><span className="block text-xs [overflow-wrap:anywhere] text-muted-foreground">{i.detail}</span></span>
              <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </WidgetCard>
  )
}

interface BackupsData {
  enabled: boolean; hint: string | null; snapshots: number; failing: number; nextRunAt: string | null
  last: { id: string; createdAt: string; kind: string; label: string | null; bytes: number | null } | null
  schedules: { id: string; name: string; enabled: boolean; lastStatus: string | null; lastError: string | null }[]
}

/** The last snapshot, the next run and failing schedules. */
export function BackupsWidget() {
  const p = useProject()
  const q = useProjectWidget<BackupsData>('backups')
  const d = q.data
  const failing = d?.schedules.filter((s) => s.enabled && s.lastStatus === 'error') ?? []
  return (
    <WidgetCard id="dashboard-backups" title="Backups" icon={DatabaseBackup} link={{ to: p.to('settings', 'data', 'backups'), label: 'Open backups' }}
      loading={q.isLoading && 2} error={q.error} onRetry={() => q.refetch()}>
      {d && (
        <div className="space-y-3 text-sm" data-testid="dashboard-backups-body">
          {!d.enabled && <p className={cn('flex items-start gap-2', TONE_TEXT.warn)}><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />An instance admin turned this project's backups off.</p>}
          <dl className="grid grid-cols-2 gap-3">
            <div className="min-w-0"><dt className="text-xs text-muted-foreground">Last snapshot</dt><dd className="truncate font-medium" title={d.last ? fullDate(d.last.createdAt) : undefined}>{d.last ? ago(d.last.createdAt) : 'None yet'}</dd>{d.last?.bytes != null && <dd className="text-xs text-muted-foreground">{formatBytes(d.last.bytes)}</dd>}</div>
            <div className="min-w-0"><dt className="text-xs text-muted-foreground">Next run</dt><dd className="truncate font-medium" title={d.nextRunAt ? fullDate(d.nextRunAt) : undefined}>{d.nextRunAt ? ago(d.nextRunAt) : 'Not scheduled'}</dd><dd className="text-xs text-muted-foreground">{plural(d.snapshots, 'snapshot')}</dd></div>
          </dl>
          {failing.map((s) => (
            <p key={s.id} className="flex items-start gap-2 text-destructive" data-testid="dashboard-backups-failing"><OctagonAlert className="mt-0.5 size-4 shrink-0" aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">{s.name}</span> failed{s.lastError ? `: ${s.lastError}` : ''}</span></p>
          ))}
          {!d.schedules.length && d.enabled && <p className="text-muted-foreground">No schedule yet. A daily snapshot keeps a copy of every dataset.</p>}
        </div>
      )}
    </WidgetCard>
  )
}
