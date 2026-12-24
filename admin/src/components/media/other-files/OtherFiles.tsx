// TES-587: Media › Attachments. Every file outside the media library of this dataset, from every file source: comment
// attachments, form uploads, files of private documents and plugin sources. Filters (source, kind, state, uploader,
// date, size, "files of a person", name) are the shared list header's (components/app/list-header) and live in the URL
// with the `of.` prefix; the list is a DataTable with selection; bulk actions download a ZIP, copy to the library or delete (dry run shown in the confirmation). A file opens
// in a side sheet with a preview. Shown only to people with files:manage (MediaPage decides).
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { Copy, Download, Eraser, FileQuestion, Loader2, Paperclip, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { dateOnly, fullDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { DataTable, useTableState, type Column, type TableState } from '@/components/app/data-table'
import { EmptyState, NoMatches } from '@/components/app/layout'
import { ListHeader, type ListDim, type ListHeaderProps, type ListSort, type ListViewApi } from '@/components/app/list-header'
import { DateChoice } from '@/components/app/filter-bar/DateChoice'
import { DATE_PRESETS } from '@/lib/datefilter'
import { DateChip } from '../MediaToolbar'
import { KIND_ICONS, KIND_LABELS, KIND_PLURAL, checker } from '../shared'
import { ASSET_KINDS, type AssetKind } from '../api'
import {
  NO_OTHER_FILTERS, SIZE_BUCKETS, STATE_HINTS, STATE_LABELS, activeOtherFilters, filesApi, otherFiltersFrom, otherFiltersTo, otherQuery, useInvalidateOtherFiles, useOtherFiles,
  type FileListPage, type FileState, type OtherFile, type OtherFilters, type FileSourceInfo,
} from './api'
import { FileSheet } from './FileSheet'
import { CopyToLibraryDialog, DeleteFilesDialog } from './dialogs'
import { OrphansSheet } from './OrphansSheet'
import { formatBytes } from '@/lib/format'

const STATES: FileState[] = ['live', 'trashed', 'history', 'pending', 'unused']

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
  // The text above the list explains the one source that is shown, else all of them.
  const one = filters.source.length === 1 ? data?.sources.find((s) => s.id === filters.source[0]) : undefined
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
    { id: 'createdAt', header: 'Date', width: '7.5rem', showFrom: 'xl', sortable: true, className: 'text-muted-foreground', cell: (f) => <span title={fullDate(f.createdAt)}>{f.createdAt ? dateOnly(f.createdAt) : '—'}</span> },
    { id: 'state', header: 'State', width: '7rem', showFrom: '2xl', cell: (f) => <StateBadge state={f.state} /> },
    { id: 'used', header: 'Used in', width: '11rem', showFrom: '5xl', cell: (f) => <UsedIn file={f} /> },
  ]

  return (
    <div className="space-y-4" data-testid="other-files">
      <OtherFilesHeader filters={filters} data={data} onChange={setFilters} sort={table} onOrphans={() => setOrphans(true)}
        selection={{ count: selected.size, total: files?.length ?? 0, onSelectAll: () => setSelected(new Set([...selected, ...(files ?? []).map((f) => f.id)])), onClear: () => setSelected(new Set()), testId: 'other-files-bulk',
          actions: <BulkActions files={chosen} onCopy={() => setCopyFiles(chosen)} onDelete={() => setDeleteFiles(chosen)} /> }} />
      <p className="max-w-3xl text-sm text-pretty text-muted-foreground" data-testid="attachments-about">{one?.description ?? 'Files that came with a comment, a discussion, a form or a private document.'} They are private and not in the library; only people who manage files see them here. To use one on the website, copy it to the library.</p>
      <DataTable label="Attachments" testId="other-files-list" rows={files} rowKey={(f) => f.id} total={data?.total} state={table} loading={list.isLoading} fetching={list.isFetching && !list.isLoading}
        error={list.error} onRetry={() => list.refetch()} onRowClick={(f) => setOpen(f.id)} rowLabel={(f) => f.name} selectedKey={openId} itemLabel="files" maxHeight={null}
        selection={{ selected, onChange: setSelected, label: (f) => `Select ${f.name}`, allLabel: 'Select all files on this page' }}
        rowProps={(f) => ({ 'data-file': f.id, 'data-source': f.source })}
        pageKeys
        footer={data && data.total > 0 ? <span className="tabular-nums">{formatBytes(data.bytes)} in {data.total.toLocaleString('en')} {data.total === 1 ? 'file' : 'files'}</span> : undefined}
        empty={filtered
          ? <NoMatches filtered onClear={() => setFilters(NO_OTHER_FILTERS)} />
          : <EmptyState icon={Paperclip} title="No attachments yet" variant="card">A file added to a comment, a discussion or a private document, or sent with a form, shows up here.</EmptyState>}
        columns={columns} />

      <FileSheet id={openId} onOpenChange={(o) => { if (!o) setOpen(null) }} sources={data?.sources}
        onCopy={(f) => setCopyFiles([f])} onDelete={(f) => setDeleteFiles([f])} />
      <CopyToLibraryDialog files={copyFiles} onOpenChange={(o) => { if (!o) setCopyFiles(null) }} />
      <DeleteFilesDialog files={deleteFiles} sources={data?.sources} onOpenChange={(o) => { if (!o) setDeleteFiles(null) }}
        onDeleted={(ids) => { setSelected((s) => new Set([...s].filter((x) => !ids.includes(x)))); if (openId && ids.includes(openId)) setOpen(null) }} />
      <OrphansSheet open={orphans} onOpenChange={setOrphans} />
    </div>
  )
}

/** The header's dimensions; the URL keeps the `of.` keys (api.ts), this only maps them to and from the filter bar. */
const DIMS: ListDim[] = [
  { id: 'source', label: 'Source', hint: 'Where the file came from: a comment, a form, a private document' },
  { id: 'kind', label: 'Kind', hint: 'Images, vectors, PDFs, documents, video, audio…' },
  { id: 'state', label: 'State', hint: 'In use, in the Trash, only in the history, never sent', values: STATES.map((s) => ({ value: s, label: STATE_LABELS[s] })) },
  { id: 'date', label: 'Uploaded', hint: 'When the file was uploaded: a preset or a range', single: true, values: DATE_PRESETS.map((d) => ({ value: d.id, label: d.label })) },
  { id: 'uploader', label: 'Uploaded by', hint: 'The person, visitor or token that uploaded it' },
  { id: 'size', label: 'Size', hint: 'Small, medium or large files', single: true, values: SIZE_BUCKETS.map((b) => ({ value: b.value, label: b.label })) },
  { id: 'person', label: 'Files of a person', hint: 'Everything of one person, for a data subject request', single: true, labelled: true },
]
const SORTS: ListSort[] = [{ id: 'createdAt', label: 'Uploaded', kind: 'time' }, { id: 'name', label: 'Name', kind: 'text', firstOrder: 'asc' }, { id: 'size', label: 'Size', kind: 'number' }]

function OtherFilesHeader({ filters, data, onChange, sort, onOrphans, selection }: {
  filters: OtherFilters; data?: FileListPage; onChange: (patch: Partial<OtherFilters>) => void
  sort: Pick<TableState, 'sort' | 'order' | 'setSort'>; onOrphans: () => void; selection: ListHeaderProps['selection']
}) {
  const dims = DIMS.map((d): ListDim => (d.id === 'date' ? { ...d, editor: (done: () => void) => <DateChoice anyTime label="Upload date" value={null} onChange={(v) => { onChange({ date: v?.preset ?? '', from: v?.from ?? '', to: v?.to ?? '' }); done() }} /> }
    : d.id === 'person' ? { ...d, editor: (done: () => void) => <PersonFields value={filters.person} onChange={(person) => { onChange({ person }); done() }} /> }
    : d))
  const active: ListViewApi['dims'] = {}
  for (const [id, vals] of Object.entries({ source: filters.source, kind: filters.kind, state: filters.state, uploader: filters.uploader, date: [filters.date], size: [filters.size], person: [filters.person] })) {
    const on = vals.filter(Boolean)
    if (on.length) active[id] = { in: on, not: [] }
  }
  const view: ListViewApi = {
    q: filters.q, dims: active,
    setQ: (q) => onChange({ q: q ?? '' }),
    setDim: (id, v) => {
      const vals = v?.in ?? []
      switch (id) {
        case 'source': return onChange({ source: vals })
        case 'kind': return onChange({ kind: vals.filter((k): k is AssetKind => (ASSET_KINDS as readonly string[]).includes(k)) })
        case 'state': return onChange({ state: vals.filter((x): x is FileState => (STATES as string[]).includes(x)) })
        case 'uploader': return onChange({ uploader: vals })
        case 'date': return onChange({ date: (vals[0] ?? '') as OtherFilters['date'], from: '', to: '' })
        case 'size': return onChange({ size: (vals[0] ?? '') as OtherFilters['size'] })
        case 'person': return onChange({ person: vals[0] ?? '' })
      }
    },
    clearAll: () => onChange(NO_OTHER_FILTERS),
  }
  const facets = (dim: string) => {
    switch (dim) {
      case 'source': return data?.sources.filter((s) => (s.count ?? 0) > 0 || filters.source.includes(s.id)).map((s) => ({ value: s.id, label: s.label, count: s.count ?? 0, note: s.description }))
      case 'kind': return data?.facets.kind.map((k) => ({ value: k.id, label: KIND_PLURAL[k.id], count: k.count }))
      case 'state': return data?.facets.state.map((s) => ({ value: s.id, label: STATE_LABELS[s.id], count: s.count }))
      case 'uploader': return data?.facets.uploaders.map((u) => ({ value: u.id, label: u.name, count: u.count }))
    }
    return undefined
  }
  const label = (dim: string, v: string) => (dim === 'uploader' && v === 'visitor' ? 'Website visitor' : dim === 'kind' ? KIND_PLURAL[v as AssetKind] : undefined)
    ?? facets(dim)?.find((x) => x.value === v)?.label ?? dims.find((d) => d.id === dim)?.values?.find((x) => x.value === v)?.label ?? v
  return (
    // The same place and the same bar as the library's (MediaListHeader): switching tabs moves nothing above the files.
    <ListHeader id="other-files" className="sticky top-0 z-20 -mx-1 bg-background px-1 py-1.5" view={view} dims={dims} facets={facets} valueLabel={label} search={{ placeholder: 'Search file names…', label: 'Search attachments' }}
      sort={{ state: sort, options: SORTS, defaultSort: 'createdAt' }} linkDrop={['file']}
      renderChip={(dim) => (dim === 'date' ? <DateChip value={filters} onChange={onChange} /> : undefined)}
      actions={<Button size="sm" variant="outline" onClick={onOrphans} data-testid="orphans-open"><Eraser />Orphaned files</Button>}
      count={data ? `${data.total.toLocaleString('en')} ${data.total === 1 ? 'file' : 'files'}` : undefined} selection={selection} />
  )
}

/** "Files of a person" (data subject requests): an email address or a member, matched as the guide defines. */
function PersonFields({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value)
  const valid = /^\S+@\S+\.\S+$/.test(text.trim()) || /^usr_[A-Za-z0-9]+$/.test(text.trim())
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (valid) onChange(text.trim()) }}>
      <div className="space-y-1.5">
        <Label htmlFor="person-filter-input">Files of this person</Label>
        <Input id="person-filter-input" autoFocus type="text" inputMode="email" value={text} onChange={(e) => setText(e.target.value)} placeholder="ana@example.com" />
        <p className="text-xs text-muted-foreground">Their uploads, and form uploads whose submission has this address in an email field (exact match). For a data subject request.</p>
      </div>
      <div className="flex justify-end gap-2">
        {value && <Button type="button" size="sm" variant="ghost" onClick={() => onChange('')}>Clear</Button>}
        <Button type="submit" size="sm" disabled={!valid}>Show files</Button>
      </div>
    </form>
  )
}

function BulkActions({ files, onCopy, onDelete }: { files: OtherFile[]; onCopy: () => void; onDelete: () => void }) {
  const p = useProject()
  const [busy, setBusy] = useState(false)
  const download = async () => {
    setBusy(true)
    try { await filesApi(p.pid).zip(files.map((f) => f.id)); toast.success(`Downloading ${files.length} ${files.length === 1 ? 'file' : 'files'}`) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <>
      <span className="text-xs text-muted-foreground tabular-nums">{formatBytes(files.reduce((n, f) => n + f.size, 0))}</span>
      <Button size="sm" variant="ghost" onClick={download} disabled={busy || !files.length}>{busy ? <Loader2 className="animate-spin" /> : <Download />}Download</Button>
      <Button size="sm" variant="ghost" onClick={onCopy} disabled={!files.length} data-testid="bulk-copy"><Copy />Copy to library</Button>
      <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={onDelete} disabled={!files.some((f) => f.can.delete)} data-testid="bulk-delete"><Trash2 />Delete</Button>
    </>
  )
}

export { useInvalidateOtherFiles }
