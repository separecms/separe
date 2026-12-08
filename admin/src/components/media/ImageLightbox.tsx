// One image at a time in a large dialog: the comment attachments, an image block of the text and the media list under
// a Notion-style page. The left and right arrow keys (and the two buttons) move between the images; Escape closes.
import type { KeyboardEvent, ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { RefImage } from './RefImage'

export interface LightboxImage {
  name: string
  /** The picture: an address, or `node` for one that is resolved elsewhere (a private asset's signed address). */
  url?: string
  node?: ReactNode
  downloadUrl?: string
}

export function ImageLightbox({ images, index, onIndex, onClose, actions, testId = 'image-lightbox' }: {
  images: LightboxImage[]; index: number; onIndex: (i: number) => void; onClose: () => void
  /** More buttons next to the name (for the image shown). */
  actions?: (index: number) => ReactNode
  testId?: string
}) {
  const a = images[index]
  const go = (d: number) => onIndex((index + d + images.length) % images.length)
  const onKeyDown = (e: KeyboardEvent) => {
    if (images.length < 2) return
    if (e.key === 'ArrowRight') { e.preventDefault(); go(1) }
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1) }
  }
  if (!a) return null
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent onKeyDown={onKeyDown} className="flex max-h-[92svh] max-w-[min(72rem,calc(100vw-1rem))] flex-col gap-3 bg-background p-3 sm:max-w-[min(72rem,calc(100vw-2rem))]" data-testid={testId}>
        <div className="flex items-center gap-2 pr-8">
          <DialogTitle className="min-w-0 flex-1 truncate text-sm">{a.name}</DialogTitle>
          {images.length > 1 && <span className="text-xs text-muted-foreground tabular-nums" aria-live="polite">{index + 1} / {images.length}</span>}
          {actions?.(index)}
          {a.downloadUrl && <Button variant="outline" size="sm" asChild><a href={a.downloadUrl} download={a.name}><Download /><span className="hidden sm:inline">Download</span></a></Button>}
        </div>
        <DialogDescription className="sr-only">{images.length > 1 ? 'Use the left and right arrow keys for the other images. Escape closes.' : 'Escape closes.'}</DialogDescription>
        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-md bg-muted [&_img]:max-h-[78svh] [&_img]:max-w-full [&_img]:object-contain">
          {a.node ?? <img src={a.url} alt={a.name} />}
          {images.length > 1 && <>
            <Button type="button" variant="secondary" size="icon" className="absolute top-1/2 left-2 -translate-y-1/2 rounded-full shadow" aria-label="Previous image" onClick={() => go(-1)}><ChevronLeft /></Button>
            <Button type="button" variant="secondary" size="icon" className="absolute top-1/2 right-2 -translate-y-1/2 rounded-full shadow" aria-label="Next image" onClick={() => go(1)}><ChevronRight /></Button>
          </>}
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** An image of the media library for the lightbox, by its asset id (a private asset gets its signed address). */
export const assetLightboxImage = (pid: string, ds: string, ref: string, name: string): LightboxImage => ({
  name, node: <RefImage key={ref} pid={pid} ds={ds} assetRef={ref} params="w=2400&auto=format" alt={name} />,
})
