// WS-P (TES-228): the asset detail, shared by the /media/:assetId page, the library's large dialog and pickers.
// Two columns on desktop (preview | info and management in tabs), stacked on phones; ←/→ move between assets.
import { useEffect, useState, type ReactNode } from 'react'
import { Link as RouterLink } from 'react-router'
import { toast } from 'sonner'
import { ChevronLeft, ChevronRight, Copy, Crop, Download, ExternalLink, FileUp, History, Link2, Maximize2, MoreHorizontal, Trash2, Check, Search, FileArchive, SquarePen } from 'lucide-react'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, ErrorState, Kbd, copy } from '@/components/app/common'
import { mediaApi, useAssetDetail, useInvalidateMedia, type AssetDetail as Detail } from './api'
import { HotspotDialog, type CropT, type Hotspot } from './HotspotDialog'
import { AssetPreview } from './AssetPreview'
import { AssetFacts, AssetMetadataForm } from './AssetDetailsTab'
import { AssetUrlsTab } from './AssetUrlsTab'
import { AssetOptimization } from './AssetOptimization' // QQ
import { SimilarAssets } from './SimilarAssets' // TES-548
import { AssetVersions } from './AssetVersions' // TES-545
import { DeleteAssetsDialog, ReplaceAssetDialog, UsageList } from './dialogs'
import { ImageEditorDialog, isEditableImage } from './ImageEditor' // TES-547
import { KIND_ICONS, KIND_LABELS, assetFacts, assetKind, assetName, isAnimatedAsset } from './shared'
import { openItemsExport } from '@/components/items/store' // TT
import { usePluginAssetTabs } from '@/components/plugins/MediaSlots' // 0.30
import { toastError } from '@/lib/toast'
import { TimeAgo } from '@/components/app/TimeAgo'

export interface AssetNav { prev?: () => void; next?: () => void; position?: string }
export interface AssetDetailProps {
  id: string
  variant: 'page' | 'dialog'
  nav?: AssetNav
  /** Pickers: a primary "Use this file" action. */
  onUse?: (detail: Detail) => void
  /** Called after delete (the asset is gone) or replace (the new id). */
  onGone?: (newId?: string) => void
  /** Dialog: link to the full page. */
  fullPageHref?: string
  onClose?: () => void
}

const editable = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.getAttribute('role') === 'slider')

export function AssetDetailView({ id, variant, nav, onUse, onGone, fullPageHref, onClose }: AssetDetailProps) {
  const q = useAssetDetail(id)
  useEffect(() => {
    if (!nav) return
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || editable(e.target)) return
      if (e.key === 'ArrowLeft' && nav.prev) { e.preventDefault(); nav.prev() }
      if (e.key === 'ArrowRight' && nav.next) { e.preventDefault(); nav.next() }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [nav])
  if (q.isLoading) return <DetailSkeleton variant={variant} />
  if (q.error) {
    const missing = (q.error as { status?: number }).status === 404
    return missing
      ? <EmptyState icon={Search} title="Asset not found" className="py-16">It may have been deleted or replaced by a new file.</EmptyState>
      : <ErrorState error={q.error} onRetry={() => q.refetch()} className="py-16" />
  }
  // OO: keyed by asset only. A new revision (a save here, or a live change from elsewhere) updates the open detail in
  // place, so the tab, open dialogs and unsaved metadata edits survive (AssetMetadataForm follows or keeps them).
  return <Loaded key={q.data!.asset._id} detail={q.data!} variant={variant} nav={nav} onUse={onUse} onGone={onGone} fullPageHref={fullPageHref} onClose={onClose} />
}

function Loaded({ detail, variant, nav, onUse, onGone, fullPageHref, onClose }: Omit<AssetDetailProps, 'id'> & { detail: Detail }) {
  const p = useProject()
  const a = detail.asset
  const kind = assetKind(a)
  const KindIcon = KIND_ICONS[kind]
  const canWrite = p.can('assets:write') && !onUse
  const [tab, setTab] = useState('details')
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false) // TES-547
  const dialog = variant === 'dialog'
  const plugin = usePluginAssetTabs({ ...a, kind }, kind, !canWrite, (nid) => onGone?.(nid)) // 0.30: plugin asset panels as extra tabs (the asset with its kind)
  const versions = detail.versions?.length ?? 0 // TES-545
  // TES-547: only the file in use is edited (an edit is a replace); still raster images only.
  const editable = canWrite && !detail.replacedBy && isEditableImage(a)
  // Animated images are not edited (the editor would keep one frame): the button stays, disabled, with the reason.
  const animatedRefusal = canWrite && !detail.replacedBy && isAnimatedAsset(a)
    ? 'Animated images cannot be edited here: the editor works on one frame and would drop the animation. Edit the frames in an image tool, then use Replace file.' : null
  return (
    // --asset-panel: the surface the sticky tab bar and the Save bar blend into (a dialog is bg-popover, the page bg-background).
    <div className={cn('flex min-h-0 flex-col', dialog ? 'h-full [--asset-panel:var(--popover)]' : 'min-h-[calc(100svh-3rem)] [--asset-panel:var(--background)]')} data-testid="asset-detail">
      {/* header */}
      <header className={cn('flex items-center gap-2 border-b px-3 py-2.5 sm:px-4', dialog && 'pr-12 sm:pr-14')}>
        <span className="hidden size-8 shrink-0 items-center justify-center rounded-md border bg-muted/40 sm:flex"><KindIcon className="size-4 text-muted-foreground" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold sm:text-base" data-testid="asset-detail-title">{assetName(a)}</h2>
          <p className="truncate text-xs text-muted-foreground">{KIND_LABELS[kind]} · {assetFacts(a)} · <TimeAgo date={a._createdAt} /></p>
        </div>
        {nav && (nav.prev || nav.next) && (
          <div className="flex items-center gap-0.5">
            <NavButton label="Previous" kbd="←" onClick={nav.prev}><ChevronLeft /></NavButton>
            {nav.position && <span className="hidden min-w-12 text-center text-xs text-muted-foreground tabular-nums sm:inline">{nav.position}</span>}
            <NavButton label="Next" kbd="→" onClick={nav.next}><ChevronRight /></NavButton>
          </div>
        )}
        {fullPageHref && (
          <Tooltip><TooltipTrigger asChild><Button size="icon-sm" variant="ghost" asChild aria-label="Open full page"><RouterLink to={fullPageHref} onClick={onClose}><Maximize2 /></RouterLink></Button></TooltipTrigger><TooltipContent>Open full page</TooltipContent></Tooltip>
        )}
        {editable && <Button size="sm" variant="outline" className="hidden sm:inline-flex" onClick={() => setEditOpen(true)} data-testid="asset-edit-image"><SquarePen />Edit</Button>}
        {animatedRefusal && (
          <Tooltip>
            {/* A disabled button gets no pointer or focus events: the wrapper carries the tooltip and the description. */}
            <TooltipTrigger asChild>
              <span tabIndex={0} className="hidden rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:inline-flex" aria-describedby="asset-edit-refusal" data-testid="asset-edit-image-disabled">
                <Button size="sm" variant="outline" disabled tabIndex={-1} className="pointer-events-none"><SquarePen />Edit</Button>
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">{animatedRefusal}</TooltipContent>
          </Tooltip>
        )}
        {animatedRefusal && <span id="asset-edit-refusal" className="sr-only">{animatedRefusal}</span>}
        <Button size="sm" variant="outline" asChild className="hidden sm:inline-flex"><a href={detail.urls.download} download={a.originalFilename ?? true}><Download />Download</a></Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="Asset actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onSelect={() => copy(a.url, 'URL copied')}><Copy />Copy URL</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => copy(a._id, 'Asset id copied')}><Link2 />Copy asset id</DropdownMenuItem>
            <DropdownMenuItem asChild><a href={detail.urls.original} target="_blank" rel="noreferrer"><ExternalLink />Open original</a></DropdownMenuItem>
            <DropdownMenuItem asChild className="sm:hidden"><a href={detail.urls.download} download><Download />Download</a></DropdownMenuItem>
            <DropdownMenuItem onSelect={() => openItemsExport([a._id], { label: `“${assetName(a)}”`, documents: false })}><FileArchive />Export…</DropdownMenuItem>
            {canWrite && <>
              <DropdownMenuSeparator />
              {editable && <DropdownMenuItem onSelect={() => setEditOpen(true)} data-testid="asset-edit-image-menu"><SquarePen />Edit image…</DropdownMenuItem>}
              {animatedRefusal && (
                <DropdownMenuItem disabled className="flex-col items-start gap-0.5" data-testid="asset-edit-image-menu-disabled">
                  <span className="flex items-center gap-2"><SquarePen />Edit image…</span>
                  <span className="pl-6 text-xs text-muted-foreground">Not for animated images: they would lose their animation.</span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setReplaceOpen(true)}><FileUp />Replace file…</DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}><Trash2 />Delete…</DropdownMenuItem>
            </>}
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      {/* body */}
      <div className={cn('grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_420px]', dialog ? 'overflow-y-auto lg:overflow-hidden' : '')}>
        <div className={cn('flex min-h-0 min-w-0 flex-col p-3 sm:p-4', dialog ? 'h-[45svh] lg:h-auto' : 'h-[50svh] lg:sticky lg:top-0 lg:h-[calc(100svh-7rem)]')}>
          <AssetPreview asset={a} className="h-full" />
          {versions > 1 && (
            <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="asset-versions-note"><History className="size-3.5 shrink-0" />
              <span>
                {detail.replacedBy ? <>An earlier version. <RouterLink className="text-primary hover:underline" to={p.to('media', detail.versions![0]._id)}>Open the current file</RouterLink> or see </> : <>{versions - 1} earlier version{versions === 2 ? '' : 's'}: see </>}
                <button type="button" className="text-primary hover:underline" onClick={() => setTab('versions')}>Versions</button>.
              </span>
            </p>
          )}
        </div>
        <aside className={cn('min-w-0 border-t lg:border-t-0 lg:border-l', dialog && 'lg:overflow-y-auto')}>
          <Tabs value={tab} onValueChange={setTab} className="gap-0">
            <div className={cn('sticky top-0 z-10 border-b bg-(--asset-panel)/95 px-3 py-2 backdrop-blur-sm sm:px-4', dialog && 'lg:static')}>
              <TabsList variant="segmented" className={cn('w-full', (plugin.triggers.length > 0 || versions > 1) && 'justify-start overflow-x-auto [scrollbar-width:none]')}>
                <TabsTrigger value="details">Details</TabsTrigger>
                <TabsTrigger value="usage">Usage{detail.usage.count ? <Badge variant="secondary" className="ml-1 h-4 min-w-4 px-1 text-[10px] tabular-nums">{detail.usage.count}</Badge> : null}</TabsTrigger>
                <TabsTrigger value="urls">URLs</TabsTrigger>
                {versions > 1 && <TabsTrigger value="versions" data-testid="asset-versions-tab">Versions<Badge variant="secondary" className="ml-1 h-4 min-w-4 px-1 text-[10px] tabular-nums">{versions}</Badge></TabsTrigger>}
                {detail.history && <TabsTrigger value="history">History</TabsTrigger>}
                {plugin.triggers}
              </TabsList>
            </div>
            <div className="p-3 sm:p-4">
              <TabsContent value="details" className="space-y-6">
                {onUse && <Button className="w-full" onClick={() => onUse(detail)}><Check />Use this file</Button>}
                <AssetMetadataForm asset={a} readOnly={!canWrite} />
                {kind === 'image' && a.extension !== 'svg' && <DefaultHotspot asset={a} readOnly={!canWrite} />}
                <section className="space-y-3 border-t pt-4"><h3 className="text-sm font-medium">File</h3><AssetFacts detail={detail} />
                  {kind === 'image' && <AssetOptimization detail={detail} onReplaced={(nid) => onGone?.(nid)} />}</section>
                {detail.similar && <SimilarAssets id={a._id} similar={detail.similar} onNavigate={onClose} />}
              </TabsContent>
              <TabsContent value="usage" className="space-y-3">
                <p className="text-sm text-muted-foreground">{detail.usage.count ? `Used by ${detail.usage.count} document${detail.usage.count === 1 ? '' : 's'}.` : 'Not used by any document.'}</p>
                <UsageList docs={detail.usage.documents} onNavigate={onClose} />
                {canWrite && (
                  <div className="flex flex-wrap gap-2 pt-2">
                    <Button size="sm" variant="outline" onClick={() => setReplaceOpen(true)}><FileUp />Replace file</Button>
                    <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setDeleteOpen(true)}><Trash2 />Delete</Button>
                  </div>
                )}
              </TabsContent>
              <TabsContent value="urls"><AssetUrlsTab detail={detail} /></TabsContent>
              {versions > 1 && <TabsContent value="versions"><AssetVersions detail={detail} canWrite={canWrite} onRestored={(nid) => onGone?.(nid)} onNavigate={onClose} /></TabsContent>}
              {detail.history && (
                <TabsContent value="history">
                  <ol className="relative space-y-4 border-l pl-4" data-testid="asset-history">
                    {detail.history.map((h) => (
                      <li key={h.rev} className="relative">
                        <span className="absolute top-1.5 -left-[21px] size-2.5 rounded-full border-2 border-background bg-muted-foreground/60" />
                        <p className="text-sm font-medium">{HISTORY_LABEL[h.kind] ?? 'Edited'}</p>
                        <p className="text-xs text-muted-foreground"><TimeAgo date={h.createdAt} />{h.author ? ` · ${h.author.name}` : ''}{h.agent?.label ? ` · via ${h.agent.label}` : ''}</p>
                      </li>
                    ))}
                  </ol>
                </TabsContent>
              )}
              {plugin.contents}
            </div>
          </Tabs>
        </aside>
      </div>
      {canWrite && <>
        <ReplaceAssetDialog asset={a} usage={detail.usage.documents} open={replaceOpen} onOpenChange={setReplaceOpen} onReplaced={(nid) => onGone?.(nid)} />
        {editable && <ImageEditorDialog asset={a} usage={detail.usage.documents} open={editOpen} onOpenChange={setEditOpen} onSaved={(nid) => onGone?.(nid)} />}
        <DeleteAssetsDialog assets={[a]} usage={detail.usage.documents} versions={detail.replacedBy ? 0 : (detail.versions ?? []).filter((v) => !v.current && !v.deleted).length} open={deleteOpen} onOpenChange={setDeleteOpen} onDeleted={(ids) => { if (ids.includes(a._id)) onGone?.() }} />
      </>}
    </div>
  )
}

/** TES-230: the image's default focal point and crop, used by image fields that set neither. */
function DefaultHotspot({ asset, readOnly }: { asset: Detail['asset']; readOnly: boolean }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const [open, setOpen] = useState(false)
  const a = asset as Detail['asset'] & { hotspot?: Hotspot; crop?: CropT }
  const has = !!(a.hotspot || a.crop)
  const save = async (patch: { hotspot: Hotspot | null; crop: CropT | null }) => {
    try {
      await mediaApi(p.papi.base, p.ds).update(a._id, patch)
      toast.success(patch.hotspot ? 'Default focal point saved' : 'Default focal point removed')
      setOpen(false)
      invalidate() // OO: also the image fields showing this asset (their queries live under qk.assets)
    } catch (e) { toastError(e) }
  }
  const cropped = a.crop && a.crop.top + a.crop.bottom + a.crop.left + a.crop.right > 0
  return (
    <section className="space-y-2 border-t pt-4" aria-labelledby="asset-hotspot-title" data-testid="asset-hotspot">
      <div className="flex items-center justify-between gap-2">
        <h3 id="asset-hotspot-title" className="text-sm font-medium">Focal point & crop</h3>
        {!readOnly && <Button type="button" size="sm" variant="outline" onClick={() => setOpen(true)}><Crop />{has ? 'Edit' : 'Set'}</Button>}
      </div>
      <p className="text-xs text-muted-foreground" data-testid="asset-hotspot-summary">
        {a.hotspot ? `Focal point ${Math.round(a.hotspot.x * 100)}% × ${Math.round(a.hotspot.y * 100)}%` : 'Centre (no focal point)'}{cropped ? ' · cropped' : ''}.
        {' '}Used wherever this image appears without its own focal point.
      </p>
      {open && <HotspotDialog url={a.url} value={{ hotspot: a.hotspot, crop: a.crop }} onClose={() => setOpen(false)} title="Default focal point & crop"
        description="Documents that set no focal point of their own use these values when the image is cropped for different layouts."
        onSave={(v) => save({ hotspot: v.hotspot, crop: v.crop ?? null })} onClear={has ? () => save({ hotspot: null, crop: null }) : undefined} clearLabel="Remove default" />}
    </section>
  )
}

const HISTORY_LABEL: Record<string, string> = { upload: 'Uploaded', edit: 'Metadata edited', delete: 'Deleted', restore: 'Restored' }

function NavButton({ label, kbd, onClick, children }: { label: string; kbd: string; onClick?: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={label} disabled={!onClick} onClick={onClick}>{children}</Button></TooltipTrigger>
      <TooltipContent>{label} <Kbd className="ml-1">{kbd}</Kbd></TooltipContent>
    </Tooltip>
  )
}

function DetailSkeleton({ variant }: { variant: 'page' | 'dialog' }) {
  return (
    <div className={cn('flex flex-col', variant === 'dialog' ? 'h-full' : 'min-h-[60svh]')} aria-busy="true" aria-label="Loading asset">
      <div className="flex items-center gap-3 border-b px-4 py-3"><Skeleton className="size-8" /><div className="flex-1 space-y-1.5"><Skeleton className="h-4 w-48" /><Skeleton className="h-3 w-64" /></div></div>
      <div className="grid flex-1 gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_420px]">
        <Skeleton className="h-[40svh] lg:h-full" />
        <div className="space-y-4"><Skeleton className="h-9" /><Skeleton className="h-16" /><Skeleton className="h-9" /><Skeleton className="h-20" /><Skeleton className="h-40" /></div>
      </div>
    </div>
  )
}
