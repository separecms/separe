// TES-445: the `country` field (an ISO 3166-1 alpha-2 code) and an array of country (a multi-select with chips).
// A searchable combobox: flag, the name in the Studio's language (Intl.DisplayNames through @separecms/countries) and the
// code. Search matches the localized and the English name (accents ignored) and the alpha-2 and alpha-3 codes;
// `options.priority` countries come first, `options.countries` / `exclude` narrow the list.
import { useMemo, useState } from 'react'
import { ChevronsUpDown, Plus, TriangleAlert, X } from 'lucide-react'
import { countryList, countryName, countryFlag, getCountry, type CountryListItem } from '@separecms/countries'
import { fieldTitle, isRequired } from '@/lib/schema'
import { opt } from '@/lib/fieldtypes'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import { useForm, type WidgetProps } from './context'
import { IssueList } from './Field'

/** The Studio's language for country names (the browser's, as for dates); English when it has none. */
const uiLocale = () => (typeof navigator !== 'undefined' && navigator.language) || 'en'
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

interface Row extends CountryListItem { english: string; words: string[] }

function useCountries(def: any) {
  const locale = uiLocale()
  const countries = opt<string[]>(def, 'countries'), exclude = opt<string[]>(def, 'exclude'), priority = opt<string[]>(def, 'priority')
  const key = JSON.stringify([locale, countries, exclude, priority])
  return useMemo(() => countryList(locale, { countries, exclude, priority }).map((c): Row => {
    const english = countryName(c.code, 'en')
    return { ...c, english, words: [...new Set([fold(c.label), fold(english)])] }
  }), [key]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** Search: an exact alpha-2 or alpha-3 code first, then names that start with the text, then names with a word that does. */
function search(rows: Row[], q: string): Row[] {
  const t = fold(q.trim())
  if (!t) return rows
  const scored: [Row, number][] = []
  for (const r of rows) {
    let s = -1
    if (t === r.code.toLowerCase() || t === r.alpha3.toLowerCase()) s = 0
    else if (r.words.some((w) => w.startsWith(t))) s = 1
    else if (r.words.some((w) => w.split(/[\s\-(),.'’]+/).some((part) => part.startsWith(t)))) s = 2
    else if (t.length > 2 && r.words.some((w) => w.includes(t))) s = 3
    if (s >= 0) scored.push([r, s])
  }
  return scored.sort((a, b) => a[1] - b[1]).map(([r]) => r)
}

function Flag({ code, className }: { code: string; className?: string }) {
  return <span aria-hidden className={cn('shrink-0 text-base leading-none', className)}>{countryFlag(code)}</span>
}

/** What a stored value shows: flag and name, or a warning for a code the table does not know. */
function Shown({ code }: { code: string }) {
  const c = getCountry(code)
  if (!c || c.code !== code) return <span className="flex min-w-0 items-center gap-1.5 text-destructive"><TriangleAlert className="size-3.5 shrink-0" /><span className="truncate">Unknown code <code className="font-mono text-xs">{code}</code></span></span>
  return <span className="flex min-w-0 items-center gap-1.5"><Flag code={code} /><span className="truncate">{countryName(code, uiLocale())}</span><span className="shrink-0 font-mono text-xs text-muted-foreground">{code}</span></span>
}

function CountryOptions({ rows, selected, onPick }: { rows: Row[]; selected: string[]; onPick: (code: string) => void }) {
  const [q, setQ] = useState('')
  const found = useMemo(() => search(rows, q), [rows, q])
  const pinned = !q.trim() ? found.filter((r) => r.priority) : []
  const rest = pinned.length ? found.filter((r) => !r.priority) : found
  const item = (r: Row) => (
    <CommandItem key={r.code} value={r.code} data-checked={selected.includes(r.code)} onSelect={() => onPick(r.code)} className="gap-2" data-testid="country-option">
      <Flag code={r.code} />
      <span className="min-w-0 flex-1 truncate">{r.label}</span>
      <span className="shrink-0 font-mono text-xs text-muted-foreground">{r.code}</span>
    </CommandItem>
  )
  return (
    <Command shouldFilter={false} loop>
      <CommandInput placeholder="Search by name or code…" value={q} onValueChange={setQ} aria-label="Search countries" />
      <CommandList className="max-h-72">
        <CommandEmpty>{rows.length ? 'No country matches.' : 'This field allows no countries.'}</CommandEmpty>
        {pinned.length > 0 && <CommandGroup heading="Suggested">{pinned.map(item)}</CommandGroup>}
        {pinned.length > 0 && rest.length > 0 && <CommandSeparator />}
        {rest.length > 0 && <CommandGroup heading={pinned.length ? 'All countries' : undefined}>{rest.map(item)}</CommandGroup>}
      </CommandList>
    </Command>
  )
}

const POPOVER = 'w-(--radix-popover-trigger-width) max-w-[calc(100vw-1rem)] min-w-[min(18rem,calc(100vw-1rem))] p-0'

/** One country. */
export function CountryInput({ field, value, onChange, id, readOnly }: WidgetProps<string>) {
  const rows = useCountries(field)
  const [open, setOpen] = useState(false)
  const code = typeof value === 'string' && value ? value : undefined
  const label = fieldTitle(field)
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild disabled={readOnly}>
          <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} aria-label={`${label}: ${code ? countryName(code, uiLocale()) || code : 'no country'}`}
            className="h-9 w-full max-w-sm min-w-0 shrink justify-start gap-1.5 px-2.5 font-normal" data-testid="country-trigger">
            {code ? <Shown code={code} /> : <span className="text-muted-foreground">{opt(field, 'placeholder') ?? 'Select a country…'}</span>}
            <ChevronsUpDown className="ml-auto size-3.5 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>
        <PopoverContent className={POPOVER} align="start" data-testid="country-picker">
          <CountryOptions rows={rows} selected={code ? [code] : []} onPick={(c) => { onChange(c); setOpen(false) }} />
        </PopoverContent>
      </Popover>
      {code && !readOnly && !isRequired(field) && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Clear ${label}`} title="Clear" onClick={() => onChange(undefined)}><X /></Button>}
    </div>
  )
}

/** An array of country: chips in the order added, and a picker that stays open to pick several. */
export function CountryArrayInput({ field, value, onChange, id, readOnly, path }: WidgetProps<string[]>) {
  const member = field.of?.[0] ?? { type: 'country' }
  const issueMap = useForm()?.issueMap
  const rows = useCountries(member)
  const [open, setOpen] = useState(false)
  const values: string[] = Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []
  const set = (vs: string[]) => onChange(vs.length ? vs : undefined)
  const toggle = (c: string) => set(values.includes(c) ? values.filter((x) => x !== c) : [...values, c])
  const label = fieldTitle(field)
  const nameOf = (c: string) => countryName(c, uiLocale()) || c
  return (
    <div className="space-y-1.5">
      <Popover open={open} onOpenChange={setOpen}>
        {/* Chips sit next to the trigger (not inside it) so each remove button is a real, focusable button. */}
        <PopoverAnchor asChild>
          <div className={cn('flex min-h-9 w-full max-w-md min-w-0 flex-wrap items-center gap-1 rounded-md border bg-transparent px-1.5 py-1 shadow-xs dark:bg-input/30', open && 'border-ring ring-3 ring-ring/50')}>
            {values.map((c) => {
              const known = getCountry(c)?.code === c
              return (
                <Badge key={c} variant={known ? 'secondary' : 'destructive'} className="max-w-full gap-1 pr-0.5 font-normal" data-testid="country-chip">
                  {known ? <Flag code={c} className="text-sm" /> : <TriangleAlert className="size-3" />}
                  <span className="truncate">{known ? nameOf(c) : `Unknown code ${c}`}</span>
                  {!readOnly && <button type="button" aria-label={`Remove ${known ? nameOf(c) : c}`} className="rounded-sm p-0.5 hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" onClick={() => set(values.filter((x) => x !== c))}><X className="size-3" /></button>}
                </Badge>
              )
            })}
            {readOnly && !values.length && <span className="px-1.5 text-sm text-muted-foreground">No countries</span>}
            {!readOnly && (
              <PopoverTrigger asChild>
                <button id={id} type="button" role="combobox" aria-expanded={open} aria-label={`${label}: ${values.length ? `${values.length} selected` : 'none selected'}. Add a country`} data-testid="country-trigger"
                  className="flex h-7 min-w-24 flex-1 items-center gap-1 rounded px-1.5 text-left text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none">
                  {values.length === 0 ? 'Add countries…' : <Plus className="size-3.5" />}
                  <ChevronsUpDown className="ml-auto size-3.5 shrink-0 opacity-50" />
                </button>
              </PopoverTrigger>
            )}
          </div>
        </PopoverAnchor>
        <PopoverContent className={POPOVER} align="start" data-testid="country-picker">
          <CountryOptions rows={rows} selected={values} onPick={toggle} />
        </PopoverContent>
      </Popover>
      {/* Item problems (an unknown code, one the field does not allow) sit under the chips. */}
      {issueMap && <IssueList issues={(Array.isArray(value) ? value : []).flatMap((_, i) => issueMap.get(`${path}[${i}]`) ?? [])} />}
    </div>
  )
}

export { isCountryArray } from './summaries' // TES-472
