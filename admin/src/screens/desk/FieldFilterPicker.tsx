// TES-863: the value picker of a field's first-level Filter entry (screens/pages/fieldFilters.ts): search the values,
// tick several, "is any of" or "is none of", Apply. The values come from where they live: a field's options, Yes / No for
// a boolean, the project's sites and members, the referenced documents (the search engine, as the document picker asks
// it, so every document can be found) and the values the documents hold (tags). No counts: they would cost a query per
// value. A chip's label reads the same names (useEntryLabels).
import { useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Check, Loader2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useDebounced } from '@/lib/hooks'
import { useProjectMembers } from '@/lib/queries'
import { titleSelectExpr } from '@/lib/preview'
import { findDocuments } from '@/components/app/DocumentPicker'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import { MAX_ANY, NOT_SET, type DimValue, type FieldEntry } from '@/screens/pages/fieldFilters'

type Item = { value: string; label: string }
type Project = ReturnType<typeof useProject>

/** How "Not set" reads for an entry. */
const notSetLabel = (e: FieldEntry) => (e.kind === 'sites' ? 'No site' : 'Not set')

/** The values an entry offers: a closed set, or what the search finds (references), or what the documents hold. */
function useEntryValues(e: FieldEntry, type: string, text: string) {
  const p = useProject()
  const q = useDebounced(text.trim(), 250)
  const members = useProjectMembers(p.pid, e.kind === 'person' || e.kind === 'persons')
  const refs = e.kind === 'ref' || e.kind === 'refs'
  const refTypes = useMemo(() => p.schema.types.filter((t) => e.refTypes?.includes(t.name)), [p.schema, e.refTypes])
  const docs = useQuery({
    queryKey: ['field-filter', p.pid, p.ds, 'refs', e.refTypes?.join(','), q], enabled: refs && refTypes.length > 0, placeholderData: keepPreviousData, staleTime: 30_000,
    queryFn: () => findDocuments(p, p.ds, refTypes, q, p.defaultLocale).then((r) => r.map((d): Item => ({ value: d.id, label: d.title }))),
  })
  const held = useQuery({
    queryKey: ['field-filter', p.pid, p.ds, 'values', type, e.id], enabled: e.kind === 'strings' && !e.values, staleTime: 30_000,
    queryFn: () => p.papi.query<unknown[]>(p.ds, `array::unique(*[_type == $type && defined(${e.id})].${e.id}[])`, { type }, 'drafts', 'studio.list-filter')
      .then((r) => [...new Set(r.filter((x): x is string => typeof x === 'string' && x !== ''))].sort((a, b) => a.localeCompare(b)).slice(0, 1000).map((v): Item => ({ value: v, label: v }))),
  })
  if (refs) return { items: docs.data ?? [], loading: docs.isLoading, error: docs.error, retry: () => docs.refetch(), server: true }
  if (e.kind === 'person' || e.kind === 'persons') {
    const items = [{ value: '@me', label: 'Me' }, ...(members.data ?? []).map((m): Item => ({ value: m.id, label: m.name || m.email }))]
    return { items, loading: members.isLoading, error: members.error, retry: () => members.refetch(), server: false }
  }
  if (e.kind === 'sites') return { items: p.sites.map((s): Item => ({ value: s.id, label: s.name })), loading: false, error: null, retry: () => {}, server: false }
  if (e.values) return { items: e.values, loading: false, error: null, retry: () => {}, server: false }
  return { items: held.data ?? [], loading: held.isLoading, error: held.error, retry: () => held.refetch(), server: false }
}

/** Titles of referenced documents (drafts first), for chips and picked values. */
function useRefTitles(p: Project, ids: string[], types: string[]) {
  const typeDefs = p.schema.types.filter((t) => types.includes(t.name))
  return useQuery({
    queryKey: ['field-filter', p.pid, p.ds, 'titles', [...ids].sort().join(',')], enabled: ids.length > 0 && typeDefs.length > 0, staleTime: 60_000,
    queryFn: async () => {
      const rows = await p.papi.query<{ _id: string; title?: unknown }[]>(p.ds, `*[_id in $ids]{_id, "title": ${titleSelectExpr(typeDefs)}}`, { ids: ids.flatMap((id) => [id, `drafts.${id}`]), lang: p.defaultLocale }, 'raw', 'studio.list-filter')
      const out = new Map<string, string>()
      for (const r of rows) { const id = r._id.replace(/^drafts\./, ''); if (typeof r.title === 'string' && r.title && (!out.has(id) || r._id.startsWith('drafts.'))) out.set(id, r.title) }
      return out
    },
  })
}

/** How each value of each entry reads ("News", "Me", "Separe Journal", "Not set"), for the chips. */
export function useEntryLabels(entries: FieldEntry[], values: Map<string, DimValue>) {
  const p = useProject()
  const refIds = entries.filter((e) => e.kind === 'ref' || e.kind === 'refs').flatMap((e) => { const v = values.get(e.id); return v ? [...v.in, ...v.not] : [] }).filter((x) => x !== NOT_SET && x !== '@page')
  const refTypes = [...new Set(entries.flatMap((e) => e.refTypes ?? []))]
  const titles = useRefTitles(p, [...new Set(refIds)], refTypes)
  const people = entries.some((e) => (e.kind === 'person' || e.kind === 'persons') && values.has(e.id))
  const members = useProjectMembers(p.pid, people)
  return (e: FieldEntry, v: string): string => {
    if (v === NOT_SET) return notSetLabel(e)
    if (v === '@page') return 'This page'
    if (v === '@me') return 'Me'
    if (e.kind === 'sites') return p.sites.find((s) => s.id === v)?.name ?? v
    if (e.kind === 'person' || e.kind === 'persons') { const m = members.data?.find((x) => x.id === v); return m ? m.name || m.email : v }
    if (e.kind === 'ref' || e.kind === 'refs') return titles.data?.get(v) ?? (titles.isLoading ? '…' : v)
    return e.values?.find((x) => x.value === v)?.label ?? v
  }
}

/** A chip's words: "News, Guides", "not Podcast", "News, not Podcast". */
export function entryChipText(value: DimValue, label: (v: string) => string): string {
  const list = (vals: string[]) => vals.slice(0, 3).map(label).join(', ') + (vals.length > 3 ? ` +${vals.length - 3}` : '')
  return [value.in.length ? list(value.in) : '', value.not.length ? `not ${list(value.not)}` : ''].filter(Boolean).join(', ')
}

export function FieldFilterPicker({ entry: e, type, value, label, onApply, onDone }: {
  entry: FieldEntry
  /** The list's document type (the values documents hold). */
  type: string
  value: DimValue | null
  /** How a value reads (the chips' names: picked references keep their titles). */
  label: (v: string) => string
  onApply: (v: DimValue | null) => void
  onDone: () => void
}) {
  const [mode, setMode] = useState<'in' | 'not'>(value && !value.in.length && value.not.length ? 'not' : 'in')
  const [sel, setSel] = useState<Set<string>>(new Set(mode === 'in' ? value?.in ?? [] : value?.not ?? []))
  const [text, setText] = useState('')
  const src = useEntryValues(e, type, text)
  const switchMode = (m: string) => { if (m !== 'in' && m !== 'not') return; setMode(m); setSel(new Set((m === 'in' ? value?.in : value?.not)?.filter((v) => m === 'in' || v !== NOT_SET) ?? [])) }
  const full = mode === 'in' && sel.size >= MAX_ANY
  const toggle = (v: string) => setSel((s) => { const n = new Set(s); if (n.has(v)) n.delete(v); else if (!(mode === 'in' && n.size >= MAX_ANY)) n.add(v); return n })
  const apply = () => {
    const chosen = [...sel]
    const next = mode === 'in' ? { in: chosen, not: (value?.not ?? []).filter((v) => !chosen.includes(v)) } : { in: (value?.in ?? []).filter((v) => !chosen.includes(v)), not: chosen }
    onApply(next.in.length || next.not.length ? next : null)
    onDone()
  }
  // Picked values first while they are not among the suggestions (a reference the search does not list), then the rest.
  const known = new Set(src.items.map((x) => x.value))
  const picked = [...sel].filter((v) => v !== NOT_SET && !known.has(v)).map((v): Item => ({ value: v, label: label(v) }))
  const notSet = e.notSet && mode === 'in' ? [{ value: NOT_SET, label: notSetLabel(e) }] : []
  const noun = e.label.toLowerCase()
  const item = (x: Item) => {
    const on = sel.has(x.value)
    return (
      <CommandItem key={x.value} value={`${x.label} ${x.value}`} onSelect={() => toggle(x.value)} disabled={!on && full} data-picked={on} data-testid="field-filter-value">
        <span className={cn('flex size-4 shrink-0 items-center justify-center rounded-[4px] border', on && 'border-primary bg-primary text-primary-foreground')} aria-hidden>{on && <Check className="size-3" />}</span>
        <span className={cn('min-w-0 flex-1 truncate', x.value === NOT_SET && 'text-muted-foreground')}>{x.label}</span>
      </CommandItem>
    )
  }
  return (
    <div className="-m-3 flex flex-col" data-testid="field-filter-picker" data-field={e.id}
      // Cmd/Ctrl+Enter applies from anywhere in the picker, before the list takes Enter as a pick.
      onKeyDownCapture={(ev) => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); ev.stopPropagation(); apply() } }}>
      {e.neg && (
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <span className="text-xs text-muted-foreground">{e.hint}</span>
          <ToggleGroup type="single" size="sm" variant="outline" value={mode} onValueChange={switchMode} aria-label="Match" data-testid="field-filter-mode">
            <ToggleGroupItem value="in" className="px-2 text-xs">Is any of</ToggleGroupItem>
            <ToggleGroupItem value="not" className="px-2 text-xs">Is none of</ToggleGroupItem>
          </ToggleGroup>
        </div>
      )}
      <Command shouldFilter={!src.server}>
        <CommandInput placeholder={`Search ${noun}`} value={text} onValueChange={setText} aria-label={`Search ${noun}`} />
        <CommandList className="max-h-64">
          {src.loading ? (
            <div className="flex items-center gap-2 px-3 py-6 text-sm text-muted-foreground" role="status" data-testid="field-filter-loading"><Loader2 className="size-4 animate-spin" />Loading {noun}…</div>
          ) : src.error ? (
            <div className="space-y-2 px-3 py-4 text-sm" role="alert" data-testid="field-filter-error">
              <p className="text-muted-foreground">The {noun} could not be loaded.</p>
              <Button size="sm" variant="outline" onClick={src.retry}>Try again</Button>
            </div>
          ) : (
            <>
              <CommandEmpty>{text.trim() ? 'Nothing matches.' : `No ${noun} to pick yet.`}</CommandEmpty>
              {picked.length > 0 && <CommandGroup heading="Picked">{picked.map(item)}</CommandGroup>}
              {src.items.length > 0 && <CommandGroup heading={src.server && !text.trim() ? 'Recently edited' : undefined}>{src.items.map(item)}</CommandGroup>}
              {notSet.length > 0 && !(src.server && text.trim()) && <CommandGroup>{notSet.map(item)}</CommandGroup>}
            </>
          )}
        </CommandList>
      </Command>
      <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
        <Button size="sm" variant="ghost" onClick={() => { onApply(null); onDone() }} disabled={!value} data-testid="field-filter-remove">Remove</Button>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground tabular-nums" aria-live="polite">{full ? `Up to ${MAX_ANY}` : sel.size ? `${sel.size} selected` : ''}</span>
          <Button size="sm" onClick={apply} disabled={!sel.size && !value} data-testid="field-filter-apply">Apply</Button>
        </div>
      </div>
    </div>
  )
}
