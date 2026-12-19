// Primitive widgets: string/url/email (lists render as a select), text, number, boolean, date, datetime, time, color, json.
// L2: prepend/append, placeholder, number step, boolean checkbox layout and labels, date bounds, colour palettes.
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { CalendarClock, Check, ExternalLink, X } from 'lucide-react'
import { validationRules, fieldTitle } from '@/lib/schema'
import { opt } from '@/lib/fieldtypes'
import { formatDateValue } from '@separecms/fields'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { WidgetProps } from './context'
import { SelectInput } from './SelectInput'
import { inheritedOf, type Inherited } from './inherited'
import { QUIET, RowAction, useAutoFocusRef, useCommitKeys } from './properties/compact'
import { browserZone, dayIn, fullDate, zoneName } from '@/lib/time'
import { DateTimeInput as DateTimeControl } from '@/components/app/DateTimeInput'

// ---------------------------------------------------------------- 0.54 (TES-443): compact presentation (variant="property")

/** A one-line text, URL or email property: quiet input; a URL gets an open button. */
function QuietText({ field, value, onChange, id, readOnly, autoFocus, type = 'text' }: WidgetProps<string> & { type?: string }) {
  const keys = useCommitKeys(value, onChange)
  const ref = useAutoFocusRef<HTMLInputElement>(autoFocus)
  return (
    <div className="group/quiet flex min-w-0 items-center">
      <input ref={ref} id={id} type={type} value={value ?? ''} readOnly={readOnly} placeholder={opt(field, 'placeholder') ?? 'Empty'} spellCheck={type === 'text'} {...keys}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)} className={QUIET} />
      {type === 'url' && value && /^(https?:|\/)/.test(value) && (
        <a href={value} target="_blank" rel="noreferrer" aria-label={`Open ${value}`} title="Open link"
          className="ml-0.5 flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover/quiet:opacity-100 group-hover/row:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 [@media(hover:none)]:opacity-100">
          <ExternalLink className="size-3.5" />
        </a>
      )}
    </div>
  )
}

/** Long text as a property: at most two lines at rest (the box is cut to them too, or a textarea draws the rest under the
 * ellipsis), grows while it has the focus; Shift+Enter for a new line. */
function QuietTextarea({ field, value, onChange, id, readOnly, autoFocus }: WidgetProps<string>) {
  const keys = useCommitKeys(value, onChange, true)
  const ref = useAutoFocusRef<HTMLTextAreaElement>(autoFocus)
  useLayoutEffect(() => { const el = ref.current; if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px` } }, [value])
  return (
    <textarea ref={ref} id={id} rows={1} value={value ?? ''} readOnly={readOnly} placeholder={opt(field, 'placeholder') ?? 'Empty'} {...keys}
      onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
      className={cn(QUIET, 'block max-h-60 resize-none overflow-hidden leading-6 [&:not(:focus)]:line-clamp-2 [&:not(:focus)]:max-h-14 focus:overflow-y-auto')} />
  )
}

export function listOf(field: any): { title: string; value: any }[] | null {
  const l = field?.options?.list
  return Array.isArray(l) && l.length ? l.map((o: any) => (typeof o === 'object' ? { title: o.title ?? String(o.value), value: o.value } : { title: String(o), value: o })) : null
}

function Counter({ value, field }: { value?: string; field: any }) {
  const rules = validationRules(field).filter((r) => typeof r.max === 'number')
  if (!rules.length) return null
  const hard = rules.find((r) => (r.level ?? 'error') === 'error')?.max as number | undefined
  const soft = rules.find((r) => r.level === 'warning')?.max as number | undefined
  const n = value?.length ?? 0
  const limit = hard ?? soft
  return <span className={cn('pointer-events-none absolute right-2.5 bottom-2 text-[11px] tabular-nums text-muted-foreground', hard && n > hard ? 'text-destructive' : soft && n > soft ? 'text-amber-600' : '', !n && 'opacity-0 group-focus-within/counter:opacity-100')}>{n}/{limit}</span>
}

/** Text input with optional prepend/append addons (`$`, `kg`, `https://`). */
export function AffixInput({ prepend, append, className, ...rest }: ComponentProps<'input'> & { prepend?: ReactNode; append?: ReactNode }) {
  if (!prepend && !append) return <Input className={className} {...rest} />
  return (
    <InputGroup className={cn('has-[input:read-only]:bg-muted/30', className)}>
      {prepend && <InputGroupAddon><InputGroupText>{prepend}</InputGroupText></InputGroupAddon>}
      <InputGroupInput {...rest} />
      {append && <InputGroupAddon align="inline-end"><InputGroupText>{append}</InputGroupText></InputGroupAddon>}
    </InputGroup>
  )
}

/**
 * TES-354: "Inherited from …" under a string or text input whose empty value falls back to another one (the SEO
 * plugin's site defaults); with a value of its own, a button empties it again.
 */
function InheritedHint({ inherited, value, readOnly, onClear, id }: { inherited: Inherited; value?: string; readOnly?: boolean; onClear: () => void; id?: string }) {
  return (
    <p id={id ? `${id}-inherited` : undefined} className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground" data-testid="inherited-hint">
      <span className="min-w-0 break-words">{value ? <>Overrides the value from {inherited.from}.</> : <>Inherited from <span className="font-medium text-foreground">{inherited.from}</span></>}</span>
      {value && !readOnly && (
        <button type="button" className="font-medium text-foreground underline underline-offset-2" onMouseDown={(e) => e.preventDefault()} onClick={onClear}>Use the inherited value</button>
      )}
    </p>
  )
}

export function StringInput(props: WidgetProps<string> & { type?: string; placeholder?: string }) {
  const { field, value, onChange, id, readOnly, type = 'text', placeholder } = props
  // OO: an image's alt that inherits the media library's alt text (set by withLibraryAlt in fields/assets.tsx);
  // TES-354: any other inherited value is the placeholder (fields/inherited.ts).
  const own = inheritedOf(field)
  const shown = own?.mode === 'placeholder' ? own : null
  const inherited: string | undefined = own?.mode === 'library' ? own.value : undefined
  const [overriding, setOverriding] = useState(false)
  if (listOf(field)) return <SelectInput {...props} />
  if (props.variant === 'property') return <QuietText {...props} type={type} />
  const counter = validationRules(field).some((r) => typeof r.max === 'number')
  if (shown) return (
    <div className="space-y-1.5">
      <div className="group/counter relative">
        <AffixInput id={id} type={type} value={value ?? ''} readOnly={readOnly} placeholder={shown.value || opt(field, 'placeholder') || placeholder} prepend={opt(field, 'prepend')} append={opt(field, 'append')}
          aria-describedby={id ? `${id}-inherited` : undefined} data-inherited={value ? undefined : 'true'}
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)} className={cn(counter && 'pr-16')} />
        <Counter value={value} field={field} />
      </div>
      <InheritedHint inherited={shown} value={value} readOnly={readOnly} onClear={() => onChange(undefined)} id={id} />
    </div>
  )
  if (inherited && !value && !overriding) return (
    <div className="flex items-start gap-3 rounded-md border border-dashed bg-muted/30 px-3 py-2" data-testid="inherited-alt">
      <div className="min-w-0 flex-1 space-y-1">
        <Badge variant="secondary" className="font-normal">From the media library</Badge>
        <p id={id} className="text-sm break-words">{inherited}</p>
      </div>
      {!readOnly && <Button type="button" size="sm" variant="outline" onClick={() => setOverriding(true)}>Override</Button>}
    </div>
  )
  // An image's alt is a sentence: it wraps like the library's alt text above, and stays one line of text (Enter adds no break).
  const alt = own?.mode === 'library'
  return (
    <div className="space-y-1.5">
      <div className="group/counter relative">
        {alt ? (
          <AutoTextarea id={id} minRows={2} value={value ?? ''} readOnly={readOnly} placeholder={inherited ?? opt(field, 'placeholder') ?? placeholder}
            autoFocus={!!inherited && overriding && !value} onBlur={() => { if (!value) setOverriding(false) }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault() }}
            onChange={(e) => { const v = e.target.value.replace(/\s*\n+\s*/g, ' '); onChange(v === '' ? undefined : v) }} className={cn('resize-none', counter && 'pr-16')} />
        ) : (
          <AffixInput id={id} type={type} value={value ?? ''} readOnly={readOnly} placeholder={inherited ?? opt(field, 'placeholder') ?? placeholder} prepend={opt(field, 'prepend')} append={opt(field, 'append')}
            autoFocus={!!inherited && overriding && !value} onBlur={() => { if (!value) setOverriding(false) }}
            onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)} className={cn(counter && 'pr-16')} />
        )}
        <Counter value={value} field={field} />
      </div>
      {inherited && !readOnly && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground" data-testid="alt-override">
          <span>{value ? 'Overrides the media library\'s alt text for this document.' : 'Empty uses the media library\'s alt text.'}</span>
          <button type="button" className="font-medium text-foreground underline underline-offset-2" onMouseDown={(e) => e.preventDefault()}
            onClick={() => { onChange(undefined); setOverriding(false) }}>Use the library's alt text</button>
        </p>
      )}
    </div>
  )
}
export const UrlInput = (p: WidgetProps<string>) => (p.variant === 'property' && !listOf(p.field) ? <QuietText {...p} type="url" />
  : <StringInput {...p} type="text" placeholder={p.field.options?.allowRelative ? '/path or https://…' : 'https://…'} />)
export const EmailInput = (p: WidgetProps<string>) => <StringInput {...p} type="email" placeholder="name@example.com" />

export function AutoTextarea({ minRows = 3, className, ...rest }: ComponentProps<'textarea'> & { minRows?: number }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.max(el.scrollHeight + 2, minRows * 22 + 16)}px`
  }, [rest.value, minRows])
  return <Textarea ref={ref} rows={minRows} className={cn('resize-y', className)} {...rest} />
}
export function TextInput(props: WidgetProps<string>) {
  const { field, value, onChange, id, readOnly } = props
  const inherited = inheritedOf(field)
  if (props.variant === 'property') return <QuietTextarea {...props} />
  const area = (
    <div className="group/counter relative">
      <AutoTextarea id={id} minRows={Number(opt(field, 'rows') ?? 3)} value={value ?? ''} readOnly={readOnly} placeholder={inherited?.value || opt(field, 'placeholder')}
        aria-describedby={inherited && id ? `${id}-inherited` : undefined} data-inherited={inherited && !value ? 'true' : undefined}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)} />
      <Counter value={value} field={field} />
    </div>
  )
  if (!inherited) return area
  return <div className="space-y-1.5">{area}<InheritedHint inherited={inherited} value={value} readOnly={readOnly} onClear={() => onChange(undefined)} id={id} /></div>
}

export function NumberInput(props: WidgetProps<number>) {
  const { field, value, onChange, id, readOnly } = props
  const [text, setText] = useState(value === undefined ? '' : String(value))
  useEffect(() => { if (Number(text) !== value) setText(value === undefined ? '' : String(value)) }, [value])
  if (listOf(field)) return <SelectInput {...props} />
  const rules = validationRules(field)
  const bound = (k: 'min' | 'max') => rules.find((r) => typeof r[k] === 'number')?.[k] as number | undefined
  const step = opt<number>(field, 'step') ?? (rules.some((r) => r.integer) ? 1 : 'any')
  if (props.variant === 'property') return <QuietNumber {...props} text={text} setText={setText} />
  return <AffixInput id={id} type="number" inputMode="decimal" step={step} min={bound('min')} max={bound('max')} className="max-w-56 tabular-nums" value={text} readOnly={readOnly}
    prepend={opt(field, 'prepend')} append={opt(field, 'append')} placeholder={opt(field, 'placeholder')}
    onChange={(e) => { setText(e.target.value); const n = e.target.valueAsNumber; onChange(e.target.value === '' || Number.isNaN(n) ? undefined : n) }} />
}

function QuietNumber({ field, value, onChange, id, readOnly, autoFocus, text, setText }: WidgetProps<number> & { text: string; setText: (s: string) => void }) {
  const ref = useAutoFocusRef<HTMLInputElement>(autoFocus)
  const start = useRef(value)
  const t = text.trim().replace(',', '.')
  const bad = t !== '' && !Number.isFinite(Number(t))
  return (
    <input ref={ref} id={id} type="text" inputMode="decimal" value={text} readOnly={readOnly} placeholder={opt(field, 'placeholder') ?? 'Empty'} aria-invalid={bad || undefined}
      onFocus={() => { start.current = value }} onBlur={() => setText(value === undefined ? '' : String(value))}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onChange(start.current); setText(start.current === undefined ? '' : String(start.current)); e.currentTarget.blur() }
      }}
      onChange={(e) => { setText(e.target.value); const n = e.target.value.trim().replace(',', '.'); if (n === '') onChange(undefined); else if (Number.isFinite(Number(n))) onChange(Number(n)) }}
      className={cn(QUIET, 'tabular-nums')} />
  )
}

export function BooleanInput({ field, value, onChange, id, readOnly, variant }: WidgetProps<boolean>) {
  const on = opt<string>(field, 'onLabel')
  const off = opt<string>(field, 'offLabel')
  if (variant === 'property') return <div className="flex min-h-8 items-center px-2"><Checkbox id={id} checked={value === true} disabled={readOnly} onCheckedChange={(c) => onChange(c === true)} aria-label={fieldTitle(field)} /></div>
  if (opt(field, 'layout') === 'checkbox') {
    return (
      <div className="flex items-center gap-2.5">
        <Checkbox id={id} checked={!!value} disabled={readOnly} onCheckedChange={(c) => onChange(c === true)} aria-label={on ?? fieldTitle(field)} />
        <label htmlFor={id} className="text-sm text-muted-foreground">{value ? on ?? 'Yes' : off ?? (on ? on : 'Yes')}</label>
      </div>
    )
  }
  return (
    <div className="flex items-center gap-3">
      <Switch id={id} checked={!!value} disabled={readOnly} onCheckedChange={onChange} />
      <span className="text-sm text-muted-foreground">{value === undefined ? (off ? off : 'Not set') : value ? on ?? 'On' : off ?? 'Off'}</span>
      {value !== undefined && !readOnly && <Button type="button" variant="ghost" size="xs" onClick={() => onChange(undefined)}>Clear</Button>}
    </div>
  )
}

/** TES-232: a date/datetime value in the field's `displayFormat` (null without one). */
export function displayDate(field: { options?: Record<string, any> }, value: unknown, kind: 'date' | 'datetime'): string | null {
  const pattern = opt<string>(field, 'displayFormat')
  return pattern ? formatDateValue(value, pattern, { kind, locale: typeof navigator === 'undefined' ? undefined : navigator.language }) : null
}
function Shown({ text, id }: { text: string | null; id?: string }) {
  return text ? <span id={id && `${id}-shown`} className="text-xs text-muted-foreground" data-testid="date-display">Shown as <span className="font-medium text-foreground tabular-nums">{text}</span></span> : null
}

/** A date or date-and-time property: the Studio's date input, quiet, with a clear button. */
function QuietDate({ value, shown, onPick, onChange, id, readOnly, autoFocus, kind, min, max }: { value?: string; shown: string; onPick: (v: string) => void; onChange: (v: string | undefined) => void; id: string; readOnly?: boolean; autoFocus?: boolean; kind: 'date' | 'datetime'; min?: string; max?: string }) {
  const keys = useCommitKeys(value, onChange)
  return (
    <div className="group/quiet flex min-w-0 items-center">
      <DateTimeControl kind={kind} quiet id={id} value={shown} readOnly={readOnly} autoFocus={autoFocus} min={min} max={max} onKeyDown={keys.onKeyDown}
        onChange={(v) => (v ? onPick(v) : onChange(undefined))} className="max-w-full" />
      {shown && !readOnly && <RowAction label="Clear date" onClick={() => onChange(undefined)} />}
    </div>
  )
}

export function DateInput({ field, value, onChange, id, readOnly, variant, autoFocus }: WidgetProps<string>) {
  const rules = validationRules(field)
  const bound = (k: 'min' | 'max') => opt<string>(field, k) ?? (rules.find((r) => typeof r[k] === 'string')?.[k] as string | undefined)
  if (variant === 'property') return <QuietDate kind="date" id={id} value={value} shown={value?.slice(0, 10) ?? ''} onPick={onChange} onChange={onChange} readOnly={readOnly} autoFocus={autoFocus} min={bound('min')} max={bound('max')} />
  const shown = displayDate(field, value, 'date')
  return (
    <div className="flex flex-wrap items-center gap-2">
      <DateTimeControl id={id} dateClassName="w-44" min={bound('min')} max={bound('max')} value={value ?? ''} readOnly={readOnly} onChange={(v) => onChange(v || undefined)} aria-describedby={shown && id ? `${id}-shown` : undefined} />
      {!readOnly && <Button type="button" variant="outline" size="sm" onClick={() => onChange(dayIn())}>Today</Button>}
      <Shown text={shown} id={id} />
    </div>
  )
}
const pad = (n: number) => String(n).padStart(2, '0')
/** An ISO instant as a datetime-local input value (local time, minutes); '' for nothing or an invalid date. */
export function isoToLocal(iso?: string) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
/** A datetime-local input value as ISO UTC without milliseconds, as query filters compare it; '' when invalid. */
export const localToIso = (v: string) => { const d = new Date(v); return v && !Number.isNaN(d.getTime()) ? d.toISOString().replace(/\.\d{3}Z$/, 'Z') : '' }
export function DateTimeInput({ field, value, onChange, id, readOnly, variant, autoFocus }: WidgetProps<string>) {
  if (variant === 'property') return <QuietDate kind="datetime" id={id} value={value} shown={isoToLocal(value)} onChange={onChange} readOnly={readOnly} autoFocus={autoFocus}
    onPick={(v) => { const d = new Date(v); if (!Number.isNaN(d.getTime())) onChange(d.toISOString()) }} />
  const step = opt<number>(field, 'timeStep')
  const shown = displayDate(field, value, 'datetime')
  return (
    <div className="flex flex-wrap items-center gap-2">
      <DateTimeControl kind="datetime" id={id} step={step || undefined} value={isoToLocal(value)} readOnly={readOnly} aria-describedby={shown && id ? `${id}-shown` : undefined}
        onChange={(v) => { if (!v) return onChange(undefined); const d = new Date(v); if (!Number.isNaN(d.getTime())) onChange(d.toISOString()) }} />
      {!readOnly && <Button type="button" variant="outline" size="sm" onClick={() => onChange(new Date().toISOString())}><CalendarClock />Now</Button>}
      {shown ? <Shown text={`${shown} ${zoneName(undefined, value)}`} id={id} /> : <ZoneHint value={value} />}
    </div>
  )
}

/**
 * TES-335: the input shows the time in the person's locale and time zone; next to it only the zone's short name, with
 * the stored UTC time (in the same locale format, not ISO) in its tooltip.
 */
function ZoneHint({ value }: { value?: string }) {
  const tz = browserZone()
  const zone = zoneName(tz, value || new Date())
  const at = fullDate(value, { timeZone: 'UTC' })
  const utc = at ? `${at} UTC` : null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} data-testid="date-zone" aria-label={`Time zone ${tz}${utc ? `. Stored as ${utc}` : ''}`}
          className="cursor-help rounded-sm text-xs text-muted-foreground underline decoration-dotted underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">{zone}</span>
      </TooltipTrigger>
      <TooltipContent data-testid="date-zone-tooltip"><span className="block">Your time zone: {tz}</span>{utc && <span className="block">Stored as {utc}</span>}</TooltipContent>
    </Tooltip>
  )
}

/** L2: "HH:mm" or "HH:mm:ss" (options `seconds`, `step` in minutes). */
export function TimeInput({ field, value, onChange, id, readOnly }: WidgetProps<string>) {
  const seconds = !!opt(field, 'seconds')
  const stepMin = Number(opt(field, 'step')) || 0
  const now = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}${seconds ? `:${pad(d.getSeconds())}` : ''}` }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <DateTimeControl kind="time" id={id} seconds={seconds} step={stepMin || undefined} className="w-36" value={value ?? ''} readOnly={readOnly} onChange={(v) => onChange(v || undefined)} />
      {!readOnly && <Button type="button" variant="outline" size="sm" onClick={() => onChange(now())}>Now</Button>}
      {value && !readOnly && <Button type="button" variant="ghost" size="xs" onClick={() => onChange(undefined)}>Clear</Button>}
    </div>
  )
}

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const toSix = (v: string) => (/^#[0-9a-f]{3}$/i.test(v) ? '#' + v.slice(1).split('').map((c) => c + c).join('') : /^#[0-9a-f]{8}$/i.test(v) ? v.slice(0, 7) : v)
/** Black or white, whichever reads better on the colour (WCAG relative luminance). */
const inkOn = (hex: string) => {
  const h = toSix(hex).slice(1)
  const [r, g, b] = [0, 2, 4].map((i) => { const c = parseInt(h.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#000' : '#fff'
}
export function ColorInput({ field, value, onChange, id, readOnly }: WidgetProps<string>) {
  const [text, setText] = useState(value ?? '')
  useEffect(() => setText(value ?? ''), [value])
  const palette = (opt<string[]>(field, 'palette') ?? []).filter((c) => HEX.test(c))
  const paletteOnly = !!opt(field, 'paletteOnly') && palette.length > 0
  const alpha = !!opt(field, 'alpha')
  const valid = (v: string) => HEX.test(v) && (alpha || v.length !== 9)
  const bad = !!text && !valid(text)
  const current = HEX.test(value ?? '') ? value! : null
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {!paletteOnly && (
          <InputGroup className={cn('w-40', alpha && 'w-44')}>
            <InputGroupAddon>
              <label className="relative block size-5 cursor-pointer overflow-hidden rounded-sm border border-foreground/15 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50"
                style={{ background: current ?? 'repeating-conic-gradient(var(--muted) 0 25%, transparent 0 50%) 0 0 / 8px 8px' }}>
                <input type="color" aria-label="Pick colour" className="absolute inset-0 cursor-pointer opacity-0" disabled={readOnly} value={current ? toSix(current) : '#000000'} onChange={(e) => onChange(e.target.value)} />
              </label>
            </InputGroupAddon>
            <InputGroupInput id={id} className="font-mono" value={text} placeholder={alpha ? '#ff8800cc' : '#ff8800'} readOnly={readOnly} aria-invalid={bad} spellCheck={false}
              onChange={(e) => { const v = e.target.value.trim(); setText(v); if (!v) onChange(undefined); else if (valid(v)) onChange(v) }} />
            {value && !readOnly && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton size="icon-xs" className="text-muted-foreground" aria-label="Clear colour" title="Clear colour" onClick={() => onChange(undefined)}><X /></InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>
        )}
        {palette.length > 0 && (
          <div role="radiogroup" aria-label="Palette" className="flex flex-wrap items-center gap-1.5">
            {palette.map((c) => {
              const active = value?.toLowerCase() === c.toLowerCase()
              return (
                <Tooltip key={c}><TooltipTrigger asChild>
                  <button type="button" role="radio" aria-checked={active} aria-label={c} disabled={readOnly} onClick={() => onChange(active ? undefined : c)}
                    className={cn('grid size-7 place-items-center rounded-full border border-foreground/15 transition-shadow focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none',
                      active ? 'ring-2 ring-foreground ring-offset-2 ring-offset-background' : 'hover:ring-2 hover:ring-foreground/30 hover:ring-offset-1 hover:ring-offset-background')} style={{ background: c }}>
                    {active && <Check className="size-3.5" strokeWidth={3} style={{ color: inkOn(c) }} aria-hidden />}
                  </button>
                </TooltipTrigger><TooltipContent>{c}</TooltipContent></Tooltip>
              )
            })}
          </div>
        )}
        {paletteOnly && value && !readOnly && (
          <Button type="button" variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Clear colour" title="Clear colour" onClick={() => onChange(undefined)}><X /></Button>
        )}
      </div>
      {bad && <p className="text-xs text-destructive">Use a hex colour like #ff8800{alpha ? ' or #ff8800cc' : ''}</p>}
    </div>
  )
}

export function JsonInput({ value, onChange, id, readOnly }: WidgetProps) {
  const fmt = (v: unknown) => (v === undefined ? '' : JSON.stringify(v, null, 2))
  const [text, setText] = useState(fmt(value))
  const [err, setErr] = useState('')
  useEffect(() => {
    try { if (JSON.stringify(JSON.parse(text || 'null')) === JSON.stringify(value ?? null)) return } catch { /* typing */ }
    if (!err) setText(fmt(value))
  }, [value])
  return (
    <div className="space-y-1">
      <AutoTextarea id={id} minRows={3} spellCheck={false} className="font-mono text-xs" aria-invalid={!!err} value={text} readOnly={readOnly}
        onChange={(e) => { const t = e.target.value; setText(t); if (!t.trim()) { setErr(''); return onChange(undefined) } try { const v = JSON.parse(t); setErr(''); onChange(v) } catch (x) { setErr((x as Error).message) } }} />
      {err && <p className="text-xs text-destructive">Invalid JSON: {err}</p>}
    </div>
  )
}
