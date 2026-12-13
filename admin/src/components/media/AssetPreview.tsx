// WS-P: large previews by kind: zoomable images and SVGs (checkerboard for transparency), PDF thumbnail + inline
// viewer, video/audio players (poster from the current frame), text/CSV/JSON excerpts, and an icon card for the rest.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Download, Expand, FileWarning, Loader2, Maximize2, Minus, Pause, Play, Plus, Square, SquareDashed, Image as ImageIcon2, BookOpen } from 'lucide-react'
import { toast } from 'sonner'
import { TEXT_PREVIEW_MIMES } from '@separecms/media-kinds'
import { useProject } from '@/lib/project'
import { describeError } from '@/lib/api'
import { cn } from '@/lib/utils'
import { studioAssetUrl, withQuery } from '@/lib/schema'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { mediaApi, useInvalidateMedia, type LibraryAsset } from './api'
import { animationFacts, animationLabel, assetKind, checker, fileIcon, formatDuration, isAnimatedAsset, previewUrl } from './shared'
import { captureFrame, ensureThumbnail, needsThumbnail } from './thumbs'
import { AudioPlayer } from './AudioPlayer' // audio-field
import { formatBytes } from '@/lib/format'

export function AssetPreview({ asset, className }: { asset: LibraryAsset; className?: string }) {
  const kind = assetKind(asset)
  const p = useProject()
  const invalidate = useInvalidateMedia()
  // Backfill a missing PDF/video preview once (editors only; the server stores it for everyone).
  useEffect(() => {
    if (!p.can('assets:write') || !needsThumbnail(asset)) return
    ensureThumbnail(p.papi.base, p.ds, asset).then((a) => { if (a) invalidate() })
  }, [asset._id]) // eslint-disable-line react-hooks/exhaustive-deps
  const wrap = (node: ReactNode) => <div className={cn('relative flex min-h-0 flex-col', className)} data-testid="asset-preview" data-kind={kind}>{node}</div>
  if (kind === 'image' || kind === 'vector') return wrap(<ZoomableImage asset={asset} />)
  if (kind === 'pdf') return wrap(<PdfPreview asset={asset} />)
  if (kind === 'video') return wrap(<VideoPreview asset={asset} />)
  if (kind === 'audio') return wrap(<AudioPreview asset={asset} />)
  if (TEXT_PREVIEW_MIMES.has(asset.mimeType) && asset.size <= 512 * 1024) return wrap(<TextPreview asset={asset} />)
  return wrap(<IconCard asset={asset} />)
}

function Toolbar({ children }: { children: ReactNode }) {
  return <div className="absolute top-2 right-2 z-10 flex items-center gap-0.5 rounded-lg border bg-background/90 p-0.5 shadow-sm backdrop-blur-sm">{children}</div>
}
function ToolButton({ label, onClick, children, pressed }: { label: string; onClick: () => void; children: ReactNode; pressed?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild><Button type="button" size="icon-sm" variant={pressed ? 'secondary' : 'ghost'} aria-label={label} aria-pressed={pressed} onClick={onClick}>{children}</Button></TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

const ZOOMS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4]
const prefersReducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
function ZoomableImage({ asset }: { asset: LibraryAsset }) {
  const dims = asset.metadata?.dimensions
  const [zoom, setZoom] = useState<number | 'fit'>('fit')
  const [bg, setBg] = useState<'checker' | 'light' | 'dark'>('checker')
  const [loaded, setLoaded] = useState(false)
  const svg = asset.extension === 'svg'
  // An animation plays (paused from the start with prefers-reduced-motion); paused, it shows its first frame (fm=png).
  const animated = isAnimatedAsset(asset)
  const [playing, setPlaying] = useState(() => !prefersReducedMotion())
  const still = animated && !playing
  // Fit: a transformed rendition; zoomed: the original (SVGs scale losslessly anyway), or its first frame while paused.
  const src = zoom === 'fit' ? previewUrl(asset, 2000, still) : still ? withQuery(studioAssetUrl(asset.url), 'fm=png') : studioAssetUrl(asset.url)
  const step = (dir: 1 | -1) => {
    const cur = zoom === 'fit' ? 1 : zoom
    const next = dir > 0 ? ZOOMS.find((z) => z > cur + 1e-6) : [...ZOOMS].reverse().find((z) => z < cur - 1e-6)
    if (next) setZoom(next)
  }
  const bgClass = bg === 'checker' ? checker : bg === 'light' ? 'bg-white' : 'bg-neutral-900'
  return (
    <>
      <Toolbar>
        <ToolButton label="Zoom out" onClick={() => step(-1)}><Minus /></ToolButton>
        <span className="min-w-12 text-center text-xs tabular-nums text-muted-foreground" aria-live="polite">{zoom === 'fit' ? 'Fit' : `${Math.round(zoom * 100)}%`}</span>
        <ToolButton label="Zoom in" onClick={() => step(1)}><Plus /></ToolButton>
        <ToolButton label={zoom === 'fit' ? 'Actual size' : 'Fit to view'} onClick={() => setZoom(zoom === 'fit' ? 1 : 'fit')}>{zoom === 'fit' ? <Expand /> : <Maximize2 />}</ToolButton>
        <ToolButton label={`Background: ${bg}`} onClick={() => setBg(bg === 'checker' ? 'light' : bg === 'light' ? 'dark' : 'checker')}>{bg === 'checker' ? <SquareDashed /> : <Square className={bg === 'dark' ? 'fill-current' : ''} />}</ToolButton>
      </Toolbar>
      {animated && (
        <div className="absolute bottom-2 left-2 z-10 flex items-center gap-2 rounded-lg border bg-background/90 p-0.5 pr-2.5 shadow-sm backdrop-blur-sm" data-testid="asset-animation-controls">
          <Button type="button" size="sm" variant="ghost" className="h-7 gap-1.5 px-2" aria-pressed={playing} aria-label={playing ? 'Pause animation' : 'Play animation'} data-testid="asset-animation-toggle"
            onClick={() => setPlaying((v) => !v)}>
            {playing ? <Pause className="fill-current" /> : <Play className="fill-current" />}{playing ? 'Pause' : 'Play'}
          </Button>
          <span className="text-xs text-muted-foreground tabular-nums"><span className="font-medium text-foreground">{animationLabel(asset)}</span> · {animationFacts(asset)}</span>
        </div>
      )}
      <div className={cn('min-h-0 flex-1 overflow-auto rounded-lg', bgClass)} tabIndex={0} aria-label="Image preview, scroll to pan">
        {/* Fit: a definite height, so the image's max-h-full fits the box (not only 70svh) when the preview is short. */}
        <div className={cn('flex min-h-full min-w-full items-center justify-center p-4', zoom === 'fit' ? 'h-full' : 'w-max')}>
          {!loaded && <Loader2 className="absolute size-5 animate-spin text-muted-foreground" />}
          <img src={src} alt={asset.altText ?? ''} onLoad={() => setLoaded(true)} draggable={false} data-playing={animated ? String(playing) : undefined}
            className={cn('block transition-opacity', loaded ? 'opacity-100' : 'opacity-0', zoom === 'fit' && 'max-h-full max-w-full object-contain', svg && zoom === 'fit' && 'h-full w-full')}
            style={zoom === 'fit' ? { maxHeight: 'min(70svh, 100%)' } : dims ? { width: dims.width * zoom, height: dims.height * zoom, maxWidth: 'none' } : { transform: `scale(${zoom})` }} />
        </div>
      </div>
    </>
  )
}

function PdfPreview({ asset }: { asset: LibraryAsset }) {
  const [viewer, setViewer] = useState(false)
  const thumb = asset.metadata?.thumbnail?.url
  const pages = asset.metadata?.pages
  if (viewer) {
    return (
      <>
        <Toolbar><ToolButton label="Show first page" onClick={() => setViewer(false)}><ImageIcon2 /></ToolButton></Toolbar>
        {/* The browser's own PDF viewer; the PDF is served as application/pdf with nosniff, scripts in PDFs stay off. */}
        <iframe src={`${studioAssetUrl(asset.url)}#view=FitH`} title={`PDF: ${asset.originalFilename ?? asset._id}`} className="min-h-64 w-full flex-1 rounded-lg border bg-white" />
      </>
    )
  }
  return (
    <div className={cn('flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-hidden rounded-lg p-4', checker)}>
      {thumb
        ? <img src={thumb} alt={`First page of ${asset.originalFilename ?? 'the PDF'}`} className="min-h-0 max-h-[55svh] max-w-full shrink object-contain rounded-sm bg-white shadow-lg ring-1 ring-black/10" />
        : <IconCardBody asset={asset} />}
      <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
        {pages && <span className="rounded-md bg-background/90 px-2 py-1 text-xs font-medium tabular-nums">{pages} {pages === 1 ? 'page' : 'pages'}</span>}
        <Button size="sm" variant="outline" className="bg-background" onClick={() => setViewer(true)}><BookOpen />Open viewer</Button>
      </div>
      {asset.metadata?.pdf?.hasJavaScript && (
        <p className="flex items-center gap-1.5 rounded-md bg-amber-500/10 px-2 py-1 text-xs text-amber-700 dark:text-amber-400"><FileWarning className="size-3.5" />Contains JavaScript or actions. Separe never runs them; check where the file came from.</p>
      )}
    </div>
  )
}

function VideoPreview({ asset }: { asset: LibraryAsset }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const ref = useRef<HTMLVideoElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const setPoster = async () => {
    const v = ref.current
    if (!v || !v.videoWidth) return
    setBusy(true)
    try {
      await mediaApi(p.papi.base, p.ds).thumbnail(asset._id, await captureFrame(v), { duration: Number.isFinite(v.duration) ? v.duration : undefined, width: v.videoWidth, height: v.videoHeight })
      toast.success('Poster updated')
      invalidate()
    } catch (e) { toast.error(describeError(e).title) } finally { setBusy(false) }
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {error
        ? <IconCard asset={asset} note="This video format cannot be played in this browser. Download it to view it." />
        : <video ref={ref} src={studioAssetUrl(asset.url)} poster={asset.metadata?.thumbnail?.url} controls preload="metadata" playsInline crossOrigin="anonymous" onError={() => setError(true)}
            className="max-h-[65svh] min-h-0 w-full flex-1 rounded-lg bg-black" aria-label={`Video: ${asset.originalFilename ?? asset._id}`} />}
      {p.can('assets:write') && !error && (
        <div className="flex justify-end">
          <Button size="sm" variant="outline" onClick={setPoster} disabled={busy}>{busy ? <Loader2 className="animate-spin" /> : <ImageIcon2 />}Use current frame as poster</Button>
        </div>
      )}
    </div>
  )
}

// audio-field: the accessible player of the audio field, with the duration and format the server read from the header.
function AudioPreview({ asset }: { asset: LibraryAsset }) {
  const Icon = fileIcon(asset.mimeType)
  const m = asset.metadata as (LibraryAsset['metadata'] & { codec?: string }) | undefined
  const facts = [m?.codec?.toUpperCase(), asset.extension?.toUpperCase(), m?.duration ? formatDuration(m.duration) : '', formatBytes(asset.size)].filter((x, i, all) => x && all.indexOf(x) === i)
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-5 rounded-lg border bg-muted/30 p-4 sm:p-6">
      <div className="flex size-24 items-center justify-center rounded-2xl bg-background shadow-sm ring-1 ring-border"><Icon className="size-10 text-muted-foreground" /></div>
      <div className="flex flex-wrap justify-center gap-1.5" data-testid="audio-facts">
        {facts.map((t) => <span key={t} className="rounded-md bg-background px-2 py-0.5 text-xs font-medium tabular-nums ring-1 ring-border">{t}</span>)}
      </div>
      <AudioPlayer src={studioAssetUrl(asset.url)} title={asset.title || asset.originalFilename || 'Audio'} duration={m?.duration} className="w-full max-w-md" />
    </div>
  )
}

function parseCsv(text: string, max = 50): string[][] {
  const rows: string[][] = []
  let row: string[] = [], cell = '', q = false
  const sep = (text.split('\n')[0].match(/\t/g)?.length ?? 0) > (text.split('\n')[0].match(/,/g)?.length ?? 0) ? '\t' : ','
  for (let i = 0; i < text.length && rows.length < max; i++) {
    const c = text[i]
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (c === '"') q = false; else cell += c; continue }
    if (c === '"') q = true
    else if (c === sep) { row.push(cell); cell = '' }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = '' }
    else cell += c
  }
  if ((cell || row.length) && rows.length < max) { row.push(cell); rows.push(row) }
  return rows
}

function TextPreview({ asset }: { asset: LibraryAsset }) {
  const q = useQuery({ queryKey: ['asset-text', asset._id], staleTime: Infinity, queryFn: async () => {
    const r = await fetch(studioAssetUrl(asset.url), { credentials: 'same-origin' })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return (await r.text()).slice(0, 200_000)
  } })
  if (q.isLoading) return <div className="flex flex-1 items-center justify-center rounded-lg border"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
  if (q.error || q.data == null) return <IconCard asset={asset} note="The preview could not be loaded." />
  let body: ReactNode
  if (asset.mimeType === 'text/csv') {
    const rows = parseCsv(q.data)
    body = (
      <table className="w-full border-collapse text-xs">
        <thead><tr>{rows[0]?.map((c, i) => <th key={i} className="sticky top-0 border-b bg-muted px-2 py-1.5 text-left font-medium whitespace-nowrap">{c}</th>)}</tr></thead>
        <tbody>{rows.slice(1).map((r, i) => <tr key={i} className="border-b last:border-0">{r.map((c, j) => <td key={j} className="max-w-64 truncate px-2 py-1">{c}</td>)}</tr>)}</tbody>
      </table>
    )
  } else {
    let text = q.data
    if (asset.mimeType === 'application/json') { try { text = JSON.stringify(JSON.parse(q.data), null, 2) } catch { /* show as is */ } }
    body = <pre className="p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">{text}</pre>
  }
  return <div className="max-h-[65svh] min-h-48 flex-1 overflow-auto rounded-lg border bg-muted/20" tabIndex={0} aria-label="File contents">{body}</div>
}

function IconCardBody({ asset }: { asset: LibraryAsset }) {
  const Icon = fileIcon(asset.mimeType)
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <div className="flex size-28 items-center justify-center rounded-2xl bg-background shadow-sm ring-1 ring-border"><Icon className="size-12 text-muted-foreground" strokeWidth={1.5} /></div>
      <div><p className="font-mono text-sm font-medium uppercase">{asset.extension}</p><p className="text-xs text-muted-foreground">{asset.mimeType} · {formatBytes(asset.size)}</p></div>
    </div>
  )
}
function IconCard({ asset, note }: { asset: LibraryAsset; note?: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 rounded-lg border bg-muted/30 p-8">
      <IconCardBody asset={asset} />
      {note && <p className="max-w-sm text-center text-xs text-muted-foreground">{note}</p>}
      <Button size="sm" variant="outline" asChild><a href={asset.url.startsWith('/media/') || /[?&]dl=/.test(asset.url) ? asset.url : withQuery(asset.url, `dl=${encodeURIComponent(asset.originalFilename ?? '1')}`)} download><Download />Download</a></Button>
    </div>
  )
}
