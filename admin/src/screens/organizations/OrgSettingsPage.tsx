// 0.18 (WS-O2): organization settings, /organizations/:oid/settings/<section>, one page per section. Sections by role
// (lib/organizations.ts): administrators see everything; developers General (read-only), Projects and Usage; members
// Projects and Usage.
// TES-881: the organization's shell is a project's (OrgNav.tsx): the left sidebar has its tools (Dashboard, Projects,
// Usage, Activity: the sections with `tool`) and Settings at the bottom. Settings is every other section, with their
// grouped list beside the page as in a project's Settings (below md they are in the navigation sheet). Each section's
// header is the page's <h1>, under the breadcrumb (the organization › Settings).
// 2026-12-09: the person's role is in the account menu, and Leave is a Danger zone under General (under the first
// section for roles that do not see General).
import { useEffect, useMemo, type ReactNode } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, LogOut } from 'lucide-react'
import { toast } from 'sonner'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { useAuth } from '@/lib/auth'
import { ApiError } from '@/lib/api'
import { ORG_ROLE_INFO, ORG_SECTIONS, ORG_SECTION_GROUPS, adminOrgHref, isLastAdminError, lastOrgStore, useOrganizations, useSingleOrganization, orgApi, orgHomePath, orgKeys, orgSettingsPath, visibleOrgSections } from '@/lib/organizations'
import { InstanceShell } from '@/screens/identity/Shell'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { SectionNotFound } from '@/components/app/StateScreen' // TES-809
import { SidebarNav, type SidebarGroup } from '@/components/app/SidebarLayout'
import { SheetGroup } from '@/components/app/ServerNav'
import { READING_WIDTH, type Crumb } from '@/components/app/layout'
import { OrgSidebar } from './OrgNav'
import { SuspendedNotice } from '@/components/organizations/QuotaAlert'
import { cn } from '@/lib/utils'
import { OrgCtx, type OrgPageCtx } from './context'
import { ORG_SCREENS, orgPageCtx } from './sections'
import { useOrgModuleOn } from './OrgClientDetails'

const TITLE = 'Organization settings'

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
  const ctx = useMemo<OrgPageCtx | null>(() => (q.data ? orgPageCtx(oid, q.data, superadmin, (s, x) => `${orgSettingsPath(oid)}/${s}${x ? `/${x}` : ''}`, false, sub) : null), [q.data, oid, superadmin, sub])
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

  // TES-881: a page the server shares is that Server admin page (adminOrgHref).
  if (superadmin && single.single && single.org?.id === oid) return <Navigate to={adminOrgHref(section, sub)} replace />
  const home: Crumb = { label: summary?.name ?? q.data?.organization.name ?? 'Organization', to: orgHomePath(oid), testId: 'crumb-organization' }
  const shell = (content: ReactNode, opts: { wide?: boolean; settings?: ReactNode; sheet?: (close: () => void) => ReactNode; trail?: Crumb[] } = {}) => (
    <InstanceShell orgId={oid} sidebar={<OrgSidebar oid={oid} />} wide={opts.wide} bare={!!opts.settings} trail={opts.trail ?? [home]}
      sheetNav={opts.sheet}>
      {opts.settings ? (
        // Settings: the sections' list beside the page (md and up), as in a project's Settings.
        <div className="flex min-h-[calc(var(--app-h)-3rem)]">
          <aside className="sticky top-12 hidden h-[calc(var(--app-h)-3rem)] w-56 shrink-0 flex-col overflow-y-auto border-r bg-background md:flex" data-settings-nav="">{opts.settings}</aside>
          <div className="min-w-0 flex-1"><div className={cn('mx-auto space-y-6 px-4 py-6 sm:px-6 sm:py-8', READING_WIDTH)} data-page-width="narrow">{content}</div></div>
        </div>
      ) : content}
    </InstanceShell>
  )
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return shell(missing
      ? <EmptyState icon={Building2} variant="card" title="Organization not found" action={<Button variant="outline" asChild><Link to="/projects">Back to projects</Link></Button>}>It does not exist, or you are not a member of it.</EmptyState>
      : <ErrorState error={q.error} onRetry={() => q.refetch()} />)
  }
  if (!ctx) {
    return shell(<div className="space-y-4" aria-busy="true" aria-label="Loading the organization"><Skeleton className="h-4 w-40" /><Skeleton className="h-7 w-56" /><Skeleton className="h-4 w-80 max-w-full" /><Skeleton className="h-64 rounded-xl" /></div>)
  }

  const sections = visibleOrgSections(ctx.access, moduleOn)
  const settingsSections = sections.filter((s) => !s.tool)
  const current = sections.find((s) => s.id === section)
  // TES-809: a section that does not exist says so in the settings layout; one this role may not open (or none: the
  // settings' address) goes to the first settings section.
  const unknown = !!section && !ORG_SECTIONS.some((s) => s.id === section)
  if (!current && !unknown) return <Navigate to={orgSettingsPath(oid, (settingsSections[0] ?? sections[0]).id)} replace />
  const groups: SidebarGroup[] = ORG_SECTION_GROUPS.map((g) => ({
    id: g, label: g, testId: `org-nav-group-${g.toLowerCase()}`,
    items: settingsSections.filter((s) => s.group === g).map((s) => ({
      id: s.id, label: s.label, icon: s.icon, to: orgSettingsPath(oid, s.id), title: s.hint, testId: `org-section-${s.id}`,
      active: s.id === current?.id, current: s.id === current?.id ? 'page' as const : undefined,
    })),
  })).filter((g) => g.items.length)
  const nav = (onNavigate?: () => void) => <SidebarNav label={TITLE} testId="org-settings-nav" groups={groups} onNavigate={onNavigate} />
  // Leave sits under General; a role that does not see General finds it under its first section (Projects).
  const leaveSection = sections.some((x) => x.id === 'general') ? 'general' : sections[0].id
  const role = ctx.detail.role ? ORG_ROLE_INFO[ctx.detail.role].title : 'Project member'
  const page = (
    <>
      {ctx.suspended && <SuspendedNotice />}
      {!current
        ? <div className="min-w-0" data-testid="org-settings-page" data-section="unknown"><SectionNotFound back={{ to: orgSettingsPath(oid), label: 'Go to Organization settings' }} /></div>
        : <div className="min-w-0 space-y-6" key={current.id} data-testid="org-settings-page" data-section={current.id}>{ORG_SCREENS[current.id]()}</div>}
      {canLeave && current?.id === leaveSection && <LeaveOrganization name={ctx.org.name} role={role} onLeave={leave} />}
    </>
  )
  const tool = !!current?.tool
  return (
    <OrgCtx.Provider value={ctx}>
      {tool || !groups.length
        ? shell(page, { wide: tool })
        : shell(page, { settings: nav(), sheet: (close) => <SheetGroup label="Settings" className="border-b">{nav(close)}</SheetGroup>,
            trail: [home, { label: 'Settings', to: orgSettingsPath(oid), testId: 'crumb-settings' }] })}
    </OrgCtx.Provider>
  )
}
