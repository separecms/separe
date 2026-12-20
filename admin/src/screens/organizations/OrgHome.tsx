// TES-416 (0.43): the organization home (/organizations/<id>; /projects opens the current organization's). Only this
// organization: its name, the person's role, the members and the actions they may take (New project, Invite people,
// Organization settings), then the dashboard.
// TES-518, TES-640: the dashboard is built from widgets (GET /v1/dashboards/organization/<id>), role-aware: the
// projects with their setup and health, what needs the person, usage, recent activity (the components in
// ./home-widgets.tsx). TES-817 (K3): its administrators arrange it like a project dashboard (Edit dashboard: tabs for
// organization roles, sections, widgets, notes; components/dashboard/ArrangedDashboard.tsx) and save templates.
// Every figure is shown once: there is no row of stat cards repeating the lists.
// Data: GET /v1/organizations/:oid/overview (also the MCP tool get_organization { overview: true }).
// Opening it makes the organization the current one (the switcher and /projects follow).
// Single-organization mode (TES-624): the superadmin lands here (there is no All organizations), so the instance
// dashboard (the server checklist, health, backups, updates) follows the organization's, under "This server".
import { useEffect } from 'react'
import { Link, Navigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Ban, Building2, Plus, ShieldCheck, UserPlus } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, ErrorState, PageHeader } from '@/components/app/common'
import { ArrangedDashboard, useArrangedDashboard } from '@/components/dashboard/ArrangedDashboard'
import { ServerAttentionLink } from '@/components/dashboard/InstanceDashboard'
import { InstanceShell } from '@/screens/identity/Shell'
import { ProjectsSkeleton } from '@/screens/Projects'
import { newProjectPath } from './home-widgets'
import { OrgSidebar } from './OrgNav' // TES-881
import { ALL_ORGANIZATIONS_PATH, ORG_ROLE_INFO, SUSPENDED_TEXT, findOrg, lastOrgStore, orgApi, orgKeys, orgSettingsPath, useOrganizations, useSingleOrganization, type OrgOverview } from '@/lib/organizations'

export function OrgHomePage() {
  const { oid: key = '' } = useParams()
  const { me } = useAuth()
  const orgs = useOrganizations()
  const summary = findOrg(orgs.orgs, key)
  const single = useSingleOrganization() // TES-624: no All organizations to go back to
  const oid = summary?.id ?? key
  const q = useQuery({ queryKey: orgKeys.overview(oid), queryFn: () => orgApi.overview(oid), enabled: !!oid && orgs.supported, staleTime: 15_000 })
  // The organization the person looks at becomes the current one (the switcher and /projects follow).
  useEffect(() => { if (summary) lastOrgStore.set(me?.user.id, summary.id) }, [summary, me?.user.id])
  if (!orgs.isLoading && !orgs.supported) return <Navigate to="/projects" replace />
  const notFound = q.error instanceof ApiError && (q.error.status === 404 || q.error.code === 'organization_not_found')
  return (
    // TES-881: the organization's sidebar, as on its other pages; its Dashboard is current.
    <InstanceShell orgId={summary?.id} wide sidebar={<OrgSidebar oid={summary?.id} />}>
      {notFound ? (
        <EmptyState icon={Building2} variant="card" title="Organization not found"
          action={<Button variant="outline" asChild>{single.single ? <Link to="/projects">Back to projects</Link> : <Link to={ALL_ORGANIZATIONS_PATH}>All organizations</Link>}</Button>}>It does not exist, or you are not a member of it.</EmptyState>
      ) : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !q.data ? <HomeSkeleton />
        : <OrgHome o={q.data} serverToo={single.single && orgs.superadmin} />}
    </InstanceShell>
  )
}

function HomeSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading the organization">
      <div className="space-y-2"><Skeleton className="h-7 w-56" /><Skeleton className="h-4 w-72 max-w-full" /></div>
      <ProjectsSkeleton grid />
      <div className="grid gap-4 lg:grid-cols-2"><Skeleton className="h-48 rounded-xl" /><Skeleton className="h-48 rounded-xl" /></div>
    </div>
  )
}

function RoleBadge({ o }: { o: OrgOverview }) {
  if (o.superadmin && !o.member) {
    return (
      <Tooltip>
        <TooltipTrigger asChild><Badge variant="outline" tabIndex={0} className="gap-1 font-normal text-muted-foreground" data-testid="org-superadmin"><ShieldCheck className="size-3" aria-hidden />Superadmin access</Badge></TooltipTrigger>
        <TooltipContent className="max-w-64">You are not a member of this organization. You see it as the instance superadmin.</TooltipContent>
      </Tooltip>
    )
  }
  const label = o.role ? ORG_ROLE_INFO[o.role].title : 'Project member'
  const hint = o.role ? ORG_ROLE_INFO[o.role].description : 'You belong to this organization through the projects you are a member of.'
  return (
    <Tooltip>
      <TooltipTrigger asChild><Badge variant="secondary" tabIndex={0} className="font-normal" data-testid="org-role">{label}</Badge></TooltipTrigger>
      <TooltipContent className="max-w-64">{hint}</TooltipContent>
    </Tooltip>
  )
}

/** Who works here, under the name: the member count (a link to Members for those who manage them) and open invitations. */
function Members({ o }: { o: OrgOverview }) {
  const n = o.members.count
  const text = `${n} member${n === 1 ? '' : 's'}`
  const pending = o.members.pendingInvitations
  return (
    <span data-testid="org-members">
      {o.can.manageSettings
        ? <Link to={orgSettingsPath(o.organization.id, 'members')} className="rounded underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">{text}</Link>
        : text}
      {pending ? ` · ${pending} pending invitation${pending === 1 ? '' : 's'}` : ''}
    </span>
  )
}

function OrgHome({ o, serverToo }: { o: OrgOverview; serverToo: boolean }) {
  const oid = o.organization.id
  const s = o.organization.suspended
  const a = useArrangedDashboard({ target: { scope: 'organization', id: oid }, ctx: { overview: o } })
  return (
    <>
      <PageHeader title={<span className="min-w-0" data-testid="org-home-title">{o.organization.name}</span>} badge={<><RoleBadge o={o} />{s && <Badge variant="outline" className="gap-1 border-warning/50 text-warning"><Ban className="size-3" aria-hidden />Suspended</Badge>}</>}
        description={<Members o={o} />}
        actions={<>
          {serverToo && <ServerAttentionLink />}
          {a.editButton}
          {o.can.invite && <Button variant="outline" asChild><Link to={`${orgSettingsPath(oid, 'members')}?invite=1`} data-testid="org-home-invite"><UserPlus />Invite people</Link></Button>}
          {o.can.createProject && <Button asChild><Link to={newProjectPath(oid)} data-testid="org-home-new-project"><Plus />New project</Link></Button>}
        </>} />
      {s && (
        <div role="status" className="-mt-2 flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/5 p-4 text-sm" data-testid="org-home-suspended">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0"><p className="font-medium">{SUSPENDED_TEXT.title}</p><p className="text-muted-foreground">{SUSPENDED_TEXT.description}</p></div>
        </div>
      )}
      <ArrangedDashboard a={a} label="Organization dashboard" testId="org-dashboard" toolbarTop="top-15" />
    </>
  )
}
