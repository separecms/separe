// TES-522: the gallery layout of a view: cards with a cover image (the view's cover field, else the document's image;
// "none": cards without images), the title and the view's properties, in a grid whose column width follows the card
// size (small, medium, large). The grid fills the width it has, so it works from a 260 px desk pane to a wide screen.
// A card is one link (the whole card opens the document; `data-desk-item` for the desk's arrow keys). TES-533: while
// selecting, a card is one checkbox button (Shift-click selects a range, Ctrl/⌘+A all, Escape stops).
import { Link } from 'react-router'
import { FileText, type LucideIcon } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useRestrictedIds } from '@/lib/sharing' // TES-850
import { AccessMark } from '@/components/sharing/Share' // TES-850: the Restricted / Locked mark, as in the list and the page tree
import { useRefUrl, sized } from '@/lib/forms'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { Checkbox } from '@/components/ui/checkbox'
import { RowStatus } from '@/components/app/common'
import { isEmptyValue } from '@/fields/properties'
import { CellValue } from './CellValue'
import type { ViewField } from './fields'
import type { ListItem, ListViewProps } from './ListView'
import { CARD_SIZES, NO_COVER, type CardSize } from './model'
import { CommentCount } from '@/components/comments/CommentCount' // TES-521
import { ListPresence } from '@/components/realtime/Presence' // TES-592

export function GalleryView({ items, columns, cardSize, cover, loading, selected, hrefFor, iconOf, footer, empty, selecting }: {
  items: ListItem[]; columns: ViewField[]; cardSize?: CardSize | null; cover?: string | null; loading: boolean; selected?: string
  hrefFor: (id: string) => string; iconOf: (type: string) => LucideIcon; footer?: React.ReactNode; empty?: React.ReactNode; selecting?: ListViewProps['selecting']
}) {
  const size = CARD_SIZES.find((c) => c.id === (cardSize ?? 'medium')) ?? CARD_SIZES[1]
  const images = cover !== NO_COVER
  const p = useProject()
  const marks = useRestrictedIds(p.pid, p.ds)
  const grid = { gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${size.min}px), 1fr))` }
  if (loading && !items.length) {
    return <div className="grid gap-3 p-3" style={grid} aria-busy="true">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className={images ? 'aspect-[4/3]' : 'h-20'} />)}</div>
  }
  if (!items.length) return <>{empty}</>
  return (
    <div className="p-3">
      <ul role="list" aria-label="Documents" className="grid gap-3" style={grid} data-testid="view-gallery" data-card-size={size.id}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && selecting) { e.preventDefault(); selecting.stop() }
          if (e.key.toLowerCase() === 'a' && (e.metaKey || e.ctrlKey) && selecting?.selectAll) { e.preventDefault(); selecting.selectAll() }
        }}>
        {items.map((r) => {
          const Icon = iconOf(r.type)
          const picked = selecting?.picked.has(r.id)
          const shown = columns.filter((c) => r.values && !isEmptyValue(r.values[c.id]) && !(c.field?.type === 'boolean' && r.values[c.id] !== true))
          return (
            <li key={r.id} className={cn('group/card relative flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card shadow-xs transition-shadow hover:shadow-md', (picked || (!selecting && selected === r.id)) && 'ring-2 ring-ring/50')} data-testid="gallery-card" data-id={r.id}>
              {selecting && <Checkbox checked={!!picked} tabIndex={-1} aria-hidden className="pointer-events-none absolute top-2 left-2 z-10 bg-background shadow-xs" />}
              {images && (
                <div className="relative aspect-[16/10] overflow-hidden border-b bg-muted/50">
                  {r.media ? <Cover media={r.media} width={size.min * 2} />
                    : <span className="flex size-full items-center justify-center text-muted-foreground/70">{r.icon ? <span className="text-4xl leading-none" aria-hidden>{r.icon}</span> : <Icon className="size-8" aria-hidden />}</span>}
                </div>
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-2.5">
                <div className="flex min-w-0 items-start gap-1.5">
                  {!images && (r.icon ? <span className="text-[15px] leading-5" aria-hidden>{r.icon}</span> : <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />)}
                  {selecting
                    ? <button type="button" role="checkbox" aria-checked={!!picked} data-desk-item="" onClick={(e) => selecting.toggle(r.id, e.shiftKey)} onMouseDown={(e) => { if (e.shiftKey) e.preventDefault() }}
                        className="min-w-0 flex-1 text-left text-sm font-medium break-words outline-none after:absolute after:inset-0 after:z-10 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring/60">
                        {r.title || <span className="font-normal text-muted-foreground italic">Untitled</span>}
                      </button>
                    : <Link to={hrefFor(r.id)} data-desk-item="" aria-current={selected === r.id ? 'page' : undefined}
                        className="min-w-0 flex-1 text-sm font-medium break-words outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring/60">
                        {r.title || <span className="font-normal text-muted-foreground italic">Untitled</span>}
                      </Link>}
                  <span className="mt-1 flex shrink-0 items-center gap-1 empty:hidden"><AccessMark mark={marks.get(r.id)} testid="card" /></span>
                  {!selecting && <ListPresence id={r.id} className="mt-0.5" />}{/* TES-592: who is in it */}
                  <CommentCount id={r.id} className="mt-1" />{/* TES-521 */}
                  {r.status && !columns.some((c) => c.status) && <span className="mt-1.5"><RowStatus status={r.status} /></span>}
                </div>
                {shown.length > 0 && (
                  <div className="flex flex-col gap-1 text-[13px]">
                    {shown.map((c) => <div key={c.id} className="flex min-w-0 items-center gap-1.5 overflow-hidden" title={c.label}><CellValue vf={c} value={r.values![c.id]} /></div>)}
                  </div>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      {footer}
    </div>
  )
}

/** A card's cover: the image cropped to the card (signed when the dataset is private). */
export function Cover({ media, width }: { media: { ref?: string; url?: string }; width: number }) {
  const p = useProject()
  const signed = useRefUrl(p.pid, p.ds, media.url ? undefined : media.ref)
  const url = media.url || signed
  if (!url) return <Skeleton className="size-full rounded-none" />
  return <img src={sized(url, `w=${width}&h=${Math.round(width * 0.625)}&fit=crop&auto=format`)} alt="" loading="lazy" className="size-full object-cover" data-testid="gallery-cover" />
}
