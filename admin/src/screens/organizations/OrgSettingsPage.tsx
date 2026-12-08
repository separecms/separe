// 0.18 (WS-O2): organization settings, /organizations/:oid/settings/<section>, one page per section. Sections by role
// (lib/organizations.ts): administrators see everything; developers General (read-only), Projects and Usage; members
// Projects and Usage.
// 2026-11-23 (org-settings-shell): the same shell as Server admin (components/app/SidebarLayout.tsx). From lg up a
// full-height left sidebar: "Organization settings", the organization and the person's role, the way back to its
// projects, the ⋯ menu (Leave), the grouped sections and Collapse. Below lg the sections are in the navigation sheet and
// a crumb above the page says where you are. Each section's header is the page's <h1>.
import { useEffect, useMemo, type ReactNode } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, LogOut, MoreHorizontal } from 'lucide-react'
import { toast } from 'sonner'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { useAuth } from '@/lib/auth'
import { ApiError } from '@/lib/api'
import { useMediaQuery } from '@/lib/hooks'
import { ORG_SECTION_GROUPS, adminOrgPath, isLastAdminError, lastOrgStore, useOrganizations, useSingleOrganization, orgApi, orgHomePath, orgKeys, orgSettingsPath, visibleOrgSections } from '@/lib/organizations'
import { InstanceShell } from '@/screens/identity/Shell'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CollapsibleSidebar, SidebarCrumb, SidebarHeading, SidebarNav, type SidebarGroup } from '@/components/app/SidebarLayout'
import { OrgRoleBadge, SuspendedNotice } from '@/components/organizations/QuotaAlert'
import { cn } from '@/lib/utils'
import { OrgCtx, type OrgPageCtx } from './context'
import { ORG_SCREENS, orgPageCtx } from './sections'

const TITLE = 'Organization settings'
const COLLAPSED_KEY = 'orgNav.collapsed'

/** The organization's name and the person's role in it: the sidebar's subtitle (and the crumb's on phones). */
function OrgContext({ name, badge, testId }: { name: string; badge?: ReactNode; testId?: string }) {
  // The badge wraps under a name that leaves it no room (the sidebar is narrow); a name longer than the line truncates.
  return <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1" data-testid={testId}><span className="max-w-full truncate font-medium text-foreground" title={name}>{name}</span>{badge}</span>
}

/** The desktop sidebar of Organization settings; `nav` is the section list (skeleton lines while the organization loads). */
function OrgSidebar({ oid, subtitle, menu, nav }: { oid: string; subtitle?: ReactNode; menu?: (collapsed: boolean) => ReactNode; nav: (collapsed: boolean) => ReactNode }) {
  return (
    <CollapsibleSidebar storageKey={COLLAPSED_KEY} testId="org-settings-sidebar"
      heading={(collapsed) => <SidebarHeading icon={Building2} title={TITLE} subtitle={subtitle} back={{ to: orgHomePath(oid), label: 'Projects', testId: 'org-settings-back' }}
        menu={menu?.(collapsed)} collapsed={collapsed} testId="org-settings-heading" />}>
      {nav}
    </CollapsibleSidebar>
  )
}

export function OrgSettingsPage() {
  const { oid = '', section, sub } = useParams()
  const { me, refresh } = useAuth()
  const navigate = useNavigate()
  const desktop = useMediaQuery('(min-width: 1024px)') // the sidebar's breakpoint: the ⋯ menu sits in the sidebar or in the crumb
  const q = useQuery({ queryKey: orgKeys.detail(oid), queryFn: () => orgApi.get(oid) })
  useEffect(() => { if (q.data) lastOrgStore.set(me?.user.id, oid) }, [!!q.data, oid, me?.user.id])
  const superadmin = !!me?.user.isInstanceAdmin
  const ctx = useMemo<OrgPageCtx | null>(() => (q.data ? orgPageCtx(oid, q.data, superadmin, (s, x) => `${orgSettingsPath(oid)}/${s}${x ? `/${x}` : ''}`) : null), [q.data, oid, superadmin])
  // TES-624: while the server has one organization, the instance admin finds its sections in Server admin.
  const single = useSingleOrganization()

  // 0.18: anyone who is really in the organization may leave it (the last administrator gets 409 last_administrator).
  const orgs = useOrganizations()
  const qc = useQueryClient()
  const summary = orgs.orgs.find((o) => o.id === oid)
  const canLeave = !!q.data?.role && summary?.member !== false && !!me
  const leave = async () => {
    if (!q.data || !me) return
    const name = q.data.organization.name
    if (!(await confirmDialog({ title: `Leave “${name}”?`, destructive: true, confirmLabel: 'Leave organization',
      description: 'You lose your organization role and your memberships in its projects. An administrator can invite you again.' }))) return
    try {
      await orgApi.removeMember(oid, me.user.id)
      toast.success(`You left ${name}`)
      await Promise.all([qc.invalidateQueries({ queryKey: orgKeys.list }), qc.invalidateQueries({ queryKey: ['projects'] }), refresh()])
      navigate('/projects')
    } catch (e) {
      if (isLastAdminError(e)) toast.error('An organization needs at least one administrator', { description: 'Make another member an administrator first, then leave.' })
      else toastError(e)
    }
  }

  if (superadmin && single.single && single.org?.id === oid) return <Navigate to={adminOrgPath(section, sub)} replace />
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return (
      <InstanceShell orgId={oid}>
        {missing
          ? <EmptyState icon={Building2} variant="card" title="Organization not found" action={<Button variant="outline" asChild><Link to="/projects">Back to projects</Link></Button>}>It does not exist, or you are not a member of it.</EmptyState>
          : <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      </InstanceShell>
    )
  }
  if (!ctx) {
    const skeleton = (collapsed: boolean) => (
      <div className={cn('flex flex-1 flex-col gap-2 py-3', collapsed ? 'items-center px-2' : 'px-5')} aria-hidden>
        {Array.from({ length: 6 }, (_, n) => <Skeleton key={n} className={collapsed ? 'size-6' : 'h-5 w-full'} />)}
      </div>
    )
    return (
      <InstanceShell orgId={oid} sidebar={<OrgSidebar oid={oid} subtitle={summary && <OrgContext name={summary.name} />} nav={skeleton} />}>
        <div className="space-y-4" aria-busy="true" aria-label="Loading the organization"><Skeleton className="h-7 w-56" /><Skeleton className="h-4 w-80 max-w-full" /><Skeleton className="h-64 rounded-xl" /></div>
      </InstanceShell>
    )
  }

  const sections = visibleOrgSections(ctx.access)
  const current = sections.find((s) => s.id === section)
  if (!current) return <Navigate to={orgSettingsPath(oid, sections[0].id)} replace />
  const groups: SidebarGroup[] = ORG_SECTION_GROUPS.map((g) => ({
    id: g, label: g, testId: `org-nav-group-${g.toLowerCase()}`,
    items: sections.filter((s) => s.group === g).map((s) => ({
      id: s.id, label: s.label, icon: s.icon, to: orgSettingsPath(oid, s.id), title: s.hint, testId: `org-section-${s.id}`,
      active: s.id === current.id, current: s.id === current.id ? 'page' as const : undefined,
    })),
  })).filter((g) => g.items.length)
  const nav = (collapsed: boolean, onNavigate?: () => void) => <SidebarNav label={TITLE} testId="org-settings-nav" groups={groups} collapsed={collapsed} onNavigate={onNavigate} />
  const context = <OrgContext name={ctx.org.name} badge={<OrgRoleBadge role={ctx.detail.role} superadmin={superadmin} />} />
  // 2026-11-22: Leave lives in a small ⋯ menu: beside the way back in the sidebar from lg up, in the crumb below.
  const menu = (collapsed: boolean) => canLeave && (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size={collapsed ? 'icon-sm' : 'icon-xs'} className={cn('text-muted-foreground', !collapsed && '-my-0.5')} aria-label="More organization actions" title="More actions" data-testid="org-more"><MoreHorizontal className="size-4" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={collapsed ? 'start' : 'end'} side={collapsed ? 'right' : 'bottom'} className="w-56">
        <DropdownMenuItem variant="destructive" onSelect={leave} data-testid="org-leave"><LogOut />Leave organization…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
  return (
    <OrgCtx.Provider value={ctx}>
      <InstanceShell orgId={oid}
        sidebar={<OrgSidebar oid={oid} subtitle={<OrgContext name={ctx.org.name} badge={<OrgRoleBadge role={ctx.detail.role} superadmin={superadmin} />} testId="org-context" />}
          menu={desktop ? menu : undefined} nav={(collapsed) => nav(collapsed)} />}
        sheetNav={(close) => nav(false, close)}>
        <SidebarCrumb icon={Building2} title={TITLE} subtitle={context} back={{ to: orgHomePath(oid), label: 'Projects' }} actions={!desktop && menu(false)} testId="org-settings-crumb" />
        {ctx.suspended && <SuspendedNotice />}
        <div className="min-w-0 space-y-6" key={current.id} data-testid="org-settings-page" data-section={current.id}>{ORG_SCREENS[current.id]()}</div>
      </InstanceShell>
    </OrgCtx.Provider>
  )
}
