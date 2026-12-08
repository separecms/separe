// The media of a Notion-style page, listed under it: every image, video, audio file, attachment and embedded link the
// document holds. It is read from the open document (page-media.ts), so it follows every edit; the names, kinds and
// sizes come from the asset documents.
import { useMemo, useState } from 'react'
import { Link as RouterLink } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, ExternalLink, FileText, Film, Link2, LocateFixed, Music } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ImageLightbox, assetLightboxImage } from '@/components/media/ImageLightbox'
import { cn } from '@/lib/utils'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { formatBytes } from '@/lib/format'
import { isPrivateRef } from '@/lib/forms'
import { safeHref } from '@/lib/urls'
import { useStoredState } from '@/lib/hooks'
import { RefImage } from '@/components/media/RefImage'
import type { AssetDoc } from '@/lib/types'
import { pageMedia, pageMediaSummary, type PageMediaItem } from './page-media'

const ICON = { image: FileText, video: Film, audio: Music, file: FileText, link: Link2 } as const
const KIND = { image: 'Image', video: 'Video', audio: 'Audio', file: 'File', link: 'Link' } as const
const host = (url: string) => { try { return new URL(url).host.replace(/^www\./, '') } catch { return url } }

export function PageMedia({ doc }: { doc: Record<string, unknown> }) {
  const p = useProject()
  const items = useMemo(() => pageMedia(doc), [doc])
  const refs = useMemo(() => items.flatMap((i) => (i.ref ? [i.ref] : [])).sort(), [items])
  const [open, setOpen] = useStoredState('pageMedia.open', true)
  const assets = useQuery({
    queryKey: [...qk.assets(p.pid, p.ds), 'page-media', refs.join(',')], enabled: refs.length > 0 && open, staleTime: 60_000, placeholderData: (prev) => prev,
    queryFn: () => p.papi.query<AssetDoc[]>(p.ds, '*[_id in $ids]{ _id, _type, originalFilename, title, mimeType, extension, size, metadata{ dimensions } }', { ids: refs }, 'raw', 'studio.editor.pageMedia'),
  })
  const byId = useMemo(() => new Map((assets.data ?? []).map((a) => [a._id, a])), [assets.data])
  // A click on an image opens it large, with the page's other images a key press away.
  const images = useMemo(() => items.filter((i) => i.kind === 'image' && i.ref), [items])
  const [large, setLarge] = useState<string | null>(null)
  const nameOf = (i: PageMediaItem) => byId.get(i.ref!)?.title || byId.get(i.ref!)?.originalFilename || i.label || 'Image'
  const shown = images.findIndex((i) => i.id === large)
  if (!items.length) return null
  return (
    <section aria-labelledby="page-media-title" className="mx-auto w-full max-w-[61rem] px-4 pb-8 sm:px-10" data-testid="page-media">
      <div className="border-t pt-4">
        <h2 id="page-media-title" className="text-sm font-semibold">
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="page-media-list" data-testid="page-media-toggle"
            className="-ml-1.5 flex items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
            <ChevronRight className={cn('size-4 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
            <span>Media in this page</span>
            <span className="font-normal text-muted-foreground" data-testid="page-media-summary">{pageMediaSummary(items)}</span>
          </button>
        </h2>
      </div>
      {open && (
        <ul id="page-media-list" className="mt-1 grid gap-1 sm:grid-cols-2" aria-label="Media in this page">
          {items.map((i) => <li key={i.id} className="min-w-0"><Row item={i} asset={i.ref ? byId.get(i.ref) : undefined} loading={assets.isLoading} onEnlarge={i.kind === 'image' && i.ref ? () => setLarge(i.id) : undefined} /></li>)}
        </ul>
      )}
      {shown >= 0 && (
        <ImageLightbox images={images.map((i) => assetLightboxImage(p.pid, p.ds, i.ref!, nameOf(i)))} index={shown} onIndex={(n) => setLarge(images[n].id)} onClose={() => setLarge(null)} testId="page-media-lightbox"
          actions={(n) => <Button variant="outline" size="sm" onClick={() => { const it = images[n]; setLarge(null); requestAnimationFrame(() => showInPage(it)) }}><LocateFixed /><span className="hidden sm:inline">Show in the page</span></Button>} />
      )}
    </section>
  )
}

/** Scroll to the block of the text that holds it (the body's blocks carry their key), else to its field. */
function showInPage(item: PageMediaItem) {
  const el = item.blockKey ? document.querySelector(`[data-testid=document-page] [data-block-key="${CSS.escape(item.blockKey)}"]`) : document.querySelector(`[data-testid=document-page] [data-path="${CSS.escape(item.field)}"]`)
  el?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
}

function Row({ item, asset, loading, onEnlarge }: { item: PageMediaItem; asset?: AssetDoc; loading: boolean; /** An image: a click opens it large. */ onEnlarge?: () => void }) {
  const p = useProject()
  const Icon = ICON[item.kind]
  const name = asset?.title || asset?.originalFilename || item.label || (item.url ? host(item.url) : loading ? 'Loading…' : 'Not in the media library')
  const dims = asset?.metadata?.dimensions
  const meta = [KIND[item.kind], asset?.extension?.toUpperCase(), asset ? formatBytes(asset.size) : null, item.kind === 'image' && dims ? `${dims.width} × ${dims.height}` : null,
    item.url && item.label ? host(item.url) : null, item.ref && isPrivateRef(item.ref) ? 'private' : null, item.count > 1 ? `used ${item.count} times` : null].filter(Boolean).join(' · ')
  const show = onEnlarge ?? (() => showInPage(item))
  return (
    <div className="group/media flex min-w-0 items-center gap-1 rounded-md hover:bg-accent/60" data-testid="page-media-item" data-kind={item.kind}>
      <button type="button" onClick={show} title={onEnlarge ? 'View larger' : 'Show in the page'} className="flex min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-1.5 text-left focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
        <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded border bg-muted text-muted-foreground">
          {item.kind === 'image' && item.ref ? <RefImage pid={p.pid} ds={p.ds} assetRef={item.ref} params="w=96&h=96&fit=crop&auto=format" alt="" loading="lazy" className="size-full object-cover" fallback={<Icon className="size-4" />} /> : <Icon className="size-4" />}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-sm">{name}</span>
          <span className="block truncate text-xs text-muted-foreground">{meta}</span>
        </span>
      </button>
      {/* A file of a private document is stored privately and is not in the media library: no link there. */}
      {item.ref && !isPrivateRef(item.ref) ? (
        <RouterLink to={`/p/${p.pid}/${p.ds}/media/${encodeURIComponent(item.ref)}`} aria-label={`Open ${name} in the media library`} title="Open in the media library"
          className="mr-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"><ExternalLink className="size-3.5" /></RouterLink>
      ) : safeHref(item.url) ? (
        <a href={safeHref(item.url)} target="_blank" rel="noreferrer noopener" aria-label={`Open ${name} in a new tab`} title="Open the link"
          className="mr-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"><ExternalLink className="size-3.5" /></a>
      ) : null}
    </div>
  )
}
