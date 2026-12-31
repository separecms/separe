// TES-1012: the content of an MCP server: the document types it shows, one row each that says what it shows in words and
// opens for the rest (a condition with the fields of the write limits, components/access/WriteScopeEditor; private
// documents; sample titles), then drafts, private fields, files and the dataset. The numbers and titles come from the
// server's preview.
import { useId, useState } from 'react'
import { Check, ChevronRight, Plus, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { typeLabel } from '@/lib/schema'
import { addedType, allPrivate, isForm, mayBePrivate, serverTypes, type ServerDefinition, type ServerMedia, type ServerPreview, type ServerType } from '@/lib/mcp-servers'
import type { TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RadioGroup } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { EmptyState, ErrorState, NoMatches, SectionCard } from '@/components/app/common'
import { useDocumentTitle } from '@/components/app/DocumentPicker'
import { PrivateIcon } from '@/components/app/Private'
import { ConditionEditor, conditionParts } from '@/components/access/WriteScopeEditor'
import { OptionCard } from '@/components/access/TokenParts'
import { FieldNote, type SectionProps } from './shared'

const MEDIA: { value: ServerMedia; label: string }[] = [
  { value: 'used', label: 'Files used in the documents it shows' }, { value: 'library', label: 'The whole media library' }, { value: 'none', label: 'No files' },
]
/** From this many types on, a filter and a sum help. */
const MANY = 8

export function ServerContent({ d, set, err, id, disabled, preview, counting, failed, onUnfinished }: SectionProps & {
  preview?: ServerPreview & { /** The definition that was counted: another one may be on the screen by now. */ asked: ServerDefinition }; counting: boolean; failed?: { error: unknown; retry: () => void }; /** A condition that is not complete yet: it must never save as "every document". */ onUnfinished: (type: string, on: boolean) => void
}) {
  const p = useProject()
  const [text, setText] = useState('')
  const types = serverTypes(p.schema).filter((t) => p.canReadType(t.name) || d.types[t.name])
  const label = (name: string) => typeLabel(p.schema, name)
  const names = Object.keys(d.types).sort((a, b) => label(a).localeCompare(label(b)))
  const many = names.length > MANY, q = many ? text.trim().toLowerCase() : ''
  const errorsOf = (name: string) => ['', '.filter', '.private', '.write'].map((x) => err(`types.${name}${x}`)).filter((x): x is string => !!x)
  const hits = names.filter((n) => !q || `${label(n)} ${n}`.toLowerCase().includes(q) || errorsOf(n).length > 0)
  /** The count of a type, when it is the count of what the row says now. */
  const countOf = (name: string) => {
    const a = preview?.asked, was = a?.types[name], now = d.types[name]
    const same = a && was && was.filter === now.filter && was.private === now.private && a.dataset === d.dataset && a.privateFields === d.privateFields && a.perspective === (d.access === 'read' ? d.perspective : 'drafts')
    return same ? preview!.types.find((t) => t.type === name) : undefined
  }
  const total = preview?.types.reduce((n, t) => n + t.documents, 0)
  const setType = (name: string, patch: Partial<ServerType>) => set({ types: { ...d.types, [name]: { ...d.types[name], ...patch } } })
  const drop = (name: string) => { const { [name]: _gone, ...rest } = d.types; onUnfinished(name, false); set({ types: rest }) }
  const add = (t: TypeDef) => set({ types: { ...d.types, [t.name]: addedType(t) } })
  const addButton = !disabled && <AddTypes types={types} chosen={d.types} onAdd={add} onDrop={drop} />
  return (
    <>
      <SectionCard title="Document types" description="What the server shows. For whoever connects, nothing else exists." actions={names.length > 0 && addButton} bodyClassName="p-0 sm:p-0" data-testid="mcp-server-content">
        <div id={id('types')} tabIndex={-1} className="outline-none">
          {many && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5 sm:px-5">
              <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Find a type" aria-label="Find a type" className="h-8 w-56" onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }} data-testid="mcp-server-type-filter" />
              <p className="text-sm text-muted-foreground tabular-nums" data-testid="mcp-server-type-sum">{names.length} types{total !== undefined && `, ${total.toLocaleString()} ${total === 1 ? 'document' : 'documents'}`}</p>
            </div>
          )}
          {!names.length ? <div className="p-4 sm:p-5"><EmptyState size="compact" title="Nothing chosen yet" action={addButton}>Add the kinds of documents this server is about.</EmptyState></div>
            : (
              <ul className="divide-y" aria-label="Document types it shows" data-testid="mcp-server-types">
                {names.map((name) => (
                  <TypeRow key={name} id={id(`types.${name}`)} name={name} hidden={!hits.includes(name)} def={types.find((t) => t.name === name)} value={d.types[name]} writes={d.access !== 'read'} privateFields={d.privateFields} dataset={d.dataset} disabled={disabled}
                    errors={errorsOf(name)} counted={countOf(name)} counting={counting} onChange={(patch) => setType(name, patch)} onUnfinished={(on) => onUnfinished(name, on)} onRemove={() => drop(name)} />
                ))}
              </ul>
            )}
          {names.length > 0 && !hits.length && <NoMatches size="compact" query={text} onClear={() => setText('')} />}
          {err('types') && <div className="px-4 pb-4 sm:px-5"><FieldNote error={err('types')} /></div>}
          {failed && <div className="border-t p-4 sm:px-5"><ErrorState size="compact" title="Could not count the documents" error={failed.error} onRetry={failed.retry} /></div>}
        </div>
      </SectionCard>

      <SectionCard title="Drafts, private fields and files">
        <div className="grid gap-6">
          <fieldset className="space-y-2" disabled={disabled}>
            <legend className="mb-2 text-sm font-medium">Drafts</legend>
            {d.access === 'read' ? (
              <RadioGroup value={d.perspective} onValueChange={(v) => set({ perspective: v as 'published' | 'drafts' })} disabled={disabled} className="gap-2 sm:grid-cols-2" aria-label="Drafts">
                <OptionCard value="published" id={id('published')} title="Published content only" use="It never sees a draft or a change that is not published." />
                <OptionCard value="drafts" id={id('drafts')} title="Drafts too" use="It sees documents as your team sees them now." />
              </RadioGroup>
            ) : <p className="text-sm text-muted-foreground">It sees drafts, because it writes them.</p>}
          </fieldset>

          <div className="grid gap-1.5">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1">
                <Label htmlFor={id('privateFields')}>Private fields and form submissions</Label>
                <p id={`${id('privateFields')}-hint`} className="text-sm text-muted-foreground">Internal notes, contacts and what visitors sent. Off: whoever connects never sees them.</p>
              </div>
              <Switch id={id('privateFields')} checked={d.privateFields} disabled={disabled} onCheckedChange={(v) => set({ privateFields: v })} aria-describedby={`${id('privateFields')}-hint`} aria-invalid={!!err('privateFields') || undefined} data-testid="mcp-server-private-fields" />
            </div>
            <FieldNote error={err('privateFields')} />
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <Label htmlFor={id('media')}>Images and files</Label>
              <Select value={d.media} onValueChange={(v) => set({ media: v as ServerMedia })} disabled={disabled}>
                <SelectTrigger id={id('media')} className="w-full" data-testid="mcp-server-media"><SelectValue /></SelectTrigger>
                <SelectContent>{MEDIA.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}</SelectContent>
              </Select>
              <FieldNote hint="Private files are never shown." />
            </div>
            {(p.datasets.length > 1 || err('dataset')) && (
              <div className="grid content-start gap-1.5">
                <Label htmlFor={id('dataset')}>Dataset</Label>
                <Select value={d.dataset} onValueChange={(v) => set({ dataset: v })} disabled={disabled}>
                  <SelectTrigger id={id('dataset')} className="w-full" data-testid="mcp-server-dataset"><SelectValue placeholder={d.dataset} /></SelectTrigger>
                  <SelectContent>{p.datasets.map((x) => <SelectItem key={x.name} value={x.name}>{x.name}</SelectItem>)}</SelectContent>
                </Select>
                <FieldNote error={err('dataset')} hint="The set of content it works with." />
              </div>
            )}
          </div>
        </div>
      </SectionCard>
    </>
  )
}

/** The project's document types with a search; a tick adds one, another tick takes it away. */
function AddTypes({ types, chosen, onAdd, onDrop }: { types: TypeDef[]; chosen: Record<string, ServerType>; onAdd: (t: TypeDef) => void; onDrop: (name: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button type="button" variant="outline" size="sm" data-testid="mcp-server-add-type"><Plus />Add document types</Button></PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <Command>
          <CommandInput placeholder="Search document types" />
          <CommandList className="max-h-72">
            <CommandEmpty>No document type matches.</CommandEmpty>
            <CommandGroup>{types.map((t) => {
              const on = !!chosen[t.name]
              return (
                <CommandItem key={t.name} value={`${t.title ?? ''} ${t.name}`} onSelect={() => (on ? onDrop(t.name) : onAdd(t))} data-type={t.name}>
                  <Check className={cn('size-4', on ? 'opacity-100' : 'opacity-0')} />
                  <span className="min-w-0 flex-1 truncate">{t.title ?? t.name}</span>
                  {allPrivate(t) && <span className="shrink-0 text-xs text-muted-foreground">{isForm(t) ? 'Form' : 'Private'}</span>}
                  {on && <span className="sr-only">chosen</span>}
                </CommandItem>
              )
            })}</CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

function TypeRow({ id, name, def, value, hidden, writes, privateFields, dataset, errors, counted, counting, disabled, onChange, onUnfinished, onRemove }: {
  id: string; name: string; def?: TypeDef; value: ServerType; hidden: boolean; writes: boolean; privateFields: boolean; dataset: string; errors: string[]; counted?: ServerPreview['types'][number]; counting: boolean; disabled: boolean
  onChange: (patch: Partial<ServerType>) => void; onUnfinished: (on: boolean) => void; onRemove: () => void
}) {
  const p = useProject()
  const uid = useId()
  const [some, setSome] = useState(value.filter !== null)
  const [wanted, setWanted] = useState(false)
  const open = wanted || errors.length > 0 // a row with something to fix opens by itself
  const title = def?.title ?? typeLabel(undefined, name)
  const pickSome = (on: boolean) => { setSome(on); onChange({ filter: null }); onUnfinished(on) }
  return (
    <li hidden={hidden} data-testid="mcp-server-type" data-type={name} data-open={open || undefined}>
      <div className="flex min-h-11 items-center gap-2 pr-3 transition-colors hover:bg-accent/40 sm:pr-4">
        <button type="button" id={id} aria-expanded={open} aria-controls={`${uid}-more`} onClick={() => setWanted(!open)}
          className="group flex min-h-11 min-w-0 flex-1 items-center gap-2.5 py-2 pl-4 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset sm:pl-5">
          <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
          <span className="flex w-40 shrink-0 items-center gap-1.5 text-sm font-medium"><span className="truncate" title={title}>{title}</span>{def && allPrivate(def) && <PrivateIcon inline />}</span>
          <span className={cn('min-w-0 flex-1 truncate text-sm transition-opacity', errors.length ? 'text-destructive' : 'text-muted-foreground', counting && 'opacity-60')} data-testid="mcp-server-count">
            {!def ? 'Not in the project any more' : some && value.filter === null ? 'Some documents: say which ones' : counted ? <Shows def={def} value={value} counted={counted} dataset={dataset} /> : errors.length ? 'Needs a fix' : counting && <Skeleton className="h-4 w-40" />}
          </span>
        </button>
        {def && writes && (
          <Select value={value.write ? 'write' : 'read'} onValueChange={(v) => onChange({ write: v === 'write' })} disabled={disabled}>
            <SelectTrigger size="sm" className="w-40 shrink-0" aria-label={`${title}: what it may do`} data-testid="mcp-server-type-access"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="read">Read</SelectItem><SelectItem value="write">Read and change</SelectItem></SelectContent>
          </Select>
        )}
        {!disabled && <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground" aria-label={`Remove ${title}`} title="Remove" onClick={onRemove}><X /></Button>}
      </div>
      {/* It stays mounted, so a condition that is half done survives a fold. */}
      <div id={`${uid}-more`} hidden={!open} className="space-y-3 pt-1.5 pr-4 pb-4 pl-10.5 sm:pr-5 sm:pl-11.5">
        {errors.map((e) => <FieldNote key={e} error={e} />)}
        {def && counted && counted.samples.length > 0 && <p className="text-sm text-muted-foreground" data-testid="mcp-server-samples">For example {counted.samples.map((x) => `“${x.title}”`).join(', ')}.</p>}
        {def && (
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={some} disabled={disabled} onCheckedChange={(v) => pickSome(v === true)} data-testid="mcp-server-type-some" />Only some documents</label>
            {(mayBePrivate(def) || value.private) && <label className="flex items-center gap-2 text-sm"><Checkbox checked={value.private} disabled={disabled} onCheckedChange={(v) => onChange({ private: v === true })} data-testid="mcp-server-type-private" />Private documents too</label>}
          </div>
        )}
        {def && some && (
          <fieldset disabled={disabled} className="min-w-0 rounded-lg border bg-muted/30 p-3">
            <legend className="sr-only">Which documents of {title}</legend>
            <ConditionEditor type={def} filter={value.filter} sites={p.sites} keep={(f) => privateFields || f.visibility !== 'private'} onChange={(filter) => { onChange({ filter }); onUnfinished(filter === null) }} />
          </fieldset>
        )}
      </div>
    </li>
  )
}

/** What a type shows, in a few words: "All 10 documents", "3 of 13: Primary category is Development". */
function Shows({ def, value, counted: { documents: n, of }, dataset }: { def: TypeDef; value: ServerType; counted: ServerPreview['types'][number]; dataset: string }) {
  const p = useProject()
  const c = value.filter === null ? null : conditionParts(def, value.filter, p.sites)
  const found = useDocumentTitle({ dataset, types: p.schema.types.filter((t) => c?.document?.types.includes(t.name) && p.canReadType(t.name)), id: c?.document?.id ?? '' })
  if (value.filter !== null) {
    const words = !c ? 'your own filter' : `${c.field} is ${c.document ? found ?? (found === null ? 'a document that is gone' : '…') : c.value}`
    return <>{n.toLocaleString()} of {of.toLocaleString()}: {words}</>
  }
  if (!of) return <>No documents yet</>
  if (n < of) return <>{n.toLocaleString()} of {of.toLocaleString()}, {mayBePrivate(def) && !value.private ? 'private' : 'restricted'} ones left out</>
  return <>{of === 1 ? 'The only document' : of === 2 ? 'Both documents' : `All ${of.toLocaleString()} documents`}</>
}
