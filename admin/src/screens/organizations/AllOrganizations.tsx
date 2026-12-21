// TES-416 (0.43): All organizations (/organizations), opened from the organization switcher. Every organization the person
// can open (the superadmin: every organization, marked where they are not a member) with its projects: the grouped list
// that was the Projects page until 0.42. Each organization's name opens its home. Data: GET /v1/organizations and
// GET /v1/projects?include=status. TES-518: for the superadmin, the instance dashboard (GET /v1/dashboards/instance/server)
// above the list: the server checklist, health, backups and updates (screens/instance/dashboard-widgets.tsx).
// TES-624: while the server has one organization there is no All organizations: /organizations opens its projects, and
// the instance dashboard is on the organization home (OrgHome.tsx).
import { useState } from 'react'
import { Link, Navigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Ban, Building2, FolderPlus, Settings2, ShieldCheck } from 'lucide-react'
import { api } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { InstanceShell } from '@/screens/identity/Shell'
import { EmptyState, ErrorState, PageHeader } from '@/components/app/common'
import { ProjectList, ProjectsSkeleton, ShowArchived, type ProjectWithStatus } from '@/screens/Projects'
import { ServerAttentionLink } from '@/components/dashboard/InstanceDashboard'
import { DeletedProjectsLink } from './DeletedProjects' // TES-925
import { EntityMark } from '@/components/branding/BrandImages' // TES-830
import { canCreateIn, orgHomePath, orgRoleLabel, orgSettingsPath, projectOrgId, useCurrentOrg, useSingleOrganization, type OrgSummary } from '@/lib/organizations'

export function AllOrganizationsPage() {
  const orgs = useCurrentOrg()
  const [showArchived, setShowArchived] = useState(false)
  const q = useQuery({
    queryKey: ['projects', showArchived, 'status'],
    queryFn: () => api<{ projects: ProjectWithStatus[]; archivedCount?: number }>('/v1/projects', { query: { include: 'status', ...(showArchived ? { archived: 'include' } : {}) } }),
    enabled: orgs.supported,
  })
  const single = useSingleOrganization()
  if ((!orgs.isLoading && !orgs.supported) || single.single) return <Navigate to="/projects" replace />
  const archivedCount = q.data?.archivedCount ?? 0
  return (
    <InstanceShell wide>
      <PageHeader title="All organizations"
        description={orgs.superadmin ? 'Every organization on this server and its projects. Open one for its overview.' : 'The organizations you belong to and the projects you can open in each. Open one for its overview.'}
        actions={orgs.superadmin && <><ServerAttentionLink /><Button variant="outline" asChild><Link to="/instance/organizations"><ShieldCheck />Manage organizations</Link></Button></>} />
      {(archivedCount > 0 || showArchived) && <ShowArchived checked={showArchived} onChange={setShowArchived} count={archivedCount} className="-mt-4" />}
      <DeletedProjectsLink className="-mt-4" />
      {orgs.error || q.error ? <ErrorState error={orgs.error ?? q.error} onRetry={() => { orgs.refetch(); q.refetch() }} />
        : orgs.isLoading || q.isLoading ? <ProjectsSkeleton />
        : !orgs.orgs.length ? <EmptyState icon={Building2} variant="card" title="No organizations yet">An organization administrator can invite you.</EmptyState>
        : <OrgGroups projects={q.data!.projects} orgs={orgs.orgs} currentId={orgs.current?.id} superadmin={orgs.superadmin} />}
    </InstanceShell>
  )
}

/** One section per organization, the current one first. Empty organizations say who may add a project. */
function OrgGroups({ projects, orgs, currentId, superadmin }: { projects: ProjectWithStatus[]; orgs: OrgSummary[]; currentId?: string; superadmin: boolean }) {
  const ordered = [...orgs].sort((a, b) => (a.id === currentId ? -1 : b.id === currentId ? 1 : 0))
  const known = new Set(orgs.map((o) => o.id))
  const other = projects.filter((p) => !known.has(projectOrgId(p) ?? ''))
  return (
    <div className="space-y-8" data-testid="project-groups">
      {ordered.map((o) => {
        const list = projects.filter((p) => projectOrgId(p) === o.id)
        const create = canCreateIn(o, superadmin)
        const headingId = `org-group-${o.id}`
        return (
          <section key={o.id} aria-labelledby={headingId} className="space-y-3" data-testid={`org-group-${o.id}`}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <h2 id={headingId} className="flex min-w-0 max-w-full items-center gap-2 text-base font-semibold tracking-tight">
                <EntityMark brand={o.brand} name={o.name} className="size-5 rounded-[5px]" fallback={<Building2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />} />{/* TES-830 */}
                <Link to={orgHomePath(o.id)} className="min-w-0 truncate rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50">{o.name}</Link>
              </h2>
              {/* TES-335: the person's real role here; the superadmin's access to an organization they are not in is a separate marker */}
              {!(superadmin && o.member === false) && <Badge variant="secondary" data-testid="org-role">{o.member === false ? 'Project member' : orgRoleLabel(o)}</Badge>}
              {superadmin && o.member === false && (
                <Tooltip>
                  <TooltipTrigger asChild><Badge variant="outline" tabIndex={0} className="gap-1 font-normal text-muted-foreground" data-testid="org-superadmin"><ShieldCheck className="size-3" aria-hidden />Superadmin access</Badge></TooltipTrigger>
                  <TooltipContent className="max-w-64">You are not a member of this organization. You see it as the instance superadmin.</TooltipContent>
                </Tooltip>
              )}
              {o.suspended && <Badge variant="outline" className="gap-1 border-warning/50 text-warning"><Ban className="size-3" />Suspended</Badge>}
              <div className="ml-auto flex items-center gap-1">
                {create && (
                  <Tooltip>
                    <TooltipTrigger asChild><Button variant="ghost" size="icon-sm" asChild><Link to={`/new?org=${encodeURIComponent(o.id)}`} aria-label={`New project in ${o.name}`}><FolderPlus /></Link></Button></TooltipTrigger>
                    <TooltipContent>New project in {o.name}</TooltipContent>
                  </Tooltip>
                )}
                <Tooltip>
                  <TooltipTrigger asChild><Button variant="ghost" size="icon-sm" asChild><Link to={orgSettingsPath(o.id)} aria-label={`Settings of ${o.name}`}><Settings2 /></Link></Button></TooltipTrigger>
                  <TooltipContent>Organization settings</TooltipContent>
                </Tooltip>
                <Button variant="ghost" size="sm" asChild><Link to={orgHomePath(o.id)} aria-label={`Open ${o.name}`} data-testid={`open-org-${o.id}`}>Open<ArrowRight /></Link></Button>
              </div>
            </div>
            {list.length ? <ProjectList projects={list} /> : (
              <EmptyState variant="card" size="compact" title={create ? 'No projects yet' : 'No projects you can open in this organization yet'}
                action={create && <Button variant="outline" size="sm" asChild><Link to={`/new?org=${encodeURIComponent(o.id)}`}><FolderPlus />Create the first one</Link></Button>}>
                {!create && 'A project admin can invite you.'}
              </EmptyState>
            )}
          </section>
        )
      })}
      {other.length > 0 && (
        <section aria-labelledby="org-group-other" className="space-y-3">
          <h2 id="org-group-other" className="text-base font-semibold tracking-tight">Other projects</h2>
          <ProjectList projects={other} />
        </section>
      )}
    </div>
  )
}
