// Signed-in user menu for every top bar: avatar + name (email when no name is set), with account actions and log out.
// 0.17: no duplicates of the organization's links (Users, Analytics and Firewall are in Server admin). 2026-11-22: Server admin
// (superadmin) and Help are here as well as on the right of the bar, so they stay one click away when the bar collapses.
// TES-779: Appearance (theme, Classic or Calm, high contrast); in the calm look the bar keeps only search, Ask, the bell
// and this menu.
import { useLocation, useNavigate } from 'react-router'
import { ChevronDown, CircleHelp, Contrast, LogOut, Monitor, Moon, Palette, Settings, ShieldCheck, Sparkles, Sun, UserRound } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { seeAsRoleLabel } from '@/lib/seeAs'
import type { Me } from '@/lib/types'
import { useOptionalProject } from '@/lib/project'
import { useDocsIndex } from '@/lib/docs'
import { SERVER_ADMIN_LABEL, SERVER_ADMIN_PATH } from '@/components/app/ServerNav'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useTheme, type Look } from '@/components/app/theme'
import { useUpdateBadge } from '@/lib/updates'
import { UserAvatar } from '@/components/app/UserAvatar'
import { Badge } from '@/components/ui/badge'


function WhatsNewVersion() {
  const q = useDocsIndex()
  return q.data ? <span className="ml-auto font-mono text-[11px] text-muted-foreground">v{q.data.version}</span> : null
}

/**
 * The roles to show under the name: the role on this screen (in the project of a project page, in the organization of
 * an organization page), and "Server admin" for a superadmin. A superadmin who is not a member here shows only that.
 */
export function accountRoles(me: Me, pathname: string): { label: string; where: string }[] {
  const here = seeAsRoleLabel(me, pathname)
  const member = !!here && !here.startsWith('Not ') && here !== 'Instance admin'
  const where = pathname.startsWith('/p/') ? 'Your role in this project' : 'Your role in this organization'
  return [
    ...(here && (member || !me.user.isInstanceAdmin) && here !== 'Instance admin' ? [{ label: here, where }] : []),
    ...(me.user.isInstanceAdmin ? [{ label: SERVER_ADMIN_LABEL, where: 'You administer this server' }] : []),
  ]
}

/**
 * TES-779: Appearance in the account menu: the theme (Light, Dark, System), the look (Classic or Calm) and high contrast
 * (a setting of the calm look). Per person, kept in this browser like the theme. In the calm look the top bar has no
 * theme button, so this is where the theme is.
 */
export function AppearanceMenu() {
  const { theme, setTheme, look, setLook, contrast, setContrast } = useTheme()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-testid="account-appearance"><Palette />Appearance</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-56">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme} onValueChange={(v) => setTheme(v as typeof theme)}>
          <DropdownMenuRadioItem value="light" onSelect={(e) => e.preventDefault()}><Sun />Light</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark" onSelect={(e) => e.preventDefault()}><Moon />Dark</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system" onSelect={(e) => e.preventDefault()}><Monitor />System</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Studio look</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={look} onValueChange={(v) => setLook(v as Look)}>
          <DropdownMenuRadioItem value="classic" onSelect={(e) => e.preventDefault()} data-testid="appearance-classic">Classic</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="calm" onSelect={(e) => e.preventDefault()} data-testid="appearance-calm">Calm<span className="ml-auto text-[11px] text-muted-foreground">fewer tools, quieter</span></DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem checked={contrast === 'high'} disabled={look !== 'calm'} onSelect={(e) => e.preventDefault()} onCheckedChange={(on) => setContrast(on ? 'high' : 'standard')} data-testid="appearance-high-contrast">
          <Contrast />High contrast{look !== 'calm' && <span className="ml-auto text-[11px] text-muted-foreground">Calm look</span>}
        </DropdownMenuCheckboxItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

export function UserMenu({ compact = false }: { compact?: boolean }) {
  const { me, logout } = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const project = useOptionalProject() // inside a project, Help opens the project's Help
  const update = useUpdateBadge() // TES-779: the calm top bar has no Server admin button, so the dot is here too
  if (!me) return null
  const { user } = me
  const label = user.name?.trim() || user.email
  const roles = accountRoles(me, pathname)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {compact ? (
          <Button variant="ghost" size="icon-sm" className="shrink-0 rounded-full" aria-label={`Account menu for ${label}`} title={label} data-tour="account">
            <UserAvatar name={user.name} email={user.email} className="size-7" fallbackClassName="bg-brand text-[11px] font-semibold text-brand-foreground" />
          </Button>
        ) : (
          <Button variant="ghost" size="sm" className="h-8 max-w-56 shrink-0 gap-2 rounded-full pr-2 pl-0.5" aria-label={`Account menu for ${label}`} data-tour="account">
            <UserAvatar name={user.name} email={user.email} className="size-7" fallbackClassName="bg-brand text-[11px] font-semibold text-brand-foreground" />
            <span className="hidden truncate text-sm font-medium md:inline">{label}</span>
            <ChevronDown className="hidden size-3.5 opacity-50 md:block" />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="flex items-start gap-3 py-2">
          <UserAvatar name={user.name} email={user.email} className="size-9" fallbackClassName="bg-brand text-xs font-semibold text-brand-foreground" />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium">{user.name?.trim() || 'No name set'}</div>
            <div className="truncate text-xs font-normal text-muted-foreground">{user.email}</div>
            {roles.length > 0 && (
              <div className="mt-1.5 flex flex-wrap gap-1" data-testid="account-roles">
                {roles.map((r) => <Badge key={r.label} variant="secondary" className="max-w-full font-normal" title={r.where}><span className="truncate">{r.label}</span></Badge>)}
              </div>
            )}
          </div>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {/* 2026-12-11: the profile (name, email, what others see) one click away; the rest of the account behind Account settings. */}
          <DropdownMenuItem onSelect={() => navigate('/account/profile')} data-testid="account-profile"><UserRound />My profile</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate('/account')}><Settings />Account settings</DropdownMenuItem>
          {user.isInstanceAdmin && <DropdownMenuItem onSelect={() => navigate(SERVER_ADMIN_PATH)} data-testid="account-server-admin"><ShieldCheck />{SERVER_ADMIN_LABEL}{update && <span className="ml-auto text-[11px] text-muted-foreground">Update available</span>}</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => navigate(project ? project.to('help') : '/help')}><CircleHelp />Help</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate('/help/project/changelog')}><Sparkles />What&rsquo;s new<WhatsNewVersion /></DropdownMenuItem>
          <AppearanceMenu />
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => void logout()}><LogOut />Log out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
