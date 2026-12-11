// 2026-11-22 (studio-nav-levels): the server-level entries of every top bar, the same on the organization pages and
// inside a project. The organization's own navigation (switcher, Projects, Settings) sits on the left; these sit on the
// right after the tools: Help as an icon button, and for the superadmin a distinct Server admin entry (outline, a
// shield), the administration of the whole server. Below lg both move into the navigation sheet under "Server".
import { Link, useLocation } from 'react-router'
import { CircleHelp, ShieldCheck } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { useUpdateBadge } from '@/lib/updates' // TES-355
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

export const SERVER_ADMIN_PATH = '/instance'
export const SERVER_ADMIN_LABEL = 'Server admin'
export const SERVER_ADMIN_HINT = 'Administration of this server'
export const isServerAdminPath = (path: string) => path === SERVER_ADMIN_PATH || path.startsWith(`${SERVER_ADMIN_PATH}/`)

/** Help as an icon button with a tooltip. `to`: the Help page (inside a project, the page about the open tool). */
export function HelpButton({ to = '/help', active, className }: { to?: string; active?: boolean; className?: string }) {
  const loc = useLocation()
  const on = active ?? (loc.pathname === '/help' || loc.pathname.startsWith('/help/'))
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-sm" asChild className={cn(on && 'bg-accent text-accent-foreground', className)}>
          <Link to={to} aria-label="Help" aria-current={on ? 'page' : undefined} data-testid="topbar-help" data-tour="help"><CircleHelp /></Link>
        </Button>
      </TooltipTrigger>
      <TooltipContent>Help: guides and reference</TooltipContent>
    </Tooltip>
  )
}

/**
 * The superadmin's Server admin entry: an outline button with a shield, set apart from the organization's tabs by a
 * rule. The label shows from xl; the accessible name is always "Server admin". Nothing for anyone else.
 */
export function ServerAdminButton({ className }: { className?: string }) {
  const { me } = useAuth()
  const loc = useLocation()
  const update = useUpdateBadge() // instance admins only: a quiet dot while a newer release exists
  if (!me?.user.isInstanceAdmin) return null
  const on = isServerAdminPath(loc.pathname)
  return (
    <>
      <Separator orientation="vertical" className="mx-1 data-vertical:h-5 data-vertical:self-center" />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="outline" size="sm" asChild
            className={cn('relative h-8 gap-1.5 px-2 font-medium text-muted-foreground shadow-none hover:text-foreground xl:px-2.5', on && 'border-primary/40 bg-primary/5 text-foreground', className)}>
            <Link to={SERVER_ADMIN_PATH} aria-label={SERVER_ADMIN_LABEL} aria-current={on ? 'page' : undefined} data-testid="server-admin-link">
              <ShieldCheck className="size-4" />
              <span className="hidden xl:inline">{SERVER_ADMIN_LABEL}</span>
              {update && <span className="size-1.5 rounded-full bg-sky-500 max-xl:absolute max-xl:top-1 max-xl:right-1" aria-hidden title="A Separe update is available" data-testid="admin-update-dot" />}
            </Link>
          </Button>
        </TooltipTrigger>
        <TooltipContent>{SERVER_ADMIN_HINT}{update ? ' · an update is available' : ''}</TooltipContent>
      </Tooltip>
    </>
  )
}

/** A labelled group in the navigation sheet below lg ("This organization", "Server"). */
export function SheetGroup({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-0.5 p-2.5', className)}>
      <h2 className="px-2.5 pt-0.5 pb-1 text-xs font-medium text-muted-foreground">{label}</h2>
      {children}
    </div>
  )
}

/** One link of the navigation sheet. */
export function SheetLink({ to, icon: Icon, label, current, onNavigate, testId, dot }: { to: string; icon: React.ComponentType<{ className?: string }>; label: string; current: boolean; onNavigate?: () => void; testId?: string; dot?: boolean }) {
  return (
    <Link to={to} onClick={onNavigate} aria-current={current ? 'page' : undefined} data-testid={testId}
      className={cn('inline-flex h-9 w-full shrink-0 items-center gap-2.5 rounded-md px-2.5 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
        current ? 'bg-accent text-accent-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')}>
      <Icon className="size-4" />{label}
      {dot && <span className="ml-auto size-1.5 rounded-full bg-sky-500" aria-hidden />}
    </Link>
  )
}

/** The "Server" group of the navigation sheet: Server admin (superadmin) and Help. */
export function ServerSheetGroup({ helpTo = '/help', helpActive, onNavigate, className }: { helpTo?: string; helpActive?: boolean; onNavigate?: () => void; className?: string }) {
  const { me } = useAuth()
  const loc = useLocation()
  const update = useUpdateBadge()
  const help = helpActive ?? (loc.pathname === '/help' || loc.pathname.startsWith('/help/'))
  return (
    <SheetGroup label="Server" className={className}>
      <nav aria-label="Server" className="flex flex-col gap-0.5">
        {me?.user.isInstanceAdmin && <SheetLink to={SERVER_ADMIN_PATH} icon={ShieldCheck} label={SERVER_ADMIN_LABEL} current={isServerAdminPath(loc.pathname)} onNavigate={onNavigate} testId="sheet-server-admin" dot={update} />}
        <SheetLink to={helpTo} icon={CircleHelp} label="Help" current={help} onNavigate={onNavigate} testId="sheet-help" />
      </nav>
    </SheetGroup>
  )
}
