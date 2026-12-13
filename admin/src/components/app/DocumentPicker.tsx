// TES-674: the one document picker of the Query builder, saved-view filters and automation tests. It asks the server:
// the search engine (POST /p/:pid/v1/search/:dataset, drafts perspective, the types as a filter) as the person types,
// so every document can be found, not only the newest ones. Without text it lists the most recently updated documents.
// Form submissions are not in the search index and are matched by GROQ, and a typed document id is looked up as it is
// (both as the ⌘K palette does). The list is a cmdk listbox: arrows move, Enter picks, Escape closes the popover.
//   default: a combobox button that opens the list in a popover; `inline`: the search field with the list below it.
import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Check, ChevronsUpDown, Loader2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { typeLabel } from '@/lib/schema'
import { useDebounced } from '@/lib/hooks'
import { titleSelectExpr } from '@/lib/preview'
import { paletteFormQuery, paletteIdQuery } from '@/lib/palette'
import { isSearchIndexed } from '@/lib/search'
import type { TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { ErrorState } from './common'

export interface PickedDocument { id: string; type: string; title: string }
type Row = { _id: string; _type: string; title?: unknown }
type Project = ReturnType<typeof useProject>

const LIMIT = 30
const baseId = (id: string) => id.replace(/^drafts\./, '')
const toPicked = (d: Row): PickedDocument => ({ id: baseId(d._id), type: d._type, title: typeof d.title === 'string' && d.title ? d.title : baseId(d._id) })

/** The documents of these types that match the text (ranked), or the most recently updated ones without text. */
export async function findDocuments(p: Project, dataset: string, types: TypeDef[], text: string, lang: string): Promise<PickedDocument[]> {
  const names = types.map((t) => t.name)
  const projection = `{_id, _type, "title": ${titleSelectExpr(types)}}`
  const q = text.trim()
  let rows: Row[]
  if (!q) rows = await p.papi.query<Row[]>(dataset, `*[_type in $types] | order(_updatedAt desc) [0...${LIMIT}] ${projection}`, { types: names, lang }, 'drafts', 'studio.document-picker')
  else {
    const indexed = types.filter(isSearchIndexed)
    const forms = paletteFormQuery(types, q, lang)
    const byId = paletteIdQuery(types, q, lang)
    const [exact, found, submissions] = await Promise.all([
      byId ? p.papi.query<Row[]>(dataset, byId.query, byId.params, 'drafts', 'studio.document-picker') : [],
      indexed.length
        ? p.papi.search<Row>(dataset, { q, types: indexed.map((t) => t.name), perspective: 'drafts', pageSize: LIMIT, projection, params: { lang } }, 'studio.document-picker')
          .then((r) => r.hits.map((h): Row => h.document ?? { _id: h.id, _type: h.type, title: h.title }))
        : [],
      forms ? p.papi.query<Row[]>(dataset, forms.query, forms.params, 'drafts', 'studio.document-picker') : [],
    ])
    rows = [...exact, ...found, ...submissions]
  }
  const seen = new Set<string>()
  return rows.map(toPicked).filter((d) => !seen.has(d.id) && !!seen.add(d.id)).slice(0, LIMIT)
}

export interface DocumentPickerProps {
  /** Type names to pick from; left out: every document type the person may read. */
  types?: string[]
  /** The picked document id ("" for none). */
  value: string
  onChange: (id: string, doc: PickedDocument | null) => void
  /** Accessible name of the control. */
  label: string
  /** Language of the titles (default: the project's default language). */
  lang?: string
  dataset?: string
  /** A choice before the documents (a view filter's "This page"). */
  special?: { value: string; label: string; hint?: string }
  /** The search field with the list below it instead of a button with a popover. */
  inline?: boolean
  placeholder?: string
  /** TES-820: the button's text while nothing is picked (default "Pick a document…"). */
  emptyLabel?: string
  className?: string
}

export function DocumentPicker({ types, value, onChange, label, lang, dataset, special, inline, placeholder, emptyLabel, className }: DocumentPickerProps) {
  const p = useProject()
  const ds = dataset ?? p.ds
  const language = lang ?? p.defaultLocale
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const q = useDebounced(text.trim(), 200)
  const defs = p.schema.types.filter((t): t is TypeDef => t.type === 'document' && p.canReadType(t.name) && (!types || types.includes(t.name)))
  const key = defs.map((t) => t.name).join(',')
  const found = useQuery({
    queryKey: ['document-picker', p.pid, ds, key, language, q],
    queryFn: () => findDocuments(p, ds, defs, q, language),
    enabled: defs.length > 0 && (inline || open), staleTime: 30_000, retry: false, placeholderData: keepPreviousData,
  })
  // The picked document's title, wherever it is in the list (or not in it at all).
  const picked = useQuery({
    queryKey: ['document-picker-value', p.pid, ds, key, language, value],
    queryFn: () => p.papi.query<Row[]>(ds, `*[_type in $types && _id == $id][0...1]{_id, _type, "title": ${titleSelectExpr(defs)}}`, { types: defs.map((t) => t.name), id: value, lang: language }, 'drafts', 'studio.document-picker'),
    enabled: !inline && !!value && value !== special?.value && defs.length > 0, staleTime: 60_000, retry: false,
  })
  const current = special && value === special.value ? special.label : picked.data?.[0] ? toPicked(picked.data[0]).title : value
  const rows = found.data ?? []
  const searching = found.isFetching && (found.isPlaceholderData || found.isLoading) || text.trim() !== q
  const pick = (id: string, doc: PickedDocument | null) => { onChange(id, doc); setOpen(false); setText('') }
  const showSpecial = special && (!text.trim() || `${special.label} ${special.hint ?? ''}`.toLowerCase().includes(text.trim().toLowerCase()))

  const list = (
    <Command shouldFilter={false} label={label} className={cn(inline && 'rounded-md border', inline && className)}>
      <div className="relative">
        <CommandInput placeholder={placeholder ?? 'Search documents…'} value={text} onValueChange={setText} />
        {searching && !found.error && <Loader2 className="pointer-events-none absolute top-1/2 right-3 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" aria-label="Searching" />}
      </div>
      <CommandList className={inline ? 'max-h-56' : 'max-h-72'} data-testid="document-picker-list" aria-busy={searching || undefined}>
        {!defs.length ? <p className="p-3 text-sm text-muted-foreground">{types ? 'You cannot read documents of these types.' : 'No document type to pick from.'}</p>
          : found.error ? <div className="p-2"><ErrorState size="compact" error={found.error} onRetry={() => found.refetch()} /></div>
          : found.isLoading ? <div className="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />{q ? 'Searching…' : 'Loading…'}</div>
          : <>
            {showSpecial && (
              <CommandItem value={special.value} onSelect={() => pick(special.value, null)} data-testid="doc-picker-special">
                <Check className={cn('size-4', value === special.value ? 'opacity-100' : 'opacity-0')} />
                <span className="min-w-0 flex-1 truncate">{special.label}</span>
                {special.hint && <span className="shrink-0 text-xs text-muted-foreground">{special.hint}</span>}
              </CommandItem>
            )}
            {rows.map((d) => (
              <CommandItem key={d.id} value={d.id} onSelect={() => pick(d.id, d)} data-doc={d.id} data-testid="document-picker-option">
                <Check className={cn('size-4', d.id === value ? 'opacity-100' : 'opacity-0')} />
                <span className="min-w-0 flex-1 truncate">{d.title}</span>
                {defs.length > 1 && <span className="shrink-0 text-[11px] text-muted-foreground">{typeLabel(p.schema, d.type)}</span>}
              </CommandItem>
            ))}
            {!rows.length && !showSpecial && !searching && <p className="px-3 py-4 text-center text-sm text-muted-foreground" role="status">{q ? 'No document matches.' : 'No documents yet.'}</p>}
            {!q && rows.length >= LIMIT && <p className="px-3 py-2 text-xs text-muted-foreground">The most recently updated. Type to search all documents.</p>}
          </>}
      </CommandList>
    </Command>
  )
  if (inline) return list
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setText('') }}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" role="combobox" aria-expanded={open} aria-label={label} className={cn('w-full min-w-0 justify-between font-normal', className)}>
          <span className={cn('truncate', !value && 'text-muted-foreground')}>{value ? current : emptyLabel ?? 'Pick a document…'}</span>
          <ChevronsUpDown className="opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))] p-0">{list}</PopoverContent>
    </Popover>
  )
}
