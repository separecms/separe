// TES-505: Server admin › Users filters by project and organization (searchable multi-selects whose ids live in the URL) and
// the Organizations cell (the count; its popover names the organizations with the person's role). TES-791: the Role cell.
import { useState } from 'react'
import { Building2, Check, ChevronsUpDown } from 'lucide-react'
import type { UserRow } from '@/lib/identity'
import { ORG_ROLE_INFO } from '@/lib/organizations'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { roleTitle } from '@/components/identity/roles'
import { cn } from '@/lib/utils'

export interface FilterOption { id: string; name: string; hint?: string }

/** Ids from a URL parameter (comma-separated) and back. */
export const readIds = (v: string | null) => [...new Set((v ?? '').split(',').map((s) => s.trim()).filter(Boolean))]
export const writeIds = (ids: string[]) => (ids.length ? ids.join(',') : null)

/**
 * A searchable multi-select: "Project", "Site", "Site +2". Picking toggles at once (the list follows the URL); Clear
 * empties it. Selected ids that are not among the options (a deleted project) still show and can be removed.
 * `single`: one id at a time; picking one closes the list.
 */
export function IdsFilter({ label, plural, icon: Icon, options, loading, value, onChange, testId, single, size }: {
  label: string; plural: string; icon: typeof Building2; options: FilterOption[] | undefined; loading?: boolean
  value: string[]; onChange: (ids: string[]) => void; testId: string; single?: boolean; size?: 'sm'
}) {
  const [open, setOpen] = useState(false)
  const byId = new Map((options ?? []).map((o) => [o.id, o]))
  const name = (id: string) => byId.get(id)?.name ?? id
  const selected = new Set(value)
  const missing = value.filter((id) => !byId.has(id)).map((id) => ({ id, name: id, hint: 'Not found' }))
  const all = [...missing, ...(options ?? [])]
  const toggle = (id: string) => single ? (onChange(selected.has(id) ? [] : [id]), setOpen(false)) : onChange(selected.has(id) ? value.filter((x) => x !== id) : [...value, id])
  const text = value.length === 0 ? label : value.length === 1 ? name(value[0]) : `${name(value[0])} +${value.length - 1}`
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" size={size} variant="outline" role="combobox" aria-expanded={open} data-testid={testId} data-count={value.length}
          aria-label={value.length ? `Filter by ${label.toLowerCase()}: ${value.map(name).join(', ')}` : `Filter by ${label.toLowerCase()}`}
          className={cn('max-w-full min-w-0 justify-between font-normal sm:max-w-56', value.length > 0 && 'border-primary/40 bg-primary/5')}>
          <Icon className="opacity-60" aria-hidden />
          <span className={cn('truncate', value.length === 0 && 'text-muted-foreground')}>{text}</span>
          <ChevronsUpDown className="opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={16} className="w-[min(20rem,calc(100vw-2rem))] gap-0 p-0">
        <Command>
          <CommandInput placeholder={`Search ${plural}`} />
          <CommandList className="max-h-72">
            <CommandEmpty>{loading ? `Loading ${plural}…` : `No ${label.toLowerCase()} found.`}</CommandEmpty>
            <CommandGroup>
              {all.map((o) => (
                <CommandItem key={o.id} value={single && o.hint ? `${o.name} ${o.hint}` : `${o.name} ${o.hint ?? ''} ${o.id}`} onSelect={() => toggle(o.id)} data-checked={selected.has(o.id)}>
                  <span className={cn('flex size-4 shrink-0 items-center justify-center', !single && 'rounded-[4px] border', !single && selected.has(o.id) && 'border-primary bg-primary text-primary-foreground')} aria-hidden>
                    {selected.has(o.id) && <Check className="size-3" />}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{o.name}</span>
                  {o.hint && <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">{o.hint}</span>}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
        {!single && (
        <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
          <span className="text-xs text-muted-foreground tabular-nums">{value.length ? `${value.length} selected` : `Members of any selected ${label.toLowerCase()}`}</span>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" disabled={!value.length} onClick={() => onChange([])}>Clear</Button>
            <Button size="sm" onClick={() => setOpen(false)}>Done</Button>
          </div>
        </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

// The popover is a portal, but React still bubbles its clicks to the table row, which would open the user.
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()

/** The Organizations column: the number, and a popover with the names and roles (hover shows them as a tooltip). */
export function OrganizationsCell({ user }: { user: UserRow }) {
  const n = user.organizationCount
  if (!n) return <span className="text-muted-foreground tabular-nums" aria-label="No organizations">0</span>
  const names = user.organizations.map((o) => o.name).join(', ')
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" title={names} aria-label={`${n} ${n === 1 ? 'organization' : 'organizations'}: ${names}`} data-testid="user-orgs"
          className="-mx-1.5 inline-flex h-7 items-center rounded-md px-1.5 text-muted-foreground tabular-nums underline decoration-dotted underline-offset-4 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          {n}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={16} className="w-[min(18rem,calc(100vw-2rem))] gap-0 p-0" data-testid="user-orgs-list"
        onClick={stop}>
        <p className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">{user.name || user.email} is in {n} {n === 1 ? 'organization' : 'organizations'}</p>
        <ul className="max-h-64 overflow-y-auto py-1 text-sm">
          {user.organizations.map((o) => (
            <li key={o.id} className="flex items-center gap-2 px-3 py-1.5">
              <Building2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{o.name}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{ORG_ROLE_INFO[o.role]?.title ?? o.role}</span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

const projects = (n: number) => `${n} ${n === 1 ? 'project' : 'projects'}`

/**
 * TES-791: what the person may do, in words: every role they hold, highest first ("Server admin", "Administrator of
 * Acme", "Owner of 2 projects", "Editor of 1 project"). The cell shows the highest; the tooltip lists them all. Plain
 * organization membership is the Organizations column's; it counts here only when it is all the person has.
 */
export function rolesOf(user: UserRow): string[] {
  const out: string[] = []
  if (user.isInstanceAdmin) out.push('Server admin')
  for (const o of user.organizations ?? []) if (o.role === 'administrator') out.push(`Administrator of ${o.name}`)
  for (const r of user.projectRoles ?? []) out.push(`${roleTitle(r.role)} of ${projects(r.count)}`)
  for (const o of user.organizations ?? []) if (o.role === 'developer') out.push(`Developer of ${o.name}`)
  if (!out.length) for (const o of user.organizations ?? []) out.push(`${ORG_ROLE_INFO[o.role]?.title ?? roleTitle(o.role)} of ${o.name}`)
  return out
}

export function RoleCell({ user }: { user: UserRow }) {
  const roles = rolesOf(user)
  if (!roles.length) return <span className="text-muted-foreground" data-testid="user-role">No role</span>
  const top = user.isInstanceAdmin ? 'Server admin'
    : user.organizations?.find((o) => o.role === 'administrator') ? 'Organization administrator'
    : user.projectRoles?.length ? roleTitle(user.projectRoles[0].role)
    : user.organizations?.some((o) => o.role === 'developer') ? 'Organization developer' : 'Organization member'
  const more = roles.length - 1
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} data-no-row-click data-testid="user-role" aria-label={`Roles: ${roles.join('; ')}`}
          className="-mx-1 inline-flex max-w-full items-center gap-1 truncate rounded px-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          <span className="truncate">{top}</span>{more > 0 && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">+{more}</span>}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-72"><ul className="space-y-0.5">{roles.map((r) => <li key={r}>{r}</li>)}</ul></TooltipContent>
    </Tooltip>
  )
}
