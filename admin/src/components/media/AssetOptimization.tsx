// QQ: the Optimization section of an image's details (TES-837: its frame and heading come from the section): what resizing on upload did (or why not), what websites receive
// from the plain URL (read from the server's cached rendition), and "Optimize" for an image stored before optimization.
// Each part shows only while its setting is on (settings.media.upload.resize, settings.media.delivery.optimize).
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loader2, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { describeError } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { confirmDialog } from '@/components/app/confirm'
import { mediaApi, useInvalidateMedia, type AssetDetail, type ImageSize, type ReplaceResult } from './api'
import { toastError } from '@/lib/toast'
import { formatBytes } from '@/lib/format'

const dims = (s: { width: number; height: number }) => `${s.width} × ${s.height}`
const pct = (from: number, to: number) => `−${Math.max(0, Math.round((1 - to / from) * 100))} %`
/** "Resized from 6000 × 4000 · 10.2 MB to 4096 × 2731 · 2.1 MB (−79 %)" */
export const resizedText = (o: { from: ImageSize; to: ImageSize }) =>
  `Resized from ${dims(o.from)} · ${formatBytes(o.from.size)} to ${dims(o.to)} · ${formatBytes(o.to.size)} (${pct(o.from.size, o.to.size)})`
/** The upload toast's note when the server resized the image (metadata.optimized), else undefined. */
export function uploadNote(doc: { metadata?: unknown }): string | undefined {
  const o = (doc.metadata as { optimized?: { from: ImageSize; to: ImageSize } } | undefined)?.optimized
  return o ? resizedText(o) : undefined
}
const FORMAT: Record<string, string> = { avif: 'AVIF', webp: 'WebP', jpeg: 'JPEG', jpg: 'JPEG', png: 'PNG', gif: 'GIF', svg: 'SVG' }

/** Whether an image's details have anything to say about optimization. */
export const hasOptimization = (detail: AssetDetail) => !!detail.optimization && !!(detail.optimization.upload || detail.optimization.delivery)

export function AssetOptimization({ detail, onReplaced }: { detail: AssetDetail; onReplaced?: (newId: string) => void }) {
  const o = detail.optimization
  if (!o || (!o.upload && !o.delivery)) return null
  const u = o.upload
  return (
    <div className="space-y-2 text-sm" data-testid="asset-optimization">
      {u && (
        <p data-testid="asset-optimization-upload">
          {u.state === 'optimized' ? resizedText(u)
            : u.state === 'within' ? <span className="text-muted-foreground">Not resized: within the limits (≤ {u.maxDimension} px)</span>
            : u.state === 'never' ? <span className="text-muted-foreground">Not resized: {u.reason === 'svg' ? 'SVG images are never changed' : 'animated images and GIFs are never changed'}</span>
            : <span className="text-muted-foreground">Not resized: uploaded before optimization existed ({u.longEdge} px, the limit is {u.maxDimension} px)</span>}
        </p>
      )}
      {o.delivery && <Delivered detail={detail} />}
      {o.canOptimize && <OptimizeButton detail={detail} onReplaced={onReplaced} />}
    </div>
  )
}

function Delivered({ detail }: { detail: AssetDetail }) {
  const p = useProject()
  const id = detail.asset._id
  const q = useQuery({ queryKey: ['asset-rendition', p.pid, p.ds, id, detail.asset._rev, detail.optimization?.delivery], queryFn: () => mediaApi(p.papi.base, p.ds).rendition(id), staleTime: 60_000, retry: false })
  if (q.isLoading) return <Skeleton className="h-5 w-56" />
  if (q.error) return <p className="text-xs text-muted-foreground">Could not read the delivered size: {describeError(q.error).title}</p>
  const r = q.data!
  return (
    <p data-testid="asset-optimization-delivery">
      {r.original
        ? <span className="text-muted-foreground">Delivered as stored ({FORMAT[r.format] ?? r.format} · {formatBytes(r.size)}){r.reason === 'smaller' ? ': already smaller than an optimized version' : r.reason === 'animated' ? ': animated images are served as uploaded' : ''}</span>
        : <>Delivered as {FORMAT[r.format] ?? r.format} · {Math.max(r.width ?? 0, r.height ?? 0)} px · {formatBytes(r.size)} <span className="text-muted-foreground">(original {formatBytes(r.originalSize)})</span></>}
    </p>
  )
}

function OptimizeButton({ detail, onReplaced }: { detail: AssetDetail; onReplaced?: (newId: string) => void }) {
  const p = useProject()
  const invalidate = useInvalidateMedia()
  const m = mediaApi(p.papi.base, p.ds)
  const [busy, setBusy] = useState(false)
  const id = detail.asset._id
  const start = async () => {
    let plan: ReplaceResult
    setBusy(true)
    try { plan = await m.optimize(id, { dryRun: true }) } catch (e) { toastError(e); return } finally { setBusy(false) }
    let newId = ''
    const done = await confirmDialog({
      title: 'Optimize this image?', confirmLabel: 'Optimize', confirmTestId: 'asset-optimize-confirm',
      description: (
        <div className="space-y-2 text-sm">
          {plan.optimized ? <p>{resizedText(plan.optimized)}.</p> : <p>The image is stored again at the upload limit.</p>}
          <p>The stored original is replaced by the smaller file.{plan.documents.length ? ` ${plan.documents.length} document version(s) are updated to use it.` : ''} Alt text, credit, focal point and crop are kept.</p>
        </div>
      ),
      run: async () => {
        const r = await m.optimize(id)
        toast.success(r.optimized ? resizedText(r.optimized) : 'Image optimized')
        newId = r.newId
        invalidate()
      },
    })
    if (done) onReplaced?.(newId)
  }
  return <Button type="button" size="sm" variant="outline" onClick={() => void start()} disabled={busy} data-testid="asset-optimize">{busy ? <Loader2 className="animate-spin" /> : <Sparkles />}Optimize</Button>
}
