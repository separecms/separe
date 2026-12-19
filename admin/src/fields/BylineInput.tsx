// TES-569: the byline field. A compact list of people with a role each, in display order (the first author is the lead
// author): add someone from the reference picker, pick the role, drag (or Space and the arrow keys on the handle) to
// reorder, remove. The value is [{ _key, _type: "bylineCredit", person: reference, role }] (src/schema/fields/types/byline.ts).
import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical, Loader2, Plus, UserPlus, X } from 'lucide-react'
import { baseId, fieldTitle, isDraftId, namedType, thumb } from '@/lib/schema'
import { display, mediaRef, mediaSelectExpr, titleSelectExpr } from '@/lib/preview'
import { useRefUrl } from '@/lib/forms'
import { newKey } from '@/lib/pt'
import { bylineRoles, type BylineCredit } from '@/lib/byline'
import type { TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { UserAvatar } from '@/components/app/UserAvatar'
import { useForm, type WidgetProps } from './context'
import { ErrorState } from '@/components/app/StateScreen' // TES-808

interface Person { _id: string; _originalId?: string; _type: string; title: unknown; media: unknown }

/** A person's picture (the preview image of their document), else their initials. */
function PersonAvatar({ name, media }: { name: string; media: unknown }) {
  const f = useForm()
  const m = mediaRef(media)
  const signed = useRefUrl(f.pid, f.ds, m?.url ? undefined : m?.ref) // private pictures are signed
  const url = m?.url || signed
  return <UserAvatar name={name} src={url ? thumb(url, 64) : null} className="size-7 shrink-0" fallbackClassName="text-[11px]" />
}

export function BylineInput({ field, value, onChange, id, readOnly }: WidgetProps<BylineCredit[] | undefined>) {
  const f = useForm()
  const items: BylineCredit[] = Array.isArray(value) ? value.filter((c) => c && typeof c === 'object') : []
  const types = (field.to ?? []).map((t: { type: string }) => namedType(f.schema, t.type)).filter(Boolean) as TypeDef[]
  const roles = bylineRoles(field)
  const title = fieldTitle(field)
  const proj = `{_id, _originalId, _type, "title": ${titleSelectExpr(types)}, "media": ${mediaSelectExpr(types)}}`
  const ids = [...new Set(items.map((c) => c.person?._ref).filter((x): x is string => !!x))].sort()
  const peopleQ = useQuery({
    queryKey: ['byline-people', f.pid, f.ds, ids.join(','), types.map((t) => t.name).join(','), f.locale],
    enabled: ids.length > 0, staleTime: 30_000,
    queryFn: () => f.papi.query<Person[]>(f.ds, `*[_id in $ids]${proj}`, { ids, lang: f.locale }, 'drafts', 'studio.editor.byline'),
  })
  const people = new Map((peopleQ.data ?? []).map((d) => [baseId(d._id), d]))
  const nameOf = (ref?: string) => { const d = ref ? people.get(ref) : undefined; return d ? display(d.title, f.locale) || d._id : ref ?? '' }
  const leadKey = items.find((c) => (c.role ?? 'author') === 'author' && c.person?._ref)?._key

  const set = (next: BylineCredit[]) => onChange(next.length ? next : undefined)
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const keys = items.map((c, i) => c._key ?? `i${i}`)
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    set(arrayMove(items, keys.indexOf(String(e.active.id)), keys.indexOf(String(e.over.id))))
  }
  const add = (docId: string) => {
    const ref = baseId(docId)
    const has = new Set(items.filter((c) => c.person?._ref === ref).map((c) => c.role ?? 'author'))
    const role = roles.find((r) => !has.has(r.value))?.value
    if (!role) return
    set([...items, { _key: newKey(), _type: 'bylineCredit', person: { _type: 'reference', _ref: ref, ...(field.weak ? { _weak: true } : {}) }, role }])
  }
  const update = (key: string, patch: Partial<BylineCredit>) => set(items.map((c) => (c._key === key ? { ...c, ...patch } : c)))
  const remove = (key: string) => set(items.filter((c) => c._key !== key))
  const taken = (ref: string, role: string, key: string) => items.some((c) => c._key !== key && c.person?._ref === ref && (c.role ?? 'author') === role)

  return (
    <div id={id} className="min-w-0 space-y-2" data-testid="byline-input">
      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed px-3 py-3 text-sm text-muted-foreground">{readOnly ? 'No one is credited.' : 'No one is credited yet. Add the people who wrote it, took the photos or edited it.'}</p>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <SortableContext items={keys} strategy={verticalListSortingStrategy}>
            <ol aria-label={title} className="divide-y rounded-lg border">
              {items.map((c, i) => (
                <CreditRow key={keys[i]} sortId={keys[i]} credit={c} readOnly={readOnly} roles={roles} lead={c._key === leadKey}
                  loading={peopleQ.isLoading} failed={!!peopleQ.error} person={c.person?._ref ? people.get(c.person._ref) : undefined} name={nameOf(c.person?._ref)}
                  isTaken={(role) => !!c.person?._ref && taken(c.person._ref, role, c._key)}
                  onRole={(role) => update(c._key, { role })} onRemove={() => remove(c._key)} />
              ))}
            </ol>
          </SortableContext>
        </DndContext>
      )}
      {peopleQ.error && <ErrorState size="compact" title="The people could not be loaded" error={peopleQ.error} onRetry={() => peopleQ.refetch()} />}
      {!readOnly && <AddPerson types={types} proj={proj} onPick={add} added={(ref) => roles.every((r) => items.some((c) => c.person?._ref === ref && (c.role ?? 'author') === r.value))} credited={(ref) => items.some((c) => c.person?._ref === ref)} />}
    </div>
  )
}

function CreditRow({ sortId, credit, person, name, lead, roles, loading, failed, readOnly, isTaken, onRole, onRemove }: {
  sortId: string; credit: BylineCredit; person?: Person; name: string; lead: boolean; roles: { value: string; title: string }[]; loading: boolean; failed: boolean
  readOnly?: boolean; isTaken: (role: string) => boolean; onRole: (role: string) => void; onRemove: () => void
}) {
  const f = useForm()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: sortId, disabled: readOnly })
  const role = credit.role ?? 'author'
  const known = roles.some((r) => r.value === role)
  const missing = !loading && !failed && !!credit.person?._ref && !person
  const label = name || 'No person'
  const draft = !!person && isDraftId(person._originalId ?? '')
  const roleTitle = roles.find((r) => r.value === role)?.title ?? role
  // One compact row at any width: the name, and under it the role (a quiet select) with "Lead author" and "draft".
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} data-testid="byline-row"
      className={cn('flex min-w-0 items-center gap-2 bg-background px-1.5 py-1.5 first:rounded-t-lg last:rounded-b-lg', isDragging && 'relative z-10 shadow-md')}>
      {!readOnly && (
        <button type="button" {...attributes} {...listeners} aria-label={`Reorder ${label}`}
          className="flex size-7 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none active:cursor-grabbing">
          <GripVertical className="size-4" />
        </button>
      )}
      {loading ? <><Skeleton className="size-7 rounded-full" /><Skeleton className="h-4 w-28" /></> : (
        <>
          <PersonAvatar name={label} media={person?.media} />
          <span className="flex min-w-0 flex-1 flex-col">
            {person ? <Link to={f.to('content', person._type, baseId(person._id))} className="truncate text-sm font-medium underline-offset-2 hover:underline">{label}</Link>
              : <span className={cn('truncate text-sm', missing && 'text-destructive')}>{missing ? 'Missing person' : label}</span>}
            <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              {readOnly ? <span className="shrink-0">{roleTitle}</span> : (
                <Select value={role} onValueChange={onRole}>
                  <SelectTrigger size="sm" aria-label={`Role of ${label}`}
                    className="-ml-1.5 h-6 shrink-0 gap-1 border-0 bg-transparent px-1.5 text-xs text-muted-foreground shadow-none hover:bg-accent hover:text-foreground data-[size=sm]:h-6 dark:bg-transparent dark:hover:bg-accent [&_svg:not([class*='size-'])]:size-3.5">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {!known && <SelectItem value={role}>{role}</SelectItem>}
                    {roles.map((r) => <SelectItem key={r.value} value={r.value} disabled={r.value !== role && isTaken(r.value)}>{r.title}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
              {(lead || draft) && <span className="truncate">· {[lead && 'Lead author', draft && 'draft'].filter(Boolean).join(' · ')}</span>}
            </span>
          </span>
        </>
      )}
      {!readOnly && <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0 text-muted-foreground" aria-label={`Remove ${label}`} onClick={onRemove}><X /></Button>}
    </li>
  )
}

function AddPerson({ types, proj, onPick, added, credited }: { types: TypeDef[]; proj: string; onPick: (id: string) => void; added: (ref: string) => boolean; credited: (ref: string) => boolean }) {
  const f = useForm()
  const [open, setOpen] = useState(false)
  const listQ = useQuery({
    queryKey: ['ref-options', f.pid, f.ds, types.map((t) => t.name).join(','), '', f.locale],
    enabled: open && types.length > 0,
    queryFn: () => f.papi.query<Person[]>(f.ds, `*[_type in $types]${proj} | order(_updatedAt desc)[0...200]`, { types: types.map((t) => t.name), lang: f.locale }, 'drafts', 'studio.editor.reference-search'),
  })
  const noun = types.length === 1 ? (types[0].title ?? types[0].name).toLowerCase() : 'person'
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" disabled={!types.length}><UserPlus />Add {noun}</Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-0" align="start">
        <Command loop>
          <CommandInput placeholder={`Search ${noun}…`} />
          <CommandList>
            {listQ.isLoading ? <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div>
              : listQ.error ? <ErrorState size="compact" framed={false} className="p-3" title="Could not load the people" error={listQ.error} onRetry={() => listQ.refetch()} />
              : <CommandEmpty>No one matches.</CommandEmpty>}
            <CommandGroup>
              {(listQ.data ?? []).map((d) => {
                const ref = baseId(d._id)
                const name = display(d.title, f.locale) || d._id
                return (
                  <CommandItem key={d._id} value={`${name} ${d._id}`} disabled={added(ref)} onSelect={() => { onPick(d._id); setOpen(false) }} className="gap-2.5">
                    <PersonAvatar name={name} media={d.media} />
                    <span className="min-w-0 flex-1 truncate">{name}</span>
                    {credited(ref) ? <span className="text-xs text-muted-foreground">{added(ref) ? 'Added' : 'Another role'}</span> : <Plus className="size-3.5 opacity-50" />}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
