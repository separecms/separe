// TES-281: a form generated from a JSON Schema (a step type's withSchema, a trigger type's schema, a manual trigger's input).
// TES-857: each field gets the editor its schema names ("x-ui": people, a document, a type's fields, a schedule, a
// condition…, Widgets.tsx); text fields take values as chips (values-ui.tsx); "x-advanced" fields sit under More options.
// GROQ expressions ({ expr }) and secrets ({ secret }) stay available: a value an agent wrote shows as it is, and More
// options › Expressions offers them on every field. "x-expr-only" fields are always expressions.
import { DateTimeInput } from '@/components/app/DateTimeInput'
import { sentenceCase } from '@/lib/labels'
import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, KeyRound, Plus, SquareFunction, Type, X } from 'lucide-react'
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
import { ValueText } from './values-ui'
import {
  ChannelWidget, ChoicesWidget, ConditionWidget, DatasetWidget, DateWidget, DocumentWidget, FieldValuesWidget, FieldWidget, LocaleWidget, MembersWidget, OffsetWidget, PageTemplateWidget,
  RecipientsWidget, ReleaseWidget, SavedActionWidget, ScheduleWidget, StatusWidget, TimezoneWidget, TypeWidget, type WidgetProps,
} from './Widgets'
import type { Completion } from './graph'

export interface JsonSchema {
  type?: string | string[]; title?: string; description?: string; enum?: unknown[]; default?: unknown; format?: string; pattern?: string
  properties?: Record<string, JsonSchema>; required?: string[]; items?: JsonSchema; additionalProperties?: boolean | JsonSchema; anyOf?: JsonSchema[]
  minimum?: number; maximum?: number; maxLength?: number; 'x-secret'?: boolean; 'x-expr-only'?: boolean; 'x-groq'?: boolean; 'x-multiline'?: boolean; 'x-literal'?: boolean
  /** TES-857: the Studio editor of the field, whether it sits under "More options", words for enum values and the sibling naming the document type. */
  'x-ui'?: string; 'x-advanced'?: boolean; 'x-labels'?: Record<string, string>; 'x-type-from'?: string; 'x-field-types'?: string[]; 'x-relative'?: boolean; 'x-event'?: boolean; 'x-condition'?: boolean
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
  /** TES-857: the object the field belongs to (a field picker reads the document type from its sibling). */
  siblings?: Record<string, unknown>
  /** TES-857: offer GROQ expressions and secrets on every field (More options › Expressions). */
  expressions?: boolean
}
export interface CustomFieldProps { name: string; schema: JsonSchema; value: unknown; onChange: (v: unknown) => void; required?: boolean; ctx: FormCtx }
export type CustomField = ComponentType<CustomFieldProps>

export const fieldDomId = (node: string, path: string) => `af-${node}-${path}`.replace(/[^\w-]+/g, '-')
type Mode = 'value' | 'expr' | 'secret'
const modeOf = (v: unknown): Mode => (v && typeof v === 'object' && !Array.isArray(v) ? ('expr' in v ? 'expr' : 'secret' in v ? 'secret' : 'value') : 'value')
const typeOf = (s: JsonSchema) => (Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type)
const allowsSecret = (s: JsonSchema) => !!s['x-secret'] || s.format === 'secret'
/** TES-857: pickers say what they hold; their agent-oriented descriptions stay out of the form. */
const QUIET_WIDGETS = new Set(['type', 'types', 'formType', 'field', 'fieldList', 'fields', 'channel', 'duration', 'offset', 'schedule', 'document', 'condition', 'recipients', 'people', 'select', 'switch',
  'events', 'places', 'statuses', 'status', 'member', 'members', 'timezone', 'locale', 'locales', 'release', 'savedAction', 'pageTemplate', 'agent', 'dataset', 'datetime', 'perspective', 'formSchema', 'event', 'button'])
const isAdvanced = (s: JsonSchema) => !!s['x-advanced']

/** All properties of an object schema as fields. `part` picks the everyday fields or those under More options. */
export function SchemaFields({ schema, value, onChange, ctx, omit = [], part = 'all' }: {
  schema: JsonSchema; value: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void; ctx: FormCtx; omit?: string[]; part?: 'basic' | 'advanced' | 'all'
}) {
  const required = new Set(schema.required ?? [])
  const props = Object.entries(schema.properties ?? {}).filter(([k, s]) => !omit.includes(k) && s['x-ui'] !== 'hidden'
    && (part === 'all' || (part === 'advanced') === (isAdvanced(s) && !required.has(k))))
  const set = (k: string, v: unknown) => {
    const next = { ...value }
    if (v === undefined) delete next[k]; else next[k] = v
    onChange(next)
  }
  // An open map (no properties, additionalProperties: a schema), e.g. the set step's variables: name → value rows.
  if (!props.length && part !== 'advanced' && schema.additionalProperties && typeof schema.additionalProperties === 'object' && !Object.keys(schema.properties ?? {}).length) {
    return <MapFields schema={schema} value={value} onChange={onChange} ctx={ctx} />
  }
  // Keys the schema does not describe (written by hand or by an agent) stay editable as JSON.
  const extra = part === 'basic' ? [] : Object.keys(value).filter((k) => !(k in (schema.properties ?? {})) && !omit.includes(k))
  if (!props.length && !extra.length) return part === 'all' ? <p className="text-sm text-muted-foreground">This has no settings.</p> : null
  const inner = { ...ctx, siblings: value }
  return (
    <div className="space-y-5">
      {props.map(([k, s]) => {
        const Custom = ctx.fields?.[ctx.pathPrefix ? `${ctx.pathPrefix}.${k}` : k]
        return Custom ? <Custom key={k} name={k} schema={s} required={required.has(k)} value={value[k]} onChange={(v) => set(k, v)} ctx={inner} />
          : <ValueField key={k} name={k} schema={s} required={required.has(k)} value={value[k]} onChange={(v) => set(k, v)} ctx={inner} />
      })}
      {extra.map((k) => <ValueField key={k} name={k} schema={{ description: 'Not described by the step type' }} value={value[k]} onChange={(v) => set(k, v)} ctx={inner} />)}
    </div>
  )
}

/** Does a schema have fields under More options? */
export const hasAdvancedFields = (schema: JsonSchema | undefined) => Object.entries(schema?.properties ?? {}).some(([k, s]) => isAdvanced(s) && !(schema?.required ?? []).includes(k) && s['x-ui'] !== 'hidden')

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
  const label = schema.title ?? sentenceCase(name)
  const widget = schema['x-ui']
  const showDescription = !!schema.description && !QUIET_WIDGETS.has(widget ?? '') && schema.description.replace(/\.$/, '').toLowerCase() !== label.toLowerCase()
  const descId = showDescription || issues.length ? `${id}-desc` : undefined
  // TES-857: an empty required field is a gap to fill, not a mistake: it says so quietly and is not marked red.
  const invalid = issues.some((i) => i.level === 'error' && i.code !== 'missing_field')
  const setMode = (m: Mode) => {
    if (m === mode) return
    if (m === 'expr') onChange({ expr: value === undefined || value === null ? '' : typeof value === 'string' ? JSON.stringify(value) : modeOf(value) === 'value' ? JSON.stringify(value) : '' })
    else if (m === 'secret') onChange({ secret: ctx.secrets?.[0]?.name ?? '' })
    else onChange(undefined)
  }
  let control: ReactNode
  if (mode === 'expr') {
    const expr = (value as { expr?: string } | undefined)?.expr ?? ''
    control = (
      <div className="space-y-1">
        <ExpressionEditor id={id} label={label} value={expr} onChange={(v) => onChange({ expr: v })} completions={ctx.completions} invalid={invalid} describedBy={descId}
          placeholder={exprOnly ? 'e.g. $trigger.document.stock < 5' : 'GROQ, e.g. $trigger.document.title'} />
        {!exprOnly && !ctx.disabled && <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={() => onChange(undefined)}>Use a simple value instead</Button>}
      </div>
    )
  } else if (mode === 'secret') {
    control = (
      <div className="space-y-1">
        <SecretSelect id={id} value={(value as { secret?: string }).secret ?? ''} onChange={(s) => onChange({ secret: s })} ctx={ctx} />
        {!ctx.disabled && <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={() => onChange(undefined)}>Type the value instead</Button>}
      </div>
    )
  } else control = <Literal id={id} name={name} path={path} schema={schema} value={value} onChange={onChange} ctx={ctx} label={label} describedBy={descId} invalid={invalid} required={required} />

  const secretToggle = !ctx.literalOnly && !ctx.expressions && allowsSecret(schema) && mode === 'value' && !ctx.disabled
  const menu = !exprOnly && !literal && !ctx.literalOnly && ctx.expressions && widget !== 'condition'
  const help = (showDescription || issues.length > 0) && (
    <div id={descId} className="space-y-0.5 text-xs">
      {issues.map((i, n) => i.code === 'missing_field'
        ? <p key={n} className="text-muted-foreground">Fill this in to finish the step.</p>
        // A rule being built has gaps for a moment: say what is missing, without the red of a mistake.
        : i.code === 'invalid_condition' && widget === 'condition' && typeof value !== 'string' ? <p key={n} className="text-muted-foreground">{issueText(i)}</p>
        : <p key={n} className={i.level === 'error' ? 'text-destructive' : 'text-amber-700 dark:text-amber-400'}>{issueText(i)}</p>)}
      {showDescription && <p className="text-muted-foreground">{schema.description}</p>}
    </div>
  )
  // A yes/no setting reads as one line: the words, then the switch.
  if (mode === 'value' && (widget === 'switch' || (!widget && typeOf(schema) === 'boolean' && !schema.enum))) {
    const on = value === undefined ? !!schema.default : !!value
    return (
      <div className="space-y-1.5" data-field={path}>
        <div className="flex items-center justify-between gap-4 rounded-lg border px-3 py-2.5">
          <Label htmlFor={id} className="min-w-0 flex-1 flex-col items-start gap-0.5"><span>{label}</span>{showDescription && <span className="text-xs font-normal text-muted-foreground">{schema.description}</span>}</Label>
          <Switch id={id} checked={on} onCheckedChange={(v) => onChange(v === !!schema.default && !required ? undefined : v)} disabled={ctx.disabled} aria-describedby={descId} />
        </div>
        {issues.length > 0 && help}
      </div>
    )
  }
  return (
    <div className="space-y-1.5" data-field={path}>
      <div className="flex min-h-6 items-center gap-2">
        <Label htmlFor={id} className="min-w-0 flex-1 truncate">{label}{required && <span className="text-destructive" aria-hidden> *</span>}{required && <span className="sr-only"> (required)</span>}</Label>
        {secretToggle && <Button type="button" size="xs" variant="ghost" className="h-6 gap-1 px-1.5 text-xs font-normal text-muted-foreground" onClick={() => setMode('secret')} title="Use a stored secret (an API key, a token)"><KeyRound className="size-3" />Use a secret</Button>}
        {menu && <ModeMenu mode={mode} onMode={setMode} secret={allowsSecret(schema) || mode === 'secret'} label={label} disabled={ctx.disabled} />}
      </div>
      {control}
      {help}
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

const WIDGETS: Record<string, ComponentType<WidgetProps>> = {
  recipients: RecipientsWidget, people: RecipientsWidget, member: MembersWidget, members: MembersWidget, document: DocumentWidget,
  type: TypeWidget, types: TypeWidget, formType: TypeWidget, field: FieldWidget, fieldList: FieldWidget, fields: FieldValuesWidget,
  channel: ChannelWidget, release: ReleaseWidget, savedAction: SavedActionWidget, pageTemplate: PageTemplateWidget,
  locale: LocaleWidget, locales: LocaleWidget, status: StatusWidget, statuses: StatusWidget, timezone: TimezoneWidget, dataset: DatasetWidget,
  events: ChoicesWidget, places: ChoicesWidget, datetime: DateWidget, offset: OffsetWidget, schedule: ScheduleWidget, condition: ConditionWidget,
}

function Literal({ id, name, path, schema, value, onChange, ctx, label, describedBy, invalid, required }: {
  id: string; name: string; path: string; schema: JsonSchema; value: unknown; onChange: (v: unknown) => void; ctx: FormCtx; label: string; describedBy?: string; invalid?: boolean; required?: boolean
}) {
  const widget = schema['x-ui']
  // The run dialog asks a person for input: plain controls, no values to insert.
  const W = widget && !ctx.literalOnly ? WIDGETS[widget] : undefined
  if (W) return <W id={id} path={path} name={name} schema={schema} value={value} onChange={onChange} ctx={ctx} label={label} describedBy={describedBy} invalid={invalid} required={required} />
  const t = typeOf(schema)
  const common = { id, 'aria-describedby': describedBy, 'aria-invalid': invalid || undefined, disabled: ctx.disabled }
  // A literal example from the schema (a plugin's `examples`) is the placeholder when there is no default.
  const example = Array.isArray(schema.examples) && (typeof schema.examples[0] === 'string' || typeof schema.examples[0] === 'number') ? String(schema.examples[0]) : undefined
  if (widget === 'duration' || schema.format === 'duration') return <DurationInput {...common} value={typeof value === 'string' ? value : ''} onChange={onChange} placeholder={typeof schema.default === 'string' ? schema.default : undefined} label={label} />
  if (schema.enum?.length) {
    const words = schema['x-labels'] ?? {}
    return (
      <Select value={value === undefined || value === null ? '__unset' : String(value)} onValueChange={(v) => onChange(v === '__unset' ? undefined : schema.enum!.find((e) => String(e) === v))} disabled={ctx.disabled}>
        <SelectTrigger {...common} className="w-full"><SelectValue /></SelectTrigger>
        <SelectContent>
          {!required && <SelectItem value="__unset"><span className="text-muted-foreground">{schema.default !== undefined ? `Default: ${words[String(schema.default)] ?? sentenceCase(String(schema.default))}` : 'Not set'}</span></SelectItem>}
          {schema.enum.map((e) => <SelectItem key={String(e)} value={String(e)}>{words[String(e)] ?? sentenceCase(String(e))}</SelectItem>)}
        </SelectContent>
      </Select>
    )
  }
  if (t === 'boolean') {
    const on = value === undefined ? !!schema.default : !!value
    return <div className="flex h-9 items-center"><Switch {...common} checked={on} onCheckedChange={(v) => onChange(v)} aria-label={label} /></div>
  }
  if (t === 'number' || t === 'integer') {
    return <Input {...common} type="number" inputMode={t === 'integer' ? 'numeric' : 'decimal'} min={schema.minimum} max={schema.maximum} step={t === 'integer' ? 1 : 'any'} className="max-w-48"
      placeholder={schema.default !== undefined ? String(schema.default) : example !== undefined ? `e.g. ${example}` : undefined} value={typeof value === 'number' ? String(value) : ''}
      onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />
  }
  if (widget === 'groq' || (schema['x-groq'] && !ctx.literalOnly)) {
    const v = typeof value === 'string' ? value : ''
    return <ExpressionEditor id={id} label={label} value={v} onChange={(x) => onChange(x || undefined)} completions={ctx.completions} invalid={invalid} describedBy={describedBy} placeholder="GROQ" />
  }
  if (widget === 'secret' && !ctx.literalOnly) return <SecretSelect id={id} value={typeof value === 'string' ? value : ''} onChange={(x) => onChange(x || undefined)} ctx={ctx} />
  if (widget === 'json') return <JsonValue id={id} value={value} onChange={onChange} label={label} describedBy={describedBy} disabled={ctx.disabled} />
  if (widget === 'keyValue') {
    const v = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
    return <MapFields schema={{ ...schema, additionalProperties: typeof schema.additionalProperties === 'object' ? schema.additionalProperties : { type: 'string' } }} value={v} onChange={(x) => onChange(Object.keys(x).length ? x : undefined)} ctx={{ ...ctx, pathPrefix: path }} />
  }
  if (t === 'string' || widget === 'text' || widget === 'textarea' || (Array.isArray(schema.anyOf) && typeof value === 'string')) {
    // TES-934: a stored value that is not text (an agent wrote an object or a list) opens as it is: a text field would show
    // it as empty, and the first key would replace it.
    if (value !== undefined && value !== null && typeof value !== 'string') {
      return (
        <div className="space-y-1" data-testid="value-not-text">
          <JsonValue id={id} value={value} onChange={onChange} label={label} describedBy={describedBy} disabled={ctx.disabled} />
          {!ctx.disabled && <Button type="button" size="xs" variant="ghost" className="text-muted-foreground" onClick={() => onChange(undefined)}>Type the text instead</Button>}
        </div>
      )
    }
    const v = typeof value === 'string' ? value : ''
    // Long text (an email body, a prompt, a note) gets room and keeps its line breaks.
    const long = widget === 'textarea' || !!schema['x-multiline'] || (!schema.format && (schema.maxLength ?? 0) >= 1000)
    if (schema.format === 'date' && !widget) return <DateTimeInput {...common} aria-invalid={invalid || undefined} value={v} onChange={(x) => onChange(x || undefined)} />
    if (ctx.literalOnly || schema['x-literal']) {
      if (long) return <Textarea {...common} value={v} onChange={(e) => onChange(e.target.value || undefined)} rows={6} className="max-h-[60vh] resize-y" />
      return <Input {...common} type={schema.format === 'email' ? 'email' : schema.format === 'uri' ? 'url' : 'text'} value={v} placeholder={schema.default !== undefined ? String(schema.default) : example !== undefined ? `e.g. ${example}` : undefined} onChange={(e) => onChange(e.target.value || undefined)} />
    }
    return <ValueText id={id} label={label} value={v} onChange={onChange} multiline={long} rows={long ? 6 : undefined} describedBy={describedBy} invalid={invalid} disabled={ctx.disabled}
      placeholder={schema.default !== undefined ? `Default: ${String(schema.default)}` : example !== undefined ? `e.g. ${example}` : long ? 'Type, or insert values with {{' : schema.format === 'uri' ? 'https://…' : schema.format === 'email' ? 'name@example.com' : undefined} />
  }
  if (t === 'array' && schema.items?.enum?.length) return <ChoicesWidget id={id} path={path} name={name} schema={schema} value={value} onChange={onChange} ctx={ctx} label={label} />
  if (t === 'array' && (!schema.items || ['string', 'number', 'integer'].includes(typeOf(schema.items) ?? '') || (!typeOf(schema.items) && !schema.items.properties))) {
    return <TagsInput id={id} value={Array.isArray(value) ? value as (string | number)[] : []} onChange={(v) => onChange(v.length ? v : undefined)} numeric={!!schema.items && typeOf(schema.items) !== 'string'} disabled={ctx.disabled} label={label} />
  }
  // TES-857: a list of objects with described fields (a plugin's rows: name and value, label and URL) as a list of forms.
  if (t === 'array' && schema.items?.properties && Object.keys(schema.items.properties).length && !ctx.literalOnly) {
    return <ObjectList id={id} path={path} schema={schema} value={Array.isArray(value) ? value : []} onChange={(v) => onChange(v.length ? v : undefined)} ctx={ctx} label={label} />
  }
  // An open object of plain values (headers, labels, parameters) as name → value rows.
  if (t === 'object' && !Object.keys(schema.properties ?? {}).length && typeof schema.additionalProperties === 'object' && ['string', 'number', 'integer', 'boolean'].includes(typeOf(schema.additionalProperties) ?? '')) {
    const v = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
    return <MapFields schema={{ ...schema, description: undefined }} value={v} onChange={(x) => onChange(Object.keys(x).length ? x : undefined)} ctx={{ ...ctx, pathPrefix: path }} />
  }
  if (t === 'object' && schema.properties && Object.keys(schema.properties).length) {
    const v = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
    return (
      <fieldset className="space-y-4 rounded-lg border p-3">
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

/** TES-857: a list of objects as one small form each, with Add, Remove and Move up / down; values stay JSON-free. */
function ObjectList({ id, path, schema, value, onChange, ctx, label }: { id: string; path: string; schema: JsonSchema; value: unknown[]; onChange: (v: unknown[]) => void; ctx: FormCtx; label: string }) {
  const item = schema.items as JsonSchema
  const max = typeof (schema as { maxItems?: unknown }).maxItems === 'number' ? (schema as { maxItems: number }).maxItems : Infinity
  const set = (i: number, v: unknown) => onChange(value.map((x, j) => (j === i ? v : x)))
  const move = (i: number, d: -1 | 1) => { const n = [...value]; [n[i], n[i + d]] = [n[i + d], n[i]]; onChange(n) }
  const noun = item.title?.toLowerCase() || 'item'
  return (
    <div className="space-y-2" id={id} role="group" aria-label={label} data-testid="object-list">
      {!value.length && <p className="text-sm text-muted-foreground">None yet.</p>}
      <ol className="space-y-2">
        {value.map((x, i) => (
          <li key={i} className="space-y-3 rounded-lg border p-3" data-item={i}>
            <div className="flex items-center gap-1">
              <span className="flex-1 text-xs font-medium text-muted-foreground">{item.title ?? 'Item'} {i + 1}</span>
              {!ctx.disabled && <>
                <Button type="button" size="icon-sm" variant="ghost" className="size-6" disabled={i === 0} aria-label={`Move ${noun} ${i + 1} up`} onClick={() => move(i, -1)}><ArrowUp /></Button>
                <Button type="button" size="icon-sm" variant="ghost" className="size-6" disabled={i === value.length - 1} aria-label={`Move ${noun} ${i + 1} down`} onClick={() => move(i, 1)}><ArrowDown /></Button>
                <Button type="button" size="icon-sm" variant="ghost" className="size-6" aria-label={`Remove ${noun} ${i + 1}`} onClick={() => onChange(value.filter((_, j) => j !== i))}><X /></Button>
              </>}
            </div>
            {x && typeof x === 'object' && !Array.isArray(x) && !('expr' in x)
              ? <SchemaFields schema={item} value={x as Record<string, unknown>} onChange={(v) => set(i, v)} ctx={{ ...ctx, pathPrefix: `${path}[${i}]`, idPrefix: ctx.idPrefix }} />
              : <JsonValue id={`${id}-${i}`} value={x} onChange={(v) => set(i, v)} label={`${label} ${i + 1}`} disabled={ctx.disabled} />}
          </li>
        ))}
      </ol>
      {!ctx.disabled && value.length < max && <Button type="button" size="sm" variant="outline" onClick={() => onChange([...value, {}])} data-testid="object-list-add"><Plus />Add {noun}</Button>}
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
        placeholder={value.length ? '' : 'Type and press Enter'} className="h-[1.625rem] min-w-24 flex-1 bg-transparent px-1 text-sm outline-none placeholder:text-muted-foreground" />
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
/** An issue in words for a person: the message without its JSON or expression asides, the hint only when it has none. */
export function issueText(i: { message: string; hint?: string; code?: string; path?: string }): string {
  if (i.code === 'missing_field' && i.path) return `Fill in ${(i.path.split('.').pop() ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()}`
  const msg = i.message.replace(/\s*\([^)]*[":$][^)]*\)/g, '').replace(/^(steps\[\d+\]|steps\.\w+|trigger)(\.with)?\./, '')
  const hint = i.hint && !/[{}$`"]|\w+_\w+/.test(i.hint) ? ` · ${i.hint}` : ''
  return msg + hint
}

export function DurationInput({ id, value, onChange, placeholder, label, disabled, compact, ...aria }: {
  id: string; value: string; onChange: (v: string | undefined) => void; placeholder?: string; label: string; disabled?: boolean; /** Number and unit only, over the full width (a rule). */ compact?: boolean; 'aria-describedby'?: string; 'aria-invalid'?: boolean
}) {
  const parsed = parseDuration(value)
  const [unit, setUnit] = useState<DurationUnit>(parsed?.unit ?? parseDuration(placeholder)?.unit ?? 'D')
  const [raw, setRaw] = useState(!!value && !parsed)
  useEffect(() => { if (parsed) setUnit(parsed.unit) }, [parsed?.unit]) // eslint-disable-line react-hooks/exhaustive-deps
  if (raw) return (
    <div className="flex gap-2">
      <Input id={id} {...aria} disabled={disabled} className="font-mono text-xs" value={value} placeholder={placeholder ?? 'P1D'} onChange={(e) => onChange(e.target.value || undefined)} />
      {(!value || parseDuration(value)) && <Button type="button" variant="ghost" onClick={() => setRaw(false)}>Simple</Button>}
    </div>
  )
  return (
    <div className="flex gap-2">
      <Input id={id} {...aria} disabled={disabled} type="number" inputMode="numeric" min={1} className={compact ? 'w-16 shrink-0 bg-background' : 'w-24'} value={parsed ? String(parsed.n) : ''}
        placeholder={parseDuration(placeholder) ? String(parseDuration(placeholder)!.n) : undefined}
        onChange={(e) => onChange(e.target.value === '' || Number(e.target.value) < 1 ? undefined : formatDuration(Math.round(Number(e.target.value)), unit))} />
      <Select value={unit} onValueChange={(u) => { setUnit(u as DurationUnit); if (parsed) onChange(formatDuration(parsed.n, u as DurationUnit)) }} disabled={disabled}>
        <SelectTrigger className={compact ? 'min-w-0 flex-1 bg-background' : 'w-32'} aria-label={`${label}: unit`}><SelectValue /></SelectTrigger>
        <SelectContent>{UNITS.map((u) => <SelectItem key={u.id} value={u.id}>{u.label}</SelectItem>)}</SelectContent>
      </Select>
      {!compact && <Button type="button" variant="ghost" className="text-xs text-muted-foreground" onClick={() => setRaw(true)} title="Type an ISO 8601 duration such as P1DT12H">ISO</Button>}
      {!value && placeholder && <span className="self-center text-xs text-muted-foreground max-sm:hidden">Default {durationText(placeholder)}</span>}
    </div>
  )
}
