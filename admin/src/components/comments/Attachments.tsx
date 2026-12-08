// feat/comment-attachments: files on a comment. Images show as thumbnails and open in a lightbox (arrows move between
// them, Escape closes); PDFs open in the browser's PDF viewer (the file is served inline only to the Studio); other files
// are a card with an icon, the name, the size and Download. SVG is a file (never rendered). In the composer,
// PendingAttachments shows each upload with its progress and a Remove button.
import { useMemo, useState } from 'react'
import { Download, FileArchive, FileImage, FileSpreadsheet, FileText, File as FileIcon, Loader2, X, BookOpen, AlertCircle } from 'lucide-react'
import type { Attachment } from '@/lib/comments'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/utils'
import { ImageLightbox } from '@/components/media/ImageLightbox'
import { formatBytes } from '@/lib/format'

function iconOf(a: Pick<Attachment, 'mimeType' | 'name'>) {
  if (a.mimeType === 'application/pdf' || /word|opendocument\.text|rtf|text\/(plain|markdown)/.test(a.mimeType)) return FileText
  if (/sheet|excel|csv/.test(a.mimeType)) return FileSpreadsheet
  if (a.mimeType === 'application/zip') return FileArchive
  if (a.mimeType.startsWith('image/')) return FileImage
  return FileIcon
}

export function AttachmentList({ attachments, className }: { attachments: Attachment[]; className?: string }) {
  const images = useMemo(() => attachments.filter((a) => a.kind === 'image'), [attachments])
  const files = attachments.filter((a) => a.kind !== 'image')
  const [open, setOpen] = useState<number | null>(null)
  const [pdf, setPdf] = useState<Attachment | null>(null)
  if (!attachments.length) return null
  return (
    <div className={cn('space-y-1.5', className)} data-testid="comment-attachments">
      {images.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Images">
          {images.map((a, i) => (
            <li key={a.id}>
              <button type="button" onClick={() => setOpen(i)} className="group/thumb block overflow-hidden rounded-md border bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
                aria-label={`Open image ${a.name}`} data-testid="comment-attachment-image">
                <img src={a.thumbUrl ?? a.url} alt={a.name} loading="lazy" className="h-20 w-auto max-w-40 object-cover transition-transform group-hover/thumb:scale-[1.02] sm:h-24" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {files.length > 0 && (
        <ul className="space-y-1" aria-label="Files">
          {files.map((a) => {
            const Icon = iconOf(a)
            return (
              <li key={a.id} className="flex min-w-0 items-center gap-2 rounded-md border bg-background px-2 py-1.5" data-testid="comment-attachment-file">
                <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm" title={a.name}>{a.name}</span>
                  <span className="block text-xs text-muted-foreground">{formatBytes(a.size)}{a.pages ? ` · ${a.pages} ${a.pages === 1 ? 'page' : 'pages'}` : ''}</span>
                </span>
                {a.kind === 'pdf' && <Button type="button" variant="ghost" size="icon-sm" aria-label={`Open ${a.name}`} title="Open" onClick={() => setPdf(a)} data-testid="comment-attachment-open"><BookOpen /></Button>}
                <Button variant="ghost" size="icon-sm" asChild><a href={a.downloadUrl} download={a.name} aria-label={`Download ${a.name}`} title="Download" data-testid="comment-attachment-download"><Download /></a></Button>
              </li>
            )
          })}
        </ul>
      )}
      {open !== null && <ImageLightbox images={images} index={open} onIndex={setOpen} onClose={() => setOpen(null)} testId="comment-lightbox" />}
      <Dialog open={!!pdf} onOpenChange={(o) => { if (!o) setPdf(null) }}>
        <DialogContent className="flex h-[90svh] max-w-[min(64rem,calc(100vw-1rem))] flex-col gap-3 p-3 sm:max-w-[min(64rem,calc(100vw-2rem))]" data-testid="comment-pdf-viewer">
          <div className="flex items-center gap-2 pr-8">
            <DialogTitle className="min-w-0 flex-1 truncate text-sm">{pdf?.name}</DialogTitle>
            {pdf && <Button variant="outline" size="sm" asChild><a href={pdf.downloadUrl} download={pdf.name}><Download />Download</a></Button>}
          </div>
          <DialogDescription className="sr-only">The PDF in the browser's viewer. Scripts in PDFs never run.</DialogDescription>
          {pdf && <iframe src={`${pdf.url}#view=FitH`} title={`PDF: ${pdf.name}`} className="min-h-0 w-full flex-1 rounded-md border bg-white" />}
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** An upload in the composer: a local preview while it uploads, then the server's attachment. */
export interface PendingFile { key: string; file?: File; name: string; size: number; mimeType: string; progress: number; attachment?: Attachment; error?: string; preview?: string }

export function PendingAttachments({ items, onRemove }: { items: PendingFile[]; onRemove: (key: string) => void }) {
  if (!items.length) return null
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label="Attachments" data-testid="comment-pending">
      {items.map((x) => {
        const Icon = iconOf(x)
        const done = !!x.attachment
        return (
          <li key={x.key} className={cn('relative flex w-40 min-w-0 items-center gap-2 rounded-md border bg-background p-1.5 pr-7', x.error && 'border-destructive/50')} data-testid="comment-pending-item" data-state={x.error ? 'error' : done ? 'done' : 'uploading'}>
            {x.preview || x.attachment?.thumbUrl
              ? <img src={x.preview ?? x.attachment?.thumbUrl} alt="" className="size-8 shrink-0 rounded object-cover" />
              : <span className="flex size-8 shrink-0 items-center justify-center rounded bg-muted"><Icon className="size-4 text-muted-foreground" aria-hidden /></span>}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-medium" title={x.name}>{x.name}</span>
              {x.error ? <span className="flex items-center gap-1 text-[11px] text-destructive" role="alert"><AlertCircle className="size-3 shrink-0" />{x.error}</span>
                : done ? <span className="block text-[11px] text-muted-foreground">{formatBytes(x.size)}</span>
                : <span className="flex items-center gap-1"><Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" aria-hidden /><Progress value={Math.round(x.progress * 100)} className="h-1" aria-label={`Uploading ${x.name}`} /></span>}
            </span>
            <Button type="button" variant="ghost" size="icon-sm" className="absolute top-0.5 right-0.5 size-6" aria-label={`Remove ${x.name}`} onClick={() => onRemove(x.key)} data-testid="comment-pending-remove"><X className="size-3.5" /></Button>
          </li>
        )
      })}
    </ul>
  )
}
