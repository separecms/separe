// 2026-11-22 (studio-nav-levels): the server-level entries, the same on the organization pages and inside a project:
// Help, and for the superadmin Server admin, the administration of the whole server. TES-779, TES-822: on the top bar
// they are in the account menu (components/app/UserMenu.tsx); below lg also in the navigation sheet under "Server".
import { Link, useLocation } from 'react-router'
import { CircleHelp, ShieldCheck } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { useUpdateBadge } from '@/lib/updates' // TES-355
import { cn } from '@/lib/utils'

export const SERVER_ADMIN_PATH = '/instance'
export const SERVER_ADMIN_LABEL = 'Server admin'
export const SERVER_ADMIN_HINT = 'Administration of this server'
export const isServerAdminPath = (path: string) => path === SERVER_ADMIN_PATH || path.startsWith(`${SERVER_ADMIN_PATH}/`)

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
