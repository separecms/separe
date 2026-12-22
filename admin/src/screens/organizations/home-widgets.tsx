// TES-518: the built-in widgets of the organization dashboard (OrgHome.tsx). All of them read the overview the page
// loaded once (GET /v1/organizations/:oid/overview); the projects widget also lists the projects
// (GET /v1/projects?organizationId=<id>), whose setup and health come from the overview.
// Order of importance (components/dashboard/registry.tsx): the projects, what needs the person, usage, recent activity.
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, CheckCircle2, FolderKanban, Gauge, Hand, History, Inbox, ListChecks, Plus } from 'lucide-react'
import { OUTSIDE_INBOX_PATH } from '@/lib/approvals' // TES-890
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { EmptyState, ErrorState } from '@/components/app/common'
import { WidgetCard, widgetRowClass, widgetRowLinkClass } from '@/components/dashboard/WidgetCard'
import type { DashboardContexts } from '@/components/dashboard/types'
import { UsageBar } from '@/components/organizations/QuotaAlert'
import { DeletedProjectsLink } from './DeletedProjects' // TES-925
import { AllArchived, FirstProject, ProjectList, ProjectsSkeleton, ShowArchived, type ProjectWithStatus } from '@/screens/Projects'
import { ActorAvatar, actorName, OutcomeBadge } from '@/screens/activity/parts'
import { formatQuotaValue, orgSettingsPath, type OrgOverview, type OrgProjectRef } from '@/lib/organizations'
import { TimeAgo } from '@/components/app/TimeAgo'
import { TaskRowLink } from '@/components/tasks/TaskRowLink' // TES-824
import { useAuth } from '@/lib/auth'
import { useSetupStatus } from '@/lib/siteAddress'

type Props = { ctx: DashboardContexts['organization'] }

/** TES-517 (B15): what is left to set up on the server (instance admins), first on the dashboard until it is done or hidden. */

const projectPath = (p: OrgProjectRef, tail = '') => `/p/${encodeURIComponent(p.id)}/${encodeURIComponent(p.dataset)}${tail}`
export const newProjectPath = (oid: string) => `/new?org=${encodeURIComponent(oid)}`

/**
 * TES-758: the server's Getting started checklist (first on this dashboard for instance admins) asks for the first
 * project while it is open and not hidden, so the projects widget does not say the same again in a card of its own.
 */
function useServerAsksForProject(): boolean {
  const { me } = useAuth()
  const admin = !!me?.user.isInstanceAdmin
  const c = useSetupStatus(admin).data?.checklist
  return admin && !!c && !c.dismissed && c.items.some((i) => i.id === 'project' && !i.done)
}

/** The organization's projects, one per row with its setup progress and health: the point of the page. */
export function OrgProjectsWidget({ ctx: { overview: o } }: Props) {
  const oid = o.organization.id
  const [showArchived, setShowArchived] = useState(false)
  const list = useQuery({
    queryKey: ['projects', showArchived, 'organization', oid],
    queryFn: () => api<{ projects: ProjectWithStatus[]; archivedCount?: number }>('/v1/projects', { query: { organizationId: oid, ...(showArchived ? { archived: 'include' } : {}) } }),
  })
  // Each row's setup and health come from the overview (computed once on the server).
  const projects = useMemo(() => {
    const status = new Map(o.projects.items.map((i) => [i.id, i.status]))
    return list.data?.projects.map((p) => ({ ...p, status: status.get(p.id) }))
  }, [list.data, o.projects.items])
  const archivedCount = list.data?.archivedCount ?? o.projects.archived
  const serverAsks = useServerAsksForProject()
  const newHref = newProjectPath(oid)
  const h = o.projects.health
  const problems = h.warning + h.error
  return (
    <section aria-labelledby="org-projects-title" className="space-y-3" data-testid="org-projects">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="org-projects-title" className="flex items-baseline gap-2 text-base font-semibold tracking-tight">Projects<span className="text-sm font-normal text-muted-foreground tabular-nums" data-testid="org-projects-count">{o.projects.active}</span></h2>
        {problems > 0 && (
          <span className="inline-flex items-center gap-1.5 text-xs" data-testid="org-projects-attention">
            <span className={cn('size-1.5 rounded-full', h.error ? 'bg-destructive' : 'bg-amber-500')} aria-hidden />{problems} need{problems === 1 ? 's' : ''} attention
          </span>
        )}
        {(archivedCount > 0 || showArchived) && <ShowArchived checked={showArchived} onChange={setShowArchived} count={archivedCount} className="sm:ml-auto" />}
        <DeletedProjectsLink oid={oid} className={archivedCount > 0 || showArchived ? undefined : 'sm:ml-auto'} />
      </div>
      {list.error ? <ErrorState size="compact" error={list.error} onRetry={() => list.refetch()} />
        : !projects ? <ProjectsSkeleton grid />
        : projects.length ? <ProjectList projects={projects} setup />
        : archivedCount > 0 && !showArchived ? <AllArchived onShow={() => setShowArchived(true)} />
        : o.can.createProject && !o.usage.projects ? (serverAsks
          ? <EmptyState icon={FolderKanban} variant="card" title="No projects yet" data-testid="org-projects-empty"
              action={<Button variant="outline" asChild><Link to={newHref}><Plus />New project</Link></Button>} />
          : <FirstProject href={newHref} />)
        : <EmptyState icon={FolderKanban} variant="card" title="No projects you can open here yet"
            action={o.can.createProject && <Button variant="outline" asChild><Link to={newHref}><Plus />New project</Link></Button>}>
            {o.usage.projects ? `${o.organization.name} has ${o.usage.projects} project${o.usage.projects === 1 ? '' : 's'}. A project admin can invite you to one.` : `A project admin can invite you to a project of ${o.organization.name}.`}
          </EmptyState>}
      {o.projects.partial && <p className="text-xs text-muted-foreground">Setup and health are shown for the first 100 active projects.</p>}
    </section>
  )
}

/** One list of what waits for the person: what needs them in each project (TES-879: its Inbox's Needs you) and new form submissions. */
export function OrgAttentionWidget({ ctx: { overview: o } }: Props) {
  const total = o.tasks.open + o.submissions.unread
  const empty = !o.tasks.outside && !o.tasks.items.length && !o.submissions.byProject.length
  return (
    <WidgetCard id="org-attention" title="Needs your attention" icon={ListChecks} flush
      hint={total > 0 && <span className="tabular-nums" data-testid="org-attention-count">{[o.tasks.open ? `${o.tasks.open} need${o.tasks.open === 1 ? 's' : ''} you` : '', o.submissions.unread ? `${o.submissions.unread} new submission${o.submissions.unread === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}</span>}
      empty={empty && <span className="flex items-center gap-2" data-testid="org-attention-empty"><CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden />Nothing waits for you right now.</span>}>
      <ul className="divide-y" data-testid="org-attention-list">
        {o.tasks.outside > 0 && (
          <li>
            <Link to={OUTSIDE_INBOX_PATH} className={widgetRowLinkClass} data-testid="org-attention-outside">
              <Hand className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm"><span className="font-medium">{o.tasks.outside} agent call{o.tasks.outside === 1 ? '' : 's'}</span> <span className="text-muted-foreground">on the organization {o.tasks.outside === 1 ? 'waits' : 'wait'} for you</span></span>
              <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        )}
        {o.submissions.byProject.map((b) => (
          <li key={`submissions-${b.project.id}`}>
            <Link to={projectPath(b.project, '/submissions')} className={widgetRowLinkClass}>
              <Inbox className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm"><span className="font-medium">{b.unread} new submission{b.unread === 1 ? '' : 's'}</span> <span className="text-muted-foreground">in {b.project.name}</span></span>
              <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            </Link>
          </li>
        ))}
        {o.tasks.items.map((t) => (
          <li key={`${t.project.id}:${t.id}`}><TaskRowLink task={t} to={projectPath(t.project, '/inbox')} context={t.project.name} /></li>
        ))}
        {o.tasks.byProject.filter((b) => b.open > o.tasks.items.filter((t) => t.project.id === b.project.id).reduce((n, t) => n + (t.count ?? 1), 0)).map((b) => (
          <li key={`more-${b.project.id}`}>
            <Link to={projectPath(b.project, '/inbox')} className={cn(widgetRowLinkClass, 'py-2 text-xs text-muted-foreground hover:text-foreground')} data-testid="org-attention-project">
              <span className="min-w-0 flex-1 truncate">{b.open} {b.open === 1 ? 'needs' : 'need'} you in {b.project.name}</span><ArrowRight className="size-3.5 shrink-0" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </WidgetCard>
  )
}

/** Quotas set by the superadmin and what the organization uses; rows without a quota say "no limit". */
export function OrgUsageWidget({ ctx: { overview: o } }: Props) {
  const rows = [
    { key: 'projects' as const, label: 'Projects', used: o.usage.projects },
    { key: 'apiRequestsPerMonth' as const, label: 'API requests this month', used: o.usage.apiRequestsThisMonth },
    { key: 'storageBytes' as const, label: 'Storage', used: o.usage.storageBytes },
  ]
  return (
    <WidgetCard id="org-usage-card" title="Usage" icon={Gauge} link={{ to: orgSettingsPath(o.organization.id, 'usage'), label: 'Usage details' }}>
      <div className="space-y-3" data-testid="org-home-usage">
        {rows.map((r) => <UsageBar key={r.key} compact label={r.label} used={r.used ?? 0} limit={o.quotas?.[r.key]} format={(v) => formatQuotaValue(r.key, v)} />)}
      </div>
    </WidgetCard>
  )
}

/** The newest events across the projects whose activity the person may read (administrators: the organization's log). */
export function OrgActivityWidget({ ctx: { overview: o } }: Props) {
  const oid = o.organization.id
  const org = o.activity.scope === 'organization'
  const linkOf = (e: OrgOverview['activity']['events'][number]) => {
    const qs = `?${new URLSearchParams({ range: '30d', event: e.id })}`
    return e.project ? `${projectPath(e.project, '/activity')}${qs}` : org ? `${orgSettingsPath(oid, 'activity')}${qs}` : null
  }
  return (
    <WidgetCard id="org-activity-card" title="Recent activity" icon={History} flush
      link={org ? { to: orgSettingsPath(oid, 'activity'), label: 'Open activity' } : undefined}
      empty={!o.activity.events.length && 'Nothing yet. Changes by people, agents and automations show up here.'}>
      <ul className="divide-y" data-testid="org-activity">
        {o.activity.events.map((e) => {
          const to = linkOf(e)
          const row = (
            <>
              <ActorAvatar e={e} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{e.summary} <OutcomeBadge e={e} /></span>
                <span className="block truncate text-xs text-muted-foreground">{[actorName(e), e.project?.name].filter(Boolean).join(' · ')}</span>
              </span>
              <TimeAgo date={e.ts} className="shrink-0 text-xs text-muted-foreground" />
            </>
          )
          return <li key={e.id}>{to ? <Link to={to} className={widgetRowLinkClass}>{row}</Link> : <div className={widgetRowClass}>{row}</div>}</li>
        })}
      </ul>
    </WidgetCard>
  )
}
