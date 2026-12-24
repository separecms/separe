// 0.37 (TES-376): the Server admin area's navigation, built like the project sidebar (ProjectLayout.tsx): grouped links from
// the registry in ./nav.ts, an icon-only collapsed state with tooltips (remembered), and the same list in the navigation
// sheet below lg. Sub-items show under their item while it is open.
// 2026-11-23 (org-settings-shell): the sidebar, its heading, the crumb and the list are the shared ones in
// components/app/SidebarLayout.tsx (an organization's sidebar uses the same); this file maps the registry onto them.
// TES-881: Server admin is a level of its own (InstanceShell scope="server"); every page has the breadcrumb (TES-880).
import { ShieldCheck } from 'lucide-react'
import { useUpdateBadge } from '@/lib/updates' // TES-355
import { orgHomePath, useCurrentOrg } from '@/lib/organizations'
import { SERVER_ADMIN_HINT, SERVER_ADMIN_LABEL } from '@/components/app/ServerNav'
import { CollapsibleSidebar, SidebarHeading, SidebarNav, type SidebarGroup } from '@/components/app/SidebarLayout'
import { grouped, matches, nodePath } from '@/lib/nav-tree'
import { adminDestinations, useAdminNav, useAdminSegments } from './nav'
import { HubSearch } from '@/components/app/HubSearch' // TES-779
import { instanceSettingsPath, useInstancePluginSettings } from '@/lib/plugin-settings'
import { pluginPlaces } from '@/lib/settings-index'

const COLLAPSED_KEY = 'adminNav.collapsed'

/** The grouped Server admin links. `collapsed`: icons only (desktop sidebar); `onNavigate`: closes the sheet. */
export function AdminNavList({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const { tree, nodes } = useAdminNav()
  const segments = useAdminSegments()
  const update = useUpdateBadge() // a quiet dot on Updates while a newer release exists
  const href = (path: string[]) => `/instance/${path.join('/')}`
  const list: SidebarGroup[] = grouped(tree, nodes).map((g) => ({
    id: g.id, label: g.label, testId: `admin-nav-group-${g.id}`,
    items: g.items.map((i) => {
      const active = matches(i, segments) > 0
      const sub = segments[1]
      // A page below the item, or one it also owns (a plugin's page or its settings under Modules & plugins): the item is
      // open, not the page itself. An organization section (TES-624) stays the page on its own sub-pages.
      const own = !!i.path || (segments[0] === i.id && !sub)
      return {
        id: i.id, label: i.label, icon: i.icon, to: href(nodePath(i)), active, testId: `admin-nav-${i.id}`,
        current: active && own ? 'page' as const : active ? 'true' as const : undefined,
        dot: i.id === 'updates' && update ? { label: 'update available', testId: 'updates-dot' } : undefined,
        subs: i.menu ? i.pages?.map((s, n) => ({ id: s.id, label: s.label, to: href(nodePath(i, s.id)), current: sub === s.id || (!sub && n === 0), testId: `admin-nav-${i.id}-${s.id}` })) : undefined,
      }
    }),
  }))
  return <SidebarNav label={SERVER_ADMIN_LABEL} testId="admin-nav" groups={list} collapsed={collapsed} onNavigate={onNavigate} />
}

/** The way back from Server admin: the current organization's home (Projects on a server without organizations). */
function useBack() {
  const { supported, current } = useCurrentOrg()
  return supported && current ? { to: orgHomePath(current.id), label: current.name } : { to: '/projects', label: 'Projects' }
}

/**
 * 2026-11-22: where you are and the way back. "Server admin" names the area (the administration of the whole server,
 * not of an organization), and the link under it returns to the current organization's home.
 */
export function ServerAdminHeading({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const back = useBack()
  return <SidebarHeading icon={ShieldCheck} title={SERVER_ADMIN_LABEL} subtitle={SERVER_ADMIN_HINT} hint={`${SERVER_ADMIN_LABEL}: ${SERVER_ADMIN_HINT.toLowerCase()}`}
    back={{ ...back, testId: 'server-admin-back' }} collapsed={collapsed} onNavigate={onNavigate} testId="server-admin-heading" />
}

/** Desktop sidebar (lg and up): collapses to icons and remembers it. Phones and tablets get the list in the sheet. */
export function AdminSidebar() {
  return (
    <CollapsibleSidebar storageKey={COLLAPSED_KEY} testId="admin-sidebar" heading={(collapsed) => <ServerAdminHeading collapsed={collapsed} />}>
      {(collapsed) => (collapsed ? <AdminNavList collapsed /> : <AdminNavSearch />)}
    </CollapsibleSidebar>
  )
}

/** TES-779: a search over every Server admin page, sub-page and plugin setting, above the grouped list. */
function AdminNavSearch() {
  const { nodes } = useAdminNav()
  const plugins = useInstancePluginSettings().data?.plugins
  const places = [...adminDestinations(nodes), ...pluginPlaces(plugins, `${SERVER_ADMIN_LABEL} › Modules & plugins`, instanceSettingsPath)]
  return <HubSearch places={places} hub={SERVER_ADMIN_LABEL} placeholder="Find a page" label="Find a Server admin page" noun="page" testId="admin-nav-search" className="mx-2.5 mt-2 mb-1"><AdminNavList /></HubSearch>
}
