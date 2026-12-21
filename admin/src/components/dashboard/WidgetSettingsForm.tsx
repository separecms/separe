// TES-725: the settings form of a placed widget, generated from the widget's JSON schema (the catalogue's
// settingsSchema). What it draws for a property:
//   string                  a text field; `enum` a select; `x-widget: "markdown"` a text area; `x-widget: "image"` an
//                           image of the project's media library (./ImageSetting.tsx, project dashboards only)
//   string, x-options       "views" the dataset's shared saved views; "chart-fields" the fields of the chosen view's
//                           type (shown for charts); "sites" the project's sites
//   integer, number         a number field with the schema's minimum and maximum
//   boolean                 a switch
//   array of strings        `x-options: "types"` checkboxes of the document types the person can read
//   array of objects        rows of the objects' string properties (Quick links), up to maxItems
//   anything else           JSON in a text area
// `x-when: { <property>: [values] }` shows a property only while another has one of those values (its default counts):
// the Query widget's Rows for lists and tables, Chart by for charts.
// A value left empty is left out, so the widget's default applies. The server checks everything again on save.
import { sentenceCase } from '@/lib/labels'
import { lazy, Suspense, useId } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { DocumentView } from '@/lib/types'
import { useOptionalProject } from '@/lib/project'
import { documentTypes } from '@/lib/schema'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select'

export type JsonSchema = {
  type?: string; title?: string; description?: string; enum?: unknown[]; default?: unknown
  minimum?: number; maximum?: number; minLength?: number; maxLength?: number; maxItems?: number
  properties?: Record<string, JsonSchema>; required?: string[]; items?: JsonSchema
  'x-options'?: string; 'x-widget'?: string; 'x-when'?: Record<string, unknown[]>
}

const ImageSetting = lazy(() => import('./ImageSetting'))
const DEFAULT = '__default'
const label = (key: string, s: JsonSchema) => s.title ?? sentenceCase(key)
/** Field types a chart can group by (the server checks the field again). */
const CHARTABLE = new Set(['string', 'boolean', 'number', 'date', 'datetime', 'reference', 'slug'])

/** The required settings left empty, as messages by property. */
export function missingSettings(schema: JsonSchema | null, value: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of schema?.required ?? []) {
    const v = value[key]
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) {
      const s = schema?.properties?.[key] ?? {}
      out[key] = s['x-options'] === 'views' ? 'Choose a saved view.' : `${label(key, s)} is required.`
    }
  }
  return out
}

export function WidgetSettingsForm({ schema, value, onChange, views, errors = {} }: {
  schema: JsonSchema
  value: Record<string, unknown>
  onChange: (next: Record<string, unknown>) => void
  /** The dataset's saved views (personal ones are left out here). */
  views: DocumentView[] | undefined
  errors?: Record<string, string>
}) {
  const set = (key: string, v: unknown) => {
    const next = { ...value }
    if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) delete next[key]
    else next[key] = v
    onChange(next)
  }
  const props = Object.entries(schema.properties ?? {})
  if (!props.length) return <p className="text-sm text-muted-foreground">This widget has no settings.</p>
  return (
    <div className="space-y-4">
      {props.map(([key, s]) => {
        const when = s['x-when']
        if (when && Object.entries(when).some(([other, values]) => !values.includes(value[other] ?? schema.properties?.[other]?.default))) return null
        return <Field key={key} name={key} s={s} value={value[key]} onChange={(v) => set(key, v)} required={!!schema.required?.includes(key)} views={views} all={value} error={errors[key]} />
      })}
    </div>
  )
}

function Field({ name, s, value, onChange, required, views, all, error }: {
  name: string; s: JsonSchema; value: unknown; onChange: (v: unknown) => void; required: boolean
  views: DocumentView[] | undefined; all: Record<string, unknown>; error?: string
}) {
  const id = useId()
  const p = useOptionalProject() // null on the organization dashboard (no views or types there)
  const title = label(name, s)
  const help = s.description && <p id={`${id}-help`} className="text-xs text-muted-foreground">{s.description}</p>
  const err = error && <p id={`${id}-err`} role="alert" className="text-xs text-destructive" data-testid={`widget-setting-error-${name}`}>{error}</p>
  const described = [s.description ? `${id}-help` : '', error ? `${id}-err` : ''].filter(Boolean).join(' ') || undefined
  const head = <Label htmlFor={id}>{title}{required && <span className="text-destructive" aria-hidden> *</span>}</Label>
  const wrap = (control: React.ReactNode) => <div className="space-y-1.5" data-testid={`widget-setting-${name}`}>{head}{control}{help}{err}</div>

  const select = (options: { value: string; label: string; group?: string }[], placeholder: string) => {
    const groups = [...new Set(options.map((o) => o.group ?? ''))]
    return wrap(
      <Select value={typeof value === 'string' && value ? value : DEFAULT} onValueChange={(v) => onChange(v === DEFAULT ? undefined : v)}>
        <SelectTrigger id={id} className="w-full" aria-describedby={described} aria-invalid={!!error}><SelectValue placeholder={placeholder} /></SelectTrigger>
        <SelectContent>
          {!required || typeof value !== 'string' || !value ? <SelectItem value={DEFAULT}>{placeholder}</SelectItem> : null}
          {groups.map((g) => (
            <SelectGroup key={g || '-'}>
              {g && <SelectLabel>{g}</SelectLabel>}
              {options.filter((o) => (o.group ?? '') === g).map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>,
    )
  }

  if (s.type === 'string' && s['x-options'] === 'views') {
    const typeTitle = (t: string) => p?.schema.types.find((x) => x.name === t)?.title ?? t
    const shared = (views ?? []).filter((v) => !v.personal && !!p?.canReadType(v.type))
    if (views && !shared.length) return wrap(<p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">No shared saved views yet. Save one in Content (a type › New view), then pick it here.</p>)
    return select(shared.map((v) => ({ value: v.id, label: v.name, group: typeTitle(v.type) })), views ? 'Choose a view' : 'Loading the views…')
  }
  if (s.type === 'string' && s['x-options'] === 'chart-fields') {
    const view = (views ?? []).find((v) => v.id === all.view)
    const t = view && p?.schema.types.find((x) => x.name === view.type)
    const fields = ((t as { fields?: { name: string; title?: string; type: string }[] } | undefined)?.fields ?? []).filter((f) => CHARTABLE.has(f.type))
    return select(fields.map((f) => ({ value: f.name, label: f.title ?? f.name })), view?.kind === 'chart' ? 'The view\'s own field' : 'Choose a field')
  }
  if (s.type === 'string' && s['x-options'] === 'sites') {
    return select((p?.sites ?? []).map((x) => ({ value: x.id, label: x.name })), 'The first site')
  }
  if (s.type === 'string' && Array.isArray(s.enum)) {
    const def = typeof s.default === 'string' ? s.default : undefined
    return select(s.enum.map((e) => ({ value: String(e), label: enumLabel(String(e)) })), def ? `${enumLabel(def)} (default)` : 'Default')
  }
  if (s.type === 'string' && s['x-widget'] === 'image') {
    if (!p) return null // no media library on the organization dashboard
    return wrap(<Suspense fallback={<div className="h-16" />}><ImageSetting id={id} value={typeof value === 'string' ? value : ''} onChange={onChange} described={described} /></Suspense>)
  }
  if (s.type === 'string' && s['x-widget'] === 'markdown') {
    return wrap(<Textarea id={id} rows={7} value={typeof value === 'string' ? value : ''} maxLength={s.maxLength} onChange={(e) => onChange(e.target.value)} aria-describedby={described} aria-invalid={!!error} className="max-h-[50dvh] min-h-40 font-mono text-sm" />)
  }
  if (s.type === 'string') {
    return wrap(<Input id={id} value={typeof value === 'string' ? value : ''} maxLength={s.maxLength} onChange={(e) => onChange(e.target.value)} aria-describedby={described} aria-invalid={!!error} />)
  }
  if (s.type === 'integer' || s.type === 'number') {
    return wrap(<Input id={id} type="number" inputMode="numeric" className="w-32" min={s.minimum} max={s.maximum} step={s.type === 'integer' ? 1 : 'any'}
      value={typeof value === 'number' ? value : ''} placeholder={typeof s.default === 'number' ? String(s.default) : undefined}
      onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} aria-describedby={described} aria-invalid={!!error} />)
  }
  if (s.type === 'boolean') {
    return (
      <div className="flex items-start justify-between gap-3" data-testid={`widget-setting-${name}`}>
        <div className="space-y-1">{head}{help}{err}</div>
        <Switch id={id} checked={typeof value === 'boolean' ? value : s.default === true} onCheckedChange={(v) => onChange(v)} aria-describedby={described} />
      </div>
    )
  }
  if (s.type === 'array' && s.items?.type === 'string' && s['x-options'] === 'types') {
    const chosen = new Set(Array.isArray(value) ? (value as string[]) : [])
    const types = (p ? documentTypes(p.schema).filter((t) => p.canReadType(t.name)) : [])
    return (
      <fieldset className="space-y-1.5" data-testid={`widget-setting-${name}`} aria-describedby={described}>
        <legend className="text-sm font-medium">{title}</legend>
        {help}
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {types.map((t) => (
            <label key={t.name} className="flex items-center gap-2 text-sm">
              <Checkbox checked={chosen.has(t.name)} onCheckedChange={(c) => { const n = new Set(chosen); if (c) n.add(t.name); else n.delete(t.name); onChange([...n]) }} />
              <span className="truncate">{t.title ?? t.name}</span>
            </label>
          ))}
        </div>
        {err}
      </fieldset>
    )
  }
  if (s.type === 'array' && s.items?.type === 'object' && s.items.properties) {
    const cols = Object.entries(s.items.properties).filter(([, x]) => x.type === 'string')
    const rows = Array.isArray(value) ? (value as Record<string, string>[]) : []
    const setRow = (i: number, k: string, v: string) => onChange(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)))
    return (
      <fieldset className="space-y-2" data-testid={`widget-setting-${name}`}>
        <legend className="text-sm font-medium">{title}</legend>
        {help}
        {!rows.length && <p className="text-sm text-muted-foreground">None yet{s.default === undefined ? '' : ': the defaults show'}.</p>}
        <ol className="space-y-2">
          {rows.map((r, i) => (
            <li key={i} className="grid grid-cols-[1fr_auto] gap-2 rounded-md border p-2" data-testid={`widget-setting-${name}-row`}>
              <div className="min-w-0 space-y-2">
                {cols.map(([k, x]) => (
                  <div key={k}>
                    <Label htmlFor={`${id}-${i}-${k}`} className="sr-only">{label(k, x)} {i + 1}</Label>
                    <Input id={`${id}-${i}-${k}`} value={r[k] ?? ''} maxLength={x.maxLength} placeholder={label(k, x)} onChange={(e) => setRow(i, k, e.target.value)}
                      {...(k === 'url' ? { inputMode: 'url' as const, autoCapitalize: 'off', spellCheck: false } : {})} />
                  </div>
                ))}
              </div>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${i + 1}`} title="Remove" onClick={() => onChange(rows.filter((_, j) => j !== i))}><Trash2 /></Button>
            </li>
          ))}
        </ol>
        <Button type="button" variant="outline" size="sm" disabled={s.maxItems !== undefined && rows.length >= s.maxItems}
          onClick={() => onChange([...rows, Object.fromEntries(cols.map(([k]) => [k, '']))])}><Plus />Add</Button>
        {err}
      </fieldset>
    )
  }
  // Anything else: JSON.
  return wrap(<Textarea id={id} rows={4} className="font-mono text-xs" defaultValue={value === undefined ? '' : JSON.stringify(value, null, 2)}
    onBlur={(e) => { try { onChange(e.target.value.trim() ? JSON.parse(e.target.value) : undefined) } catch { /* the server says what is wrong */ } }} aria-describedby={described} />)
}

const ENUM_LABELS: Record<string, string> = { layout: 'Its own layout', number: 'A number', list: 'A list', table: 'A table', chart: 'A chart', '24h': 'Last 24 hours', '7d': 'Last 7 days', '30d': 'Last 30 days', '90d': 'Last 90 days' }
const enumLabel = (v: string) => ENUM_LABELS[v] ?? v.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase())
