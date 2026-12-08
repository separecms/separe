// L2 (TES-182): user picker. Project members (optionally filtered by `roles`), one or several (`multiple`).
// Value: { _type: 'userRef', id } or an array of them (with _key). Unknown ids (removed members) stay visible.
import { useState } from 'react'
import { ChevronsUpDown, Loader2, UserRound, X } from 'lucide-react'
import { newKey } from '@/lib/pt'
import { opt } from '@/lib/fieldtypes'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import { useForm, type WidgetProps } from './context'
import { QUIET } from './properties/compact'
import { useProjectMembers } from '@/lib/queries'
import { initials } from '@/lib/format'

interface UserRef { _type: 'userRef'; id: string; _key?: string }

export function hue(id: string) { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360; return h }
export function Avatar({ id, name, className }: { id: string; name: string; className?: string }) {
  return <span aria-hidden className={cn('flex size-6 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold text-white', className)} style={{ background: `oklch(0.6 0.12 ${hue(id)})` }}>{initials(name)}</span>
}


export function UserInput({ field, value, onChange, id, readOnly, variant }: WidgetProps) {
  const quiet = variant === 'property' // 0.54 (TES-443): a property row
  const multiple = !!opt(field, 'multiple')
  const roles = opt<string[]>(field, 'roles') ?? []
  const f = useForm()
  const q = useProjectMembers(f.pid)
  const [open, setOpen] = useState(false)
  const refs: UserRef[] = multiple ? (Array.isArray(value) ? value : []) : value?.id ? [value] : []
  const members = (q.data ?? []).filter((m) => !roles.length || roles.includes(m.role))
  const byId = new Map((q.data ?? []).map((m) => [m.id, m]))
  const nameOf = (uid: string) => byId.get(uid)?.name || byId.get(uid)?.email || (q.isLoading ? '…' : 'Unknown user')
  const selected = (uid: string) => refs.some((r) => r.id === uid)
  const pick = (uid: string) => {
    if (!multiple) { onChange(selected(uid) ? undefined : { _type: 'userRef', id: uid }); setOpen(false); return }
    const next = selected(uid) ? refs.filter((r) => r.id !== uid) : [...refs, { _type: 'userRef' as const, id: uid, _key: newKey() }]
    onChange(next.length ? next : undefined)
  }
  const remove = (uid: string) => (multiple ? onChange(refs.filter((r) => r.id !== uid).length ? refs.filter((r) => r.id !== uid) : undefined) : onChange(undefined))

  return (
    <div className="space-y-2">
      {refs.length > 0 && (
        <ul className={cn('flex flex-wrap gap-1.5', !multiple && 'hidden')}>
          {refs.map((r) => (
            <li key={r.id} className="flex items-center gap-1.5 rounded-full border bg-card py-0.5 pr-1 pl-0.5 text-sm">
              <Avatar id={r.id} name={nameOf(r.id)} /><span className="max-w-48 truncate">{nameOf(r.id)}</span>
              {!readOnly && <button type="button" aria-label={`Remove ${nameOf(r.id)}`} onClick={() => remove(r.id)} className="rounded-full p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"><X className="size-3.5" /></button>}
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild disabled={readOnly}>
            <Button id={id} type="button" variant={quiet ? 'ghost' : 'outline'} role="combobox" aria-expanded={open} aria-label={quiet ? `${field.title ?? field.name}: ${refs[0] ? nameOf(refs[0].id) : 'empty'}` : undefined}
              className={quiet ? cn(QUIET, 'h-auto justify-start gap-2 font-normal') : 'max-w-sm min-w-0 flex-1 justify-start gap-2 px-2 font-normal'}>
              {!multiple && refs[0] ? <><Avatar id={refs[0].id} name={nameOf(refs[0].id)} className={quiet ? 'size-5' : undefined} /><span className="truncate">{nameOf(refs[0].id)}</span></>
                : quiet ? <span className="text-muted-foreground/60">Empty</span>
                : <><UserRound className="text-muted-foreground" /><span className="text-muted-foreground">{multiple ? (refs.length ? 'Add people…' : 'Select people…') : 'Select a person…'}</span></>}
              {!quiet && <ChevronsUpDown className="ml-auto size-3.5 opacity-50" />}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
            <Command loop>
              <CommandInput placeholder="Search members…" />
              <CommandList>
                {q.isLoading ? <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div>
                  : q.error ? <p className="p-3 text-sm text-muted-foreground">You can’t list this project’s members.</p>
                  : <CommandEmpty>{roles.length ? `No ${roles.join(' or ')} matches.` : 'No member matches.'}</CommandEmpty>}
                <CommandGroup>
                  {members.map((m) => (
                    <CommandItem key={m.id} value={`${m.name} ${m.email} ${m.id}`} data-checked={selected(m.id)} onSelect={() => pick(m.id)} className="gap-2">
                      <Avatar id={m.id} name={m.name || m.email} />
                      <span className="min-w-0"><span className="block truncate">{m.name || m.email}</span><span className="block truncate text-xs text-muted-foreground">{m.email} · {m.roleName ?? m.role}</span></span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </CommandList>
            </Command>
          </PopoverContent>
        </Popover>
        {!multiple && refs[0] && !readOnly && !quiet && <Button type="button" variant="ghost" size="icon-sm" aria-label="Clear" onClick={() => onChange(undefined)}><X /></Button>}
      </div>
    </div>
  )
}
