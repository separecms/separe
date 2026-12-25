// Media library (WS-P): server-side filters and paging (state in the URL), grid and list views, multi-select with
// shift-click and keyboard, bulk tag / download / delete, drag & drop upload, import from URL. TES-837: a file opens as its
// page (/media/<id>, with this query string, so ← / → follow this list and Back returns here at the same scroll
// position, library-nav.ts); an old ?asset=<id> link opens the page too. RR: ?view=storage shows the Storage overview.
// TES-546: folders (?folder=<id>, ?folder=root for files in no folder, &sub=1 with the folders below): the tree in a
// sidebar (a sheet below 1024 px), a breadcrumb, drag files onto a folder or use "Move to…", uploads go to the folder.
// TES-701: the tree is a full-height pane next to the app navigation, built like the Content desk's root pane (the shared
// SidePane and PaneHeader): "Media", New folder and Collapse on top, the tree below, the library to the right. The pane
// stays in the Storage overview (no folder is highlighted there; a folder picked there opens the library). On the
// Attachments tab it lists where the files came from instead (SourceList), so the tabs and the list never move.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { BadgeCheck, ChevronDown, Download, FileArchive, FolderInput, FolderOpen, FolderPlus, FolderTree as FolderTreeIcon, Image as ImageIcon, Link2, Loader2, Lock, LockOpen, MoreHorizontal, Paperclip, Share2, Sparkles, Tag, Trash2, Upload, UploadCloud } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { useMediaQuery, useStoredState } from '@/lib/hooks'
import { dateOnly, fullDate, monthYear } from '@/lib/time'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DataTable, type Column } from '@/components/app/data-table'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Notice } from '@/components/app/Notice'
import { EmptyState, NoMatches, ErrorState, PageHeader } from '@/components/app/common'
import { Page } from '@/components/app/layout'
import { PaneHeader, SidePane } from '@/components/structure/PaneFrame' // TES-701: the Content desk's pane
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { FolderBreadcrumb, FolderTree, MoveToDialog, SubfolderTiles, isAssetDrag, startAssetDrag, useFolderActions, useFolderIndex } from '@/components/media/folders' // TES-546
import { EMPTY_FILTERS, NO_FILTERS, ROOT_FOLDER, activeFilterCount, downloadZip, filtersFromParams, filtersToParams, mediaApi, needsTraffic, useInvalidateMedia, useMediaList, type LibraryAsset, type MediaFilters, type TrafficCover, type Visibility } from '@/components/media/api'
import { MakePublicItem, PrivateLock, useVisibility } from '@/components/media/visibility' // TES-982
import { ViewToggle, type MediaView } from '@/components/media/MediaToolbar'
import { MediaListHeader } from '@/components/media/MediaListHeader' // TES-779
import { useListDisplay, type ListDisplay } from '@/components/app/list-header'
import { groupRows, type ListDisplaySpec } from '@/lib/list-view'
import { StorageView } from '@/components/media/StorageView'
import { libraryState, rememberOrder, rememberScroll } from '@/components/media/library-nav' // TES-837
import { DeleteAssetsDialog } from '@/components/media/dialogs'
import { BulkAiDialog } from '@/components/media/BulkAi'
import { FileMenu, useShareFiles, type ShareFiles } from '@/components/media/ShareFiles' // TES-979
import { BulkCreditsDialog } from '@/components/media/BulkCredits' // TES-542
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { openItemsExport, openItemsImport } from '@/components/items/store' // TT
import { AssetTile, AssetVisual, KIND_LABELS, animationFacts, animationLabel, assetFacts, assetName, checker, formatDuration, isAnimatedAsset, useUploader } from '@/components/media/shared'
import { PluginMediaToolbar, usePluginSelectionActions } from '@/components/plugins/MediaSlots' // 0.30
import { toastError } from '@/lib/toast'
import { PageTabs } from '@/components/app/PageTabs'
import { OtherFilesView } from '@/components/media/other-files/OtherFiles' // TES-587
import { SourceList } from '@/components/media/other-files/SourceList'
import { formatBytes } from '@/lib/format'
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776

const GRID = 'grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6'

export function MediaPage() {
  const p = useProject()
  const [params, setParams] = useSearchParams()
  // TES-587: Library / Attachments (?files=other), for people with files:manage only.
  const canOther = p.can('files:manage')
  const other = canOther && params.get('files') === 'other'
  const setOther = (on: boolean) => setParams((cur) => {
    const n = new URLSearchParams(on ? '' : cur)
    if (on) { n.set('files', 'other'); return n }
    for (const k of [...n.keys()]) if (k.startsWith('of.') || k === 'file' || k === 'files') n.delete(k)
    return n
  })
  // TES-983: a link with the sort or the filter of the traffic opens the plain list for people who cannot read analytics.
  const traffic = p.moduleOn('analytics') && p.can('analytics:read')
  const filters = useMemo(() => {
    const f = filtersFromParams(params)
    return traffic || !needsTraffic(f) ? f : { ...f, usage: f.usage === 'unrequested' ? '' as const : f.usage, sort: f.sort.startsWith('requests') ? 'newest' as const : f.sort }
  }, [params, traffic])
  const setFilters = useCallback((patch: Partial<MediaFilters>) => setParams((cur) => filtersToParams({ ...filtersFromParams(cur), ...patch }, cur), { replace: true }), [setParams])
  const [storedView, setStoredView] = useStoredState<'grid' | 'list'>('media.view', 'grid')
  const viewParam = params.get('view')
  const mode: MediaView = viewParam === 'list' || viewParam === 'grid' || viewParam === 'storage' ? viewParam : storedView
  const view: 'grid' | 'list' = mode === 'storage' ? storedView : mode
  // The Storage overview is a place you go to, not a way to browse: it lives in the URL only, never as the stored view.
  const setView = (v: MediaView) => {
    if (v !== 'storage') setStoredView(v)
    setParams((cur) => { const n = new URLSearchParams(cur); if (v === storedView) n.delete('view'); else n.set('view', v); return n }, { replace: true })
  }
  /** RR: from the Storage overview to the library with only these filters. */
  const showFiltered = (patch: Partial<MediaFilters>) => setParams((cur) => { const n = filtersToParams({ ...EMPTY_FILTERS, ...patch }, cur); n.delete('view'); return n })
  // TES-837: a file opens as its page, with this list's query string (its filters, sort, folder and view).
  const navigate = useNavigate()
  const scroller = useRef<HTMLDivElement | null>(null)
  const libraryQuery = () => { const n = new URLSearchParams(params); n.delete('asset'); return n }
  const openAsset = (id: string) => {
    const q = libraryQuery()
    rememberScroll(q, scroller.current?.scrollTop ?? 0, id)
    navigate(`${p.to('media', id)}${q.toString() ? `?${q}` : ''}`, { state: { fromLibrary: true } })
  }
  // An old link with ?asset=<id> (the detail was a dialog here) opens the file's page.
  const legacyAsset = params.get('asset')
  useEffect(() => {
    if (!legacyAsset) return
    const q = libraryQuery()
    navigate(`${p.to('media', legacyAsset)}${q.toString() ? `?${q}` : ''}`, { replace: true })
  }, [legacyAsset]) // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMediaList(filters, { enabled: mode !== 'storage' && !other })
  // TES-797: the list layout's Group by and columns (Display). Grouped rows are ordered here, so the page's indices
  // (selection ranges, the keyboard, drag) are the shown ones.
  const display = useListDisplay(MEDIA_DISPLAY)
  const loaded = useMemo(() => list.data?.pages.flatMap((pg) => pg.assets) ?? [], [list.data])
  const assets = useMemo(() => (view === 'list' && display.group ? groupRows(loaded, MEDIA_GROUP[display.group].key).rows : loaded), [loaded, view, display.group])
  const first = list.data?.pages[0]
  const total = first?.total
  const canWrite = p.can('assets:write')

  // ---------------------------------------------------------------- TES-546: folders
  const folder = filters.folder
  // TES-701: from the Storage overview (the pane is always there), a folder opens the library.
  const setFolder = (f: string) => setParams((cur) => {
    const base = new URLSearchParams(cur)
    for (const k of [...base.keys()]) if (k.startsWith('of.') || k === 'file' || k === 'files' || (k === 'view' && base.get(k) === 'storage')) base.delete(k)
    return filtersToParams({ ...filtersFromParams(base), folder: f }, base)
  })
  const paneFolder = other || mode === 'storage' ? null : folder
  const folderQuery = useFolderIndex(mode !== 'storage' && !other)
  const folders = folderQuery.index
  // A folder that is gone (deleted elsewhere, an old link) shows every file.
  useEffect(() => { if (folderQuery.data && folder && folder !== ROOT_FOLDER && !folders.byId.has(folder)) setFolder('') }, [folderQuery.data]) // eslint-disable-line react-hooks/exhaustive-deps
  const uploadFolder = folder && folder !== ROOT_FOLDER ? folder : undefined
  const { actions: folderActions, dialogs: folderDialogs } = useFolderActions({
    onCreated: (f) => setFolder(f.id),
    onDeleted: (f) => { if (folder === f.id || folders.chain(folder).some((x) => x.id === f.id)) setFolder(f.parent ?? '') },
  })
  const [folderSheet, setFolderSheet] = useState(false)
  useEffect(() => setFolderSheet(false), [folder]) // the sheet closes once a folder is open (also a new one)
  const wide = useMediaQuery('(min-width: 1024px)')
  const [moveIds, setMoveIds] = useState<string[] | null>(null)
  // TES-979: sharing files by link, and the file whose ⋯ menu is open (the pointer, the context-menu key or Shift+F10).
  const sharing = useShareFiles()
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const menuOf = (a: LibraryAsset, className?: string) => (
    <FileMenu asset={a} sharing={sharing} onMove={canWrite ? () => setMoveIds([a._id]) : undefined} open={menuFor === a._id} onOpenChange={(o) => setMenuFor(o ? a._id : null)} className={className} />
  )

  // ---------------------------------------------------------------- selection
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const anchor = useRef<number | null>(null)
  useEffect(() => { setSelected((s) => (s.size ? new Set([...s].filter((id) => assets.some((a) => a._id === id))) : s)) }, [assets])
  // TES-776: the assistant knows the library's view (filters and the open file are in the URL) and the selected files.
  useAssistantLocation({ screen: 'media', label: other ? 'Media › Attachments' : 'Media', selection: selected, params: { view: mode, shown: other ? undefined : assets.length } })
  const toggle = (i: number, e: { shiftKey: boolean }) => {
    setSelected((cur) => {
      const next = new Set(cur)
      if (e.shiftKey && anchor.current !== null) {
        const [lo, hi] = [Math.min(anchor.current, i), Math.max(anchor.current, i)]
        for (let k = lo; k <= hi; k++) next.add(assets[k]._id)
      } else if (next.has(assets[i]._id)) next.delete(assets[i]._id)
      else next.add(assets[i]._id)
      return next
    })
    if (!e.shiftKey) anchor.current = i
  }
  const selecting = selected.size > 0
  const onItemClick = (i: number, e: MouseEvent) => {
    if (selecting || e.shiftKey || e.metaKey || e.ctrlKey) { e.preventDefault(); toggle(i, e) }
    else openAsset(assets[i]._id)
  }
  const selectedAssets = assets.filter((a) => selected.has(a._id))
  /** TES-546: the files a drag carries: the selection when the dragged file is in it, else that file. */
  const dragFrom = (i: number) => canWrite ? (e: DragEvent) => {
    const a = assets[i]
    const ids = selected.has(a._id) ? [...selected] : [a._id]
    startAssetDrag(e, ids, ids.length === 1 ? (a.title || a.originalFilename || a._id) : `${ids.length} files`)
  } : undefined

  // ---------------------------------------------------------------- keyboard grid (roving focus)
  const gridRef = useRef<HTMLDivElement>(null)
  const [focusIdx, setFocusIdx] = useState(0)
  const focusAt = (i: number) => {
    const n = Math.max(0, Math.min(assets.length - 1, i))
    setFocusIdx(n)
    gridRef.current?.querySelector<HTMLElement>(`[data-index="${n}"]`)?.focus()
    if (n >= assets.length - 6 && list.hasNextPage && !list.isFetchingNextPage) list.fetchNextPage()
  }
  const columns = () => {
    const el = gridRef.current
    if (!el || view === 'list') return 1
    return getComputedStyle(el).gridTemplateColumns.split(' ').length
  }
  const onItemKey = (i: number, e: KeyboardEvent<HTMLElement>) => {
    const cols = columns()
    const move: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }
    if (e.key in move && (view === 'grid' || e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      const to = i + move[e.key]
      if (e.shiftKey && to >= 0 && to < assets.length) { anchor.current ??= i; toggle(to, { shiftKey: true }) }
      focusAt(to)
    } else if (e.key === 'Home') { e.preventDefault(); focusAt(0) }
    else if (e.key === 'End') { e.preventDefault(); focusAt(assets.length - 1) }
    else if (e.key === ' ') { e.preventDefault(); toggle(i, e) }
    else if (e.key === 'Enter' && !selecting) { e.preventDefault(); openAsset(assets[i]._id) }
    else if (e.key === 'a' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); setSelected(new Set(assets.map((a) => a._id))) }
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); setMenuFor(assets[i]._id) }
    else if (e.key === 'Escape' && selecting) { e.preventDefault(); setSelected(new Set()) }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && canWrite) { e.preventDefault(); if (!selecting) setSelected(new Set([assets[i]._id])); setDeleteOpen(true) }
    else if (e.key === 'm' && !e.metaKey && !e.ctrlKey && !e.altKey && canWrite) { e.preventDefault(); setMoveIds(selecting ? [...selected] : [assets[i]._id]) } // TES-546: Move to…
  }

  // ---------------------------------------------------------------- infinite scroll
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = sentinel.current
    if (!el || !list.hasNextPage) return
    const io = new IntersectionObserver((es) => { if (es[0].isIntersecting && !list.isFetchingNextPage) list.fetchNextPage() }, { rootMargin: '600px' })
    io.observe(el)
    return () => io.disconnect()
  }, [list.hasNextPage, list.isFetchingNextPage, list.fetchNextPage, assets.length])

  // ---------------------------------------------------------------- TES-837: back from a file's page
  // The order shown (grouping included) is what ← / → follow on the file's page.
  useEffect(() => { if (mode !== 'storage' && !other) rememberOrder(libraryQuery(), assets.map((a) => a._id)) }, [assets, mode, other]) // eslint-disable-line react-hooks/exhaustive-deps
  const [lastId] = useState(() => libraryState(params)?.lastId)
  // Back from the page: the same scroll position, and the last file shown there in view and focused.
  const restored = useRef(false)
  useLayoutEffect(() => {
    if (restored.current || !assets.length) return
    restored.current = true
    const st = libraryState(params)
    if (!st) return
    if (scroller.current) scroller.current.scrollTop = st.scrollTop
    const i = st.lastId ? assets.findIndex((a) => a._id === st.lastId) : -1
    if (i >= 0) {
      setFocusIdx(i)
      const el = gridRef.current?.querySelector<HTMLElement>(`[data-index="${i}"]`)
      el?.scrollIntoView({ block: 'nearest' })
      el?.focus({ preventScroll: true })
    }
  }, [assets]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---------------------------------------------------------------- upload, drag & drop
  const [drag, setDrag] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const dragDepth = useRef(0)
  const fileInput = useRef<HTMLInputElement>(null)
  const { upload, pending } = useUploader(undefined, { folder: uploadFolder, onReview: (d) => openAsset(d._id) }) // TES-548: Review opens the file with its look-alikes
  // TES-982: new files get the project's setting; the menu next to Upload offers the other state. In a private folder every
  // file is private, so there is nothing to choose.
  const uploadAs = useRef<Visibility | undefined>(undefined)
  const pickFiles = (as?: Visibility) => { uploadAs.current = as; fileInput.current?.click() }
  const otherVisibility: Visibility | null = uploadFolder && folders.byId.get(uploadFolder)?.visibility === 'private' ? null : p.project.settings.media?.newFiles === 'private' ? 'public' : 'private'
  // TES-546: dragging a library file onto a folder is not an upload (an image drag also carries `Files`).
  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types?.includes('Files') && !isAssetDrag(e)
  const onDragEnter = (e: DragEvent) => { if (!canWrite || other || !hasFiles(e)) return; e.preventDefault(); dragDepth.current++; setDrag(true) }
  const onDragLeave = () => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDrag(false) }
  const onDrop = (e: DragEvent) => { if (!canWrite || other || !hasFiles(e)) return; e.preventDefault(); dragDepth.current = 0; setDrag(false); upload(e.dataTransfer.files) }
  const narrowed = activeFilterCount(filters) > 0
  const filtered = !!filters.q || narrowed
  const clearAll = () => setFilters({ q: '', ...NO_FILTERS })
  // TES-825: an empty library is only its empty state: no toolbar, no folder row (nothing to filter, sort or select).
  const emptyLibrary = !list.error && !list.isLoading && assets.length === 0 && !filtered && !folder && !(folders.children.get(null)?.length)

  return (
    // TES-701: the folders pane and the library side by side (drop files anywhere on both). 0.16 WS-J: the library is the
    // shared Page (it scrolls; `relative` anchors the bulk bar). The drop overlay is fixed, the dialogs are portals.
    <div className="flex h-full min-w-0 overflow-hidden" data-testid="media-page" onDragEnter={onDragEnter} onDragOver={(e) => { if (canWrite && hasFiles(e)) e.preventDefault() }} onDragLeave={onDragLeave} onDrop={onDrop}>
    {wide && (
      <SidePane storageKey="separe.media.pane.collapsed" title="Media" icon={ImageIcon} label={other ? 'Attachments by source' : 'Media folders'} testId="media-pane">
        <div className="flex h-full min-w-0 flex-col">
          <PaneHeader title="Media">
            {canWrite && !other && (
              <Tooltip><TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="New folder" onClick={() => folderActions.create(paneFolder && paneFolder !== ROOT_FOLDER ? paneFolder : null)} data-testid="folder-new"><FolderPlus /></Button>
              </TooltipTrigger><TooltipContent>{paneFolder && paneFolder !== ROOT_FOLDER ? 'New folder here' : 'New folder'}</TooltipContent></Tooltip>
            )}
          </PaneHeader>
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {other ? <SourceList /> : <FolderTree heading={false} value={paneFolder} onSelect={setFolder} canWrite={canWrite} actions={folderActions} retry={!list.error} />}
          </div>
        </div>
      </SidePane>
    )}
    <Page outerClassName="relative min-w-0 flex-1" className="space-y-5" ref={scroller}>
      {/* TES-885: one short description for both tabs (it fits on one line next to the buttons) and room for the buttons only the library has, so the tabs and the list header stay where they are. */}
      <PageHeader title="Media" className="sm:min-h-13" description="Every file of this dataset."
        actions={other ? undefined : <>
          <PluginMediaToolbar />{/* 0.30: plugin buttons next to Import and Upload */}
          {canWrite && <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="outline" data-testid="media-import-menu"><Link2 />Import<ChevronDown className="opacity-60" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuItem onSelect={() => setImportOpen(true)}><Link2 />From a URL…</DropdownMenuItem>
              <DropdownMenuItem onSelect={openItemsImport}><FileArchive />From an export archive…</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="flex">
            <Button onClick={() => pickFiles()} disabled={pending > 0} className={cn(otherVisibility && 'rounded-r-none')}>{pending > 0 ? <Loader2 className="animate-spin" /> : <Upload />}{pending > 0 ? `Uploading ${pending}…` : uploadFolder ? 'Upload here' : 'Upload'}</Button>
            {otherVisibility && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button size="icon" disabled={pending > 0} className="rounded-l-none border-l border-l-primary-foreground/25" aria-label="More ways to upload" data-testid="media-upload-menu"><ChevronDown /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  <DropdownMenuItem onSelect={() => pickFiles(otherVisibility)} data-testid="media-upload-other">{otherVisibility === 'private' ? <Lock /> : <LockOpen />}Upload as {otherVisibility} files…</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => { upload(e.target.files, { visibility: uploadAs.current }); uploadAs.current = undefined; e.target.value = '' }} data-testid="media-upload-input" />
          </>}
        </>} />

      {canOther && (
        <PageTabs label="Which files" value={other ? 'other' : 'library'} onChange={(v) => setOther(v === 'other')} testId="media-files-switch" testIdPrefix="media-switch-"
          tabs={[{ id: 'library', label: 'Library', icon: ImageIcon }, { id: 'other', label: 'Attachments', icon: Paperclip, hint: 'Files that came with a comment, a discussion, a form or a private document' }]} />
      )}
      {other ? <OtherFilesView /> : mode === 'storage' ? <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Storage overview</h2>
          <ViewToggle view="storage" onView={setView} />
        </div>
        <StorageView onShow={showFiltered} onOpen={openAsset} onUpload={canWrite ? () => pickFiles() : undefined} />
      </> : <div className="min-w-0 space-y-5">
      {/* TES-825: at the top level the pane's tree already says "All files"; the breadcrumb shows inside a folder. */}
      {!emptyLibrary && (!wide || !!folder) && <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1">
        {!wide && <Button size="sm" variant="outline" onClick={() => setFolderSheet(true)} data-testid="folders-sheet-open"><FolderTreeIcon />Folders</Button>}
        <div className="min-w-40 flex-1"><FolderBreadcrumb value={folder} onSelect={setFolder} canWrite={canWrite} actions={folderActions} /></div>
        {folder && folder !== ROOT_FOLDER && (folders.children.get(folder)?.length ?? 0) > 0 && (
          <Label className="flex shrink-0 items-center gap-2 text-sm font-normal text-muted-foreground">
            <Switch checked={filters.subfolders} onCheckedChange={(v) => setFilters({ subfolders: v })} data-testid="folder-subfolders" /><span className="sm:hidden">Subfolders</span><span className="hidden sm:inline">Include subfolders</span>
          </Label>
        )}
      </div>}
      {/* TES-779: the list header; it stays at the top while the grid scrolls, so the bulk bar that takes its place does too. */}
      {!emptyLibrary && <MediaListHeader className="sticky top-0 z-20 -mx-1 bg-background px-1 py-1.5" value={filters} facets={first?.facets} total={total} onChange={setFilters} view={view} onView={setView} display={view === 'list' ? display : undefined}
        selection={{ count: selectedAssets.length, total: assets.length, onSelectAll: () => setSelected(new Set(assets.map((a) => a._id))), onClear: () => setSelected(new Set()),
          actions: <BulkActions selected={selectedAssets} canWrite={canWrite} sharing={sharing} onDelete={() => setDeleteOpen(true)} onMove={() => setMoveIds(selectedAssets.map((a) => a._id))} /> }} />}
      {first?.traffic && <TrafficCoverNote cover={first.traffic} unrequested={filters.usage === 'unrequested'} />}
      <SubfolderTiles value={folder} onSelect={setFolder} canWrite={canWrite} />

      {list.error ? <ErrorState error={list.error} onRetry={() => { void list.refetch(); if (folderQuery.error) void folderQuery.refetch() }} />
        : list.isLoading ? <LoadingGrid view={view} />
        : assets.length === 0 ? (
          filtered
            ? <NoMatches query={filters.q} filtered={narrowed} onClear={clearAll}>{filters.usage === 'unrequested' ? 'A file is listed here when documents use it, it is at least 90 days old and only the Studio asked for it since.' : undefined}</NoMatches>
            : folder ? <EmptyState icon={FolderOpen} title={folder === ROOT_FOLDER ? 'Every file is in a folder' : folders.children.get(folder)?.length ? 'No files directly in this folder' : 'This folder is empty'} variant="card" className="py-12"
                action={canWrite && folder !== ROOT_FOLDER && <Button onClick={() => pickFiles()}><Upload />Upload here</Button>}>
                {folder === ROOT_FOLDER ? 'Files you upload outside a folder show here.' : 'Drag files here from another folder, use “Move to…” on a selection, or upload new ones.'}</EmptyState>
            : <EmptyState icon={UploadCloud} title="No files yet" variant="card" className="py-16"
                action={canWrite && <Button onClick={() => pickFiles()}><Upload />Upload files</Button>}>Drag images, PDFs, documents, video or audio anywhere on this page, or use Upload.</EmptyState>
        ) : (
          <div ref={gridRef} role={view === 'grid' ? 'grid' : undefined} aria-label="Media files" aria-multiselectable="true" className={cn(view === 'grid' && GRID, list.isPlaceholderData && 'opacity-60 transition-opacity')}>
            {view === 'grid'
              ? assets.map((a, i) => (
                  <AssetTile key={a._id} asset={a} dataIndex={i} onDragStart={dragFrom(i)} tabIndex={i === Math.min(focusIdx, assets.length - 1) ? 0 : -1} onKeyDown={(e) => onItemKey(i, e)}
                    onClick={(e) => onItemClick(i, e)} checked={selected.has(a._id)} onCheck={(e) => { e.stopPropagation(); toggle(i, e) }} selecting={selecting} selected={a._id === lastId}
                    usage={a.usageCount} overlay={menuOf(a, cn('absolute right-2 bottom-2 opacity-0 group-focus-within/tile:opacity-100 group-hover/tile:opacity-100 [@media(hover:none)]:opacity-100', menuFor === a._id && 'opacity-100'))} />
                ))
              : <MediaTable assets={assets} display={display} selected={selected} focusIdx={focusIdx} onSelect={setSelected} onClick={onItemClick} onKey={onItemKey} onDragStart={dragFrom} menu={menuOf} />}
          </div>
        )}
      <div ref={sentinel} aria-hidden />
      {list.hasNextPage && (
        <div className="flex justify-center pb-4">
          <Button variant="outline" size="sm" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>
            {list.isFetchingNextPage && <Loader2 className="animate-spin" />}Load more <span className="text-muted-foreground tabular-nums">({assets.length} of {total})</span>
          </Button>
        </div>
      )}

      </div>}

      {!wide && mode !== 'storage' && !other && (
        <Sheet open={folderSheet} onOpenChange={setFolderSheet}>
          <SheetContent side="left" className="w-[min(20rem,calc(100vw-3rem))] gap-0 overflow-y-auto p-3 pt-10" data-testid="folders-sheet">
            <SheetHeader className="sr-only"><SheetTitle>Folders</SheetTitle><SheetDescription>The folders of the media library</SheetDescription></SheetHeader>
            <FolderTree value={folder} onSelect={setFolder} canWrite={canWrite} actions={folderActions} onNavigated={() => setFolderSheet(false)} retry={!list.error} />
          </SheetContent>
        </Sheet>
      )}
      {folderDialogs}
      {sharing.dialog}
      <MoveToDialog open={!!moveIds} onOpenChange={(o) => { if (!o) setMoveIds(null) }} ids={moveIds ?? []} onMoved={() => setSelected(new Set())} />

      {drag && (
        <div className="pointer-events-none fixed inset-x-0 top-12 bottom-0 z-40 flex items-center justify-center bg-background/80 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-foreground/30 px-16 py-12 text-center">
            <UploadCloud className="size-8 text-muted-foreground" />
            <p className="font-medium">Drop files to upload</p>
            <p className="text-sm text-muted-foreground">Images go to the image pipeline; PDFs, documents, video and audio are stored as files.</p>
          </div>
        </div>
      )}

      <DeleteAssetsDialog assets={selectedAssets} open={deleteOpen && selectedAssets.length > 0} onOpenChange={setDeleteOpen} onDeleted={() => setSelected(new Set())} />
      <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
    </Page>
    </div>
  )
}

function LoadingGrid({ view }: { view: 'grid' | 'list' }) {
  if (view === 'list') return <div className="space-y-2" aria-busy="true">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-12" />)}</div>
  return (
    <div className={GRID} aria-busy="true" aria-label="Loading files">
      {Array.from({ length: 12 }, (_, i) => <div key={i} className="space-y-2 rounded-xl border p-1.5"><Skeleton className="aspect-square rounded-lg" /><Skeleton className="h-3.5 w-3/4" /><Skeleton className="h-3 w-1/2" /></div>)}
    </div>
  )
}

/** TES-797: the list layout's Display: Group by (kind, usage, the month it was uploaded) and the columns (the name always shows). */
const MEDIA_GROUP: Record<string, { label: string; key: (a: LibraryAsset) => string; title: (k: string) => string }> = {
  kind: { label: 'Kind', key: (a) => a.kind, title: (k) => KIND_LABELS[k as LibraryAsset['kind']] ?? k },
  usage: { label: 'Usage', key: (a) => (a.usageCount ? 'used' : 'unused'), title: (k) => (k === 'used' ? 'Used in documents' : 'Not used anywhere') },
  month: { label: 'Month uploaded', key: (a) => a._createdAt.slice(0, 7), title: (k) => monthYear(`${k}-01`) },
}
const MEDIA_DISPLAY = {
  groups: Object.entries(MEDIA_GROUP).map(([id, g]) => ({ id, label: g.label })),
  properties: [{ id: 'kind', label: 'Kind' }, { id: 'size', label: 'Size' }, { id: 'dimensions', label: 'Dimensions' }, { id: 'uploaded', label: 'Uploaded' }, { id: 'visibility', label: 'Visibility' }, { id: 'used', label: 'Used by' }],
} satisfies ListDisplaySpec

/** TES-983: the sort and the filter by requests look back 90 days; say so while the recording covers less. */
function TrafficCoverNote({ cover, unrequested }: { cover: TrafficCover; unrequested: boolean }) {
  if (cover.complete) return null
  return (
    <Notice tone="info" size="sm" data-testid="media-traffic-cover" title={cover.since ? `The numbers cover ${cover.coveredDays} of ${cover.days} days` : 'No request for a file is recorded yet'}>
      {!cover.since ? 'Requests are counted from now on. Come back in a few days.'
        : unrequested ? `Requests are recorded since ${dateOnly(cover.since)}. A file in this list may have been asked for before that, so do not delete it for this reason alone.`
        : `Requests are recorded since ${dateOnly(cover.since)}.`}
    </Notice>
  )
}

function MediaTable({ assets, display, selected, focusIdx, onSelect, onClick, onKey, onDragStart, menu }: {
  assets: LibraryAsset[]; display: ListDisplay; selected: Set<string>; focusIdx: number
  onSelect: (next: Set<string>) => void; onClick: (i: number, e: MouseEvent) => void; onKey: (i: number, e: KeyboardEvent<HTMLElement>) => void
  /** TES-546: drag rows onto a folder. */
  onDragStart: (i: number) => ((e: DragEvent) => void) | undefined
  menu: (a: LibraryAsset) => ReactNode
}) {
  // TES-468: the shared DataTable with its checkbox selection (Shift-click for a range). The name button is the roving
  // tab stop of the page's own keyboard model (the same as the grid's: arrows, Shift+arrows, Space, Enter, ⌘A, Delete).
  return (
    <DataTable label="Media files" testId="media-list" rows={assets} rowKey={(a) => a._id} maxHeight={null} hidePager
      group={display.group ? { id: display.group, key: MEDIA_GROUP[display.group].key, label: MEDIA_GROUP[display.group].title } : undefined}
      selection={{ selected, onChange: onSelect, label: (a) => `Select ${assetName(a)}`, allLabel: 'Select all loaded files' }}
      rowProps={(_, i) => ({ className: 'cursor-pointer', onClick: (e) => onClick(i, e), onMouseDown: (e) => { if (e.shiftKey) e.preventDefault() }, draggable: !!onDragStart(i), onDragStart: onDragStart(i) })}
      columns={display.columns([
        { id: 'name', header: 'Name', className: 'max-w-0', cell: (a, i) => (
          <button type="button" data-index={i} tabIndex={i === focusIdx ? 0 : -1} onKeyDown={(e) => onKey(i, e)} onClick={(e) => { e.stopPropagation(); onClick(i, e) }}
            className="flex w-full min-w-0 items-center gap-3 rounded-md text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            <span className={cn('flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border [&_svg]:size-4', checker)}><AssetVisual asset={a} size={80} iconClassName="[&>span]:hidden" /></span>
            <span className="min-w-0"><span className="flex min-w-0 items-center gap-1.5"><span className="truncate font-medium">{assetName(a)}</span><PrivateLock of={a} />{isAnimatedAsset(a) && <span className="shrink-0 rounded bg-muted px-1 py-px text-[10px] font-semibold tracking-wide text-muted-foreground uppercase" title={animationFacts(a)} data-testid="asset-animated-badge">{animationLabel(a)}</span>}</span><span className="block truncate text-xs text-muted-foreground @2xl:hidden">{KIND_LABELS[a.kind]} · {assetFacts(a)}</span>{a.title && a.originalFilename && <span className="hidden truncate text-xs text-muted-foreground @2xl:block">{a.originalFilename}</span>}</span>
          </button>
        ) },
        { id: 'kind', header: 'Kind', width: '6rem', showFrom: '2xl', className: 'text-muted-foreground', cell: (a) => KIND_LABELS[a.kind] },
        { id: 'size', header: 'Size', width: '6rem', align: 'right', className: 'text-muted-foreground tabular-nums', cell: (a) => formatBytes(a.size) },
        { id: 'dimensions', header: 'Dimensions', width: '8rem', showFrom: '3xl', // TES-546: 3xl, the folder sidebar narrows the list
          className: 'text-muted-foreground tabular-nums', cell: (a) => {
          const m = a.metadata
          return m?.pages ? `${m.pages} pages` : m?.duration ? formatDuration(m.duration) + (m.dimensions ? ` · ${m.dimensions.width}×${m.dimensions.height}` : '') : m?.dimensions ? `${m.dimensions.width} × ${m.dimensions.height}` : '—'
        } },
        { id: 'uploaded', header: 'Uploaded', width: '9rem', showFrom: 'lg', className: 'text-muted-foreground', cell: (a) => <span title={fullDate(a._createdAt)}>{dateOnly(a._createdAt)}</span> },
        { id: 'visibility', header: 'Visibility', width: '6rem', showFrom: '3xl', className: 'text-muted-foreground', cell: (a) => (a.visibility === 'private' ? <span className="text-foreground">Private</span> : 'Public') }, // TES-982
        ...(assets.some((a) => a.requests !== undefined) ? [{ id: 'requests', header: 'Requests', title: 'Requests in the last 90 days, without the Studio', width: '6rem', align: 'right' as const, className: 'tabular-nums', cell: (a: LibraryAsset) => <span className={cn(!a.requests && 'text-muted-foreground')}>{(a.requests ?? 0).toLocaleString('en')}</span> }] : []), // TES-983
        { id: 'used', header: <><span className="sr-only @lg:not-sr-only">Used by</span><span className="@lg:hidden" aria-hidden>Used</span></>, width: '5rem', align: 'right', className: 'tabular-nums',
          cell: (a) => <span className={cn(!a.usageCount && 'text-muted-foreground')}>{a.usageCount || '—'}</span> },
        { id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', align: 'right', cell: (a) => menu(a) }, // TES-979
      ] satisfies Column<LibraryAsset>[])} />
  )
}

/**
 * The bulk actions of the selected files: the list header's bulk bar holds them (TES-779). The everyday ones are buttons,
 * the rest is in the ⋯ menu (TES-998), plugin actions included: with the folder tree open at 1280 px one row has no room for more.
 */
function BulkActions({ selected, canWrite, sharing, onDelete, onMove }: { selected: LibraryAsset[]; canWrite: boolean; sharing: ShareFiles; onDelete: () => void; onMove: () => void }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const access = useVisibility()
  const plugins = usePluginSelectionActions(selected) // 0.30
  const [tags, setTags] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'credits' | 'ai' | null>(null)
  const ids = selected.map((a) => a._id)
  const tag = async (action: 'tag' | 'untag') => {
    const list = tags.split(',').map((t) => t.trim()).filter(Boolean)
    if (!list.length) return
    setBusy(action)
    try {
      await mediaApi(p.papi.base, p.ds).bulk({ action: 'update', ids, ...(action === 'tag' ? { addTags: list } : { removeTags: list }) })
      toast.success(action === 'tag' ? `Tagged ${ids.length} file(s)` : `Removed tags from ${ids.length} file(s)`)
      setTags(''); invalidate()
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const download = async () => {
    setBusy('zip')
    try { await downloadZip(p.papi.base, p.ds, ids) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  // TES-982: each shows while it would change something.
  const setAccess = async (to: Visibility) => { setBusy('access'); await access.setFiles(ids, to); setBusy(null) }
  const open = selected.some((a) => a.ownVisibility !== 'private'), closed = selected.some((a) => a.ownVisibility === 'private')
  const images = selected.filter((a) => a.kind === 'image')
  const size = selected.reduce((n, a) => n + a.size, 0)
  const working = busy === 'zip' || busy === 'access' || plugins.running
  return (
    <>
        {canWrite && (
          <Popover>
            <PopoverTrigger asChild><Button size="sm" variant="ghost"><Tag />Tags</Button></PopoverTrigger>
            <PopoverContent className="w-72 space-y-3" align="center">
              <div className="space-y-2"><Label htmlFor="bulk-tags">Tags</Label><Input id="bulk-tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="press, 2026" onKeyDown={(e) => { if (e.key === 'Enter') tag('tag') }} /></div>
              <div className="flex gap-2">
                <Button size="sm" className="flex-1" onClick={() => tag('tag')} disabled={!tags.trim() || !!busy}>{busy === 'tag' && <Loader2 className="animate-spin" />}Add</Button>
                <Button size="sm" variant="outline" className="flex-1" onClick={() => tag('untag')} disabled={!tags.trim() || !!busy}>{busy === 'untag' && <Loader2 className="animate-spin" />}Remove</Button>
              </div>
            </PopoverContent>
          </Popover>
        )}
        {canWrite && <Button size="sm" variant="ghost" onClick={onMove} aria-label="Move to…" data-testid="bulk-move"><FolderInput /><span className="hidden sm:inline">Move to…</span></Button>}{/* TES-546 */}
        {sharing.can && <Button size="sm" variant="ghost" disabled={selected.length > sharing.max} title={selected.length > sharing.max ? `A link shares at most ${sharing.max} files` : undefined} onClick={() => sharing.share(selected)} aria-label="Share" data-testid="bulk-share"><Share2 /><span className="hidden sm:inline">Share</span></Button>}{/* TES-979 */}
        {canWrite && <Button size="sm" variant="ghost" className="text-destructive hover:text-destructive" onClick={onDelete}><Trash2 /><span className="hidden sm:inline">Delete</span></Button>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="More actions" aria-busy={working || undefined} data-testid="bulk-more">{working ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            {canWrite && <>
              {open && <DropdownMenuItem disabled={!!busy} onSelect={() => void setAccess('private')} data-testid="bulk-make-private"><Lock />Make private</DropdownMenuItem>}
              {closed && <MakePublicItem disabled={!!busy} onSelect={() => void setAccess('public')} data-testid="bulk-make-public" />}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setDialog('credits')} data-testid="bulk-credits"><BadgeCheck />Credits…</DropdownMenuItem>{/* TES-542 */}
              {p.moduleOn('ai') && images.length > 0 && <DropdownMenuItem onSelect={() => setDialog('ai')} data-testid="bulk-ai"><Sparkles />Fill metadata with AI…</DropdownMenuItem>}{/* TES-892 */}
            </>}
            {plugins.items}
            {(canWrite || plugins.items) && <DropdownMenuSeparator />}
            <DropdownMenuItem disabled={!!busy} onSelect={() => void download()} data-testid="bulk-download"><Download />Download<span className="ml-auto pl-2 text-xs text-muted-foreground tabular-nums">{formatBytes(size)}</span></DropdownMenuItem>
            <DropdownMenuItem onSelect={() => openItemsExport(ids, { label: `${ids.length} file${ids.length === 1 ? '' : 's'}`, documents: false })} data-testid="bulk-export-archive"><FileArchive />Export…</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {plugins.dialog}
        {dialog === 'credits' && <BulkCreditsDialog ids={ids} onClose={() => setDialog(null)} />}
        {dialog === 'ai' && images.length > 0 && <BulkAiDialog images={images} skipped={selected.length - images.length} onClose={() => setDialog(null)} />}
    </>
  )
}

function ImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const [url, setUrl] = useState('')
  const [closed, setClosed] = useState(false) // TES-982
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    try {
      const r = await p.papi.importUrl(p.ds, url, closed ? { visibility: 'private' } : {})
      toast.success(`Imported ${r.document?.originalFilename ?? 'asset'}`)
      invalidate()
      setUrl(''); setClosed(false); onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(e) => { e.preventDefault(); submit() }} className="space-y-6">
          <DialogHeader>
            <DialogTitle>Import from URL</DialogTitle>
            <DialogDescription>The server downloads the file (30 s timeout). Private and loopback addresses are refused.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2"><Label htmlFor="import-url">Public URL</Label><Input id="import-url" type="url" required autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/photo.jpg" /></div>
          {p.project.settings.media?.newFiles !== 'private' && <Label className="flex items-center gap-2.5 font-normal"><Checkbox checked={closed} onCheckedChange={(v) => setClosed(v === true)} data-testid="import-private" />Import as a private file</Label>}
          <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy || !url}>{busy && <Loader2 className="animate-spin" />}Import</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
