// TES-351: in-editor previews of the article blocks, showing their real content: a gallery's thumbnails (with the count
// and its display), a table as a table, an embed with its thumbnail, provider and title. Each has an empty state with
// the next step. (Code previews live in BlockObject.tsx with the other built-ins.) TES-391: a video block shows its
// poster (or the provider's thumbnail), the source, the duration and its caption tracks.
import { useState, type DragEvent } from 'react'
import { Captions, Film, GalleryHorizontal, ImagePlus, LayoutGrid, Link2, Play, Table2 } from 'lucide-react'
import { useRefUrl } from '@/lib/forms'
import { RefImage } from '@/components/media/RefImage'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useForm } from '../context'
import { galleryOf, providerLabel, tableOf, videoOf } from './block-preview'
import { focusThumb, imageFocus, type FocusSource } from '../focal'
import { SocialCard, type EmbedValue } from '../EmbedInput'
import { isSocialProvider } from '@separecms/embed'

type Obj = Record<string, any>
const MAX_THUMBS = 8
const MAX_ROWS = 8
const MAX_COLS = 6

/**
 * One gallery thumbnail. TES-685: an image with its own focal point or crop is cut the way the website cuts it (the
 * media library's defaults are not looked up here; the gallery's own editor shows them).
 */
function GalleryThumb({ image, assetRef, alt }: { image: Obj; assetRef: string; alt: string }) {
  const f = useForm()
  const focus = imageFocus(image as FocusSource, null)
  const url = useRefUrl(f.pid, f.ds, focus.own ? assetRef : null)
  if (!focus.own) return <RefImage pid={f.pid} ds={f.ds} assetRef={assetRef} params="w=240&h=240&fit=crop&auto=format" alt={alt} draggable={false} loading="lazy" className="size-full object-cover" />
  const thumb = focusThumb(url, assetRef, focus, 240)
  return thumb.src ? <img src={thumb.src} style={thumb.style} alt={alt} draggable={false} loading="lazy" className="size-full object-cover" /> : null
}

export function GalleryPreview({ value, title, onEdit, readOnly, onDropFiles }: { value: Obj; title: string; onEdit: () => void; readOnly?: boolean; onDropFiles?: (files: File[]) => void }) {
  const { images, display, count } = galleryOf(value)
  const [over, setOver] = useState(false)
  // Files dropped on the preview are added to this gallery (the editor's own drop handling skips them).
  const drop = onDropFiles && !readOnly ? {
    onDragOver: (e: DragEvent) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); e.stopPropagation(); setOver(true) } },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      const files = [...e.dataTransfer.files].filter((x) => x.type.startsWith('image/'))
      if (!files.length) return
      e.preventDefault(); e.stopPropagation(); setOver(false); onDropFiles(files)
    },
  } : {}
  const shown = images.slice(0, MAX_THUMBS)
  const more = count - shown.length
  return (
    <figure className={cn('relative overflow-hidden rounded-lg border bg-card', over && 'ring-2 ring-primary')} data-testid="pt-gallery-preview" data-display={display} data-count={count} {...drop}>
      <figcaption className="flex min-w-0 items-center gap-2 border-b px-3 py-1.5 pr-28 text-xs text-muted-foreground">
        {display === 'carousel' ? <GalleryHorizontal className="size-3.5 shrink-0" /> : <LayoutGrid className="size-3.5 shrink-0" />}
        <span className="truncate">{title}</span>
        <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">{count} image{count === 1 ? '' : 's'}</Badge>
        <Badge variant="outline" className="h-5 px-1.5 text-[11px]">{display === 'carousel' ? 'Carousel' : 'Grid'}</Badge>
      </figcaption>
      {count === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 px-4 py-8 text-center">
          <ImagePlus className="size-6 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">No images yet{readOnly ? '' : ': drop images here or choose them'}</p>
          {!readOnly && <Button type="button" size="sm" variant="outline" onClick={onEdit}>Add images</Button>}
        </div>
      ) : (
        <div className={cn('p-2', display === 'carousel' ? 'flex gap-2 overflow-x-auto [scrollbar-width:thin]' : 'grid grid-cols-3 gap-1.5 sm:grid-cols-4')}>
          {shown.map((img, i) => {
            const ref = (img.asset as Obj)._ref as string
            const caption = typeof img.caption === 'string' ? img.caption : ''
            const alt = typeof img.alt === 'string' ? img.alt : ''
            return (
              <div key={String(img._key ?? i)} className={cn('relative overflow-hidden rounded-md border bg-muted', display === 'carousel' ? 'aspect-[4/3] w-40 shrink-0' : 'aspect-square')}>
                <GalleryThumb image={img} assetRef={ref} alt={alt} />
                {i === shown.length - 1 && more > 0 && <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-sm font-medium text-white">+{more}</span>}
                {caption && !(i === shown.length - 1 && more > 0) && <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-1.5 pt-3 pb-1 text-[10px] text-white">{caption}</span>}
              </div>
            )
          })}
        </div>
      )}
      {over && <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-primary/10 text-sm font-medium">Drop to add to this gallery</div>}
    </figure>
  )
}

export function TablePreview({ value, title, onEdit, readOnly }: { value: Obj; title: string; onEdit: () => void; readOnly?: boolean }) {
  const { rows, width, headerRow, caption } = tableOf(value)
  const shownRows = rows.slice(0, MAX_ROWS)
  const cols = Math.min(width, MAX_COLS)
  return (
    <div className="overflow-hidden rounded-lg border bg-card" data-testid="pt-table-preview">
      <div className="flex min-w-0 items-center gap-2 border-b px-3 py-1.5 pr-28 text-xs text-muted-foreground">
        <Table2 className="size-3.5 shrink-0" /><span className="truncate">{caption || title}</span>
        {rows.length > 0 && <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">{rows.length} × {width}</Badge>}
      </div>
      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 px-4 py-6 text-center">
          <p className="text-sm text-muted-foreground">Empty table</p>
          {!readOnly && <Button type="button" size="sm" variant="outline" onClick={onEdit}>Fill in the table</Button>}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <tbody>
              {shownRows.map((r, i) => {
                const head = headerRow && i === 0
                const Cell = head ? 'th' : 'td'
                return (
                  <tr key={i} className={cn(i > 0 && 'border-t', head && 'bg-muted/50')}>
                    {r.slice(0, cols).map((c, j) => <Cell key={j} scope={head ? 'col' : undefined} className={cn('max-w-48 truncate border-l px-3 py-1.5 text-left first:border-l-0', head ? 'font-medium' : 'font-normal')}>{c || ' '}</Cell>)}
                    {width > cols && <td className="border-l px-2 text-muted-foreground" aria-label={`${width - cols} more columns`}>…</td>}
                  </tr>
                )
              })}
            </tbody>
          </table>
          {rows.length > MAX_ROWS && <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">+ {rows.length - MAX_ROWS} more row{rows.length - MAX_ROWS === 1 ? '' : 's'}</p>}
        </div>
      )}
    </div>
  )
}

export function EmbedPreview({ value, title, onEdit, readOnly }: { value: Obj; title: string; onEdit: () => void; readOnly?: boolean }) {
  const url = typeof value?.url === 'string' ? value.url : ''
  if (!url) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed bg-muted/30 px-4 py-8 text-center" data-testid="pt-embed-preview">
        <Link2 className="size-6 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">{title}: no link yet</p>
        {!readOnly && <Button type="button" size="sm" variant="outline" onClick={onEdit}>Paste a link</Button>}
      </div>
    )
  }
  if (isSocialProvider(value.provider)) return <div data-testid="pt-embed-preview" data-provider={value.provider}><SocialCard value={value as EmbedValue} compact /></div> // TES-388
  const provider = providerLabel(value.provider, url)
  const thumbUrl = typeof value.thumbnailUrl === 'string' && /^https:\/\//.test(value.thumbnailUrl) ? value.thumbnailUrl : ''
  return (
    <div className="flex min-h-20 flex-col gap-3 rounded-lg border bg-card p-3 pr-28 max-sm:pr-3 sm:flex-row" data-testid="pt-embed-preview" data-provider={value.provider ?? ''}>
      <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-md border bg-muted sm:w-40">
        {thumbUrl ? <img src={thumbUrl} alt="" draggable={false} loading="lazy" referrerPolicy="no-referrer" className="size-full object-cover" /> : <Link2 className="absolute inset-0 m-auto size-6 text-muted-foreground" />}
        {thumbUrl && /youtube|vimeo/i.test(String(value.provider)) && <span className="absolute inset-0 m-auto flex size-9 items-center justify-center rounded-full bg-black/60 text-white"><Play className="size-4 fill-current" /></span>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{provider || title}</p>
        <p className="line-clamp-2 text-sm font-medium">{typeof value.title === 'string' && value.title ? value.title : url}</p>
        <p className="truncate text-xs text-muted-foreground">{url}</p>
      </div>
    </div>
  )
}

export function VideoBlockPreview({ value, title, onEdit, readOnly }: { value: Obj; title: string; onEdit: () => void; readOnly?: boolean }) {
  const f = useForm()
  const v = videoOf(value)
  const posterUrl = useRefUrl(f.pid, f.ds, v.posterRef, 'w=640&auto=format') // TES-452: private posters are signed
  if (!v.source) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed bg-muted/30 px-4 py-8 text-center" data-testid="pt-video-preview">
        <Film className="size-6 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">{title}: no video yet</p>
        {!readOnly && <Button type="button" size="sm" variant="outline" onClick={onEdit}>Choose a video</Button>}
      </div>
    )
  }
  const poster = (v.posterRef && posterUrl) || v.thumbnailUrl || ''
  return (
    <div className="flex min-h-20 flex-col gap-3 rounded-lg border bg-card p-3 pr-28 max-sm:pr-3 sm:flex-row" data-testid="pt-video-preview" data-source={v.source}>
      <div className="relative aspect-video w-full shrink-0 overflow-hidden rounded-md border bg-muted sm:w-40">
        {poster ? <img src={poster} alt="" draggable={false} loading="lazy" referrerPolicy="no-referrer" className="size-full object-cover" /> : <Film className="absolute inset-0 m-auto size-6 text-muted-foreground" />}
        <span className="absolute inset-0 m-auto flex size-9 items-center justify-center rounded-full bg-black/60 text-white"><Play className="size-4 fill-current" /></span>
        {v.duration && <span className="absolute right-1 bottom-1 rounded bg-black/70 px-1 font-mono text-[10px] text-white tabular-nums">{v.duration}</span>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{v.sourceName}</p>
        <p className="line-clamp-2 text-sm font-medium">{v.title}</p>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          {typeof value?.url === 'string' && value.url && <span className="max-w-full truncate">{value.url}</span>}
          {v.tracks > 0 && <Badge variant="secondary" className="h-5 gap-1 px-1.5 text-[11px]"><Captions className="size-3" />{v.tracks} track{v.tracks === 1 ? '' : 's'}</Badge>}
          {!value?.alt && <span className="text-amber-700 dark:text-amber-400">No alt text</span>}
        </div>
      </div>
    </div>
  )
}
