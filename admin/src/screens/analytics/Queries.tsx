// WS-N: GROQ query analytics by fingerprint. TES-358 (0.31): one row per query with a highlighted one-line preview and
// aligned, sortable numbers (runs, errors, p50, p95, max, size, cache, share of query time); presets (Frequent,
// Slowest, Most expensive, Failing) are sorts and filters. 0.32 (TES-362): the shared filters (the search box searches
// the query text), server paging in the shared table, the selected row in the URL; ↑ ↓ (or j k) move, Enter opens
// the query's detail page, → / ← show and hide the formatted query. TES-367: the search covers the query text, the
// fingerprint and the requests that ran the query (path, tag, who, error), or the query text only (?searchIn=text).
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link, Navigate, useLocation } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Sparkles } from 'lucide-react'
import { flatGroq, formatGroq } from '@separecms/groq-format'
import { analyticsKeys, fmtBytes, fmtCount, fmtMs, fmtPct, type QueryStat } from '@/lib/analytics'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { CopyButton, EmptyState } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { cn } from '@/lib/utils'
import { useAnalyticsSource } from './source'
import { ApproximateNote, useExport, useFilters } from './shared'
import { GroqBlock, GroqLine } from './groq'
import { TimeAgo } from '@/components/app/TimeAgo'

const PRESETS: { id: string; label: string; sort: string; failing?: boolean; hint: string }[] = [
  { id: 'frequent', label: 'Frequent', sort: 'count', hint: 'Most runs first' },
  { id: 'slowest', label: 'Slowest', sort: 'p95', hint: 'Highest p95 latency first' },
  { id: 'expensive', label: 'Most expensive', sort: 'expensive', hint: 'Most total time (runs × time) first' },
  { id: 'failing', label: 'Failing', sort: 'errors', failing: true, hint: 'Only queries with errors, most errors first' },
]
const share = (q: QueryStat, totalMs: number) => (totalMs ? (q.totalMs ?? 0) / totalMs : 0)
const errorRate = (q: QueryStat) => (q.count ? q.errors / q.count : 0)
const keyOf = (x: QueryStat) => `${x.project}:${x.fingerprint}`

export function QueriesTab() {
  const src = useAnalyticsSource()
  const { f, query, params, set, clearAll } = useFilters()
  const loc = useLocation()
  const t = useTableState({ defaultSort: 'count' })
  const failing = params.get('failing') === '1'
  const textOnly = params.get('searchIn') === 'text'
  const sel = params.get('sel')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const box = useRef<HTMLDivElement>(null)
  const chars = useQueryChars(box)
  const args = { ...query, ...t.query, failing: failing ? 1 : undefined, searchIn: textOnly ? 'text' : undefined }
  const list = useQuery({ queryKey: analyticsKeys.of(src.key, 'queries', args), queryFn: () => src.api.queries(args), placeholderData: (prev) => prev })
  useExport({ view: 'queries', query: { ...query, sort: t.sort, order: t.order, failing: failing ? 1 : undefined, searchIn: textOnly ? 'text' : undefined }, label: 'Queries' })
  // Old links (insights, bookmarks) with ?fingerprint= open the detail page.
  const legacy = params.get('fingerprint')
  if (legacy) {
    const qs = new URLSearchParams(loc.search)
    qs.delete('fingerprint')
    return <Navigate replace to={{ pathname: src.path('queries', legacy), search: qs.toString() ? `?${qs}` : '' }} />
  }
  const preset = PRESETS.find((p) => p.sort === (t.sort === 'slowest' ? 'p95' : t.sort) && !!p.failing === failing && t.order === 'desc')?.id ?? ''
  const totalMs = list.data?.totalMs ?? 0
  const slow = list.data?.slowQueryMs ?? 200
  const filtered = Object.keys(f.dims).length > 0 || !!f.q || failing
  const toggle = (k: string, v?: boolean) => setOpen((s) => { const n = new Set(s); if (v ?? !n.has(k)) n.add(k); else n.delete(k); return n })
  // The list's sort, preset and page ride along, so the detail page's back link restores them.
  const hrefOf = (x: QueryStat) => {
    const qs = new URLSearchParams(loc.search)
    qs.delete('sel')
    return { pathname: src.path('queries', x.fingerprint), search: qs.toString() ? `?${qs}` : '' }
  }
  const projectName = (x: QueryStat) => (src.instance ? src.projectName?.(x.project) ?? x.project : null)
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    const k = (document.activeElement as HTMLElement | null)?.closest('tr')?.getAttribute('data-key')
    if (!k) return
    e.preventDefault()
    toggle(k, e.key === 'ArrowRight')
  }
  const cols: Column<QueryStat>[] = [
    {
      id: 'query', header: 'Query', primary: true, cell: (x) => (
        <HoverCard openDelay={500} closeDelay={80}>
          <HoverCardTrigger asChild>
            <span className="block min-w-0 max-w-[14rem] @2xl:max-w-[28rem] @5xl:max-w-[44rem]">
              <GroqLine text={x.text || x.sample} max={chars} />
              {/* TES-820: no fingerprint hash here (the query's page shows it); the project, datasets and last run */}
              <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                {[
                  projectName(x) && <span key="p" className="truncate font-medium text-foreground/80">{projectName(x)}</span>,
                  x.datasets.length > 0 && <span key="d" className="truncate">{x.datasets.join(', ')}</span>,
                  x.lastSeen && <TimeAgo key="t" date={x.lastSeen} className="truncate" />,
                  x.textMatch === false && <span key="m" className="truncate" title="The search matched the fingerprint or a request that ran this query (path, tag, who, error), not the query text">matched its requests</span>,
                ].filter(Boolean).flatMap((el, i) => (i ? [<span key={`s${i}`} aria-hidden>·</span>, el] : [el]))}
              </span>
            </span>
          </HoverCardTrigger>
          <HoverCardContent align="start" className="w-[min(40rem,90vw)] p-0"><GroqBlock text={formatGroq(x.text || x.sample)} className="max-h-80" /></HoverCardContent>
        </HoverCard>
      ),
    },
    { id: 'count', header: 'Runs', align: 'right', sortable: true, title: 'Runs in the period', cell: (x) => <span className="font-medium tabular-nums">{fmtCount(x.count)}</span> },
    { id: 'errors', header: 'Errors', align: 'right', sortable: true, showFrom: 'md', title: 'Failed runs and the share of runs that failed', cell: (x) => <ErrorCell q={x} /> },
    { id: 'p50', header: 'p50', align: 'right', sortable: true, showFrom: '4xl', title: 'Median duration', cell: (x) => <span className="tabular-nums">{fmtMs(x.p50)}</span> },
    { id: 'p95', header: 'p95', align: 'right', sortable: true, title: 'One run in twenty takes this long or longer', cell: (x) => <span className={cn('tabular-nums', (x.p95 ?? 0) >= slow && 'font-semibold text-amber-800 dark:text-amber-300')}>{fmtMs(x.p95)}</span> },
    { id: 'max', header: 'Max', align: 'right', sortable: true, showFrom: '5xl', title: 'Slowest run', cell: (x) => <span className="tabular-nums">{fmtMs(x.maxMs)}</span> },
    { id: 'size', header: 'Size', align: 'right', sortable: true, showFrom: '5xl', title: 'Average result size', cell: (x) => <span className="tabular-nums">{fmtBytes(x.avgBytes)}</span> },
    { id: 'cache', header: 'Cache', align: 'right', sortable: true, showFrom: '2xl', title: 'Share of runs answered from the query cache', cell: (x) => <span className="tabular-nums">{fmtPct(x.cacheHitRatio, 0)}</span> },
    { id: 'expensive', header: 'Time', align: 'right', sortable: true, showFrom: '3xl', title: 'Share of all query time in the period (runs × duration)', cell: (x) => <ShareBar value={share(x, totalMs)} /> },
    {
      id: 'expand', header: <span className="sr-only">Full query</span>, align: 'right', width: '2.5rem', cell: (x) => (
        <Button type="button" variant="ghost" size="icon-xs" aria-expanded={open.has(keyOf(x))} aria-label={open.has(keyOf(x)) ? 'Hide the full query' : 'Show the full query'} onClick={() => toggle(keyOf(x))}>
          <ChevronRight className={cn('transition-transform', open.has(keyOf(x)) && 'rotate-90')} />
        </Button>
      ),
    },
  ]
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup type="single" variant="outline" size="sm" value={preset} aria-label="Views"
          onValueChange={(v) => { const p = PRESETS.find((x) => x.id === v); if (p) set({ sort: p.sort === 'count' ? null : p.sort, order: null, failing: p.failing ? '1' : null, sel: null, page: null }) }}>
          {PRESETS.map((p) => <ToggleGroupItem key={p.id} value={p.id} className="px-2.5 text-xs" title={p.hint}>{p.label}</ToggleGroupItem>)}
        </ToggleGroup>
        <div className="flex items-center gap-1.5">
          <span id="queries-search-in" className="text-xs text-muted-foreground">Search in</span>
          <ToggleGroup type="single" variant="outline" size="sm" value={textOnly ? 'text' : 'all'} aria-labelledby="queries-search-in"
            onValueChange={(v) => { if (v) set({ searchIn: v === 'text' ? 'text' : null, sel: null, page: null }) }}>
            <ToggleGroupItem value="all" className="px-2.5 text-xs" title="The query text, fingerprints and the requests that ran the query (path, tag, who, error)">Everywhere</ToggleGroupItem>
            <ToggleGroupItem value="text" className="px-2.5 text-xs" title="Only the GROQ text of the query">Query text</ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>
      <ApproximateNote items={list.data?.approximate} />
      <div ref={box} onKeyDown={onKey}>
        <DataTable label="Queries" columns={cols} rows={list.data?.items} total={list.data?.total} rowKey={keyOf} state={t}
          loading={list.isLoading} fetching={list.isFetching && !list.isLoading} error={list.error} onRetry={() => list.refetch()} itemLabel="queries" pageKeys
          rowHref={hrefOf} rowProps={(x) => ({ 'data-key': keyOf(x) })} selectedKey={sel} onRowFocus={(x) => sel !== keyOf(x) && set({ sel: keyOf(x) })}
          rowLabel={(x) => `Query ${x.fingerprint}: ${fmtCount(x.count)} runs, p95 ${fmtMs(x.p95)}${x.errors ? `, ${x.errors} errors` : ''}`}
          isExpanded={(x) => open.has(keyOf(x))} renderExpanded={(x) => <Expanded x={x} href={hrefOf(x)} />}
          empty={<EmptyState icon={Sparkles} title={filtered ? 'No query matches these filters' : 'No GROQ queries in this period'}
            action={filtered ? <Button variant="outline" size="sm" onClick={() => clearAll({ failing: null })}>Clear filters</Button> : undefined}>
            {filtered ? `Try a longer period, another filter or a shorter search${textOnly && f.q ? ', or search everywhere' : ''}.` : 'Website and agent queries (GET/POST …/data/query and the MCP query tool) are grouped here by fingerprint.'}
          </EmptyState>}
          footer={<>Queries that differ only in literal values share a fingerprint. Slow means p95 ≥ {slow} ms{src.instance ? '' : ' (Analytics › Settings)'}. {list.data?.range?.resolution === 'minute' ? 'Per-minute' : 'Hourly'} statistics. Keyboard: ↑ ↓ (or j k) move, Enter opens, → shows the full query.</>} />
      </div>
    </div>
  )
}

function Expanded({ x, href }: { x: QueryStat; href: { pathname: string; search: string } }) {
  const text = x.text || x.sample
  return (
    <div className="overflow-hidden rounded-lg border bg-background">
      <GroqBlock text={formatGroq(text)} className="max-h-96" label={`Query ${x.fingerprint}, formatted`} />
      <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2">
        <Button size="xs" asChild><Link to={href}>Open details</Link></Button>
        <CopyButton text={x.sample || flatGroq(text)} size="xs" label="Copy query" />
        <span className="text-xs text-muted-foreground">Literals in the fingerprint text are shown as <code className="font-mono text-amber-700 dark:text-amber-400">?</code>; the copy is the query as last sent.</span>
      </div>
    </div>
  )
}

/** Errors with their rate; colour only when the rate matters (a short outage's 0.1 % stays quiet). */
function ErrorCell({ q }: { q: QueryStat }) {
  if (!q.errors) return <span className="text-muted-foreground">0</span>
  const r = errorRate(q)
  return (
    <span className={cn('tabular-nums', r >= 0.05 ? 'font-medium text-red-700 dark:text-red-400' : r >= 0.005 ? 'text-amber-800 dark:text-amber-300' : 'text-foreground')}>
      {fmtCount(q.errors)}<span className="ml-1 text-[11px] opacity-75">{fmtPct(r)}</span>
    </span>
  )
}

/** How many monospace characters fit in the query column, from the table's width (the preview keeps what matters). */
function useQueryChars(box: React.RefObject<HTMLDivElement | null>): number {
  const [chars, setChars] = useState(72)
  useEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => { const w = el.clientWidth; const other = w >= 1024 ? 640 : w >= 768 ? 420 : 160; setChars(Math.max(28, Math.min(160, Math.floor((w - other) / 7.6)))) }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [box])
  return chars
}

function ShareBar({ value }: { value: number }): ReactNode {
  return (
    <span className="inline-flex w-full items-center justify-end gap-1.5" title="Share of all query time in the period">
      <span className="h-1.5 w-12 overflow-hidden rounded-full bg-muted" aria-hidden><span className="block h-full rounded-full bg-[#2a78d6] dark:bg-[#3987e5]" style={{ width: `${Math.max(value > 0 ? 2 : 0, value * 100)}%` }} /></span>
      <span className="w-9 text-right tabular-nums">{fmtPct(value, 0)}</span>
    </span>
  )
}
