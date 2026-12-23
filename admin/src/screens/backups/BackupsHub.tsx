// TES-430: the hub pages of Server admin › Backups: Projects (every project's own backups, grouped by organization, with the
// per-project switch), History (one timeline, filtered and paged on the server) and Space (sizes, the backup disk, a
// 30-day trend and what the next prune frees). Data: GET /v1/instance/backups/overview | history | usage.
import { browserTz } from '@/lib/analytics-filters'
import { LIST_RANGES, periodQuery } from '@/lib/list-period'
import { PeriodPicker, type PeriodPatch, type PeriodValue } from '@/components/app/filter-bar'
import { cronWords } from '@/lib/cron'
import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, CalendarClock, CircleAlert, CircleCheck, CirclePause, CircleSlash, ExternalLink, HardDrive, History, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { backupsApi, bkeys, duration, ratio, SOURCE_LABEL, type HistoryItem, type ProjectRow } from '@/lib/backups'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Progress } from '@/components/ui/progress'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, ErrorState, Toolbar } from '@/components/app/common'
import { DataTable, type Column, useTableState } from '@/components/app/data-table'
import { KeptSnapshots } from '@/components/dataops/KeptSnapshots'
import { Section } from '@/screens/identity/Shell'
import { cn } from '@/lib/utils'
import { toastError } from './BackupsPanel'
import { formatBytes } from '@/lib/format'
import { TimeAgo } from '@/components/app/TimeAgo'

const STATUS: Record<ProjectRow['status'], { label: string; icon: typeof CircleCheck; className: string }> = {
  ok: { label: 'Scheduled', icon: CircleCheck, className: 'text-emerald-700 dark:text-emerald-400' },
  failing: { label: 'Failing', icon: CircleAlert, className: 'text-destructive' },
  // TES-820: schedules that are all turned off read as paused, the word Server admin › Health uses too.
  paused: { label: 'Schedule paused', icon: CirclePause, className: 'text-amber-700 dark:text-amber-400' },
  unscheduled: { label: 'No schedule', icon: CirclePause, className: 'text-amber-700 dark:text-amber-400' },
  off: { label: 'Turned off', icon: CircleSlash, className: 'text-muted-foreground' },
}

export function Stat({ label, value, tone }: { label: string; value: number | string; tone?: string }) {
  return <div className="rounded-xl border px-4 py-3"><div className="text-xs text-muted-foreground">{label}</div><div className={cn('text-xl font-semibold tabular-nums', tone)}>{value}</div></div>
}

// ------------------------------------------------------------------------------------------------ projects

export function BackupsProjects() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: bkeys.overview, queryFn: backupsApi.overview })
  const [turningOff, setTurningOff] = useState<ProjectRow | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const turnOn = async (p: ProjectRow) => {
    setBusy(p.id)
    try { await backupsApi.setProject(p.id, true); toast.success(`Backups on for ${p.name}`); await qc.invalidateQueries({ queryKey: ['backups'] }) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <div className="space-y-4" aria-busy="true"><Skeleton className="h-20 rounded-xl" /><Skeleton className="h-64 rounded-xl" /></div>
  const o = q.data
  const columns: Column<ProjectRow>[] = [
    { id: 'name', header: 'Project', primary: true, cell: (p) => <>
      <div className="flex flex-wrap items-center gap-2"><span className="min-w-0 font-medium [overflow-wrap:anywhere]">{p.name}</span>{p.archived && <Badge variant="outline" className="font-normal">archived</Badge>}</div>
      <div className="font-mono text-xs text-muted-foreground">{p.id}</div></> },
    { id: 'status', header: 'Status', cell: (p) => {
      const s = STATUS[p.status]
      return <div className="space-y-0.5"><span className={cn('inline-flex items-center gap-1.5 text-sm', s.className)}><s.icon className="size-4" aria-hidden />{s.label}</span>
        {p.policy?.reason && <div className="max-w-56 truncate text-xs text-muted-foreground" title={p.policy.reason}>{p.policy.reason}</div>}
        {p.organizationPolicy?.error && <div className="max-w-56 truncate text-xs text-destructive" title={p.organizationPolicy.error}>{p.organizationPolicy.error}</div>}
        {p.status === 'failing' && !p.organizationPolicy && p.schedules.find((x) => x.lastStatus === 'error')?.lastError && <div className="max-w-56 truncate text-xs text-destructive" title={p.schedules.find((x) => x.lastStatus === 'error')!.lastError!}>{p.schedules.find((x) => x.lastStatus === 'error')!.lastError}</div>}</div>
    } },
    { id: 'schedule', header: 'Schedules', showFrom: 'md', className: 'text-sm', cell: (p) => (p.organizationPolicy ? <span title="Its own schedules wait">Organization policy</span> : p.schedules.length ? <ul className="space-y-0.5">{p.schedules.map((s) => (
      <li key={s.id} className={cn(!s.enabled && 'text-muted-foreground')}>{!s.enabled && <Badge variant="outline" className="mr-1.5 font-normal">Paused</Badge>}{cronWords(s.cron, 'UTC') ? <span title={s.cron}>{cronWords(s.cron, 'UTC')}</span> : <span className="font-mono text-xs">{s.cron}</span>} → {p.targets.find((t) => t.id === s.target)?.name ?? s.target}
        <span className="text-xs text-muted-foreground"> · keep {Object.entries(s.retention).map(([k, n]) => `${n} ${k.replace('keep', '').toLowerCase()}`).join(', ') || 'all'}</span></li>))}</ul>
      : <span className="text-muted-foreground">None</span>) },
    { id: 'last', header: 'Last snapshot', showFrom: 'sm', className: 'text-sm', cell: (p) => (p.lastSnapshotAt ? <TimeAgo date={p.lastSnapshotAt} /> : <span className="text-muted-foreground">Never</span>) },
    { id: 'size', header: 'Stored', align: 'right', showFrom: 'lg', className: 'tabular-nums text-sm', cell: (p) => <><div>{formatBytes(p.bytes)}</div><div className="text-xs text-muted-foreground">{p.snapshots} snapshot{p.snapshots === 1 ? '' : 's'}</div></> },
    { id: 'on', header: 'Backups', align: 'right', width: '8rem', cell: (p) => (
      <div className="flex items-center justify-end gap-1">
        <Button variant="ghost" size="icon-sm" asChild><Link to={p.settingsUrl} aria-label={`Backup settings of ${p.name}`} title="Open the project's backup settings"><ExternalLink /></Link></Button>
        {busy === p.id ? <Loader2 className="size-4 animate-spin" aria-label="Saving" /> :
          <Switch checked={p.enabled} onCheckedChange={(on) => (on ? void turnOn(p) : setTurningOff(p))} aria-label={`Backups of ${p.name}`} data-testid={`project-backups-${p.id}`} />}
      </div>) },
  ]
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Projects" value={o.summary.projects} />
        <Stat label="Failing" value={o.summary.failing} tone={o.summary.failing ? 'text-destructive' : undefined} />
        <Stat label="No active schedule" value={o.summary.unscheduled + (o.summary.paused ?? 0)} tone={o.summary.unscheduled + (o.summary.paused ?? 0) ? 'text-amber-700 dark:text-amber-400' : undefined} />
        <Stat label="Turned off" value={o.summary.off} />
      </div>
      {o.nextRuns.length > 0 && (
        <Section title={<span className="flex items-center gap-2"><CalendarClock className="size-4 text-muted-foreground" />Next runs</span>}>
          <ul className="divide-y text-sm">{o.nextRuns.map((r, i) => (
            <li key={i} className="flex flex-wrap items-center justify-between gap-2 py-1.5"><span className="min-w-0 truncate">{r.kind === 'server' ? <Badge variant="secondary" className="mr-2 font-normal">server</Badge> : null}{r.label}{r.projectId ? <span className="text-muted-foreground"> · {o.groups.flatMap((g) => g.projects).find((p) => p.id === r.projectId)?.name ?? r.projectId}</span> : null}</span>
              <TimeAgo date={r.at} className="text-muted-foreground" /></li>))}</ul>
        </Section>
      )}
      {o.groups.length === 0 ? <EmptyState variant="card" icon={Archive} title="No projects yet">Create a project; its backups show up here.</EmptyState> : o.groups.map((g) => (
        <Section key={g.organization.id || 'none'} title={g.organization.name} description={`${g.projects.length} project${g.projects.length === 1 ? '' : 's'}`} bodyClassName="px-0 py-0 sm:px-0">
          <DataTable label={`Projects of ${g.organization.name}`} columns={columns} rows={g.projects} rowKey={(p) => p.id} maxHeight={null} rowProps={(p) => ({ 'data-project': p.id })} />
        </Section>
      ))}
      <KeptSnapshots />
      <TurnOffDialog project={turningOff} onOpenChange={(o) => !o && setTurningOff(null)} onDone={() => qc.invalidateQueries({ queryKey: ['backups'] })} />
    </div>
  )
}

function TurnOffDialog({ project, onOpenChange, onDone }: { project: ProjectRow | null; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!project) return
    setBusy(true)
    try { await backupsApi.setProject(project.id, false, reason.trim() || undefined); toast.success(`Backups off for ${project.name}`); setReason(''); onDone(); onOpenChange(false) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={!!project} onOpenChange={(o) => { if (!o) setReason(''); onOpenChange(o) }}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit() }}>
          <DialogHeader><DialogTitle>Turn off backups of {project?.name}?</DialogTitle>
            <DialogDescription>Its manual and scheduled snapshots stop; existing snapshots stay. Safety snapshots before restores and imports still run, and server backups still include the project. Its admins see that backups are off and the reason.</DialogDescription></DialogHeader>
          <div className="space-y-2"><Label htmlFor="off-reason">Reason (shown to the project's admins)</Label><Input id="off-reason" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="Archived client: the server backups cover it" /></div>
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="destructive" disabled={busy}>{busy && <Loader2 className="animate-spin" />}Turn off</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ------------------------------------------------------------------------------------------------ history

const ALL = '__all'

/** One timeline of backups. `organization` (TES-925): only that organization's projects, from its own route. */
export function BackupsHistory({ organization }: { organization?: { id: string; projects: { id: string; name: string }[]; history: typeof backupsApi.history } } = {}) {
  const [kind, setKind] = useState(ALL)
  const [status, setStatus] = useState(ALL)
  const [project, setProject] = useState(ALL)
  // TES-821: when it ran, with the period picker every list shares (Any time by default).
  const [period, setPeriod] = useState<PeriodValue>({ range: null, tz: browserTz })
  const { from, to } = periodQuery(period)
  const dated = !!(period.range || period.from || period.to)
  const onPeriod = (p: PeriodPatch) => setPeriod((cur) => ({
    range: p.range !== undefined ? p.range : cur.range, from: p.from !== undefined ? p.from ?? undefined : cur.from,
    to: p.to !== undefined ? p.to ?? undefined : cur.to, tz: p.tz !== undefined ? p.tz || browserTz : cur.tz }))
  const filters = { kind, status, project, from, to }
  const t = useTableState({ defaultSort: 'started', defaultPageSize: 50, pageSizes: [25, 50, 100, 200], resetOn: JSON.stringify(filters) })
  const overview = useQuery({ queryKey: bkeys.overview, queryFn: backupsApi.overview, enabled: !organization })
  const query = { kind: kind === ALL ? undefined : kind, status: status === ALL ? undefined : status, project: project === ALL ? undefined : project, from, to, page: t.page, pageSize: t.pageSize, sort: t.sort, order: t.order }
  const q = useQuery({ queryKey: [...bkeys.history(query), organization?.id ?? 'server'], queryFn: () => (organization?.history ?? backupsApi.history)(query), placeholderData: (p) => p })
  const projects = organization?.projects ?? overview.data?.groups.flatMap((g) => g.projects) ?? []
  const columns: Column<HistoryItem>[] = [
    { id: 'started', header: 'When', sortable: true, primary: true, cell: (r) => <>
      <div className="flex flex-wrap items-center gap-1.5"><TimeAgo date={r.startedAt} className="font-medium" />
        {!organization && <Badge variant={r.kind === 'server' ? 'default' : 'secondary'} className="font-normal">{r.kind === 'server' ? 'Server' : 'Project'}</Badge>}
        <Badge variant="outline" className="font-normal">{SOURCE_LABEL[r.source] ?? r.source}</Badge></div>
      <div className="truncate text-xs text-muted-foreground">{r.kind === 'project' ? r.projectName ?? r.projectId : 'Whole server'}{r.actorName || r.actor ? ` · ${r.actorName ?? r.actor}` : ''}</div></> },
    { id: 'status', header: 'Result', sortable: true, cell: (r) => <div className="space-y-0.5">
      <span className={cn('inline-flex items-center gap-1.5 text-sm', r.status === 'error' && 'text-destructive', r.status === 'skipped' && 'text-amber-700 dark:text-amber-400')}>
        {r.status === 'ok' ? <CircleCheck className="size-4 text-emerald-600" aria-hidden /> : r.status === 'running' ? <Loader2 className="size-4 animate-spin" aria-hidden /> : r.status === 'skipped' ? <CircleSlash className="size-4" aria-hidden /> : <CircleAlert className="size-4" aria-hidden />}
        {r.status === 'ok' ? (r.available ? 'Done' : 'Done, since deleted') : r.status === 'running' ? 'Running' : r.status === 'skipped' ? 'Refused' : 'Failed'}</span>
      {r.error && <div className={cn('max-w-72 text-xs', r.status === 'ok' ? 'text-muted-foreground' : 'text-destructive')}>{r.error}</div>}
      {r.hint && r.status !== 'ok' && <div className="max-w-72 text-xs text-muted-foreground">{r.hint}</div>}</div> },
    { id: 'target', header: 'Target', showFrom: 'md', className: 'text-sm text-muted-foreground', cell: (r) => r.target ?? '—' },
    { id: 'size', header: 'Size', sortable: true, align: 'right', showFrom: 'sm', className: 'tabular-nums text-sm', cell: (r) => <><div>{formatBytes(r.bytes)}</div>
      <div className="text-xs text-muted-foreground">{r.originalBytes ? `of ${formatBytes(r.originalBytes)} · ${ratio(r.ratio)}` : ''}{r.media === false ? ' · no media' : ''}</div></> },
    { id: 'duration', header: 'Took', sortable: true, align: 'right', showFrom: 'lg', className: 'tabular-nums text-sm text-muted-foreground', cell: (r) => duration(r.durationMs) },
  ]
  return (
    <div className="space-y-4">
      <Toolbar label="Filters">
        {!organization && <Select value={kind} onValueChange={setKind}><SelectTrigger size="sm" className="w-36" aria-label="Kind"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value={ALL}>All backups</SelectItem><SelectItem value="server">Server</SelectItem><SelectItem value="project">Projects</SelectItem></SelectContent></Select>}
        <Select value={status} onValueChange={setStatus}><SelectTrigger size="sm" className="w-36" aria-label="Result"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value={ALL}>Any result</SelectItem><SelectItem value="ok">Done</SelectItem><SelectItem value="error">Failed</SelectItem><SelectItem value="skipped">Refused</SelectItem><SelectItem value="running">Running</SelectItem></SelectContent></Select>
        <Select value={project} onValueChange={setProject}><SelectTrigger size="sm" className="w-44" aria-label="Project"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value={ALL}>Every project</SelectItem>{projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select>
        <PeriodPicker value={period} ranges={LIST_RANGES} anyTime onChange={onPeriod} />
        {(kind !== ALL || status !== ALL || project !== ALL || dated) && <Button variant="ghost" size="sm" onClick={() => { setKind(ALL); setStatus(ALL); setProject(ALL); setPeriod({ range: null, tz: browserTz }) }}>Clear</Button>}
      </Toolbar>
      <DataTable label="Backup history" columns={columns} rows={q.data?.items} total={q.data?.total} rowKey={(r) => r.id} state={t} loading={q.isLoading} fetching={q.isFetching && !q.isLoading}
        error={q.error} onRetry={() => q.refetch()} itemLabel="backups" rowProps={(r) => ({ 'data-run': r.id, 'data-status': r.status })}
        empty={<EmptyState icon={History} title="Nothing here">{kind !== ALL || status !== ALL || project !== ALL || dated ? 'No backup matches these filters.' : 'Backups show up here once one runs.'}</EmptyState>} />
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ space

export function BackupsSpace() {
  const q = useQuery({ queryKey: bkeys.usage, queryFn: backupsApi.usage })
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <div className="space-y-4" aria-busy="true"><Skeleton className="h-24 rounded-xl" /><Skeleton className="h-64 rounded-xl" /></div>
  const u = q.data
  const used = u.disk.totalBytes && u.disk.freeBytes !== null ? u.disk.totalBytes - u.disk.freeBytes : null
  // The last 30 days, one slot each (days without backups are empty), so one busy day does not fill the chart.
  const days = Array.from({ length: 30 }, (_, i) => new Date(Date.now() - (29 - i) * 864e5).toISOString().slice(0, 10))
  const perDay = days.map((day) => ({ day, server: u.trend.find((x) => x.day === day && x.kind === 'server')?.bytes ?? 0, project: u.trend.find((x) => x.day === day && x.kind === 'project')?.bytes ?? 0, failed: u.trend.filter((x) => x.day === day).reduce((n, x) => n + x.failed, 0) }))
  const max = Math.max(1, ...perDay.map((d) => d.server + d.project))
  const topProject = Math.max(1, ...u.projects.map((p) => p.bytes))
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Server archives" value={formatBytes(u.totals.serverBytes)} />
        <Stat label="Before compression" value={formatBytes(u.totals.serverOriginalBytes)} />
        <Stat label="Project snapshots" value={formatBytes(u.totals.projectBytes)} />
        <Stat label="Next prune frees" value={formatBytes(u.nextPrune.server.bytes + u.nextPrune.projects.reduce((n, p) => n + p.bytes, 0))} />
      </div>
      <Section title={<span className="flex items-center gap-2"><HardDrive className="size-4 text-muted-foreground" />Backup disk</span>} description={<span className="break-all">{u.disk.path}</span>}>
        {u.disk.totalBytes ? (
          <div className="space-y-2" data-testid="backup-disk">
            <Progress value={used !== null ? (used / u.disk.totalBytes) * 100 : 0} aria-label="Disk used" className={cn(u.disk.warn && '[&>div]:bg-destructive')} />
            <div className="flex flex-wrap justify-between gap-2 text-sm"><span>{formatBytes(u.disk.freeBytes)} free of {formatBytes(u.disk.totalBytes)} ({u.disk.freePercent}%)</span>
              <span className="text-muted-foreground">On it: server archives {formatBytes(u.onServerDisk.serverArchivesBytes)} · project snapshots {formatBytes(u.onServerDisk.projectSnapshotsBytes)}</span></div>
            {u.disk.warn && <p role="alert" className="text-sm text-destructive">Less than {u.disk.warnPercent}% free. Lower the retention, delete old backups or add space.</p>}
          </div>
        ) : <p className="text-sm text-muted-foreground">The free space of this disk cannot be read.</p>}
      </Section>
      <Section title="Written per day" description="Stored bytes of the last 30 days; days with failures are marked.">
        {u.trend.length ? (
          <div className="space-y-3">
            <div className="flex h-32 items-end gap-0.5" role="img" aria-label={`Bytes written per day, ${perDay.length} days`}>
              {perDay.map((d) => (
                <div key={d.day} className="flex h-full min-w-1 flex-1 flex-col justify-end" title={`${d.day}: server ${formatBytes(d.server)}, projects ${formatBytes(d.project)}${d.failed ? `, ${d.failed} failed` : ''}`}>
                  <div className="rounded-t-sm bg-primary/80" style={{ height: `${(d.server / max) * 100}%` }} />
                  <div className={cn('bg-primary/30', !d.server && 'rounded-t-sm')} style={{ height: `${(d.project / max) * 100}%` }} />
                  <div className={cn('mt-0.5 h-1 rounded-full', d.failed ? 'bg-destructive' : 'bg-transparent')} />
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-4 text-xs text-muted-foreground"><span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-primary/80" />Server</span><span className="flex items-center gap-1.5"><span className="size-2.5 rounded-sm bg-primary/30" />Projects</span><span className="flex items-center gap-1.5"><span className="h-1 w-2.5 rounded-full bg-destructive" />Failures</span></div>
          </div>
        ) : <p className="text-sm text-muted-foreground">No backups in the last 30 days.</p>}
      </Section>
      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Biggest projects" description="Stored snapshot size per project.">
          {u.projects.length ? <ul className="space-y-2.5">{u.projects.slice(0, 15).map((p) => (
            <li key={p.projectId} className="space-y-1"><div className="flex justify-between gap-2 text-sm"><span className="min-w-0 truncate">{p.name}</span><span className="shrink-0 tabular-nums text-muted-foreground">{formatBytes(p.bytes)} · {p.snapshots}</span></div>
              <div className="h-1.5 rounded-full bg-muted"><div className="h-full rounded-full bg-primary/70" style={{ width: `${(p.bytes / topProject) * 100}%` }} /></div></li>))}</ul>
            : <p className="text-sm text-muted-foreground">No project snapshots yet.</p>}
        </Section>
        <Section title="Per target">
          {u.targets.length ? <ul className="divide-y text-sm">{u.targets.slice(0, 20).map((t, i) => (
            <li key={i} className="flex items-center justify-between gap-2 py-1.5"><span className="min-w-0 truncate"><Badge variant={t.scope === 'server' ? 'default' : 'secondary'} className="mr-2 font-normal">{t.scope}</Badge>{t.name}{t.projectId ? <span className="text-muted-foreground"> · {u.projects.find((p) => p.projectId === t.projectId)?.name ?? t.projectId}</span> : null}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{formatBytes(t.bytes)}</span></li>))}</ul>
            : <p className="text-sm text-muted-foreground">Nothing stored yet.</p>}
        </Section>
      </div>
      <Section title="Next prune" description="What retention deletes after the next backup of each kind.">
        <ul className="divide-y text-sm">
          <li className="flex justify-between gap-2 py-1.5"><span>Server backups</span><span className="tabular-nums text-muted-foreground">{u.nextPrune.server.archives ? `${u.nextPrune.server.archives} archive(s), ${formatBytes(u.nextPrune.server.bytes)}` : 'Nothing'}</span></li>
          {u.nextPrune.projects.map((p) => <li key={`${p.projectId}-${p.schedule}`} className="flex justify-between gap-2 py-1.5"><span className="min-w-0 truncate">{p.name} · {p.schedule}</span><span className="shrink-0 tabular-nums text-muted-foreground">{p.snapshots} snapshot(s), {formatBytes(p.bytes)}</span></li>)}
        </ul>
      </Section>
    </div>
  )
}
