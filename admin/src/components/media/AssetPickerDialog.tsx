// Asset picker used by image/file fields (WS-P): server-side search, kind/accept/date filters and paging, upload-and-
// select, and the full asset detail (with "Use this file") one click away. Props stay compatible with 0.2.
// TES-546: a folder menu; the picker opens at the folder last used in this dataset and uploads into it.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ImageIcon, Info, Library, Loader2, Upload } from 'lucide-react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PluginBoundary } from '@/components/plugins/PluginBoundary'
import { pluginIcon, usePluginAssetSources } from '@/components/plugins/PluginsProvider'
import type { StudioAsset } from '@separecms/studio'
import type { AssetDoc } from '@/lib/types'
import { useProject } from '@/lib/project'
import { useStoredState } from '@/lib/hooks'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EmptyState, NoMatches, ErrorState } from '@/components/app/common'
import { Notice } from '@/components/app/Notice'
import { EMPTY_FILTERS, ROOT_FOLDER, useInvalidateMedia, useMediaList, type AssetKind, type MediaFilters } from './api'
import { FolderPickerButton, useFolderIndex } from './folders'
import { MediaListHeader } from './MediaListHeader'
import { AssetDetailDialog } from './AssetDetailDialog'
import { acceptInWords, AssetTile, assetName, tooLarge, useUploader } from './shared'
import { toast } from 'sonner'

export interface AssetPickerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  kind: 'image' | 'file'
  /** MIME patterns like "image/*,application/pdf" or extensions (".pdf") from the field's options.accept. */
  accept?: string
  onSelect: (asset: AssetDoc) => void
  /** TES-233: the field's options.maxSize (bytes); larger files are refused before upload and cannot be picked. */
  maxSize?: number
  /** WS-P: pick several (galleries); onSelectMany receives them in click order. */
  multiple?: boolean
  onSelectMany?: (assets: AssetDoc[]) => void
  /**
   * What the file is for is private: "Upload new" stores private files (TES-722: signed URLs only, never on the CDN), and
   * a notice says that the library's public files stay public. `type`: it belongs to a private type (a database cover),
   * not to one document.
   */
  private?: boolean | 'type'
}

const IMAGE_KINDS: AssetKind[] = ['image', 'vector']
const LIBRARY = 'library'
const sourceKey = (s: { plugin: string; name: string }) => `${s.plugin}.${s.name}`

export function AssetPickerDialog({ open, onOpenChange, kind, accept, onSelect, multiple, onSelectMany, maxSize, private: isPrivate }: AssetPickerDialogProps) {
  const p = useProject()
  // TES-546: the last folder used, per project and dataset ('' = every file).
  const [lastFolder, setLastFolder] = useStoredState<string>(`media.picker.folder.${p.pid}.${p.ds}`, '')
  const [filters, setFilters] = useState<MediaFilters>(() => ({ ...EMPTY_FILTERS, folder: lastFolder }))
  const folderQuery = useFolderIndex(open)
  useEffect(() => { if (open) setFilters((f) => (f.folder === lastFolder ? f : { ...f, folder: lastFolder })) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  // A folder that is gone falls back to every file.
  useEffect(() => { if (folderQuery.data && filters.folder && filters.folder !== ROOT_FOLDER && !folderQuery.index.byId.has(filters.folder)) { setFilters((f) => ({ ...f, folder: '' })); setLastFolder('') } }, [folderQuery.data, filters.folder]) // eslint-disable-line react-hooks/exhaustive-deps
  const setFolder = (folder: string) => { setFilters((f) => ({ ...f, folder })); setLastFolder(folder) }
  const setFilterPatch = useCallback((patch: Partial<MediaFilters>) => setFilters((f) => ({ ...f, ...patch })), [])
  const uploadFolder = filters.folder && filters.folder !== ROOT_FOLDER ? filters.folder : undefined
  const [picked, setPicked] = useState<AssetDoc[]>([])
  const [info, setInfo] = useState<string | null>(null)
  const effectiveAccept = accept || (kind === 'image' ? 'image/*' : undefined)
  const list = useMediaList(filters, { accept: effectiveAccept, kind: kind === 'image' ? IMAGE_KINDS : undefined, enabled: open })
  const assets = useMemo(() => list.data?.pages.flatMap((pg) => pg.assets) ?? [], [list.data])
  useEffect(() => { if (!open) { setPicked([]); setInfo(null) } }, [open])
  const choose = (a: AssetDoc) => {
    const big = tooLarge(a.size, maxSize)
    if (big) { toast.error(`${assetName(a)} is too large`, { description: big }); return }
    if (multiple) { setPicked((cur) => (cur.some((x) => x._id === a._id) ? cur.filter((x) => x._id !== a._id) : [...cur, a])); return }
    onSelect(a); onOpenChange(false)
  }
  const done = () => { if (onSelectMany) onSelectMany(picked); else picked.forEach(onSelect); onOpenChange(false) }
  const fileInput = useRef<HTMLInputElement>(null)
  const { upload, pending } = useUploader((a) => (multiple ? setPicked((cur) => [...cur, a]) : choose(a)), { accept: effectiveAccept, maxSize, folder: uploadFolder, private: !!isPrivate })
  const sentinel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = sentinel.current
    if (!el || !list.hasNextPage) return
    const io = new IntersectionObserver((es) => { if (es[0].isIntersecting && !list.isFetchingNextPage) list.fetchNextPage() }, { rootMargin: '400px' })
    io.observe(el)
    return () => io.disconnect()
  }, [list.hasNextPage, list.isFetchingNextPage, list.fetchNextPage, assets.length])
  const filtered = !!(filters.q || filters.kind.length || filters.tags.length || filters.date || filters.usage || filters.visibility || filters.mime.length || filters.uploader.length || filters.duplicates || filters.similarTo)
  // 0.30 (TES-327): plugin asset sources are tabs next to the library (Sanity's asset sources).
  const sources = usePluginAssetSources(kind)
  const invalidate = useInvalidateMedia()
  const [tab, setTab] = useState(LIBRARY)
  useEffect(() => { if (!open) setTab(LIBRARY) }, [open])
  const source = sources.find((s) => sourceKey(s) === tab) ?? null
  const fromSource = (a: StudioAsset) => {
    if (!a || typeof a._id !== 'string') return
    void invalidate()
    if (kind === 'image' && a._type !== 'separe.imageAsset' && !String(a.mimeType ?? '').startsWith('image/')) { toast.error('Not an image', { description: `${source?.title ?? 'The source'} returned a file that is not an image.` }); return }
    if (multiple) { setPicked((cur) => (cur.some((x) => x._id === a._id) ? cur : [...cur, a as AssetDoc])); return } // the footer counts the selection
    choose(a as AssetDoc)
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(88svh,900px)] max-w-[calc(100%-1rem)] flex-col gap-4 p-4 sm:max-w-5xl sm:p-6">
        <DialogHeader>
          <DialogTitle>{kind === 'image' ? (multiple ? 'Select images' : 'Select an image') : (multiple ? 'Select files' : 'Select a file')}</DialogTitle>
          <DialogDescription>{accept ? `This field takes ${acceptInWords(accept)}. ` : ''}Pick from the media library or upload a new one.</DialogDescription>
        </DialogHeader>
        {sources.length > 0 ? (
          <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col gap-4">
            <TabsList aria-label="Source" data-testid="asset-sources">
              <TabsTrigger value={LIBRARY}><Library />Media library</TabsTrigger>
              {sources.map((s) => { const Icon = pluginIcon(s.icon); return <TabsTrigger key={sourceKey(s)} value={sourceKey(s)} data-testid={`asset-source-tab-${sourceKey(s)}`}><Icon />{s.title}</TabsTrigger> })}
            </TabsList>
            <TabsContent value={LIBRARY} className="flex min-h-0 flex-1 flex-col gap-4">{library()}</TabsContent>
            {sources.map((s) => {
              const C = s.component
              return (
                <TabsContent key={sourceKey(s)} value={sourceKey(s)} className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-1" data-testid={`asset-source-${sourceKey(s)}`}>
                  {tab === sourceKey(s) && <PluginBoundary plugin={s.plugin} where={`the “${s.title}” source`}><C kind={kind} accept={accept} multiple={!!multiple} onSelect={fromSource} onClose={() => onOpenChange(false)} /></PluginBoundary>}
                </TabsContent>
              )
            })}
          </Tabs>
        ) : library()}
        {multiple && (
          <DialogFooter className="items-center sm:justify-between">
            <span className="text-sm text-muted-foreground">{picked.length ? `${picked.length} selected` : 'Click files to select them'}</span>
            <div className="flex gap-2"><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button onClick={done} disabled={!picked.length}>Add {picked.length || ''}</Button></div>
          </DialogFooter>
        )}
      </DialogContent>
      <AssetDetailDialog id={info} open={!!info} onOpenChange={(o) => { if (!o) setInfo(null) }}
        onUse={(d) => { setInfo(null); choose(d.asset) }} fullPageHref={info ? p.to('media', info) : undefined}
        nav={(() => { const i = assets.findIndex((a) => a._id === info); return i < 0 ? undefined : { prev: i > 0 ? () => setInfo(assets[i - 1]._id) : undefined, next: i < assets.length - 1 ? () => setInfo(assets[i + 1]._id) : undefined } })()} />
    </Dialog>
  )

  /** The media library: search and filters, Upload new, and the grid. */
  function library() {
    return <>
        {/* Phones: the folder and Upload on one row, the search and filters full width below (not squeezed between them). */}
        <div className="flex flex-wrap items-start gap-2 sm:flex-nowrap">
          <FolderPickerButton value={filters.folder} onChange={setFolder} />
          {/* TES-797: the library's list header (search, Filter with chips, Display's sort, the count), the dialog's own state. */}
          <div className="order-last min-w-0 basis-full sm:order-none sm:flex-1 sm:basis-0"><MediaListHeader dialog value={filters} facets={list.data?.pages[0]?.facets} total={list.data?.pages[0]?.total} onChange={setFilterPatch} lockedKinds={kind === 'image' ? IMAGE_KINDS : undefined} /></div>
          {p.can('assets:write') && <>
            <Button size="sm" onClick={() => fileInput.current?.click()} disabled={pending > 0} className="ml-auto shrink-0 sm:ml-0">{pending > 0 ? <Loader2 className="animate-spin" /> : <Upload />}Upload new</Button>
            <input ref={fileInput} type="file" hidden multiple={multiple} accept={effectiveAccept} onChange={(e) => { upload(e.target.files); e.target.value = '' }} />
          </>}
        </div>
        {isPrivate && p.dataset?.visibility !== 'private' && assets.some((a) => a.visibility !== 'private') && (
          <Notice tone="info" size="sm" data-testid="picker-public-files" title="Files without a lock are public">
            {isPrivate === 'type' ? 'This type is private, but a public file stays public on its cover' : 'This document is private, but a public file stays public in it'}: anyone with its address can open it.{p.can('assets:write') && ' “Upload new” keeps the file private.'}
          </Notice>
        )}
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-1">
          {list.error ? <ErrorState size="compact" error={list.error} onRetry={() => list.refetch()} />
            : list.isLoading ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5">{Array.from({ length: 10 }, (_, i) => <Skeleton key={i} className="aspect-square rounded-xl" />)}</div>
            : assets.length === 0 ? (filtered ? <NoMatches query={filters.q} filtered onClear={() => setFilters((f) => ({ ...EMPTY_FILTERS, folder: f.folder }))} />
              : <EmptyState icon={ImageIcon} title={filters.folder ? 'Nothing in this folder' : 'Nothing here yet'}>{filters.folder ? 'Pick another folder, or upload one here.' : 'Upload one to get started.'}</EmptyState>)
            : (
              <div className={cn('grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5', list.isPlaceholderData && 'opacity-60')}>
                {assets.map((a) => {
                  const order = picked.findIndex((x) => x._id === a._id)
                  return (
                    <AssetTile key={a._id} asset={a} onClick={() => choose(a)} checked={order >= 0}
                      badge={order >= 0 ? <span className="absolute top-1.5 left-1.5 flex size-6 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground shadow">{multiple ? order + 1 : <Check className="size-3.5" />}</span> : undefined}
                      overlay={<button type="button" aria-label={`Details of ${assetName(a)}`} onClick={() => setInfo(a._id)}
                        className="absolute top-3 right-3 flex size-7 items-center justify-center rounded-md bg-background/85 opacity-0 shadow-sm backdrop-blur-sm transition-opacity outline-none group-hover/tile:opacity-100 hover:bg-background focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-ring/50 [@media(hover:none)]:opacity-100">
                        <Info className="size-4" />
                      </button>} />
                  )
                })}
              </div>
            )}
          <div ref={sentinel} aria-hidden className="h-px" />
          {list.isFetchingNextPage && <div className="flex justify-center py-3"><Loader2 className="size-4 animate-spin text-muted-foreground" /></div>}
        </div>
    </>
  }
}
