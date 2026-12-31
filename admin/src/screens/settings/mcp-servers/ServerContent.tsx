// TES-1012: the content of an MCP server: the document types it shows, each with what may be done with it, an optional
// condition (the condition fields of the write limits, components/access/WriteScopeEditor) and its private documents;
// then drafts, private fields, files and the dataset. The numbers and titles come from the server's preview.
import { useId, useState } from 'react'
import { Check, Lock, Plus, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { typeLabel } from '@/lib/schema'
import { addedType, allPrivate, isForm, mayBePrivate, serverTypes, type ServerMedia, type ServerPreview, type ServerType } from '@/lib/mcp-servers'
import type { TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RadioGroup } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { ConditionEditor } from '@/components/access/WriteScopeEditor'
import { OptionCard } from '@/components/access/TokenParts'
import { FieldNote, type SectionProps } from './shared'

const MEDIA: { value: ServerMedia; label: string }[] = [
  { value: 'used', label: 'Files used in the documents it shows' }, { value: 'library', label: 'The whole media library' }, { value: 'none', label: 'No files' },
]

export function ServerContent({ d, set, err, id, disabled, preview, counting, failed, onUnfinished }: SectionProps & {
  preview?: ServerPreview; counting: boolean; failed?: { error: unknown; retry: () => void }; /** A condition that is not complete yet: it must never save as "every document". */ onUnfinished: (type: string, on: boolean) => void
}) {
  const p = useProject()
  const types = serverTypes(p.schema).filter((t) => p.canReadType(t.name) || d.types[t.name])
  const names = Object.keys(d.types).sort((a, b) => typeLabel(p.schema, a).localeCompare(typeLabel(p.schema, b)))
  const setType = (name: string, patch: Partial<ServerType>) => set({ types: { ...d.types, [name]: { ...d.types[name], ...patch } } })
  const drop = (name: string) => { const { [name]: _gone, ...rest } = d.types; onUnfinished(name, false); set({ types: rest }) }
  const add = (t: TypeDef) => set({ types: { ...d.types, [t.name]: addedType(t) } })
  return (
    <SectionCard title="Content" description="What the server shows. For whoever connects, nothing else exists." data-testid="mcp-server-content">
      <div className="grid gap-6">
        <div id={id('types')} tabIndex={-1} className="space-y-3 outline-none">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Document types</h3>
            {!disabled && names.length > 0 && <AddTypes types={types} chosen={d.types} onAdd={add} onDrop={drop} />}
          </div>
          {names.length > 0 ? (
            <ul className="divide-y rounded-lg border" aria-label="Document types it shows" data-testid="mcp-server-types">
              {names.map((name) => (
                <TypeRow key={name} id={id(`types.${name}`)} name={name} def={types.find((t) => t.name === name)} value={d.types[name]} writes={d.access !== 'read'} privateFields={d.privateFields} disabled={disabled}
                  errors={['', '.filter', '.private', '.write'].map((x) => err(`types.${name}${x}`)).filter((x): x is string => !!x)}
                  counted={preview?.types.find((t) => t.type === name)} counting={counting} onChange={(patch) => setType(name, patch)} onUnfinished={(on) => onUnfinished(name, on)} onRemove={() => drop(name)} />
              ))}
            </ul>
          ) : (
            <EmptyState size="compact" variant="card" title="Nothing chosen yet" action={!disabled && <AddTypes types={types} chosen={d.types} onAdd={add} onDrop={drop} />}>Add the kinds of documents this server is about.</EmptyState>
          )}
          <FieldNote error={err('types')} />
          {failed && <ErrorState size="compact" title="Could not count the documents" error={failed.error} onRetry={failed.retry} />}
        </div>

        {d.access === 'read' ? (
          <fieldset className="space-y-2" disabled={disabled}>
            <legend className="mb-2 text-sm font-medium">Drafts</legend>
            <RadioGroup value={d.perspective} onValueChange={(v) => set({ perspective: v as 'published' | 'drafts' })} disabled={disabled} className="gap-2 sm:grid-cols-2" aria-label="Drafts">
              <OptionCard value="published" id={id('published')} title="Published content only" use="It never sees a draft or a change that is not published." />
              <OptionCard value="drafts" id={id('drafts')} title="Drafts too" use="It sees documents as your team sees them now." />
            </RadioGroup>
          </fieldset>
        ) : <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">Drafts:</span> a server that writes also sees drafts.</p>}

        <div className="grid gap-1.5">
          <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
            <Label htmlFor={id('privateFields')} className="flex-col items-start gap-0.5"><span>Private fields and form submissions</span><span className="font-normal text-muted-foreground">Internal notes, contacts and what visitors sent. Off: whoever connects never sees them.</span></Label>
            <Switch id={id('privateFields')} checked={d.privateFields} disabled={disabled} onCheckedChange={(v) => set({ privateFields: v })} aria-invalid={!!err('privateFields') || undefined} data-testid="mcp-server-private-fields" />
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
                  {allPrivate(t) && <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><Lock className="size-3" aria-hidden />{isForm(t) ? 'Form' : 'Private'}</span>}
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

function TypeRow({ id, name, def, value, writes, privateFields, errors, counted, counting, disabled, onChange, onUnfinished, onRemove }: {
  id: string; name: string; def?: TypeDef; value: ServerType; writes: boolean; privateFields: boolean; errors: string[]; counted?: ServerPreview['types'][number]; counting: boolean; disabled: boolean
  onChange: (patch: Partial<ServerType>) => void; onUnfinished: (on: boolean) => void; onRemove: () => void
}) {
  const p = useProject()
  const uid = useId()
  const [some, setSome] = useState(value.filter !== null)
  const title = def?.title ?? name
  const pickSome = (on: boolean) => { setSome(on); onChange({ filter: null }); onUnfinished(on) }
  return (
    <li id={id} tabIndex={-1} className="space-y-3 px-3 py-3 outline-none sm:px-4" data-testid="mcp-server-type" data-type={name}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="flex items-center gap-1.5 text-sm font-medium [overflow-wrap:anywhere]">{def && mayBePrivate(def) && <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-label="Can hold private documents" />}{title}</p>
          {def && (some && value.filter === null ? <p className="text-xs text-muted-foreground">Say below which ones.</p> : counted
            ? <p className={cn('text-xs text-muted-foreground transition-opacity', counting && 'opacity-60')} aria-live="polite" data-testid="mcp-server-count">
                Shows <span className="font-medium text-foreground tabular-nums">{counted.documents.toLocaleString()} of {counted.of.toLocaleString()}</span> {counted.of === 1 ? 'document' : 'documents'}{counted.samples.length > 0 ? `, for example ${counted.samples.slice(0, 2).map((x) => `“${x.title}”`).join(' and ')}` : some && counted.of > 0 ? '. No document matches now' : ''}.
              </p>
            : counting && !errors.length && <Skeleton className="h-4 w-56" />)}
        </div>
        {def && writes && (
          <Select value={value.write ? 'write' : 'read'} onValueChange={(v) => onChange({ write: v === 'write' })} disabled={disabled}>
            <SelectTrigger size="sm" className="w-40 shrink-0" aria-label={`${title}: what it may do`} data-testid="mcp-server-type-access"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="read">Read</SelectItem><SelectItem value="write">Read and change</SelectItem></SelectContent>
          </Select>
        )}
        {!disabled && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${title}`} title="Remove" onClick={onRemove}><X /></Button>}
      </div>
      {def && (
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={some} disabled={disabled} onCheckedChange={(v) => pickSome(v === true)} aria-controls={`${uid}-only`} data-testid="mcp-server-type-some" />Only some documents</label>
          {(mayBePrivate(def) || value.private) && <label className="flex items-center gap-2 text-sm"><Checkbox checked={value.private} disabled={disabled} onCheckedChange={(v) => onChange({ private: v === true })} data-testid="mcp-server-type-private" />Private documents too</label>}
        </div>
      )}
      {def && some && (
        <fieldset id={`${uid}-only`} disabled={disabled} className="min-w-0 rounded-lg border bg-muted/30 p-3">
          <legend className="sr-only">Which documents of {title}</legend>
          <ConditionEditor type={def} filter={value.filter} sites={p.sites} keep={(f) => privateFields || f.visibility !== 'private'} onChange={(filter) => { onChange({ filter }); onUnfinished(filter === null) }} />
        </fieldset>
      )}
      {errors.map((e) => <FieldNote key={e} error={e} />)}
    </li>
  )
}
