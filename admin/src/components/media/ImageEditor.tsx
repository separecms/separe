// TES-547: the basic image editor of the asset detail. Rotate by 90°, flip, crop (free or at a fixed ratio, with
// pointer or keyboard handles) and scale down; then a review step with the server's rendering of the result, the
// documents that use the file and the replace scope. Saving goes through the replace path (POST …/edit), so the edit
// becomes the file's next version and the old file stays in Versions.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from 'react'
import { toast } from 'sonner'
import { AlertTriangle, ArrowLeft, FlipHorizontal2, FlipVertical2, Info, Loader2, RotateCcw, RotateCw, Undo2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toastError } from '@/lib/toast'
import { mediaApi, useInvalidateMedia, type EditResult, type ImageEditOps, type LibraryAsset, type UsageDoc } from './api'
import { ScopeChoice } from './dialogs'
import { assetName, previewUrl } from './shared'

type Rotation = 0 | 90 | 180 | 270
/** The crop as fractions of the rotated and flipped image. */
interface Box { x: number; y: number; w: number; h: number }
type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export const EDIT_RATIOS = ['1:1', '4:3', '3:2', '16:9', '4:5', '9:16'] as const
const FULL: Box = { x: 0, y: 0, w: 1, h: 1 }
const MIN = 0.02 // the smallest crop side, as a fraction
const clamp = (n: number, a = 0, b = 1) => Math.min(b, Math.max(a, n))
const ratioOf = (r: string) => { const [a, b] = r.split(':').map(Number); return a / b }
const HANDLES: { id: Handle; label: string; cls: string; corner: boolean }[] = [
  { id: 'nw', label: 'top left corner', cls: 'left-0 top-0 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize', corner: true },
  { id: 'ne', label: 'top right corner', cls: 'right-0 top-0 translate-x-1/2 -translate-y-1/2 cursor-nesw-resize', corner: true },
  { id: 'sw', label: 'bottom left corner', cls: 'left-0 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize', corner: true },
  { id: 'se', label: 'bottom right corner', cls: 'right-0 bottom-0 translate-x-1/2 translate-y-1/2 cursor-nwse-resize', corner: true },
  { id: 'n', label: 'top edge', cls: 'left-1/2 top-0 -translate-x-1/2 -translate-y-1/2 cursor-ns-resize', corner: false },
  { id: 's', label: 'bottom edge', cls: 'left-1/2 bottom-0 -translate-x-1/2 translate-y-1/2 cursor-ns-resize', corner: false },
  { id: 'w', label: 'left edge', cls: 'left-0 top-1/2 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize', corner: false },
  { id: 'e', label: 'right edge', cls: 'right-0 top-1/2 translate-x-1/2 -translate-y-1/2 cursor-ew-resize', corner: false },
]

/** Can the editor open this asset? Still raster images only (not SVG, not animations). */
export function isEditableImage(a: LibraryAsset): boolean {
  return a._type === 'separe.imageAsset' && ['jpg', 'png', 'webp', 'avif', 'gif'].includes(String(a.extension)) && Number(a.metadata?.frames ?? 1) <= 1 && !!a.metadata?.dimensions?.width
}

/** The largest box of pixel ratio `r` (width / height) inside the image, centred on `c` as far as it fits. */
function fitRatio(r: number, o: { width: number; height: number }, c: { x: number; y: number } = { x: 0.5, y: 0.5 }): Box {
  let w = 1, h = (o.width / r) / o.height
  if (h > 1) { h = 1; w = (o.height * r) / o.width }
  return { x: clamp(c.x - w / 2, 0, 1 - w), y: clamp(c.y - h / 2, 0, 1 - h), w, h }
}

/** Move or resize the crop. `d` is the change in fractions; with a ratio only the corners resize, keeping the shape. */
function adjust(b: Box, handle: Handle | 'move', d: { x: number; y: number }, ratio: number | null, o: { width: number; height: number }): Box {
  if (handle === 'move') return { ...b, x: clamp(b.x + d.x, 0, 1 - b.w), y: clamp(b.y + d.y, 0, 1 - b.h) }
  let x0 = b.x, y0 = b.y, x1 = b.x + b.w, y1 = b.y + b.h
  if (ratio) {
    // Anchor the opposite corner; the width follows the larger of the two movements, the height the ratio.
    const east = handle.includes('e'), south = handle.includes('s')
    const ax = east ? x0 : x1, ay = south ? y0 : y1
    const k = (o.width / o.height) / ratio // height fraction per width fraction
    const fromX = b.w + (east ? d.x : -d.x), fromY = (b.h + (south ? d.y : -d.y)) / k
    let w = Math.abs(fromX - b.w) >= Math.abs(fromY - b.w) ? fromX : fromY
    const maxW = Math.min(east ? 1 - ax : ax, (south ? 1 - ay : ay) / k)
    w = clamp(w, Math.max(MIN, MIN / k), maxW)
    const h = w * k
    return { x: east ? ax : ax - w, y: south ? ay : ay - h, w, h }
  }
  if (handle.includes('w')) x0 = clamp(x0 + d.x, 0, x1 - MIN)
  if (handle.includes('e')) x1 = clamp(x1 + d.x, x0 + MIN, 1)
  if (handle.includes('n')) y0 = clamp(y0 + d.y, 0, y1 - MIN)
  if (handle.includes('s')) y1 = clamp(y1 + d.y, y0 + MIN, 1)
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** The crop in whole pixels of the rotated image, inside it. */
function cropPixels(b: Box, o: { width: number; height: number }) {
  const left = Math.round(b.x * o.width), top = Math.round(b.y * o.height)
  const width = Math.max(1, Math.min(o.width - left, Math.round(b.w * o.width))), height = Math.max(1, Math.min(o.height - top, Math.round(b.h * o.height)))
  return { left, top, width, height }
}

export function ImageEditorDialog({ asset, usage, open, onOpenChange, onSaved }: { asset: LibraryAsset; usage: UsageDoc[]; open: boolean; onOpenChange: (o: boolean) => void; onSaved: (newId: string) => void }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const dims = asset.metadata?.dimensions ?? { width: 1, height: 1 }
  const [rotate, setRotate] = useState<Rotation>(0)
  const [flipH, setFlipH] = useState(false)
  const [flipV, setFlipV] = useState(false)
  const [ratio, setRatio] = useState<string>('free')
  const [box, setBox] = useState<Box>(FULL)
  const [maxWidth, setMaxWidth] = useState('')
  const [review, setReview] = useState<EditResult | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const canPublish = p.can('content:publish')
  const hasPublished = usage.some((u) => u.published)
  const [scope, setScope] = useState<'all' | 'drafts'>(canPublish || !hasPublished ? 'all' : 'drafts')
  useEffect(() => {
    if (open) return
    setRotate(0); setFlipH(false); setFlipV(false); setRatio('free'); setBox(FULL); setMaxWidth(''); setReview(null); setError(null)
  }, [open])
  const o = rotate % 180 ? { width: dims.height, height: dims.width } : { width: dims.width, height: dims.height }
  const r = ratio === 'free' ? null : ratioOf(ratio)
  const px = cropPixels(box, o)
  const cropped = !(px.left === 0 && px.top === 0 && px.width === o.width && px.height === o.height)
  const scaleTo = Number(maxWidth)
  const scaleValid = !maxWidth || (Number.isInteger(scaleTo) && scaleTo >= 1)
  const scaled = maxWidth && scaleValid && scaleTo < px.width ? { width: scaleTo, height: Math.max(1, Math.round(px.height * (scaleTo / px.width))) } : null
  const changed = rotate !== 0 || flipH || flipV || cropped || !!scaled
  const ops: ImageEditOps = { ...(rotate ? { rotate } : {}), ...(flipH ? { flipHorizontal: true } : {}), ...(flipV ? { flipVertical: true } : {}), ...(cropped ? { crop: px } : {}), ...(scaled ? { maxWidth: scaleTo } : {}) }

  // Rotating and flipping turn the crop with the image, so what was selected stays selected.
  const turn = (dir: 1 | -1) => {
    setRotate((v) => (((v + dir * 90) % 360) + 360) % 360 as Rotation)
    setBox((b) => {
      const t = dir === 1 ? { x: 1 - b.y - b.h, y: b.x, w: b.h, h: b.w } : { x: b.y, y: 1 - b.x - b.w, w: b.h, h: b.w }
      return r ? fitRatio(r, { width: o.height, height: o.width }, { x: t.x + t.w / 2, y: t.y + t.h / 2 }) : t
    })
  }
  const flip = (axis: 'h' | 'v') => {
    if (axis === 'h') { setFlipH((v) => !v); setBox((b) => ({ ...b, x: 1 - b.x - b.w })) } else { setFlipV((v) => !v); setBox((b) => ({ ...b, y: 1 - b.y - b.h })) }
  }
  const chooseRatio = (v: string) => {
    setRatio(v)
    if (v !== 'free') setBox((b) => fitRatio(ratioOf(v), o, { x: b.x + b.w / 2, y: b.y + b.h / 2 }))
  }
  const reset = () => { setRotate(0); setFlipH(false); setFlipV(false); setRatio('free'); setBox(FULL); setMaxWidth('') }

  const m = mediaApi(p.papi.base, p.ds)
  const preview = async () => {
    setBusy(true); setError(null)
    try { setReview(await m.edit(asset._id, ops, { scope, dryRun: true, preview: true })) } catch (e) { setError(e) } finally { setBusy(false) }
  }
  const save = async () => {
    setBusy(true)
    try {
      const res = await m.edit(asset._id, ops, { scope })
      toast.success(res.documents.length ? `Saved as a new version in ${res.documents.length} document version(s)` : 'Saved as a new version', { description: 'The earlier file is kept in Versions.' })
      for (const n of res.notes.filter((x) => x.action === 'reset')) toast.info(n.message)
      invalidate()
      onOpenChange(false)
      onSaved(res.newId)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const drafts = review?.documents.filter((d) => d.draft).length ?? 0, published = review?.documents.filter((d) => !d.draft).length ?? 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100svh-2rem)] gap-4 overflow-y-auto p-4 sm:max-w-4xl sm:p-6" data-testid="image-editor">
        <DialogHeader>
          <DialogTitle>{review ? 'Review the edit' : 'Edit image'}</DialogTitle>
          <DialogDescription>
            {review ? 'This is the file that will be saved. Documents that use the image are updated to point at it, and the current file stays in Versions.'
              : <>Rotate, flip, crop or scale down “{assetName(asset)}”. Alt text, credit and tags are kept; the focal point moves with the image.</>}
          </DialogDescription>
        </DialogHeader>
        {!review ? (
          <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,1fr)_220px]">
            <CropCanvas url={previewUrl(asset, 1600)} rotate={rotate} flipH={flipH} flipV={flipV} oriented={o} box={box} ratio={r} onChange={setBox} />
            <div className="min-w-0 space-y-4">
              <div className="flex flex-wrap gap-1.5" role="toolbar" aria-label="Rotate and flip">
                <Tool label="Rotate left" onClick={() => turn(-1)}><RotateCcw /></Tool>
                <Tool label="Rotate right" onClick={() => turn(1)}><RotateCw /></Tool>
                <Tool label="Flip horizontally" pressed={flipH} onClick={() => flip('h')}><FlipHorizontal2 /></Tool>
                <Tool label="Flip vertically" pressed={flipV} onClick={() => flip('v')}><FlipVertical2 /></Tool>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="editor-ratio">Crop</Label>
                <Select value={ratio} onValueChange={chooseRatio}>
                  <SelectTrigger id="editor-ratio" className="w-full" data-testid="editor-ratio"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="free">Free</SelectItem>
                    {EDIT_RATIOS.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground tabular-nums" data-testid="editor-crop-size">{px.width} × {px.height} px{cropped ? ` from ${o.width} × ${o.height}` : ''}</p>
                <p className="text-xs text-muted-foreground">Drag the frame or its handles. With the keyboard, focus the frame or a handle and use the arrow keys (Shift for larger steps).</p>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="editor-width">Scale down to width</Label>
                <div className="flex items-center gap-2">
                  <Input id="editor-width" inputMode="numeric" placeholder={String(px.width)} value={maxWidth} onChange={(e) => setMaxWidth(e.target.value.replace(/[^0-9]/g, ''))} className="w-28 tabular-nums" aria-describedby="editor-width-help" />
                  <span className="text-xs text-muted-foreground">px</span>
                </div>
                <p id="editor-width-help" className="text-xs text-muted-foreground tabular-nums">
                  {scaled ? `${scaled.width} × ${scaled.height} px` : maxWidth && scaleValid ? 'Never enlarges: the image stays as it is.' : 'Leave empty to keep the size.'}
                </p>
              </div>
              {changed && <Button type="button" variant="ghost" size="sm" onClick={reset}><Undo2 />Reset</Button>}
            </div>
          </div>
        ) : (
          <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,1fr)_280px]">
            <div className="flex min-h-48 items-center justify-center rounded-lg bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-2">
              <img src={review.preview} alt="The edited image" className="max-h-[50svh] max-w-full rounded-sm" data-testid="editor-preview" />
            </div>
            <div className="min-w-0 space-y-3">
              <p className="text-sm font-medium tabular-nums" data-testid="editor-result-size">{review.width} × {review.height} px</p>
              {review.notes.map((n) => (
                <p key={n.field} className={cn('flex gap-2 rounded-md p-2.5 text-xs', n.action === 'reset' ? 'bg-amber-500/10 text-amber-800 dark:text-amber-300' : 'bg-muted text-muted-foreground')} data-testid="editor-note">
                  {n.action === 'reset' ? <AlertTriangle className="size-4 shrink-0" /> : <Info className="size-4 shrink-0" />}{n.message}
                </p>
              ))}
              {review.aspectRatioChanged && review.documents.length > 0 && (
                <p className="flex gap-2 rounded-md bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-300"><AlertTriangle className="size-4 shrink-0" />The shape changes. Crops and focal points set in documents are kept as fractions; check how they look.</p>
              )}
              {review.documents.length ? <ScopeChoice drafts={drafts} published={published} value={scope} onChange={setScope} /> : <p className="text-sm text-muted-foreground">No document uses this image, so only the versions change.</p>}
            </div>
          </div>
        )}
        {!!error && <p className="flex gap-2 rounded-md bg-destructive/10 p-2.5 text-sm text-destructive" role="alert"><AlertTriangle className="size-4 shrink-0" />{(error as Error).message || 'The edit failed'}</p>}
        <DialogFooter className="gap-2">
          {review
            ? <Button variant="ghost" className="sm:mr-auto" onClick={() => setReview(null)} disabled={busy}><ArrowLeft />Back</Button>
            : null}
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>Cancel</Button>
          {review
            ? <Button onClick={save} disabled={busy} data-testid="editor-save">{busy && <Loader2 className="animate-spin" />}Save as new version</Button>
            : <Button onClick={preview} disabled={busy || !changed || !scaleValid} data-testid="editor-preview-button">{busy && <Loader2 className="animate-spin" />}Preview</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Tool({ label, onClick, pressed, children }: { label: string; onClick: () => void; pressed?: boolean; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" size="icon" variant={pressed ? 'secondary' : 'outline'} aria-label={label} aria-pressed={pressed} onClick={onClick}>{children}</Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

/** The image drawn rotated and flipped on a canvas, with the crop frame on top (pointer and keyboard). */
function CropCanvas({ url, rotate, flipH, flipV, oriented, box, ratio, onChange }: {
  url: string; rotate: Rotation; flipH: boolean; flipV: boolean; oriented: { width: number; height: number }; box: Box; ratio: number | null; onChange: (b: Box) => void
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [img, setImg] = useState<HTMLImageElement | null>(null)
  const [failed, setFailed] = useState(false)
  const [avail, setAvail] = useState({ width: 600, height: 400 })
  useEffect(() => {
    const i = new Image()
    i.decoding = 'async'
    i.onload = () => setImg(i)
    i.onerror = () => setFailed(true)
    i.src = url
    return () => { i.onload = null; i.onerror = null }
  }, [url])
  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const measure = () => setAvail({ width: el.clientWidth, height: Math.max(220, Math.min(window.innerHeight * 0.55, 640)) })
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // Fit the rotated image into the space.
  const size = useMemo(() => {
    const s = Math.min(avail.width / oriented.width, avail.height / oriented.height)
    return { width: Math.max(1, Math.floor(oriented.width * s)), height: Math.max(1, Math.floor(oriented.height * s)) }
  }, [avail, oriented.width, oriented.height])
  useEffect(() => {
    const c = canvas.current
    if (!c || !img) return
    const dpr = window.devicePixelRatio || 1
    c.width = Math.round(size.width * dpr); c.height = Math.round(size.height * dpr)
    const g = c.getContext('2d')
    if (!g) return
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, size.width, size.height)
    g.save()
    g.translate(size.width / 2, size.height / 2)
    g.scale(flipH ? -1 : 1, flipV ? -1 : 1) // flips apply after the rotation (the server's order)
    g.rotate((rotate * Math.PI) / 180)
    const [dw, dh] = rotate % 180 ? [size.height, size.width] : [size.width, size.height]
    g.drawImage(img, -dw / 2, -dh / 2, dw, dh)
    g.restore()
  }, [img, size, rotate, flipH, flipV])

  const drag = useRef<{ handle: Handle | 'move'; x: number; y: number; start: Box } | null>(null)
  const down = (handle: Handle | 'move') => (e: RPointerEvent) => {
    e.preventDefault(); e.stopPropagation()
    ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    ;(e.currentTarget as HTMLElement).focus()
    drag.current = { handle, x: e.clientX, y: e.clientY, start: box }
  }
  const move = (e: RPointerEvent) => {
    const d = drag.current
    if (!d) return
    onChange(adjust(d.start, d.handle, { x: (e.clientX - d.x) / size.width, y: (e.clientY - d.y) / size.height }, ratio, oriented))
  }
  const up = () => { drag.current = null }
  const key = (handle: Handle | 'move') => (e: KeyboardEvent) => {
    const step = e.shiftKey ? 0.1 : 0.01
    const by: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
    const v = by[e.key]
    if (!v) return
    e.preventDefault(); e.stopPropagation()
    onChange(adjust(box, handle, { x: v[0], y: v[1] }, ratio, oriented))
  }
  const pct = (n: number) => `${n * 100}%`
  return (
    <div ref={wrap} className="flex min-w-0 items-center justify-center rounded-lg bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-3" style={{ minHeight: Math.min(avail.height, 260) }}>
      <div className="relative touch-none select-none" style={{ width: size.width, height: size.height }} onPointerMove={move} onPointerUp={up} onPointerCancel={up} data-testid="editor-canvas">
        <canvas ref={canvas} className="block" style={{ width: size.width, height: size.height }} aria-hidden />
        {!img && !failed && <div className="absolute inset-0 flex items-center justify-center"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>}
        {failed && <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-muted-foreground">The image could not be loaded for editing.</div>}
        <div className="absolute inset-0 overflow-hidden">
          <div role="group" tabIndex={0} aria-label={`Crop frame, ${Math.round(box.w * 100)}% × ${Math.round(box.h * 100)}% of the image. Arrow keys move it.`} data-testid="editor-crop"
            className="absolute cursor-move border-2 border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.5)] outline-none focus-visible:ring-3 focus-visible:ring-ring"
            style={{ left: pct(box.x), top: pct(box.y), width: pct(box.w), height: pct(box.h) }} onPointerDown={down('move')} onKeyDown={key('move')}>
            <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">{Array.from({ length: 9 }, (_, i) => <span key={i} className="border border-white/25" />)}</div>
          </div>
        </div>
        <div className="pointer-events-none absolute" style={{ left: pct(box.x), top: pct(box.y), width: pct(box.w), height: pct(box.h) }}>
          {HANDLES.filter((x) => !ratio || x.corner).map((x) => (
            <button key={x.id} type="button" aria-label={`Resize from the ${x.label}`} data-testid={`editor-handle-${x.id}`}
              className={cn('pointer-events-auto absolute size-4 rounded-full border-2 border-white bg-primary shadow outline-none focus-visible:ring-3 focus-visible:ring-ring sm:size-3.5', x.cls)}
              onPointerDown={down(x.id)} onKeyDown={key(x.id)} />
          ))}
        </div>
      </div>
    </div>
  )
}
