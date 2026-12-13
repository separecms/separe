// 0.18 (WS-O2): organization settings, /organizations/:oid/settings/<section>, one page per section. Sections by role
// (lib/organizations.ts): administrators see everything; developers General (read-only), Projects and Usage; members
// Projects and Usage.
// 2026-11-23 (org-settings-shell): the same shell as Server admin (components/app/SidebarLayout.tsx). From lg up a
// full-height left sidebar: the way back to the organization's projects, "Organization settings" as a small label, the
// organization's name, the grouped sections and Collapse. Below lg the sections are in the navigation sheet and a crumb
// above the page says where you are. Each section's header is the page's <h1>.
// 2026-12-09: the sidebar has no role badge and no ⋯ menu. The person's role is in the account menu, and Leave is a
// Danger zone under General (under the first section for roles that do not see General).
import { useEffect, useMemo, type ReactNode } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, LogOut } from 'lucide-react'
import { toast } from 'sonner'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { useAuth } from '@/lib/auth'
import { ApiError } from '@/lib/api'
import { ORG_ROLE_INFO, ORG_SECTIONS, ORG_SECTION_GROUPS, adminOrgPath, isLastAdminError, lastOrgStore, useOrganizations, useSingleOrganization, orgApi, orgHomePath, orgKeys, orgSettingsPath, visibleOrgSections } from '@/lib/organizations'
import { InstanceShell } from '@/screens/identity/Shell'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { SectionNotFound } from '@/components/app/StateScreen' // TES-809
import { CollapsibleSidebar, SidebarCrumb, SidebarHeading, SidebarNav, type SidebarGroup } from '@/components/app/SidebarLayout'
import { SuspendedNotice } from '@/components/organizations/QuotaAlert'
import { cn } from '@/lib/utils'
import { OrgCtx, type OrgPageCtx } from './context'
import { ORG_SCREENS, orgPageCtx } from './sections'
import { useOrgModuleOn } from './OrgClientDetails'

const TITLE = 'Organization settings'
const COLLAPSED_KEY = 'orgNav.collapsed'

/** The desktop sidebar of Organization settings; `nav` is the section list (skeleton lines while the organization loads). */
function OrgSidebar({ oid, name, nav }: { oid: string; name?: string; nav: (collapsed: boolean) => ReactNode }) {
  return (
    <CollapsibleSidebar storageKey={COLLAPSED_KEY} testId="org-settings-sidebar"
      heading={(collapsed) => <SidebarHeading icon={Building2} title={TITLE} name={name} back={{ to: orgHomePath(oid), label: 'Projects', testId: 'org-settings-back' }}
        collapsed={collapsed} testId="org-settings-heading" />}>
      {nav}
    </CollapsibleSidebar>
  )
}

/** Leaving the organization, as the Danger zone of the settings: what it costs, then the button (a dialog confirms). */
function LeaveOrganization({ name, role, onLeave }: { name: string; role: string; onLeave: () => void }) {
  return (
    <section aria-labelledby="org-danger-zone-title" className="mt-6 rounded-xl border border-destructive/30" data-testid="org-danger-zone">
      <h2 id="org-danger-zone-title" className="border-b border-destructive/20 px-4 py-3 text-sm font-semibold sm:px-5">Danger zone</h2>
      <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:p-5">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="font-medium">Leave organization</h3>
          <p className="text-sm text-muted-foreground">
            Your role in <span className="font-medium text-foreground [overflow-wrap:anywhere]">{name}</span> is <span className="font-medium text-foreground">{role}</span>. If you leave, you lose it and your memberships in its projects. An administrator can invite you again.
          </p>
        </div>
        <Button type="button" variant="outline" onClick={onLeave} className="shrink-0 text-destructive hover:text-destructive" data-testid="org-leave"><LogOut />Leave organization…</Button>
      </div>
    </section>
  )
}

export function OrgSettingsPage() {
  const { oid = '', section, sub } = useParams()
  const { me, refresh } = useAuth()
  const navigate = useNavigate()
  const q = useQuery({ queryKey: orgKeys.detail(oid), queryFn: () => orgApi.get(oid) })
  useEffect(() => { if (q.data) lastOrgStore.set(me?.user.id, oid) }, [!!q.data, oid, me?.user.id])
  const superadmin = !!me?.user.isInstanceAdmin
  const ctx = useMemo<OrgPageCtx | null>(() => (q.data ? orgPageCtx(oid, q.data, superadmin, (s, x) => `${orgSettingsPath(oid)}/${s}${x ? `/${x}` : ''}`) : null), [q.data, oid, superadmin])
  // TES-624: while the server has one organization, the instance admin finds its sections in Server admin.
  const single = useSingleOrganization()
  const moduleOn = useOrgModuleOn(q.data?.organization.settings) // TES-823: module sections show while their module is on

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
      <InstanceShell orgId={oid} sidebar={<OrgSidebar oid={oid} name={summary?.name} nav={skeleton} />}>
        <div className="space-y-4" aria-busy="true" aria-label="Loading the organization"><Skeleton className="h-7 w-56" /><Skeleton className="h-4 w-80 max-w-full" /><Skeleton className="h-64 rounded-xl" /></div>
      </InstanceShell>
    )
  }

  const sections = visibleOrgSections(ctx.access, moduleOn)
  const current = sections.find((s) => s.id === section)
  // TES-809: a section that does not exist says so in the settings layout; one this role may not open goes to the first.
  const unknown = !!section && !ORG_SECTIONS.some((s) => s.id === section)
  if (!current && !unknown) return <Navigate to={orgSettingsPath(oid, sections[0].id)} replace />
  const groups: SidebarGroup[] = ORG_SECTION_GROUPS.map((g) => ({
    id: g, label: g, testId: `org-nav-group-${g.toLowerCase()}`,
    items: sections.filter((s) => s.group === g).map((s) => ({
      id: s.id, label: s.label, icon: s.icon, to: orgSettingsPath(oid, s.id), title: s.hint, testId: `org-section-${s.id}`,
      active: s.id === current?.id, current: s.id === current?.id ? 'page' as const : undefined,
    })),
  })).filter((g) => g.items.length)
  const nav = (collapsed: boolean, onNavigate?: () => void) => <SidebarNav label={TITLE} testId="org-settings-nav" groups={groups} collapsed={collapsed} onNavigate={onNavigate} />
  // Leave sits under General; a role that does not see General finds it under its first section.
  const leaveSection = sections.some((x) => x.id === 'general') ? 'general' : sections[0].id
  const role = ctx.detail.role ? ORG_ROLE_INFO[ctx.detail.role].title : 'Project member'
  return (
    <OrgCtx.Provider value={ctx}>
      <InstanceShell orgId={oid}
        sidebar={<OrgSidebar oid={oid} name={ctx.org.name} nav={(collapsed) => nav(collapsed)} />}
        sheetNav={(close) => nav(false, close)}>
        <SidebarCrumb icon={Building2} title={TITLE} subtitle={<span className="block truncate font-medium text-foreground" title={ctx.org.name}>{ctx.org.name}</span>} back={{ to: orgHomePath(oid), label: 'Projects' }} testId="org-settings-crumb" />
        {ctx.suspended && <SuspendedNotice />}
        {!current
          ? <div className="min-w-0" data-testid="org-settings-page" data-section="unknown"><SectionNotFound back={{ to: orgSettingsPath(oid), label: 'Go to Organization settings' }} /></div>
          : <div className="min-w-0 space-y-6" key={current.id} data-testid="org-settings-page" data-section={current.id}>{ORG_SCREENS[current.id]()}</div>}
        {canLeave && current?.id === leaveSection && <LeaveOrganization name={ctx.org.name} role={role} onLeave={leave} />}
      </InstanceShell>
    </OrgCtx.Provider>
  )
}
