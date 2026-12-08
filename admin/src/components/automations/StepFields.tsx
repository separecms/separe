// TES-281 (0.10): hand-made fields for the step types whose `with` the generic schema form cannot edit well: who decides
// an approval (roles and people), the approval's own form (a field list or JSON Schema), and the event a waitFor step
// waits for (the trigger forms, reused). SchemaFields renders them in place of the generic field (FormCtx.fields).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronsUpDown, Plus, Trash2, UserRound, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { WAIT_EVENT_TYPES, type TriggerTypeMeta } from '@/lib/automations'
import { useAgentList } from '@/lib/ai-agents'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'
import { JsonValue, SchemaFields, fieldDomId, type CustomField, type JsonSchema } from './SchemaForm'
import { schemaPaths, type Completion } from './graph'
import { useProjectRoles, useProjectMembers } from '@/lib/queries'

const issuesAt = (issues: { path: string; message: string; level: string; hint?: string }[] | undefined, path: string) =>
  (issues ?? []).filter((i) => i.path === path || i.path.startsWith(path + '.') || i.path.startsWith(path + '['))

// ---------------------------------------------------------------- ai.agent: which custom agent (TES-551 M2)

/** The custom agents of the project as a select (their slug is stored); a typed slug while the list cannot be read. */
export const AgentField: CustomField = ({ name, value, onChange, ctx, required, schema }) => {
  const p = useProject()
  const path = `${ctx.pathPrefix}.${name}`
  const id = fieldDomId(ctx.idPrefix, path)
  const list = useAgentList(p.pid)
  const custom = (list.data?.agents ?? []).filter((a) => a.kind === 'custom')
  const v = typeof value === 'string' ? value : ''
  const current = custom.find((a) => a.slug === v || a.id === v)
  const description = current ? `${current.description ? `${current.description} ` : ''}Role ${current.role ?? '–'}, autonomy ${current.autonomy}.${current.enabled ? '' : ' It is off: runs fail until it is on.'}` : schema.description
  return (
    <FieldShell path={path} id={id} label="Agent" required={required} issues={issuesAt(ctx.issues, path)} description={description}>
      {list.data && custom.length > 0 ? (
        <Select value={current?.slug ?? (v || undefined)} onValueChange={(x) => onChange(x)} disabled={ctx.disabled}>
          <SelectTrigger id={id} className="w-full" data-testid="ai-agent-picker"><SelectValue placeholder="Choose an agent" /></SelectTrigger>
          <SelectContent>
            {v && !current && <SelectItem value={v}><span className="font-mono">{v}</span><span className="text-muted-foreground">(not found)</span></SelectItem>}
            {custom.map((a) => <SelectItem key={a.id} value={a.slug}>{a.name}<span className="font-mono text-xs text-muted-foreground">{a.slug}</span>{!a.enabled && <span className="text-xs text-muted-foreground">Off</span>}</SelectItem>)}
          </SelectContent>
        </Select>
      ) : (
        <div className="space-y-1">
          <Input id={id} value={v} onChange={(e) => onChange(e.target.value || undefined)} disabled={ctx.disabled} placeholder="seo-reviewer" className="font-mono" data-testid="ai-agent-picker-input" />
          {list.data && <p className="text-xs text-muted-foreground">No custom agent yet: create one in Settings › AI › Agents.</p>}
        </div>
      )}
    </FieldShell>
  )
}

function FieldShell({ path, id, label, description, issues, children, required }: { path: string; id: string; label: string; description?: string; issues: { message: string; level: string; hint?: string }[]; children: React.ReactNode; required?: boolean }) {
  return (
    <div className="space-y-1.5" data-field={path}>
      <Label htmlFor={id} className="min-h-6">{label}{required && <span className="text-destructive" aria-hidden> *</span>}{required && <span className="sr-only"> (required)</span>}</Label>
      {children}
      {(description || issues.length > 0) && (
        <div id={`${id}-desc`} className="space-y-0.5 text-xs">
          {issues.map((i, n) => <p key={n} className={i.level === 'error' ? 'text-destructive' : 'text-amber-700 dark:text-amber-400'}>{i.message}{i.hint ? ` · ${i.hint}` : ''}</p>)}
          {description && <p className="text-muted-foreground">{description}</p>}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- approval: who decides

const BUILTIN_ROLES = [{ id: 'owner', label: 'Owners' }, { id: 'admin', label: 'Admins' }, { id: 'editor', label: 'Editors' }, { id: 'viewer', label: 'Viewers' }]
type Assignees = { roles?: string[]; users?: string[] }

export const AssigneesField: CustomField = ({ name, value, onChange, ctx, required }) => {
  const path = `${ctx.pathPrefix}.${name}`
  const id = fieldDomId(ctx.idPrefix, path)
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Assignees
  const empty = !v.roles?.length && !v.users?.length
  return (
    <FieldShell path={path} id={id} label="Who decides" required={required} issues={issuesAt(ctx.issues, path)}
      description={empty ? 'Pick at least one role or person. Owners and admins can always decide.' : 'Owners and admins can always decide too.'}>
      <RolesPeoplePicker id={id} value={v} onChange={onChange} disabled={ctx.disabled} />
    </FieldShell>
  )
}

/** Project roles (built-in and custom) as toggles plus members from a searchable list: { roles?, users? }. */
export function RolesPeoplePicker({ id, value, onChange, disabled }: { id: string; value: Assignees; onChange: (v: Assignees | undefined) => void; disabled?: boolean }) {
  const p = useProject()
  const v = value
  const ctx = { disabled }
  const roles = v.roles ?? []
  const users = v.users ?? []
  const members = useProjectMembers(p.pid)
  const custom = useProjectRoles(p.pid)
  const roleOptions = [...BUILTIN_ROLES, ...(custom.data?.roles ?? []).map((r) => ({ id: r.name, label: r.name })) /* custom roles are matched by name */]
  const [open, setOpen] = useState(false)
  const set = (next: Assignees) => {
    const out: Assignees = {}
    if (next.roles?.length) out.roles = next.roles
    if (next.users?.length) out.users = next.users
    onChange(Object.keys(out).length ? out : undefined)
  }
  const memberName = (uid: string) => { const m = members.data?.find((x) => x.id === uid); return m?.name || m?.email || uid }
  return (
      <div className="space-y-3 rounded-md border p-3">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground" id={`${id}-roles`}>Roles</p>
          <div role="group" aria-labelledby={`${id}-roles`} className="flex flex-wrap gap-1.5">
            {roleOptions.map((r, i) => {
              const on = roles.includes(r.id)
              return <Button key={r.id} id={i === 0 ? id : undefined} type="button" size="xs" variant={on ? 'secondary' : 'outline'} aria-pressed={on} disabled={ctx.disabled}
                className={cn('font-normal', on && 'border border-primary/30')} onClick={() => set({ ...v, roles: on ? roles.filter((x) => x !== r.id) : [...roles, r.id] })} data-role={r.id}>
                {on && <Check className="size-3" />}{r.label}</Button>
            })}
            {roles.filter((r) => !roleOptions.some((o) => o.id === r)).map((r) => (
              <Badge key={r} variant="secondary" className="gap-1 font-normal">{r}<button type="button" className="rounded-sm p-0.5 hover:bg-foreground/10" aria-label={`Remove role ${r}`} onClick={() => set({ ...v, roles: roles.filter((x) => x !== r) })}><X className="size-3" /></button></Badge>
            ))}
          </div>
        </div>
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">People</p>
          {users.length > 0 && (
            <ul className="flex flex-wrap gap-1.5" aria-label="People who may decide">
              {users.map((u) => (
                <li key={u}><Badge variant="secondary" className="gap-1 pr-0.5 font-normal"><UserRound className="size-3" />{memberName(u)}
                  <button type="button" disabled={ctx.disabled} className="rounded-sm p-0.5 hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label={`Remove ${memberName(u)}`} onClick={() => set({ ...v, users: users.filter((x) => x !== u) })}><X className="size-3" /></button>
                </Badge></li>
              ))}
            </ul>
          )}
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <Button type="button" variant="outline" size="sm" className="w-full justify-between font-normal" disabled={ctx.disabled} aria-label="Add a person" data-testid="assignee-people">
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
                      const on = users.includes(m.id)
                      return (
                        <CommandItem key={m.id} value={`${m.name ?? ''} ${m.email ?? ''} ${m.id}`} onSelect={() => set({ ...v, users: on ? users.filter((x) => x !== m.id) : [...users, m.id] })}>
                          <Check className={cn('size-4', on ? 'opacity-100' : 'opacity-0')} />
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

// ---------------------------------------------------------------- approval: the form asked when deciding

type Kind = 'text' | 'long' | 'number' | 'boolean' | 'choice' | 'date'
interface Row { key: string; title: string; kind: Kind; required: boolean; choices: string[]; description?: string }
const KINDS: { id: Kind; label: string }[] = [{ id: 'text', label: 'Text' }, { id: 'long', label: 'Long text' }, { id: 'number', label: 'Number' }, { id: 'boolean', label: 'Yes / no' }, { id: 'choice', label: 'Choice' }, { id: 'date', label: 'Date' }]
const KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/

/** The rows a simple form schema is made of, or null when the schema uses more than the field list can show. */
export function rowsOf(schema: unknown): Row[] | null {
  if (schema === undefined || schema === null) return []
  const s = schema as JsonSchema
  if (typeof s !== 'object' || Array.isArray(s) || (s.type && s.type !== 'object')) return null
  const allowed = new Set(['type', 'properties', 'required', 'title', 'description', 'additionalProperties'])
  if (Object.keys(s).some((k) => !allowed.has(k))) return null
  const req = new Set(s.required ?? [])
  const out: Row[] = []
  for (const [key, f] of Object.entries(s.properties ?? {})) {
    const extra = Object.keys(f).filter((k) => !['type', 'title', 'description', 'enum', 'x-multiline', 'format'].includes(k))
    if (extra.length) return null
    const kind: Kind | null = f.enum ? (f.type === 'string' || !f.type ? 'choice' : null) : f.type === 'string' ? (f.format === 'date' ? 'date' : f['x-multiline'] ? 'long' : f.format ? null : 'text')
      : f.type === 'number' || f.type === 'integer' ? 'number' : f.type === 'boolean' ? 'boolean' : null
    if (!kind) return null
    out.push({ key, title: f.title ?? '', kind, required: req.has(key), choices: (f.enum ?? []).map(String), description: f.description })
  }
  return out
}
export function schemaOf(rows: Row[]): JsonSchema | undefined {
  if (!rows.length) return undefined
  const properties: Record<string, JsonSchema> = {}
  for (const r of rows) {
    const base: JsonSchema = { ...(r.title ? { title: r.title } : {}), ...(r.description ? { description: r.description } : {}) }
    properties[r.key] = r.kind === 'text' ? { type: 'string', ...base } : r.kind === 'long' ? { type: 'string', 'x-multiline': true, ...base }
      : r.kind === 'number' ? { type: 'number', ...base } : r.kind === 'boolean' ? { type: 'boolean', ...base }
      : r.kind === 'date' ? { type: 'string', format: 'date', ...base } : { type: 'string', enum: r.choices, ...base }
  }
  const required = rows.filter((r) => r.required).map((r) => r.key)
  return { type: 'object', properties, ...(required.length ? { required } : {}) }
}
const rowError = (r: Row, rows: Row[]) => !KEY_RE.test(r.key) ? 'Start with a letter; letters, digits and _ only.' : rows.filter((x) => x.key === r.key).length > 1 ? 'Two fields have this name.' : r.kind === 'choice' && !r.choices.length ? 'Add at least one choice.' : null

export const FormSchemaField: CustomField = ({ name, value, onChange, ctx }) => {
  const path = `${ctx.pathPrefix}.${name}`
  const id = fieldDomId(ctx.idPrefix, path)
  const parsed = useMemo(() => rowsOf(value), [JSON.stringify(value)]) // eslint-disable-line react-hooks/exhaustive-deps
  const [mode, setMode] = useState<'fields' | 'json'>(parsed ? 'fields' : 'json')
  const [rows, setRows] = useState<Row[]>(parsed ?? [])
  const emitted = useRef(JSON.stringify(value ?? null))
  // Follow outside changes (JSON tab, undo); edits made here are not echoed back into the rows.
  useEffect(() => {
    const now = JSON.stringify(value ?? null)
    if (now === emitted.current) return
    emitted.current = now
    if (parsed) setRows(parsed); else setMode('json')
  }, [value, parsed])
  const commit = (next: Row[]) => {
    setRows(next)
    if (next.some((r) => rowError(r, next))) return
    const out = schemaOf(next)
    emitted.current = JSON.stringify(out ?? null)
    onChange(out)
  }
  const patch = (i: number, p: Partial<Row>) => commit(rows.map((r, j) => (j === i ? { ...r, ...p } : r)))
  const add = () => { let n = rows.length + 1; while (rows.some((r) => r.key === `field${n}`)) n++; commit([...rows, { key: `field${n}`, title: '', kind: 'text', required: false, choices: [] }]) }
  const issues = issuesAt(ctx.issues, path)
  return (
    <FieldShell path={path} id={id} label="Form when deciding" issues={issues}
      description={mode === 'json' ? 'A JSON Schema (type object). The decision dialog shows it as a form; $steps.<id>.input holds the answers.' : 'Extra questions in the decision dialog; the answers are $steps.<id>.input. Leave empty for approve or reject with a comment.'}>
      <div className="space-y-3 rounded-md border p-3">
        <ToggleGroup type="single" size="sm" variant="outline" value={mode} onValueChange={(m) => { if (!m) return; if (m === 'fields' && !rowsOf(value)) return; setMode(m as 'fields' | 'json'); if (m === 'fields') setRows(rowsOf(value) ?? []) }} aria-label="Edit the form as">
          <ToggleGroupItem value="fields" disabled={!rowsOf(value)} title={rowsOf(value) ? undefined : 'This schema uses more than the field list can show; edit it as JSON'}>Fields</ToggleGroupItem>
          <ToggleGroupItem value="json">JSON Schema</ToggleGroupItem>
        </ToggleGroup>
        {mode === 'json' ? (
          <JsonValue id={id} value={value} onChange={(v) => { emitted.current = JSON.stringify(v ?? null); onChange(v); const r = rowsOf(v); if (r) setRows(r) }} label="Form JSON Schema" disabled={ctx.disabled} minHeight={120} />
        ) : (
          <>
            {!rows.length && <p className="text-sm text-muted-foreground">No questions yet.</p>}
            <ol className="space-y-2">
              {rows.map((r, i) => {
                const err = rowError(r, rows)
                const rid = `${id}-row${i}`
                const titleId = i === 0 ? id : `${rid}-title` // the first label input takes the field id, so a validation issue focuses it
                return (
                  <li key={i} className="space-y-2 rounded-md border bg-muted/20 p-2.5" data-form-field={r.key}>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div className="space-y-1"><Label htmlFor={titleId} className="text-xs">Label</Label><Input id={titleId} className="h-8" value={r.title} placeholder="e.g. Reason" disabled={ctx.disabled} onChange={(e) => patch(i, { title: e.target.value })} /></div>
                      <div className="space-y-1"><Label htmlFor={`${rid}-key`} className="text-xs">Name</Label><Input id={`${rid}-key`} className="h-8 font-mono text-xs" value={r.key} disabled={ctx.disabled} aria-invalid={!!err && !KEY_RE.test(r.key) || undefined} onChange={(e) => patch(i, { key: e.target.value })} /></div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Select value={r.kind} onValueChange={(k) => patch(i, { kind: k as Kind })} disabled={ctx.disabled}>
                        <SelectTrigger size="sm" className="w-36" aria-label={`Type of ${r.key}`}><SelectValue /></SelectTrigger>
                        <SelectContent>{KINDS.map((k) => <SelectItem key={k.id} value={k.id}>{k.label}</SelectItem>)}</SelectContent>
                      </Select>
                      <label className="flex items-center gap-2 text-xs"><Switch checked={r.required} onCheckedChange={(c) => patch(i, { required: c })} disabled={ctx.disabled} aria-label={`${r.key} is required`} />Required</label>
                      <Button type="button" size="icon-sm" variant="ghost" className="ml-auto" onClick={() => commit(rows.filter((_, j) => j !== i))} disabled={ctx.disabled} aria-label={`Remove ${r.key}`}><Trash2 /></Button>
                    </div>
                    {r.kind === 'choice' && (
                      <div className="space-y-1">
                        <Label htmlFor={`${rid}-choices`} className="text-xs">Choices <span className="font-normal text-muted-foreground">(comma separated)</span></Label>
                        <ChoicesInput id={`${rid}-choices`} value={r.choices} onChange={(choices) => patch(i, { choices })} disabled={ctx.disabled} />
                      </div>
                    )}
                    {err && <p className="text-xs text-destructive">{err}</p>}
                  </li>
                )
              })}
            </ol>
            <Button type="button" size="sm" variant="outline" onClick={add} disabled={ctx.disabled} data-testid="form-add-field"><Plus />Add question</Button>
          </>
        )}
      </div>
    </FieldShell>
  )
}

function ChoicesInput({ id, value, onChange, disabled }: { id: string; value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const [text, setText] = useState(value.join(', '))
  useEffect(() => { if (text.split(',').map((s) => s.trim()).filter(Boolean).join('|') !== value.join('|')) setText(value.join(', ')) }, [value.join('|')]) // eslint-disable-line react-hooks/exhaustive-deps
  return <Input id={id} className="h-8" value={text} disabled={disabled} placeholder="low, normal, high" onChange={(e) => { setText(e.target.value); onChange([...new Set(e.target.value.split(',').map((s) => s.trim()).filter(Boolean))]) }} />
}

// ---------------------------------------------------------------- waitFor: the event

/** Marks every top-level field literal: the event is matched by the engine, not evaluated per run. */
const literal = (s: JsonSchema): JsonSchema => ({ ...s, properties: Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, { ...v, 'x-literal': true }])) })

export function makeEventField(triggerTypes: TriggerTypeMeta[]): CustomField {
  return function EventField({ name, value, onChange, ctx, required }) {
    const path = `${ctx.pathPrefix}.${name}`
    const id = fieldDomId(ctx.idPrefix, `${path}.type`)
    const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>
    const type = typeof v.type === 'string' ? v.type : ''
    const meta = triggerTypes.find((t) => t.type === type)
    const options = WAIT_EVENT_TYPES.map((t) => ({ type: t, title: triggerTypes.find((m) => m.type === t)?.title ?? t }))
    const { type: _t, ...rest } = v
    const issues = issuesAt(ctx.issues, path).filter((i) => !i.path.startsWith(`${path}.`) || i.path === `${path}.type`)
    return (
      <div className="space-y-3" data-field={path}>
        <FieldShell path={`${path}.type`} id={id} label="Wait for" required={required} issues={issues} description={meta?.description}>
          <Select value={type || undefined} onValueChange={(t) => onChange({ type: t })} disabled={ctx.disabled}>
            <SelectTrigger id={id} className="w-full" data-testid="waitfor-event"><SelectValue placeholder="Choose an event" /></SelectTrigger>
            <SelectContent>{options.map((o) => <SelectItem key={o.type} value={o.type}>{o.title}</SelectItem>)}</SelectContent>
          </Select>
        </FieldShell>
        {meta && (
          <fieldset className="space-y-3 rounded-md border p-3">
            <legend className="px-1 text-xs font-medium text-muted-foreground">Which {meta.title.toLowerCase()} event</legend>
            <SchemaFields schema={literal(meta.schema as JsonSchema)} omit={['type', 'dataset', 'filter']} value={rest}
              onChange={(x) => onChange({ type, ...x })} ctx={{ ...ctx, pathPrefix: path, fields: undefined }} />
          </fieldset>
        )}
      </div>
    )
  }
}

/** $event and its fields, for the waitFor filter's GROQ completion. */
export function eventCompletions(type: unknown, triggerTypes: TriggerTypeMeta[]): Completion[] {
  const meta = triggerTypes.find((t) => t.type === type)
  const out: Completion[] = [{ label: '$event', insert: '$event', detail: meta ? `The ${meta.title.toLowerCase()} event` : 'The event', kind: 'scope' }]
  if (meta) schemaPaths(meta.scopeSchema as never, '$event', 'scope', 3, out)
  return out
}
