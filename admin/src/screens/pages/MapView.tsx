// TES-522: the map layout of a view: a pin for each document at the view's geopoint field (an area or a line shows at
// its middle). The map is the map field's own (fields/GeopointMap.tsx: MapLibre, the project's style from Settings ›
// Media, its own chunk); a pin opens its document on click, Enter or Space. The list of places under the map is the
// same documents as links (the keyboard and screen reader path, and the fallback when the browser cannot draw the map).
import { lazy, Suspense, useMemo } from 'react'
import { Link, useNavigate } from 'react-router'
import { MapPinned } from 'lucide-react'
import { useProject } from '@/lib/project'
import { resolveMapStyle, type Pos } from '@/lib/geometry'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/app/common'
import { PageStatus } from './PageStatus'
import { LayoutNotes, layoutField, useWidth, type LayoutViewProps } from './layoutParts'

const GeopointMap = lazy(() => import('@/fields/GeopointMap'))

export function MapView({ s, b, hrefFor, label }: LayoutViewProps) {
  const p = useProject()
  const navigate = useNavigate()
  const [ref, width] = useWidth<HTMLDivElement>()
  const compact = width > 0 && width < 640
  const { rows, first, rowsQ } = b
  const field = layoutField(s, s.draft?.geo)
  const settings = p.project.settings.map
  const style = useMemo(() => resolveMapStyle(settings), [settings?.style, settings?.apiKey, settings?.attribution]) // eslint-disable-line react-hooks/exhaustive-deps
  const pinned = useMemo(() => rows.filter((r) => r.point), [rows])
  const positions = useMemo<Pos[]>(() => pinned.map((r) => [r.point!.lng, r.point!.lat]), [pinned])
  const labels = useMemo(() => pinned.map((r) => `${r.title || 'Untitled'}: open the document`), [pinned])
  const fitKey = useMemo(() => pinned.map((r) => r._id).join(','), [pinned])
  const what = field?.label.toLowerCase() ?? 'location'

  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-y-auto" data-testid="view-map">
      <LayoutNotes missing={first?.missing} what={what} truncated={!!first?.next} loaded={rows.length} />
      {rowsQ.isLoading ? (
        <div className="space-y-2 px-3 pt-2 sm:px-4" aria-busy="true" data-testid="view-map-loading"><Skeleton className={compact ? 'h-64' : 'h-[min(60vh,32rem)]'} /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
      ) : !pinned.length ? (
        <EmptyState icon={MapPinned} className="my-8" title={first?.missing ? `No ${what} to show` : 'Nothing to show on the map'} data-testid="view-map-empty">
          {first?.missing ? `The matching documents have no ${what} yet. Set it on a document and it shows here.` : 'No document matches this view.'}
        </EmptyState>
      ) : (
        <>
          <div className={compact ? 'px-3 pt-2' : 'px-4 pt-2'}>
            <div className={`relative isolate overflow-hidden rounded-lg border bg-muted/40 ${compact ? 'h-64' : 'h-[min(60vh,32rem)]'}`} data-testid="view-map-frame">
              <Suspense fallback={<Skeleton className="size-full rounded-none" />}>
                <GeopointMap style={style} kind="Point" positions={positions} zoom={4} readOnly label={label} labels={labels} fitKey={fitKey}
                  onActivate={(i) => { const r = pinned[i]; if (r) navigate(hrefFor(r._id)) }} />
              </Suspense>
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">Select a pin to open its document.</p>
          </div>
          <ul className="mx-3 my-3 divide-y rounded-lg border sm:mx-4" aria-label={`Places: ${label}`} data-testid="view-map-list">
            {pinned.map((r) => (
              <li key={r._id} data-testid="view-map-place" data-id={r._id}>
                <Link to={hrefFor(r._id)} className="flex min-w-0 items-center gap-3 px-3 py-2 text-sm outline-none hover:bg-accent/60 focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset">
                  <MapPinned className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{r.title || 'Untitled'}</span>
                    {r.subtitle && <span className="block truncate text-xs text-muted-foreground">{r.subtitle}</span>}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums max-sm:hidden">{r.point!.lat.toFixed(4)}, {r.point!.lng.toFixed(4)}</span>
                  <PageStatus status={r.status} />
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
