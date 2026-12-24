// Shared media helpers: kind icons, tiles, MIME matching, uploader hook, tag input.
import { uploadNote } from './AssetOptimization' // QQ
import { useState, type DragEvent, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Archive, Check, Link2, Pause, Play, File as FileIcon, FileAudio, FileCode2, FileImage, FileSpreadsheet, FileText, FileVideo, ImageIcon, PenTool, Presentation, X, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { api, describeError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { studioAssetUrl, imageVariant } from '@/lib/schema'
import type { AssetDoc } from '@/lib/types'
import { kindOf, matchesAccept as matchesAcceptPure, formatDuration, KIND_LABELS, type AssetKind } from '@separecms/media-kinds'
import { ensureThumbnail } from './thumbs'
import { formatBytes as formatLimit } from '@separecms/fields' // field limits in the server's own wording
import type { LibraryAsset, SimilarAsset, Visibility } from './api'
import { PrivateLock, privateReason } from './visibility' // TES-982
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatBytes } from '@/lib/format'

export { KIND_LABELS, formatDuration, kindOf }
/** A kind as a group of files: the Kind filter, the Storage overview. */
export const KIND_PLURAL: Record<AssetKind, string> = { image: 'Images', vector: 'Vectors', pdf: 'PDFs', document: 'Documents', video: 'Video', audio: 'Audio', archive: 'Archives', other: 'Other' }
export const isImage = (a: AssetDoc) => a._type === 'separe.imageAsset'
export const assetKind = (a: Pick<AssetDoc, 'mimeType'> & { kind?: AssetKind }) => a.kind ?? kindOf(a.mimeType)
export const assetName = (a: AssetDoc) => a.title || a.originalFilename || a._id
/**
 * Thumbnail URL of an image asset. An animated image is served as
 * uploaded whatever the parameters; `still` asks for its first frame instead (`fm=png`, the one transform it takes).
 */
export const tileThumb = (url: string, size = 300, still = false) => imageVariant(url, `w=${size}&h=${size}&fit=crop&${still ? 'fm=png' : 'auto=format'}`)
/** A large rendition for the preview; `still` gives an animation's first frame (otherwise it is the uploaded animation). */
export const previewUrl = (a: AssetDoc, width: number, still = false) => {
  const u = studioAssetUrl(a.url)
  if (a.extension === 'svg') return u
  // The still of an animation at most at its own width: the playing animation is the uploaded file, never enlarged.
  const own = (a as LibraryAsset).metadata?.dimensions?.width
  return imageVariant(u, still ? `w=${own ? Math.min(width, own) : width}&fm=png` : `w=${width}&auto=format&fit=max`) // fit=max: a small image is never enlarged
}

/** An animated image (GIF, animated WebP): more than one frame. */
export const isAnimatedAsset = (a: LibraryAsset | AssetDoc) => a._type === 'separe.imageAsset' && Number((a as LibraryAsset).metadata?.frames ?? 1) > 1
/** "GIF" for GIFs, "Animated" for other animations (WebP). */
export const animationLabel = (a: LibraryAsset | AssetDoc) => (a.extension === 'gif' ? 'GIF' : 'Animated')
/** "8 frames · 1.4 s" (the duration when the metadata has it). */
export function animationFacts(a: LibraryAsset | AssetDoc): string {
  const m = (a as LibraryAsset).metadata
  const d = m?.animationDuration
  return [`${m?.frames ?? 0} frames`, d ? `${d.toLocaleString('en', { maximumFractionDigits: 2 })} s` : ''].filter(Boolean).join(' · ')
}

export function matchesAccept(a: AssetDoc, accept?: string) { return matchesAcceptPure(a, accept) }
/** A field's `accept` in words: "image/*,application/pdf,.docx" reads "images, PDF, DOCX". */
export function acceptInWords(accept: string): string {
  const group: Record<string, string> = { image: 'images', video: 'videos', audio: 'audio files', text: 'text files', font: 'fonts' }
  return [...new Set(accept.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).map((x) => {
    if (x === '*' || x === '*/*') return 'any file'
    const [kind, sub = ''] = x.split('/')
    if (sub === '*') return group[kind] ?? `${kind} files`
    return (sub || x).replace(/^\./, '').replace(/^x-|\+.*$/g, '').split('.').pop()!.toUpperCase()
  }))].join(', ')
}

const DOC_ICONS: [RegExp, LucideIcon][] = [
  [/spreadsheet|excel|csv/, FileSpreadsheet], [/presentation|powerpoint/, Presentation], [/json|xml|markdown/, FileCode2],
]
export const KIND_ICONS: Record<AssetKind, LucideIcon> = { image: FileImage, vector: PenTool, pdf: FileText, document: FileText, video: FileVideo, audio: FileAudio, archive: Archive, other: FileIcon }
export function fileIcon(mime?: string): LucideIcon {
  const kind = kindOf(mime)
  if (kind === 'document') return DOC_ICONS.find(([re]) => re.test(mime ?? ''))?.[1] ?? FileText
  return KIND_ICONS[kind]
}

/** A one-line summary: "1200 × 800 · 1.2 MB", "12 pages · 2.1 MB", "3:12 · 4.5 MB". */
export function assetFacts(a: LibraryAsset | AssetDoc): string {
  const m = (a as LibraryAsset).metadata
  const parts: string[] = []
  if (m?.pages) parts.push(`${m.pages} ${m.pages === 1 ? 'page' : 'pages'}`)
  else if (m?.duration) parts.push(formatDuration(m.duration))
  if (m?.dimensions && !m.pages) parts.push(`${m.dimensions.width} × ${m.dimensions.height}`)
  if (isAnimatedAsset(a)) parts.push(`${m!.frames} frames`)
  parts.push(formatBytes(a.size))
  return parts.join(' · ')
}

/** The visual of an asset at tile size: image, SVG, PDF/video thumbnail, or a kind icon. An animation shows its first frame unless `play`. */
export function AssetVisual({ asset, size = 300, className, iconClassName, play = false }: { asset: LibraryAsset | AssetDoc; size?: number; className?: string; iconClassName?: string; play?: boolean }) {
  const kind = assetKind(asset)
  const thumb = (asset as LibraryAsset).metadata?.thumbnail?.url
  const Icon = fileIcon(asset.mimeType)
  if (isImage(asset) && asset.url) {
    const animated = isAnimatedAsset(asset)
    return <img src={tileThumb(asset.url, size, animated && !play)} alt={asset.altText ?? ''} loading="lazy" decoding="async" data-playing={animated ? String(play) : undefined}
      className={cn('size-full object-cover', kind === 'vector' && 'object-contain p-3', className)} />
  }
  if (thumb) return <img src={thumb} alt="" loading="lazy" decoding="async" className={cn('size-full object-cover', kind === 'pdf' && 'object-contain object-top', className)} />
  return <span className={cn('flex flex-col items-center gap-1.5 text-muted-foreground', iconClassName)}><Icon className="size-7" /><span className="font-mono text-[11px] uppercase">{asset.extension}</span></span>
}

export const checker = 'bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:14px_14px]'

/** TES-983: a list sorted by requests says them where the size stands. */
export const requestsText = (n: number) => (n ? `${n.toLocaleString('en')} ${n === 1 ? 'request' : 'requests'}` : 'No requests')

export interface AssetTileProps {
  asset: LibraryAsset | AssetDoc
  selected?: boolean
  onClick: (e: MouseEvent) => void
  /** Multi-select: shows a checkbox (always when `selecting`, on hover otherwise). */
  checked?: boolean
  onCheck?: (e: MouseEvent) => void
  selecting?: boolean
  badge?: ReactNode
  /**
   * How many documents use the file: a badge at the top right when some do. TES-802: it shows only
   * while the pointer is on the tile or the focus is in it (and always on touch screens).
   */
  usage?: number
  /** Controls over the tile (outside the main button, so they are not nested interactive content). */
  overlay?: ReactNode
  tabIndex?: number
  onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void
  dataIndex?: number
  /** TES-546: drag the file (or the selection) onto a folder. */
  onDragStart?: (e: DragEvent) => void
}

/**
 * The "GIF" / "Animated" badge of an animated tile: the frame count and duration in its tooltip, and a toggle that keeps
 * the animation playing (a tap on touch screens, where there is no hover). Placed over the tile's image, outside its button.
 */
function AnimationBadge({ asset, playing, onToggle }: { asset: LibraryAsset | AssetDoc; playing: boolean; onToggle: () => void }) {
  const facts = animationFacts(asset)
  return (
    <span className="pointer-events-none absolute inset-x-[7px] top-[7px] aspect-square">
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" tabIndex={-1} aria-pressed={playing} aria-label={`${playing ? 'Pause' : 'Play'} the animation of ${assetName(asset)} (${facts})`} data-testid="asset-animated-badge"
            onClick={(e) => { e.stopPropagation(); onToggle() }}
            className="pointer-events-auto absolute bottom-1.5 left-1.5 flex h-6 items-center gap-1 rounded-md bg-black/65 px-1.5 text-[10px] font-semibold tracking-wide text-white uppercase shadow-sm outline-none hover:bg-black/80 focus-visible:ring-3 focus-visible:ring-ring/50">
            {playing ? <Pause className="size-3 fill-current" aria-hidden /> : <Play className="size-3 fill-current" aria-hidden />}{animationLabel(asset)}
          </button>
        </TooltipTrigger>
        <TooltipContent>{facts}</TooltipContent>
      </Tooltip>
    </span>
  )
}

export function AssetTile({ asset, selected, onClick, checked, onCheck, selecting, badge, usage, overlay, tabIndex, onKeyDown, dataIndex, onDragStart }: AssetTileProps) {
  const kind = assetKind(asset)
  const m = (asset as LibraryAsset).metadata
  const KindIcon = KIND_ICONS[kind]
  // An animation shows its first frame; hovering with a mouse, keyboard focus or the badge (a tap on touch screens) plays
  // it. The badge's choice (play or pause) wins until the mouse leaves.
  const animated = isAnimatedAsset(asset)
  const [hover, setHover] = useState(false)
  const [focused, setFocused] = useState(false)
  const [pinned, setPinned] = useState<boolean | null>(null)
  const playing = animated && (pinned ?? (hover || focused))
  const watch = animated ? {
    onPointerEnter: (e: PointerEvent) => { if (e.pointerType === 'mouse') setHover(true) },
    onPointerLeave: (e: PointerEvent) => { if (e.pointerType === 'mouse') { setHover(false); setPinned(null) } },
    onFocus: (e: FocusEvent) => { if ((e.target as HTMLElement).matches(':focus-visible')) setFocused(true) },
    onBlur: (e: FocusEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false) },
  } : {}
  return (
    <div className="group/tile relative min-w-0" data-asset-id={asset._id} draggable={onDragStart ? true : undefined} onDragStart={onDragStart} {...watch}>
      <button type="button" onClick={onClick} onMouseDown={(e) => { if (e.shiftKey) e.preventDefault() /* no text selection on shift-click */ }} title={asset.originalFilename} aria-pressed={selected} tabIndex={tabIndex} onKeyDown={onKeyDown} data-index={dataIndex}
        aria-label={`${assetName(asset)}, ${KIND_LABELS[kind]}, ${assetFacts(asset)}${(asset as LibraryAsset).visibility === 'private' ? `, ${privateReason(asset)}` : ''}`}
        className={cn('flex w-full min-w-0 flex-col rounded-xl border bg-card p-1.5 text-left shadow-xs transition-colors outline-none hover:border-foreground/25 focus-visible:ring-3 focus-visible:ring-ring/50',
          (selected || checked) && 'border-primary/60 ring-2 ring-primary/30')}>
        <span className={cn('relative flex aspect-square items-center justify-center overflow-hidden rounded-lg', checker)}>
          <AssetVisual asset={asset} play={playing} className="transition-transform duration-200 group-hover/tile:scale-[1.02] motion-reduce:transition-none" />
          <span className="absolute right-1.5 bottom-1.5 flex flex-col items-end gap-1">
            {/* TES-982: always visible, not only under the pointer; above the pages, so it never meets the kind on the left. */}
            <PrivateLock of={asset} className="h-6 rounded-md bg-background/90 px-1.5 text-foreground shadow-sm backdrop-blur-sm" />
            {(m?.duration || m?.pages) && (
              <span className="rounded-md bg-black/65 px-1.5 py-0.5 text-[11px] font-medium text-white tabular-nums">
                {m?.pages ? `${m.pages} p.` : formatDuration(m?.duration)}
              </span>
            )}
          </span>
          {kind !== 'image' && (isImage(asset) || m?.thumbnail) && (
            <span className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-md bg-background/85 px-1.5 py-0.5 text-[10px] font-medium uppercase backdrop-blur-sm"><KindIcon className="size-3" />{asset.extension}</span>
          )}
          {!!usage && (
            <span data-testid="asset-usage" title={`Used in ${usage} ${usage === 1 ? 'document' : 'documents'}`}
              className={cn('absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-md bg-background/85 px-1.5 py-0.5 text-[10px] font-medium tabular-nums backdrop-blur-sm',
                'opacity-0 transition-opacity group-focus-within/tile:opacity-100 group-hover/tile:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100')}>
              <Link2 className="size-3" aria-hidden />{usage}<span className="sr-only">{usage === 1 ? ' document uses this file' : ' documents use this file'}</span>
            </span>
          )}
          {badge}
        </span>
        <span className="mt-2 truncate px-1 text-[13px] font-medium">{assetName(asset)}</span>
        <span className="truncate px-1 pb-0.5 text-xs text-muted-foreground">{(asset as LibraryAsset).requests === undefined ? assetFacts(asset) : requestsText((asset as LibraryAsset).requests!)}</span>
      </button>
      {animated && <AnimationBadge asset={asset} playing={playing} onToggle={() => setPinned(!playing)} />}
      {overlay}
      {onCheck && (
        <button type="button" role="checkbox" aria-checked={!!checked} aria-label={`Select ${assetName(asset)}`} onClick={onCheck} tabIndex={-1}
          className={cn('absolute top-3 left-3 flex size-6 items-center justify-center rounded-md border-2 shadow-sm transition-opacity',
            checked ? 'border-primary bg-primary text-primary-foreground' : 'border-white/90 bg-black/25 text-transparent backdrop-blur-sm hover:bg-black/40',
            selecting || checked ? 'opacity-100' : 'opacity-0 group-hover/tile:opacity-100 focus-visible:opacity-100')}>
          <Check className="size-3.5" strokeWidth={3} />
        </button>
      )}
    </div>
  )
}

// TES-233: a field's options.maxSize, checked before uploading or picking.
/** The message for a file or asset over a field's size limit (null when it fits). */
export function tooLarge(size: number | undefined, maxSize: number | undefined): string | null {
  return maxSize && typeof size === 'number' && size > maxSize ? `The file is ${formatLimit(size)}; this field accepts at most ${formatLimit(maxSize)}.` : null
}

/** Refuses a file over the limit with a toast before any upload starts. */
export function precheck(file: File, maxSize: number | undefined): boolean {
  const msg = tooLarge(file.size, maxSize)
  if (msg) toast.error(`${file.name} is too large`, { description: msg })
  return !msg
}

/**
 * TES-548: the upload warning for an image that looks like one already in the library (the upload is stored either
 * way). `onReview` adds a Review action (the library opens the new file's detail, which lists the look-alikes).
 */
export function similarWarning(name: string, similar: SimilarAsset[] | undefined, onReview?: () => void): boolean {
  if (!similar?.length) return false
  const named = similar.slice(0, 2).map((s) => `${s.title || s.filename || 'an image'} (${s.similarity} % alike)`).join(', ')
  toast.warning(`${name} looks like ${similar.length === 1 ? 'an image' : `${similar.length} images`} in the library`, {
    description: `Uploaded anyway. Similar: ${named}${similar.length > 2 ? ` and ${similar.length - 2} more` : ''}.`,
    duration: 10_000,
    ...(onReview ? { action: { label: 'Review', onClick: onReview } } : {}),
  })
  return true
}

/** Uploads files one by one (images vs files endpoint chosen by MIME), makes PDF/video previews, refreshes the library. */
export function useUploader(onUploaded?: (doc: AssetDoc) => void, opts: { accept?: string; maxSize?: number; /** TES-546: a folder id to upload into */ folder?: string; /** TES-548 */ onReview?: (doc: AssetDoc) => void; /** TES-722: a private file (an upload into a private document) */ private?: boolean } = {}) {
  const p = useProject()
  const qc = useQueryClient()
  const [pending, setPending] = useState(0)
  /** TES-982: `visibility` for this upload only; left out, the folder and the project's setting decide. */
  const upload = async (files: FileList | File[] | null | undefined, how: { visibility?: Visibility } = {}) => {
    const list = [...(files ?? [])].filter((f) => precheck(f, opts.maxSize)) // TES-233
    if (!list.length) return
    setPending((n) => n + list.length)
    for (const file of list) {
      try {
        const k = file.type.startsWith('image/') ? 'images' : 'files'
        const r = await api<{ document: AssetDoc; deduplicated: boolean; similar?: SimilarAsset[]; visibility?: Visibility }>(`${p.papi.base}/assets/${k}/${p.ds}`, {
          method: 'POST', raw: true, body: file, headers: { 'content-type': file.type || 'application/octet-stream' }, query: { filename: file.name, accept: opts.accept || undefined, maxSize: opts.maxSize || undefined, folder: opts.folder || undefined, private: opts.private ? 1 : undefined, visibility: how.visibility },
        })
        // TES-548: a look-alike is a warning (the file is stored); otherwise the usual note. QQ: "Resized from …"
        // TES-982: an upload changes no file's state: the same bytes were here already, as a public file.
        if (how.visibility === 'private' && r.visibility === 'public') {
          toast.warning(`${file.name} was already in the library, and it is public`, { description: 'Open the file to make it private.', duration: 10_000 })
        } else if (!similarWarning(file.name, r.similar, opts.onReview ? () => opts.onReview!(r.document) : undefined)) {
          toast.success(r.deduplicated ? `${file.name} is already in the library` : `Uploaded ${file.name}${r.visibility === 'private' && !opts.private ? ' as a private file' : ''}`, { description: uploadNote(r.document) })
        }
        onUploaded?.(r.document)
        if (!r.deduplicated) ensureThumbnail(p.papi.base, p.ds, r.document as LibraryAsset).then((a) => { if (a) qc.invalidateQueries({ queryKey: qk.assets(p.pid, p.ds) }) })
      } catch (e) {
        const d = describeError(e)
        toast.error(`Upload failed: ${file.name}`, { description: [d.title, d.description].filter(Boolean).join(' — ') })
      } finally {
        setPending((n) => n - 1)
      }
    }
    qc.invalidateQueries({ queryKey: qk.assets(p.pid, p.ds) })
  }
  return { upload, pending }
}

export function TagInput({ value, onChange, disabled, id, suggestions = [] }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean; id?: string; suggestions?: string[] }) {
  const [text, setText] = useState('')
  const add = (raw: string) => {
    const next = [...value]
    for (const t of raw.split(',').map((s) => s.trim()).filter(Boolean)) if (!next.some((x) => x.toLowerCase() === t.toLowerCase())) next.push(t)
    onChange(next); setText('')
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); if (text.trim()) add(text) }
    else if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1))
  }
  const listId = id ? `${id}-suggestions` : undefined
  return (
    <div className={cn('flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border border-input bg-transparent px-2 py-1.5 shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30', disabled && 'opacity-60')}>
      {value.map((t) => (
        <span key={t} className="inline-flex h-6 items-center gap-0.5 rounded-md border border-border bg-muted pr-0.5 pl-2 text-xs font-medium text-foreground dark:border-white/15 dark:bg-white/10">
          {t}
          {!disabled && <button type="button" className="grid size-5 place-items-center rounded-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" aria-label={`Remove tag ${t}`} onClick={() => onChange(value.filter((x) => x !== t))}><X className="size-3" /></button>}
        </span>
      ))}
      {!disabled && <input id={id} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onBlur={() => text.trim() && add(text)} list={listId}
        placeholder={value.length ? '' : 'Add tags…'} aria-label="Add tag" className="h-6 min-w-24 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />}
      {listId && suggestions.length > 0 && <datalist id={listId}>{suggestions.filter((s) => !value.includes(s)).map((s) => <option key={s} value={s} />)}</datalist>}
    </div>
  )
}

export { ImageIcon }
