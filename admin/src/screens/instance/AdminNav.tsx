// 0.37 (TES-376): the Server admin area's navigation, built like the project sidebar (ProjectLayout.tsx): grouped links from
// the registry in ./nav.ts, an icon-only collapsed state with tooltips (remembered), and the same list in the navigation
// sheet below lg. Sub-items show under their item while it is open.
// 2026-11-23 (org-settings-shell): the sidebar, its heading, the crumb and the list are the shared ones in
// components/app/SidebarLayout.tsx (Organization settings uses the same); this file maps the registry onto them.
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { Search, ShieldCheck } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { useCalm } from '@/components/app/theme'
import { matchesWords } from '@/lib/calm-nav' // TES-779
import { useUpdateBadge } from '@/lib/updates' // TES-355
import { orgHomePath, useCurrentOrg } from '@/lib/organizations'
import { SERVER_ADMIN_HINT, SERVER_ADMIN_LABEL } from '@/components/app/ServerNav'
import { CollapsibleSidebar, SidebarCrumb, SidebarHeading, SidebarNav, type SidebarGroup } from '@/components/app/SidebarLayout'
import { adminDestinations, adminHref, adminItemOwns, adminOrgItemOpen, useAdminLocation, useAdminNav } from './nav'

const COLLAPSED_KEY = 'adminNav.collapsed'

/** The grouped Server admin links. `collapsed`: icons only (desktop sidebar); `onNavigate`: closes the sheet. */
export function AdminNavList({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const { groups } = useAdminNav()
  const { section, sub } = useAdminLocation()
  const update = useUpdateBadge() // a quiet dot on Updates while a newer release exists
  const list: SidebarGroup[] = groups.map((g) => ({
    id: g.id, label: g.label, testId: `admin-nav-group-${g.id}`,
    items: g.items.map((i) => {
      // TES-624: an organization section is open on /instance/organization/<section>[/<sub>].
      if (i.orgSection) {
        const open = adminOrgItemOpen(i, section, sub)
        return { id: i.id, label: i.label, icon: i.icon, to: i.to!, active: open, testId: `admin-nav-${i.id}`, current: open ? 'page' as const : undefined }
      }
      const active = adminItemOwns(i, section)
      // A page the item also owns (a plugin's page or its settings under Modules & plugins): the item is open, not the page itself.
      const own = section === i.id
      return {
        id: i.id, label: i.label, icon: i.icon, to: adminHref(i.id), active, testId: `admin-nav-${i.id}`,
        current: active && own && !sub ? 'page' as const : active ? 'true' as const : undefined,
        dot: i.id === 'updates' && update ? { label: 'update available', testId: 'updates-dot' } : undefined,
        subs: i.subs?.map((s, n) => ({ id: s.id, label: s.label, to: adminHref(i.id, s.id), current: sub === s.id || (!sub && n === 0), testId: `admin-nav-${i.id}-${s.id}` })),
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

/** Below lg (no sidebar): the same "Server admin" line and way back, above the page. */
export function ServerAdminCrumb() {
  return <SidebarCrumb icon={ShieldCheck} title={SERVER_ADMIN_LABEL} back={useBack()} testId="server-admin-crumb" />
}

/** Desktop sidebar (lg and up): collapses to icons and remembers it. Phones and tablets get the list in the sheet. */
export function AdminSidebar() {
  const calm = useCalm()
  return (
    <CollapsibleSidebar storageKey={COLLAPSED_KEY} testId="admin-sidebar" heading={(collapsed) => <ServerAdminHeading collapsed={collapsed} />}>
      {(collapsed) => (calm && !collapsed ? <AdminNavSearch /> : <AdminNavList collapsed={collapsed} />)}
    </CollapsibleSidebar>
  )
}

/**
 * TES-779 (the calm look): a search over every Server admin page and sub-page (label, hint and keywords) above the
 * grouped list; while there is a query its matches replace the list. Enter opens the first, Escape clears.
 */
function AdminNavSearch() {
  const { items } = useAdminNav()
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const hits = q.trim() ? adminDestinations(items).filter((d) => matchesWords(`${d.label} ${d.hint ?? ''} ${d.trail.replace(/^Server admin( › )?/, '')} ${d.keywords.replace(/^admin instance (server )?/, '')}`, q)) : []
  return (
    <>
      <div className="relative mx-2.5 mt-2 mb-1" role="search">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a page" aria-label="Find a Server admin page" className="h-8 pl-8 text-sm" data-testid="admin-nav-search"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && hits[0]) { navigate(hits[0].to); setQ('') }
            if (e.key === 'Escape' && q) { e.preventDefault(); setQ('') }
          }} />
      </div>
      {!q.trim() ? <AdminNavList /> : hits.length ? (
        <ul aria-label="Matching pages" className="flex flex-col gap-0.5 px-2.5 py-1" data-testid="admin-nav-search-results">
          {hits.map((d) => (
            <li key={d.key}>
              <Link to={d.to} onClick={() => setQ('')} title={d.hint} className="flex h-8 items-center gap-2.5 rounded-md px-2.5 text-sm text-muted-foreground outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
                <d.icon className="size-4 shrink-0" />
                <span className="min-w-0 truncate">{d.trail !== 'Server admin' && <span className="text-muted-foreground/80">{d.trail.replace(/^Server admin › /, '')} › </span>}<span className="text-foreground">{d.label}</span></span>
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="px-5 py-2 text-sm text-muted-foreground">No page matches “{q.trim()}”.</p>}
    </>
  )
}
