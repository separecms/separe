// TES-837: a media file's details, the page (/media/:assetId, opened from the library) and the quick look (a dialog
// from image fields and pickers, with "Open the full page"). Both draw the same sections (sections.tsx) and the same
// form (AssetMetadata.tsx, one Save) with the same AI layer (ai.tsx):
//   page:       header (Back, name, facts, ← n / m →, Edit, Download, ⋯) | the preview in a fixed area with the tab
//               sections under it (File, Usage, URLs and sizes, Versions, History, Similar, plugins) | a side column
//               with the editable groups as cards (Alt text, Title…, Credit and licence, Focal point, plugins), the ✨
//               AI menu on top and Save at the bottom.
//   quick look: the preview | one column of tabs: Details (the side cards) and the tab sections.
// ←/→ move between files where there is a list; on the page Esc goes back to the library.
import { useEffect, useState, type ReactNode } from 'react'
import { Link as RouterLink } from 'react-router'
import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Download, ExternalLink, FileArchive, FileUp, History, Link2, Maximize2, MoreHorizontal, Search, SquarePen, Trash2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, ErrorState, Kbd, copy } from '@/components/app/common'
import { useAssetDetail, type AssetDetail as Detail } from './api'
import { AssetPreview } from './AssetPreview'
import { AssetMetadataProvider, ChangedElsewhereNote, MetadataSaveBar } from './AssetMetadata'
import { AssetAiMenu, AssetAiProvider } from './ai'
import { useAssetSections, type AssetSectionContext, type ResolvedSection } from './sections'
import { DeleteAssetsDialog, ReplaceAssetDialog } from './dialogs'
import { ImageEditorDialog, isEditableImage } from './ImageEditor' // TES-547
import { KIND_ICONS, KIND_LABELS, assetFacts, assetKind, assetName, isAnimatedAsset } from './shared'
import { openItemsExport } from '@/components/items/store' // TT
import { TimeAgo } from '@/components/app/TimeAgo'

export interface AssetNav { prev?: () => void; next?: () => void; position?: string }
export interface AssetDetailProps {
  id: string
  variant: 'page' | 'dialog'
  nav?: AssetNav
  /** The page: Back to the library (the link and Esc). */
  back?: { to: string; label: string; onBack: () => void }
  /** Pickers: a primary "Use this file" action (the quick look is read-only then). */
  onUse?: (detail: Detail) => void
  /** Called after delete (the asset is gone) or replace (the new id). */
  onGone?: (newId?: string) => void
  /** The quick look: link to the full page. */
  fullPageHref?: string
  onClose?: () => void
}

const editable = (el: EventTarget | null) => el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.getAttribute('role') === 'slider')
/** A dialog or a menu is open over the page: its own keys win. */
const layerOpen = () => !!document.querySelector('[role=dialog][data-state=open], [role=alertdialog][data-state=open], [role=menu][data-state=open]')

export function AssetDetailView({ id, variant, nav, back, onUse, onGone, fullPageHref, onClose }: AssetDetailProps) {
  const q = useAssetDetail(id)
  useEffect(() => {
    if (!nav && !back) return
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || editable(e.target)) return
      if (variant === 'page' && layerOpen()) return
      if (e.key === 'ArrowLeft' && nav?.prev) { e.preventDefault(); nav.prev() }
      if (e.key === 'ArrowRight' && nav?.next) { e.preventDefault(); nav.next() }
      if (e.key === 'Escape' && back) { e.preventDefault(); back.onBack() }
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [nav, back, variant])
  if (q.isLoading) return <DetailSkeleton variant={variant} />
  if (q.error) {
    const missing = (q.error as { status?: number }).status === 404
    return (
      <div className="flex h-full flex-col" data-testid="asset-detail-error">
        {back && <div className="border-b px-3 py-2"><BackLink back={back} /></div>}
        {missing
          ? <EmptyState icon={Search} title="File not found" className="py-16" action={back && <Button variant="outline" asChild><RouterLink to={back.to}>{back.label}</RouterLink></Button>}>It may have been deleted or replaced by a new file.</EmptyState>
          : <ErrorState error={q.error} onRetry={() => q.refetch()} className="py-16" />}
      </div>
    )
  }
  // OO: keyed by asset only. A new revision (a save here, or a live change from elsewhere) updates the open detail in
  // place, so the tab, open dialogs and unsaved edits survive (the form follows or keeps them).
  return <Loaded key={q.data!.asset._id} detail={q.data!} variant={variant} nav={nav} back={back} onUse={onUse} onGone={onGone} fullPageHref={fullPageHref} onClose={onClose} />
}

function Loaded({ detail, variant, nav, back, onUse, onGone, fullPageHref, onClose }: Omit<AssetDetailProps, 'id'> & { detail: Detail }) {
  const p = useProject()
  const a = detail.asset
  const kind = assetKind(a)
  const canWrite = p.can('assets:write') && !onUse
  const page = variant === 'page'
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false) // TES-547
  const [tab, setTab] = useState(page ? 'file' : 'details')
  const ctx: AssetSectionContext = {
    detail, asset: a, kind, variant, canWrite,
    replace: () => setReplaceOpen(true), remove: () => setDeleteOpen(true), gone: (nid) => onGone?.(nid), navigate: page ? undefined : onClose,
    show: (sid) => setTab(sections.tabs.some((s) => s.key === sid) ? sid : page ? tab : 'details'),
  }
  const sections = useAssetSections(ctx)
  // A tab that went away (a plugin turned off, the last other version deleted) falls back to the first.
  const tabs = sections.tabs
  const current = tab === 'details' && !page ? tab : tabs.some((s) => s.key === tab) ? tab : (page ? tabs[0]?.key : 'details') ?? 'file'
  const versions = detail.versions?.length ?? 0
  const header = <DetailHeader detail={detail} page={page} nav={nav} back={back} canWrite={canWrite} onUse={onUse} fullPageHref={fullPageHref} onClose={onClose}
    onEdit={() => setEditOpen(true)} onReplace={() => setReplaceOpen(true)} onDelete={() => setDeleteOpen(true)} />
  const preview = (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <AssetPreview asset={a} className="min-h-0 flex-1" />
      {versions > 1 && (
        <p className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" data-testid="asset-versions-note"><History className="size-3.5 shrink-0" />
          <span>
            {detail.replacedBy ? <>An earlier version. <RouterLink className="text-primary hover:underline" to={p.to('media', detail.versions![0]._id)} onClick={onClose}>Open the current file</RouterLink> or see </> : <>{versions - 1} earlier version{versions === 2 ? '' : 's'}: see </>}
            <button type="button" className="text-primary hover:underline" onClick={() => setTab('versions')}>Versions</button>.
          </span>
        </p>
      )}
    </div>
  )
  const side = (
    <>
      <ChangedElsewhereNote />
      {sections.side.map((s) => <SideSection key={s.key} s={s} />)}
    </>
  )
  const tabList = (extra?: ReactNode) => (
    <TabsList variant="line" className="h-10 w-full shrink-0 justify-start overflow-x-auto px-3 [scrollbar-width:none]" aria-label="File sections">
      {extra}
      {tabs.map((s) => {
        const Icon = s.icon
        return (
          <TabsTrigger key={s.key} value={s.key} className="flex-none gap-1.5" data-testid={s.tabTestId}>
            {Icon && <Icon className="hidden size-3.5 sm:block" />}{s.title}
            {s.badge != null && s.badge !== false && <Badge variant="secondary" className="h-4 min-w-4 px-1 text-[10px] tabular-nums">{s.badge}</Badge>}
          </TabsTrigger>
        )
      })}
    </TabsList>
  )
  const tabContents = tabs.map((s) => (
    <TabsContent key={s.key} value={s.key} className="@container p-4" data-testid={s.testId}>{s.content}</TabsContent>
  ))
  return (
    <AssetMetadataProvider asset={a} readOnly={!canWrite}>
      <AssetAiProvider kind={kind} canWrite={canWrite}>
        <div className="flex h-full min-h-0 flex-col" data-testid="asset-detail" data-variant={variant}>
          {header}
          {page ? (
            // The page: a fixed preview with the tab sections under it, the side column beside it; each part scrolls on its own.
            // Narrower than lg the parts stack and the page scrolls as one (no min-h-0 there, or they would overlap).
            <div className="grid min-h-0 flex-1 overflow-y-auto lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] lg:overflow-hidden">
              <Tabs value={current} onValueChange={setTab} className="flex min-w-0 flex-col gap-0 lg:min-h-0">
                <div className="h-[50svh] shrink-0 p-3 lg:h-[clamp(16rem,52%,40rem)] lg:p-4">{preview}</div>
                <div className="flex min-h-0 flex-1 flex-col border-t">
                  {tabList()}
                  <div className="min-h-0 flex-1 overflow-y-auto">{tabContents}</div>
                </div>
              </Tabs>
              <aside className="flex min-w-0 flex-col border-t lg:min-h-0 lg:border-t-0 lg:border-l" aria-label="File details" data-testid="asset-side">
                <div className="flex h-10 shrink-0 items-center gap-2 border-b px-4">
                  <h2 className="flex-1 text-sm font-semibold">Details</h2>
                  <AssetAiMenu />
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto">{side}</div>
                <MetadataSaveBar className="mx-0 shrink-0 px-4 py-2.5" />
              </aside>
            </div>
          ) : (
            // The quick look: the preview | Details (the side cards) and the tab sections in one column.
            <div className="grid min-h-0 flex-1 overflow-y-auto lg:grid-cols-[minmax(0,1fr)_420px] lg:overflow-hidden">
              <div className="h-[45svh] min-w-0 p-3 lg:h-auto lg:p-4">{preview}</div>
              <Tabs value={current} onValueChange={setTab} className="flex min-w-0 flex-col gap-0 border-t lg:min-h-0 lg:border-t-0 lg:border-l">
                <div className="flex shrink-0 items-center border-b pr-2">
                  <div className="min-w-0 flex-1">{tabList(<TabsTrigger value="details" className="flex-none" data-testid="asset-tab-details">Details</TabsTrigger>)}</div>
                  <AssetAiMenu />
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto">
                  {/* Kept mounted on other tabs, like a folded side card: a plugin section keeps its unsaved changes. */}
                  <TabsContent value="details" forceMount hidden={current !== 'details'} data-testid="asset-side">{side}</TabsContent>
                  {tabContents}
                </div>
                {current === 'details' && <MetadataSaveBar className="mx-0 shrink-0 px-4 py-2.5" />}
              </Tabs>
            </div>
          )}
        </div>
        {canWrite && <>
          <ReplaceAssetDialog asset={a} usage={detail.usage.documents} open={replaceOpen} onOpenChange={setReplaceOpen} onReplaced={(nid) => onGone?.(nid)} />
          {isEditableImage(a) && !detail.replacedBy && <ImageEditorDialog asset={a} usage={detail.usage.documents} open={editOpen} onOpenChange={setEditOpen} onSaved={(nid) => onGone?.(nid)} />}
          <DeleteAssetsDialog assets={[a]} usage={detail.usage.documents} versions={detail.replacedBy ? 0 : (detail.versions ?? []).filter((v) => !v.current && !v.deleted).length} open={deleteOpen} onOpenChange={setDeleteOpen} onDeleted={(ids) => { if (ids.includes(a._id)) onGone?.() }} />
        </>}
      </AssetAiProvider>
    </AssetMetadataProvider>
  )
}

/** A card of the side column: a heading that folds it, then its content. */
function SideSection({ s }: { s: ResolvedSection }) {
  const [open, setOpen] = useState(!s.folded)
  const Icon = s.icon
  const id = `asset-section-${s.key.replace(/[^a-z0-9-]/gi, '-')}`
  return (
    <Collapsible open={open} onOpenChange={setOpen} asChild>
      <section className="border-b" aria-labelledby={id} data-testid={s.testId}>
        <h3 className="m-0">
          <CollapsibleTrigger asChild>
            <button type="button" id={id} className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm font-medium outline-none hover:bg-accent/40 focus-visible:bg-accent/60">
              {Icon && <Icon className="size-4 shrink-0 text-muted-foreground" />}
              <span className="min-w-0 flex-1 truncate">{s.title}</span>
              {s.badge != null && s.badge !== false && <Badge variant="secondary" className="h-4 min-w-4 px-1 text-[10px] tabular-nums">{s.badge}</Badge>}
              <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', !open && '-rotate-90')} />
            </button>
          </CollapsibleTrigger>
        </h3>
        {/* Mounted while folded (hidden), so a section's unsaved changes survive folding it. With forceMount Radix never
            sets `hidden` itself. */}
        <CollapsibleContent forceMount hidden={!open} className="@container px-4 pt-1 pb-4">{s.content}</CollapsibleContent>
      </section>
    </Collapsible>
  )
}

function BackLink({ back }: { back: NonNullable<AssetDetailProps['back']> }) {
  return (
    <Tooltip><TooltipTrigger asChild>
      <Button size="sm" variant="ghost" asChild className="-ml-1 shrink-0 px-2" data-testid="asset-back">
        <RouterLink to={back.to} onClick={(e) => { e.preventDefault(); back.onBack() }}><ArrowLeft />{back.label}</RouterLink>
      </Button>
    </TooltipTrigger><TooltipContent>{back.label} <Kbd className="ml-1">Esc</Kbd></TooltipContent></Tooltip>
  )
}

function DetailHeader({ detail, page, nav, back, canWrite, onUse, fullPageHref, onClose, onEdit, onReplace, onDelete }: {
  detail: Detail; page: boolean; nav?: AssetNav; back?: AssetDetailProps['back']; canWrite: boolean; onUse?: (d: Detail) => void; fullPageHref?: string; onClose?: () => void
  onEdit: () => void; onReplace: () => void; onDelete: () => void
}) {
  const a = detail.asset
  const kind = assetKind(a)
  const KindIcon = KIND_ICONS[kind]
  // TES-547: only the file in use is edited (an edit is a replace); still raster images only.
  const canEdit = canWrite && !detail.replacedBy && isEditableImage(a)
  // Animated images are not edited (the editor would keep one frame): the button stays, disabled, with the reason.
  const animatedRefusal = canWrite && !detail.replacedBy && isAnimatedAsset(a)
    ? 'Animated images cannot be edited here: the editor works on one frame and would drop the animation. Edit the frames in an image tool, then use Replace file.' : null
  return (
    <header className={cn('flex min-h-14 shrink-0 items-center gap-2 border-b px-3 py-2 sm:px-4', !page && 'pr-12 sm:pr-14')}>
      {back && <><BackLink back={back} /><span className="h-6 w-px shrink-0 bg-border" aria-hidden /></>}
      <span className="hidden size-8 shrink-0 items-center justify-center rounded-md border bg-muted/40 sm:flex"><KindIcon className="size-4 text-muted-foreground" /></span>
      <div className="min-w-0 flex-1">
        {page ? <h1 className="truncate text-base font-semibold" data-testid="asset-detail-title">{assetName(a)}</h1> : <h2 className="truncate text-sm font-semibold sm:text-base" data-testid="asset-detail-title">{assetName(a)}</h2>}
        <p className="truncate text-xs text-muted-foreground">{KIND_LABELS[kind]} · {assetFacts(a)} · <TimeAgo date={a._createdAt} /></p>
      </div>
      {nav && (nav.prev || nav.next) && (
        <div className="flex items-center gap-0.5" data-testid="asset-nav">
          <NavButton label="Previous file" kbd="←" onClick={nav.prev}><ChevronLeft /></NavButton>
          {nav.position && <span className="hidden min-w-14 text-center text-xs text-muted-foreground tabular-nums sm:inline" data-testid="asset-nav-position">{nav.position}</span>}
          <NavButton label="Next file" kbd="→" onClick={nav.next}><ChevronRight /></NavButton>
        </div>
      )}
      {fullPageHref && <Button size="sm" variant="outline" asChild className="hidden sm:inline-flex" data-testid="asset-open-page"><RouterLink to={fullPageHref} onClick={onClose}><Maximize2 />Open the full page</RouterLink></Button>}
      {canEdit && <Button size="sm" variant="outline" className="hidden sm:inline-flex" onClick={onEdit} data-testid="asset-edit-image"><SquarePen />Edit</Button>}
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
        <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="File actions"><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onSelect={() => copy(a.url, 'URL copied')}><Copy />Copy URL</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => copy(a._id, 'Asset id copied')}><Link2 />Copy asset id</DropdownMenuItem>
          <DropdownMenuItem asChild><a href={detail.urls.original} target="_blank" rel="noreferrer"><ExternalLink />Open original</a></DropdownMenuItem>
          <DropdownMenuItem asChild className="sm:hidden"><a href={detail.urls.download} download><Download />Download</a></DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openItemsExport([a._id], { label: `“${assetName(a)}”`, documents: false })}><FileArchive />Export…</DropdownMenuItem>
          {canWrite && <>
            <DropdownMenuSeparator />
            {canEdit && <DropdownMenuItem onSelect={onEdit} data-testid="asset-edit-image-menu"><SquarePen />Edit image…</DropdownMenuItem>}
            {animatedRefusal && (
              <DropdownMenuItem disabled className="flex-col items-start gap-0.5" data-testid="asset-edit-image-menu-disabled">
                <span className="flex items-center gap-2"><SquarePen />Edit image…</span>
                <span className="pl-6 text-xs text-muted-foreground">Not for animated images: they would lose their animation.</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={onReplace}><FileUp />Replace file…</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 />Delete…</DropdownMenuItem>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>
      {onUse && <Button size="sm" onClick={() => onUse(detail)} data-testid="asset-use"><Check />Use this file</Button>}
    </header>
  )
}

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
    <div className="flex h-full min-h-[60svh] flex-col" aria-busy="true" aria-label="Loading the file" data-testid="asset-detail-loading">
      <div className="flex min-h-14 items-center gap-3 border-b px-4 py-2"><Skeleton className="size-8" /><div className="flex-1 space-y-1.5"><Skeleton className="h-4 w-48" /><Skeleton className="h-3 w-64" /></div></div>
      <div className={cn('grid flex-1 gap-4 p-4', variant === 'page' ? 'lg:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)]' : 'lg:grid-cols-[minmax(0,1fr)_420px]')}>
        <div className="space-y-4"><Skeleton className="h-[40svh]" /><Skeleton className="h-9 w-80" /><Skeleton className="h-32" /></div>
        <div className="space-y-4"><Skeleton className="h-9" /><Skeleton className="h-20" /><Skeleton className="h-9" /><Skeleton className="h-28" /><Skeleton className="h-16" /></div>
      </div>
    </div>
  )
}
