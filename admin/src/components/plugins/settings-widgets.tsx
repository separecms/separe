// 2026-11-17 (owner: "this is designed for non-humans"): the inputs of plugin settings screens. A plugin's options
// schema says what a value is; the presentation hints in each option's `options` say how people pick it:
//   list [{ value, title, description?, preview? }]  choices: cards (with pictures), a segmented control, radios or a select
//   layout "cards" | "segmented" | "radio" | "dropdown"; unit, step, slider (numbers); example; fallback (the value the
//   plugin uses when the option is empty); widget "font" | "documentTypes" | "datasets"; allowOther (fonts)
// Server side: src/plugins/settings.ts (checkFieldHints). Docs: docs/reference/plugin-api/options-and-hooks.md#field-hints.
// The same pieces are exported to plugins (`@separecms/studio`: SettingsChoices, SettingsFontPicker) for their own
// field components on project pages (Share images uses them with the project's own templates and fonts).
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react'
import { Check, ImageIcon, Plus, X } from 'lucide-react'
import type { FieldDef } from '@/lib/types'
import { validationRules } from '@/lib/schema'
import { cn } from '@/lib/utils'
import { useProject } from '@/lib/project'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { TypeTreeList } from '@/components/structure/TypeTreeList'

export interface SettingChoice { value: string | number; title: string; description?: string; preview?: string }

/** The option's presentation hint `key` (`options.<key>`). */
export const hintOf = <T = unknown,>(f: FieldDef | undefined, key: string): T | undefined => (f?.options as Record<string, unknown> | undefined)?.[key] as T | undefined

/** A choice's picture: a path in the plugin's Studio folder (served at /admin/plugins/<name>/…), an https or data:image URL. */
export function previewSrc(plugin: string, src: string | undefined): string | undefined {
  if (!src) return undefined
  if (/^(https:\/\/|data:image\/)/.test(src)) return src
  if (!/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(src) || src.split('/').includes('..')) return undefined
  return `/admin/plugins/${encodeURIComponent(plugin)}/${src}`
}

/** The option's choices (`options.list`: values or { value, title, description, preview }). */
export function choicesOf(f: FieldDef, plugin: string): SettingChoice[] {
  const raw = hintOf<unknown[]>(f, 'list') ?? hintOf<unknown[]>(f, 'suggestions')
  if (!Array.isArray(raw)) return []
  return raw.filter((c) => c !== null && c !== undefined && c !== '').map((c) => {
    if (typeof c !== 'object') return { value: c as string | number, title: String(c) }
    const o = c as Record<string, unknown>
    return { value: o.value as string | number, title: typeof o.title === 'string' ? o.title : String(o.value), description: typeof o.description === 'string' ? o.description : undefined, preview: previewSrc(plugin, typeof o.preview === 'string' ? o.preview : undefined) }
  })
}

/** min and max of a number option (its validation rules, or options.min / options.max). */
export function boundsOf(f: FieldDef): { min?: number; max?: number; integer: boolean } {
  const rules = validationRules(f as never) as { min?: unknown; max?: unknown; integer?: unknown }[]
  const pick = (k: 'min' | 'max') => { const r = rules.find((x) => typeof x[k] === 'number'); return (r?.[k] as number | undefined) ?? hintOf<number>(f, k) }
  return { min: pick('min'), max: pick('max'), integer: rules.some((r) => r.integer === true) }
}

/** Which control a list of choices gets: the option's layout, else cards with pictures, radios with descriptions, a segmented control for a few short ones, a select. */
export function choiceLayout(f: FieldDef, choices: SettingChoice[]): 'cards' | 'segmented' | 'radio' | 'dropdown' {
  const l = hintOf<string>(f, 'layout')
  if (l === 'cards' || l === 'segmented' || l === 'radio' || l === 'dropdown') return l
  if (choices.some((c) => c.preview)) return 'cards'
  if (choices.some((c) => c.description)) return choices.length <= 6 ? 'radio' : 'dropdown'
  if (choices.length <= 4 && choices.every((c) => c.title.length <= 18)) return 'segmented'
  return 'dropdown'
}

const same = (a: unknown, b: unknown) => String(a) === String(b)

// ------------------------------------------------------------------------------------------------ choices

export interface SettingsChoicesProps {
  choices: SettingChoice[]
  value: unknown
  onChange: (v: string | number | undefined) => void
  layout?: 'cards' | 'segmented' | 'radio' | 'dropdown'
  /** Accessible name of the group (the option's title). */
  label: string
  id?: string
  readOnly?: boolean
  /** The value the plugin uses when nothing is chosen (marked "Default"). */
  fallback?: unknown
  /** Aspect ratio of the pictures of cards ("1200/630"). */
  aspect?: string
  /** Extra content per card (a badge…). */
  renderBadge?: (c: SettingChoice) => ReactNode
}

/** One value from a list: picture cards, a segmented control, radios with descriptions or a select. */
export function SettingsChoices({ choices, value, onChange, layout = 'dropdown', label, id, readOnly, fallback, aspect, renderBadge }: SettingsChoicesProps) {
  const auto = useId()
  const name = id ?? auto
  const current = value === undefined || value === null || value === '' ? fallback : value
  const pick = (v: string) => { const c = choices.find((x) => same(x.value, v)); onChange(c ? c.value : undefined) }
  const known = choices.some((c) => same(c.value, current))
  const isDefault = (c: SettingChoice) => fallback !== undefined && same(c.value, fallback)
  if (layout === 'segmented') {
    return (
      <ToggleGroup id={id} type="single" variant="outline" spacing={0} value={known ? String(current) : ''} disabled={readOnly} aria-label={label}
        onValueChange={(v) => { if (v) pick(v) }} className="flex w-full flex-wrap justify-start sm:w-auto" data-testid="settings-choice-segmented">
        {choices.map((c) => <ToggleGroupItem key={String(c.value)} value={String(c.value)} className="min-w-0 flex-1 px-3 sm:flex-none" data-value={String(c.value)}>{c.title}</ToggleGroupItem>)}
      </ToggleGroup>
    )
  }
  if (layout === 'dropdown') {
    return (
      <Select value={known ? String(current) : undefined} disabled={readOnly} onValueChange={pick}>
        <SelectTrigger id={id} aria-label={label} className="w-full min-w-0 sm:w-72"><SelectValue placeholder={current !== undefined && current !== '' ? String(current) : 'Choose…'} /></SelectTrigger>
        <SelectContent className="max-w-[min(28rem,calc(100vw-2rem))]">
          {choices.map((c) => (
            <SelectItem key={String(c.value)} value={String(c.value)} className="[&>span:last-child]:min-w-0">
              <span className="block min-w-0 truncate">{c.title}{isDefault(c) && <span className="text-muted-foreground"> (default)</span>}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }
  // Radios and cards: a radiogroup of buttons (arrow keys move, Space and Enter pick).
  const cards = layout === 'cards'
  const move = (e: React.KeyboardEvent<HTMLButtonElement>, i: number) => {
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0
    if (!dir) return
    e.preventDefault()
    const next = (i + dir + choices.length) % choices.length
    const el = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]
    el?.focus()
    if (!readOnly) pick(String(choices[next].value))
  }
  const focusIndex = Math.max(0, choices.findIndex((c) => same(c.value, current)))
  return (
    <div id={id} role="radiogroup" aria-label={label} aria-readonly={readOnly || undefined} data-testid={cards ? 'settings-choice-cards' : 'settings-choice-radio'}
      className={cn(cards ? 'grid grid-cols-2 gap-2 @md:gap-3 @4xl:grid-cols-4' : 'grid gap-2')}>
      {choices.map((c, i) => {
        const on = same(c.value, current)
        return (
          <button key={String(c.value)} type="button" role="radio" aria-checked={on} tabIndex={i === focusIndex ? 0 : -1} disabled={readOnly && !on}
            name={name} data-value={String(c.value)} onClick={() => { if (!readOnly) onChange(c.value) }} onKeyDown={(e) => move(e, i)}
            className={cn('group/choice relative flex min-w-0 rounded-lg border bg-card text-left transition-[border-color,box-shadow] outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
              cards ? 'flex-col overflow-hidden' : 'items-start gap-3 px-3 py-2.5',
              on ? 'border-primary ring-1 ring-primary' : 'hover:border-foreground/25', readOnly && 'cursor-default', readOnly && !on && 'opacity-60')}>
            {cards ? (
              <>
                <span className="relative block w-full overflow-hidden border-b bg-muted" style={{ aspectRatio: aspect ?? '1200 / 630' }}>
                  {c.preview ? <img src={c.preview} alt="" loading="lazy" className="absolute inset-0 size-full object-cover" /> : <span className="absolute inset-0 flex items-center justify-center text-muted-foreground"><ImageIcon className="size-6" aria-hidden /></span>}
                  {on && <span className="absolute top-2 right-2 flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground shadow"><Check className="size-3.5" aria-hidden /></span>}
                </span>
                <span className="flex min-w-0 flex-col gap-1 px-3 py-2.5">
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm font-medium">{c.title}{isDefault(c) && <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">Default</Badge>}{renderBadge?.(c)}</span>
                  {c.description && <span className="text-xs leading-relaxed text-muted-foreground">{c.description}</span>}
                </span>
              </>
            ) : (
              <>
                <span aria-hidden className={cn('mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border', on ? 'border-primary bg-primary' : 'border-input')}>
                  {on && <span className="size-1.5 rounded-full bg-primary-foreground" />}
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm font-medium">{c.title}{isDefault(c) && <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">Default</Badge>}{renderBadge?.(c)}</span>
                  {c.description && <span className="text-xs leading-relaxed text-muted-foreground">{c.description}</span>}
                </span>
              </>
            )}
          </button>
        )
      })}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ numbers

/** A number with its unit, and a slider beside it when the option asks for one (`options.slider`, bounds from validation). */
export function SettingsNumber({ field, value, onChange, id, readOnly, fallback, label }: {
  field: FieldDef; value: unknown; onChange: (v: number | undefined) => void; id?: string; readOnly?: boolean; fallback?: unknown; label: string
}) {
  const { min, max, integer } = boundsOf(field)
  const step = hintOf<number>(field, 'step') ?? (integer ? 1 : undefined)
  const unit = hintOf<string>(field, 'unit') ?? hintOf<string>(field, 'append')
  const num = typeof value === 'number' ? value : undefined
  const [text, setText] = useState(num === undefined ? '' : String(num))
  useEffect(() => { if (Number(text) !== num || text === '') setText(num === undefined ? '' : String(num)) }, [num]) // eslint-disable-line react-hooks/exhaustive-deps
  const slider = hintOf<boolean>(field, 'slider') === true && min !== undefined && max !== undefined
  const shown = num ?? (typeof fallback === 'number' ? fallback : min ?? 0)
  const out = text !== '' && ((min !== undefined && Number(text) < min) || (max !== undefined && Number(text) > max))
  return (
    <div className={cn('flex w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-2', slider && 'sm:flex-nowrap')}>
      <InputGroup className="w-40 shrink-0">
        <InputGroupInput id={id} type="number" inputMode="decimal" className="tabular-nums" value={text} readOnly={readOnly} min={min} max={max} step={step ?? 'any'}
          placeholder={typeof fallback === 'number' ? String(fallback) : undefined} aria-invalid={out || undefined}
          onChange={(e) => { setText(e.target.value); const n = e.target.valueAsNumber; onChange(e.target.value === '' || Number.isNaN(n) ? undefined : n) }} />
        {unit && <InputGroupAddon align="inline-end"><InputGroupText className="text-xs">{unit}</InputGroupText></InputGroupAddon>}
      </InputGroup>
      {slider && (
        <div className="flex min-w-40 flex-1 items-center gap-3 text-xs text-muted-foreground tabular-nums">
          <span aria-hidden>{min}</span>
          <Slider value={[Math.min(max!, Math.max(min!, shown))]} min={min} max={max} step={step ?? 1} disabled={readOnly} thumbLabel={label}
            thumbValueText={`${shown}${unit ? ` ${unit}` : ''}`} onValueChange={(v) => { setText(String(v[0])); onChange(v[0]) }} className="flex-1" />
          <span aria-hidden>{max}</span>
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ colours

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const toSix = (v: string) => (v.length === 4 ? `#${v.slice(1).split('').map((c) => c + c).join('')}` : v.slice(0, 7))

/** A colour with a real picker. Empty shows the colour the plugin uses then (the fallback or the inherited value), never a made-up example. */
export function SettingsColor({ value, onChange, id, readOnly, fallback, label }: { value: unknown; onChange: (v: string | undefined) => void; id?: string; readOnly?: boolean; fallback?: unknown; label: string }) {
  const own = typeof value === 'string' ? value : ''
  const [text, setText] = useState(own)
  useEffect(() => setText(own), [own])
  const fb = typeof fallback === 'string' && HEX.test(fallback) ? fallback : null
  const effective = HEX.test(own) ? own : fb
  const bad = !!text && !HEX.test(text)
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <InputGroup className="w-44">
        <InputGroupAddon>
          <label className="relative block size-6 cursor-pointer overflow-hidden rounded-md border border-foreground/15 has-[:focus-visible]:ring-3 has-[:focus-visible]:ring-ring/50"
            style={{ background: effective ?? 'repeating-conic-gradient(var(--muted) 0 25%, transparent 0 50%) 0 0 / 8px 8px' }}>
            <input type="color" aria-label={`Pick the ${label.toLowerCase()} colour`} className="absolute inset-0 cursor-pointer opacity-0" disabled={readOnly}
              value={effective ? toSix(effective) : '#000000'} onChange={(e) => onChange(e.target.value)} />
          </label>
        </InputGroupAddon>
        <InputGroupInput id={id} className="font-mono" value={text} placeholder={fb ?? '#rrggbb'} readOnly={readOnly} aria-invalid={bad || undefined} spellCheck={false} autoComplete="off"
          onChange={(e) => { const v = e.target.value.trim(); setText(v); if (!v) onChange(undefined); else if (HEX.test(v)) onChange(v) }} />
        {own && !readOnly && (
          <InputGroupAddon align="inline-end">
            <InputGroupButton size="icon-xs" className="text-muted-foreground" aria-label={`Clear ${label.toLowerCase()}`} title="Clear" onClick={() => onChange(undefined)}><X /></InputGroupButton>
          </InputGroupAddon>
        )}
      </InputGroup>
      {bad && <p className="w-full text-xs text-destructive">Use a hex colour such as {fb ?? '#2b3fd8'}.</p>}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ fonts

export interface FontChoice extends SettingChoice { /** "Included", "Google Fonts", "Uploaded"… */ group?: string; /** A CSS font-family to draw the name in, when the browser has the font. */ family?: string }

/**
 * A font: the families as specimen cards (`preview` pictures or the name drawn in the font), grouped, plus "Another
 * family" when other names are allowed. Values are family names or (uploaded files) asset ids; nobody types an id.
 */
export function SettingsFontPicker({ choices, value, onChange, id, readOnly, fallback, label, allowOther, otherHint, actions }: {
  choices: FontChoice[]; value: unknown; onChange: (v: string | undefined) => void; id?: string; readOnly?: boolean; fallback?: unknown; label: string
  /** Offer a field for any other family name (e.g. a Google font). */
  allowOther?: boolean; otherHint?: ReactNode
  /** Extra buttons (Add a Google font, Upload). */
  actions?: ReactNode
}) {
  const current = typeof value === 'string' && value ? value : typeof fallback === 'string' ? fallback : ''
  const known = choices.some((c) => same(c.value, current))
  const [other, setOther] = useState(!known && !!current ? current : '')
  const [adding, setAdding] = useState(false)
  useEffect(() => { if (!known && current) setOther(current) }, [current, known])
  const groups = useMemo(() => {
    const out = new Map<string, FontChoice[]>()
    for (const c of choices) { const g = c.group ?? ''; out.set(g, [...(out.get(g) ?? []), c]) }
    return [...out.entries()]
  }, [choices])
  const isDefault = (c: SettingChoice) => fallback !== undefined && same(c.value, fallback)
  const card = (c: FontChoice) => {
    const on = same(c.value, current)
    return (
      <button key={String(c.value)} type="button" role="radio" aria-checked={on} disabled={readOnly && !on} data-value={String(c.value)} onClick={() => { if (!readOnly) onChange(String(c.value)) }}
        className={cn('relative flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card text-left outline-none transition-[border-color,box-shadow] focus-visible:ring-3 focus-visible:ring-ring/50',
          on ? 'border-primary ring-1 ring-primary' : 'hover:border-foreground/25', readOnly && !on && 'opacity-60')}>
        {c.preview ? <img src={c.preview} alt="" loading="lazy" className="block aspect-[3/1] w-full border-b bg-white object-cover" />
          : <span className="flex aspect-[3/1] w-full items-center gap-3 border-b bg-white px-4 text-neutral-900" style={{ fontFamily: c.family ? `${c.family}, var(--font-sans)` : undefined }}><span className="text-4xl font-bold leading-none">Aa</span><span className="truncate text-sm">The quick brown fox</span></span>}
        {on && <span className="absolute top-2 right-2 flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground shadow"><Check className="size-3.5" aria-hidden /></span>}
        <span className="flex min-w-0 flex-wrap items-center gap-1.5 px-3 py-2 text-sm font-medium"><span className="truncate">{c.title}</span>{isDefault(c) && <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal">Default</Badge>}</span>
        {c.description && <span className="-mt-1.5 px-3 pb-2 text-xs text-muted-foreground">{c.description}</span>}
      </button>
    )
  }
  return (
    <div className="w-full min-w-0 space-y-3" id={id} data-testid="settings-font-picker">
      {groups.map(([g, list]) => (
        <div key={g} className="space-y-2">
          {g && groups.length > 1 && <p className="text-xs font-medium text-muted-foreground">{g}</p>}
          <div role="radiogroup" aria-label={g ? `${label}: ${g}` : label} className="grid grid-cols-2 gap-2 @md:gap-3 @2xl:grid-cols-3">{list.map(card)}</div>
        </div>
      ))}
      {!known && current && (
        <p className="flex flex-wrap items-center gap-2 text-sm" data-testid="settings-font-other">
          <Badge variant="outline" className="font-normal">In use</Badge><span className="font-medium">{current}</span>
          {!readOnly && <Button type="button" size="xs" variant="ghost" onClick={() => onChange(undefined)}>Remove</Button>}
        </p>
      )}
      {!readOnly && (allowOther || actions) && (
        <div className="flex flex-wrap items-center gap-2">
          {allowOther && !adding && <Button type="button" size="sm" variant="outline" onClick={() => setAdding(true)}><Plus />Another family</Button>}
          {actions}
        </div>
      )}
      {allowOther && adding && !readOnly && (
        <div className="space-y-1.5 rounded-lg border bg-muted/30 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Input value={other} onChange={(e) => setOther(e.target.value)} placeholder="Family name, e.g. Playfair Display" aria-label={`${label}: another family`} className="h-9 min-w-0 flex-1 sm:max-w-72"
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (other.trim()) { onChange(other.trim().replace(/\s+/g, ' ')); setAdding(false) } } }} />
            <Button type="button" size="sm" disabled={!other.trim()} onClick={() => { onChange(other.trim().replace(/\s+/g, ' ')); setAdding(false) }}>Use it</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
          </div>
          {otherHint && <p className="text-xs text-muted-foreground">{otherHint}</p>}
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ document types and datasets

/** Document types grouped like Content, each with a checkbox (project pages). Empty means the plugin's default. */
export function SettingsTypeList({ value, onChange, readOnly, label, emptyMeans }: { value: unknown; onChange: (v: string[] | undefined) => void; readOnly?: boolean; label: string; emptyMeans?: string }) {
  const p = useProject()
  const picked = Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []
  const rows = useMemo(() => {
    const docs = (p.schema?.types ?? []).filter((t) => t.type === 'document' && !(t as { plugin?: string }).plugin).map((t) => ({ type: t.name }))
    const extra = picked.filter((n) => !docs.some((d) => d.type === n)).map((type) => ({ type }))
    return [...docs, ...extra]
  }, [p.schema, picked.join('\n')]) // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (type: string, on: boolean) => {
    const next = on ? [...new Set([...picked, type])] : picked.filter((x) => x !== type)
    onChange(next.length ? next : undefined)
  }
  return (
    <div className="w-full min-w-0 space-y-2" data-testid="settings-type-list">
      <p className="text-xs text-muted-foreground" aria-live="polite">{picked.length ? `${picked.length} selected` : emptyMeans ? `None selected: ${emptyMeans}` : 'None selected'}{picked.length > 0 && !readOnly && <Button type="button" variant="link" size="sm" className="ml-2 h-auto p-0 text-xs" onClick={() => onChange(undefined)}>Clear</Button>}</p>
      <TypeTreeList rows={rows} label={label} storageKey={`settings-${label}`} isOn={(r) => picked.includes(r.type)} summary={(n, total) => `${n} of ${total} selected`}
        rowProps={(r) => ({ 'data-type': r.type, 'data-on': picked.includes(r.type) ? 'true' : 'false' })}
        renderControl={(r) => <Checkbox checked={picked.includes(r.type)} disabled={readOnly} aria-label={`${label}: ${r.type}`} onCheckedChange={(c) => toggle(r.type, c === true)} />} />
    </div>
  )
}

/** The project's datasets as checkboxes (project pages). Empty means the plugin's default. */
export function SettingsDatasetList({ value, onChange, readOnly, label, emptyMeans }: { value: unknown; onChange: (v: string[] | undefined) => void; readOnly?: boolean; label: string; emptyMeans?: string }) {
  const p = useProject()
  const picked = Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []
  const names = [...new Set([...p.datasets.map((d) => d.name), ...picked])]
  return (
    <fieldset className="w-full min-w-0 space-y-2" data-testid="settings-dataset-list">
      <legend className="sr-only">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {names.map((n) => {
          const on = picked.includes(n)
          return (
            <label key={n} className={cn('flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm', on && 'border-primary bg-primary/5', readOnly && 'cursor-default')}>
              <Checkbox checked={on} disabled={readOnly} onCheckedChange={(c) => { const next = c === true ? [...picked, n] : picked.filter((x) => x !== n); onChange(next.length ? next : undefined) }} />
              <span className="font-mono text-xs">{n}</span>
            </label>
          )
        })}
      </div>
      {!picked.length && emptyMeans && <p className="text-xs text-muted-foreground">None selected: {emptyMeans}</p>}
    </fieldset>
  )
}
