// TES-674: the one document picker of the Query builder, saved-view filters and automation tests. It asks the server:
// the search engine (POST /p/:pid/v1/search/:dataset, drafts perspective, the types as a filter) as the person types,
// so every document can be found, not only the newest ones. Without text it lists the most recently updated documents.
// Form submissions are not in the search index and are matched by GROQ, and a typed document id is looked up as it is
// (both as the ⌘K palette does). The list is a cmdk listbox: arrows move, Enter picks, Escape closes the popover.
//   default: a combobox button that opens the list in a popover; `inline`: the search field with the list below it.
//   TES-827: `multiple` picks several (Enter toggles, the list stays), `marked` shows documents that cannot be picked
//   with a note (a release's own documents), and `status` adds each document's status (draft, changed, published).
// TES-909: the list keeps the previous results until the search for the new text answers. Enter in that window is held
// and picks the first match of the fresh results; the rows of each answer are new items, so the first one is active.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Check, ChevronsUpDown, Loader2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { typeLabel } from '@/lib/schema'
import { useDebounced } from '@/lib/hooks'
import { display, titleSelectExpr } from '@/lib/preview'
import { paletteFormQuery, paletteIdQuery } from '@/lib/palette'
import { isSearchIndexed } from '@/lib/search'
import type { TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { ErrorState, StatusBadge } from './common'

export type PickedStatus = 'draft' | 'changed' | 'published'
export interface PickedDocument { id: string; type: string; title: string; /** with `status` */ status?: PickedStatus }
type Row = { _id: string; _type: string; title?: unknown }
type Project = ReturnType<typeof useProject>

const LIMIT = 30
const baseId = (id: string) => id.replace(/^drafts\./, '')
// A type's preview can name a localized field as it is, so a title can come as { en, de }: `display` picks the language.
const toPicked = (d: Row, lang: string): PickedDocument => ({ id: baseId(d._id), type: d._type, title: display(d.title, lang) || 'Untitled' })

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
  return rows.map((d) => toPicked(d, lang)).filter((d) => !seen.has(d.id) && !!seen.add(d.id)).slice(0, LIMIT)
}

/** TES-827: each document's status from one query of the raw ids (a draft, the published document or both). */
export async function withStatus(p: Project, dataset: string, docs: PickedDocument[]): Promise<PickedDocument[]> {
  if (!docs.length) return docs
  const rows = await p.papi.query<{ _id: string }[]>(dataset, '*[_id in $ids]{_id}', { ids: docs.flatMap((d) => [d.id, `drafts.${d.id}`]) }, 'raw', 'studio.document-picker')
  const ids = new Set(rows.map((r) => r._id))
  return docs.map((d) => ({ ...d, status: !ids.has(`drafts.${d.id}`) ? 'published' : ids.has(d.id) ? 'changed' : 'draft' }))
}

interface Common {
  /** Type names to pick from; left out: every document type the person may read. */
  types?: string[]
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
  /** TES-827: documents listed but not pickable, with a short note each (e.g. "In this release"). */
  marked?: ReadonlyMap<string, string>
  /** TES-827: show each document's status (draft, changed, published). */
  status?: boolean
}
/** One document: `value` is the picked id ("" for none). */
interface Single { value: string; onChange: (id: string, doc: PickedDocument | null) => void; multiple?: undefined }
/** TES-827: several documents: picking toggles one and the list stays open. */
interface Multiple { multiple: { selected: ReadonlySet<string>; onToggle: (doc: PickedDocument) => void }; value?: undefined; onChange?: undefined }
export type DocumentPickerProps = Common & (Single | Multiple)

/** The title of one document of these types, in the language: undefined while it loads, null when there is none. */
export function useDocumentTitle({ dataset, types, id, lang, enabled = true }: { dataset: string; types: TypeDef[]; id: string; lang?: string; enabled?: boolean }): string | null | undefined {
  const p = useProject()
  const language = lang ?? p.defaultLocale, names = types.map((t) => t.name)
  const q = useQuery({
    queryKey: ['document-picker-value', p.pid, dataset, names.join(','), language, id],
    queryFn: () => p.papi.query<Row[]>(dataset, `*[_type in $types && _id == $id][0...1]{_id, _type, "title": ${titleSelectExpr(types)}}`, { types: names, id, lang: language }, 'drafts', 'studio.document-picker'),
    enabled: enabled && !!id && types.length > 0, staleTime: 60_000, retry: false,
  })
  return q.data ? (q.data[0] ? toPicked(q.data[0], language).title : null) : undefined
}

export function DocumentPicker({ types, value = '', onChange, multiple, label, lang, dataset, special, inline, placeholder, emptyLabel, className, marked, status }: DocumentPickerProps) {
  const p = useProject()
  const ds = dataset ?? p.ds
  const language = lang ?? p.defaultLocale
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const q = useDebounced(text.trim(), 200)
  // TES-909: an Enter pressed while the search for the current text has not answered.
  const heldEnter = useRef(false)
  const defs = p.schema.types.filter((t): t is TypeDef => t.type === 'document' && p.canReadType(t.name) && (!types || types.includes(t.name)))
  const key = defs.map((t) => t.name).join(',')
  const found = useQuery({
    queryKey: ['document-picker', p.pid, ds, key, language, q, !!status],
    // The answer carries its text: the rows of each answer are keyed by it (see the rows below).
    queryFn: () => findDocuments(p, ds, defs, q, language).then((d) => (status ? withStatus(p, ds, d) : d)).then((docs) => ({ q, docs })),
    enabled: defs.length > 0 && (inline || open), staleTime: 30_000, retry: false, placeholderData: keepPreviousData,
  })
  // The picked document's title, wherever it is in the list (or not in it at all).
  const picked = useDocumentTitle({ dataset: ds, types: defs, id: value, lang: language, enabled: !inline && value !== special?.value })
  const current = special && value === special.value ? special.label : picked ?? value
  const rows = found.data?.docs ?? []
  const searching = found.isFetching && (found.isPlaceholderData || found.isLoading) || text.trim() !== q
  const pick = (id: string, doc: PickedDocument | null) => {
    if (multiple) { if (doc) multiple.onToggle(doc); return }
    onChange!(id, doc); setOpen(false); setText('')
  }
  const isPicked = (id: string) => (multiple ? multiple.selected.has(id) : id === value)
  const showSpecial = special && (!text.trim() || `${special.label} ${special.hint ?? ''}`.toLowerCase().includes(text.trim().toLowerCase()))
  const changeText = (t: string) => { heldEnter.current = false; setText(t) }
  // TES-868: the active row is ours, not cmdk's. cmdk keeps the active item by value and picks the first one only when
  // the search text changes, so after an answer that no longer has the active row nothing was active and Enter did
  // nothing. Each answer makes its first row that can be picked active (or keeps the active row when it is still there).
  const [active, setActive] = useState('')
  const firstPickable = showSpecial ? special.value : rows.find((d) => !marked?.has(d.id))?.id ?? ''
  const selectable = (v: string) => (showSpecial && v === special.value) || rows.some((d) => d.id === v && !marked?.has(d.id))
  useEffect(() => {
    if (!selectable(active)) setActive(firstPickable)
  }, [found.data, showSpecial]) // eslint-disable-line react-hooks/exhaustive-deps
  // Enter while searching would pick from the previous results (cmdk acts on the active item of the list on screen):
  // hold it until the answer is in.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || !searching) return
    e.preventDefault()
    heldEnter.current = true
  }
  // The answer is in: the held Enter picks the first match that can be picked (the item cmdk makes active).
  useEffect(() => {
    if (searching || !heldEnter.current) return
    heldEnter.current = false
    if (found.error || found.isPlaceholderData) return
    if (showSpecial) pick(special.value, null)
    else { const first = rows.find((d) => !marked?.has(d.id)); if (first) pick(first.id, first) }
  })

  const list = (
    <Command shouldFilter={false} label={label} onKeyDown={onKeyDown} value={active} onValueChange={setActive} className={cn(inline && 'rounded-md border', inline && className)}>
      <div className="relative">
        <CommandInput placeholder={placeholder ?? 'Search documents…'} value={text} onValueChange={changeText} />
        {searching && !found.error && <Loader2 className="pointer-events-none absolute top-1/2 right-3 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" aria-label="Searching" />}
      </div>
      <CommandList className={inline && !multiple ? 'max-h-56' : 'max-h-72'} data-testid="document-picker-list" aria-busy={searching || undefined} aria-multiselectable={multiple ? true : undefined}>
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
            {rows.map((d) => {
              const note = marked?.get(d.id)
              const on = isPicked(d.id)
              return (
                // Keyed by the answer's text too: a new answer mounts new items (the active row is set above).
                <CommandItem key={`${found.data?.q}\n${d.id}`} value={d.id} onSelect={() => pick(d.id, d)} disabled={!!note} data-doc={d.id} data-testid="document-picker-option"
                  aria-checked={multiple ? on : undefined} data-picked={on || undefined}>
                  {multiple
                    ? <span aria-hidden className={cn('flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-input shadow-xs', (on || note) && 'border-primary bg-primary text-primary-foreground', note && 'opacity-50')}>{(on || note) && <Check className="size-3 text-current" />}</span>
                    : <Check className={cn('size-4', on ? 'opacity-100' : 'opacity-0')} />}
                  <span className="min-w-0 flex-1 truncate">{d.title}</span>
                  {note && <span className="shrink-0 text-[11px] text-muted-foreground" data-testid="document-picker-note">{note}</span>}
                  {defs.length > 1 && <span className="shrink-0 text-[11px] text-muted-foreground">{typeLabel(p.schema, d.type)}</span>}
                  {d.status && <StatusBadge compact status={d.status} />}
                </CommandItem>
              )
            })}
            {!rows.length && !showSpecial && !searching && <p className="px-3 py-4 text-center text-sm text-muted-foreground" role="status">{q ? 'No document matches.' : 'No documents yet.'}</p>}
            {!q && rows.length >= LIMIT && <p className="px-3 py-2 text-xs text-muted-foreground">The most recently updated. Type to search all documents.</p>}
          </>}
      </CommandList>
    </Command>
  )
  if (inline) return list
  return (
    <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) changeText('') }}>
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
