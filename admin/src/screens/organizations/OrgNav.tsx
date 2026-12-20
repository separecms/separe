// TES-881: an organization's navigation, the same pattern as a project's (screens/ProjectLayout.tsx): a left sidebar
// with the organization (its mark and name, a link to its Dashboard), its tools (Dashboard, Projects, Usage, Activity:
// ORG_SECTIONS with `tool`) and Settings at the bottom, collapsible and remembered. Settings opens the other sections
// with their own list beside the page, as a project's Settings does (OrgSettingsPage.tsx). Below lg the same links are
// in the navigation sheet under "This organization". The sidebar, its heading and the list are the shared ones in
// components/app/SidebarLayout.tsx (Server admin uses them too).
// Single-organization mode (TES-624): the instance admin's links lead to Server admin, where the organization's pages
// are (adminOrgHref: a page the server shares, such as Activity, is the server's page there).
import { useLocation } from 'react-router'
import { Building2, LayoutDashboard, Settings } from 'lucide-react'
import { EntityMark } from '@/components/branding/BrandImages'
import { SheetGroup } from '@/components/app/ServerNav'
import { CollapsibleSidebar, SidebarFooterLink, SidebarNav, SidebarScopeHeading, type SidebarItem } from '@/components/app/SidebarLayout'
import { adminOrgHref, orgAccess, orgHomePath, orgSettingsPath, useCurrentOrg, useSingleOrganization, visibleOrgSections, type OrgSectionId, type OrgSummary } from '@/lib/organizations'

const COLLAPSED_KEY = 'orgNav.collapsed'
export const ORG_DASHBOARD_LABEL = 'Dashboard'

/** The organization section of the current URL: /organizations/<oid>/settings/<section>, or the Dashboard. */
function useOrgLocation() {
  const path = useLocation().pathname
  const m = /^\/organizations\/[^/]+\/settings(?:\/([^/]+))?/.exec(path)
  return { section: m ? (m[1] ?? '') : undefined, home: !m && (path === '/projects' || /^\/organizations\/[^/]+\/?$/.test(path)) }
}

/**
 * The organization's links for this person: its tools and Settings (the first settings section their role opens).
 * `settingsSection`: the settings section open on the page, so Settings is current there.
 */
export function useOrgNav(oid?: string) {
  const { current, superadmin, supported } = useCurrentOrg(oid)
  const single = useSingleOrganization()
  const loc = useOrgLocation()
  const org: OrgSummary | undefined = supported ? current : undefined
  if (!org) return { org: undefined, tools: [] as SidebarItem[], settings: null as SidebarItem | null }
  const inAdmin = superadmin && single.single && single.org?.id === org.id
  const href = (s: OrgSectionId) => (inAdmin ? adminOrgHref(s) : orgSettingsPath(org.id, s))
  const sections = visibleOrgSections(orgAccess(org.role, superadmin))
  const tools: SidebarItem[] = [
    { id: 'dashboard', label: ORG_DASHBOARD_LABEL, icon: LayoutDashboard, to: orgHomePath(org.id), active: loc.home, current: loc.home ? 'page' : undefined, testId: 'org-nav-dashboard', title: 'The organization\'s projects, what needs you, usage and recent activity' },
    ...sections.filter((s) => s.tool).map((s) => ({ id: s.id, label: s.label, icon: s.icon, to: href(s.id), title: s.hint, testId: `org-nav-${s.id}`,
      active: loc.section === s.id, current: loc.section === s.id ? 'page' as const : undefined })),
  ]
  const first = sections.find((s) => !s.tool)
  const onSettings = loc.section !== undefined && !sections.some((s) => s.tool && s.id === loc.section)
  const settings: SidebarItem | null = first ? { id: 'settings', label: 'Settings', icon: Settings, to: href(first.id), title: `Settings of ${org.name}`, testId: 'org-nav-settings', active: onSettings, current: onSettings ? 'true' : undefined } : null
  return { org, tools, settings }
}

const mark = (org: OrgSummary) => <EntityMark brand={org.brand} name={org.name} className="size-7 rounded-md" fallback={<span className="flex size-7 items-center justify-center rounded-md border bg-muted/50 text-muted-foreground"><Building2 className="size-4" aria-hidden /></span>} />

/** The organization's sidebar (lg and up). Nothing on a server without organizations. */
export function OrgSidebar({ oid }: { oid?: string }) {
  const { org, tools, settings } = useOrgNav(oid)
  if (!org) return null
  return (
    <CollapsibleSidebar storageKey={COLLAPSED_KEY} testId="org-sidebar"
      heading={(collapsed) => <SidebarScopeHeading mark={mark(org)} name={org.name} kind="Organization" to={orgHomePath(org.id)} collapsed={collapsed} testId="org-sidebar-heading" />}
      footer={settings ? (collapsed) => <SidebarFooterLink item={settings} collapsed={collapsed} /> : undefined}>
      {(collapsed) => <SidebarNav label="Organization" testId="org-nav" collapsed={collapsed} groups={[{ id: 'tools', label: 'Tools', hideLabel: true, items: tools }]} />}
    </CollapsibleSidebar>
  )
}

/** Below lg: the same links in the navigation sheet, under "This organization". */
export function OrgSheetNav({ oid, onNavigate }: { oid?: string; onNavigate: () => void }) {
  const { org, tools, settings } = useOrgNav(oid)
  if (!org) return null
  return (
    <SheetGroup label="This organization" className="border-b">
      <SidebarNav label="Organization" testId="sheet-org-nav" onNavigate={onNavigate} groups={[{ id: 'tools', label: org.name, items: settings ? [...tools, settings] : tools }]} />
    </SheetGroup>
  )
}
