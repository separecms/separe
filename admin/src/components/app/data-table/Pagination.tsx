// 0.32 (TES-362, TES-364): the pager under a DataTable: first, previous, page numbers, next, last, page size and the
// "51–100 of 1,234" range. Usable on its own for lists that are not tables (cards, grids). TES-824: it hides when
// everything fits on one page and no smaller page size would split it (the list's own count says how many there are).
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'

const nf = new Intl.NumberFormat('en')

/** Page numbers to show around the current one, with `null` for a gap: 1 … 4 5 [6] 7 8 … 20. */
export function pageWindow(page: number, pages: number, around = 1): (number | null)[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1)
  const out: (number | null)[] = [1]
  const from = Math.max(2, page - around), to = Math.min(pages - 1, page + around)
  if (from > 2) out.push(from === 3 ? 2 : null)
  for (let i = from; i <= to; i++) out.push(i)
  if (to < pages - 1) out.push(to === pages - 2 ? pages - 1 : null)
  out.push(pages)
  return out
}

export function Pagination({ page, pageSize, total, pageSizes, onPage, onPageSize, itemLabel = 'rows', className, busy }: {
  page: number; pageSize: number
  /** Total rows matching the filters; undefined while unknown (the pager shows only previous / next then). */
  total: number | undefined
  pageSizes?: number[]
  onPage: (page: number) => void
  onPageSize?: (size: number) => void
  /** Plural noun for the range text: "51–100 of 1,234 requests". */
  itemLabel?: string
  className?: string
  busy?: boolean
}) {
  const pages = total === undefined ? undefined : Math.max(1, Math.ceil(total / pageSize))
  if (pages === 1 && page === 1 && total! <= Math.min(pageSize, ...(onPageSize && pageSizes ? pageSizes : []))) return null
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1
  const to = total === undefined ? page * pageSize : Math.min(total, page * pageSize)
  const last = pages ?? page + 1
  const btn = 'size-8 tabular-nums'
  return (
    <nav aria-label="Pagination" className={cn('flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs text-muted-foreground', className)} aria-busy={busy || undefined}>
      <p className="tabular-nums" aria-live="polite">
        {total === undefined ? `Page ${nf.format(page)}` : total === 0 ? `No ${itemLabel}` : <><span className="font-medium text-foreground">{nf.format(from)}–{nf.format(to)}</span> of {nf.format(total)} {itemLabel}</>}
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {onPageSize && pageSizes && pageSizes.length > 1 && (
          <label className="flex items-center gap-2">
            <span className="hidden sm:inline">Rows per page</span>
            <Select value={String(pageSize)} onValueChange={(v) => onPageSize(Number(v))}>
              <SelectTrigger size="sm" className="h-8 w-[4.75rem] tabular-nums" aria-label="Rows per page"><SelectValue /></SelectTrigger>
              <SelectContent>{pageSizes.map((s) => <SelectItem key={s} value={String(s)} className="tabular-nums">{s}</SelectItem>)}</SelectContent>
            </Select>
          </label>
        )}
        <div className="flex items-center gap-0.5">
          <Button variant="ghost" size="icon-sm" className={btn} disabled={page <= 1} onClick={() => onPage(1)} aria-label="First page" title="First page"><ChevronsLeft /></Button>
          <Button variant="ghost" size="icon-sm" className={btn} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page" title="Previous page"><ChevronLeft /></Button>
          {pages !== undefined && (
            <>
              {/* Phones: "3 / 20"; wider: the page numbers. */}
              <span className="px-1.5 tabular-nums sm:hidden">{nf.format(page)} / {nf.format(pages)}</span>
              <span className="hidden items-center gap-0.5 sm:flex">
                {pageWindow(page, pages).map((n, i) => n === null
                  ? <span key={`gap${i}`} className="w-6 text-center" aria-hidden>…</span>
                  : <Button key={n} variant={n === page ? 'outline' : 'ghost'} size="sm" className={cn('h-8 min-w-8 px-1.5 tabular-nums', n === page && 'font-semibold text-foreground')}
                      aria-label={`Page ${n}`} aria-current={n === page ? 'page' : undefined} onClick={() => n !== page && onPage(n)}>{nf.format(n)}</Button>)}
              </span>
            </>
          )}
          <Button variant="ghost" size="icon-sm" className={btn} disabled={pages !== undefined ? page >= pages : false} onClick={() => onPage(page + 1)} aria-label="Next page" title="Next page"><ChevronRight /></Button>
          {pages !== undefined && <Button variant="ghost" size="icon-sm" className={btn} disabled={page >= last} onClick={() => onPage(last)} aria-label="Last page" title="Last page"><ChevronsRight /></Button>}
        </div>
      </div>
    </nav>
  )
}
