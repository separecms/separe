// L2 (TES-181): a `string` or `number` field with Sanity's `options.list`: a dropdown (a searchable combobox for long
// lists), or radio buttons with `options.layout: 'radio'` (a segmented row with `direction: 'horizontal'`). List items may
// carry a title, a description, an icon and a colour.
import { fieldTitle } from '@/lib/schema'
import { useState } from 'react'
import { ChevronsUpDown, Plus, X } from 'lucide-react'
import { normalizeChoices, opt, type Choice } from '@/lib/fieldtypes'
import { ICONS } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import type { WidgetProps } from './context'
import { EmptyText, OptionPill, PickerButton } from './properties/compact'
import { Picker } from './properties/Picker'
import { EmptyState } from '@/components/app/common'

type V = string | number

function ChoiceMark({ c, className }: { c: Choice; className?: string }) {
  const Icon = c.icon ? ICONS[c.icon] : undefined
  if (Icon) return <Icon className={cn('size-3.5 shrink-0 text-muted-foreground', className)} style={c.color ? { color: c.color } : undefined} />
  if (c.color) return <span aria-hidden className={cn('size-2.5 shrink-0 rounded-full ring-1 ring-foreground/10', className)} style={{ background: c.color }} />
  return null
}

export function SelectInput({ field, value, onChange, id, readOnly, variant, autoFocus }: WidgetProps) {
  const choices = normalizeChoices(field)
  const multiple = !!opt(field, 'multiple')
  const numeric = field.type === 'number'
  // Sanity's horizontal radio row renders as a segmented button group.
  const layout = opt(field, 'layout') === 'radio' && opt(field, 'direction') === 'horizontal' ? 'buttons' : String(opt(field, 'layout') ?? 'dropdown')
  const allowCustom = !!opt(field, 'allowCustom')
  const searchable = !!opt(field, 'searchable') || allowCustom || choices.length > 12
  const values: V[] = multiple ? (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]) : value === undefined || value === null ? [] : [value]
  const setMany = (vs: V[]) => onChange(vs.length ? vs : undefined)
  const setOne = (v: V | undefined) => onChange(v === undefined || v === '' ? undefined : v)
  const has = (v: V) => values.some((x) => x === v)
  const toggle = (v: V) => (has(v) ? setMany(values.filter((x) => x !== v)) : setMany([...values, v]))
  // Values not in the list (custom, or removed from the schema) stay visible and removable.
  const extra: Choice[] = values.filter((v) => !choices.some((c) => c.value === v)).map((v) => ({ value: v, title: String(v) }))
  const all = [...choices, ...extra]
  const titleOf = (v: V) => all.find((c) => c.value === v)?.title ?? String(v)
  const fromKey = (k: string) => all.find((c) => String(c.value) === k)?.value ?? (numeric && k.trim() !== '' && !Number.isNaN(Number(k)) ? Number(k) : k)
  const clear = values.length > 0 && !readOnly && <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={() => onChange(undefined)}>Clear</Button>

  // 0.54 (TES-443): a property shows its values as pills; the picker is a popover (a bottom sheet on phones).
  if (variant === 'property') return <PropertySelect id={id} field={field} choices={all} values={values} multiple={multiple} allowCustom={allowCustom} numeric={numeric} readOnly={readOnly} autoFocus={autoFocus}
    onChange={(vs) => (multiple ? setMany(vs) : setOne(vs[vs.length - 1]))} titleOf={titleOf} />

  if (!choices.length && !allowCustom) return <EmptyState title="No choices defined for this field" variant="card" size="compact" className="py-2" />

  if (layout === 'radio' && !multiple) {
    const described = all.some((c) => c.description)
    return (
      <div className={cn('flex flex-wrap gap-x-4 gap-y-2', described ? 'items-start' : 'items-center')}>
        <RadioGroup id={id} aria-label={fieldTitle(field)} className={cn(described ? 'grid w-full gap-2' : 'flex w-auto flex-wrap gap-x-5 gap-y-2.5')} value={values.length ? String(values[0]) : ''} disabled={readOnly}
          onValueChange={(k) => setOne(fromKey(k))}>
          {all.map((c) => (
            <Label key={String(c.value)} className={cn('flex cursor-pointer items-start gap-2.5 font-normal', described && 'rounded-lg border p-3 transition-colors hover:bg-accent/40 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-accent/60')}>
              <RadioGroupItem value={String(c.value)} className="mt-0.5" />
              <span className="min-w-0"><span className="flex items-center gap-1.5 text-sm"><ChoiceMark c={c} />{c.title}</span>{c.description && <span className="mt-0.5 block text-xs text-muted-foreground">{c.description}</span>}</span>
            </Label>
          ))}
        </RadioGroup>
        {!described && clear}
      </div>
    )
  }

  if (layout === 'buttons') {
    const items = all.map((c) => (
      <ToggleGroupItem key={String(c.value)} value={String(c.value)} aria-label={c.title} title={c.description} className="gap-1.5 px-3">
        <ChoiceMark c={c} />{c.title}
      </ToggleGroupItem>
    ))
    return (
      <div className="flex max-w-full flex-wrap items-center gap-2">
        {multiple
          ? <ToggleGroup id={id} type="multiple" variant="outline" spacing={0} disabled={readOnly} className="max-w-full flex-wrap" value={values.map(String)} onValueChange={(ks) => setMany(ks.map(fromKey))} aria-label={fieldTitle(field)}>{items}</ToggleGroup>
          : <ToggleGroup id={id} type="single" variant="outline" spacing={0} disabled={readOnly} className="max-w-full flex-wrap" value={values.length ? String(values[0]) : ''} onValueChange={(k) => setOne(k ? fromKey(k) : undefined)} aria-label={fieldTitle(field)}>{items}</ToggleGroup>}
        {clear}
      </div>
    )
  }

  if (layout === 'checkboxes') {
    const described = all.some((c) => c.description)
    return (
      <div id={id} role="group" aria-label={fieldTitle(field)} className={cn(described ? 'grid gap-2' : 'flex flex-wrap gap-x-5 gap-y-2.5')}>
        {all.map((c) => (
          <Label key={String(c.value)} className="flex cursor-pointer items-start gap-2.5 font-normal">
            <Checkbox className="mt-0.5" disabled={readOnly} checked={has(c.value)}
              onCheckedChange={() => (multiple ? toggle(c.value) : setOne(has(c.value) ? undefined : c.value))} />
            <span className="min-w-0"><span className="flex items-center gap-1.5 text-sm"><ChoiceMark c={c} />{c.title}</span>{c.description && <span className="mt-0.5 block text-xs text-muted-foreground">{c.description}</span>}</span>
          </Label>
        ))}
      </div>
    )
  }

  if (layout === 'tags' || (multiple && layout === 'dropdown') || searchable) {
    return <Combobox id={id} field={field} choices={all} values={values} multiple={multiple || layout === 'tags'} chips={layout === 'tags' || multiple} allowCustom={allowCustom} numeric={numeric} readOnly={readOnly}
      onChange={(vs) => (multiple ? setMany(vs) : setOne(vs[vs.length - 1]))} titleOf={titleOf} />
  }

  // Plain dropdown (also the legacy `options.list` rendering).
  return (
    <div className="flex items-center gap-2">
      <Select value={values.length ? String(values[0]) : ''} disabled={readOnly} onValueChange={(k) => setOne(fromKey(k))}>
        <SelectTrigger id={id} className="w-full max-w-sm"><SelectValue placeholder={opt(field, 'placeholder') ?? 'Select…'} /></SelectTrigger>
        <SelectContent>{all.map((c) => <SelectItem key={String(c.value)} value={String(c.value)}><ChoiceMark c={c} />{c.title}</SelectItem>)}</SelectContent>
      </Select>
      {values.length > 0 && !readOnly && <Button type="button" variant="ghost" size="icon-sm" aria-label="Clear" onClick={() => onChange(undefined)}><X /></Button>}
    </div>
  )
}

function Combobox({ id, field, choices, values, multiple, chips, allowCustom, numeric, readOnly, onChange, titleOf }: {
  id: string; field: any; choices: Choice[]; values: V[]; multiple: boolean; chips: boolean; allowCustom: boolean; numeric: boolean; readOnly?: boolean
  onChange: (vs: V[]) => void; titleOf: (v: V) => string
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const pick = (v: V) => {
    if (!multiple) { onChange([v]); setOpen(false); return }
    onChange(values.some((x) => x === v) ? values.filter((x) => x !== v) : [...values, v])
  }
  const custom = q.trim()
  const customValue: V = numeric && custom !== '' && !Number.isNaN(Number(custom)) ? Number(custom) : custom
  const canCreate = allowCustom && !!custom && !choices.some((c) => String(c.value).toLowerCase() === custom.toLowerCase() || c.title.toLowerCase() === custom.toLowerCase())
  const label = fieldTitle(field)
  const trigger = chips ? (
    // Chips sit next to the trigger (not inside it) so each remove button is a real, focusable button.
    <div className={cn('flex min-h-9 w-full max-w-md min-w-0 flex-wrap items-center gap-1 rounded-md border bg-transparent px-1.5 py-1 shadow-xs dark:bg-input/30', open && 'border-ring ring-3 ring-ring/50')}>
      {values.map((v) => (
        <Badge key={String(v)} variant="secondary" className="gap-1 pr-0.5 font-normal">
          {titleOf(v)}
          {!readOnly && <button type="button" aria-label={`Remove ${titleOf(v)}`} className="rounded-sm p-0.5 hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" onClick={() => onChange(values.filter((x) => x !== v))}><X className="size-3" /></button>}
        </Badge>
      ))}
      <PopoverTrigger asChild disabled={readOnly}>
        <button id={id} type="button" role="combobox" aria-expanded={open} aria-label={`${label}: ${values.length ? `${values.length} selected` : 'nothing selected'}. Add`}
          className="flex h-7 min-w-24 flex-1 items-center gap-1 rounded px-1.5 text-left text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none disabled:pointer-events-none">
          {values.length === 0 ? opt(field, 'placeholder') ?? (allowCustom ? 'Select or add…' : 'Select…') : <Plus className="size-3.5" />}
          <ChevronsUpDown className="ml-auto size-3.5 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
    </div>
  ) : (
    <PopoverTrigger asChild disabled={readOnly}>
      <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} className="max-w-sm min-w-0 flex-1 justify-start gap-1.5 px-2.5 font-normal">
        {values.length === 0 ? <span className="text-muted-foreground">{opt(field, 'placeholder') ?? 'Select…'}</span> : <>{choices.find((c) => c.value === values[0]) && <ChoiceMark c={choices.find((c) => c.value === values[0])!} />}<span className="truncate">{titleOf(values[0])}</span></>}
        <ChevronsUpDown className="ml-auto size-3.5 shrink-0 opacity-50" />
      </Button>
    </PopoverTrigger>
  )
  return (
    <div className="flex min-w-0 items-start gap-2">
      <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ('') }}>
        {trigger}
        <PopoverContent className="w-(--radix-popover-trigger-width) min-w-64 p-0" align="start">
          <Command loop>
            <CommandInput placeholder={allowCustom ? 'Search or add…' : 'Search…'} value={q} onValueChange={setQ}
              onKeyDown={(e) => { if (e.key === 'Enter' && canCreate && !choices.some((c) => c.title.toLowerCase().includes(custom.toLowerCase()))) { e.preventDefault(); pick(customValue); setQ('') } }} />
            <CommandList>
              <CommandEmpty>{allowCustom ? 'No match. Press Enter to add it.' : 'No matching choice.'}</CommandEmpty>
              <CommandGroup>
                {choices.map((c) => (
                  <CommandItem key={String(c.value)} value={`${c.title} ${c.value} ${c.description ?? ''}`} data-checked={values.some((x) => x === c.value)} onSelect={() => pick(c.value)} className="gap-2">
                    <ChoiceMark c={c} />
                    <span className="min-w-0"><span className="block truncate">{c.title}</span>{c.description && <span className="block truncate text-xs text-muted-foreground">{c.description}</span>}</span>
                  </CommandItem>
                ))}
              </CommandGroup>
              {canCreate && (
                <CommandGroup forceMount>
                  <CommandItem forceMount value={`__create ${custom}`} onSelect={() => { pick(customValue); setQ('') }} className="gap-2"><Plus />Add “{custom}”</CommandItem>
                </CommandGroup>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {values.length > 0 && !readOnly && !chips && <Button type="button" variant="ghost" size="icon-sm" aria-label="Clear" onClick={() => onChange([])}><X /></Button>}
    </div>
  )
}

/** 0.54 (TES-443): the compact select of a property row: pills, and a searchable picker that can add a value (allowCustom). */
function PropertySelect({ id, field, choices, values, multiple, allowCustom, numeric, readOnly, autoFocus, onChange, titleOf }: {
  id: string; field: any; choices: Choice[]; values: V[]; multiple: boolean; allowCustom: boolean; numeric: boolean; readOnly?: boolean; autoFocus?: boolean
  onChange: (vs: V[]) => void; titleOf: (v: V) => string
}) {
  const [open, setOpen] = useState(!!autoFocus && !readOnly)
  const [q, setQ] = useState('')
  const label = fieldTitle(field)
  const pick = (v: V) => {
    if (!multiple) { onChange(values[0] === v ? [] : [v]); setOpen(false); setQ(''); return }
    onChange(values.some((x) => x === v) ? values.filter((x) => x !== v) : [...values, v])
    setQ('')
  }
  const custom = q.trim()
  const customValue: V = numeric && custom !== '' && !Number.isNaN(Number(custom)) ? Number(custom) : custom
  const canCreate = allowCustom && !!custom && !choices.some((c) => String(c.value).toLowerCase() === custom.toLowerCase() || c.title.toLowerCase() === custom.toLowerCase())
  const pills = values.length ? values.map((v) => <OptionPill key={String(v)} value={v} title={titleOf(v)} />) : <EmptyText />
  if (readOnly) return <div id={id} className="flex min-h-8 flex-wrap items-center gap-1 px-2">{pills}</div>
  return (
    <Picker open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQ('') }} title={label} trigger={
      <PickerButton id={id} aria-label={`${label}: ${values.length ? values.map(titleOf).join(', ') : 'empty'}`}>{pills}</PickerButton>
    }>
      <Command loop>
        {(choices.length > 6 || allowCustom) && <CommandInput placeholder={allowCustom ? 'Search or add an option…' : 'Search…'} value={q} onValueChange={setQ}
          onKeyDown={(e) => { if (e.key === 'Enter' && canCreate && !e.nativeEvent.isComposing && !choices.some((c) => c.title.toLowerCase().includes(custom.toLowerCase()))) { e.preventDefault(); pick(customValue) } }} />}
        <CommandList>
          <CommandEmpty>{allowCustom ? (custom ? 'Press Enter to add it.' : 'No options yet: type one.') : 'No matching choice.'}</CommandEmpty>
          {choices.length > 0 && (
            <CommandGroup heading={multiple ? 'Select one or more' : 'Select an option'}>
              {choices.map((c) => (
                <CommandItem key={String(c.value)} value={`${c.title} ${c.value}`} data-checked={values.some((x) => x === c.value)} onSelect={() => pick(c.value)}>
                  <OptionPill value={c.value} title={c.title} />
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          {canCreate && <CommandGroup forceMount><CommandItem forceMount value={`__create ${custom}`} onSelect={() => pick(customValue)}><Plus />Add <OptionPill value={customValue} /></CommandItem></CommandGroup>}
          {values.length > 0 && <CommandGroup><CommandItem value="__clear__" onSelect={() => { onChange([]); setOpen(false) }}><X />Clear</CommandItem></CommandGroup>}
        </CommandList>
      </Command>
    </Picker>
  )
}
