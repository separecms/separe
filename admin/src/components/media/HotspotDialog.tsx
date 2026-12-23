// Hotspot and crop editor, shared by image fields (per document) and the media library (TES-230: the asset's
// defaults, used by image fields that set neither). Pointer or keyboard (arrow keys) for the focal point.
import { useRef, useState, type KeyboardEvent, type PointerEvent as RPointerEvent } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Slider } from '@/components/app/Slider'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { sized } from '@/lib/forms'

export type Hotspot = { x: number; y: number; width: number; height: number }
export type CropT = { top: number; bottom: number; left: number; right: number }

const clamp = (n: number, a = 0, b = 1) => Math.min(b, Math.max(a, n))

export function HotspotDialog({ url, value, onClose, onSave, title = 'Focal point and crop', description, onClear, clearLabel }: {
  url: string; value: { hotspot?: Hotspot; crop?: CropT }; onClose: () => void; onSave: (v: { hotspot: Hotspot; crop?: CropT }) => void | Promise<void>
  title?: string; description?: string
  /** TES-230: an extra footer action that removes the values (e.g. "Use the library default"). */
  onClear?: () => void | Promise<void>; clearLabel?: string
}) {
  const [hs, setHs] = useState<Hotspot>(value.hotspot ?? { x: 0.5, y: 0.5, width: 0.3, height: 0.3 })
  const [crop, setCrop] = useState<CropT>(value.crop ?? { top: 0, bottom: 0, left: 0, right: 0 })
  const box = useRef<HTMLDivElement>(null)
  const move = (e: RPointerEvent) => {
    const r = box.current!.getBoundingClientRect()
    setHs((h) => ({ ...h, x: +clamp((e.clientX - r.left) / r.width).toFixed(4), y: +clamp((e.clientY - r.top) / r.height).toFixed(4) }))
  }
  // Keyboard: arrows move the focal point by 1 % (Shift: 10 %).
  const key = (e: KeyboardEvent) => {
    const d = e.shiftKey ? 0.1 : 0.01
    const by: Record<string, [number, number]> = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }
    const m = by[e.key]
    if (!m) return
    e.preventDefault()
    setHs((h) => ({ ...h, x: +clamp(h.x + m[0]).toFixed(4), y: +clamp(h.y + m[1]).toFixed(4) }))
  }
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => void | Promise<void>) => { setBusy(true); try { await fn() } finally { setBusy(false) } }
  const cropped = crop.top + crop.bottom + crop.left + crop.right > 0
  const side = (k: keyof CropT, label: string) => (
    <div className="space-y-2">
      <div className="flex justify-between text-xs"><Label>{label}</Label><span className="tabular-nums text-muted-foreground">{Math.round(crop[k] * 100)}%</span></div>
      <Slider value={crop[k]} max={0.45} onChange={(v) => setCrop({ ...crop, [k]: v })} label={`Crop ${label}`} />
    </div>
  )
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description ?? 'Click or drag on the image to set the focal point that stays visible when the image is cropped for different layouts.'}</DialogDescription></DialogHeader>
        <div className="grid gap-6 md:grid-cols-[1fr_200px]">
          <div className="flex items-center justify-center rounded-lg bg-[repeating-conic-gradient(var(--muted)_0_25%,transparent_0_50%)] bg-[length:16px_16px] p-2">
            <div ref={box} data-testid="hotspot-canvas" role="slider" tabIndex={0} aria-label="Focal point" aria-valuetext={`${Math.round(hs.x * 100)}% from the left, ${Math.round(hs.y * 100)}% from the top`}
              className="relative inline-block cursor-crosshair touch-none rounded-sm select-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
              onKeyDown={key} onPointerDown={(e) => { (e.target as Element).setPointerCapture(e.pointerId); move(e) }} onPointerMove={(e) => e.buttons === 1 && move(e)}>
              <img src={sized(url, 'w=900&auto=format')} alt="" draggable={false} className="block max-h-[55vh] max-w-full" />
              <div className="pointer-events-none absolute inset-0 bg-black/50" style={{ clipPath: `polygon(0 0,100% 0,100% 100%,0 100%,0 ${crop.top * 100}%,${crop.left * 100}% ${crop.top * 100}%,${crop.left * 100}% ${100 - crop.bottom * 100}%,${100 - crop.right * 100}% ${100 - crop.bottom * 100}%,${100 - crop.right * 100}% ${crop.top * 100}%,0 ${crop.top * 100}%)` }} />
              <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-sm">{/* the shade outside the area stays on the image */}
                <div className="pointer-events-none absolute rounded-[50%] border-2 border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.15)]" style={{ left: `${(hs.x - hs.width / 2) * 100}%`, top: `${(hs.y - hs.height / 2) * 100}%`, width: `${hs.width * 100}%`, height: `${hs.height * 100}%` }} />
              </div>
              <div className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary shadow" style={{ left: `${hs.x * 100}%`, top: `${hs.y * 100}%` }} />
            </div>
          </div>
          <div className="space-y-5">
            <div className="space-y-2">
              <div className="flex justify-between text-xs"><Label>Focal area</Label><span className="tabular-nums text-muted-foreground">{Math.round(hs.width * 100)}%</span></div>
              <Slider value={hs.width} min={0.05} max={1} onChange={(v) => setHs({ ...hs, width: v, height: v })} label="Focal area size" />
            </div>
            <div className="space-y-4 border-t pt-4">
              <p className="text-xs font-medium text-muted-foreground">Crop</p>
              {side('top', 'Top')}{side('bottom', 'Bottom')}{side('left', 'Left')}{side('right', 'Right')}
              {cropped && <Button type="button" variant="ghost" size="xs" onClick={() => setCrop({ top: 0, bottom: 0, left: 0, right: 0 })}>Reset crop</Button>}
            </div>
          </div>
        </div>
        <DialogFooter className="gap-2">
          {onClear && <Button variant="ghost" className="sm:mr-auto" disabled={busy} onClick={() => run(onClear)}>{clearLabel ?? 'Clear'}</Button>}
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => run(() => onSave({ hotspot: hs, crop: cropped ? crop : undefined }))} disabled={busy}>{busy && <Loader2 className="animate-spin" />}Apply</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
