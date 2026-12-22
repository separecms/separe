// TES-624 (single-organization mode): while the server has one organization, its sections are part of Server admin. The
// same screens as Organization settings (./sections.tsx), with the Server admin sidebar around them (AdminPage.tsx).
// With a second organization this goes away and the page sends the admin to Server admin › Organizations, where each
// organization opens its own settings.
// TES-881: the organization's own sections (General, Projects, Usage, Members, Roles, Two-factor) are the Organization
// group, at /instance/organization/<section>[/<sub>]. A section the server has too (API, Approvals, Client details,
// Notifications, Email, AI, Modules & plugins, Activity's settings: `server` in ORGANIZATION) is a part of that
// Server admin page (AdminOrgPart, #organization); its old address here redirects there.
import { useMemo } from 'react'
import { Navigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { SectionNotFound } from '@/components/app/StateScreen' // TES-809
import { SuspendedNotice } from '@/components/organizations/QuotaAlert'
import { ORGANIZATION, adminOrgHref, adminOrgPath, orgApi, orgEnv, orgKeys, pairPartOn, useSingleOrganization } from '@/lib/organizations'
import { locate, refusal, resolve } from '@/lib/nav-tree'
import { PagePart } from '@/screens/instance/AdminSections'
import { OrgCtx, type OrgPageCtx } from './context'
import { ORG_SCREENS, orgPageCtx } from './sections'
import { useOrgModuleOn } from './OrgClientDetails'

const loading = <div className="space-y-4" aria-busy="true" aria-label="Loading the organization"><Skeleton className="h-7 w-56" /><Skeleton className="h-4 w-80 max-w-full" /><Skeleton className="h-64 rounded-xl" /></div>

export function AdminOrganizationPanel() {
  const { section, sub, item } = useParams()
  const single = useSingleOrganization()
  const oid = single.org?.id ?? ''
  const q = useQuery({ queryKey: orgKeys.detail(oid), queryFn: () => orgApi.get(oid), enabled: !!oid })
  const ctx = useMemo<OrgPageCtx | null>(() => (q.data ? orgPageCtx(oid, q.data, true, adminOrgPath, true, sub) : null), [q.data, oid, sub])
  const moduleOn = useOrgModuleOn(q.data?.organization.settings) // TES-823
  // TES-881: a section the server has too is part of that Server admin page (its own sub-pages and items, an email or a digest, stay here).
  const pair = locate(ORGANIZATION, [section ?? ''])?.node.server
  if (!single.org) return single.loading ? loading : <Navigate to="/instance/organizations" replace />
  if (pair && !item && (!sub || pair.subs?.includes(sub))) return <Navigate to={adminOrgHref(section, sub)} replace />
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!ctx) return loading
  const at = resolve(ORGANIZATION, section ? [section] : [], orgEnv(ctx.access, moduleOn))
  // TES-809: a section that does not exist says so; one of a module that is off goes to the first.
  if (at.kind === 'unknown') return <SectionNotFound back={{ to: adminOrgPath(), label: 'Go to the organization' }} />
  if (at.kind !== 'page') return <Navigate to={adminOrgPath(...at.to)} replace />
  const current = at.node
  return (
    <OrgCtx.Provider value={ctx}>
      {ctx.suspended && <SuspendedNotice />}
      <div className="min-w-0 space-y-6" key={current.id} data-testid="org-settings-page" data-section={current.id} data-organization={oid}>{ORG_SCREENS[current.id]()}</div>
    </OrgCtx.Provider>
  )
}

/**
 * TES-881: the organization's part of a Server admin page the server and the organization both have (single-organization
 * mode): under the server's part, as #organization, with the organization's screen of the same thing (`server`
 * in ORGANIZATION). Nothing on other pages, with more than one organization, or while the section is hidden for it.
 */
export function AdminOrgPart({ item, sub }: { item: string; sub?: string }) {
  const single = useSingleOrganization()
  const oid = single.org?.id ?? ''
  const section = ORGANIZATION.nodes.find((s) => s.server?.item === item)
  const shown = !!section?.server && pairPartOn(section.server, sub)
  const q = useQuery({ queryKey: orgKeys.detail(oid), queryFn: () => orgApi.get(oid), enabled: !!oid && shown })
  const ctx = useMemo<OrgPageCtx | null>(() => (q.data ? orgPageCtx(oid, q.data, true, adminOrgPath, true, sub, true) : null), [q.data, oid, sub])
  const moduleOn = useOrgModuleOn(q.data?.organization.settings)
  if (!section || !shown || !single.org) return null
  if (q.error) return <PagePart id="organization"><ErrorState error={q.error} onRetry={() => q.refetch()} /></PagePart>
  if (!ctx) return <PagePart id="organization">{loading}</PagePart>
  if (refusal(section, orgEnv(ctx.access, moduleOn))) return null
  return (
    <OrgCtx.Provider value={ctx}>
      <PagePart id="organization">
        <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase" data-testid="admin-part-organization-name">Organization: {ctx.org.name}</p>
        <div className="min-w-0 space-y-6" data-testid="org-settings-page" data-section={section.id} data-organization={oid}>{ORG_SCREENS[section.id]()}</div>
      </PagePart>
    </OrgCtx.Provider>
  )
}
