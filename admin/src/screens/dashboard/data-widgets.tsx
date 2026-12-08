// TES-725: the generic widgets of the project dashboard. Each placed one has its own settings (useWidgetItem):
//   View   a shared saved view in its own layout (table, board, list, gallery, calendar, timeline, map, chart): the
//          linked view of pages (fields/pt/LinkedView.tsx), read with the person's access, in this card
//   Query  a saved view's documents as a number, a list, a table or a chart, from the widget's server data provider
//          (src/dashboards/widgets/project.ts), the same an agent reads with get_widget_data; nobody types a query
//   Text   a note in Markdown (./TextMarkdown.tsx, loaded with the first Text widget)
// A widget whose view is gone, or one the person cannot read, says so without telling which.
import { lazy, Suspense } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChartColumn, Database, EyeOff, Hash, List, StickyNote, Table2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { display } from '@/lib/preview'
import { docPath } from '@/lib/links'
import { useWidgetData, useWidgetItem } from '@/lib/dashboards'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusBadge } from '@/components/app/common'
import { WidgetCard, widgetRowLinkClass } from '@/components/dashboard/WidgetCard'
import { linkedViewKey, viewsApi } from '@/screens/pages/api'
import { DATE_LOCALE } from '@/lib/time'

const LinkedView = lazy(() => import('@/fields/pt/LinkedView'))
const TextMarkdown = lazy(() => import('./TextMarkdown'))

type Settings = { settings?: Record<string, unknown> }
const viewId = (s?: Record<string, unknown>) => (typeof s?.view === 'string' ? s.view : '')
/** Where the full view opens: its type's list with the view as the open tab. */
const viewHref = (to: (...s: string[]) => string, type: string, id: string) => `${to('content', type)}?view=${encodeURIComponent(id)}`
const unavailable = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.code === 'invalid_widget_settings')
const NOT_AVAILABLE = 'This view is not available. It was deleted, or you cannot open it.'

/** A shared saved view in its own layout. */
export function ViewWidget({ settings }: Settings) {
  const p = useProject()
  const item = useWidgetItem()
  const id = viewId(settings)
  const q = useQuery({ queryKey: linkedViewKey(p.pid, p.ds, id), queryFn: () => viewsApi(p).get(id), enabled: !!id, staleTime: 30_000, retry: false })
  const view = q.data
  const readable = !!view && p.canReadType(view.type)
  return (
    <WidgetCard id="dashboard-view" title={item?.title || view?.name || 'View'} icon={Database} flush
      link={readable ? { to: viewHref(p.to, view.type, view.id), label: 'Open' } : undefined}
      loading={q.isLoading && 4} error={q.error && !unavailable(q.error) ? q.error : undefined} onRetry={() => q.refetch()}
      empty={!id || unavailable(q.error) || (view && !readable) ? <span className="inline-flex items-center gap-2" data-testid="dashboard-view-unavailable"><EyeOff className="size-4" aria-hidden />{id ? NOT_AVAILABLE : 'No view chosen yet. A project admin picks one in Edit dashboard.'}</span> : undefined}>
      {readable && (
        <div className="min-w-0" data-testid="dashboard-view-body">
          <Suspense fallback={<div className="h-40 animate-pulse bg-muted/40" aria-busy="true" aria-label="Loading the view" />}>
            <LinkedView view={id} onEdit={() => {}} readOnly bare />
          </Suspense>
        </div>
      )}
    </WidgetCard>
  )
}

interface QueryRow { id: string; title: string; status?: 'draft' | 'changed' | 'published'; values?: Record<string, unknown> }
interface QueryData {
  view: { id: string; name: string; type: string; kind: string }
  display: 'number' | 'list' | 'table' | 'chart'
  total: number | null
  rows?: QueryRow[]
  columns?: string[]
  chart?: { by: string; measure: 'count' | 'sum'; sum?: string; buckets: { label: string; count: number; sum?: number }[]; total: number; other?: number } | null
  hint?: string
}
const DISPLAY_ICON = { number: Hash, list: List, table: Table2, chart: ChartColumn } as const

/** A saved view's documents as a number, a list, a table or a chart. */
export function QueryWidget({ settings }: Settings) {
  const p = useProject()
  const item = useWidgetItem()
  const q = useWidgetData<QueryData>('project', p.pid, 'query', { dataset: p.ds, enabled: !!viewId(settings) })
  const d = q.data
  const typeDef = d ? p.schema.types.find((t) => t.name === d.view.type) : undefined
  const unit = (n: number) => `${typeDef?.editor?.mode === 'document' ? 'page' : 'document'}${n === 1 ? '' : 's'}`
  const fieldLabel = (name: string) => {
    const f = (typeDef as { fields?: { name: string; title?: string }[] } | undefined)?.fields?.find((x) => x.name === name)
    return f?.title ?? name.replace(/^_/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase())
  }
  const Icon = DISPLAY_ICON[d?.display ?? (settings?.display as keyof typeof DISPLAY_ICON) ?? 'number'] ?? Hash
  const title = item?.title || d?.view.name || 'Query'
  const gone = !viewId(settings) || unavailable(q.error)
  return (
    <WidgetCard id="dashboard-query" title={title} icon={Icon} flush={d?.display === 'list' || d?.display === 'table'}
      link={d ? { to: viewHref(p.to, d.view.type, d.view.id), label: 'Open' } : undefined}
      loading={q.isLoading && 3} error={q.error && !gone ? q.error : undefined} onRetry={() => q.refetch()}
      empty={gone ? <span className="inline-flex items-center gap-2" data-testid="dashboard-query-unavailable"><EyeOff className="size-4" aria-hidden />{viewId(settings) ? NOT_AVAILABLE : 'No view chosen yet.'}</span>
        : d && d.display !== 'number' && d.display !== 'chart' && !d.rows?.length ? `No ${unit(0)} match ${d.view.name}.` : undefined}>
      {d && <QueryBody d={d} unit={unit} fieldLabel={fieldLabel} />}
    </WidgetCard>
  )
}

function QueryBody({ d, unit, fieldLabel }: { d: QueryData; unit: (n: number) => string; fieldLabel: (f: string) => string }) {
  const p = useProject()
  if (d.display === 'number') {
    return (
      <p className="flex items-baseline gap-2" data-testid="dashboard-query-number">
        <span className="text-3xl font-semibold tabular-nums tracking-tight">{(d.total ?? 0).toLocaleString()}</span>
        <span className="text-sm text-muted-foreground">{unit(d.total ?? 0)}</span>
      </p>
    )
  }
  if (d.display === 'chart') {
    const c = d.chart
    if (!c) return <p className="text-sm text-muted-foreground">{d.hint ?? 'This chart cannot be drawn.'}</p>
    const value = (b: { count: number; sum?: number }) => (c.measure === 'sum' ? b.sum ?? 0 : b.count)
    const max = Math.max(1, ...c.buckets.map(value))
    const measure = c.measure === 'sum' && c.sum ? `Sum of ${fieldLabel(c.sum)}` : unit(2).replace(/^./, (x) => x.toUpperCase())
    return (
      <figure className="space-y-2" data-testid="dashboard-query-chart">
        <figcaption className="text-xs text-muted-foreground">{measure} by {fieldLabel(c.by)}</figcaption>
        {!c.buckets.length ? <p className="text-sm text-muted-foreground">Nothing to count yet.</p> : (
          <ul className="space-y-1.5">
            {c.buckets.map((b, i) => (
              <li key={i} className="grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-2 text-sm">
                <span className="truncate" title={b.label}>{b.label}</span>
                <span className="h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden><span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max(2, (value(b) / max) * 100)}%` }} /></span>
                <span className="tabular-nums text-muted-foreground">{value(b).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        )}
      </figure>
    )
  }
  const rows = d.rows ?? []
  const href = (r: QueryRow) => docPath(p.to, d.view.type, r.id)
  if (d.display === 'list') {
    return (
      <ul className="divide-y" data-testid="dashboard-query-list">
        {rows.map((r) => (
          <li key={r.id}>
            <Link to={href(r)} className={widgetRowLinkClass}>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{r.title || r.id}</span>
              {r.status && <StatusBadge compact status={r.status} />}
            </Link>
          </li>
        ))}
        {(d.total ?? 0) > rows.length && <li className="px-4 py-2 text-xs text-muted-foreground sm:px-5">{((d.total ?? 0) - rows.length).toLocaleString()} more</li>}
      </ul>
    )
  }
  const columns = d.columns ?? []
  return (
    <div className="overflow-x-auto" data-testid="dashboard-query-table">
      <table className="w-full min-w-0 text-sm">
        <thead className="text-left text-xs text-muted-foreground">
          <tr className="border-b"><th scope="col" className="px-4 py-2 font-medium sm:px-5">Title</th>{columns.map((c) => <th key={c} scope="col" className="px-3 py-2 font-medium">{fieldLabel(c)}</th>)}</tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="max-w-[16rem] truncate px-4 py-2 sm:px-5"><Link to={href(r)} className="font-medium hover:underline focus-visible:underline focus-visible:outline-none">{r.title || r.id}</Link></td>
              {columns.map((c) => <td key={c} className="max-w-[12rem] truncate px-3 py-2 text-muted-foreground">{cellText(r.values?.[c], p.defaultLocale)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** A stored value as short text: text, numbers, yes or no, dates, a translated field in the default language, lists. */
function cellText(v: unknown, locale: string): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (typeof v === 'number') return v.toLocaleString()
  if (typeof v === 'string') return /^\d{4}-\d{2}-\d{2}(T|$)/.test(v) ? new Date(v).toLocaleDateString(DATE_LOCALE) : v
  if (Array.isArray(v)) return v.map((x) => cellText(x, locale)).filter((x) => x !== '—').join(', ') || '—'
  if (typeof v === 'object' && '_ref' in (v as object)) return 'Linked'
  return display(v, locale) || '—'
}

/** A note in Markdown. */
export function TextWidget({ settings }: Settings) {
  const text = typeof settings?.text === 'string' ? settings.text : ''
  return (
    <WidgetCard id="dashboard-text" title="Text" icon={StickyNote} empty={!text.trim() ? 'No text yet.' : undefined}>
      <Suspense fallback={<Skeleton className="h-16" />}><TextMarkdown text={text} /></Suspense>
    </WidgetCard>
  )
}
