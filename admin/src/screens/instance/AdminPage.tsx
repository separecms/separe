// 0.17: one Server admin area (2026-11-22: "Admin" before) for running the instance (audit #3, #14), out of the editors' navigation. Instance admins only.
// 0.37 (TES-376): the sections sit in a left sidebar grouped by topic (People, Monitoring, Platform, Security, Services),
// like the project sidebar; the registry is ./nav.ts. URLs stay /instance/<section>[/<sub>].
// Analytics and Firewall are optional modules: they show only while the module is on for the instance; opened by URL
// while off, the page says so. Organizations needs a server with organizations.
// TES-624: while the server has one organization, /instance/organization/<section>[/<sub>] is that organization's
// section (AdminOrganization.tsx), in the Organization group of the sidebar.
import { Suspense, type ReactNode } from 'react'
import { Navigate, useLocation, useParams } from 'react-router'
import { aiActivityRedirect } from '@/lib/detail-pages'
import { ModuleOff } from '@/components/app/ModuleOff'
import { SectionNotFound } from '@/components/app/StateScreen' // TES-809
import { named } from '@/lib/lazy'
import { Skeleton } from '@/components/ui/skeleton'
import { InstanceShell } from '@/screens/identity/Shell'
import { AdminNavList, AdminSidebar, ServerAdminCrumb } from './AdminNav'
import { ADMIN_MOVED, adminItemOwns, findAdminItem, useAdminNav, type AdminSection } from './nav'

// The analytics panel brings the charts: its own chunk (TES-015).
const InstanceAnalyticsPanel = named(() => import('@/screens/analytics/InstanceAnalyticsPage'), 'InstanceAnalyticsPanel')
const InstanceBackupsPanel = named(() => import('@/screens/backups/BackupsPanel'), 'InstanceBackupsPanel') // TES-430
const InstanceActivityPanel = named(() => import('@/screens/activity/ActivityPage'), 'InstanceActivityPanel') // 0.34 (TES-365)

// The other panels as well: Admin opens on one of them and loads the rest when they are opened.
const UsersPanel = named(() => import('@/screens/identity/UsersPage'), 'UsersPanel')
const InstanceFirewallPanel = named(() => import('@/screens/firewall/InstanceFirewallPage'), 'InstanceFirewallPanel')
const OrganizationsPanel = named(() => import('@/screens/organizations/AdminOrganizations'), 'OrganizationsPanel') // 0.18 (WS-O2)
const ModulesPanel = named(() => import('@/screens/instance/ModulesPage'), 'ModulesPanel')
const PluginsPanel = named(() => import('@/screens/instance/PluginsPage'), 'PluginsPanel')
const HealthPanel = named(() => import('@/screens/instance/HealthPage'), 'HealthPanel')
const InstanceEmailPanel = named(() => import('@/screens/instance/InstanceEmail'), 'InstanceEmailPanel')
const InstanceAiPanel = named(() => import('@/screens/instance/InstanceAi'), 'InstanceAiPanel') // 0.21 (WS-W)
const UpdatesPanel = named(() => import('@/screens/instance/UpdatesPage'), 'UpdatesPanel') // TES-355
// TES-825: Site address with Search engines and Address search; Sign-in methods with Sessions (AdminSections.tsx).
const SitePanel = named(() => import('@/screens/instance/AdminSections'), 'SitePanel') // TES-396
const SignInPanel = named(() => import('@/screens/instance/AdminSections'), 'SignInPanel') // TES-537
const ClientDetailsPanel = named(() => import('@/screens/instance/ClientDetailsPage'), 'ClientDetailsPanel') // TES-700
const NotificationsPanel = named(() => import('@/screens/instance/NotificationsPage'), 'NotificationsPanel') // the notifications module
const InstanceDigestsPanel = named(() => import('@/screens/instance/InstanceDigests'), 'InstanceDigestsPanel') // TES-819: the digests module
const LiveTrafficPanel = named(() => import('@/screens/security/SecurityPages'), 'LiveTrafficPanel') // TES-767; TES-825: with the Sign-ins tab
const InstanceTokensPanel = named(() => import('@/screens/instance/InstanceTokensPage'), 'InstanceTokensPanel') // TES-475
const InstanceApprovalsPanel = named(() => import('@/screens/instance/InstanceApprovalsPage'), 'InstanceApprovalsPanel') // TES-694
const DatabasePanel = named(() => import('@/screens/instance/DatabasePage'), 'DatabasePanel') // 2026-11-16: Server admin › Database & storage; TES-825: & storage
const AdminOrganizationPanel = named(() => import('@/screens/organizations/AdminOrganization'), 'AdminOrganizationPanel') // TES-624
const InstancePluginSettings = named(() => import('@/screens/instance/PluginSettingsPage'), 'InstancePluginSettings') // Configure of a plugin in Server admin › Modules & plugins

const loading = <div className="space-y-3" aria-busy="true"><Skeleton className="h-8 w-48" /><Skeleton className="h-64" /></div>

/** Each section's panel; a panel with sub-items reads its page with useAdminSub(). */
const PANELS: Record<AdminSection, () => ReactNode> = {
  users: () => <UsersPanel />,
  organizations: () => <OrganizationsPanel />,
  activity: () => <InstanceActivityPanel />,
  health: () => <HealthPanel />,
  database: () => <DatabasePanel />,
  analytics: () => <InstanceAnalyticsPanel />,
  site: () => <SitePanel />,
  updates: () => <UpdatesPanel />,
  modules: () => <ModulesPanel />,
  plugins: () => <PluginsPanel />,
  firewall: () => <InstanceFirewallPanel />,
  traffic: () => <LiveTrafficPanel />, // TES-767
  'sign-in': () => <SignInPanel />,
  tokens: () => <InstanceTokensPanel />,
  approvals: () => <InstanceApprovalsPanel />, // TES-694
  'client-details': () => <ClientDetailsPanel />, // TES-700
  notifications: () => <NotificationsPanel />, // the notifications module
  digests: () => <InstanceDigestsPanel />, // TES-819
  email: () => <InstanceEmailPanel />,
  ai: () => <InstanceAiPanel />,
  backups: () => <InstanceBackupsPanel />,
}

export function AdminPage({ tab: fixed }: { tab?: AdminSection | 'organization' }) {
  const params = useParams()
  const { search } = useLocation()
  const tab = fixed ?? params.section
  const nav = useAdminNav()
  if (!nav.admin) return <Navigate to="/projects" replace />
  // Server admin › Modules & plugins › Configure: /instance/plugin-settings/<plugin>[/<page>], the settings of a plugin that is on.
  if (tab === 'plugin-settings') {
    const [name = '', page] = (params['*'] ?? '').split('/').map((x) => decodeURIComponent(x))
    if (!name) return <Navigate to="/instance/modules" replace />
    return (
      <InstanceShell sidebar={<AdminSidebar />} sheetNav={(close) => <AdminNavList onNavigate={close} />}>
        <ServerAdminCrumb />
        <div className="space-y-6" data-testid="admin-page" data-section="plugin-settings">
          <Suspense fallback={loading}><InstancePluginSettings key={name} name={name} page={page || undefined} /></Suspense>
        </div>
      </InstanceShell>
    )
  }
  // TES-624: the organization's sections (single-organization mode); the route names the section `section`.
  if (tab === 'organization') {
    return (
      <InstanceShell wide={params.section === 'activity'} sidebar={<AdminSidebar />} sheetNav={(close) => <AdminNavList onNavigate={close} />}>
        <ServerAdminCrumb />
        <div className="space-y-6" data-testid="admin-page" data-section="organization">
          <Suspense fallback={loading}><AdminOrganizationPanel /></Suspense>
        </div>
      </InstanceShell>
    )
  }
  // TES-825: a page that moved into another one: its new place (the rest of the path and the query stay).
  if (tab && ADMIN_MOVED[tab]) {
    const [path, hash] = ADMIN_MOVED[tab].split('#')
    const rest = params['*'] ? `/${params['*']}` : ''
    return <Navigate to={`${path}${rest}${search}${hash ? `#${hash}` : ''}`} replace />
  }
  const known = findAdminItem(tab)
  const current = nav.items.find((i) => adminItemOwns(i, tab))
  // A module page opened by its URL while the module is off: say so (with Turn on), not a 404 error card.
  const offModule = !current && known?.module && nav.modulesReady ? known.module : null
  // TES-809: a section that does not exist says so in the Server admin layout, with the way back.
  if (tab && !known) return (
    <InstanceShell sidebar={<AdminSidebar />} sheetNav={(close) => <AdminNavList onNavigate={close} />}>
      <ServerAdminCrumb />
      <div data-testid="admin-page" data-section="unknown"><SectionNotFound back={{ to: '/instance', label: 'Go to Server admin' }} /></div>
    </InstanceShell>
  )
  if (!current && !offModule) {
    if ((known?.module && nav.modulesLoading) || (known?.organizations && nav.orgsLoading)) return null
    return nav.items.length ? <Navigate to={`/instance/${nav.items[0].id}`} replace /> : null
  }
  // A sub-page the item does not have: its default page. The former AI › Activity: Usage or Calls (lib/detail-pages).
  const sub = params['*']?.split('/')[0]
  if (current?.id === 'ai' && sub === 'activity') return <Navigate to={aiActivityRedirect('/instance/ai', params['*']!.split('/').slice(1).join('/'), search)} replace />
  if (current?.subs?.length && sub && !current.subs.some((s) => s.id === sub)) return <Navigate to={`/instance/${current.id}`} replace />
  // A sub-page may be wider than its item (Server admin › AI › Usage); the item's default page is its first sub-page.
  const page = current?.subs?.length ? current.subs.find((s) => s.id === sub) ?? current.subs[0] : null
  return (
    <InstanceShell wide={!!(page?.wide ?? known?.wide)} sidebar={<AdminSidebar />} sheetNav={(close) => <AdminNavList onNavigate={close} />}>
      <ServerAdminCrumb />
      <div className="space-y-6" data-testid="admin-page" data-section={tab}>
        {offModule ? <ModuleOff module={offModule} /> : <Suspense fallback={loading}>{PANELS[tab as AdminSection]()}</Suspense>}
      </div>
    </InstanceShell>
  )
}
