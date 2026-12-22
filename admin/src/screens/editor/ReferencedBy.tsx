// The editor header's "Referenced by" popover, for every type. TES-482: it lists the backlinks of the document (the
// same data as a Notion-style page's Backlinks section: GET /data/backlinks) with how each one links here: the
// reference field or page property, a mention or a link in the text.
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { Link2, Loader2, Waypoints } from 'lucide-react'
import { useBacklinks, useReferenceCount } from '@/lib/links'
import { useProject } from '@/lib/project'
import { mapPath } from '@/lib/relations' // TES-911
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { BacklinkRow } from './Backlinks'
import { ErrorState } from '@/components/app/StateScreen' // TES-808

export function ReferencedBy({ id, ids, title, open: openProp, onOpenChange }: { id: string; /** Ids from the document's info (shown as the count until the backlinks arrive). */ ids: string[]; title?: string
  /** TES-517: the editor opens the panel from its document menu on a phone. */ open?: boolean; onOpenChange?: (o: boolean) => void }) {
  const p = useProject()
  const [own, setOwn] = useState(false)
  const open = openProp ?? own
  const setOpen = onOpenChange ?? setOwn
  // One request per opened document, shared with the Backlinks section: mentions and links in text count too.
  const q = useBacklinks(id)
  const list = useMemo(() => (q.data?.pages ?? []).flatMap((pg) => pg.backlinks), [q.data])
  const count = useReferenceCount(id, ids)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip><TooltipTrigger asChild><PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-1.5 px-2 text-muted-foreground" aria-label={`Referenced by ${count} document${count === 1 ? '' : 's'}`} data-testid="referenced-by"><Link2 />{count > 0 && <span className="tabular-nums">{count}</span>}</Button>
      </PopoverTrigger></TooltipTrigger><TooltipContent>Referenced by</TooltipContent></Tooltip>
      <PopoverContent align="end" className="w-88 max-w-[calc(100vw-2rem)] gap-0 p-0" data-testid="referenced-by-popover">
        <div className="border-b px-3 py-2.5">
          <p className="text-sm font-medium">Referenced by</p>
          <p className="text-xs text-muted-foreground">{count ? 'Documents that link here, and how. A reference field of a published document blocks unpublish and delete; mentions and links in text do not.' : 'No other document points to this one.'}</p>
        </div>
        {q.isLoading ? <div className="flex justify-center p-4"><Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading" /></div>
          : q.error ? <ErrorState size="compact" framed={false} className="p-3" title="Could not load the list" error={q.error} onRetry={() => q.refetch()} />
          : list.length > 0 && (
            <div className="max-h-80 overflow-y-auto p-1.5">
              <ul aria-label="Documents that link here">{list.map((b) => <li key={b.id}><BacklinkRow b={b} title={title} showType /></li>)}</ul>
              {q.hasNextPage && <Button type="button" variant="ghost" size="sm" className="mt-1 w-full text-muted-foreground" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>{q.isFetchingNextPage && <Loader2 className="animate-spin" />}Show more</Button>}
            </div>
          )}
        <div className="border-t p-1.5"><Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground" asChild><Link to={mapPath(p.to, id)} data-testid="show-on-map"><Waypoints />Show on the relation map</Link></Button></div>
      </PopoverContent>
    </Popover>
  )
}
