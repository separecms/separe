// Signed-in user menu for every top bar: avatar + name (email when no name is set), with account actions and log out.
// 0.17: no duplicates of the organization's links (Users, Analytics and Firewall are in Server admin). 2026-11-22: Server admin
// (superadmin) and Help are here as well as on the right of the bar, so they stay one click away when the bar collapses.
import { useNavigate } from 'react-router'
import { ChevronDown, CircleHelp, LogOut, ShieldCheck, Sparkles, UserRound } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { useOptionalProject } from '@/lib/project'
import { useDocsIndex } from '@/lib/docs'
import { SERVER_ADMIN_LABEL, SERVER_ADMIN_PATH } from '@/components/app/ServerNav'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { UserAvatar } from '@/components/app/UserAvatar'


function WhatsNewVersion() {
  const q = useDocsIndex()
  return q.data ? <span className="ml-auto font-mono text-[11px] text-muted-foreground">v{q.data.version}</span> : null
}

export function UserMenu({ compact = false }: { compact?: boolean }) {
  const { me, logout } = useAuth()
  const navigate = useNavigate()
  const project = useOptionalProject() // inside a project, Help opens the project's Help
  if (!me) return null
  const { user } = me
  const label = user.name?.trim() || user.email
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {compact ? (
          <Button variant="ghost" size="icon-sm" className="shrink-0 rounded-full" aria-label={`Account menu for ${label}`} title={label}>
            <UserAvatar name={user.name} email={user.email} className="size-7" fallbackClassName="bg-brand text-[11px] font-semibold text-brand-foreground" />
          </Button>
        ) : (
          <Button variant="ghost" size="sm" className="h-8 max-w-56 shrink-0 gap-2 rounded-full pr-2 pl-0.5" aria-label={`Account menu for ${label}`}>
            <UserAvatar name={user.name} email={user.email} className="size-7" fallbackClassName="bg-brand text-[11px] font-semibold text-brand-foreground" />
            <span className="hidden truncate text-sm font-medium md:inline">{label}</span>
            <ChevronDown className="hidden size-3.5 opacity-50 md:block" />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="flex items-center gap-3 py-2">
          <UserAvatar name={user.name} email={user.email} className="size-9" fallbackClassName="bg-brand text-xs font-semibold text-brand-foreground" />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium">{user.name?.trim() || 'No name set'}</div>
            <div className="truncate text-xs font-normal text-muted-foreground">{user.email}</div>
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => navigate('/account')}><UserRound />Account settings</DropdownMenuItem>
          {user.isInstanceAdmin && <DropdownMenuItem onSelect={() => navigate(SERVER_ADMIN_PATH)} data-testid="account-server-admin"><ShieldCheck />{SERVER_ADMIN_LABEL}</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => navigate(project ? project.to('help') : '/help')}><CircleHelp />Help</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate('/help/project/changelog')}><Sparkles />What&rsquo;s new<WhatsNewVersion /></DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={logout}><LogOut />Log out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
