// TES-779: the media library's list header (components/app/list-header): search, Filter (kind, upload date, tags, who
// uploaded it, file type, usage, alt text, near-duplicates) with a chip per filter, Display (the sort and grid, list or
// the Storage overview), the count and Copy link to this view; a selection swaps the row for the bulk bar. The filters
// stay MediaFilters in the URL (api.ts filtersToParams: the same keys as the asset list's API); this file only maps
// them to and from the header's dimensions. The upload date's chip is its own (DateFilter: presets and a calendar).
import { useMemo, type ReactNode } from 'react'
import { ChartPie, LayoutGrid, List, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ListHeader, type ListDim, type ListDisplay, type ListSort, type ListViewApi } from '@/components/app/list-header'
import type { DimFilter } from '@/lib/list-view'
import { ASSET_KINDS, NO_FILTERS, type AssetKind, type DatePreset, type Facets, type MediaFilters, type Sort } from './api'
import { DATE_PRESETS } from '@/lib/datefilter'
import { DateFilter, type MediaView } from './MediaToolbar'
import { DateChoice } from '@/components/app/filter-bar/DateChoice'

const KIND_PLURAL: Record<AssetKind, string> = { image: 'Images', vector: 'Vectors', pdf: 'PDFs', document: 'Documents', video: 'Video', audio: 'Audio', archive: 'Archives', other: 'Other' }

/** The header's dimensions; the ids are the URL's (and the API's) keys. */
const DIMS: ListDim[] = [
  { id: 'kind', label: 'Kind', hint: 'Images, vectors, PDFs, documents, video, audio…', values: ASSET_KINDS.map((k) => ({ value: k, label: KIND_PLURAL[k] })) },
  { id: 'date', label: 'Uploaded', hint: 'When the file was uploaded: a preset or a range', single: true, values: DATE_PRESETS.map((d) => ({ value: d.id, label: d.label })) },
  { id: 'tag', label: 'Tag', hint: 'The tags on the file' },
  { id: 'uploader', label: 'Uploaded by', hint: 'The person or token that uploaded it' },
  { id: 'mime', label: 'File type', hint: 'The exact kind of file, such as image/png', mono: true },
  { id: 'usage', label: 'Usage', hint: 'Used in documents, or not used anywhere', single: true, values: [{ value: 'used', label: 'Used in documents' }, { value: 'unused', label: 'Not used anywhere' }] },
  { id: 'visibility', label: 'Visibility', hint: 'Private files, or files anyone with the address can open', single: true, values: [{ value: 'private', label: 'Private' }, { value: 'public', label: 'Public' }] },
  { id: 'alt', label: 'Alt text', hint: 'Images without alt text in the default language', single: true, values: [{ value: 'missing', label: 'Missing alt text' }] },
  { id: 'suggested', label: 'Suggested tags', hint: 'Images with tags AI suggested, waiting for you to add or dismiss them', single: true, values: [{ value: '1', label: 'Waiting for review' }] },
  { id: 'duplicates', label: 'Look-alikes', hint: 'Images that have a near-duplicate', single: true, values: [{ value: '1', label: 'Near-duplicates' }] },
]

/** Each sort of the library as a field and an order (the menu's choices in api.ts SORTS). */
const SORT_OF: Record<Sort, { sort: string; order: 'asc' | 'desc' }> = {
  newest: { sort: 'created', order: 'desc' }, oldest: { sort: 'created', order: 'asc' }, name: { sort: 'name', order: 'asc' }, 'name-desc': { sort: 'name', order: 'desc' },
  size: { sort: 'size', order: 'desc' }, 'size-asc': { sort: 'size', order: 'asc' }, requests: { sort: 'requests', order: 'desc' }, 'requests-asc': { sort: 'requests', order: 'asc' },
}
const SORTS: ListSort[] = [{ id: 'created', label: 'Uploaded', kind: 'time' }, { id: 'name', label: 'Name', kind: 'text', firstOrder: 'asc' }, { id: 'size', label: 'Size', kind: 'number' }]
/** TES-983: for people who read analytics, while the module is on. */
const REQUESTS_SORT: ListSort = { id: 'requests', label: 'Requests in 90 days', kind: 'number' }
const UNREQUESTED = { value: 'unrequested', label: 'Used, no request in 90 days' }
const LAYOUTS = [{ id: 'grid', label: 'Grid', icon: LayoutGrid }, { id: 'list', label: 'List', icon: List }, { id: 'storage', label: 'Storage', icon: ChartPie }]

const one = (v: DimFilter | null) => v?.in[0] ?? ''

export function MediaListHeader({ value, facets, total, onChange, view, onView, selection, display, lockedKinds, dialog, className }: {
  value: MediaFilters
  facets?: Facets
  total?: number
  onChange: (patch: Partial<MediaFilters>) => void
  /** The layouts (the library page; the picker has none). */
  view?: MediaView
  onView?: (v: MediaView) => void
  selection?: { count: number; total: number; onSelectAll: () => void; onClear: () => void; actions: ReactNode }
  /** TES-797: the list layout's Group by and columns. */
  display?: ListDisplay
  /** The kinds a field takes (an image field: images and vectors): Kind offers only these. */
  lockedKinds?: AssetKind[]
  /** TES-797: in the asset picker (a dialog): its own filters, no page shortcuts and no Copy link. */
  dialog?: boolean
  className?: string
}) {
  const p = useProject()
  const traffic = p.moduleOn('analytics') && p.can('analytics:read')
  // TES-824: Uploaded picks one choice in the shared DateChoice (presets and a custom range), in the menu and its chip.
  const dims = useMemo(() => DIMS.map((d) => (d.id === 'kind' && lockedKinds ? { ...d, values: d.values!.filter((x) => lockedKinds.includes(x.value as AssetKind)) }
    : d.id === 'date' ? { ...d, editor: (done: () => void) => <DateChoice anyTime label="Upload date" value={null} onChange={(v) => { onChange({ date: v?.preset ?? '', from: v?.from ?? '', to: v?.to ?? '' }); done() }} /> }
    : d.id === 'usage' && traffic ? { ...d, hint: 'Used in documents, not used anywhere, or used but not asked for', values: [...d.values!, UNREQUESTED] }
    : d)), [lockedKinds, onChange, traffic])
  const api: ListViewApi = useMemo(() => {
    const dims: Partial<Record<string, DimFilter>> = {}
    const list = (xs: string[]) => (xs.length ? { in: xs, not: [] } : undefined)
    const single = (x: string) => (x ? { in: [x], not: [] } : undefined)
    Object.assign(dims, {
      kind: list(value.kind), date: single(value.date), tag: list(value.tags), uploader: list(value.uploader), mime: list(value.mime),
      usage: single(value.usage), visibility: single(value.visibility), alt: single(value.alt), suggested: single(value.suggested ? '1' : ''), duplicates: single(value.duplicates ? '1' : ''),
    })
    for (const k of Object.keys(dims)) if (!dims[k]) delete dims[k]
    return {
      q: value.q,
      dims,
      setQ: (q) => onChange({ q: q ?? '' }),
      setDim: (id, v) => {
        const vals = v?.in ?? []
        switch (id) {
          case 'kind': return onChange({ kind: vals.filter((k): k is AssetKind => (ASSET_KINDS as readonly string[]).includes(k)) })
          case 'date': return onChange({ date: one(v) as '' | DatePreset, from: '', to: '' })
          case 'tag': return onChange({ tags: vals })
          case 'uploader': return onChange({ uploader: vals })
          case 'mime': return onChange({ mime: vals })
          case 'usage': return onChange({ usage: one(v) as MediaFilters['usage'] })
          case 'visibility': return onChange({ visibility: one(v) as MediaFilters['visibility'] })
          case 'alt': return onChange({ alt: one(v) === 'missing' ? 'missing' : '' })
          case 'suggested': return onChange({ suggested: one(v) === '1' })
          case 'duplicates': return onChange({ duplicates: one(v) === '1' })
        }
      },
      clearAll: () => onChange({ q: '', ...NO_FILTERS }),
    }
  }, [value, onChange])
  const s = SORT_OF[value.sort]
  const sortState = {
    sort: s.sort, order: s.order,
    setSort: (id: string | undefined, order: 'asc' | 'desc' = 'desc') => {
      const key = (Object.keys(SORT_OF) as Sort[]).find((k) => SORT_OF[k].sort === (id ?? 'created') && SORT_OF[k].order === order) ?? 'newest'
      onChange({ sort: key })
    },
  }
  const facetsOf = (dim: string) => {
    if (!facets) return undefined
    switch (dim) {
      case 'kind': return ASSET_KINDS.filter((k) => (!lockedKinds || lockedKinds.includes(k)) && (facets.kinds[k] || value.kind.includes(k))).map((k) => ({ value: k, label: KIND_PLURAL[k], count: facets.kinds[k] ?? 0 }))
      case 'tag': return facets.tags.slice(0, 60).map((t) => ({ value: t.tag, count: t.count }))
      case 'uploader': return facets.uploaders.map((u) => ({ value: u.id, label: `${u.name}${u.kind === 'token' ? ' (token)' : ''}`, count: u.count }))
      case 'mime': return facets.mimeTypes.slice(0, 40).map((m) => ({ value: m.mime, count: m.count }))
      case 'usage': return [{ value: 'used', label: 'Used in documents', count: facets.usage.used ?? 0 }, { value: 'unused', label: 'Not used anywhere', count: facets.usage.unused ?? 0 }]
      case 'visibility': return [{ value: 'private', label: 'Private', count: facets.visibility?.private ?? 0 }, { value: 'public', label: 'Public', count: facets.visibility?.public ?? 0 }]
      case 'alt': return [{ value: 'missing', label: 'Missing alt text', count: facets.altText?.missing ?? 0 }]
      case 'suggested': return [{ value: '1', label: 'Waiting for review', count: facets.suggestedTags ?? 0 }]
      case 'duplicates': return value.duplicates && facets.nearDuplicates !== undefined ? [{ value: '1', label: 'Near-duplicates', count: facets.nearDuplicates }] : undefined
    }
    return undefined
  }
  return (
    <ListHeader id={dialog ? 'media-picker' : 'media'} className={className} view={api} dims={dims} facets={facetsOf} search={{ placeholder: 'Search name, title, alt text, tags…', label: 'Search assets' }}
      valueLabel={(dim, v) => (dim === 'uploader' ? facets?.uploaders.find((u) => u.id === v)?.name ?? v : dims.find((d) => d.id === dim)?.values?.find((x) => x.value === v)?.label ?? v)}
      sort={{ state: sortState, options: traffic ? [...SORTS, REQUESTS_SORT] : SORTS, defaultSort: 'created' }} display={display} shortcuts={!dialog} copyLink={!dialog}
      layout={view && onView ? { value: view, options: LAYOUTS, onChange: (v) => onView(v as MediaView) } : undefined}
      count={total !== undefined ? `${total.toLocaleString()} ${total === 1 ? 'file' : 'files'}` : undefined}
      linkDrop={['asset']}
      renderChip={(dim) => (dim === 'date' ? <DateFilter value={value} onChange={onChange} chip /> : undefined)}
      chips={value.similarTo ? (
        <span role="listitem" className="inline-flex h-7 items-center gap-1 rounded-md border bg-secondary pr-1 pl-2 text-xs">
          Similar to one image
          <button type="button" className="rounded-sm p-0.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" aria-label="Remove filter Similar to one image" onClick={() => onChange({ similarTo: '' })}><X className="size-3" /></button>
        </span>
      ) : undefined}
      selection={selection ? { ...selection, testId: 'bulk-bar' } : undefined} />
  )
}
