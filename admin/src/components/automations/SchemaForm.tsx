// TES-281: a form generated from a JSON Schema (a step type's withSchema, a trigger type's schema, a manual trigger's input).
// Every field can hold a fixed value, a GROQ expression ({ expr }) or, where the schema marks it with "x-secret", a secret
// reference ({ secret }). "x-expr-only" fields are always expressions; "x-groq" strings are GROQ text edited with completion.
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { KeyRound, Plus, SquareFunction, Type, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CodeEditor } from '@/components/app/CodeEditor'
import { durationText, formatDuration, parseDuration, type DurationUnit, type SecretInfo, type ValidationIssue } from '@/lib/automations'
import { cn } from '@/lib/utils'
import { ExpressionEditor } from './ExpressionEditor'
import type { Completion } from './graph'

export interface JsonSchema {
  type?: string | string[]; title?: string; description?: string; enum?: unknown[]; default?: unknown; format?: string; pattern?: string
  properties?: Record<string, JsonSchema>; required?: string[]; items?: JsonSchema; additionalProperties?: boolean | JsonSchema
  minimum?: number; maximum?: number; maxLength?: number; 'x-secret'?: boolean; 'x-expr-only'?: boolean; 'x-groq'?: boolean; 'x-multiline'?: boolean; 'x-literal'?: boolean
  propertyNames?: { pattern?: string }; examples?: unknown[]
}
export interface FormCtx {
  /** DOM id prefix: the node id. Fields get fieldDomId(prefix, path), so a validation issue can focus them. */
  idPrefix: string
  completions: Completion[]
  secrets?: SecretInfo[]
  onNewSecret?: () => void
  issues?: ValidationIssue[]
  /** Path prefix of these values in the definition ("with" for steps, "" for the trigger). */
  pathPrefix: string
  /** Literal values only (the run dialog asks a person for input; no expressions). */
  literalOnly?: boolean
  disabled?: boolean
  /** Hand-made editors for some fields, by full path ("with.assignees"); they replace the generated field. */
  fields?: Record<string, CustomField>
}
export interface CustomFieldProps { name: string; schema: JsonSchema; value: unknown; onChange: (v: unknown) => void; required?: boolean; ctx: FormCtx }
export type CustomField = ComponentType<CustomFieldProps>

export const fieldDomId = (node: string, path: string) => `af-${node}-${path}`.replace(/[^\w-]+/g, '-')
type Mode = 'value' | 'expr' | 'secret'
const modeOf = (v: unknown): Mode => (v && typeof v === 'object' && !Array.isArray(v) ? ('expr' in v ? 'expr' : 'secret' in v ? 'secret' : 'value') : 'value')
const typeOf = (s: JsonSchema) => (Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type)
const allowsSecret = (s: JsonSchema) => !!s['x-secret'] || s.format === 'secret'
const humanize = (k: string) => k.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_.]/g, ' ').replace(/^./, (c) => c.toUpperCase())

/** All properties of an object schema as fields. */
export function SchemaFields({ schema, value, onChange, ctx, omit = [] }: {
  schema: JsonSchema; value: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void; ctx: FormCtx; omit?: string[]
}) {
  const props = Object.entries(schema.properties ?? {}).filter(([k]) => !omit.includes(k))
  const required = new Set(schema.required ?? [])
  const set = (k: string, v: unknown) => {
    const next = { ...value }
    if (v === undefined) delete next[k]; else next[k] = v
    onChange(next)
  }
  // An open map (no properties, additionalProperties: a schema), e.g. the set step's variables: name → value rows.
  if (!props.length && schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    return <MapFields schema={schema} value={value} onChange={onChange} ctx={ctx} />
  }
  // Keys the schema does not describe (written by hand or by an agent) stay editable as JSON.
  const extra = Object.keys(value).filter((k) => !(k in (schema.properties ?? {})) && !omit.includes(k))
  if (!props.length && !extra.length) return <p className="text-sm text-muted-foreground">This has no settings.</p>
  return (
    <div className="space-y-4">
      {props.map(([k, s]) => {
        const Custom = ctx.fields?.[ctx.pathPrefix ? `${ctx.pathPrefix}.${k}` : k]
        return Custom ? <Custom key={k} name={k} schema={s} required={required.has(k)} value={value[k]} onChange={(v) => set(k, v)} ctx={ctx} />
          : <ValueField key={k} name={k} schema={s} required={required.has(k)} value={value[k]} onChange={(v) => set(k, v)} ctx={ctx} />
      })}
      {extra.map((k) => <ValueField key={k} name={k} schema={{ description: 'Not described by the step type' }} value={value[k]} onChange={(v) => set(k, v)} ctx={ctx} />)}
    </div>
  )
}

export function ValueField({ name, schema, value, onChange, required, ctx }: {
  name: string; schema: JsonSchema; value: unknown; onChange: (v: unknown) => void; required?: boolean; ctx: FormCtx
}) {
  const path = ctx.pathPrefix ? `${ctx.pathPrefix}.${name}` : name
  const id = fieldDomId(ctx.idPrefix, path)
  const issues = (ctx.issues ?? []).filter((i) => i.path === path || i.path.startsWith(path + '.') || i.path.startsWith(path + '['))
  const exprOnly = !!schema['x-expr-only'] && !ctx.literalOnly
  // x-literal: the engine takes no expression here (types, GROQ text, timeouts), so the mode menu is hidden.
  const literal = !!schema['x-literal'] && !exprOnly
  const mode: Mode = exprOnly ? 'expr' : modeOf(value)
  const label = schema.title ?? humanize(name)
  const descId = schema.description || issues.length ? `${id}-desc` : undefined
  const setMode = (m: Mode) => {
    if (m === mode) return
    if (m === 'expr') onChange({ expr: value === undefined || value === null ? '' : typeof value === 'string' ? JSON.stringify(value) : modeOf(value) === 'value' ? JSON.stringify(value) : '' })
    else if (m === 'secret') onChange({ secret: ctx.secrets?.[0]?.name ?? '' })
    else onChange(undefined)
  }
  let control: ReactNode
  if (mode === 'expr') {
    const expr = (value as { expr?: string } | undefined)?.expr ?? ''
    control = <ExpressionEditor id={id} label={label} value={expr} onChange={(v) => onChange({ expr: v })} completions={ctx.completions} invalid={issues.some((i) => i.level === 'error')} describedBy={descId}
      placeholder={exprOnly ? 'e.g. $trigger.document.stock < 5' : 'GROQ, e.g. $trigger.document.title'} />
  } else if (mode === 'secret') {
    control = <SecretSelect id={id} value={(value as { secret?: string }).secret ?? ''} onChange={(s) => onChange({ secret: s })} ctx={ctx} />
  } else control = <Literal id={id} path={path} schema={schema} value={value} onChange={onChange} ctx={ctx} label={label} describedBy={descId} invalid={issues.some((i) => i.level === 'error')} />

  return (
    <div className="space-y-1.5" data-field={path}>
      <div className="flex min-h-6 items-center gap-2">
        <Label htmlFor={id} className="min-w-0 flex-1 truncate">{label}{required && <span className="text-destructive" aria-hidden> *</span>}{required && <span className="sr-only"> (required)</span>}</Label>
        {!exprOnly && !literal && !ctx.literalOnly && <ModeMenu mode={mode} onMode={setMode} secret={allowsSecret(schema) || mode === 'secret'} label={label} disabled={ctx.disabled} />}
      </div>
      {control}
      {(schema.description || issues.length > 0) && (
        <div id={descId} className="space-y-0.5 text-xs">
          {issues.map((i, n) => <p key={n} className={i.level === 'error' ? 'text-destructive' : 'text-amber-700 dark:text-amber-400'}>{i.message}{i.hint ? ` · ${i.hint}` : ''}</p>)}
          {schema.description && <p className="text-muted-foreground">{schema.description}</p>}
        </div>
      )}
    </div>
  )
}

function ModeMenu({ mode, onMode, secret, label, disabled }: { mode: Mode; onMode: (m: Mode) => void; secret: boolean; label: string; disabled?: boolean }) {
  const Icon = mode === 'expr' ? SquareFunction : mode === 'secret' ? KeyRound : Type
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="xs" disabled={disabled} className={cn('h-6 gap-1 px-1.5 text-xs font-normal text-muted-foreground', mode !== 'value' && 'text-foreground')} aria-label={`${label}: value mode`} data-testid="value-mode">
          <Icon className="size-3" />{mode === 'expr' ? 'Expression' : mode === 'secret' ? 'Secret' : 'Fixed'}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuRadioGroup value={mode} onValueChange={(v) => onMode(v as Mode)}>
          <DropdownMenuRadioItem value="value"><Type />Fixed value</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="expr"><SquareFunction />Expression (GROQ)</DropdownMenuRadioItem>
          {secret && <DropdownMenuRadioItem value="secret"><KeyRound />Secret</DropdownMenuRadioItem>}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SecretSelect({ id, value, onChange, ctx }: { id: string; value: string; onChange: (v: string) => void; ctx: FormCtx }) {
  const names = (ctx.secrets ?? []).map((s) => s.name)
  const missing = value && !names.includes(value)
  return (
    <div className="space-y-1">
      <Select value={value || undefined} onValueChange={(v) => (v === '__new' ? ctx.onNewSecret?.() : onChange(v))} disabled={ctx.disabled}>
        <SelectTrigger id={id} className="w-full font-mono text-xs"><KeyRound className="size-3.5 opacity-60" /><SelectValue placeholder="Choose a secret" /></SelectTrigger>
        <SelectContent>
          {[...names, ...(missing ? [value] : [])].map((n) => <SelectItem key={n} value={n} className="font-mono text-xs">{n}{n === value && missing ? ' (missing)' : ''}</SelectItem>)}
          {ctx.onNewSecret && <><SelectSeparator /><SelectItem value="__new"><Plus />New secret…</SelectItem></>}
        </SelectContent>
      </Select>
      {missing && <p className="text-xs text-amber-700 dark:text-amber-400">The secret {value} does not exist yet. Add it in the Secrets tab before enabling.</p>}
    </div>
  )
}

function Literal({ id, path, schema, value, onChange, ctx, label, describedBy, invalid }: {
  id: string; path: string; schema: JsonSchema; value: unknown; onChange: (v: unknown) => void; ctx: FormCtx; label: string; describedBy?: string; invalid?: boolean
}) {
  const t = typeOf(schema)
  const common = { id, 'aria-describedby': describedBy, 'aria-invalid': invalid || undefined, disabled: ctx.disabled }
  if (schema.enum?.length) {
    return (
      <Select value={value === undefined || value === null ? '__unset' : String(value)} onValueChange={(v) => onChange(v === '__unset' ? undefined : schema.enum!.find((e) => String(e) === v))} disabled={ctx.disabled}>
        <SelectTrigger {...common} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="__unset"><span className="text-muted-foreground">{schema.default !== undefined ? `Default (${String(schema.default)})` : 'Not set'}</span></SelectItem>
          {schema.enum.map((e) => <SelectItem key={String(e)} value={String(e)}>{String(e)}</SelectItem>)}
        </SelectContent>
      </Select>
    )
  }
  if (t === 'boolean') {
    const on = value === undefined ? !!schema.default : !!value
    return <div className="flex h-9 items-center"><Switch {...common} checked={on} onCheckedChange={(v) => onChange(v)} aria-label={label} /></div>
  }
  if (t === 'number' || t === 'integer') {
    return <Input {...common} type="number" inputMode={t === 'integer' ? 'numeric' : 'decimal'} min={schema.minimum} max={schema.maximum} step={t === 'integer' ? 1 : 'any'}
      placeholder={schema.default !== undefined ? String(schema.default) : undefined} value={typeof value === 'number' ? String(value) : ''}
      onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />
  }
  if (t === 'string') {
    const v = typeof value === 'string' ? value : ''
    if (schema['x-groq'] && !ctx.literalOnly) return <ExpressionEditor id={id} label={label} value={v} onChange={(x) => onChange(x || undefined)} completions={ctx.completions} invalid={invalid} describedBy={describedBy} placeholder="GROQ" />
    // Long text (an email body, a prompt, a note) gets room and keeps its line breaks: the schema says so with
    // x-multiline, or allows 1,000 characters or more.
    const long = !schema.format && !schema.enum && (schema.maxLength ?? 0) >= 1000
    if (schema['x-multiline'] || long) return <Textarea {...common} value={v} onChange={(e) => onChange(e.target.value || undefined)} rows={long ? 8 : 4} className="max-h-[60vh] resize-y" />
    if (schema.format === 'duration') return <DurationInput {...common} value={v} onChange={onChange} placeholder={typeof schema.default === 'string' ? schema.default : undefined} label={label} />
    if (schema.format === 'date') return <DateTimeInput {...common} aria-invalid={invalid || undefined} value={v} onChange={(x) => onChange(x || undefined)} />
    return <Input {...common} type={schema.format === 'email' ? 'email' : schema.format === 'uri' ? 'url' : 'text'} value={v} placeholder={schema.format === 'date-time' ? '2026-12-31T09:00:00Z' : schema.default !== undefined ? String(schema.default) : undefined}
      onChange={(e) => onChange(e.target.value || undefined)} />
  }
  if (t === 'array' && schema.items?.enum?.length) {
    const list = Array.isArray(value) ? value as string[] : (schema.default as string[] | undefined) ?? []
    return (
      <div id={id} role="group" aria-label={label} className="flex flex-wrap gap-1.5">
        {schema.items.enum.map((opt) => {
          const on = list.includes(String(opt))
          return <Button key={String(opt)} type="button" size="xs" variant={on ? 'secondary' : 'outline'} aria-pressed={on} disabled={ctx.disabled}
            className={cn('font-normal', on && 'border border-primary/30')} onClick={() => onChange(on ? list.filter((x) => x !== opt) : [...list, String(opt)])}>{String(opt)}</Button>
        })}
      </div>
    )
  }
  if (t === 'array' && (!schema.items || ['string', 'number', 'integer'].includes(typeOf(schema.items) ?? '') || (!typeOf(schema.items) && !schema.items.properties))) {
    return <TagsInput id={id} value={Array.isArray(value) ? value as (string | number)[] : []} onChange={(v) => onChange(v.length ? v : undefined)} numeric={!!schema.items && typeOf(schema.items) !== 'string'} disabled={ctx.disabled} label={label} />
  }
  if (t === 'object' && schema.properties && Object.keys(schema.properties).length) {
    const v = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
    return (
      <fieldset className="space-y-3 rounded-md border p-3">
        <legend className="sr-only">{label}</legend>
        <SchemaFields schema={schema} value={v} onChange={(x) => onChange(Object.keys(x).length ? x : undefined)} ctx={{ ...ctx, pathPrefix: path }} />
      </fieldset>
    )
  }
  return <JsonValue id={id} value={value} onChange={onChange} label={label} describedBy={describedBy} disabled={ctx.disabled} />
}

/** Any JSON value; commits only when the text parses. */
export function JsonValue({ id, value, onChange, label, describedBy, disabled, minHeight = 72 }: { id: string; value: unknown; onChange: (v: unknown) => void; label: string; describedBy?: string; disabled?: boolean; minHeight?: number }) {
  const fmt = (v: unknown) => (v === undefined ? '' : JSON.stringify(v, null, 2))
  const [text, setText] = useState(() => fmt(value))
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    // Follow outside changes (undo, JSON tab) unless the text already means the same value.
    try { if (JSON.stringify(text.trim() ? JSON.parse(text) : undefined) === JSON.stringify(value)) return } catch { /* differs */ }
    setText(fmt(value)); setError(null)
  }, [JSON.stringify(value)]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-1">
      <CodeEditor id={id} lang="json" label={label} value={text} minHeight={minHeight} invalid={!!error} describedBy={describedBy}
        onChange={(t) => {
          if (disabled) return
          setText(t)
          if (!t.trim()) { setError(null); onChange(undefined); return }
          try { onChange(JSON.parse(t)); setError(null) } catch (e) { setError((e as Error).message) }
        }} />
      {error && <p className="text-xs text-destructive">Not valid JSON yet: {error}</p>}
    </div>
  )
}

function TagsInput({ id, value, onChange, numeric, disabled, label }: { id: string; value: (string | number)[]; onChange: (v: (string | number)[]) => void; numeric?: boolean; disabled?: boolean; label: string }) {
  const [draft, setDraft] = useState('')
  const add = () => {
    const parts = draft.split(',').map((s) => s.trim()).filter(Boolean)
    if (!parts.length) return
    onChange([...value, ...parts.map((p) => (numeric && !Number.isNaN(Number(p)) ? Number(p) : p))])
    setDraft('')
  }
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-1 rounded-md border bg-background px-1.5 py-1 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
      {value.map((v, i) => (
        <Badge key={`${v}-${i}`} variant="secondary" className="gap-1 pr-0.5 font-normal">
          {String(v)}
          <button type="button" disabled={disabled} className="rounded-sm p-0.5 hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((_, j) => j !== i))}><X className="size-3" /></button>
        </Badge>
      ))}
      <input id={id} value={draft} disabled={disabled} onChange={(e) => setDraft(e.target.value)} onBlur={add} aria-label={label}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add() } else if (e.key === 'Backspace' && !draft && value.length) onChange(value.slice(0, -1)) }}
        placeholder={value.length ? '' : 'Type and press Enter'} className="h-7 min-w-24 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground" />
    </div>
  )
}

/** Name → value rows for an open object (the set step's variables, headers, query parameters). */
function MapFields({ schema, value, onChange, ctx }: { schema: JsonSchema; value: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void; ctx: FormCtx }) {
  const [name, setName] = useState('')
  const pattern = schema.propertyNames?.pattern ? new RegExp(schema.propertyNames.pattern) : null
  const keys = Object.keys(value)
  const n = name.trim()
  const error = n && pattern && !pattern.test(n) ? 'Start with a letter; letters, digits and _ only.' : n && n in value ? 'This name exists.' : null
  const add = () => { if (!n || error) return; onChange({ ...value, [n]: '' }); setName('') }
  const item = schema.additionalProperties as JsonSchema
  return (
    <div className="space-y-3">
      {schema.description && <p className="text-xs text-muted-foreground">{schema.description}</p>}
      {keys.map((k) => (
        <div key={k} className="relative rounded-md border p-3 pt-2">
          {!ctx.disabled && <Button type="button" size="icon-sm" variant="ghost" className="absolute top-1 right-1 size-6" aria-label={`Remove ${k}`} onClick={() => { const next = { ...value }; delete next[k]; onChange(next) }}><X /></Button>}
          <ValueField name={k} schema={{ ...item, title: k }} value={value[k]} onChange={(v) => onChange({ ...value, [k]: v === undefined ? '' : v })} ctx={ctx} />
        </div>
      ))}
      {!keys.length && <p className="text-sm text-muted-foreground">Nothing set yet.</p>}
      {!ctx.disabled && (
        <div className="space-y-1">
          <div className="flex gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add() } }} placeholder="Name, e.g. isVip" aria-label="New name" className="h-8" aria-invalid={!!error || undefined} />
            <Button type="button" size="sm" variant="outline" onClick={add} disabled={!n || !!error}><Plus />Add</Button>
          </div>
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
      )}
    </div>
  )
}

const UNITS: { id: DurationUnit; label: string }[] = [{ id: 'M', label: 'minutes' }, { id: 'H', label: 'hours' }, { id: 'D', label: 'days' }, { id: 'W', label: 'weeks' }]
/** An ISO 8601 duration as a number and a unit (P7D = 7 days); other durations ("P1DT2H") stay editable as text. */
function DurationInput({ id, value, onChange, placeholder, label, disabled, ...aria }: {
  id: string; value: string; onChange: (v: string | undefined) => void; placeholder?: string; label: string; disabled?: boolean; 'aria-describedby'?: string; 'aria-invalid'?: boolean
}) {
  const parsed = parseDuration(value)
  const [unit, setUnit] = useState<DurationUnit>(parsed?.unit ?? parseDuration(placeholder)?.unit ?? 'D')
  const [raw, setRaw] = useState(!!value && !parsed)
  useEffect(() => { if (parsed) setUnit(parsed.unit) }, [parsed?.unit]) // eslint-disable-line react-hooks/exhaustive-deps
  if (raw) return (
    <div className="flex gap-2">
      <Input id={id} {...aria} disabled={disabled} className="font-mono text-xs" value={value} placeholder={placeholder ?? 'P1D'} onChange={(e) => onChange(e.target.value || undefined)} />
      {(!value || parseDuration(value)) && <Button type="button" size="sm" variant="ghost" onClick={() => setRaw(false)}>Simple</Button>}
    </div>
  )
  return (
    <div className="flex gap-2">
      <Input id={id} {...aria} disabled={disabled} type="number" inputMode="numeric" min={1} className="w-24" value={parsed ? String(parsed.n) : ''}
        placeholder={parseDuration(placeholder) ? String(parseDuration(placeholder)!.n) : undefined}
        onChange={(e) => onChange(e.target.value === '' || Number(e.target.value) < 1 ? undefined : formatDuration(Math.round(Number(e.target.value)), unit))} />
      <Select value={unit} onValueChange={(u) => { setUnit(u as DurationUnit); if (parsed) onChange(formatDuration(parsed.n, u as DurationUnit)) }} disabled={disabled}>
        <SelectTrigger className="w-32" aria-label={`${label}: unit`}><SelectValue /></SelectTrigger>
        <SelectContent>{UNITS.map((u) => <SelectItem key={u.id} value={u.id}>{u.label}</SelectItem>)}</SelectContent>
      </Select>
      <Button type="button" size="sm" variant="ghost" className="text-xs text-muted-foreground" onClick={() => setRaw(true)} title="Type an ISO 8601 duration such as P1DT12H">ISO</Button>
      {!value && placeholder && <span className="self-center text-xs text-muted-foreground max-sm:hidden">Default {durationText(placeholder)}</span>}
    </div>
  )
}
