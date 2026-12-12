// Instance-level page shell (an organization's home and settings, All organizations, Server admin, Help, Account): the
// top bar. 2026-11-22 (studio-nav-levels): two levels, never mixed. Left, the organization: the logo, the organization
// switcher, Projects (a menu: All projects and the organization's projects) and Settings (the organization's settings;
// every member has some, administrators edit). Right,
// after the tools (⌘K, theme): Help as an icon and, for the superadmin, Server admin (an outline button with a shield,
// set apart by a rule) for the administration of the whole server; the project bar has the same right-hand group.
// Below lg the links move into the navigation sheet under "This organization" and "Server".
// 0.37 (TES-376): Server admin brings a left sidebar (from lg up; in the sheet below), and every instance page has ⌘K.
// TES-781: and the assistant, in the instance scope (its tools follow the person's role on the server).
import { useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { FolderKanban, Menu, Search, Settings2, type LucideIcon } from 'lucide-react'
import { CommandPalette, paletteStore } from '@/components/app/CommandPalette'
import { modKey } from '@/components/app/common'
import { ariaKeys } from '@/components/app/ShortcutKeys'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { BrandMark } from '@/components/app/Brand'
import { HomeLogo } from '@/components/app/HomeLogo'
import { ThemeToggle, useCalm } from '@/components/app/theme'
import { UserMenu } from '@/components/app/UserMenu'
import { SkipLink } from '@/components/app/SkipLink'
import { ConnectionBar } from '@/components/app/StateScreen'
import { OrgSwitcher } from '@/components/app/OrgSwitcher'
import { ProjectsMenu } from '@/components/app/ProjectsMenu'
import { HelpButton, SERVER_ADMIN_LABEL, ServerAdminButton, ServerSheetGroup, SheetGroup, SheetLink, isServerAdminPath } from '@/components/app/ServerNav'
import { orgSettingsPath, showOrgSwitcher, useCurrentOrg, useSingleOrganization } from '@/lib/organizations'
import { cn } from '@/lib/utils'
import { PAGE_WIDTH } from '@/components/app/layout'
import { AssistantButton, AssistantHost } from '@/components/assistant/AssistantHost' // TES-781

/** TES-416: "Projects" opens the current organization's home; it stays current there and on All organizations (not in settings). */
const projectsHome = (path: string) => path === '/projects' || path === '/organizations' || /^\/organizations\/[^/]+\/?$/.test(path)
const orgSettings = (path: string) => /^\/organizations\/[^/]+\/settings(\/|$)/.test(path)

interface OrgLink { to: string; label: string; icon: LucideIcon; title?: string; match: (path: string) => boolean; testId: string }

/**
 * The organization-level destinations: Projects, and Settings of the current organization (every member has a settings
 * page). TES-624: while the server has one organization, the instance admin finds its settings in Server admin instead.
 */
export function useOrgLinks(orgId?: string): OrgLink[] {
  const { supported, current, superadmin } = useCurrentOrg(orgId)
  const single = useSingleOrganization()
  return [
    { to: '/projects', label: 'Projects', icon: FolderKanban, match: projectsHome, testId: 'org-nav-projects' },
    ...(supported && current && !(superadmin && single.single) ? [{ to: orgSettingsPath(current.id), label: 'Settings', title: `Settings of ${current.name}`, icon: Settings2, match: orgSettings, testId: 'org-nav-settings' }] : []),
  ]
}

export function InstanceShell({ children, bare, wide, orgId, sidebar, sheetNav }: { children: ReactNode; /** render children edge to edge (Help) */ bare?: boolean
  /** TES-357: a wider page (the request browser) */ wide?: boolean
  /** 0.18: the organization the page is about (organization settings); otherwise the switcher shows the last one used */ orgId?: string
  /** 0.37 (TES-376): a left sidebar from lg up (Server admin) */ sidebar?: ReactNode
  /** 0.37: the same navigation in the sheet below lg, under the other groups */ sheetNav?: (close: () => void) => ReactNode }) {
  const links = useOrgLinks(orgId)
  const [open, setOpen] = useState(false)
  const loc = useLocation()
  const orgs = useCurrentOrg(orgId)
  const orgSwitcher = orgs.supported && showOrgSwitcher(orgs.orgs) // on phones it takes the page name's place
  const current = links.find((l) => l.match(loc.pathname))
  // Below lg the page name stands in for the links (the organization switcher takes its place on phones).
  const pageName = current?.label ?? (isServerAdminPath(loc.pathname) ? SERVER_ADMIN_LABEL : loc.pathname.startsWith('/help') ? 'Help' : undefined)
  const close = () => setOpen(false)
  const calm = useCalm() // TES-779
  return (
    <div className="min-h-svh bg-muted/20">
      <SkipLink />
      <header className="sticky top-0 z-30 flex h-12 items-center gap-1 border-b bg-background px-3 sm:px-4" data-app-topbar="">
        <Button variant="ghost" size="icon-sm" className="lg:hidden" aria-label="Open navigation" onClick={() => setOpen(true)}><Menu /></Button>
        <HomeLogo className="mr-1 shrink-0 rounded-md px-1.5 py-1 hover:bg-accent sm:mr-2" />
        {/* The organization level: the switcher, then its links. */}
        <OrgSwitcher currentId={orgId} className="mr-1" />
        {pageName && <span className={cn('min-w-0 truncate text-sm font-medium lg:hidden', orgSwitcher && 'hidden sm:inline')}>{pageName}</span>}
        <nav aria-label="Organization" className="hidden min-w-0 items-center gap-0.5 lg:flex">
          {links.map((l) => {
            const on = l.match(loc.pathname)
            // Projects is a menu: All projects (the home) and the current organization's projects.
            if (l.testId === 'org-nav-projects') return <ProjectsMenu key={l.testId} orgId={orgId} active={on} title={l.title} />
            return (
              <Link key={l.testId} to={l.to} title={l.title} aria-current={on ? 'page' : undefined} data-testid={l.testId}
                className={cn('inline-flex h-8 shrink-0 items-center rounded-md px-2.5 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                  on ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')}>{l.label}</Link>
            )
          })}
        </nav>
        <div className="flex-1" />
        <div className="flex shrink-0 items-center gap-1">
          {/* 0.37 (TES-376): ⌘K on every instance page; TES-517 (B17): the same palette as inside a project. */}
          <Button variant="ghost" size="icon-sm" aria-label="Search or jump to…" aria-keyshortcuts={ariaKeys('palette')} title={`Search or jump to… (${modKey}K)`} onClick={() => paletteStore.set(true)}><Search /></Button>
          <AssistantButton />{/* TES-781: the assistant outside projects (help with the server, organizations and Separe) */}
          {/* TES-779 (calm): the theme, Help and Server admin are in the account menu. */}
          {!calm && <ThemeToggle />}
          {!calm && <HelpButton className="hidden lg:inline-flex" />}
          {!calm && <span className="hidden items-center lg:flex"><ServerAdminButton /></span>}
          <UserMenu />
        </div>
      </header>
      <ConnectionBar className="sticky top-12 z-20" />{/* TES-809: offline or the server away; under the sticky top bar */}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="left" className="flex w-72 flex-col gap-0 overflow-y-auto p-0">
          <SheetHeader className="border-b"><SheetTitle className="flex items-center gap-2"><BrandMark />Navigation</SheetTitle></SheetHeader>
          <SheetGroup label="This organization" className="border-b">
            <nav aria-label="Organization" className="flex flex-col gap-0.5">
              {links.map((l) => <SheetLink key={l.testId} to={l.to} icon={l.icon} label={l.label} current={l.match(loc.pathname)} onNavigate={close} testId={`sheet-${l.testId}`} />)}
            </nav>
          </SheetGroup>
          <ServerSheetGroup onNavigate={close} className={cn(sheetNav && 'border-b')} />
          {sheetNav?.(close)}
        </SheetContent>
      </Sheet>
      {bare ? <main id="main" tabIndex={-1} className="outline-none">{children}</main>
        : sidebar ? (
          <div className="flex">
            {sidebar}
            <main id="main" tabIndex={-1} className="min-w-0 flex-1 outline-none">
              <div className={cn('mx-auto space-y-8 px-4 py-8 sm:px-6 sm:py-10', wide ? 'max-w-[110rem]' : PAGE_WIDTH)}>{children}</div>
            </main>
          </div>
        )
        : <main id="main" tabIndex={-1} className={cn('mx-auto space-y-8 px-4 py-8 outline-none sm:py-10', wide ? 'max-w-[110rem]' : PAGE_WIDTH)}>{children}</main>}
      <CommandPalette />
      <AssistantHost />
    </div>
  )
}

/** Card section with a title row, used by the account and user pages: the shared SectionCard (WS-D 0.12). */
export { SectionCard as Section } from '@/components/app/layout'
