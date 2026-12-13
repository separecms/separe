// TES-518, TES-640: the widgets of the instance dashboard (All organizations, the superadmin's). Each one draws
// what its server data provider returns (useWidgetData: GET /v1/dashboards/instance/server/widgets/:id/data, the same an
// agent reads with get_widget_data); ../../components/dashboard/registry.tsx maps the ids
// (src/dashboards/widgets/instance.ts) to them. Each links to its Admin screen for the details and the fixes.
import { Link } from 'react-router'
import { AlertTriangle, ArrowRight, CheckCircle2, CircleArrowUp, DatabaseBackup, HardDrive, HeartPulse, OctagonAlert, ShieldAlert } from 'lucide-react'
import { CHECK_STATUS, type StudioLink } from '@/lib/health'
import { useWidgetData } from '@/lib/dashboards'
import { ago, fullDate } from '@/lib/time'
import { formatBytes, plural } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { WidgetCard, widgetRowLinkClass } from '@/components/dashboard/WidgetCard'
import { TimeAgo } from '@/components/app/TimeAgo'

export { ServerGettingStarted as InstanceServerSetupWidget } from '@/components/onboarding/GettingStarted'

/** The instance widgets read the server itself (checks, backup runs): fresh for five minutes, no refetch on focus. */
const useInstanceWidget = <T,>(widget: string) => useWidgetData<T>('instance', null, widget, { staleTime: 5 * 60_000 })

interface HealthData { ok: boolean; version: string; checkedAt: string; summary: Record<string, number>; problems: { id: string; title: string; status: 'warn' | 'fail'; message: string; hint: string | null; screen?: StudioLink | null }[] }

/** The server's own checks without outbound calls: what passes and what warns or fails. */
export function InstanceHealthWidget() {
  const q = useInstanceWidget<HealthData>('instance-health')
  const d = q.data
  return (
    <WidgetCard id="instance-health" title="Server health" icon={HeartPulse} flush link={{ to: '/instance/health', label: 'Health' }}
      hint={d && <span className="tabular-nums">{plural(d.summary.ok ?? 0, 'check')} pass</span>}
      loading={q.isLoading && 3} error={q.error} onRetry={() => q.refetch()}
      empty={d && !d.problems.length && <span className="flex items-center gap-2" data-testid="instance-health-ok"><CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden />Every check passes.</span>}>
      <ul className="divide-y" data-testid="instance-health-problems">
        {d?.problems.slice(0, 5).map((c) => {
          const S = CHECK_STATUS[c.status]
          return (
          <li key={c.id}>
            <Link to={c.screen?.path ?? '/instance/health'} className={widgetRowLinkClass}>
              <S.icon className={cn('size-4 shrink-0', S.text)} aria-label={S.label} />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{c.title}</span><span className="block text-xs [overflow-wrap:anywhere] text-muted-foreground">{c.message}</span></span>
              <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </li>
          )
        })}
      </ul>
      {d && d.problems.length > 5 && <p className="border-t px-4 py-2 text-xs text-muted-foreground sm:px-5">{plural(d.problems.length - 5, 'more check')} on the Health page</p>}
    </WidgetCard>
  )
}

interface UpdatesData { current: string; latest: string | null; updateAvailable: boolean; status: 'off' | 'ok' | 'unavailable'; message: string; checked: boolean; checkedAt: string | null; nextCheckAt: string | null; security: boolean; highlights: string[]; releaseNotesUrl: string | null; currentDeprecated: string | null }

/** The running version and, from the daily check, the newest release. */
export function UpdatesWidget() {
  const q = useInstanceWidget<UpdatesData>('updates')
  const d = q.data
  return (
    <WidgetCard id="instance-updates" title="Updates" icon={CircleArrowUp} link={{ to: '/instance/updates', label: 'Updates' }}
      loading={q.isLoading && 2} error={q.error} onRetry={() => q.refetch()}>
      {d && (
        <div className="space-y-2 text-sm" data-testid="instance-updates-body">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-muted-foreground">Running</span><span className="font-mono font-medium">{d.current}</span>
            {d.updateAvailable && d.latest && <><ArrowRight className="size-3.5 self-center text-muted-foreground" aria-hidden /><span className="font-mono font-medium">{d.latest}</span></>}
            {d.security && <Badge variant="destructive" className="gap-1 font-normal"><ShieldAlert className="size-3" aria-hidden />Security fixes</Badge>}
          </p>
          <p className="text-muted-foreground">
            {d.updateAvailable ? 'A newer release is out. Server admin › Updates has the steps for this installation.'
              : d.status === 'ok' ? 'This is the newest release.'
              : d.status === 'off' ? 'The update check is off (SEPARE_UPDATE_CHECK=0).'
              : !d.checked ? <span data-testid="instance-updates-unchecked">Not checked yet. {d.nextCheckAt ? <>The daily check runs <TimeAgo date={d.nextCheckAt} />; </> : 'The server checks once a day; '}Server admin › Updates checks now.</span>
              : d.message}
            {d.checkedAt && <span className="text-xs" title={fullDate(d.checkedAt)}> Checked {ago(d.checkedAt)}.</span>}
          </p>
          {d.currentDeprecated && <p className="text-amber-700 dark:text-amber-400">This version is deprecated: {d.currentDeprecated}</p>}
          {d.highlights.length > 0 && <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">{d.highlights.map((x) => <li key={x}>{x}</li>)}</ul>}
        </div>
      )}
    </WidgetCard>
  )
}

interface BackupsData {
  server: { running: boolean; last: { status: string; at: string; bytes: number | null; error: string | null } | null; lastSuccessAt: string | null; nextRunAt: string | null; failingStreak: number; warnings: { code: string; message: string }[] }
  projects: { projects: number; off: number; failing: number; unscheduled: number; paused?: number } | null
}

/** The server backup and the projects' backups at a glance. */
export function InstanceBackupsWidget() {
  const q = useInstanceWidget<BackupsData>('backups')
  const d = q.data
  const s = d?.server
  const failed = !!s?.last && s.last.status === 'error'
  return (
    <WidgetCard id="instance-backups" title="Backups" icon={DatabaseBackup} link={{ to: '/instance/backups', label: 'Backups' }}
      loading={q.isLoading && 2} error={q.error} onRetry={() => q.refetch()}>
      {d && s && (
        <div className="space-y-3 text-sm" data-testid="instance-backups-body">
          <dl className="grid grid-cols-2 gap-3">
            <div className="min-w-0"><dt className="text-xs text-muted-foreground">Last server backup</dt>
              <dd className={cn('truncate font-medium', failed && 'text-destructive')} title={s.last ? fullDate(s.last.at) : undefined}>{s.running ? 'Running now' : s.last ? `${failed ? 'Failed ' : ''}${ago(s.last.at)}` : 'None yet'}</dd>
              {s.last?.bytes != null && !failed && <dd className="text-xs text-muted-foreground">{formatBytes(s.last.bytes)}</dd>}</div>
            <div className="min-w-0"><dt className="text-xs text-muted-foreground">Next run</dt><dd className="truncate font-medium" title={s.nextRunAt ? fullDate(s.nextRunAt) : undefined}>{s.nextRunAt ? ago(s.nextRunAt) : 'Not scheduled'}</dd></div>
          </dl>
          {s.failingStreak > 1 && <p className="flex items-start gap-2 text-destructive"><OctagonAlert className="mt-0.5 size-4 shrink-0" aria-hidden />{s.failingStreak} server backups in a row failed{s.last?.error ? `: ${s.last.error}` : '.'}</p>}
          {s.warnings.slice(0, 2).map((w) => <p key={w.code} className="flex items-start gap-2 text-amber-700 dark:text-amber-400"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden /><span className="min-w-0 [overflow-wrap:anywhere]">{w.message}</span></p>)}
          {d.projects && (
            <p className="text-muted-foreground" data-testid="instance-backups-projects">
              Projects: {plural(d.projects.projects, 'project')}
              {d.projects.failing > 0 && <span className="text-destructive">, {d.projects.failing} failing</span>}
              {d.projects.unscheduled > 0 && `, ${d.projects.unscheduled} without a schedule`}
              {(d.projects.paused ?? 0) > 0 && `, ${d.projects.paused} with schedules paused`}
              {d.projects.off > 0 && `, ${d.projects.off} off`}.
            </p>
          )}
        </div>
      )}
    </WidgetCard>
  )
}

interface DiskInfo { path: string; totalBytes: number | null; freeBytes: number | null; freePercent: number | null; warn?: boolean }
interface StorageData { data: DiskInfo; backups: DiskInfo | null; database: { kind: string; reachable: boolean; latencyMs: number }; media: { kind: 'local' | 's3'; bucket?: string }; mediaBytes: number; organizations: number }

function DiskBar({ label, d }: { label: string; d: DiskInfo }) {
  const used = d.freePercent === null ? null : Math.round(100 - d.freePercent)
  const low = d.warn || (d.freePercent !== null && d.freePercent < 10)
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm"><span>{label}</span><span className={cn('text-xs tabular-nums', low ? 'text-destructive' : 'text-muted-foreground')}>{d.freeBytes === null ? 'Unknown' : `${formatBytes(d.freeBytes)} free of ${formatBytes(d.totalBytes)}`}</span></div>
      {used !== null && <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${label}: ${used}% used`}><div className={cn('h-full rounded-full', low ? 'bg-destructive' : 'bg-primary')} style={{ width: `${used}%` }} /></div>}
    </div>
  )
}

/** TES-661: free space where the data and the backups live, the storage in use and the organizations' media. */
export function StorageWidget() {
  const q = useInstanceWidget<StorageData>('storage')
  const d = q.data
  const sameDisk = !!d?.backups && d.backups.totalBytes === d.data.totalBytes && d.backups.freeBytes === d.data.freeBytes
  return (
    <WidgetCard id="instance-storage" title="Disk and storage" icon={HardDrive} link={{ to: '/instance/database/files', label: 'Stored files' }}
      loading={q.isLoading && 2} error={q.error} onRetry={() => q.refetch()}>
      {d && (
        <div className="space-y-3" data-testid="instance-storage-body">
          <DiskBar label={sameDisk ? 'Data and backups disk' : 'Data disk'} d={d.data} />
          {d.backups && !sameDisk && <DiskBar label="Backup disk" d={d.backups} />}
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div className="min-w-0"><dt className="text-xs text-muted-foreground">Database</dt><dd className="truncate font-medium">{d.database.kind === 'postgres' ? 'Postgres' : 'SQLite'}{!d.database.reachable && <span className="text-destructive"> (unreachable)</span>}</dd></div>
            <div className="min-w-0"><dt className="text-xs text-muted-foreground">Media</dt><dd className="truncate font-medium">{formatBytes(d.mediaBytes)} <span className="font-normal text-muted-foreground">{d.media.kind === 's3' ? 'in S3' : 'on disk'}</span></dd></div>
          </dl>
        </div>
      )}
    </WidgetCard>
  )
}
