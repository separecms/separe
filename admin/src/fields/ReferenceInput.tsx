// Reference picker: combobox with previews, open-in-editor link, clear, and "create new" inline.
import { useContext, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronsUpDown, ExternalLink, Loader2, Plus, TriangleAlert, X } from 'lucide-react'
import { toast } from 'sonner'
import { namedType, thumb, isDraftId, baseId } from '@/lib/schema'
import { useOptionalProject } from '@/lib/project'
import { useRefUrl } from '@/lib/forms'
import { titleSelectExpr, mediaSelectExpr, display, mediaRef, previewExprs } from '@/lib/preview'
import { typeIcon } from '@/lib/icons'
import type { TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { createDocument } from '@/screens/desk/actions'
import { RefListCtx, useForm, type WidgetProps } from './context'
import { newKey } from '@/lib/pt'
import { fieldTitle } from '@/lib/schema'
import { EmptyText, PickerButton } from './properties/compact'
import { Picker } from './properties/Picker'
import { RefChip, refTargets, useRefDocs } from './properties/refs'
import { PrivateIcon, isPrivate } from '@/components/app/Private'
import { toastError } from '@/lib/toast'
import { useDebounced } from '@/lib/hooks'
import { mergeReferenceOptions, referenceSearch } from '@/lib/search'
import { ErrorState } from '@/components/app/StateScreen' // TES-808

/**
 * The options of a reference picker: the 200 most recently updated documents of the target types (one query and cache
 * for both pickers) and, as the person types, the search engine's matches among all of them, so a document older than
 * those 200 is found by its title too. `filter` is the field's own GROQ filter.
 */
function useRefOptions(types: TypeDef[], options: { filter?: string; filterParams?: Record<string, unknown> } | undefined, open: boolean) {
  const f = useForm()
  const [text, setText] = useState('')
  useEffect(() => { if (!open) setText('') }, [open])
  const q = useDebounced(text.trim(), 200)
  const names = types.map((t) => t.name)
  const filter = options?.filter ? ` && (${options.filter})` : ''
  const params = { lang: f.locale, ...(options?.filterParams ?? {}) }
  const proj = `{_id, _originalId, _type, _updatedAt, "title": ${titleSelectExpr(types)}, "media": ${mediaSelectExpr(types)}}`
  const listQ = useQuery({
    queryKey: ['ref-options', f.pid, f.ds, names.join(','), filter, f.locale],
    enabled: open && types.length > 0,
    queryFn: () => f.papi.query<any[]>(f.ds, `*[_type in $types${filter}]${proj} | order(_updatedAt desc)[0...200]`, { types: names, ...params }, 'drafts', 'studio.editor.reference-search'),
  })
  const req = open ? referenceSearch({ q, types, filter: options?.filter, params, projection: proj }) : null
  const searchQ = useQuery({
    queryKey: ['ref-search', f.pid, f.ds, names.join(','), filter, f.locale, q],
    enabled: !!req,
    queryFn: async () => (await f.papi.search<any>(f.ds, req!, 'studio.editor.reference-search')).hits.map((h) => h.document ?? { _id: h.id, _type: h.type, title: h.title }),
  })
  const rows: any[] = mergeReferenceOptions(listQ.data ?? [], req ? searchQ.data ?? [] : [])
  return { text, setText, rows, loading: listQ.isLoading, error: listQ.error, retry: () => listQ.refetch(), searching: !!req && searchQ.isFetching }
}

function Preview({ media, type, pid, ds }: { media: unknown; type?: TypeDef; pid: string; ds: string }) {
  const m = mediaRef(media)
  const signed = useRefUrl(pid, ds, m?.url ? undefined : m?.ref) // TES-452: private refs are signed
  const url = m?.url || signed
  const Icon = typeIcon(type)
  return <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded border bg-muted/50 text-muted-foreground">{url ? <img src={thumb(url, 56)} alt="" className="size-full object-cover" /> : <Icon className="size-3.5" />}</span>
}

type ReferenceInputProps = WidgetProps & {
  /** 0.44 (TES-423): a new array row opens its picker at once… */
  autoOpen?: boolean
  /** …and is dropped when the picker (or the create dialog) closes without a pick. */
  onCancel?: () => void
}

/** A reference picker; 0.54 (TES-443): as a property (`variant="property"`), a chip and a compact picker. */
export function ReferenceInput(props: ReferenceInputProps) {
  return props.variant === 'property' ? <CompactReferences {...props} /> : <FormReferenceInput {...props} />
}

function FormReferenceInput({ field, value, onChange, id, readOnly, autoOpen, onCancel }: WidgetProps & {
  /** 0.44 (TES-423): a new array row opens its picker at once… */
  autoOpen?: boolean
  /** …and is dropped when the picker (or the create dialog) closes without a pick. */
  onCancel?: () => void
}) {
  const f = useForm()
  const project = useOptionalProject()
  const taken = useContext(RefListCtx) // TES-423: documents already in this list
  const qc = useQueryClient()
  const types = (field.to ?? []).map((t: { type: string }) => namedType(f.schema, t.type)).filter(Boolean) as TypeDef[]
  const creatable = types.filter((t) => !t.singleton && project?.canCreateType(t.name) !== false)
  const ref: string | undefined = value?._ref
  const proj = `{_id, _originalId, _type, _updatedAt, "title": ${titleSelectExpr(types)}, "media": ${mediaSelectExpr(types)}}`
  const selQ = useQuery({ queryKey: ['ref', f.pid, f.ds, ref, f.locale], enabled: !!ref, queryFn: () => f.papi.query<any>(f.ds, `*[_id == $id][0]${proj}`, { id: ref, lang: f.locale }, 'drafts', 'studio.editor.reference') })
  const [open, setOpenState] = useState(!!autoOpen && !readOnly)
  const [creating, setCreating] = useState(false)
  const setOpen = (o: boolean) => { setOpenState(o); if (!o && !creating) onCancel?.() }
  const opts = useRefOptions(types, field.options, open)
  const choose = (docId: string) => {
    onChange({ ...(value?._key ? { _key: value._key } : {}), _type: 'reference', _ref: baseId(docId), ...(field.weak ? { _weak: true } : {}) })
    setOpenState(false)
  }
  const added = (docId: string) => !!taken && baseId(docId) !== ref && taken.has(baseId(docId))
  const clear = () => onChange(value?._key ? { _key: value._key, _type: 'reference' } : undefined)
  const sel = selQ.data
  const selType = types.find((t) => t.name === sel?._type)
  const label = (types.length > 3 ? '' : types.map((t) => t.title ?? t.name).join(' or ')) || 'a document'

  return (
    <div className="flex items-center gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild disabled={readOnly}>
          <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} className="h-10 min-w-0 flex-1 justify-start gap-2.5 px-2 font-normal">
            {!ref ? <span className="px-1 text-muted-foreground">Select {label}…</span>
              : selQ.isLoading ? <><Skeleton className="size-7" /><Skeleton className="h-4 w-40" /></>
              : sel ? <><Preview media={sel.media} type={selType} pid={f.pid} ds={f.ds} /><span className="truncate font-medium">{display(sel.title, f.locale) || sel._id}</span>{types.length > 1 && <span className="text-xs text-muted-foreground">{selType?.title ?? sel._type}</span>}</>
              : <span className="flex items-center gap-2 text-destructive"><TriangleAlert className="size-4" />Missing document <code className="text-xs">{ref}</code></span>}
            <ChevronsUpDown className="ml-auto size-3.5 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-(--radix-popover-trigger-width) min-w-72 p-0" align="start">
          <Command loop>
            <CommandInput placeholder={`Search ${label}…`} value={opts.text} onValueChange={opts.setText} />
            <CommandList>
              {opts.loading ? <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div>
                : <CommandEmpty>{opts.searching ? <Loader2 className="mx-auto size-4 animate-spin text-muted-foreground" aria-label="Searching" /> : 'No matching documents.'}</CommandEmpty>}
              <CommandGroup>
                {opts.rows.map((r) => {
                  const t = types.find((x) => x.name === r._type)
                  return (
                    <CommandItem key={r._id} value={`${display(r.title, f.locale)} ${r._id}`} onSelect={() => choose(r._id)} disabled={added(r._id)} className="gap-2.5">
                      <Preview media={r.media} type={t} pid={f.pid} ds={f.ds} />
                      <span className="truncate">{display(r.title, f.locale) || r._id}</span>
                      <span className="ml-auto text-xs text-muted-foreground">{added(r._id) ? 'Added' : isDraftId(r._originalId ?? '') ? 'draft' : types.length > 1 ? t?.title ?? r._type : ''}</span>
                    </CommandItem>
                  )
                })}
              </CommandGroup>
              {creatable.length > 0 && <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem value="__create__ create new" onSelect={() => { setCreating(true); setOpenState(false) }}><Plus />Create new {creatable.length === 1 ? creatable[0].title ?? creatable[0].name : 'document'}…</CommandItem>
                </CommandGroup>
              </>}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {sel && <Button type="button" variant="ghost" size="icon" asChild aria-label="Open referenced document"><Link to={f.to('content', sel._type, sel._id)}><ExternalLink /></Link></Button>}
      {ref && !readOnly && <Button type="button" variant="ghost" size="icon" aria-label="Clear reference" onClick={clear}><X /></Button>}
      <CreateReferencedDialog open={creating} onOpenChange={(o) => { setCreating(o); if (!o && !ref) onCancel?.() }} types={creatable}
        onCreated={(newId) => { choose(newId); qc.invalidateQueries({ queryKey: ['docs', f.pid, f.ds] }) }} />
    </div>
  )
}

function CreateReferencedDialog({ open, onOpenChange, types, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; types: TypeDef[]; onCreated: (id: string) => void }) {
  const f = useForm()
  const project = useOptionalProject()
  const [typeName, setTypeName] = useState(types[0]?.name ?? '')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const t = types.find((x) => x.name === typeName) ?? types[0]
  const titleField = t ? (previewExprs(t).title.match(/^separe::locale\((\w+)/)?.[1] ?? (/^\w+$/.test(previewExprs(t).title) ? previewExprs(t).title : undefined)) : undefined
  const fieldDef = t?.fields.find((x) => x.name === titleField)
  const submit = async () => {
    if (!t) return
    setBusy(true)
    try {
      const attributes = fieldDef && title ? { [fieldDef.name]: fieldDef.localized ? { [f.defaultLocale]: title } : title } : undefined
      const newId = await createDocument({ papi: f.papi, ds: f.ds, startValues: project?.startValues ?? (() => ({})) }, t.name, attributes)
      toast.success(`${t.title ?? t.name} created as a draft`, { description: 'Publish it before publishing this document.' })
      onCreated(newId)
      onOpenChange(false); setTitle('')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Create {t?.title ?? 'document'}</DialogTitle><DialogDescription>Creates a draft and links it here. You can fill in the rest later.</DialogDescription></DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit() }}>
          {types.length > 1 && (
            <div className="space-y-2"><Label>Type</Label>
              <Select value={typeName} onValueChange={setTypeName}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{types.map((x) => <SelectItem key={x.name} value={x.name}>{x.title ?? x.name}{isPrivate(x) && <PrivateIcon inline />}</SelectItem>)}</SelectContent></Select>
            </div>
          )}
          {fieldDef && <div className="space-y-2"><Label htmlFor="ref-new-title">{fieldDef.title ?? fieldDef.name}</Label><Input id="ref-new-title" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} /></div>}
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy}>{busy && <Loader2 className="animate-spin" />}Create and link</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * 0.54 (TES-443): references as a property (a reference, or an array of only references with `multiple`): chips that
 * open the documents, and a searchable picker (a popover; a bottom sheet on phones) that toggles them.
 */
export function CompactReferences({ field, value, onChange, id, readOnly, autoFocus, multiple }: WidgetProps & { multiple?: boolean }) {
  const f = useForm()
  const [open, setOpen] = useState(!!autoFocus && !readOnly)
  const types = refTargets(field, f.schema)
  const items: any[] = multiple ? (Array.isArray(value) ? value : []) : value?._ref ? [value] : []
  const ids = items.map((r) => r?._ref).filter(Boolean) as string[]
  const { docs, loading } = useRefDocs(ids, types, f.locale)
  const member = multiple ? (field.of ?? []).find((m: any) => m.type === 'reference') : field
  // The same options (and cache) as the form's reference picker.
  const opts = useRefOptions(types, member?.options, open)
  const own = baseId(String(f.doc?._id ?? ''))
  const title = fieldTitle(field)
  const ref = (bid: string) => ({ _type: 'reference', _ref: bid, ...(member?.weak ? { _weak: true } : {}) })
  const pick = (docId: string) => {
    const bid = baseId(docId)
    if (!multiple) { onChange(ids[0] === bid ? undefined : ref(bid)); setOpen(false); return }
    const next = ids.includes(bid) ? items.filter((r) => r._ref !== bid) : [...items, { _key: newKey(), ...ref(bid) }]
    onChange(next.length ? next : undefined)
  }
  const drop = (bid: string) => {
    const next = items.filter((r) => r._ref !== bid)
    onChange(multiple && next.length ? next : undefined)
  }
  const chips = ids.map((rid, i) => (
    <RefChip key={`${rid}-${i}`} id={rid} doc={docs.get(rid)} loading={loading}>
      {!readOnly && <button type="button" aria-label={`Remove ${docs.get(rid)?.title ?? rid}`} onClick={() => drop(rid)} className="-mr-1 rounded-sm p-0.5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground"><X className="size-3" /></button>}
    </RefChip>
  ))
  if (readOnly) return <div id={id} className="flex min-h-8 flex-wrap items-center gap-1 px-2">{chips.length ? chips : <EmptyText />}</div>
  return (
    <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-1 pl-1">
      {chips}
      <Picker open={open} onOpenChange={setOpen} title={title} className="w-80" trigger={
        <PickerButton id={id} aria-label={ids.length ? (multiple ? `Add to ${title}` : `Change ${title}`) : `Choose ${title}`} className={ids.length ? 'w-auto px-1.5 text-muted-foreground' : '-ml-1'}>
          {ids.length ? (multiple ? <Plus className="size-4" /> : <span className="text-xs">Change</span>) : <EmptyText />}
        </PickerButton>
      }>
        <Command loop>
          <CommandInput placeholder={`Search ${types.map((t) => (t.title ?? t.name).toLowerCase()).join(' or ') || 'documents'}…`} value={opts.text} onValueChange={opts.setText} />
          <CommandList>
            {opts.loading ? <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div>
              : opts.error ? <ErrorState size="compact" framed={false} className="p-3" title="Could not load the documents" error={opts.error} onRetry={opts.retry} />
              : <CommandEmpty>{opts.searching ? <Loader2 className="mx-auto size-4 animate-spin text-muted-foreground" aria-label="Searching" /> : 'No matching documents.'}</CommandEmpty>}
            <CommandGroup>
              {opts.rows.filter((d) => baseId(d._id) !== own).map((d) => {
                const t = types.find((x) => x.name === d._type)
                return (
                  <CommandItem key={d._id} value={`${display(d.title, f.locale)} ${d._id}`} data-checked={ids.includes(baseId(d._id))} onSelect={() => pick(d._id)} className="gap-2.5">
                    <Preview media={d.media} type={t} pid={f.pid} ds={f.ds} />
                    <span className="min-w-0 flex-1 truncate">{display(d.title, f.locale) || d._id}</span>
                    {isDraftId(d._originalId ?? '') && <span className="text-xs text-muted-foreground">draft</span>}
                  </CommandItem>
                )
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </Picker>
    </div>
  )
}
