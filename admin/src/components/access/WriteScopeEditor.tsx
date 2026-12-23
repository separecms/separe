// TES-583: the editor of a write limit `{ filter, fields }` for custom roles and project tokens: which documents, and
// which fields, may be changed. The usual conditions are picked in plain words and written as a filter; anything else
// is a filter by hand. The server says what the limit means and how many documents it matches (POST …/roles/check).
import { useId, useMemo, useState, type ReactNode } from 'react'
import { useQuery, keepPreviousData } from '@tanstack/react-query'
import { Check, ChevronsUpDown, Lock, Plus, X } from 'lucide-react'
import { useOptionalProject, type ProjectCtxValue } from '@/lib/project'
import { documentTypes, fieldTitle } from '@/lib/schema'
import { ApiError } from '@/lib/api'
import { permissionLabel } from '@/lib/identity'
import { useDebounced } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import type { FieldDef, TypeDef, TypeScope, WriteScope, WriteScopeCheck } from '@/lib/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { DocumentPicker } from '@/components/app/DocumentPicker'
import { Notice } from '@/components/app/Notice'
import { ErrorState } from '@/components/app/StateScreen'

/** Permissions that cannot go with a limit (WRITE_SCOPE_EXCLUDES in src/auth/write-scope.ts). */
const EXCLUDED = ['admin', 'schema:write', 'automations:write', 'content:create']

/** What the form edits: the limit, and why it cannot be saved yet (nothing picked: that must never save as "no limit"). */
export interface WriteLimit { scope: WriteScope | null; problem: string | null }
export const NO_LIMIT: WriteLimit = { scope: null, problem: null }
export const limitOf = (s: WriteScope | null | undefined): WriteLimit => (s?.unreadable
  ? { scope: null, problem: 'The saved limit cannot be read. Choose the documents and fields again, or no limit.' } : { scope: s ?? null, problem: null })
/** A limit in words without a project (an organization role): the filter and the field names as they are written. */
export const plainLimit = (s: WriteScope | null | undefined): string | undefined => (!s ? undefined : s.unreadable ? 'nothing: the limit cannot be read'
  : [s.filter && `documents where ${s.filter}`, s.fields && `only the field${s.fields.length === 1 ? '' : 's'} ${s.fields.join(', ')}`].filter(Boolean).join(', '))
export const limitConflicts = (permissions: string[]): string[] => EXCLUDED.filter((p) => permissions.includes(p))
/** Why a role or a token with this limit cannot be saved; null when it can. */
export const limitProblem = (l: WriteLimit, permissions: string[]): string | null =>
  l.problem ?? (l.scope && limitConflicts(permissions).length ? `A limit cannot go together with ${conflictNames(permissions)}` : null)
const conflictNames = (permissions: string[]) => limitConflicts(permissions).map((p) => `“${permissionLabel(p)}”`).join(' and ')

// ---------------------------------------------------------------- the conditions in plain words
type Kind = 'value' | 'person' | 'site' | 'filter'
interface Condition { kind: Kind; field: string; value: string; filter: string }
const EMPTY: Condition = { kind: 'value', field: '', value: '', filter: '' }
type Shape = 'reference' | 'boolean' | 'number' | 'text'
interface FieldChoice { name: string; title: string; types: string[]; field: FieldDef; shape: Shape }

const shapeOf = (f: FieldDef): Shape | null => (f.localized ? null : f.type === 'reference' ? 'reference' : f.type === 'boolean' ? 'boolean' : f.type === 'number' ? 'number'
  : ['string', 'slug', 'country', 'date'].includes(f.type) ? 'text' : null)

/** The fields of the project's document types by name: one entry for a name several types use. */
function fieldChoices(types: TypeDef[], keep: (f: FieldDef) => boolean): FieldChoice[] {
  const out = new Map<string, FieldChoice>()
  for (const t of types) for (const f of t.fields) {
    if (!keep(f)) continue
    const at = out.get(f.name)
    if (at) at.types.push(t.title ?? t.name)
    else out.set(f.name, { name: f.name, title: fieldTitle(f), types: [t.title ?? t.name], field: f, shape: shapeOf(f) ?? 'text' })
  }
  return [...out.values()].sort((a, b) => a.title.localeCompare(b.title))
}

const siteFilter = (site: string) => `_sites[0] == ${JSON.stringify(site)} && count(_sites) == 1`
/** The filter a condition stands for; null while something is not picked. */
function toFilter(c: Condition, choice: FieldChoice | undefined): string | null {
  if (c.kind === 'filter') return c.filter.trim() || null
  if (c.kind === 'site') return c.value ? siteFilter(c.value) : null
  if (!/^[A-Za-z]\w*$/.test(c.field)) return null
  if (c.kind === 'person') return choice?.field.multiple ? `identity() in ${c.field}[].id` : `${c.field}.id == identity()`
  if (!c.value.trim()) return null
  if (choice?.shape === 'reference') return `${c.field}._ref == ${JSON.stringify(c.value)}`
  if (choice?.shape === 'boolean') return `${c.field} == ${c.value === 'true'}`
  if (choice?.shape === 'number') return Number.isFinite(Number(c.value)) ? `${c.field} == ${Number(c.value)}` : null
  return `${choice?.field.type === 'slug' ? `${c.field}.current` : c.field} == ${JSON.stringify(c.value.trim())}`
}

/** A stored filter as one of the plain conditions; anything else stays a filter by hand. */
function fromFilter(filter: string, choices: FieldChoice[] | null): Condition {
  const by = { ...EMPTY, kind: 'filter' as const, filter }
  const text = (raw: string): string | null => { try { const v = JSON.parse(raw); return typeof v === 'string' ? v : null } catch { return null } }
  const candidates: Condition[] = []
  let m = /^_sites\[0\] == (".*") && count\(_sites\) == 1$/.exec(filter)
  if (m) { const v = text(m[1]); if (v) candidates.push({ ...EMPTY, kind: 'site', value: v }) }
  m = /^(?:identity\(\) in (\w+)\[\]\.id|(\w+)\.id == identity\(\))$/.exec(filter)
  if (m) candidates.push({ ...EMPTY, kind: 'person', field: m[1] ?? m[2] })
  m = /^(\w+)(?:\._ref|\.current)? == (".*"|true|false|-?[\d.]+)$/.exec(filter)
  if (m) candidates.push({ ...EMPTY, kind: 'value', field: m[1], value: text(m[2]) ?? m[2] })
  // Only when it is written back as the same filter: a form that shows something else would change the limit on saving.
  return candidates.find((c) => toFilter(c, choices?.find((x) => x.name === c.field)) === filter) ?? by
}

const EXAMPLES: { label: string; filter: string }[] = [
  { label: 'One of two offices', filter: 'office._ref in ["office-north", "office-south"]' },
  { label: 'One type only', filter: '_type == "article" && section == "news"' },
  { label: 'Own documents', filter: 'owner.id == identity()' },
]

// ---------------------------------------------------------------- the editor
interface Props {
  value: WriteLimit
  onChange: (v: WriteLimit) => void
  /** What the role or token may do: some permissions cannot go with a limit. */
  permissions: string[]
  /** Its document types: the count leaves out types it cannot write. */
  types?: TypeScope
  /** `role`: people; `token`: a program. */
  subject: 'role' | 'token'
  /** An organization role has no one schema: fields are named by hand and nothing is counted. */
  organization?: boolean
  idPrefix: string
}

export function WriteScopeEditor(props: Props) {
  const p = useOptionalProject()
  return <LimitFields {...props} project={props.organization ? null : p} />
}

function LimitFields({ value, onChange, permissions, types, subject, idPrefix, project }: Props & { project: ProjectCtxValue | null }) {
  const defs = useMemo(() => (project ? documentTypes(project.schema).filter((t) => !t.name.startsWith('separe.') && (!types?.write || types.write.includes(t.name)) && (!types?.read || types.read.includes(t.name) || types.read.includes('*'))) : null), [project, types])
  const choices = useMemo(() => (defs ? { value: fieldChoices(defs, (f) => shapeOf(f) !== null), person: fieldChoices(defs, (f) => f.type === 'user'), all: fieldChoices(defs, () => true) } : null), [defs])
  const [c, setC] = useState<Condition>(() => (value.scope?.filter ? fromFilter(value.scope.filter, choices ? [...choices.value, ...choices.person] : null) : EMPTY))
  const [someDocs, setSomeDocs] = useState(!!value.scope?.filter)
  const [fields, setFields] = useState<string[] | null>(value.scope?.fields ?? null)

  const emit = (docs: boolean, cond: Condition, list: string[] | null) => {
    const pool = cond.kind === 'person' ? choices?.person : choices?.value
    const filter = docs ? toFilter(cond, pool?.find((x) => x.name === cond.field)) : null
    onChange({ scope: filter === null && list === null ? null : { filter, fields: list },
      problem: docs && !filter ? 'Finish the condition for the documents, or choose “Every document”' : list && !list.length ? 'Pick at least one field, or choose “Every field”' : null })
  }
  const condition = (patch: Partial<Condition>) => { const next = { ...c, ...patch }; setC(next); emit(someDocs, next, fields) }
  const pickKind = (kind: Kind) => condition({ kind, field: '', value: '', filter: kind === 'filter' ? toFilter(c, choices?.value.find((x) => x.name === c.field)) ?? '' : '' })
  const pickFields = (list: string[] | null) => { setFields(list); emit(someDocs, c, list) }

  const conflict = value.scope || someDocs || fields ? conflictNames(permissions) : ''
  const holder = subject === 'role' ? 'people with this role' : 'the token'
  const sites = project?.sites ?? []
  const kinds: { kind: Kind; label: string }[] = [
    { kind: 'value', label: 'A field has a value' }, { kind: 'person', label: 'The person is named in a field' },
    ...(sites.length ? [{ kind: 'site' as const, label: 'They belong to one website' }] : []), { kind: 'filter', label: 'Custom filter' },
  ]
  return (
    <fieldset className="min-w-0 space-y-4" data-testid="write-limit">
      <legend className="text-sm font-medium">Limit on changes</legend>
      <p className="-mt-3 text-xs text-muted-foreground">Narrows which documents and fields {holder} can change. It hides nothing: {subject === 'role' ? 'they still read everything the role can read' : 'it still reads everything a token with this role can read'}.</p>
      {conflict && <Notice size="sm" tone="bad" data-testid="write-limit-conflict">A limit cannot go together with {conflict}: whoever has {limitConflicts(permissions).length > 1 ? 'these permissions' : 'this permission'} could get around it. Untick {limitConflicts(permissions).length > 1 ? 'them' : 'it'}, or remove the limit.</Notice>}

      <div className="space-y-3">
        <RadioGroup value={someDocs ? 'some' : 'all'} aria-label="Documents it can change" className="flex flex-wrap gap-x-4 gap-y-2"
          onValueChange={(m) => { setSomeDocs(m === 'some'); emit(m === 'some', c, fields) }}>
          <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="all" id={`${idPrefix}-docs-all`} />Every document</label>
          <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="some" id={`${idPrefix}-docs-some`} />Only some documents</label>
        </RadioGroup>
        {someDocs && (
          <div className="space-y-3 rounded-lg border p-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Labelled label="Which documents" className="sm:col-span-2">{(id) => (
                <Select value={c.kind} onValueChange={(v) => pickKind(v as Kind)}>
                  <SelectTrigger id={id} className="w-full" data-testid="write-limit-kind"><SelectValue /></SelectTrigger>
                  <SelectContent>{kinds.map((k) => <SelectItem key={k.kind} value={k.kind}>{k.label}</SelectItem>)}</SelectContent>
                </Select>)}
              </Labelled>
              {(c.kind === 'value' || c.kind === 'person') && <FieldSelect choices={c.kind === 'person' ? choices?.person : choices?.value} value={c.field} onChange={(field) => condition({ field, value: '' })} person={c.kind === 'person'} />}
              {c.kind === 'value' && <ValueInput choice={choices?.value.find((x) => x.name === c.field)} disabled={!c.field} value={c.value} onChange={(v) => condition({ value: v })} />}
              {c.kind === 'site' && <Labelled label="Website" className="sm:col-span-2">{(id) => (
                <Select value={c.value} onValueChange={(v) => condition({ value: v })}>
                  <SelectTrigger id={id} className="w-full"><SelectValue placeholder="Pick a website" /></SelectTrigger>
                  <SelectContent>{sites.map((s) => <SelectItem key={s.id} value={s.id}>{s.name || s.id}</SelectItem>)}</SelectContent>
                </Select>)}
              </Labelled>}
            </div>
            {c.kind === 'person' && <p className="text-xs text-muted-foreground">{subject === 'role' ? 'Each person changes only the documents that name them there.' : 'The person is whoever the token belongs to. A token of the project belongs to nobody, so it matches nothing.'}</p>}
            {c.kind === 'filter' && <FilterInput value={c.filter} onChange={(filter) => condition({ filter })} />}
          </div>
        )}
      </div>

      <div className="space-y-3">
        <RadioGroup value={fields ? 'some' : 'all'} aria-label="Fields it can change" className="flex flex-wrap gap-x-4 gap-y-2" onValueChange={(m) => pickFields(m === 'some' ? fields ?? [] : null)}>
          <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="all" id={`${idPrefix}-fields-all`} />Every field</label>
          <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="some" id={`${idPrefix}-fields-some`} />Only some fields</label>
        </RadioGroup>
        {fields && <>
          {choices ? <FieldList choices={choices.all} value={fields} onChange={pickFields} /> : <FieldNames value={fields} onChange={pickFields} />}
          <p className="text-xs text-muted-foreground">With a list of fields, {holder} cannot create, unpublish or delete documents. They publish a draft only when it changes nothing else.</p>
        </>}
      </div>

      {project && value.scope && !value.problem && <Meaning project={project} scope={value.scope} types={types} subject={subject} />}
    </fieldset>
  )
}

function Labelled({ label, className, children }: { label: string; className?: string; children: (id: string) => ReactNode }) {
  const id = useId()
  return <div className={className}><Label htmlFor={id} className="mb-1.5 text-xs font-normal text-muted-foreground">{label}</Label>{children(id)}</div>
}

function FieldSelect({ choices, value, onChange, person }: { choices: FieldChoice[] | undefined; value: string; onChange: (v: string) => void; person: boolean }) {
  const [open, setOpen] = useState(false)
  if (!choices) {
    return <Labelled label="Field name" className={person ? 'sm:col-span-2' : undefined}>{(id) => <Input id={id} value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder={person ? 'owner' : 'section'} className="font-mono text-sm" />}</Labelled>
  }
  if (!choices.length) return <p className="text-sm text-muted-foreground sm:col-span-2">{person ? 'No document type has a field for a person yet. Add a Person field, for example “Owner”, in Schema.' : 'No document type has a field that can be compared.'}</p>
  return (
    <Labelled label="Field" className={person ? 'sm:col-span-2' : undefined}>{(id) => (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} className="w-full min-w-0 justify-between font-normal" data-testid="write-limit-field" data-value={value}>
            <span className={cn('truncate', !value && 'text-muted-foreground')}>{choices.find((c) => c.name === value)?.title ?? (value || 'Pick a field')}</span><ChevronsUpDown className="opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))] p-0">
          <Command filter={(text, search) => (text.toLowerCase().includes(search.trim().toLowerCase()) ? 1 : 0)}>
            <CommandInput placeholder="Search fields" />
            <CommandList className="max-h-64">
              <CommandEmpty>No field matches.</CommandEmpty>
              <CommandGroup>{choices.map((c) => (
                <CommandItem key={c.name} value={`${c.title} ${c.name} ${c.types.join(' ')}`} onSelect={() => { if (c.name !== value) onChange(c.name); setOpen(false) }}>
                  <Check className={cn('size-3.5 shrink-0', c.name === value ? 'opacity-100' : 'opacity-0')} />
                  <span className="min-w-0"><span className="block truncate">{c.title}</span><span className="block truncate text-xs text-muted-foreground">{inTypes(c)}</span></span>
                </CommandItem>))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>)}
    </Labelled>
  )
}
const inTypes = (c: FieldChoice) => (c.types.length > 3 ? `${c.types.slice(0, 2).join(', ')} and ${c.types.length - 2} more` : c.types.join(', '))

function ValueInput({ choice, disabled, value, onChange }: { choice: FieldChoice | undefined; disabled: boolean; value: string; onChange: (v: string) => void }) {
  const options = (choice?.field.options?.list ?? []) as (string | { value: unknown; title?: string })[]
  if (choice?.shape === 'reference') {
    return <div><p className="mb-1.5 text-xs text-muted-foreground">Is</p><DocumentPicker label={`Value of ${choice.title}`} types={(choice.field.to ?? []).map((t) => t.type)} value={value} onChange={(v) => onChange(v)} className="w-full" /></div>
  }
  const list = choice?.shape === 'boolean' ? [{ value: 'true', title: 'Yes' }, { value: 'false', title: 'No' }] : options.map((o) => (typeof o === 'object' ? { value: String(o.value), title: o.title ?? String(o.value) } : { value: o, title: o }))
  return (
    <Labelled label="Is">{(id) => (list.length ? (
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id} className="w-full" data-testid="write-limit-value"><SelectValue placeholder="Pick a value" /></SelectTrigger>
        <SelectContent>{list.filter((o) => o.value).map((o) => <SelectItem key={o.value} value={o.value}>{o.title}</SelectItem>)}</SelectContent>
      </Select>
    ) : <Input id={id} value={value} disabled={disabled} type={choice?.shape === 'number' ? 'number' : 'text'} step="any" onChange={(e) => onChange(e.target.value)} placeholder={disabled ? (choice ? '' : 'Choose a field first') : ''} data-testid="write-limit-value" />)}
    </Labelled>
  )
}

function FilterInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const id = useId()
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">Filter</Label>
      <Textarea id={id} rows={3} maxLength={1000} spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} className="font-mono text-sm" placeholder={'office._ref == "office-north"'} data-testid="write-limit-filter" />
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><span>Start from:</span>
        {EXAMPLES.map((e) => <Button key={e.label} type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => onChange(e.filter)}>{e.label}</Button>)}
      </div>
      <p className="text-xs text-muted-foreground">A GROQ condition on the document's own fields. It cannot follow references to other documents.</p>
    </div>
  )
}

/** The fields of the schema, by name, with a search. */
function FieldList({ choices, value, onChange }: { choices: FieldChoice[]; value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState('')
  const q = text.trim().toLowerCase()
  const known = new Set(choices.map((c) => c.name))
  const [first] = useState(() => new Set(value)) // the saved fields stay on top while the form is open
  const rows = [...choices, ...value.filter((v) => !known.has(v)).map((name) => ({ name, title: name, types: ['not in the schema'] }))]
    .filter((c) => !q || `${c.title} ${c.name} ${c.types.join(' ')}`.toLowerCase().includes(q))
    .sort((a, b) => Number(first.has(b.name)) - Number(first.has(a.name)))
  return (
    <div className="space-y-2">
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Search fields…" aria-label="Search fields" className="h-8"
        onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }} />
      <div className="grid max-h-52 grid-cols-1 gap-x-4 gap-y-2 overflow-y-auto rounded-lg border p-3 [contain:inline-size] sm:grid-cols-2" role="group" aria-label="Fields it can change" data-testid="write-limit-fields">
        {rows.map((c) => (
          <label key={c.name} className="flex min-w-0 items-start gap-2 text-sm">
            <Checkbox className="mt-0.5" checked={value.includes(c.name)} onCheckedChange={(v) => onChange(v === true ? [...value, c.name] : value.filter((x) => x !== c.name))} data-field={c.name} />
            <span className="min-w-0"><span className="block truncate">{c.title}</span><span className="block truncate text-xs text-muted-foreground" title={c.types.join(', ')}>{c.types.join(', ')}</span></span>
          </label>
        ))}
        {!rows.length && <p className="text-sm text-muted-foreground sm:col-span-2">No field matches “{text.trim()}”.</p>}
      </div>
      <p className="text-xs text-muted-foreground" aria-live="polite">{value.length} selected</p>
    </div>
  )
}

/** Field names typed by hand (an organization role: its projects have their own schemas). */
function FieldNames({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState('')
  const name = text.trim()
  const bad = !!name && (!/^[A-Za-z]\w{0,63}$/.test(name) || value.includes(name))
  const add = () => { if (name && !bad) { onChange([...value, name]); setText('') } }
  return (
    <div className="space-y-2">
      <Labelled label="Add a field by name">{(id) => (
        <div className="flex gap-2">
          <Input id={id} value={text} onChange={(e) => setText(e.target.value)} placeholder="summary" className="h-8 font-mono text-sm" aria-invalid={bad || undefined} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} />
          <Button type="button" size="sm" variant="outline" onClick={add} disabled={!name || bad}><Plus />Add</Button>
        </div>)}
      </Labelled>
      {bad && <p className="text-xs text-destructive">{value.includes(name) ? 'Already in the list' : 'Letters, digits and _; it starts with a letter'}</p>}
      {value.length > 0 && <ul className="flex flex-wrap gap-1.5" aria-label="Fields it can change">{value.map((f) => (
        <li key={f}><Badge variant="secondary" className="gap-1 font-mono font-normal">{f}<button type="button" onClick={() => onChange(value.filter((x) => x !== f))} aria-label={`Remove ${f}`} className="rounded-sm hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"><X className="size-3" /></button></Badge></li>
      ))}</ul>}
    </div>
  )
}

// ---------------------------------------------------------------- what the limit means, from the server
function Meaning({ project: p, scope, types, subject }: { project: ProjectCtxValue; scope: WriteScope; types?: TypeScope; subject: 'role' | 'token' }) {
  const body = useDebounced(JSON.stringify({ writeScope: { filter: scope.filter, fields: scope.fields }, dataset: p.ds, ...(types ? { types } : {}) }), 350)
  const q = useQuery({
    queryKey: ['write-limit', p.pid, body], queryFn: () => p.papi.send<WriteScopeCheck>('/roles/check', { body: JSON.parse(body) }),
    placeholderData: keepPreviousData, retry: false, staleTime: 15_000,
  })
  // A wrong filter is the person's to fix, next to where it is written; anything else can be tried again.
  if (q.error) {
    const e = q.error
    return e instanceof ApiError && e.status < 500 && e.status !== 429
      ? <Notice size="sm" tone="bad" title="This filter does not work" data-testid="write-limit-error">{e.message}{e.hint && <span className="mt-0.5 block text-muted-foreground">{e.hint}</span>}</Notice>
      : <ErrorState size="compact" title="Could not count the documents" error={e} onRetry={() => q.refetch()} />
  }
  if (!q.data) return <div className="space-y-2 rounded-lg border bg-muted/30 p-3" aria-busy="true"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /></div>
  const { matches: m, limit, warnings, create } = q.data
  const some = m.byType.filter((t) => t.matches)
  const startOf = Object.keys(create ?? {}).map((t) => p.schema.types.find((x) => x.name === t)?.title ?? t)
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3 text-sm" data-testid="write-limit-meaning" aria-busy={q.isFetching} aria-live="polite">
      <p className="flex items-start gap-2 [overflow-wrap:anywhere]"><Lock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden /><span>{subject === 'role' ? 'They' : 'It'} can change {limit}.</span></p>
      {scope.filter !== null && <>
        <p data-testid="write-limit-count"><span className="font-medium tabular-nums">{m.total.toLocaleString()} of {m.of.toLocaleString()}</span> documents in {m.dataset} match{some.length > 0 && <span className="text-muted-foreground">: {some.slice(0, 6).map((t) => `${t.title} ${t.matches.toLocaleString()}`).join(', ')}{some.length > 6 && ` and ${some.length - 6} more types`}</span>}.</p>
        {m.total > 0 && <p className="text-xs text-muted-foreground">For example {m.examples.slice(0, 3).map((e) => `“${e.title}”`).join(', ')}.</p>}
        {!m.total && <p className="text-xs text-muted-foreground">Nothing matches now{/\bidentity\(\)/.test(scope.filter) ? ' for you: the count uses your own name where the filter asks for the person' : '. Check the value, or save it for documents that come later'}.</p>}
        {scope.fields === null && <p className="text-xs text-muted-foreground">{startOf.length ? `New documents: ${startOf.slice(0, 6).join(', ')}${startOf.length > 6 ? ` and ${startOf.length - 6} more types` : ''}. They start with the values of the condition.` : 'No new documents: the condition does not say what one would start with.'}</p>}
      </>}
      {warnings.map((w) => <p key={w} className="text-xs text-amber-700 dark:text-amber-400">{w}</p>)}
    </div>
  )
}
