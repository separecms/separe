// TES-583: the one form of a write limit `{ filter, fields, locales }`, for roles, tokens, connected apps and AI agents:
// which languages, which fields and which documents may be changed. The usual limits are ready to tick (they add up); a
// condition on a field, a website or a filter by hand is under More. The server says what the limit means and how many
// documents it matches (POST …/roles/check).
import { useId, useMemo, useState, type ReactNode } from 'react'
import { useQuery, keepPreviousData } from '@tanstack/react-query'
import { Check, ChevronRight, ChevronsUpDown, Lock, Plus, X } from 'lucide-react'
import { useOptionalProject, type ProjectCtxValue } from '@/lib/project'
import { documentTypes, fieldTitle } from '@/lib/schema'
import { ApiError } from '@/lib/api'
import { permissionLabel } from '@/lib/identity'
import { useDebounced } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import type { FieldDef, Locale, Site, TypeDef, TypeScope, WriteScope, WriteScopeCheck } from '@/lib/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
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
  ? { scope: null, problem: 'The saved limit cannot be read. Set it again, or untick everything for no limit.' } : { scope: s ?? null, problem: null })
export const limitConflicts = (permissions: string[]): string[] => EXCLUDED.filter((p) => permissions.includes(p))
/** Why a role, a token or an agent with this limit cannot be saved; null when it can. */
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
]

// ---------------------------------------------------------------- the editor
/** Who the limit is for: how the form names them, and what "own documents" means for them (null: nobody is behind it). */
const HOLDERS = {
  role: { name: 'people with this role', they: 'They', reads: 'they still read everything the role can read', own: 'Each person changes only the documents that name them in this field.' },
  token: { name: 'the token', they: 'It', reads: 'it still reads everything its role can read', own: null },
  agent: { name: 'the agent', they: 'It', reads: 'it still reads everything its role can read', own: null },
  personal: { name: 'the agent', they: 'It', reads: 'it still reads what you let it read', own: 'It changes only the documents that name you in this field.' },
  app: { name: 'the app', they: 'It', reads: 'it still reads what its person let it read', own: 'It changes only the documents that name the person who connected it.' },
} as const
type Holder = keyof typeof HOLDERS

interface Props {
  value: WriteLimit
  onChange: (v: WriteLimit) => void
  /** What the holder may do: some permissions cannot go with a limit. */
  permissions: string[]
  /** Its document types: the count leaves out types it cannot write. */
  types?: TypeScope
  subject: Holder
  /** It reaches several projects (an organization role, a personal credential): no one schema, so names are typed and nothing is counted. */
  organization?: boolean
  idPrefix: string
  disabled?: boolean
}

export function WriteScopeEditor(props: Props) {
  const p = useOptionalProject()
  return <LimitFields {...props} project={props.organization ? null : p} />
}

/** Which documents: every one, the person's own, or the ones a condition matches. */
type Docs = 'all' | 'own' | 'match'

function LimitFields({ value, onChange, permissions, types, subject, idPrefix, project, disabled }: Props & { project: ProjectCtxValue | null }) {
  const who = HOLDERS[subject]
  const defs = useMemo(() => (project ? documentTypes(project.schema).filter((t) => !t.name.startsWith('separe.') && (!types?.write || types.write.includes(t.name)) && (!types?.read || types.read.includes(t.name) || types.read.includes('*'))) : null), [project, types])
  const choices = useMemo(() => (defs ? { value: fieldChoices(defs, (f) => shapeOf(f) !== null), person: fieldChoices(defs, (f) => f.type === 'user'), all: fieldChoices(defs, () => true) } : null), [defs])
  const [c, setC] = useState<Condition>(() => {
    const at = value.scope?.filter ? fromFilter(value.scope.filter, choices ? [...choices.value, ...choices.person] : null) : EMPTY
    return at.kind === 'person' && !who.own ? { ...EMPTY, kind: 'filter', filter: value.scope!.filter! } : at // nobody is behind it: shown as it is written
  })
  const [docs, setDocs] = useState<Docs>(() => (!value.scope?.filter ? 'all' : c.kind === 'person' ? 'own' : 'match'))
  const [fields, setFields] = useState<string[] | null>(value.scope?.fields ?? null)
  const [locales, setLocales] = useState<string[] | null>(value.scope?.locales ?? null)
  const [more, setMore] = useState(docs === 'match')

  const emit = (d: Docs, cond: Condition, list: string[] | null, langs: string[] | null) => {
    const pool = cond.kind === 'person' ? choices?.person : choices?.value
    const filter = d === 'all' ? null : toFilter(cond, pool?.find((x) => x.name === cond.field))
    onChange({ scope: filter === null && list === null && langs === null ? null : { filter, fields: list, locales: langs },
      problem: langs && !langs.length ? 'Pick at least one language, or untick “Only these languages”'
        : list && !list.length ? 'Pick at least one field, or untick “Only these fields”'
          : d === 'own' && !filter ? 'Pick the field that names the person, or untick “Only own documents”'
            : d === 'match' && !filter ? 'Finish the condition for the documents, or untick it' : null })
  }
  const condition = (patch: Partial<Condition>) => { const next = { ...c, ...patch }; setC(next); emit(docs, next, fields, locales) }
  const pickDocs = (d: Docs) => {
    const next: Condition = d === 'own' ? { ...EMPTY, kind: 'person', field: choices?.person.length === 1 ? choices.person[0].name : '' } : EMPTY
    setDocs(d); setC(next); emit(d, next, fields, locales)
  }
  const pickKind = (kind: Kind) => condition({ kind, field: '', value: '', filter: kind === 'filter' ? toFilter(c, choices?.value.find((x) => x.name === c.field)) ?? '' : '' })
  const pickFields = (list: string[] | null) => { setFields(list); emit(docs, c, list, locales) }
  const pickLocales = (list: string[] | null) => { setLocales(list); emit(docs, c, fields, list) }

  const conflict = value.scope || docs !== 'all' || fields || locales ? conflictNames(permissions) : ''
  const sites = project?.sites ?? []
  // One language is no choice; a limit that is already there stays in sight.
  const languages = project ? project.locales : null
  const offerLanguages = !languages || languages.length > 1 || !!locales
  return (
    <fieldset className="min-w-0 space-y-3" data-testid="write-limit" disabled={disabled}>
      <legend className="text-sm font-medium">Limit on changes</legend>
      <p className="-mt-2 text-xs text-muted-foreground">Tick what {who.name} may change; with nothing ticked there is no limit. It hides nothing: {who.reads}.{(subject === 'personal' || subject === 'app') && ` It can only narrow what ${subject === 'personal' ? 'you' : 'its person'} may do, and with a limit it does no admin work and changes no schema or automations.`}</p>
      {conflict && <Notice size="sm" tone="bad" data-testid="write-limit-conflict">A limit cannot go together with {conflict}: whoever has {limitConflicts(permissions).length > 1 ? 'these permissions' : 'this permission'} could get around it. Untick {limitConflicts(permissions).length > 1 ? 'them' : 'it'}, or remove the limit.</Notice>}

      <div className="divide-y overflow-hidden rounded-lg border">
        {offerLanguages && (
          <Start id={`${idPrefix}-languages`} title="Only these languages" hint="For a translator. Everything outside these languages stays read-only." on={!!locales} onToggle={(on) => pickLocales(on ? [] : null)}>
            {languages ? <LanguageList languages={languages} value={locales ?? []} onChange={pickLocales} /> : <Names value={locales ?? []} onChange={pickLocales} kind="language" />}
          </Start>
        )}
        <Start id={`${idPrefix}-fields`} title="Only these fields" hint="For example the SEO fields or the summary." on={!!fields} onToggle={(on) => pickFields(on ? [] : null)}>
          {choices ? <FieldList choices={choices.all} value={fields ?? []} onChange={pickFields} /> : <Names value={fields ?? []} onChange={pickFields} kind="field" />}
          <p className="text-xs text-muted-foreground">No new documents, no unpublishing and no deleting. A draft is published only when it changes nothing else.</p>
        </Start>
        {who.own && (
          <Start id={`${idPrefix}-own`} title="Only own documents" hint="A Person field of the document says whose it is." on={docs === 'own'} onToggle={(on) => pickDocs(on ? 'own' : 'all')}>
            <FieldSelect choices={choices?.person} value={c.kind === 'person' ? c.field : ''} onChange={(field) => condition({ field })} person />
            <p className="text-xs text-muted-foreground">{who.own}</p>
          </Start>
        )}
        <Collapsible open={more} onOpenChange={setMore}>
          <CollapsibleTrigger className="group flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset" data-testid="write-limit-more">
            <ChevronRight className="size-4 transition-transform group-data-[state=open]:rotate-90" aria-hidden />More
          </CollapsibleTrigger>
          <CollapsibleContent className="border-t">
            <Start id={`${idPrefix}-match`} title="Only documents that match" hint="One website, one office, one section, or a filter you write." on={docs === 'match'} onToggle={(on) => pickDocs(on ? 'match' : 'all')}>
              <ConditionFields c={c} choices={choices?.value} sites={sites} onChange={condition} onKind={pickKind} person={!!who.own} examples={EXAMPLES} />
            </Start>
          </CollapsibleContent>
        </Collapsible>
      </div>

      {project && value.scope && !value.problem && <Meaning project={project} scope={value.scope} types={types} they={who.they} own={!!who.own} />}
    </fieldset>
  )
}

/** The fields of one condition: what it compares, the field and its value, a website, or a filter by hand. */
function ConditionFields({ c, choices, sites, onChange, onKind, person, examples }: {
  c: Condition; choices: FieldChoice[] | undefined; sites: Site[]; onChange: (patch: Partial<Condition>) => void; onKind: (kind: Kind) => void; person: boolean; examples: typeof EXAMPLES
}) {
  const kinds: { kind: Kind; label: string }[] = [
    { kind: 'value', label: 'A field has a value' },
    ...(sites.length || c.kind === 'site' ? [{ kind: 'site' as const, label: 'They belong to one website' }] : []), { kind: 'filter', label: 'Custom filter' },
  ]
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Labelled label="Which documents" className="sm:col-span-2">{(id) => (
          <Select value={c.kind} onValueChange={(v) => onKind(v as Kind)}>
            <SelectTrigger id={id} className="w-full" data-testid="write-limit-kind"><SelectValue /></SelectTrigger>
            <SelectContent>{kinds.map((k) => <SelectItem key={k.kind} value={k.kind}>{k.label}</SelectItem>)}</SelectContent>
          </Select>)}
        </Labelled>
        {c.kind === 'value' && <FieldSelect choices={choices} value={c.field} onChange={(field) => onChange({ field, value: '' })} person={false} />}
        {c.kind === 'value' && <ValueInput choice={choices?.find((x) => x.name === c.field)} disabled={!c.field} value={c.value} onChange={(v) => onChange({ value: v })} />}
        {c.kind === 'site' && <Labelled label="Website" className="sm:col-span-2">{(id) => (
          <Select value={c.value} onValueChange={(v) => onChange({ value: v })}>
            <SelectTrigger id={id} className="w-full"><SelectValue placeholder="Pick a website" /></SelectTrigger>
            <SelectContent>{sites.map((s) => <SelectItem key={s.id} value={s.id}>{s.name || s.id}</SelectItem>)}</SelectContent>
          </Select>)}
        </Labelled>}
      </div>
      {c.kind === 'filter' && <FilterInput value={c.filter} onChange={(filter) => onChange({ filter })} person={person} examples={examples} />}
    </>
  )
}

/**
 * TES-1012: the same condition on its own, for the documents of one type (an MCP server shows only those). `filter` is
 * read when it mounts (a `key` starts it again); `onChange` gives null while something is not picked yet.
 */
export function ConditionEditor({ type, filter, onChange, keep = () => true, sites = [] }: {
  type: TypeDef; filter: string | null; onChange: (filter: string | null) => void
  /** Fields it may offer (private ones only where they are readable). */ keep?: (f: FieldDef) => boolean
  sites?: Site[]
}) {
  const choices = fieldChoices([type], (f) => shapeOf(f) !== null && keep(f)).map((x) => ({ ...x, types: [] })) // one type: its name says nothing
  const [c, setC] = useState<Condition>(() => {
    const at = filter ? fromFilter(filter, choices) : { ...EMPTY, kind: choices.length ? 'value' as const : 'filter' as const }
    return filter && at.kind === 'value' && !choices.some((x) => x.name === at.field) ? { ...EMPTY, kind: 'filter', filter } : at
  })
  const change = (next: Condition) => { setC(next); onChange(toFilter(next, choices.find((x) => x.name === next.field))) }
  return (
    <div className="space-y-3" data-testid="condition-editor">
      <ConditionFields c={c} choices={choices} sites={sites} person={false} examples={[]} onChange={(patch) => change({ ...c, ...patch })}
        onKind={(kind) => change({ ...EMPTY, kind, filter: kind === 'filter' ? toFilter(c, choices.find((x) => x.name === c.field)) ?? '' : '' })} />
    </div>
  )
}

/**
 * TES-1012: a condition in words, "Primary category is Development": the field and the value, or the document whose title
 * is the value. Null for a filter by hand.
 */
export function conditionParts(type: TypeDef, filter: string, sites: Site[]): { field: string; value?: string; document?: { id: string; types: string[] } } | null {
  const choices = fieldChoices([type], (f) => shapeOf(f) !== null)
  const c = fromFilter(filter, choices)
  if (c.kind === 'site') return { field: 'Website', value: sites.find((s) => s.id === c.value)?.name || c.value }
  const choice = c.kind === 'value' ? choices.find((x) => x.name === c.field) : undefined
  if (!choice) return null
  if (choice.shape === 'reference') return { field: choice.title, document: { id: c.value, types: (choice.field.to ?? []).map((t) => t.type) } }
  if (choice.shape === 'boolean') return { field: choice.title, value: c.value === 'true' ? 'yes' : 'no' }
  const option = ((choice.field.options?.list ?? []) as (string | { value: unknown; title?: string })[]).find((o) => typeof o === 'object' && String(o.value) === c.value)
  return { field: choice.title, value: typeof option === 'object' ? option.title ?? c.value : c.value }
}

/** One ready limit: a tick, and what it needs under it once it is on. */
function Start({ id, title, hint, on, onToggle, children }: { id: string; title: string; hint: string; on: boolean; onToggle: (on: boolean) => void; children: ReactNode }) {
  return (
    <div data-on={on || undefined}>
      <label htmlFor={id} className={cn('flex cursor-pointer items-start gap-2.5 px-3 py-2.5', !on && 'hover:bg-accent/40')}>
        <Checkbox id={id} className="mt-0.5" checked={on} onCheckedChange={(v) => onToggle(v === true)} aria-describedby={`${id}-hint`} />
        <span className="min-w-0"><span className="block text-sm">{title}</span><span id={`${id}-hint`} className="block text-xs text-muted-foreground">{hint}</span></span>
      </label>
      {on && <div className="space-y-3 pr-3 pb-3 pl-9.5">{children}</div>}
    </div>
  )
}

/** The languages of the project; one it does not have any more stays listed, so that it can be unticked. */
function LanguageList({ languages, value, onChange }: { languages: Locale[]; value: string[]; onChange: (v: string[]) => void }) {
  const known = new Set(languages.map((l) => l.id))
  const rows = [...languages, ...value.filter((v) => !known.has(v)).map((id) => ({ id, title: `${id} (not in the project)` }))]
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3" role="group" aria-label="Languages it can change" data-testid="write-limit-languages">
      {rows.map((l) => (
        <label key={l.id} className="flex min-w-0 items-center gap-2 text-sm">
          <Checkbox checked={value.includes(l.id)} onCheckedChange={(v) => onChange(v === true ? [...value, l.id] : value.filter((x) => x !== l.id))} data-locale={l.id} />
          <span className="truncate">{l.title || l.id}</span>
        </label>
      ))}
    </div>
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
                  <span className="min-w-0"><span className="block truncate">{c.title}</span>{c.types.length > 0 && <span className="block truncate text-xs text-muted-foreground">{inTypes(c)}</span>}</span>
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
    return <div><Label asChild className="mb-1.5 text-xs font-normal text-muted-foreground"><p>Is</p></Label><DocumentPicker label={`Value of ${choice.title}`} types={(choice.field.to ?? []).map((t) => t.type)} value={value} onChange={(v) => onChange(v)} className="h-9 w-full" /></div>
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

function FilterInput({ value, onChange, person, examples }: { value: string; onChange: (v: string) => void; person: boolean; examples: typeof EXAMPLES }) {
  const id = useId()
  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">Filter</Label>
      <Textarea id={id} rows={3} maxLength={1000} spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} className="font-mono text-sm" placeholder={examples.length ? 'office._ref == "office-north"' : 'status == "active"'} data-testid="write-limit-filter" />
      {examples.length > 0 && <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"><span>Start from:</span>
        {examples.map((e) => <Button key={e.label} type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => onChange(e.filter)}>{e.label}</Button>)}
      </div>}
      <p className="text-xs text-muted-foreground">A GROQ condition on the document's own fields. It cannot follow references to other documents.{person && <> <code className="font-mono">identity()</code> is the person.</>}</p>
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

/** Names typed by hand, where several projects with schemas and languages of their own are behind the limit. */
const NAMES = {
  field: { label: 'Add a field by name', list: 'Fields it can change', example: 'for example summary', ok: /^[A-Za-z]\w{0,63}$/, rule: 'Letters, digits and _; it starts with a letter' },
  language: { label: 'Add a language by its id', list: 'Languages it can change', example: 'for example de', ok: /^[A-Za-z][A-Za-z0-9_-]{0,34}$/, rule: 'A language id such as de or pt_BR' },
}
function Names({ value, onChange, kind }: { value: string[]; onChange: (v: string[]) => void; kind: keyof typeof NAMES }) {
  const n = NAMES[kind]
  const [text, setText] = useState('')
  const name = text.trim()
  const bad = !!name && (!n.ok.test(name) || value.includes(name))
  const add = () => { if (name && !bad) { onChange([...value, name]); setText('') } }
  return (
    <div className="space-y-2">
      <Labelled label={n.label}>{(id) => (
        <div className="flex gap-2">
          <Input id={id} value={text} onChange={(e) => setText(e.target.value)} placeholder={n.example} className="h-8 font-mono text-sm placeholder:font-sans" aria-invalid={bad || undefined} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} />
          <Button type="button" size="sm" variant="outline" onClick={add} disabled={!name || bad}><Plus />Add</Button>
        </div>)}
      </Labelled>
      {bad && <p className="text-xs text-destructive">{value.includes(name) ? 'Already in the list' : n.rule}</p>}
      {value.length > 0 && <ul className="flex flex-wrap gap-1.5" aria-label={n.list}>{value.map((f) => (
        <li key={f}><Badge variant="secondary" className="gap-1 font-mono font-normal">{f}<button type="button" onClick={() => onChange(value.filter((x) => x !== f))} aria-label={`Remove ${f}`} className="rounded-sm hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"><X className="size-3" /></button></Badge></li>
      ))}</ul>}
    </div>
  )
}

// ---------------------------------------------------------------- what the limit means, from the server
function Meaning({ project: p, scope, types, they, own }: { project: ProjectCtxValue; scope: WriteScope; types?: TypeScope; they: string; own: boolean }) {
  const body = useDebounced(JSON.stringify({ writeScope: { filter: scope.filter, fields: scope.fields, locales: scope.locales ?? null }, person: own, dataset: p.ds, ...(types ? { types } : {}) }), 350)
  const q = useQuery({
    queryKey: ['write-limit', p.pid, body], queryFn: () => p.papi.send<WriteScopeCheck>('/roles/check', { body: JSON.parse(body) }),
    placeholderData: keepPreviousData, retry: false, staleTime: 15_000,
  })
  // A wrong filter is the person's to fix, next to where it is written; anything else can be tried again.
  if (q.error) {
    const e = q.error
    return e instanceof ApiError && e.status < 500 && e.status !== 429
      ? <Notice size="sm" tone="bad" title="This limit does not work" data-testid="write-limit-error">{e.message}{e.hint && <span className="mt-0.5 block text-muted-foreground">{e.hint}</span>}</Notice>
      : <ErrorState size="compact" title="Could not count the documents" error={e} onRetry={() => q.refetch()} />
  }
  if (!q.data) return <div className="space-y-2 rounded-lg border bg-muted/30 p-3" aria-busy="true"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /></div>
  const { matches: m, limit, warnings, create } = q.data
  const some = m.byType.filter((t) => t.matches)
  const startOf = Object.keys(create ?? {}).map((t) => p.schema.types.find((x) => x.name === t)?.title ?? t)
  return (
    <div className="space-y-2 rounded-lg border bg-muted/30 p-3 text-sm" data-testid="write-limit-meaning" aria-busy={q.isFetching} aria-live="polite">
      <p className="flex items-start gap-2 [overflow-wrap:anywhere]"><Lock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden /><span>{they} can change {limit}.</span></p>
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
