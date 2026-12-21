// The pickers of a scope: which document types, which datasets, which roles and people. One set for every screen that
// scopes something (Approval rules, Notifications rules, an automation's approval step), so a typo cannot fail quietly
// in a comma-separated field. Types and datasets come from the open project; without one (the organization and server
// levels) a name can be typed. Roles are every role of the project (built-in, its own and its organization's); people
// are its members.
import { useState } from 'react'
import { Check, ChevronsUpDown, UserRound, X } from 'lucide-react'
import { useOptionalProject } from '@/lib/project'
import { documentTypes } from '@/lib/schema'
import { BUILTIN_ROLE_INFO } from '@/lib/ai-governance'
import { useProjectMembers, useProjectRoles } from '@/lib/queries'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { TOGGLE_CHIP, ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { MultiPicker, type PickOption } from '@/components/ai/instructions/parts'
import { cn } from '@/lib/utils'

interface ListPickerProps { id: string; value: string[]; onChange: (v: string[]) => void; disabled?: boolean; placeholder?: string; testId?: string }

/** Document types of the open project, as removable chips; none picked means any type. */
export function TypePicker({ id, value, onChange, disabled, placeholder = 'Any type', testId }: ListPickerProps) {
  const p = useOptionalProject()
  const options: PickOption[] = documentTypes(p?.schema).map((t) => ({ value: t.name, label: t.title ?? t.name }))
  return <div data-testid={testId}><MultiPicker id={id} label="Document types" values={value} options={options} onChange={onChange} placeholder={placeholder} free={!p} disabled={disabled} fill /></div>
}

/** Datasets of the open project, as removable chips; none picked means any dataset. */
export function DatasetPicker({ id, value, onChange, disabled, placeholder = 'Any dataset', testId }: ListPickerProps) {
  const p = useOptionalProject()
  const options: PickOption[] = (p?.datasets ?? []).map((d) => ({ value: d.name, label: d.name }))
  return <div data-testid={testId}><MultiPicker id={id} label="Datasets" values={value} options={options} onChange={onChange} placeholder={placeholder} free={!p} disabled={disabled} fill /></div>
}

/**
 * TES-847: projects by name, as removable chips; none picked means every project the level sees. `options` are the
 * projects the level may name (an organization's own, every project of the server); a stored id that is not one of
 * them is marked.
 */
export function ProjectPicker({ id, value, onChange, options, disabled, placeholder = 'All projects', testId }: ListPickerProps & { options: { id: string; name: string }[] }) {
  const opts: PickOption[] = options.map((o) => ({ value: o.id, label: o.name }))
  return <div data-testid={testId}><MultiPicker id={id} label="Projects" values={value} options={opts} onChange={onChange} placeholder={placeholder} disabled={disabled} invalid={value.filter((v) => !options.some((o) => o.id === v))} fill /></div>
}

export type Assignees = { roles?: string[]; users?: string[] }

/** TES-819: what another level offers instead of the open project's roles and members (an organization's). */
export interface RolesPeopleSource { roles: { id: string; label: string; hint?: string }[]; people: { id: string; name?: string | null; email?: string | null }[] | undefined; loading?: boolean; error?: unknown }

/**
 * Every role of the project as toggles (built-in, its own and its organization's; a custom role by its name) plus
 * members from a searchable list: { roles?, users? } (users are ids; an email stored by an agent shows as it is).
 * `source` replaces the project's roles and members (an organization's roles and members).
 */
export function RolesPeoplePicker({ id, value, onChange, disabled, peopleLabel = 'People', source, bare }: { id: string; value: Assignees; onChange: (v: Assignees | undefined) => void; disabled?: boolean; peopleLabel?: string; source?: RolesPeopleSource
  /** Without its own border, inside a box that has one. */
  bare?: boolean }) {
  const p = useOptionalProject()
  const v = value
  const roles = v.roles ?? []
  const users = v.users ?? []
  const projectMembers = useProjectMembers(p?.pid, !source)
  const custom = useProjectRoles(p?.pid, !source)
  const members = source ? { data: source.people, isLoading: !!source.loading, error: source.error } : projectMembers
  const roleOptions = source ? source.roles : [...BUILTIN_ROLE_INFO.map((r) => ({ id: r.id, label: r.label, hint: r.desc })),
    ...[...(custom.data?.roles ?? []), ...(custom.data?.organizationRoles ?? [])].map((r) => ({ id: r.name, label: r.name, hint: r.description ?? undefined }))]
  const [open, setOpen] = useState(false)
  const set = (next: Assignees) => {
    const out: Assignees = {}
    if (next.roles?.length) out.roles = next.roles
    if (next.users?.length) out.users = next.users
    onChange(Object.keys(out).length ? out : undefined)
  }
  const member = (u: string) => members.data?.find((x) => x.id === u || x.email?.toLowerCase() === u.toLowerCase())
  const memberName = (u: string) => { const m = member(u); return m?.name || m?.email || u }
  return (
    <div className={bare ? 'space-y-3' : 'space-y-3 rounded-md border p-3'}>
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground" id={`${id}-roles`}>Roles</p>
        <div className="flex flex-wrap items-center gap-1.5">
          <ToggleGroup type="multiple" variant="outline" size="sm" spacing={1} aria-labelledby={`${id}-roles`} className="flex flex-wrap gap-1.5" disabled={disabled}
            value={roles} onValueChange={(next) => set({ ...v, roles: next })}>
            {roleOptions.map((r, i) => (
              <ToggleGroupItem key={r.id} id={i === 0 ? id : undefined} value={r.id} title={r.hint} className={TOGGLE_CHIP} data-role={r.id}>{roles.includes(r.id) && <Check className="size-3" />}{r.label}</ToggleGroupItem>
            ))}
          </ToggleGroup>
          {roles.filter((r) => !roleOptions.some((o) => o.id === r)).map((r) => (
            <Badge key={r} variant="secondary" className="gap-1 font-normal">{r}<button type="button" className="rounded-sm p-0.5 hover:bg-foreground/10" aria-label={`Remove role ${r}`} onClick={() => set({ ...v, roles: roles.filter((x) => x !== r) })}><X className="size-3" /></button></Badge>
          ))}
        </div>
      </div>
      <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted-foreground">{peopleLabel}</p>
        {users.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label={peopleLabel}>
            {users.map((u) => (
              <li key={u}><Badge variant="secondary" className="gap-1 pr-0.5 font-normal" data-testid="picked-person"><UserRound className="size-3" />{memberName(u)}
                <button type="button" disabled={disabled} className="rounded-sm p-0.5 hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label={`Remove ${memberName(u)}`} onClick={() => set({ ...v, users: users.filter((x) => x !== u) })}><X className="size-3" /></button>
              </Badge></li>
            ))}
          </ul>
        )}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" size="sm" className="w-full justify-between font-normal" disabled={disabled} aria-label="Add a person" data-testid="assignee-people">
              <span className="text-muted-foreground">{members.isLoading ? 'Loading members…' : 'Add a person'}</span><ChevronsUpDown className="opacity-50" />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-[min(20rem,calc(100vw-2rem))] p-0" align="start">
            <Command>
              <CommandInput placeholder="Search members" />
              <CommandList className="max-h-60">
                <CommandEmpty>{members.error ? 'Members are not available to you.' : 'No member matches.'}</CommandEmpty>
                <CommandGroup>
                  {(members.data ?? []).map((m) => {
                    const picked = users.find((u) => member(u)?.id === m.id)
                    return (
                      <CommandItem key={m.id} value={`${m.name ?? ''} ${m.email ?? ''} ${m.id}`} onSelect={() => set({ ...v, users: picked ? users.filter((x) => x !== picked) : [...users, m.id] })}>
                        <Check className={cn('size-4', picked ? 'opacity-100' : 'opacity-0')} />
                        <span className="min-w-0 flex-1"><span className="block truncate">{m.name || m.email}</span>{m.name && m.email && <span className="block truncate text-xs text-muted-foreground">{m.email}</span>}</span>
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  )
}
