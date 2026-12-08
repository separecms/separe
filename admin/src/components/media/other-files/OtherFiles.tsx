// TES-587: Media › Other files. Every file outside the media library of this dataset, from every file source: comment
// attachments, form uploads, files of private documents and plugin sources. Filters (source, kind, state, uploader,
// date, size, "files of this person", name) live in the URL with the `of.` prefix; the list is a DataTable with
// selection; bulk actions download a ZIP, copy to the library or delete (dry run shown in the confirmation). A file opens
// in a side sheet with a preview. Shown only to people with files:manage (MediaPage decides).
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Check, ChevronDown, Copy, Download, FileQuestion, Files, ListFilter, Loader2, Search, SlidersHorizontal, Trash2, UserSearch, X, Eraser } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { useDebounced } from '@/lib/hooks'
import { fullDate, DATE_LOCALE } from '@/lib/time'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { EmptyState } from '@/components/app/layout'
import { DateFilter } from '../MediaToolbar'
import { KIND_ICONS, KIND_LABELS, checker } from '../shared'
import type { MediaFilters } from '../api'
import { ASSET_KINDS, type AssetKind } from '../api'
import {
  NO_OTHER_FILTERS, SIZE_BUCKETS, STATE_HINTS, STATE_LABELS, activeOtherFilters, filesApi, otherFiltersFrom, otherFiltersTo, otherQuery, useInvalidateOtherFiles, useOtherFiles,
  type FileState, type OtherFile, type OtherFilters, type FileSourceInfo,
} from './api'
import { FileSheet } from './FileSheet'
import { CopyToLibraryDialog, DeleteFilesDialog } from './dialogs'
import { OrphansSheet } from './OrphansSheet'
import { formatBytes } from '@/lib/format'
import { SearchField } from '@/components/app/SearchField'

const STATES: FileState[] = ['live', 'trashed', 'history', 'pending', 'unused']
const KIND_PLURAL: Record<AssetKind, string> = { image: 'Images', vector: 'Vectors', pdf: 'PDFs', document: 'Documents', video: 'Video', audio: 'Audio', archive: 'Archives', other: 'Other' }
const SORTS = [
  { value: 'createdAt:desc', label: 'Newest first' }, { value: 'createdAt:asc', label: 'Oldest first' },
  { value: 'size:desc', label: 'Largest first' }, { value: 'name:asc', label: 'Name A–Z' },
]

/** The source badge: a neutral chip with the source's name (plugin sources say so). */
export function SourceBadge({ file, sources }: { file: Pick<OtherFile, 'source' | 'sourceLabel'>; sources?: FileSourceInfo[] }) {
  const plugin = sources?.find((s) => s.id === file.source)?.plugin
  return <Badge variant="secondary" className="max-w-full truncate font-normal" title={plugin ? `From the ${plugin} plugin` : undefined}>{file.sourceLabel}</Badge>
}
export function StateBadge({ state }: { state: FileState }) {
  return <Badge variant={state === 'live' ? 'outline' : state === 'trashed' ? 'destructive' : 'secondary'} className="font-normal" title={STATE_HINTS[state]}>{STATE_LABELS[state]}</Badge>
}
/** A small preview: the image's thumbnail, else the kind's icon. */
export function FileThumb({ file, className }: { file: OtherFile; className?: string }) {
  const Icon = KIND_ICONS[file.kind] ?? FileQuestion
  const [broken, setBroken] = useState(false)
  return (
    <span className={cn('flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border text-muted-foreground [&_svg]:size-4', checker, className)}>
      {file.thumbUrl && !broken ? <img src={file.thumbUrl} alt="" loading="lazy" className="size-full object-cover" onError={() => setBroken(true)} /> : <Icon aria-hidden />}
    </span>
  )
}
/** A studioUrl of the API (https://host/admin/p/…) as a path of the Studio's router (/p/…). */
export const studioPath = (url: string) => { try { return new URL(url).pathname.replace(/^\/admin(?=\/)/, '') + new URL(url).search } catch { return url } }

export function UsedIn({ file, compact }: { file: OtherFile; compact?: boolean }) {
  const u = file.usedIn[0]
  if (!u) return <span className="text-muted-foreground">—</span>
  const what = u.kind === 'comment' ? 'Comment on' : u.kind === 'submission' ? 'Submission:' : u.kind === 'discussion' ? 'Discussion' : ''
  const label = u.label ?? (u.kind === 'comment' ? 'a document' : u.documentId ?? 'Something')
  const more = file.usedIn.length > 1 ? <span className="text-muted-foreground"> +{file.usedIn.length - 1}</span> : null
  const text = <>{what && !compact && <span className="text-muted-foreground">{what} </span>}{label}</>
  if (!u.studioUrl) return <span className="block max-w-48 truncate" title={u.trashed ? 'In the Trash' : undefined}>{text}{u.trashed && <span className="text-muted-foreground"> (Trash)</span>}{more}</span>
  return <span className="block max-w-48 truncate"><Link to={studioPath(u.studioUrl)} onClick={(e) => e.stopPropagation()} className="underline-offset-4 hover:underline" data-no-row-click>{text}</Link>{more}</span>
}

export function OtherFilesView() {
  const p = useProject()
  const [params, setParams] = useSearchParams()
  const filters = useMemo(() => otherFiltersFrom(params), [params])
  const setFilters = (patch: Partial<OtherFilters>) => setParams((cur) => otherFiltersTo({ ...otherFiltersFrom(cur), ...patch }, cur), { replace: true })
  const table = useTableState({ key: 'of.', defaultSort: 'createdAt', defaultOrder: 'desc', defaultPageSize: 50, pageSizes: [25, 50, 100, 200], resetOn: filters })
  const query = otherQuery(filters, p.ds, table.query)
  const list = useOtherFiles(query)
  const data = list.data
  const files = data?.files
  const openId = params.get('file')
  const setOpen = (id: string | null) => setParams((cur) => { const n = new URLSearchParams(cur); if (id) n.set('file', id); else n.delete('file'); return n }, { replace: !!id && !!params.get('file') })

  // Selection: ids across pages; the bar acts on the files we know.
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [known, setKnown] = useState<Map<string, OtherFile>>(new Map())
  useEffect(() => { if (files?.length) setKnown((m) => { const n = new Map(m); for (const f of files) n.set(f.id, f); return n }) }, [files])
  useEffect(() => setSelected(new Set()), [JSON.stringify(filters), p.ds]) // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = [...selected].map((id) => known.get(id)).filter((f): f is OtherFile => !!f)
  const [copyFiles, setCopyFiles] = useState<OtherFile[] | null>(null)
  const [deleteFiles, setDeleteFiles] = useState<OtherFile[] | null>(null)
  const [orphans, setOrphans] = useState(false)

  const filtered = activeOtherFilters(filters) > 0
  const columns: Column<OtherFile>[] = [
    { id: 'name', header: 'Name', primary: true, className: 'max-w-0', sortable: true, firstOrder: 'asc', cell: (f) => (
      <span className="flex min-w-0 items-center gap-3">
        <FileThumb file={f} />
        <span className="min-w-0">
          <span className="block truncate font-medium" title={f.name}>{f.name}</span>
          <span className="block truncate text-xs text-muted-foreground"><span className="@2xl:hidden">{f.sourceLabel} · {formatBytes(f.size)} · {STATE_LABELS[f.state]}</span><span className="hidden @2xl:inline">{KIND_LABELS[f.kind]}{f.width ? ` · ${f.width} × ${f.height}` : f.pages ? ` · ${f.pages} ${f.pages === 1 ? "page" : "pages"}` : ""}</span></span>
        </span>
      </span>
    ) },
    { id: 'source', header: 'Source', width: '9.5rem', showFrom: '2xl', cell: (f) => <SourceBadge file={f} sources={data?.sources} /> },
    { id: 'size', header: 'Size', width: '6rem', align: 'right', sortable: true, className: 'text-muted-foreground tabular-nums', cell: (f) => formatBytes(f.size) },
    { id: 'by', header: 'Uploaded by', width: '8.5rem', showFrom: '4xl', className: 'truncate', cell: (f) => f.uploadedBy ? <span className="truncate">{f.uploadedBy.name}</span> : <span className="text-muted-foreground">—</span> },
    { id: 'createdAt', header: 'Date', width: '7.5rem', showFrom: 'xl', sortable: true, className: 'text-muted-foreground', cell: (f) => <span title={fullDate(f.createdAt)}>{f.createdAt ? new Date(f.createdAt).toLocaleDateString(DATE_LOCALE, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'}</span> },
    { id: 'state', header: 'State', width: '7rem', showFrom: '2xl', cell: (f) => <StateBadge state={f.state} /> },
    { id: 'used', header: 'Used in', width: '11rem', showFrom: '5xl', cell: (f) => <UsedIn file={f} /> },
  ]

  return (
    <div className="space-y-4" data-testid="other-files">
      {/* The same order as the library's toolbar: search and filters, then the chips, then the active filters. */}
      <Toolbar filters={filters} data={data} onChange={setFilters} sort={`${table.sort ?? 'createdAt'}:${table.order}`} onSort={(v) => { const [s, o] = v.split(':'); table.setSort(s, o as 'asc' | 'desc') }} onOrphans={() => setOrphans(true)}
        chips={<SourceChips sources={data?.sources} value={filters.source} onChange={(source) => setFilters({ source })} />} />
      <DataTable label="Other files" testId="other-files-list" rows={files} rowKey={(f) => f.id} total={data?.total} state={table} loading={list.isLoading} fetching={list.isFetching && !list.isLoading}
        error={list.error} onRetry={() => list.refetch()} onRowClick={(f) => setOpen(f.id)} rowLabel={(f) => f.name} selectedKey={openId} itemLabel="files" maxHeight={null}
        selection={{ selected, onChange: setSelected, label: (f) => `Select ${f.name}`, allLabel: 'Select all files on this page' }}
        rowProps={(f) => ({ 'data-file': f.id, 'data-source': f.source })}
        footer={data && data.total > 0 ? <span className="tabular-nums">{formatBytes(data.bytes)} in {data.total.toLocaleString('en')} {data.total === 1 ? 'file' : 'files'}</span> : undefined}
        empty={filtered
          ? <EmptyState icon={Search} title="No matching files" action={<Button variant="outline" size="sm" onClick={() => setFilters(NO_OTHER_FILTERS)}>Clear filters</Button>}>Try another source, state, person or date.</EmptyState>
          : <EmptyState icon={Files} title="No other files yet" variant="card">Comment attachments, form uploads and files of private documents show up here. They are never part of the media library.</EmptyState>}
        columns={columns} />

      {selected.size > 0 && (
        <BulkBar files={chosen} count={selected.size} onClear={() => setSelected(new Set())} onCopy={() => setCopyFiles(chosen)} onDelete={() => setDeleteFiles(chosen)} />
      )}
      <FileSheet id={openId} onOpenChange={(o) => { if (!o) setOpen(null) }} sources={data?.sources}
        onCopy={(f) => setCopyFiles([f])} onDelete={(f) => setDeleteFiles([f])} />
      <CopyToLibraryDialog files={copyFiles} onOpenChange={(o) => { if (!o) setCopyFiles(null) }} />
      <DeleteFilesDialog files={deleteFiles} sources={data?.sources} onOpenChange={(o) => { if (!o) setDeleteFiles(null) }}
        onDeleted={(ids) => { setSelected((s) => new Set([...s].filter((x) => !ids.includes(x)))); if (openId && ids.includes(openId)) setOpen(null) }} />
      <OrphansSheet open={orphans} onOpenChange={setOrphans} />
    </div>
  )
}

function SourceChips({ sources, value, onChange }: { sources?: FileSourceInfo[]; value: string[]; onChange: (v: string[]) => void }) {
  if (!sources) return <div className="h-7" aria-hidden />
  const total = sources.reduce((n, s) => n + (s.count ?? 0), 0)
  const shown = sources.filter((s) => (s.count ?? 0) > 0 || value.includes(s.id))
  return (
    <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none]" role="group" aria-label="Filter by source" data-testid="other-files-sources">
      <Chip on={!value.length} onClick={() => onChange([])} label="All sources" count={total} />
      {shown.map((s) => <Chip key={s.id} on={value.includes(s.id)} label={s.label} count={s.count} title={s.description}
        onClick={() => onChange(value.includes(s.id) ? value.filter((x) => x !== s.id) : [...value, s.id])} />)}
    </div>
  )
}

function Chip({ on, onClick, label, count, title }: { on: boolean; onClick: () => void; label: string; count?: number; title?: string }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} title={title}
      className={cn('inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        on ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted')}>
      {label}{count !== undefined && <span className={cn('tabular-nums', on ? 'opacity-80' : 'text-muted-foreground')}>{count}</span>}
    </button>
  )
}

function Toolbar({ filters, data, onChange, sort, onSort, onOrphans, chips: sourceChips }: {
  filters: OtherFilters; data?: ReturnType<typeof useOtherFiles>['data']; onChange: (patch: Partial<OtherFilters>) => void
  sort: string; onSort: (v: string) => void; onOrphans: () => void; chips: ReactNode
}) {
  const [q, setQ] = useState(filters.q)
  const dq = useDebounced(q, 250)
  useEffect(() => { if (dq !== filters.q) onChange({ q: dq }) }, [dq]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setQ(filters.q) }, [filters.q])
  const uploaderName = (id: string) => data?.facets.uploaders.find((u) => u.id === id)?.name ?? (id === 'visitor' ? 'Website visitor' : 'Someone')
  const chips: { label: string; clear: () => void }[] = [
    ...filters.kind.map((k) => ({ label: KIND_PLURAL[k] ?? k, clear: () => onChange({ kind: filters.kind.filter((x) => x !== k) }) })),
    ...filters.state.map((s) => ({ label: STATE_LABELS[s] ?? s, clear: () => onChange({ state: filters.state.filter((x) => x !== s) }) })),
    ...filters.uploader.map((u) => ({ label: `By ${uploaderName(u)}`, clear: () => onChange({ uploader: filters.uploader.filter((x) => x !== u) }) })),
    ...(filters.size ? [{ label: SIZE_BUCKETS.find((b) => b.value === filters.size)?.label ?? filters.size, clear: () => onChange({ size: '' }) }] : []),
    ...(filters.person ? [{ label: `Files of ${filters.person}`, clear: () => onChange({ person: '' }) }] : []),
  ]
  const asMedia = { date: filters.date, from: filters.from, to: filters.to } as unknown as MediaFilters
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchField className="min-w-0 flex-1 basis-56" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search file names…" aria-label="Search other files" inputClassName="h-8" />
        <div className="flex flex-wrap items-center gap-2">{/* wraps as one group, as in the library's toolbar */}
          <DateFilter value={asMedia} onChange={(patch) => onChange(patch as Partial<OtherFilters>)} />
          <MoreFilters filters={filters} data={data} onChange={onChange} />
          <PersonFilter value={filters.person} onChange={(person) => onChange({ person })} />
          <Select value={sort} onValueChange={onSort}>
            <SelectTrigger size="sm" className="w-auto gap-1.5" aria-label="Sort"><ListFilter className="size-4 text-muted-foreground" /><SelectValue /></SelectTrigger>
            <SelectContent align="end">{SORTS.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
          </Select>
          <Button size="sm" variant="outline" onClick={onOrphans} data-testid="orphans-open"><Eraser />Orphaned files</Button>
        </div>
      </div>
      {sourceChips}
      {chips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters">
          {chips.map((c) => (
            <span key={c.label} className="inline-flex max-w-full items-center gap-1 rounded-full border bg-muted/50 py-0.5 pr-1 pl-2.5 text-xs">
              <span className="truncate">{c.label}</span><button type="button" onClick={c.clear} className="rounded-full p-0.5 text-muted-foreground hover:bg-background hover:text-foreground" aria-label={`Remove filter ${c.label}`}><X className="size-3" /></button>
            </span>
          ))}
          {chips.length > 1 && <Button size="xs" variant="ghost" onClick={() => onChange({ kind: [], state: [], uploader: [], size: '', person: '' })}>Clear all</Button>}
        </div>
      )}
    </div>
  )
}

function Opt({ on, onClick, children, count }: { on: boolean; onClick: () => void; children: ReactNode; count?: number }) {
  return (
    <button type="button" role="menuitemcheckbox" aria-checked={on} onClick={onClick} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none">
      <span className={cn('flex size-4 shrink-0 items-center justify-center rounded border', on && 'border-primary bg-primary text-primary-foreground')}>{on && <Check className="size-3" />}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>{count !== undefined && <span className="text-xs text-muted-foreground tabular-nums">{count}</span>}
    </button>
  )
}

function MoreFilters({ filters, data, onChange }: { filters: OtherFilters; data?: ReturnType<typeof useOtherFiles>['data']; onChange: (patch: Partial<OtherFilters>) => void }) {
  const n = filters.kind.length + filters.state.length + filters.uploader.length + (filters.size ? 1 : 0)
  const toggle = <T extends string>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
  const count = (facet: { id: string; count: number }[] | undefined, id: string) => facet?.find((x) => x.id === id)?.count ?? 0
  const kinds = ASSET_KINDS.filter((k) => count(data?.facets.kind, k) > 0 || filters.kind.includes(k))
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className={cn('gap-1.5', n > 0 && 'border-primary/50 bg-primary/5')} data-testid="other-files-filters"><SlidersHorizontal />Filters{n > 0 && <Badge className="h-4 min-w-4 px-1 text-[10px]">{n}</Badge>}</Button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={16} className="max-h-[min(70svh,560px)] w-72 overflow-y-auto p-2" role="menu">
        <p className="px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">State</p>
        {STATES.map((s) => <Opt key={s} on={filters.state.includes(s)} onClick={() => onChange({ state: toggle(filters.state, s) })} count={count(data?.facets.state, s)}>{STATE_LABELS[s]}</Opt>)}
        {kinds.length > 0 && <>
          <p className="px-2 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">Kind</p>
          {kinds.map((k) => <Opt key={k} on={filters.kind.includes(k)} onClick={() => onChange({ kind: toggle(filters.kind, k) })} count={count(data?.facets.kind, k)}>{KIND_PLURAL[k]}</Opt>)}
        </>}
        <p className="px-2 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">Size</p>
        {SIZE_BUCKETS.map((b) => <Opt key={b.value} on={filters.size === b.value} onClick={() => onChange({ size: filters.size === b.value ? '' : b.value })}>{b.label}</Opt>)}
        {!!data?.facets.uploaders.length && <>
          <p className="px-2 pt-3 pb-1.5 text-xs font-medium text-muted-foreground">Uploaded by</p>
          {data.facets.uploaders.slice(0, 40).map((u) => <Opt key={u.id} on={filters.uploader.includes(u.id)} onClick={() => onChange({ uploader: toggle(filters.uploader, u.id) })} count={u.count}>{u.name}</Opt>)}
        </>}
      </PopoverContent>
    </Popover>
  )
}

/** "Files of this person" (data subject requests): an email address or a member, matched as the guide defines. */
function PersonFilter({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState(value)
  useEffect(() => { if (open) setText(value) }, [open, value])
  const valid = /^\S+@\S+\.\S+$/.test(text.trim()) || /^usr_[A-Za-z0-9]+$/.test(text.trim())
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className={cn('gap-1.5', value && 'border-primary/50 bg-primary/5')} data-testid="person-filter"><UserSearch />Person<ChevronDown className="opacity-50" /></Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={16} className="w-80 space-y-3">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (valid) { onChange(text.trim()); setOpen(false) } }}>
          <div className="space-y-1.5">
            <Label htmlFor="person-filter-input">Files of this person</Label>
            <Input id="person-filter-input" autoFocus type="text" inputMode="email" value={text} onChange={(e) => setText(e.target.value)} placeholder="ana@example.com" />
            <p className="text-xs text-muted-foreground">Their uploads, and form uploads whose submission has this address in an email field (exact match). For a data subject request.</p>
          </div>
          <div className="flex justify-end gap-2">
            {value && <Button type="button" size="sm" variant="ghost" onClick={() => { onChange(''); setOpen(false) }}>Clear</Button>}
            <Button type="submit" size="sm" disabled={!valid}>Show files</Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}

function BulkBar({ files, count, onClear, onCopy, onDelete }: { files: OtherFile[]; count: number; onClear: () => void; onCopy: () => void; onDelete: () => void }) {
  const p = useProject()
  const [busy, setBusy] = useState(false)
  const size = files.reduce((n, f) => n + f.size, 0)
  const download = async () => {
    setBusy(true)
    try { await filesApi(p.pid).zip(files.map((f) => f.id)); toast.success(`Downloading ${files.length} ${files.length === 1 ? 'file' : 'files'}`) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const deletable = files.filter((f) => f.can.delete)
  return (
    <div className="pointer-events-none sticky bottom-4 z-30 flex justify-center px-4" role="region" aria-label="Selection">
      <div className="pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-xl border bg-popover p-1.5 shadow-lg" data-testid="other-files-bulk">
        <span className="px-2 text-sm font-medium tabular-nums">{count} selected<span className="hidden font-normal text-muted-foreground sm:inline"> · {formatBytes(size)}</span></span>
        <Button size="sm" variant="ghost" onClick={download} disabled={busy || !files.length} aria-label="Download as ZIP">{busy ? <Loader2 className="animate-spin" /> : <Download />}<span className="hidden sm:inline">Download</span></Button>
        <Button size="sm" variant="ghost" onClick={onCopy} disabled={!files.length} aria-label="Copy to library" data-testid="bulk-copy"><Copy /><span className="hidden sm:inline">Copy to library</span></Button>
        <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={onDelete} disabled={!deletable.length} aria-label="Delete" data-testid="bulk-delete"><Trash2 /><span className="hidden sm:inline">Delete</span></Button>
        <Button size="icon-sm" variant="ghost" onClick={onClear} aria-label="Clear selection"><X /></Button>
      </div>
    </div>
  )
}

export { useInvalidateOtherFiles }
