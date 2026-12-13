// TES-624 (single-organization mode): while the server has one organization, its sections (General, Projects, Usage,
// Activity, Members, Roles, Tokens & connections, Modules & plugins, Email, AI instructions) are the Organization group of
// Server admin: /instance/organization/<section>[/<sub>]. The same screens as Organization settings (./sections.tsx),
// with the Server admin sidebar around them (AdminPage.tsx). With a second organization the group goes away and this
// page sends the admin to Server admin › Organizations, where each organization opens its own settings.
import { useMemo } from 'react'
import { Navigate, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { SectionNotFound } from '@/components/app/StateScreen' // TES-809
import { SuspendedNotice } from '@/components/organizations/QuotaAlert'
import { ORG_SECTIONS, adminOrgPath, orgApi, orgKeys, useSingleOrganization, visibleOrgSections } from '@/lib/organizations'
import { OrgCtx, type OrgPageCtx } from './context'
import { ORG_SCREENS, orgPageCtx } from './sections'
import { useOrgModuleOn } from './OrgClientDetails'

const loading = <div className="space-y-4" aria-busy="true" aria-label="Loading the organization"><Skeleton className="h-7 w-56" /><Skeleton className="h-4 w-80 max-w-full" /><Skeleton className="h-64 rounded-xl" /></div>

export function AdminOrganizationPanel() {
  const { section } = useParams()
  const single = useSingleOrganization()
  const oid = single.org?.id ?? ''
  const q = useQuery({ queryKey: orgKeys.detail(oid), queryFn: () => orgApi.get(oid), enabled: !!oid })
  const ctx = useMemo<OrgPageCtx | null>(() => (q.data ? orgPageCtx(oid, q.data, true, adminOrgPath, true) : null), [q.data, oid])
  const moduleOn = useOrgModuleOn(q.data?.organization.settings) // TES-823
  if (!single.org) return single.loading ? loading : <Navigate to="/instance/organizations" replace />
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!ctx) return loading
  const sections = visibleOrgSections(ctx.access, moduleOn)
  const current = sections.find((s) => s.id === section)
  // TES-809: a section that does not exist says so; one this role may not open goes to the first.
  if (!current) return section && !ORG_SECTIONS.some((s) => s.id === section)
    ? <SectionNotFound back={{ to: adminOrgPath(), label: 'Go to the organization' }} />
    : <Navigate to={adminOrgPath(sections[0].id)} replace />
  return (
    <OrgCtx.Provider value={ctx}>
      {ctx.suspended && <SuspendedNotice />}
      <div className="min-w-0 space-y-6" key={current.id} data-testid="org-settings-page" data-section={current.id} data-organization={oid}>{ORG_SCREENS[current.id]()}</div>
    </OrgCtx.Provider>
  )
}
