// TES-482: the other side of a relation. A field of type `inverse` exists only in the resolved schema (the reference
// field on the other type declares `inverse: { name, title? }`); it stores nothing. Its value is read with one query:
// the documents of the source type whose reference field points at the open document (drafts included).
// "+ Add" and "Remove" change the relation where it is stored: they patch the SOURCE document's reference field
// (its draft, through the ordinary edit action), so they need write access to the source type; without it the chips
// are read-only. Form mode shows a bordered list, a Notion-style page a property row (`variant="property"`).
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { inverseKey } from '@/lib/links'
import { display, titleSelectExpr } from '@/lib/preview'
import { useOptionalProject } from '@/lib/project'
import { newKey } from '@/lib/pt'
import { baseId, fieldTitle, isDraftId, namedType } from '@/lib/schema'
import { toastError } from '@/lib/toast'
import type { FieldDef, MemberDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Skeleton } from '@/components/ui/skeleton'
import { patchPage } from '@/screens/pages/api'
import { useForm, type WidgetProps } from './context'
import { EmptyText, PickerButton } from './properties/compact'
import { Picker } from './properties/Picker'
import { RefChip } from './properties/refs'
import { ErrorState } from '@/components/app/StateScreen' // TES-808

type From = NonNullable<FieldDef['from']>
interface Row { _id: string; _originalId?: string; _type: string; title: unknown }

/** The relation as a filter on the source documents (src/schema/inverse.ts inverseFilter), the target id as `$id`. */
export const inverseFilter = (from: From): string =>
  (from.multiple ? `_type == ${JSON.stringify(from.type)} && $id in ${from.path}[]${from.via ? `.${from.via}` : ''}._ref` : `_type == ${JSON.stringify(from.type)} && ${from.path}._ref == $id`)

/** The reference the source field stores for `target`: weak when its field (or the member that takes the target's type) is. */
export function inverseRef(source: FieldDef | undefined, targetId: string, targetType?: string): { _type: 'reference'; _ref: string; _weak?: true } {
  const members: MemberDef[] = source?.type === 'array' ? (source.of ?? []).filter((m) => m.type === 'reference') : source ? [source] : []
  const member = members.find((m) => (m.to ?? []).some((t) => t.type === targetType)) ?? members[0]
  return { _type: 'reference', _ref: baseId(targetId), ...(member?.weak ? { _weak: true as const } : {}) }
}

/** The source field's next value with the relation to `targetId` added or removed. */
export function withRelation(current: unknown, from: From, ref: { _type: 'reference'; _ref: string; _weak?: true }, add: boolean, key = newKey()): unknown {
  if (!from.multiple) return add ? ref : undefined
  const list: any[] = Array.isArray(current) ? current : []
  // TES-569: a byline credits the person as an author; removing takes away every credit of theirs.
  if (from.via) {
    if (!add) return list.filter((c) => c?.[from.via!]?._ref !== ref._ref)
    return list.some((c) => c?.[from.via!]?._ref === ref._ref) ? list : [...list, { _key: key, _type: 'bylineCredit', [from.via]: ref, role: 'author' }]
  }
  if (!add) return list.filter((r) => r?._ref !== ref._ref)
  return list.some((r) => r?._ref === ref._ref) ? list : [...list, { _key: key, ...ref }]
}

export function InverseInput({ field, id, variant }: WidgetProps) {
  const f = useForm()
  const p = useOptionalProject()
  const qc = useQueryClient()
  const from: From | undefined = field.from
  const own = baseId(String(f.doc?._id ?? ''))
  const source = from ? namedType(f.schema, from.type) : undefined
  const sourceField = source?.fields.find((x) => x.name === from?.path)
  const sourceTitle = source?.title ?? from?.type ?? 'document'
  const canEdit = !!p && !!from && !!own && !!sourceField && sourceField.readOnly !== true && p.can('content:write') && p.canWriteType(from.type)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const proj = `{_id, _originalId, _type, "title": ${source ? titleSelectExpr([source]) : '_id'}}`

  const q = useQuery({
    queryKey: inverseKey(f.pid, f.ds, own, from), enabled: !!from && !!own,
    queryFn: () => f.papi.query<Row[]>(f.ds, `*[${inverseFilter(from!)}] | order(_updatedAt desc)[0...200]${proj}`, { id: own, lang: f.locale }, 'drafts', 'studio.editor.inverse'),
  })
  const rows = q.data ?? []
  const linked = new Set(rows.map((r) => baseId(r._id)))
  const listQ = useQuery({
    queryKey: ['ref-options', f.pid, f.ds, from?.type ?? '', 'inverse', f.locale], enabled: open && !!from,
    queryFn: () => f.papi.query<Row[]>(f.ds, `*[_type == $type] | order(_updatedAt desc)[0...200]${proj}`, { type: from!.type, lang: f.locale }, 'drafts', 'studio.editor.reference-search'),
  })

  const write = async (row: Row, add: boolean) => {
    if (!from || busy) return
    const srcId = baseId(row._id)
    const name = display(row.title, f.locale) || 'Untitled'
    setBusy(srcId)
    try {
      const doc = await f.papi.query<Record<string, any> | null>(f.ds, '*[_id == $id][0]', { id: srcId }, 'drafts', 'studio.editor.inverse')
      if (!doc) throw new Error(`“${name}” no longer exists.`)
      const next = withRelation(doc[from.path], from, inverseRef(sourceField, own, String(f.doc?._type ?? f.typeDef?.name ?? '')), add)
      await patchPage({ pid: f.pid, ds: f.ds, papi: f.papi }, srcId, { [from.path]: next })
      await qc.invalidateQueries({ queryKey: inverseKey(f.pid, f.ds, own) })
      qc.invalidateQueries({ queryKey: ['docs', f.pid, f.ds, from.type] })
      toast.success(add ? `Linked “${name}”` : `Removed “${name}”`, { description: `Saved in the draft of that ${sourceTitle.toLowerCase()} (${fieldTitle(sourceField ?? { name: from.path })}).` })
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }

  if (!from) return <p id={id} className="px-2 text-sm text-muted-foreground">This relation is not set up.</p>
  const property = variant === 'property'
  const title = fieldTitle(field)
  const chips = rows.map((r) => {
    const rid = baseId(r._id)
    const name = display(r.title, f.locale) || 'Untitled'
    return (
      <RefChip key={rid} id={rid} doc={{ type: r._type, title: name }}>
        {canEdit && (
          <button type="button" aria-label={`Remove ${name} from ${title}`} disabled={!!busy} onClick={() => write(r, false)} data-testid="inverse-remove"
            className="-mr-1 rounded-sm p-0.5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50">
            {busy === rid ? <Loader2 className="size-3 animate-spin" /> : <X className="size-3" />}
          </button>
        )}
      </RefChip>
    )
  })
  const body = q.isLoading ? <Skeleton className="h-6 w-28" />
    : q.error ? <ErrorState size="compact" className="w-full" title={`Could not load ${title.toLowerCase()}`} error={q.error} onRetry={() => q.refetch()} />
    : chips.length ? chips
    : property && canEdit ? null
    : property ? <EmptyText /> : <span className="text-sm text-muted-foreground">No {sourceTitle.toLowerCase()} links here yet.</span>
  const options = (listQ.data ?? []).filter((d) => !linked.has(baseId(d._id)) && baseId(d._id) !== own)
  const picker = canEdit && (
    <Picker open={open} onOpenChange={setOpen} title={`Add to ${title}`} description={`Sets “${fieldTitle(sourceField ?? { name: from.path })}” on the ${sourceTitle.toLowerCase()} you pick.`} className="w-80" trigger={
      <PickerButton id={id} aria-label={`Add to ${title}`} data-testid="inverse-add" disabled={!!busy}
        className={cn('w-auto gap-1 px-1.5 text-muted-foreground', !property && 'h-7 min-h-7 rounded-md border border-dashed px-2 text-xs hover:bg-accent/60')}>
        <Plus className="size-4" />{(!property || !chips.length) && <span className={property ? 'text-sm' : undefined}>Add</span>}
      </PickerButton>
    }>
      <Command loop>
        <CommandInput placeholder={`Search ${sourceTitle.toLowerCase()}…`} />
        <CommandList>
          {listQ.isLoading ? <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading" /></div>
            : listQ.error ? <ErrorState size="compact" framed={false} className="p-3" title="Could not load the documents" error={listQ.error} onRetry={() => listQ.refetch()} />
            : options.length === 0 ? <p className="px-3 py-6 text-center text-sm text-muted-foreground">{(listQ.data ?? []).length ? `Every ${sourceTitle.toLowerCase()} is linked already.` : `No ${sourceTitle.toLowerCase()} yet.`}</p>
            : <CommandEmpty>No matching documents.</CommandEmpty>}
          <CommandGroup>
            {options.map((d) => (
              <CommandItem key={d._id} value={`${display(d.title, f.locale)} ${d._id}`} onSelect={() => { setOpen(false); void write(d, true) }} className="gap-2.5" data-testid="inverse-option">
                <span className="min-w-0 flex-1 truncate">{display(d.title, f.locale) || 'Untitled'}</span>
                {isDraftId(d._originalId ?? '') && <span className="text-xs text-muted-foreground">draft</span>}
              </CommandItem>
            ))}
          </CommandGroup>
        </CommandList>
      </Command>
    </Picker>
  )
  return (
    <div id={canEdit ? undefined : id} data-testid="inverse-input" data-inverse={field.name}
      className={cn('flex min-w-0 flex-wrap items-center gap-1', property ? 'min-h-8 px-1' : 'min-h-10 rounded-lg border bg-muted/20 px-2.5 py-2')}>
      {body}
      {picker}
    </div>
  )
}
