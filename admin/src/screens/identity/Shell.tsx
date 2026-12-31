// Instance-level page shell (an organization's home and settings, All organizations, Server admin, Help, Account): the
// top bar. 2026-11-22 (studio-nav-levels): two levels, never mixed. TES-779, TES-822: the theme, Help and, for the
// superadmin, Server admin are in the account menu. 0.37 (TES-376): every instance page has ⌘K; TES-781: and the
// assistant, in the instance scope.
// TES-881: one shell at every level. The top bar is the project's: the logo, the level as a breadcrumb (the organization
// switcher and the project switcher, or "Server admin", which is its own scope and not under an organization), then
// Search or jump to… (the same box and icon), the assistant and the account menu. The level's navigation is a left
// sidebar, as in a project: an organization's (screens/organizations/OrgNav.tsx: its tools and Settings at the bottom)
// or Server admin's (screens/instance/AdminNav.tsx). Below lg the sidebar's links are in the navigation sheet, above
// "Server". The shell also sets the breadcrumb of its pages (`trail`, TES-880).
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ChevronsUpDown, Menu, ShieldCheck } from 'lucide-react'
import { CommandPalette } from '@/components/app/CommandPalette'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { BrandMark } from '@/components/app/Brand'
import { HomeLogo } from '@/components/app/HomeLogo'
import { UserMenu } from '@/components/app/UserMenu'
import { SkipLink } from '@/components/app/SkipLink'
import { ConnectionBar } from '@/components/app/StateScreen'
import { OrgSwitcher } from '@/components/app/OrgSwitcher'
import { ProjectsMenu } from '@/components/app/ProjectsMenu'
import { TopbarSearch } from '@/components/app/TopbarSearch'
import { SERVER_ADMIN_LABEL, SERVER_ADMIN_PATH, ServerSheetGroup } from '@/components/app/ServerNav'
import { showOrgSwitcher, useCurrentOrg } from '@/lib/organizations'
import { cn } from '@/lib/utils'
import { PageTrail, pageColumn, type Crumb } from '@/components/app/layout'
import { OutsideInboxButton } from '@/components/inbox/InboxButton'
import { CraftButton } from '@/components/assistant/CraftButton' // TES-1000
import { AssistantButton, AssistantHost } from '@/components/assistant/AssistantHost' // TES-781
import { SsoNotice } from '@/components/identity/SsoNotice' // TES-582
import { TwoFactorNotice } from '@/components/identity/TwoFactorPolicy' // TES-835
import { OrgSheetNav } from '@/screens/organizations/OrgNav' // TES-881

const NO_TRAIL: Crumb[] = []

export function InstanceShell({ children, bare, wide, orgId, sidebar, sheetNav, scope, trail = NO_TRAIL }: { children: ReactNode
  /** render children edge to edge (Help; a page with its own columns, such as Organization settings) */ bare?: boolean
  /** TES-880: a tool page of many things (lists, logs, charts, a dashboard): PAGE_WIDTH; else the narrow column */ wide?: boolean
  /** 0.18: the organization the page is about (organization settings); otherwise the switcher shows the last one used */ orgId?: string
  /** TES-881: the level's left sidebar from lg up (an organization's, Server admin's) */ sidebar?: ReactNode
  /** the page's own navigation in the sheet below lg, after the organization's and above "Server" */ sheetNav?: (close: () => void) => ReactNode
  /** TES-881: Server admin is its own level: the bar names it instead of the organization */ scope?: 'server'
  /** TES-880: the breadcrumb of the page (layout.tsx PageTrail) */ trail?: Crumb[] }) {
  const [open, setOpen] = useState(false)
  const orgs = useCurrentOrg(orgId)
  const close = () => setOpen(false)
  const page = bare ? children : <div className={cn('space-y-8 py-8 sm:py-10', pageColumn(wide ? 'wide' : 'narrow'), !sidebar && 'lg:px-8')}>{children}</div>
  return (
    <div className="min-h-svh bg-muted/20">
      <SkipLink />
      <header className="sticky top-0 z-30 flex h-12 items-center gap-1 border-b bg-background px-2 sm:px-3" data-app-topbar="">
        <Button variant="ghost" size="icon-sm" className="lg:hidden" aria-label="Open navigation" onClick={() => setOpen(true)}><Menu /></Button>
        <HomeLogo className="mr-1 hidden items-center gap-2 rounded-md px-1.5 py-1 hover:bg-accent sm:flex" />
        {scope === 'server'
          ? (
            // TES-881: Server admin is the administration of the whole server, not a page of an organization.
            <Button variant="ghost" size="sm" className="gap-1.5 px-2 font-medium" asChild>
              <Link to={SERVER_ADMIN_PATH} data-testid="scope-server-admin"><ShieldCheck className="size-4 opacity-70" aria-hidden />{SERVER_ADMIN_LABEL}</Link>
            </Button>
          )
          : (
            // The level as a breadcrumb, as inside a project (organization / project): the switcher and the projects.
            <span className="flex min-w-0 items-center">
              <OrgSwitcher currentId={orgId} />
              {orgs.supported && showOrgSwitcher(orgs.orgs) && <span className="text-muted-foreground/40" aria-hidden>/</span>}
              <ProjectsMenu orgId={orgId} icon={<ChevronsUpDown className="size-3.5 opacity-50" aria-hidden />} />
            </span>
          )}
        <div className="flex-1" />
        <div className="flex shrink-0 items-center gap-1">
          <TopbarSearch />{/* TES-881: the same box and icon as in a project */}
          <OutsideInboxButton />{/* TES-890: the agent calls that wait outside projects */}
          <CraftButton />{/* TES-1000: Craft for the server, organizations and new projects */}
          <AssistantButton />{/* TES-781: the assistant outside projects (help with the server, organizations and Separe) */}
          <TwoFactorNotice />{/* TES-835: a policy asks for two-factor authentication (the days left, the prompt) */}
          <UserMenu />
        </div>
      </header>
      <ConnectionBar className="sticky top-12 z-20" />{/* TES-809: offline or the server away; under the sticky top bar */}
      <SsoNotice />{/* TES-582: what this session does not open, and the way there */}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="left" className="flex w-72 flex-col gap-0 overflow-y-auto p-0">
          <SheetHeader className="border-b"><SheetTitle className="flex items-center gap-2"><BrandMark />Navigation</SheetTitle></SheetHeader>
          {/* The organization's links on every page of its level (not in Server admin), then the page's own, then Server. */}
          {scope !== 'server' && <OrgSheetNav oid={orgId} onNavigate={close} />}
          {sheetNav?.(close)}
          <ServerSheetGroup onNavigate={close} />
        </SheetContent>
      </Sheet>
      <PageTrail.Provider value={trail}>
        {sidebar ? (
          <div className="flex">
            {sidebar}
            <main id="main" tabIndex={-1} className="min-w-0 flex-1 outline-none">{page}</main>
          </div>
        ) : <main id="main" tabIndex={-1} className="outline-none">{page}</main>}
      </PageTrail.Provider>
      <CommandPalette />
      <AssistantHost />
    </div>
  )
}

/** Card section with a title row, used by the account and user pages: the shared SectionCard (WS-D 0.12). */
export { SectionCard as Section } from '@/components/app/layout'
