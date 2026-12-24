// Signed-in user menu for every top bar: avatar + name (email when no name is set), with account actions and log out.
// 0.17: no duplicates of the organization's links (Users, Analytics and Firewall are in Server admin).
// TES-779: Appearance (theme, Classic or Calm, high contrast). TES-822: the bar keeps only search, Ask, the bell and
// this menu, so the theme, Help and Server admin are here.
import { useLocation, useNavigate } from 'react-router'
import { Building2, ChevronDown, CircleHelp, Contrast, FolderOpen, LogOut, Monitor, Moon, Palette, ShieldCheck, Sparkles, Sun, UserCog, UserRound } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { seeAsRoleLabel } from '@/lib/seeAs'
import type { Me } from '@/lib/types'
import { useHelpHref } from '@/lib/help-href'
import { useDocsIndex } from '@/lib/docs'
import { SERVER_ADMIN_LABEL, SERVER_ADMIN_PATH } from '@/components/app/ServerNav'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useTheme, type Look } from '@/components/app/theme'
import { useUpdateBadge } from '@/lib/updates'
import { UserAvatar } from '@/components/app/UserAvatar'


function WhatsNewVersion() {
  const q = useDocsIndex()
  return q.data ? <span className="ml-auto font-mono text-[11px] text-muted-foreground">v{q.data.version}</span> : null
}

/**
 * The roles to show under the name: the role on this screen (in the project of a project page, in the organization of
 * an organization page), and "Server admin" for a superadmin. A superadmin who is not a member here shows only that.
 */
export function accountRoles(me: Me, pathname: string): { label: string; where: string; scope: 'project' | 'organization' | 'server' }[] {
  const here = seeAsRoleLabel(me, pathname)
  const member = !!here && !here.startsWith('Not ') && here !== 'Instance admin'
  const scope = pathname.startsWith('/p/') ? 'project' as const : 'organization' as const
  const where = scope === 'project' ? 'Your role in this project' : 'Your role in this organization'
  return [
    ...(here && (member || !me.user.isInstanceAdmin) && here !== 'Instance admin' ? [{ label: here, where, scope }] : []),
    ...(me.user.isInstanceAdmin ? [{ label: SERVER_ADMIN_LABEL, where: 'You administer this server', scope: 'server' as const }] : []),
  ]
}

const ROLE_ICON = { project: FolderOpen, organization: Building2, server: ShieldCheck }
const ROLE_PLACE = { project: 'this project', organization: 'this organization', server: '' }

/**
 * TES-779: Appearance in the account menu: the theme (Light, Dark, System), the look (Classic or Calm) and high contrast
 * (a setting of the Calm look). Per person, kept in this browser like the theme. TES-822: a look is a visual style
 * only; the Studio works the same in both.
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
          <DropdownMenuRadioItem value="calm" onSelect={(e) => e.preventDefault()} data-testid="appearance-calm">Calm<span className="ml-auto text-[11px] text-muted-foreground">quieter surfaces</span></DropdownMenuRadioItem>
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
  const help = useHelpHref() // inside a project: the page about the open screen
  const update = useUpdateBadge() // TES-779: the top bar has no Server admin button, so the update note is here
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
        <DropdownMenuLabel className="py-2">
          <div className="flex items-center gap-3">
            <UserAvatar name={user.name} email={user.email} className="size-9" fallbackClassName="bg-brand text-xs font-semibold text-brand-foreground" />
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{user.name?.trim() || 'No name set'}</div>
              <div className="truncate text-xs font-normal text-muted-foreground">{user.email}</div>
            </div>
          </div>
          {/* The roles as rows across the menu, each with where it holds: two chips without a place read as tags. */}
          {roles.length > 0 && (
            <ul className="mt-2.5 space-y-1 rounded-md bg-muted/60 px-2.5 py-2" data-testid="account-roles">
              {roles.map((r) => {
                const Icon = ROLE_ICON[r.scope]
                return (
                  <li key={r.label} className="flex min-w-0 items-center gap-2 text-xs font-normal" title={r.where} data-role-scope={r.scope}>
                    <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="truncate font-medium text-foreground">{r.label}</span>
                    {ROLE_PLACE[r.scope] && <span className="truncate text-muted-foreground">· {ROLE_PLACE[r.scope]}</span>}
                  </li>
                )
              })}
            </ul>
          )}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {/* 2026-12-11: the profile (name, email, what others see) one click away; the rest behind Account. "Settings" is a project's or an organization's, never a person's (TES-885). */}
          <DropdownMenuItem onSelect={() => navigate('/account/profile')} data-testid="account-profile"><UserRound />Profile</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate('/account')} data-testid="account-open"><UserCog />Account</DropdownMenuItem>
          {user.isInstanceAdmin && <DropdownMenuItem onSelect={() => navigate(SERVER_ADMIN_PATH)} data-testid="account-server-admin"><ShieldCheck />{SERVER_ADMIN_LABEL}{update && <span className="ml-auto text-[11px] text-muted-foreground">Update available</span>}</DropdownMenuItem>}
          <DropdownMenuItem onSelect={() => navigate(help.href)}><CircleHelp />Help</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => navigate('/help/project/changelog')}><Sparkles />What&rsquo;s new<WhatsNewVersion /></DropdownMenuItem>
          <AppearanceMenu />
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => void logout()}><LogOut />Log out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
