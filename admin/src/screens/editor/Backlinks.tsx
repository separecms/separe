// TES-482: the pages that link to the open document. The Backlinks section closes a Notion-style page (after its child
// pages): "N backlinks", grouped by type, each row with how it links here (a property's name, or the sentence around
// the mention with the mention highlighted) and its status; "Show more" pages through the list. Open or collapsed is
// remembered per browser. The Referenced by popover of every type lists the same rows (ReferencedBy.tsx).
// Data: GET /data/backlinks/:dataset/:id (lib/links.ts useBacklinks), refreshed from the live stream.
import { Fragment, useMemo } from 'react'
import { Link } from 'react-router'
import { ChevronRight, FileText, Loader2 } from 'lucide-react'
import { describeError } from '@/lib/api'
import { useStoredState } from '@/lib/hooks'
import { typeIcon } from '@/lib/icons'
import { docPath, useBacklinks, viaLabel, type Backlink, type BacklinkVia } from '@/lib/links'
import { useProject } from '@/lib/project'
import { namedType } from '@/lib/schema'
import { cn } from '@/lib/utils'
import { StatusBadge } from '@/components/app/common'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

/** The snippet around a mention, with the mention (`@Title`) highlighted. */
export function Snippet({ text, title }: { text: string; title?: string }) {
  const needle = title ? `@${title}` : ''
  const at = needle ? text.indexOf(needle) : -1
  if (at < 0) return <>{text}</>
  return <>{text.slice(0, at)}<mark className="rounded bg-primary/10 px-0.5 font-medium text-foreground">{needle}</mark>{text.slice(at + needle.length)}</>
}

/** How one backlink points here: text snippets first, then the properties as small labels. */
export function ViaList({ via, title, className }: { via: BacklinkVia[]; title?: string; className?: string }) {
  const snippets = via.filter((v) => (v.kind === 'mention' || v.kind === 'link') && v.snippet)
  const labels = [...new Set(via.filter((v) => !((v.kind === 'mention' || v.kind === 'link') && v.snippet)).map(viaLabel))]
  return (
    <span className={cn('block min-w-0 space-y-0.5 text-xs text-muted-foreground', className)} data-testid="backlink-via">
      {snippets.slice(0, 2).map((v, i) => <span key={i} className="line-clamp-2 break-words" data-testid="backlink-snippet"><Snippet text={v.snippet!} title={title} /></span>)}
      {snippets.length > 2 && <span className="block">+ {snippets.length - 2} more in the text</span>}
      {labels.length > 0 && <span className="flex flex-wrap gap-1">{labels.map((l) => <span key={l} className="rounded bg-muted px-1.5 py-0.5 leading-none">{l}</span>)}</span>}
    </span>
  )
}

/** A backlink as a row that opens the linking page (at the block that holds the mention or the link). */
export function BacklinkRow({ b, title, showType }: { b: Backlink; title?: string; showType?: boolean }) {
  const p = useProject()
  const t = namedType(p.schema, b.type)
  const Icon = typeIcon(t) ?? FileText
  const block = b.via.find((v) => (v.kind === 'mention' || v.kind === 'link') && v.block)?.block
  return (
    <Link to={docPath(p.to, b.type, b.id, block)} data-testid="backlink-row"
      className="flex items-start gap-2.5 rounded-md px-2 py-2 text-sm transition-colors outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50">
      <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center text-[15px] leading-none" aria-hidden>{b.icon || <Icon className="size-4 text-muted-foreground" />}</span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2"><span className="truncate font-medium">{b.title || 'Untitled'}</span>{showType && <span className="shrink-0 text-xs text-muted-foreground">{t?.title ?? b.type}</span>}</span>
        <ViaList via={b.via} title={title} className="mt-0.5" />
      </span>
      <span className="mt-1.5 shrink-0"><StatusBadge status={b.status} compact /></span>
    </Link>
  )
}

/** Backlinks grouped by type, in the order the types first appear (newest edits first). */
export function groupByType(list: Backlink[]): { type: string; items: Backlink[] }[] {
  const out = new Map<string, Backlink[]>()
  for (const b of list) { const l = out.get(b.type); if (l) l.push(b); else out.set(b.type, [b]) }
  return [...out].map(([type, items]) => ({ type, items }))
}

export function Backlinks({ id, title, afterChildren }: { id: string; /** The open page's title, highlighted in the snippets. */ title?: string; /** The child pages section sits right above. */ afterChildren?: boolean }) {
  const p = useProject()
  const q = useBacklinks(id)
  const [open, setOpen] = useStoredState('backlinks.open', true)
  const list = useMemo(() => (q.data?.pages ?? []).flatMap((pg) => pg.backlinks), [q.data])
  const total = q.data?.pages[0]?.total
  const groups = useMemo(() => groupByType(list), [list])
  const label = total === undefined ? 'Backlinks' : `${total} backlink${total === 1 ? '' : 's'}`
  return (
    <section aria-labelledby="backlinks-title" className={cn('mx-auto w-full max-w-[61rem] px-4 pb-24 sm:px-10', afterChildren && '-mt-16')} data-testid="backlinks">
      <div className="border-t pt-4">
        <h2 id="backlinks-title" className="text-sm font-semibold">
          <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="backlinks-list" data-testid="backlinks-toggle"
            className="-ml-1.5 flex items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none">
            <ChevronRight className={cn('size-4 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden />
            <span data-testid="backlinks-count">{label}</span>
          </button>
        </h2>
      </div>
      {open && (
        <div id="backlinks-list" className="mt-1">
          {q.isLoading ? <div className="space-y-2 pt-1" aria-busy="true">{[0, 1].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
            : q.error ? (
              <div className="flex flex-wrap items-center gap-2 pt-1 text-sm text-destructive" role="alert">
                <span>Could not load the backlinks: {describeError(q.error).title}</span>
                <Button type="button" variant="outline" size="sm" onClick={() => q.refetch()}>Try again</Button>
              </div>
            )
            : list.length === 0 ? <p className="pt-1 text-sm text-muted-foreground" data-testid="backlinks-empty">No page links here yet. Type @ in another page to mention this one, or pick it in a relation.</p>
            : (
              <>
                {groups.map((g) => (
                  <Fragment key={g.type}>
                    <h3 className="px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground">{namedType(p.schema, g.type)?.title ?? g.type}<span className="ml-1.5 tabular-nums">{g.items.length}</span></h3>
                    <ul aria-label={`${namedType(p.schema, g.type)?.title ?? g.type} backlinks`}>
                      {g.items.map((b) => <li key={b.id}><BacklinkRow b={b} title={title} /></li>)}
                    </ul>
                  </Fragment>
                ))}
                {q.hasNextPage && (
                  <Button type="button" variant="ghost" size="sm" className="mt-2 text-muted-foreground" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage} data-testid="backlinks-more">
                    {q.isFetchingNextPage && <Loader2 className="animate-spin" />}Show more
                  </Button>
                )}
              </>
            )}
        </div>
      )}
    </section>
  )
}
