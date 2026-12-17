// TES-857: the purpose-built field editors of the automation forms. A step type's schema names the editor of each field
// with "x-ui" (src/automations/definition/registry.ts): people and roles, a document, a type and its fields, a channel,
// a schedule, a duration, a date, a condition. Each one stores the same value an agent writes; none needs code.
import { useContext, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, ChevronsUpDown, Plus, X } from 'lucide-react'
import { onlyPlaceholder, textParts } from '@separecms/automation-values'
import { useProject } from '@/lib/project'
import { api } from '@/lib/api'
import { cronWords } from '@/lib/cron'
import { documentTypes, fieldTitle, resolveFields } from '@/lib/schema'
import { formTypes, statusesOf } from '@/lib/forms'
import { sentenceCase } from '@/lib/labels'
import { useProjectMembers } from '@/lib/queries'
import { useReleases } from '@/lib/releases'
import { actionsApi } from '@/lib/ai-actions'
import { templatesApi } from '@/lib/templates'
import type { FieldDef } from '@/lib/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { DocumentPicker } from '@/components/app/DocumentPicker'
import { RolesPeoplePicker, TypePicker } from '@/components/app/scope-pickers'
import { MultiPicker } from '@/components/ai/instructions/parts'
import { cn } from '@/lib/utils'
import { DurationInput, type FormCtx, type JsonSchema } from './SchemaForm'
import { InsertValueButton, ValueText, eventGroup, ownFieldEntries, useValues, valueLabel } from './values-ui'
import { ConditionBuilder } from './ConditionBuilder'
import { BuilderCtx } from './context'
import type { Def } from './graph'

export interface WidgetProps {
  id: string; path: string; name: string; schema: JsonSchema; value: unknown; onChange: (v: unknown) => void; ctx: FormCtx
  label: string; describedBy?: string; invalid?: boolean; required?: boolean
}
type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v)
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' && v ? [v] : [])
const labelsOf = (s: JsonSchema) => (s['x-labels'] ?? {}) as Record<string, string>

/** The document types a field's sibling names (x-type-from), as a list. */
function typesFrom(schema: JsonSchema, ctx: FormCtx): string[] {
  const from = schema['x-type-from']
  return from ? strs(ctx.siblings?.[from]) : []
}

/** Field paths of types (one level into objects), with titles; `_updatedAt` and `_createdAt` for sorting. */
export function useTypeFields(types: string[], opts: { only?: string[]; meta?: boolean } = {}): { value: string; label: string; field?: FieldDef }[] {
  const p = useProject()
  return useMemo(() => {
    const out: { value: string; label: string; field?: FieldDef }[] = []
    const seen = new Set<string>()
    const defs = types.length ? p.schema.types.filter((t) => types.includes(t.name)) : []
    const add = (fields: FieldDef[] | undefined, path: string, names: string[], depth: number) => {
      for (const f of fields ?? []) {
        const v = path ? `${path}.${f.name}` : f.name
        const sub = f.type === 'object' || f.fields ? resolveFields(f, p.schema) : []
        if (!seen.has(v) && (!opts.only || opts.only.includes(f.type))) { seen.add(v); out.push({ value: v, label: [...names, fieldTitle(f)].join(' › '), field: f }) }
        if (sub.length && depth < 1) add(sub, v, [...names, fieldTitle(f)], depth + 1)
      }
    }
    for (const t of defs) add(t.fields, '', [], 0)
    if (opts.meta) out.push({ value: '_updatedAt', label: 'Last changed' }, { value: '_createdAt', label: 'Created' })
    return out
  }, [p.schema, types.join(','), opts.only?.join(','), opts.meta]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** A searchable single choice (types, fields, time zones). */
export function Combo({ id, value, options, onChange, placeholder, disabled, label, clearLabel, invalid, describedBy, testId }: {
  id: string; value: string; options: { value: string; label: string; hint?: string }[]; onChange: (v: string | undefined) => void; placeholder: string; disabled?: boolean; label: string
  clearLabel?: string; invalid?: boolean; describedBy?: string; testId?: string
}) {
  const [open, setOpen] = useState(false)
  const current = options.find((o) => o.value === value)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} aria-label={label} aria-invalid={invalid || undefined} aria-describedby={describedBy} disabled={disabled}
          className={cn('w-full justify-between font-normal', !value && 'text-muted-foreground')} data-testid={testId}>
          <span className="truncate">{current?.label ?? (value || placeholder)}</span><ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-64 p-0">
        <Command>
          <CommandInput placeholder="Search…" />
          <CommandList>
            <CommandEmpty>Nothing matches.</CommandEmpty>
            <CommandGroup>
              {clearLabel && <CommandItem value={`__clear ${clearLabel}`} onSelect={() => { onChange(undefined); setOpen(false) }}><span className="text-muted-foreground">{clearLabel}</span>{!value && <Check className="ml-auto" />}</CommandItem>}
              {options.map((o) => (
                <CommandItem key={o.value} value={`${o.label} ${o.value}`} onSelect={() => { onChange(o.value); setOpen(false) }}>
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>{o.hint && <span className="text-xs text-muted-foreground">{o.hint}</span>}{o.value === value && <Check />}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

// ---------------------------------------------------------------- people

/** Values that hold people (placeholders) as chips with their words, removable. */
function ValueChips({ values, onRemove, disabled }: { values: string[]; onRemove: (v: string) => void; disabled?: boolean }) {
  const groups = useValues()
  if (!values.length) return null
  return (
    <div className="flex flex-wrap gap-1.5">
      {values.map((v) => {
        const e = onlyPlaceholder(v)
        return (
          <Badge key={v} variant="secondary" className="gap-1 pr-0.5 font-normal" data-value-chip>
            {e ? valueLabel(e, groups) : v}
            {!disabled && <button type="button" className="rounded-sm p-0.5 hover:bg-foreground/10" aria-label={`Remove ${e ? valueLabel(e, groups) : v}`} onClick={() => onRemove(v)}><X className="size-3" /></button>}
          </Badge>
        )
      })}
    </div>
  )
}

/** Email addresses, typed or from values (a submission's email). */
function EmailsInput({ id, values, onChange, disabled }: { id: string; values: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState('')
  const typed = values.filter((v) => !textParts(v).some((p) => 'expr' in p))
  const fromValues = values.filter((v) => textParts(v).some((p) => 'expr' in p))
  const add = () => {
    const parts = draft.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean)
    if (parts.length) { onChange([...values, ...parts.filter((x) => !values.includes(x))]); setDraft('') }
  }
  const bad = typed.filter((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
  return (
    <div className="space-y-1.5">
      <div className="flex gap-2">
        <div className="flex min-h-9 flex-1 flex-wrap items-center gap-1 rounded-md border bg-background px-1.5 py-1 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
          {typed.map((v) => (
            <Badge key={v} variant={bad.includes(v) ? 'destructive' : 'secondary'} className="gap-1 pr-0.5 font-normal">{v}
              {!disabled && <button type="button" className="rounded-sm p-0.5 hover:bg-foreground/10" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}><X className="size-3" /></button>}
            </Badge>
          ))}
          <input id={id} value={draft} disabled={disabled} onChange={(e) => setDraft(e.target.value)} onBlur={add} aria-label="Email addresses"
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add() } else if (e.key === 'Backspace' && !draft && typed.length) onChange(values.filter((x) => x !== typed[typed.length - 1])) }}
            placeholder={typed.length ? '' : 'name@example.com, press Enter'} className="h-7 min-w-32 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground" />
        </div>
        <InsertValueButton compact kinds={['text']} label="Add an address from a value" disabled={disabled} onPick={(e) => onChange([...values, `{{ ${e} }}`])} />
      </div>
      <ValueChips values={fromValues} disabled={disabled} onRemove={(v) => onChange(values.filter((x) => x !== v))} />
      {bad.length > 0 && <p className="text-xs text-destructive">Not an email address: {bad.join(', ')}</p>}
    </div>
  )
}

/** { roles, users, emails }: roles and members from the project; addresses for emails. */
export function RecipientsWidget({ id, value, onChange, ctx, schema }: WidgetProps) {
  const emails = schema['x-ui'] === 'recipients'
  const v: Rec = typeof value === 'string' ? { emails: [value] } : Array.isArray(value) ? { emails: value } : isRec(value) ? value : {}
  const users = strs(v.users)
  const placeholderUsers = users.filter((u) => textParts(u).some((p) => 'expr' in p))
  const set = (patch: Rec) => {
    const next: Rec = { ...v, ...patch }
    for (const k of Object.keys(next)) if (next[k] === undefined || (Array.isArray(next[k]) && !(next[k] as unknown[]).length)) delete next[k]
    onChange(Object.keys(next).length ? next : undefined)
  }
  return (
    <div className="space-y-3 rounded-lg border p-3" data-testid="recipients">
      <RolesPeoplePicker bare id={id} value={{ roles: strs(v.roles), users: users.filter((u) => !placeholderUsers.includes(u)) }} disabled={ctx.disabled}
        onChange={(a) => set({ roles: a?.roles, users: [...(a?.users ?? []), ...placeholderUsers] })} />
      <div className="flex flex-wrap items-center gap-2">
        <ValueChips values={placeholderUsers} disabled={ctx.disabled} onRemove={(x) => set({ users: users.filter((u) => u !== x) })} />
        <InsertValueButton kinds={['text']} label="Add a person from a value" disabled={ctx.disabled} onPick={(e) => set({ users: [...users, `{{ ${e} }}`] })} />
        <span className="text-xs text-muted-foreground">For example the person who made the change.</span>
      </div>
      {emails && (
        <div className="space-y-1.5 border-t pt-3">
          <p className="text-xs font-medium text-muted-foreground">Email addresses</p>
          <EmailsInput id={`${id}-emails`} values={strs(v.emails)} onChange={(x) => set({ emails: x })} disabled={ctx.disabled} />
        </div>
      )}
    </div>
  )
}

/** Members only (by id). */
export function MembersWidget({ id, value, onChange, ctx, schema, label }: WidgetProps) {
  const p = useProject()
  const members = useProjectMembers(p.pid)
  const options = (members.data ?? []).map((m) => ({ value: m.id, label: m.name || m.email || m.id, hint: m.email ?? undefined }))
  if (schema['x-ui'] === 'member') return <Combo id={id} value={typeof value === 'string' ? value : ''} options={options} onChange={onChange} placeholder="Choose a person" label={label} disabled={ctx.disabled} />
  return <MultiPicker id={id} label={label} values={strs(value)} options={options} onChange={(v) => onChange(v.length ? v : undefined)} placeholder="Anyone" disabled={ctx.disabled} fill />
}

// ---------------------------------------------------------------- documents

type DocMode = 'default' | 'trigger' | 'item' | 'pick' | 'value'
const TRIGGER_DOC = '$trigger.documentId'
export function DocumentWidget({ id, value, onChange, ctx, required, label, invalid, describedBy }: WidgetProps) {
  const groups = useValues()
  const hasTrigger = groups.some((g) => g.entries.some((e) => e.expr === TRIGGER_DOC))
  const hasItem = groups.some((g) => g.id.startsWith('loop:'))
  const s = typeof value === 'string' ? value : ''
  const e = s ? onlyPlaceholder(s) : null
  const derived: DocMode = !s ? (required ? (hasTrigger ? 'trigger' : 'pick') : 'default') : e === TRIGGER_DOC ? 'trigger' : e === '$item._id' ? 'item' : textParts(s).some((p) => 'expr' in p) ? 'value' : 'pick'
  const [mode, setMode] = useState<DocMode>(derived)
  useEffect(() => { if (s) setMode(derived) }, [s]) // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (m: DocMode) => {
    setMode(m)
    onChange(m === 'trigger' ? `{{ ${TRIGGER_DOC} }}` : m === 'item' ? '{{ $item._id }}' : undefined)
  }
  // A required document with the trigger's as the only sensible default is set at once.
  useEffect(() => { if (required && !s && derived === 'trigger' && !ctx.disabled) onChange(`{{ ${TRIGGER_DOC} }}`) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-2">
      <Select value={mode} onValueChange={(m) => choose(m as DocMode)} disabled={ctx.disabled}>
        <SelectTrigger id={id} className="w-full" aria-label={label} aria-invalid={invalid || undefined} aria-describedby={describedBy} data-testid="document-mode"><SelectValue /></SelectTrigger>
        <SelectContent>
          {!required && <SelectItem value="default">{hasTrigger ? 'The document that started it (default)' : 'None'}</SelectItem>}
          {hasTrigger && required && <SelectItem value="trigger">The document that started it</SelectItem>}
          {hasItem && <SelectItem value="item">The current item of the loop</SelectItem>}
          <SelectItem value="pick">A document I choose</SelectItem>
          <SelectItem value="value">A document from a value</SelectItem>
        </SelectContent>
      </Select>
      {mode === 'pick' && <DocumentPicker value={e ? '' : s} label={label} onChange={(docId) => onChange(docId || undefined)} />}
      {mode === 'value' && <ValueText id={`${id}-value`} label={label} value={s} onChange={onChange} placeholder="Insert a document id from a value" disabled={ctx.disabled} />}
    </div>
  )
}

// ---------------------------------------------------------------- types and fields

export function TypeWidget({ id, value, onChange, ctx, schema, label, required, invalid, describedBy }: WidgetProps) {
  const p = useProject()
  const ui = schema['x-ui']
  if (ui === 'types') return <TypePicker id={id} value={strs(value)} onChange={(v) => onChange(v.length ? v : undefined)} disabled={ctx.disabled} placeholder="Any type" />
  const list = ui === 'formType' ? formTypes(p.schema) : documentTypes(p.schema).filter((t) => !t.name.startsWith('separe.'))
  const options = list.map((t) => ({ value: t.name, label: t.title || sentenceCase(t.name) }))
  return <Combo id={id} value={typeof value === 'string' ? value : ''} options={options} onChange={onChange} disabled={ctx.disabled} label={label} invalid={invalid} describedBy={describedBy}
    placeholder={ui === 'formType' ? 'Choose a form' : 'Choose a type'} clearLabel={required ? undefined : ui === 'formType' ? 'Every form' : 'Any type'} testId={`type-${ui}`} />
}

export function FieldWidget({ id, value, onChange, ctx, schema, label, required, invalid, describedBy }: WidgetProps) {
  const types = typesFrom(schema, ctx)
  const only = schema['x-field-types'] as string[] | undefined
  const fields = useTypeFields(types, { only, meta: !only })
  if (!types.length) return <p className="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">Choose the document type first.</p>
  if (schema['x-ui'] === 'fieldList') return <MultiPicker id={id} label={label} values={strs(value)} options={fields} onChange={(v) => onChange(v.length ? v : undefined)} placeholder="Every field" disabled={ctx.disabled} fill />
  return <Combo id={id} value={typeof value === 'string' ? value : ''} options={fields} onChange={onChange} disabled={ctx.disabled} label={label} invalid={invalid} describedBy={describedBy}
    placeholder={only ? 'Choose a date field' : 'Choose a field'} clearLabel={required ? undefined : 'Default'} />
}

/** Field values of a document: a row per field, with an editor that fits its type; values can be inserted. */
export function FieldValuesWidget({ id, value, onChange, ctx, schema }: WidgetProps) {
  const types = typesFrom(schema, ctx)
  const fields = useTypeFields(types)
  const v = isRec(value) ? value : {}
  const keys = Object.keys(v)
  const set = (k: string, x: unknown) => { const n = { ...v }; if (x === undefined) delete n[k]; else n[k] = x; onChange(Object.keys(n).length ? n : undefined) }
  const free = !types.length
  const [name, setName] = useState('')
  const top = fields.filter((f) => !f.value.includes('.') && !keys.includes(f.value))
  return (
    <div className="space-y-2" data-testid="field-values">
      {keys.map((k) => {
        const f = fields.find((x) => x.value === k)?.field
        return (
          <div key={k} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] items-start gap-2">
            <span className="mt-2 truncate text-sm font-medium" title={k}>{f ? fieldTitle(f) : k}</span>
            <FieldValue id={`${id}-${k}`} field={f} value={v[k]} onChange={(x) => set(k, x)} disabled={ctx.disabled} />
            {!ctx.disabled && <Button type="button" size="icon-sm" variant="ghost" className="mt-0.5" aria-label={`Remove ${f ? fieldTitle(f) : k}`} onClick={() => set(k, undefined)}><X /></Button>}
          </div>
        )
      })}
      {!keys.length && <p className="text-sm text-muted-foreground">No fields set yet.</p>}
      {!ctx.disabled && (free
        ? <div className="flex gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Field name, e.g. status" aria-label="Field name" className="h-8"
              onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) { e.preventDefault(); set(name.trim(), ''); setName('') } }} />
            <Button type="button" size="sm" variant="outline" disabled={!name.trim() || name.trim() in v} onClick={() => { set(name.trim(), ''); setName('') }}><Plus />Add field</Button>
          </div>
        : top.length > 0 && (
          <Select value="" onValueChange={(k) => set(k, fieldDefault(fields.find((x) => x.value === k)?.field))}>
            <SelectTrigger size="sm" className="w-auto gap-1" aria-label="Add a field" data-testid="add-field-value"><Plus className="size-4" /><SelectValue placeholder="Add a field" /></SelectTrigger>
            <SelectContent>{top.map((f) => <SelectItem key={f.value} value={f.value}>{f.label}</SelectItem>)}</SelectContent>
          </Select>
        ))}
    </div>
  )
}
const fieldDefault = (f?: FieldDef): unknown => (f?.type === 'boolean' ? true : f?.type === 'array' || f?.type === 'tags' ? [] : '')

function FieldValue({ id, field, value, onChange, disabled }: { id: string; field?: FieldDef; value: unknown; onChange: (v: unknown) => void; disabled?: boolean }) {
  const t = field?.type
  const options = (field?.options as { list?: (string | { value: string; title?: string })[] } | undefined)?.list
  if (typeof value === 'string' && textParts(value).some((p) => 'expr' in p) && t !== 'text' && t !== 'string') return <ValueText id={id} label={field ? fieldTitle(field) : 'Value'} value={value} onChange={(x) => onChange(x ?? '')} disabled={disabled} />
  if (t === 'boolean') return <div className="flex h-9 items-center"><Switch checked={value === true} onCheckedChange={onChange} disabled={disabled} aria-label={field ? fieldTitle(field) : 'Value'} /></div>
  if (options?.length) {
    const opts = options.map((o) => (typeof o === 'string' ? { value: o, label: o } : { value: o.value, label: o.title ?? o.value }))
    return (
      <Select value={typeof value === 'string' && value ? value : undefined} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id} className="w-full"><SelectValue placeholder="Choose" /></SelectTrigger>
        <SelectContent>{opts.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
      </Select>
    )
  }
  if (t === 'number') return <ValueText id={id} label={field ? fieldTitle(field) : 'Value'} value={value === undefined || value === null ? '' : String(value)} onChange={(x) => onChange(x && /^-?\d+(\.\d+)?$/.test(x) ? Number(x) : x ?? '')} disabled={disabled} placeholder="A number or a value" />
  if (t === 'array' || t === 'tags') {
    if (typeof value === 'string') return <ValueText id={id} label={field ? fieldTitle(field) : 'Value'} value={value} onChange={(x) => onChange(x ?? [])} disabled={disabled} />
    return <MultiPicker id={id} label={field ? fieldTitle(field) : 'Values'} values={strs(value)} options={[]} free onChange={onChange} placeholder="Add a value" disabled={disabled} fill />
  }
  if (value !== undefined && typeof value !== 'string') return <p className="mt-2 truncate font-mono text-xs text-muted-foreground" title={JSON.stringify(value)}>{JSON.stringify(value)}</p>
  return <ValueText id={id} label={field ? fieldTitle(field) : 'Value'} value={typeof value === 'string' ? value : ''} onChange={(x) => onChange(x ?? '')} multiline={t === 'text'} rows={3} disabled={disabled} placeholder="Type or insert a value" />
}

// ---------------------------------------------------------------- channels, releases, saved AI actions, page templates

export function ChannelWidget({ id, value, onChange, ctx, label, invalid, describedBy }: WidgetProps) {
  const p = useProject()
  const q = useQuery({ queryKey: ['notifications', `/v1/projects/${encodeURIComponent(p.pid)}`, 'channels'], retry: false, staleTime: 30_000,
    queryFn: () => api<{ channels: { id: string; name: string; kind: string; enabled: boolean; state: string }[] }>(`/v1/projects/${encodeURIComponent(p.pid)}/notification-channels`) })
  const v = typeof value === 'string' ? value : ''
  if (q.error) return <Input id={id} value={v} onChange={(e) => onChange(e.target.value || undefined)} placeholder="Channel id (nch_…)" aria-invalid={invalid || undefined} aria-describedby={describedBy} disabled={ctx.disabled} />
  const options = (q.data?.channels ?? []).map((c) => ({ value: c.id, label: c.name, hint: `${KIND[c.kind] ?? sentenceCase(c.kind)}${c.state !== 'active' ? ` · ${c.state}` : ''}` }))
  if (q.data && !options.length) return <p className="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">No channel yet. Add Slack, Teams, Google Chat or another channel under Settings › Notifications › Channels.</p>
  return <Combo id={id} value={v} options={options} onChange={onChange} placeholder={q.isLoading ? 'Loading channels…' : 'Choose a channel'} label={label} disabled={ctx.disabled} invalid={invalid} describedBy={describedBy} testId="channel-picker" />
}
const KIND: Record<string, string> = { slack: 'Slack', teams: 'Microsoft Teams', googleChat: 'Google Chat', discord: 'Discord', email: 'Email list', sms: 'SMS', webhook: 'Signed JSON' }

export function ReleaseWidget({ id, value, onChange, ctx, label }: WidgetProps) {
  const p = useProject()
  const q = useReleases(p.pid, p.ds)
  const v = typeof value === 'string' ? value : ''
  const rows = (q.data as { releases?: { id: string; title: string; state: string }[] } | { id: string; title: string; state: string }[] | undefined)
  const list = Array.isArray(rows) ? rows : rows?.releases ?? []
  if (textParts(v).some((x) => 'expr' in x)) return <ValueText id={id} label={label} value={v} onChange={onChange} disabled={ctx.disabled} />
  return <Combo id={id} value={v} options={list.filter((r) => r.state !== 'archived' && r.state !== 'published').map((r) => ({ value: r.id, label: r.title || r.id }))} onChange={onChange} placeholder="Choose a release" label={label} disabled={ctx.disabled} />
}

export function SavedActionWidget({ id, value, onChange, ctx, label }: WidgetProps) {
  const p = useProject()
  const q = useQuery({ queryKey: ['ai-actions', p.pid, p.ds, 'automation-picker'], queryFn: () => actionsApi(p.pid, p.ds).list(), retry: false, staleTime: 60_000, enabled: p.moduleOn('ai') })
  const options = (q.data?.actions ?? []).filter((a) => a.visibility === 'shared').map((a) => ({ value: a.id, label: a.title, hint: a.type }))
  if (q.error || !p.moduleOn('ai')) return <Input id={id} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || undefined)} placeholder="Saved action id" disabled={ctx.disabled} />
  return <Combo id={id} value={typeof value === 'string' ? value : ''} options={options} onChange={onChange} placeholder="Choose a shared saved action" label={label} disabled={ctx.disabled} />
}

export function PageTemplateWidget({ id, value, onChange, ctx, label }: WidgetProps) {
  const p = useProject()
  const q = useQuery({ queryKey: ['docs', p.pid, p.ds, '__templates', 'automation'], queryFn: () => templatesApi(p).list(), retry: false, staleTime: 60_000 })
  const options = (q.data?.templates ?? []).map((t) => ({ value: t.id, label: t.title, hint: t.type }))
  return <Combo id={id} value={typeof value === 'string' ? value : ''} options={options} onChange={onChange} placeholder="Choose a page template" label={label} disabled={ctx.disabled} />
}

// ---------------------------------------------------------------- languages, statuses, time zones, datasets

export function LocaleWidget({ id, value, onChange, ctx, schema, label }: WidgetProps) {
  const p = useProject()
  const options = p.locales.map((l) => ({ value: l.id, label: l.title || l.id }))
  if (schema['x-ui'] === 'locales') return <MultiPicker id={id} label={label} values={strs(value)} options={options} onChange={(v) => onChange(v.length ? v : undefined)} placeholder="Every other language" disabled={ctx.disabled} fill />
  const v = typeof value === 'string' ? value : ''
  if (textParts(v).some((x) => 'expr' in x)) return <ValueText id={id} label={label} value={v} onChange={onChange} disabled={ctx.disabled} />
  return <Combo id={id} value={v} options={options} onChange={onChange} placeholder="Choose a language" label={label} disabled={ctx.disabled} />
}

export function StatusWidget({ id, value, onChange, ctx, schema, label }: WidgetProps) {
  const p = useProject()
  const form = typeof ctx.siblings?.form === 'string' ? ctx.siblings.form : undefined
  const type = p.schema.types.find((t) => t.name === form) ?? formTypes(p.schema)[0]
  const options = statusesOf(type).map((s) => ({ value: s.value, label: typeof s.title === 'string' ? s.title : s.title?.[p.defaultLocale] ?? Object.values(s.title ?? {})[0] ?? sentenceCase(s.value) }))
  if (schema['x-ui'] === 'statuses') return <MultiPicker id={id} label={label} values={strs(value)} options={options} onChange={(v) => onChange(v.length ? v : undefined)} placeholder="Any status" disabled={ctx.disabled} free fill />
  return <Combo id={id} value={typeof value === 'string' ? value : ''} options={options} onChange={onChange} placeholder="Choose a status" label={label} disabled={ctx.disabled} />
}

let zones: string[] | null = null
const timeZones = () => (zones ??= (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? ['UTC', 'Europe/Bratislava', 'Europe/London', 'America/New_York'])
export function TimezoneWidget({ id, value, onChange, ctx, label }: WidgetProps) {
  const options = useMemo(() => timeZones().map((z) => ({ value: z, label: z.replace(/_/g, ' ') })), [])
  return <Combo id={id} value={typeof value === 'string' ? value : ''} options={options} onChange={onChange} placeholder={`UTC (your time zone is ${Intl.DateTimeFormat().resolvedOptions().timeZone})`} label={label} disabled={ctx.disabled} clearLabel="UTC" />
}

export function DatasetWidget({ id, value, onChange, ctx, label }: WidgetProps) {
  const p = useProject()
  return <Combo id={id} value={typeof value === 'string' ? value : ''} options={p.datasets.map((d) => ({ value: d.name, label: d.name }))} onChange={onChange} placeholder="The project's default dataset" label={label} disabled={ctx.disabled} clearLabel="The project's default dataset" />
}

/** Several choices from an enum (events, places) as toggles with words. */
export function ChoicesWidget({ id, value, onChange, ctx, schema, label }: WidgetProps) {
  const opts = (schema.items?.enum ?? []).map(String)
  const words = labelsOf(schema)
  const list = Array.isArray(value) ? value.map(String) : ((schema.default as string[] | undefined) ?? [])
  return (
    <div id={id} role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {opts.map((o) => {
        const on = list.includes(o)
        return <Button key={o} type="button" size="sm" variant={on ? 'secondary' : 'outline'} aria-pressed={on} disabled={ctx.disabled} data-choice={o}
          className={cn('font-normal', on && 'border border-primary/30')} onClick={() => { const n = on ? list.filter((x) => x !== o) : [...list, o]; onChange(n.length ? n : undefined) }}>
          {on && <Check className="size-3.5" />}{words[o] ?? CHOICE_WORDS[o] ?? sentenceCase(o)}
        </Button>
      })}
    </div>
  )
}
const CHOICE_WORDS: Record<string, string> = {
  created: 'Created', updated: 'Changed', published: 'Published', unpublished: 'Unpublished', deleted: 'Deleted',
  document: 'In the document editor', selection: 'On selected documents', automation: 'On the automation',
}

// ---------------------------------------------------------------- time

/** A date and time: fixed (a picker) or from a value (a date field of the document). */
export function DateWidget({ id, value, onChange, ctx, label, invalid, describedBy }: WidgetProps) {
  const s = typeof value === 'string' ? value : ''
  const fromValue = textParts(s).some((p) => 'expr' in p)
  const [mode, setMode] = useState<'fixed' | 'value'>(fromValue ? 'value' : 'fixed')
  const local = !fromValue && s ? toLocal(s) : ''
  return (
    <div className="space-y-2">
      <ToggleGroup type="single" variant="outline" size="sm" value={mode} onValueChange={(m) => { if (m) { setMode(m as 'fixed' | 'value'); onChange(undefined) } }} aria-label={`${label}: how`} disabled={ctx.disabled}>
        <ToggleGroupItem value="fixed">A date I pick</ToggleGroupItem>
        <ToggleGroupItem value="value">A date from a value</ToggleGroupItem>
      </ToggleGroup>
      {mode === 'fixed'
        ? <DateTimeInput id={id} kind="datetime" value={local} onChange={(x) => onChange(x ? new Date(x).toISOString() : undefined)} aria-invalid={invalid || undefined} aria-describedby={describedBy} disabled={ctx.disabled} />
        : <ValueText id={id} label={label} value={s} onChange={onChange} placeholder="Insert a date, e.g. the document's publish date" kinds={['date']} disabled={ctx.disabled} invalid={invalid} describedBy={describedBy} />}
    </div>
  )
}
function toLocal(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const z = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`
}

/** An offset from a date: "1 day" "before"/"after"; on the date itself is P0D. */
export function OffsetWidget({ id, value, onChange, ctx, label }: WidgetProps) {
  const s = typeof value === 'string' ? value : ''
  const before = s.startsWith('-')
  const d = before ? s.slice(1) : s
  const zero = /^P(T?0[MHDW])$/.test(d)
  const [when, setWhen] = useState<'before' | 'after' | 'on'>(zero ? 'on' : before ? 'before' : 'after')
  const set = (w: 'before' | 'after' | 'on', dur: string) => { setWhen(w); onChange(w === 'on' ? 'P0D' : dur ? `${w === 'before' ? '-' : ''}${dur}` : undefined) }
  return (
    <div className="flex flex-wrap items-center gap-2">
      {when !== 'on' && <DurationInput id={id} value={zero ? '' : d} onChange={(x) => set(when, x ?? '')} label={label} disabled={ctx.disabled} />}
      <Select value={when} onValueChange={(w) => set(w as 'before', zero ? 'P1D' : d || 'P1D')} disabled={ctx.disabled}>
        <SelectTrigger className="w-auto" aria-label={`${label}: before or after`}><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="before">before the date</SelectItem><SelectItem value="on">on the date</SelectItem><SelectItem value="after">after the date</SelectItem></SelectContent>
      </Select>
    </div>
  )
}

type Freq = 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'custom'
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
function parseCron(c: string): { freq: Freq; minute: number; hour: number; day: number; date: number } | null {
  const m = /^(\d{1,2}) (\*|\d{1,2}) (\*|\d{1,2}) \* (\*|[0-6]|1-5)$/.exec(c.trim())
  if (!m) return null
  const minute = Number(m[1]), hour = m[2] === '*' ? 0 : Number(m[2])
  if (m[2] === '*' && m[3] === '*' && m[4] === '*') return { freq: 'hourly', minute, hour: 0, day: 1, date: 1 }
  if (m[2] === '*') return null
  if (m[3] !== '*' && m[4] === '*') return { freq: 'monthly', minute, hour, day: 1, date: Number(m[3]) }
  if (m[3] !== '*') return null
  if (m[4] === '*') return { freq: 'daily', minute, hour, day: 1, date: 1 }
  if (m[4] === '1-5') return { freq: 'weekdays', minute, hour, day: 1, date: 1 }
  return { freq: 'weekly', minute, hour, day: Number(m[4]), date: 1 }
}
function toCron(x: { freq: Freq; minute: number; hour: number; day: number; date: number }): string {
  switch (x.freq) {
    case 'hourly': return `${x.minute} * * * *`
    case 'daily': return `${x.minute} ${x.hour} * * *`
    case 'weekdays': return `${x.minute} ${x.hour} * * 1-5`
    case 'weekly': return `${x.minute} ${x.hour} * * ${x.day}`
    case 'monthly': return `${x.minute} ${x.hour} ${x.date} * *`
    default: return ''
  }
}
/** The schedule in words: how often, which day, what time; cron text for anything else. */
export function ScheduleWidget({ id, value, onChange, ctx, label }: WidgetProps) {
  const cron = typeof value === 'string' ? value : ''
  const parsed = cron ? parseCron(cron) : { freq: 'daily' as Freq, minute: 0, hour: 9, day: 1, date: 1 }
  const [custom, setCustom] = useState(!!cron && !parsed)
  useEffect(() => { if (!cron && !ctx.disabled) onChange('0 9 * * *') }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const x = parsed ?? { freq: 'daily' as Freq, minute: 0, hour: 9, day: 1, date: 1 }
  const set = (patch: Partial<typeof x>) => onChange(toCron({ ...x, ...patch }))
  const time = `${String(x.hour).padStart(2, '0')}:${String(x.minute).padStart(2, '0')}`
  const words = cronWords(cron)
  return (
    <div className="space-y-2" data-testid="schedule">
      {custom ? (
        <div className="space-y-1.5">
          <Input id={id} value={cron} onChange={(e) => onChange(e.target.value || undefined)} className="font-mono" placeholder="0 9 * * 1" aria-label={label} disabled={ctx.disabled} />
          <p className="text-xs text-muted-foreground">Five fields: minute, hour, day of the month, month, day of the week.</p>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={x.freq} onValueChange={(f) => (f === 'custom' ? setCustom(true) : set({ freq: f as Freq }))} disabled={ctx.disabled}>
            <SelectTrigger id={id} className="w-auto" aria-label="How often"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="hourly">Every hour</SelectItem><SelectItem value="daily">Every day</SelectItem><SelectItem value="weekdays">Every weekday</SelectItem>
              <SelectItem value="weekly">Every week</SelectItem><SelectItem value="monthly">Every month</SelectItem><SelectSeparator /><SelectItem value="custom">Custom (cron)</SelectItem>
            </SelectContent>
          </Select>
          {x.freq === 'weekly' && (
            <Select value={String(x.day)} onValueChange={(d) => set({ day: Number(d) })} disabled={ctx.disabled}>
              <SelectTrigger className="w-auto" aria-label="Day of the week"><SelectValue /></SelectTrigger>
              <SelectContent>{DAYS.map((d, i) => <SelectItem key={d} value={String(i)}>on {d}</SelectItem>)}</SelectContent>
            </Select>
          )}
          {x.freq === 'monthly' && (
            <Select value={String(x.date)} onValueChange={(d) => set({ date: Number(d) })} disabled={ctx.disabled}>
              <SelectTrigger className="w-auto" aria-label="Day of the month"><SelectValue /></SelectTrigger>
              <SelectContent>{Array.from({ length: 28 }, (_, i) => <SelectItem key={i} value={String(i + 1)}>on day {i + 1}</SelectItem>)}</SelectContent>
            </Select>
          )}
          {x.freq === 'hourly'
            ? <Select value={String(x.minute)} onValueChange={(m) => set({ minute: Number(m) })} disabled={ctx.disabled}>
                <SelectTrigger className="w-auto" aria-label="Minute"><SelectValue /></SelectTrigger>
                <SelectContent>{[0, 5, 10, 15, 20, 30, 45].map((m) => <SelectItem key={m} value={String(m)}>at :{String(m).padStart(2, '0')}</SelectItem>)}</SelectContent>
              </Select>
            : <Input type="time" value={time} className="w-32" aria-label="Time" disabled={ctx.disabled} onChange={(e) => { const [h, m] = e.target.value.split(':').map(Number); if (!Number.isNaN(h)) set({ hour: h, minute: m || 0 }) }} />}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {words && <span data-testid="schedule-words">{words}</span>}
        {!ctx.disabled && <Button type="button" size="xs" variant="ghost" onClick={() => { if (custom && cron && !parseCron(cron)) onChange('0 9 * * *'); setCustom(!custom) }}>{custom ? 'Simple schedule' : 'Custom (cron)'}</Button>}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- conditions

/** A condition: rules in words; the document's own fields for document conditions, the event's for waits. */
export function ConditionWidget({ id, value, onChange, ctx, schema, label, invalid }: WidgetProps) {
  const p = useProject()
  const relative = !!schema['x-relative']
  const types = relative ? strs(ctx.siblings?.types ?? ctx.siblings?.type) : []
  const own = useMemo(() => (relative ? { id: 'own', title: 'The document’s fields', entries: ownFieldEntries(p.schema, types) } : null), [relative, p.schema, types.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const event = useEventGroup(schema['x-event'] && isRec(ctx.siblings?.event) ? ctx.siblings!.event as Rec : null)
  return <ConditionBuilder id={id} value={value} onChange={onChange} label={label} disabled={ctx.disabled} ownFields={own} extraGroups={event ? [event] : []} completions={ctx.completions} invalid={invalid}
    emptyText={schema['x-event'] ? 'No rules: any such event wakes it.' : relative ? 'No rules: every document.' : 'No rules: it always applies.'} />
}
function useEventGroup(event: Rec | null) {
  const b = useContext(BuilderCtx)
  const p = useProject()
  const key = JSON.stringify(event ?? null)
  return useMemo(() => (b && event && typeof event.type === 'string' ? eventGroup(event as unknown as Def['trigger'], b.def, b.stepTypes, b.triggerTypes, p.schema) : null), [key, b?.def, b?.stepTypes, b?.triggerTypes, p.schema]) // eslint-disable-line react-hooks/exhaustive-deps
}
