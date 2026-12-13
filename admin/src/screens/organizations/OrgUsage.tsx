// 0.18 (WS-O2): Organization › Usage (every member): what the organization uses against the quotas the superadmin sets.
// TES-831: one read (GET /v1/organizations/:oid?usage=detail) laid out as tiles for the four quotas (and the AI spend this
// month for administrators), the API requests of the last 12 months, storage by kind, and a table of the projects with
// their storage and AI spend. No limit unless one is set; the superadmin edits the quotas from here.
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Activity, Bot, ChevronRight, FolderKanban, HardDrive, SlidersHorizontal, Users } from 'lucide-react'
import { formatQuotaValue, orgApi, orgKeys, type OrgQuotas, type OrgUsage as Usage, type OrgUsageProject } from '@/lib/organizations'
import { formatBytes, plural } from '@/lib/format'
import { fmtUsd } from '@/lib/ai-governance'
import { fmtMonth } from '@/lib/analytics-filters'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { SourceBar, SourceUsage } from '@/components/media/other-files/SourceUsage'
import { TimeChart } from '@/screens/analytics/charts'
import { C, Delta, Panel, relChange } from '@/screens/analytics/shared'
import { SettingsHeader } from '@/screens/settings/shared'
import { QuotaDialog } from './AdminOrganizations'
import { useOrg } from './context'

const QUOTAS: (keyof OrgQuotas)[] = ['projects', 'members', 'storageBytes', 'apiRequestsPerMonth']
const PERIOD: Record<string, string> = { day: 'a day', week: 'a week', month: 'a month' }

export function OrgUsage() {
  const { oid, org, access, settingsPath } = useOrg()
  const q = useQuery({ queryKey: orgKeys.usage(oid), queryFn: () => orgApi.usage(oid) })
  const [edit, setEdit] = useState(false)
  const d = q.data
  const quotaSet = d ? QUOTAS.some((k) => d.quotas[k] !== undefined && d.quotas[k] !== null) : true
  return (
    <>
      <SettingsHeader title="Usage" badge={d && !quotaSet && <Badge variant="secondary" className="font-normal" data-testid="org-usage-no-quotas">No quotas</Badge>}
        description="What the organization uses, by project and over time. The instance administrator sets the quotas; without one there is no limit."
        actions={access.superadmin && <Button variant="outline" onClick={() => setEdit(true)} data-testid="org-edit-quotas"><SlidersHorizontal />Edit quotas</Button>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !d ? <UsageSkeleton /> : (
        <div className="space-y-4" data-testid="org-usage">
          {d.limitedTo && <p className="text-sm text-muted-foreground" data-testid="org-usage-limited">This connection reaches {plural(d.limitedTo.length, 'project')} of the organization: the numbers cover {d.limitedTo.length === 1 ? 'it' : 'them'} only.</p>}
          <Tiles d={d} membersTo={settingsPath('members')} projectsTo={settingsPath('projects')} />
          <div className={cn('grid gap-4', d.apiRequestsByMonth && 'lg:grid-cols-3')}>
            {d.apiRequestsByMonth && <Requests months={d.apiRequestsByMonth} limit={d.quotas.apiRequestsPerMonth} />}
            <Panel title="Storage by kind" description="Files that count in the storage quota." className={d.apiRequestsByMonth ? undefined : 'lg:col-span-3'}>
              <div data-testid="org-usage-storage-sources">
                <SourceUsage compact={!!d.apiRequestsByMonth} rows={Object.entries(d.usage.storageBySource ?? {}).map(([id, bytes]) => ({ id, bytes: Number(bytes) }))} />
              </div>
            </Panel>
          </div>
          <Projects d={d} />
        </div>
      )}
      {access.superadmin && <QuotaDialog oid={edit ? oid : null} name={org.name} onClose={() => setEdit(false)} />}
    </>
  )
}

function Tiles({ d, membersTo, projectsTo }: { d: Usage; membersTo: string; projectsTo: string }) {
  const archived = d.projects.filter((p) => p.archived).length
  const roles = d.members.byRole
  const largest = d.projects.length > 1 && d.projects[0].storageBytes > 0 ? d.projects[0] : null
  const months = d.apiRequestsByMonth
  const prev = months && months.length > 1 ? months[months.length - 2].requests : null
  const requests = d.usage.apiRequestsThisMonth
  return (
    <div className={cn('grid gap-3 sm:grid-cols-2', d.ai ? 'lg:grid-cols-5' : requests === null ? 'lg:grid-cols-3' : 'lg:grid-cols-4')}>
      <QuotaTile id="projects" icon={FolderKanban} label="Projects" used={d.usage.projects} limit={d.quotas.projects} to={projectsTo}
        sub={archived ? `${d.usage.projects - archived} active · ${archived} archived` : 'All active'} />
      <QuotaTile id="members" icon={Users} label="Members" used={d.usage.members} limit={d.quotas.members} to={membersTo}
        sub={<>
          {[roles.administrator && plural(roles.administrator, 'administrator'), roles.developer && plural(roles.developer, 'developer'), roles.member && plural(roles.member, 'member')].filter(Boolean).join(' · ') || 'Nobody yet'}
          {!!d.members.pendingInvitations && <span className="block text-amber-700 dark:text-amber-400">{plural(d.members.pendingInvitations, 'invitation')} pending</span>}
        </>} />
      <QuotaTile id="storageBytes" icon={HardDrive} label="Storage" used={d.usage.storageBytes} limit={d.quotas.storageBytes}
        sub={largest ? <span className="block truncate">Most in {largest.name} ({formatBytes(largest.storageBytes)})</span> : 'Media and attached files'} />
      {requests !== null && (
        <QuotaTile id="apiRequestsPerMonth" icon={Activity} label="API requests this month" used={requests} limit={d.quotas.apiRequestsPerMonth}
          sub={<span className="inline-flex flex-wrap items-center gap-x-1.5">{prev !== null && relChange(requests, prev) !== null && <Delta change={relChange(requests, prev)!} trend="neutral" title="Compared with the whole month before" />}<span>{prev ? `${prev.toLocaleString('en')} last month` : prev === 0 ? 'None last month' : 'Counted from the first request'}</span></span>} />
      )}
      {d.ai && (
        <Tile id="ai" icon={Bot} label={`AI in ${fmtMonth(d.ai.month)}`} value={fmtUsd(d.ai.monthUsd)}
          sub={d.ai.projects ? `${plural(d.ai.monthCalls, 'call')} in ${plural(d.ai.projects, 'project')}` : 'AI is off in every project'} />
      )}
    </div>
  )
}

/** A quota tile: the usage, the quota under it with a bar (amber from 80 %, red when full), or "No limit". */
function QuotaTile({ id, icon, label, used, limit, sub, to }: { id: keyof OrgQuotas; icon: typeof Users; label: string; used: number; limit?: number | null; sub?: ReactNode; to?: string }) {
  const has = limit !== undefined && limit !== null
  const share = has ? Math.min(100, Math.round((used / Math.max(1, limit!)) * 100)) : 0
  const tone = share >= 100 ? 'bg-destructive' : share >= 80 ? 'bg-warning' : 'bg-primary'
  // Bytes as the rest of the page and Media show them (1024-based), the usage and the quota alike, so the share adds up.
  const fmt = (v: number) => (id === 'storageBytes' ? formatBytes(v) : formatQuotaValue(id, v))
  const shown = fmt(used)
  return (
    <Tile id={id} icon={icon} label={label} value={shown} to={to}
      quota={has ? (
        <div className="space-y-1">
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={`${label} used`} aria-valuemin={0} aria-valuemax={limit!} aria-valuenow={used} aria-valuetext={`${shown} of ${fmt(limit!)}`}>
            <div className={cn('h-full rounded-full', tone)} style={{ width: `${share}%` }} />
          </div>
          <div className={cn('text-xs tabular-nums', share >= 100 ? 'text-destructive' : 'text-muted-foreground')}>{share}% of {fmt(limit!)}</div>
        </div>
      ) : <div className="text-xs text-muted-foreground">No limit</div>}
      sub={sub} />
  )
}

function Tile({ id, icon: Icon, label, value, quota, sub, to }: { id: string; icon: typeof Users; label: string; value: ReactNode; quota?: ReactNode; sub?: ReactNode; to?: string }) {
  const body = (
    <>
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Icon className="size-3.5 shrink-0" aria-hidden /><span className="min-w-0 flex-1 truncate">{label}</span>
        {to && <ChevronRight className="size-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden />}
      </div>
      <div className="mt-1 truncate text-2xl font-semibold tracking-tight tabular-nums">{value}</div>
      {quota && <div className="mt-2">{quota}</div>}
      {sub && <div className="mt-2 border-t pt-2 text-xs text-muted-foreground">{sub}</div>}
    </>
  )
  const cls = 'group min-w-0 rounded-xl border bg-card p-4 text-left'
  return to
    ? <Link to={to} className={cn(cls, 'transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none')} data-testid={`usage-tile-${id}`}>{body}</Link>
    : <div className={cls} data-testid={`usage-tile-${id}`}>{body}</div>
}

function Requests({ months, limit }: { months: { month: string; requests: number }[]; limit?: number | null }) {
  const any = months.some((m) => m.requests > 0)
  const data = months.map((m) => ({ t: Date.parse(`${m.month}-01T00:00:00Z`), requests: m.requests }))
  return (
    <Panel title="API requests" className="lg:col-span-2" description={`The last 12 months: requests to the projects' API and MCP.${limit ? ` Quota: ${limit.toLocaleString('en')} a month.` : ''}`}>
      <div data-testid="org-usage-requests">
        {!any ? <EmptyState size="compact" icon={Activity} title="No API requests yet">Months fill in as websites, agents and the Studio call the projects.</EmptyState> : (
          <TimeChart label="API requests per month" data={data} interval={30 * 86400} kind="bar" height={200}
            timeFormat={(t, long) => fmtMonth(new Date(t).toISOString().slice(0, 7), long)}
            series={[{ key: 'requests', label: 'Requests', color: C.blue }]} />
        )}
      </div>
    </Panel>
  )
}

function Projects({ d }: { d: Usage }) {
  const withAi = !!d.ai
  const max = Math.max(1, ...d.projects.map((p) => p.storageBytes))
  return (
    <Panel title="Projects" description={withAi ? 'Storage and AI spend of each project, the largest first.' : 'Storage of each project, the largest first.'}>
      {!d.projects.length ? <EmptyState size="compact" icon={FolderKanban} title="No projects yet" /> : (
        <div className="-mx-4 -mb-4 overflow-x-auto">
          <table className="w-full text-sm" data-testid="org-usage-projects">
            <thead className="border-y bg-muted/30 text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="px-4 py-2 text-left font-medium">Project</th>
                <th scope="col" className="w-[38%] px-4 py-2 text-left font-medium">Storage</th>
                {withAi && <th scope="col" className="px-4 py-2 text-right font-medium">AI in {fmtMonth(d.ai!.month)}</th>}
                {withAi && <th scope="col" className="px-4 py-2 text-left font-medium">AI budget</th>}
              </tr>
            </thead>
            <tbody className="divide-y">
              {d.projects.map((p) => <ProjectRow key={p.id} p={p} max={max} total={d.usage.storageBytes} withAi={withAi} />)}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}

function ProjectRow({ p, max, total, withAi }: { p: OrgUsageProject; max: number; total: number; withAi: boolean }) {
  const rows = Object.entries(p.storageBySource).map(([id, bytes]) => ({ id, bytes }))
  const b = p.ai?.budget
  return (
    <tr data-testid={`org-usage-project-${p.id}`}>
      <td className="px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Link to={`/p/${encodeURIComponent(p.id)}`} className="truncate font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">{p.name}</Link>
          {p.archived && <Badge variant="outline" className="font-normal">Archived</Badge>}
        </div>
      </td>
      <td className="px-4 py-2.5">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1"><SourceBar rows={rows} of={max} /></div>
          <span className="w-16 shrink-0 text-right tabular-nums">{formatBytes(p.storageBytes)}</span>
          <span className="w-10 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{total ? `${Math.round((p.storageBytes / total) * 100)}%` : '–'}</span>
        </div>
      </td>
      {withAi && (
        <td className="px-4 py-2.5 text-right tabular-nums">
          {p.ai ? <Link to={`/p/${encodeURIComponent(p.id)}/settings/ai/usage`} className="hover:underline" title={plural(p.ai.monthCalls, 'call')}>{fmtUsd(p.ai.monthUsd)}</Link> : <span className="text-muted-foreground">AI off</span>}
        </td>
      )}
      {withAi && (
        <td className="px-4 py-2.5">
          {!p.ai ? null : !b ? <span className="text-muted-foreground">No budget</span> : (
            <span className={cn('tabular-nums', b.over && 'text-destructive')}>{fmtUsd(b.spentUsd)} of {fmtUsd(b.limitUsd)} {PERIOD[b.period] ?? b.period}{b.over && ' · used up'}</span>
          )}
        </td>
      )}
    </tr>
  )
}

function UsageSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading usage">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32 rounded-xl" />)}</div>
      <div className="grid gap-4 lg:grid-cols-3"><Skeleton className="h-64 rounded-xl lg:col-span-2" /><Skeleton className="h-64 rounded-xl" /></div>
      <Skeleton className="h-40 rounded-xl" />
    </div>
  )
}
