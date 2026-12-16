// 0.18 (WS-O2): the organization switcher in the top bar, like Sanity's organization menu. It shows the current
// organization, lists the others with the person's role in each, searches when there are many, and links to the
// organization's settings and members. Hidden for a person in one organization (the superadmin too: TES-624), and on servers without
// organizations. The current organization is the open project's, else the last one used (lib/organizations.ts).
// TES-416 (0.43): choosing an organization opens its home (/organizations/<id>); All organizations lists every one.
import { useState } from 'react'
import { useNavigate } from 'react-router'
import { Building2, Check, ChevronsUpDown, LayoutGrid, Settings2, ShieldCheck, Users } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { ALL_ORGANIZATIONS_PATH, lastOrgStore, orgAccess, orgHomePath, orgRoleLabel, orgSettingsPath, showOrgSwitcher, useCurrentOrg, type OrgSummary } from '@/lib/organizations'
import { cn } from '@/lib/utils'
import { EntityMark } from '@/components/branding/BrandImages' // TES-830

/** Searching starts to help from this many organizations. */
const SEARCH_FROM = 6

export function OrgSwitcher({ currentId, className, onNavigate, full = false }: {
  /** The open project's organization (or the one in the URL); otherwise the last one used. */
  currentId?: string
  className?: string
  /** Called after a choice, e.g. to close the navigation sheet. */
  onNavigate?: () => void
  /** Full width (the navigation sheet on phones). */
  full?: boolean
}) {
  const { orgs, supported, superadmin, current, userId } = useCurrentOrg(currentId)
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  if (!supported || !current || !showOrgSwitcher(orgs)) return null
  const access = orgAccess(current.role, superadmin) // Members: for those who manage them (the settings page decides the rest)
  const go = (to: string) => { setOpen(false); onNavigate?.(); navigate(to) }
  const choose = (o: OrgSummary) => { lastOrgStore.set(userId, o.id); go(orgHomePath(o.id)) }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className={cn('min-w-0 gap-1.5 px-2 font-medium', full ? 'w-full justify-start' : 'shrink max-w-40 sm:max-w-56 xl:max-w-80', className)}
          aria-label={`Organization: ${current.name}. Switch organization`} data-testid="org-switcher">
          <EntityMark brand={current.brand} name={current.name} className="size-4 rounded-[4px]" fallback={<Building2 className="size-3.5 shrink-0 opacity-60" aria-hidden />} />
          <span className="min-w-0 truncate">{current.name}</span>
          {current.suspended && <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-label="suspended" />}
          <ChevronsUpDown className={cn('size-3.5 shrink-0 opacity-50', full && 'ml-auto')} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0" data-testid="org-switcher-menu">
        <Command>
          {orgs.length >= SEARCH_FROM && <CommandInput placeholder="Search organizations…" aria-label="Search organizations" />}
          <CommandList className="max-h-[min(30rem,70svh)]">
            <CommandEmpty>No organization matches.</CommandEmpty>
            <CommandGroup heading="Organizations">
              {orgs.map((o) => (
                <CommandItem key={o.id} value={`${o.name} ${o.slug} ${o.id}`} onSelect={() => choose(o)} data-testid={`org-option-${o.id}`} className="gap-2">
                  <EntityMark brand={o.brand} name={o.name} />{/* TES-830: the mark replaces the initial */}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{o.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">{[orgRoleLabel(o), o.suspended ? 'Suspended' : ''].filter(Boolean).join(' · ')}</span>
                  </span>
                  {o.id === current.id && <Check className="size-4" aria-label="current" />}
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
            {/* 2026-11-22: the current organization's own places, then every organization (and, for the superadmin, Server admin's list). */}
            <CommandGroup heading={current.name} className="**:[[cmdk-group-heading]]:truncate">
              <CommandItem value="__settings organization settings" onSelect={() => go(orgSettingsPath(current.id))} className="gap-2" data-testid="org-switcher-settings">
                <Settings2 className="size-4" />Organization settings
                {current.suspended && <Badge variant="outline" className="ml-auto h-5 px-1.5 text-[10px] font-normal">Suspended</Badge>}
              </CommandItem>
              {access.admin && (
                <CommandItem value="__members members people invite" onSelect={() => go(orgSettingsPath(current.id, 'members'))} className="gap-2" data-testid="org-switcher-members">
                  <Users className="size-4" />Members
                </CommandItem>
              )}
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup>
              <CommandItem value="__all all organizations" onSelect={() => go(ALL_ORGANIZATIONS_PATH)} className="gap-2" data-testid="org-switcher-all">
                <LayoutGrid className="size-4" />All organizations
              </CommandItem>
              {superadmin && (
                <CommandItem value="__admin manage organizations server admin" onSelect={() => go('/instance/organizations')} className="gap-2">
                  <ShieldCheck className="size-4" />Manage in Server admin
                </CommandItem>
              )}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
