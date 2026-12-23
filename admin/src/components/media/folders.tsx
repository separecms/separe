// TES-546: folders of the media library. The tree (a keyboard tree: arrows, Home/End, Enter), the breadcrumb, the
// create / rename / delete dialogs, "Move to…" (one file or a selection) and the folder menu of asset pickers. Files
// are moved by dragging them onto a folder (ASSET_DRAG) or with "Move to…"; both call the bulk update with `folder`.
import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react'
import { ChevronRight, Folder, FolderInput, FolderOpen, FolderPlus, Inbox, Library, Loader2, Lock, LockOpen, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { useQuery } from '@tanstack/react-query'
import { qk } from '@/lib/queries'
import { useProject } from '@/lib/project'
import { useStoredState } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { HoverActions } from '@/components/app/HoverActions'
import { toastError } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Checkbox } from '@/components/ui/checkbox'
import { EffectSummary, NEEDS_PUBLISH, PrivateLock, changesAccess, files, useVisibility } from './visibility' // TES-982
import { ROOT_FOLDER, mediaApi, useFolders, useInvalidateMedia, type AssetFolder, type FolderList, type Visibility } from './api'

// ---------------------------------------------------------------- drag and drop
/** The drag type of library files (the ids as JSON); file uploads use `Files`. */
export const ASSET_DRAG = 'application/x-separe-assets'
export const isAssetDrag = (e: DragEvent) => !!e.dataTransfer?.types?.includes(ASSET_DRAG)
export function startAssetDrag(e: DragEvent, ids: string[], label: string) {
  e.dataTransfer.setData(ASSET_DRAG, JSON.stringify(ids))
  e.dataTransfer.setData('text/plain', label)
  e.dataTransfer.effectAllowed = 'move'
}
const dropped = (e: DragEvent): string[] => { try { const v = JSON.parse(e.dataTransfer.getData(ASSET_DRAG)); return Array.isArray(v) ? v.map(String) : [] } catch { return [] } }

// ---------------------------------------------------------------- the index of a folder list
export interface FolderIndex {
  list: AssetFolder[]
  byId: Map<string, AssetFolder>
  children: Map<string | null, AssetFolder[]>
  /** The folders from the top level down to `id`. */
  chain: (id: string) => AssetFolder[]
  maxDepth: number
}
export function folderIndex(data: FolderList | undefined): FolderIndex {
  const list = data?.folders ?? []
  const byId = new Map(list.map((f) => [f.id, f]))
  const children = new Map<string | null, AssetFolder[]>()
  for (const f of list) { const k = f.parent && byId.has(f.parent) ? f.parent : null; children.set(k, [...(children.get(k) ?? []), f]) }
  const chain = (id: string) => { const out: AssetFolder[] = []; for (let f = byId.get(id); f && out.length < 64; f = f.parent ? byId.get(f.parent) : undefined) out.unshift(f); return out }
  return { list, byId, children, chain, maxDepth: data?.maxDepth ?? 8 }
}
export function useFolderIndex(enabled = true) {
  const q = useFolders(enabled)
  const index = useMemo(() => folderIndex(q.data), [q.data])
  return { ...q, index }
}
/** A folder filter value's label: "All files", "Not in a folder" or the folder's name. */
export const folderLabel = (index: FolderIndex, value: string) => (value === '' ? 'All files' : value === ROOT_FOLDER ? 'Not in a folder' : index.byId.get(value)?.name ?? 'Folder')

// ---------------------------------------------------------------- moving
/** The server's limit of files per bulk action (src/media/library.ts). */
const MOVE_BATCH = 500
export function useMoveAssets() {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const access = useVisibility()
  return async (ids: string[], folder: string, index: FolderIndex) => {
    if (!ids.length) return false
    const where = folder === ROOT_FOLDER ? 'the top level' : `“${index.byId.get(folder)?.name ?? 'the folder'}”`
    // TES-982: a move in or out of a private folder changes who may open the files, so it says so first.
    try { if (!(await access.confirmChange(await access.planMove(ids, folder), `Move ${files(ids.length)} to ${where}?`, 'Move'))) return false } catch (e) { toastError(e); return false }
    // The server moves at most MOVE_BATCH files per call: larger selections go in batches, with progress.
    const batches = Math.ceil(ids.length / MOVE_BATCH)
    const progress = batches > 1 ? toast.loading(`Moving ${ids.length} files to ${where}…`) : undefined
    let moved = 0
    try {
      for (let i = 0; i < ids.length; i += MOVE_BATCH) {
        const r = await mediaApi(p.papi.base, p.ds).bulk({ action: 'update', ids: ids.slice(i, i + MOVE_BATCH), folder })
        moved += r.updated?.length ?? 0
        if (progress !== undefined) toast.loading(`Moving files to ${where}: ${Math.min(i + MOVE_BATCH, ids.length)} of ${ids.length}…`, { id: progress })
      }
      if (moved) toast.success(`Moved ${moved === 1 ? '1 file' : `${moved} files`} to ${where}`, { id: progress })
      else toast.info(`${ids.length === 1 ? 'The file is' : 'The files are'} already in ${where}`, { id: progress })
      return true
    } catch (e) {
      if (progress !== undefined) toast.dismiss(progress)
      if (moved) toast.info(`Moved ${moved} of ${ids.length} files before the error`)
      toastError(e)
      return false
    } finally { invalidate() }
  }
}

// ---------------------------------------------------------------- the tree
interface Row { value: string; folder?: AssetFolder; depth: number; label: string; count?: number; hasChildren: boolean }

export function FolderTree({ value, onSelect, canWrite, actions, onNavigated, className, heading = true, retry = true }: {
  /** The open folder ('' all files, ROOT_FOLDER the top level); null: none is highlighted (another view is open). */
  value: string | null
  onSelect: (folder: string) => void
  canWrite: boolean
  actions: FolderActions
  /** Called after a folder was chosen (the sheet closes). */
  onNavigated?: () => void
  className?: string
  /** TES-701: false in Media's pane, whose header has the title and New folder. */
  heading?: boolean
  /**
   * TES-791: offer Try again when the folders cannot load. False while the screen shows its own error for the same
   * failure (one error box, not two); the screen's Try again reloads the folders too.
   */
  retry?: boolean
}) {
  const { index, isLoading, error, refetch, data } = useFolderIndex()
  const move = useMoveAssets()
  const [open, setOpen] = useStoredState<string[]>('media.folders.open', [])
  const openSet = useMemo(() => new Set(open), [open])
  // The current folder's branch is always open.
  useEffect(() => {
    if (!value || value === ROOT_FOLDER) return
    const up = index.chain(value).slice(0, -1).map((f) => f.id).filter((id) => !openSet.has(id))
    if (up.length) setOpen((cur) => [...cur, ...up])
  }, [value, index]) // eslint-disable-line react-hooks/exhaustive-deps
  const rows = useMemo(() => {
    const out: Row[] = [{ value: '', depth: 0, label: 'All files', count: data?.root.totalCount, hasChildren: false }]
    const walk = (parent: string | null, depth: number) => {
      for (const f of index.children.get(parent) ?? []) {
        const kids = (index.children.get(f.id) ?? []).length > 0
        out.push({ value: f.id, folder: f, depth, label: f.name, count: f.totalCount, hasChildren: kids }) // with the folders below, like "All files"
        if (kids && openSet.has(f.id)) walk(f.id, depth + 1)
      }
    }
    walk(null, 1)
    out.push({ value: ROOT_FOLDER, depth: 0, label: 'Not in a folder', count: data?.root.assetCount, hasChildren: false })
    return out
  }, [index, openSet, data])
  const toggleOpen = (id: string, to?: boolean) => setOpen((cur) => { const has = cur.includes(id); const want = to ?? !has; return want === has ? cur : want ? [...cur, id] : cur.filter((x) => x !== id) })
  const listRef = useRef<HTMLUListElement>(null)
  const headingId = useId()
  const [focus, setFocus] = useState(0)
  const current = Math.max(0, rows.findIndex((r) => r.value === value))
  useEffect(() => setFocus(current), [current])
  const focusRow = (i: number) => { const n = Math.max(0, Math.min(rows.length - 1, i)); setFocus(n); listRef.current?.querySelector<HTMLElement>(`[data-row="${n}"]`)?.focus() }
  const choose = (r: Row) => { onSelect(r.value); onNavigated?.() }
  const onKey = (i: number, e: KeyboardEvent<HTMLElement>) => {
    const r = rows[i]
    if (e.key === 'ArrowDown') { e.preventDefault(); focusRow(i + 1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); focusRow(i - 1) }
    else if (e.key === 'Home') { e.preventDefault(); focusRow(0) }
    else if (e.key === 'End') { e.preventDefault(); focusRow(rows.length - 1) }
    else if (e.key === 'ArrowRight' && r.folder && r.hasChildren) { e.preventDefault(); if (!openSet.has(r.value)) toggleOpen(r.value, true); else focusRow(i + 1) }
    else if (e.key === 'ArrowLeft' && r.folder) {
      e.preventDefault()
      if (r.hasChildren && openSet.has(r.value)) toggleOpen(r.value, false)
      else if (r.folder.parent) focusRow(rows.findIndex((x) => x.value === r.folder!.parent))
    } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(r) }
    else if (e.key === 'F2' && r.folder && canWrite) { e.preventDefault(); actions.rename(r.folder) }
    else if ((e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) && r.folder && canWrite) { e.preventDefault(); setMenuFor(r.value) }
  }
  const [over, setOver] = useState<string | null>(null)
  /** The row whose ⋯ menu the keyboard opened (the context-menu key or Shift+F10). */
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const dropProps = (r: Row) => (!canWrite || r.value === '' ? {} : {
    onDragOver: (e: DragEvent) => { if (isAssetDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(r.value) } },
    onDragLeave: () => setOver((o) => (o === r.value ? null : o)),
    onDrop: (e: DragEvent) => { if (!isAssetDrag(e)) return; e.preventDefault(); setOver(null); void move(dropped(e), r.value, index) },
  })

  // TES-791: a quiet line, not a second error box beside the screen's own.
  if (error) return (
    <div className={cn('space-y-1 px-2 py-3 text-xs text-muted-foreground', className)} role="status" data-testid="folder-tree-error">
      <p>Folders could not load.</p>
      {retry && <Button size="xs" variant="ghost" className="-ml-2" onClick={() => refetch()} data-testid="folder-tree-retry">Try again</Button>}
    </div>
  )
  return (
    <div className={cn('space-y-2', className)} data-testid="folder-tree">
      {heading && (
        <div className="flex items-center justify-between gap-2 px-1">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase" id={headingId}>Folders</h2>
          {canWrite && <Button size="icon-sm" variant="ghost" onClick={() => actions.create(value && value !== ROOT_FOLDER ? value : null)} aria-label="New folder" title="New folder" data-testid="folder-new"><FolderPlus /></Button>}
        </div>
      )}
      {isLoading ? <div className="space-y-1.5 px-1" aria-busy="true">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-7" />)}</div> : (
        <ul ref={listRef} role="tree" aria-labelledby={heading ? headingId : undefined} aria-label={heading ? undefined : 'Folders'} className="space-y-px">
          {rows.map((r, i) => {
            const active = r.value === value
            const Icon = r.value === '' ? Library : r.value === ROOT_FOLDER ? Inbox : active ? FolderOpen : Folder
            const expanded = r.hasChildren ? openSet.has(r.value) : undefined
            return (
              <li key={r.value || 'all'} role="treeitem" aria-selected={active} aria-expanded={expanded} aria-level={Math.max(1, r.depth)} tabIndex={i === focus ? 0 : -1} data-row={i}
                data-folder={r.value || 'all'} aria-keyshortcuts={r.folder && canWrite ? 'F2 Shift+F10' : undefined} onKeyDown={(e) => onKey(i, e)} onClick={() => { setFocus(i); choose(r) }} {...dropProps(r)}
                className={cn('group/row relative flex h-8 cursor-pointer items-center gap-1 rounded-md pr-1 text-sm outline-none select-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50',
                  active && 'bg-accent font-medium', over === r.value && 'bg-primary/10 ring-2 ring-primary/50', r.value === ROOT_FOLDER && 'mt-1')}
                style={{ paddingLeft: `${0.25 + Math.max(0, r.depth - 1) * 0.875}rem` }}>
                {r.folder ? (
                  <button type="button" tabIndex={-1} aria-hidden onClick={(e) => { e.stopPropagation(); if (r.hasChildren) toggleOpen(r.value) }}
                    className={cn('flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground', !r.hasChildren && 'invisible')}>
                    <ChevronRight className={cn('size-3.5 transition-transform motion-reduce:transition-none', expanded && 'rotate-90')} />
                  </button>
                ) : <span className="w-1 shrink-0" />}
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 truncate">{r.label}</span>
                {r.folder && <PrivateLock of={r.folder} what="folder" />}
                <span className="flex-1" />
                {r.count !== undefined && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{r.count}</span>}
                {r.folder && canWrite && (<HoverActions>
                  <FolderMenu folder={r.folder} actions={actions} index={index} open={menuFor === r.value} onOpenChange={(o) => setMenuFor(o ? r.value : null)} returnFocus={() => focusRow(i)}
                    trigger={<Button size="icon-xs" variant="ghost" tabIndex={-1} aria-label={`Actions for ${r.label}`} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}><MoreHorizontal /></Button>} />
                </HoverActions>)}
              </li>
            )
          })}
        </ul>
      )}
      {!isLoading && !index.list.length && canWrite && (
        <p className="px-2 text-xs text-muted-foreground">No folders yet. Create one to sort files by campaign, brand or client.</p>
      )}
    </div>
  )
}

function FolderMenu({ folder, actions, index, trigger, align = 'end', open, onOpenChange, returnFocus }: {
  folder: AssetFolder; actions: FolderActions; index: FolderIndex; trigger: ReactNode; align?: 'start' | 'end'
  /** Controlled by the tree, so the keyboard can open it. */
  open?: boolean; onOpenChange?: (open: boolean) => void
  /** Where focus goes when the menu closes (the tree row, not the hidden ⋯ button). */
  returnFocus?: () => void
}) {
  const canNest = folder.depth < index.maxDepth
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-48" onClick={(e) => e.stopPropagation()} onCloseAutoFocus={returnFocus ? (e) => { e.preventDefault(); returnFocus() } : undefined}>
        <DropdownMenuItem disabled={!canNest} onSelect={() => actions.create(folder.id)}><FolderPlus />New folder inside</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.rename(folder)}><Pencil />Rename</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => actions.relocate(folder)}><FolderInput />Move to…</DropdownMenuItem>
        <DropdownMenuSeparator />
        <VisibilityItem folder={folder} actions={actions} />
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => actions.remove(folder)}><Trash2 />Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** TES-982: Make private or Make public, by the folder's own state (a folder above can keep it private all the same). */
function VisibilityItem({ folder, actions }: { folder: AssetFolder; actions: FolderActions }) {
  const p = useProject()
  if (folder.ownVisibility !== 'private') return <DropdownMenuItem onSelect={() => actions.setVisibility(folder, 'private')} data-testid="folder-make-private"><Lock />Make private</DropdownMenuItem>
  if (p.can('content:publish')) return <DropdownMenuItem onSelect={() => actions.setVisibility(folder, 'public')} data-testid="folder-make-public"><LockOpen />Make public</DropdownMenuItem>
  return (
    <DropdownMenuItem disabled className="flex-col items-start gap-0.5">
      <span className="flex items-center gap-2"><LockOpen />Make public</span>
      <span className="pl-6 text-xs text-muted-foreground">Needs the permission to publish.</span>
    </DropdownMenuItem>
  )
}

// ---------------------------------------------------------------- breadcrumb
export function FolderBreadcrumb({ value, onSelect, canWrite, actions }: { value: string; onSelect: (folder: string) => void; canWrite: boolean; actions: FolderActions }) {
  const { index } = useFolderIndex()
  const chain = value && value !== ROOT_FOLDER ? index.chain(value) : []
  const last = chain[chain.length - 1]
  return (
    <div className="flex min-w-0 items-center gap-1">
      <Breadcrumb className="min-w-0" data-testid="folder-breadcrumb">
        <BreadcrumbList className="flex-nowrap sm:flex-wrap">
          <BreadcrumbItem className="shrink-0">
            {value === '' ? <BreadcrumbPage>All files</BreadcrumbPage> : <BreadcrumbLink asChild><button type="button" onClick={() => onSelect('')}>All files</button></BreadcrumbLink>}
          </BreadcrumbItem>
          {value === ROOT_FOLDER && <><BreadcrumbSeparator /><BreadcrumbItem><BreadcrumbPage>Not in a folder</BreadcrumbPage></BreadcrumbItem></>}
          {chain.map((f, i) => (
            <BreadcrumbItem key={f.id} className={cn('min-w-0', i < chain.length - 1 && 'hidden sm:inline-flex')}>
              <BreadcrumbSeparator className={cn(i < chain.length - 1 ? 'hidden sm:block' : '')} />
              {i === chain.length - 1 ? <BreadcrumbPage className="flex min-w-0 items-center gap-1.5"><span className="truncate">{f.name}</span><PrivateLock of={f} what="folder" /></BreadcrumbPage>
                : <BreadcrumbLink asChild><button type="button" className="flex max-w-40 items-center gap-1.5" onClick={() => onSelect(f.id)}><span className="truncate">{f.name}</span><PrivateLock of={f} what="folder" /></button></BreadcrumbLink>}
            </BreadcrumbItem>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
      {last && canWrite && (
        <FolderMenu folder={last} actions={actions} index={index} align="start"
          trigger={<Button size="icon-xs" variant="ghost" aria-label={`Actions for ${last.name}`} data-testid="folder-actions"><MoreHorizontal /></Button>} />
      )}
    </div>
  )
}

// ---------------------------------------------------------------- subfolders of the current folder (tiles above the files)
export function SubfolderTiles({ value, onSelect, canWrite }: { value: string; onSelect: (folder: string) => void; canWrite: boolean }) {
  const { index } = useFolderIndex()
  const move = useMoveAssets()
  const [over, setOver] = useState<string | null>(null)
  const kids = value === '' || value === ROOT_FOLDER ? [] : index.children.get(value) ?? []
  if (!kids.length) return null
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5" aria-label="Folders in this folder" data-testid="subfolders">
      {kids.map((f) => (
        <li key={f.id}>
          <button type="button" onClick={() => onSelect(f.id)} data-folder={f.id}
            onDragOver={canWrite ? (e) => { if (isAssetDrag(e)) { e.preventDefault(); setOver(f.id) } } : undefined}
            onDragLeave={() => setOver((o) => (o === f.id ? null : o))}
            onDrop={canWrite ? (e) => { if (!isAssetDrag(e)) return; e.preventDefault(); setOver(null); void move(dropped(e), f.id, index) } : undefined}
            className={cn('flex w-full min-w-0 items-center gap-2.5 rounded-lg border bg-card px-3 py-2.5 text-left text-sm shadow-xs outline-none hover:border-foreground/25 focus-visible:ring-3 focus-visible:ring-ring/50',
              over === f.id && 'border-primary/60 bg-primary/5 ring-2 ring-primary/30')}>
            <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="flex min-w-0 flex-1 items-center gap-1.5"><span className="truncate font-medium">{f.name}</span><PrivateLock of={f} what="folder" /></span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums" aria-label={`${f.totalCount} files`}>{f.totalCount}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

// ---------------------------------------------------------------- create, rename, move a folder, delete
export interface FolderActions {
  create: (parent: string | null) => void
  rename: (folder: AssetFolder) => void
  relocate: (folder: AssetFolder) => void
  remove: (folder: AssetFolder) => void
  setVisibility: (folder: AssetFolder, to: Visibility) => void
}
type Dialogs = { kind: 'create'; parent: string | null } | { kind: 'rename'; folder: AssetFolder } | { kind: 'relocate'; folder: AssetFolder } | { kind: 'delete'; folder: AssetFolder } | null

/** The folder dialogs and the actions that open them. `onDeleted` gets the deleted folder (to leave it when it is open). */
export function useFolderActions(opts: { onCreated?: (f: AssetFolder) => void; onDeleted?: (f: AssetFolder) => void } = {}) {
  const [d, setD] = useState<Dialogs>(null)
  const access = useVisibility()
  const actions: FolderActions = useMemo(() => ({
    create: (parent) => setD({ kind: 'create', parent }), rename: (folder) => setD({ kind: 'rename', folder }),
    relocate: (folder) => setD({ kind: 'relocate', folder }), remove: (folder) => setD({ kind: 'delete', folder }),
    setVisibility: (folder, to) => void access.setFolder(folder, to),
  }), [access])
  const close = (o: boolean) => { if (!o) setD(null) }
  const dialogs = <>
    <NameDialog open={d?.kind === 'create' || d?.kind === 'rename'} onOpenChange={close} parent={d?.kind === 'create' ? d.parent : null} folder={d?.kind === 'rename' ? d.folder : null} onCreated={opts.onCreated} />
    <MoveToDialog open={d?.kind === 'relocate'} onOpenChange={close} folder={d?.kind === 'relocate' ? d.folder : null} />
    <DeleteFolderDialog open={d?.kind === 'delete'} onOpenChange={close} folder={d?.kind === 'delete' ? d.folder : null} onDeleted={opts.onDeleted} />
  </>
  return { actions, dialogs }
}

function NameDialog({ open, onOpenChange, parent, folder, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; parent: string | null; folder: AssetFolder | null; onCreated?: (f: AssetFolder) => void }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const { index } = useFolderIndex(open)
  const [name, setName] = useState('')
  const [closed, setClosed] = useState(false) // TES-982
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (open) { setName(folder?.name ?? ''); setClosed(false) } }, [open, folder])
  const above = parent ? index.byId.get(parent) : undefined
  const where = above?.path ?? null
  const submit = async () => {
    setBusy(true)
    try {
      const m = mediaApi(p.papi.base, p.ds)
      if (folder) { await m.updateFolder(folder.id, { name }); toast.success(`Renamed to “${name.trim()}”`) }
      else { const r = await m.createFolder(name, parent, closed ? 'private' : undefined); toast.success(`Created “${r.folder.name}”`); onCreated?.(r.folder) }
      invalidate(); onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) submit() }} className="space-y-5">
          <DialogHeader>
            <DialogTitle>{folder ? 'Rename folder' : 'New folder'}</DialogTitle>
            <DialogDescription>{folder ? 'Its files and folders stay inside. File URLs do not change.' : where ? `Inside “${where}”.` : 'At the top level of the library.'}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="folder-name">Name</Label>
            <Input id="folder-name" autoFocus maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="Campaigns" data-testid="folder-name" />
            <p className="text-xs text-muted-foreground">Up to 120 characters, without “/”.</p>
          </div>
          {!folder && (above?.visibility === 'private'
            ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Lock className="size-4 shrink-0" aria-hidden />Private because of “{above.privateBecauseOf?.name ?? above.name}”.</p>
            : <Label className="flex items-start gap-2.5 font-normal">
                <Checkbox checked={closed} onCheckedChange={(v) => setClosed(v === true)} className="mt-0.5" data-testid="folder-private" />
                <span className="text-sm">Private folder<span className="block text-xs text-muted-foreground">Only members and granted tokens open the files in it and in the folders below it.</span></span>
              </Label>)}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button disabled={busy || !name.trim() || name.trim() === folder?.name} data-testid="folder-save">{busy && <Loader2 className="animate-spin" />}{folder ? 'Rename' : 'Create'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function DeleteFolderDialog({ open, onOpenChange, folder, onDeleted }: { open: boolean; onOpenChange: (o: boolean) => void; folder: AssetFolder | null; onDeleted?: (f: AssetFolder) => void }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const { index } = useFolderIndex(open)
  const [busy, setBusy] = useState(false)
  const parent = folder?.parent ? index.byId.get(folder.parent) : undefined
  const [dest, setDest] = useState<string>(ROOT_FOLDER)
  useEffect(() => { if (open) setDest(folder?.parent ?? ROOT_FOLDER) }, [open, folder])
  const empty = !!folder && folder.assetCount === 0 && folder.folderCount === 0
  // TES-982: where the files go decides who may open them: the dialog says it before the delete.
  const plan = useQuery({ queryKey: [...qk.assets(p.pid, p.ds), 'folder-delete', folder?.id, dest], enabled: open && !!folder && !empty, staleTime: 0, gcTime: 0,
    queryFn: async () => (await mediaApi(p.papi.base, p.ds).deleteFolder(folder!.id, { moveTo: dest, dryRun: true })).effect })
  const blocked = !!plan.data && !plan.data.allowed
  const run = async () => {
    if (!folder) return
    setBusy(true)
    try {
      await mediaApi(p.papi.base, p.ds).deleteFolder(folder.id, empty ? {} : { moveTo: dest })
      toast.success(`Deleted “${folder.name}”`)
      invalidate(); onDeleted?.(folder); onOpenChange(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const contents = folder ? [folder.assetCount ? `${folder.assetCount} ${folder.assetCount === 1 ? 'file' : 'files'}` : '', folder.folderCount ? `${folder.folderCount} ${folder.folderCount === 1 ? 'folder' : 'folders'}` : ''].filter(Boolean).join(' and ') : ''
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="folder-delete-dialog">
        <DialogHeader>
          <DialogTitle>Delete “{folder?.name}”?</DialogTitle>
          <DialogDescription>{empty ? 'The folder is empty.' : `It holds ${contents}. Files are never deleted with a folder: choose where they go.`}</DialogDescription>
        </DialogHeader>
        {!empty && (
          <RadioGroup value={dest} onValueChange={setDest} className="gap-2" aria-label="Move the contents to">
            {parent && <Label className="flex items-center gap-3 rounded-lg border p-3 font-normal has-[[data-state=checked]]:border-primary/60"><RadioGroupItem value={parent.id} />Move them to “{parent.name}”</Label>}
            <Label className="flex items-center gap-3 rounded-lg border p-3 font-normal has-[[data-state=checked]]:border-primary/60"><RadioGroupItem value={ROOT_FOLDER} />Move them to the top level</Label>
          </RadioGroup>
        )}
        {!empty && changesAccess(plan.data) && <EffectSummary effect={plan.data} project={p} />}
        {blocked && <p className="text-sm text-destructive" role="alert">{NEEDS_PUBLISH} Choose another folder.</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="destructive" onClick={run} disabled={busy || blocked || (!empty && plan.isPending)} data-testid="folder-delete-confirm">{busy ? <Loader2 className="animate-spin" /> : <Trash2 />}Delete folder</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** A searchable list of every folder (plus the top level): the body of "Move to…" and of the picker's folder menu. */
export function FolderCommand({ index, value, onPick, exclude, includeAll, placeholder = 'Find a folder…' }: {
  index: FolderIndex; value?: string; onPick: (folder: string) => void
  /** Folders that cannot be chosen (a folder itself and the ones below it, when moving a folder). */
  exclude?: Set<string>
  /** Offer "All files" (the picker's filter). */
  includeAll?: boolean
  placeholder?: string
}) {
  const ordered: AssetFolder[] = []
  const walk = (parent: string | null) => { for (const f of index.children.get(parent) ?? []) { ordered.push(f); walk(f.id) } }
  walk(null)
  return (
    <Command loop>
      <CommandInput placeholder={placeholder} />
      <CommandList className="max-h-72">
        <CommandEmpty>No folder matches.</CommandEmpty>
        <CommandGroup>
          {includeAll && <CommandItem value="All files" onSelect={() => onPick('')} data-checked={value === ''}><Library />All files</CommandItem>}
          <CommandItem value={includeAll ? 'Not in a folder' : 'Top level'} onSelect={() => onPick(ROOT_FOLDER)} data-checked={value === ROOT_FOLDER}><Inbox />{includeAll ? 'Not in a folder' : 'Top level (no folder)'}</CommandItem>
          {ordered.filter((f) => !exclude?.has(f.id)).map((f) => (
            <CommandItem key={f.id} value={`${f.path} ${f.id}`} onSelect={() => onPick(f.id)} data-checked={value === f.id} style={{ paddingLeft: `${0.5 + (f.depth - 1) * 0.875}rem` }}>
              <Folder /><span className="min-w-0 truncate" title={f.path}>{f.name}</span><PrivateLock of={f} what="folder" /><span className="flex-1" /><span className="text-xs text-muted-foreground tabular-nums">{f.totalCount}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  )
}

/** "Move to…": files (`ids`) or a folder (`folder`, moved under another parent). */
export function MoveToDialog({ open, onOpenChange, ids, folder, onMoved }: { open: boolean; onOpenChange: (o: boolean) => void; ids?: string[]; folder?: AssetFolder | null; onMoved?: () => void }) {
  const p = useProject()
  const { index, isLoading } = useFolderIndex(open)
  const move = useMoveAssets()
  const access = useVisibility()
  const invalidate = useInvalidateMedia()
  const [busy, setBusy] = useState(false)
  // A folder cannot move into itself or below itself.
  const exclude = useMemo(() => {
    if (!folder) return undefined
    const out = new Set<string>([folder.id])
    const walk = (id: string) => { for (const c of index.children.get(id) ?? []) { out.add(c.id); walk(c.id) } }
    walk(folder.id)
    return out
  }, [folder, index])
  const pick = async (to: string) => {
    setBusy(true)
    try {
      if (folder) {
        const where = to === ROOT_FOLDER ? 'the top level' : `“${index.byId.get(to)?.name}”`
        const m = mediaApi(p.papi.base, p.ds)
        if (!(await access.confirmChange((await m.updateFolder(folder.id, { parent: to, dryRun: true })).effect, `Move “${folder.name}” to ${where}?`, 'Move'))) return
        await m.updateFolder(folder.id, { parent: to })
        toast.success(`Moved “${folder.name}” to ${where}`)
        invalidate(); onOpenChange(false); onMoved?.()
      } else if (await move(ids ?? [], to, index)) { onOpenChange(false); onMoved?.() }
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const what = folder ? `“${folder.name}”` : ids?.length === 1 ? '1 file' : `${ids?.length ?? 0} files`
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-3 p-0 sm:max-w-md" data-testid="move-to-dialog">
        <DialogHeader className="px-5 pt-5">
          <DialogTitle>Move {what} to…</DialogTitle>
          <DialogDescription>{folder ? 'Its files and folders come along.' : 'URLs and the documents that use the files stay the same. Files in a private folder are private.'}</DialogDescription>
        </DialogHeader>
        <div className={cn('border-t', busy && 'pointer-events-none opacity-60')}>
          {isLoading ? <div className="space-y-2 p-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-7" />)}</div> : <FolderCommand index={index} onPick={pick} exclude={exclude} />}
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** The folder menu of asset pickers: the folder they browse and upload into. */
export function FolderPickerButton({ value, onChange }: { value: string; onChange: (folder: string) => void }) {
  const { index } = useFolderIndex()
  const [open, setOpen] = useState(false)
  if (!index.list.length && value === '') return null
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" className={cn('max-w-48 gap-1.5', value && 'border-primary/50 bg-primary/5')} data-testid="picker-folder" aria-label={`Folder: ${folderLabel(index, value)}`}>
          {value === '' ? <Library /> : value === ROOT_FOLDER ? <Inbox /> : <Folder />}<span className="truncate">{folderLabel(index, value)}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-0" collisionPadding={16}>
        <FolderCommand index={index} value={value} includeAll onPick={(f) => { onChange(f); setOpen(false) }} />
      </PopoverContent>
    </Popover>
  )
}
