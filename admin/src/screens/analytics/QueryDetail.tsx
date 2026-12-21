// TES-358 (0.31): one GROQ query in depth, …/analytics/queries/:fingerprint (a project's Analytics and Server admin › Analytics).
// 0.32: where it runs from (source, origin, client, tag and endpoint), with the shared filters.
// The formatted, highlighted query and its parameters; the key numbers against the previous period; runs, errors and
// latency over time; recommendations with concrete fixes; who ran it, datasets (and projects on the instance); cache
// behaviour; response sizes; errors with code, message and hint; the latest runs. Everything comes from
// GET …/analytics/queries/:fingerprint (MCP list_analytics_queries { fingerprint } returns the same report).
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertOctagon, AlertTriangle, CheckCircle2, Info, Play, ScrollText, SearchX, type LucideIcon } from 'lucide-react'
import { useOptionalProject } from '@/lib/project'
import { ago } from '@/lib/time'
import { ApiError } from '@/lib/api'
import { analyticsKeys, dimValueLabel, fmtBytes, fmtCount, fmtMs, fmtPct, ACTOR_KIND_LABEL, type Dim, type QueryDetail, type Recommendation } from '@/lib/analytics'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { CopyButton, EmptyState, ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { useAnalyticsSource } from './source'
import { C, Kpi, Panel, RankedBars, StatusCode, useFilters, useTabLink, type Trend } from './shared'
import { TimeChart, msAxis } from './charts'
import { GroqBlock } from './groq'
import { TimeAgo } from '@/components/app/TimeAgo'
import { BackLink } from '@/components/app/detail-page'

export function QueryDetailPage({ fingerprint }: { fingerprint: string }) {
  const src = useAnalyticsSource()
  const { query: all } = useFilters()
  // The list's search (query text) found this query; it does not narrow the query's own runs.
  const query = useMemo(() => { const { q: _q, ...rest } = all; return rest }, [all])
  const loc = useLocation()
  const d = useQuery({ queryKey: analyticsKeys.of(src.key, 'query', { fingerprint, ...query }), queryFn: () => src.api.query(fingerprint, query), placeholderData: (prev) => (prev?.query.fingerprint === fingerprint ? prev : undefined), retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2 })
  // Back to the list with its filters, sort and this row selected.
  const back = (() => {
    const qs = new URLSearchParams(loc.search)
    qs.set('sel', `${d.data?.query.project ?? ''}:${fingerprint}`)
    return { pathname: src.path('queries'), search: `?${qs}` }
  })()
  const backLink = <BackLink to={back} testId="query-back">All queries</BackLink>
  if (d.error) {
    const missing = d.error instanceof ApiError && d.error.status === 404
    return (
      <div className="space-y-3">
        {backLink}
        {missing ? (
          <EmptyState icon={SearchX} title="No runs of this query in this range" variant="card">
            Pick a longer time range above. Queries are kept by fingerprint for 13 months; <code className="font-mono text-xs">{fingerprint}</code> may also belong to another project.
          </EmptyState>
        ) : <ErrorState error={d.error} onRetry={() => d.refetch()} />}
      </div>
    )
  }
  if (!d.data) return <div className="space-y-3" aria-busy="true" aria-label="Loading the query">{backLink}<Skeleton className="h-10 w-72" /><Skeleton className="h-40" /><div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-20" />)}</div><Skeleton className="h-56" /></div>
  return <Detail d={d.data} fingerprint={fingerprint} backLink={backLink} />
}

function Detail({ d, fingerprint, backLink }: { d: QueryDetail; fingerprint: string; backLink: ReactNode }) {
  const src = useAnalyticsSource()
  const p = useOptionalProject()
  const { f } = useFilters()
  // (f.dataset: the one dataset the filters pick, for the playground link)
  const x = d.query
  const dataset = f.dataset ?? x.datasets[0] ?? p?.ds ?? 'production'
  // Logged parameter values prefill the playground; redacted ones are left for the user to fill in.
  const params = Object.fromEntries(d.params.map((v) => [v.name, v.logged && !v.redacted ? v.value : null]))
  const playground = (query: string) => src.playground({ project: x.project, dataset, query, params })
  const link = useTabLink()
  const to = link('requests', { fingerprint }) as { pathname: string; search: string }
  const requests = `${to.pathname}${to.search}`
  const unit = d.range.resolution === 'minute' ? 'minute' : d.range.interval >= 86400 ? 'day' : d.range.interval >= 21600 ? '6 hours' : 'hour'
  const projectName = src.instance && x.projects.length === 1 ? src.projectName?.(x.project) : null
  const open = playground(x.sample || x.text)
  return (
    <div className="space-y-5" data-testid="query-detail">
      <div className="space-y-2">
        {backLink}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold tracking-tight">Query <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-sm font-normal">{fingerprint}</code></h2>
            <p className="text-xs text-muted-foreground">
              {projectName && <><span className="font-medium text-foreground">{projectName}</span> · </>}
              {x.datasets.join(', ') || 'no dataset'} · first seen <TimeAgo date={x.firstSeen} /> · last run <TimeAgo date={x.lastSeen} />
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {open && <Button size="sm" asChild><Link to={open}><Play />Open in Query playground</Link></Button>}
            <Button variant="outline" size="sm" asChild><Link to={requests}><ScrollText />Runs in the request log</Link></Button>
          </div>
        </div>
      </div>

      <QueryText d={d} />

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Key numbers">
        <Num label="Runs" value={fmtCount(x.count)} change={d.change.count} sub={d.previous ? `${fmtCount(d.previous.count)} before` : 'none before'} />
        <Num label="Error rate" value={fmtPct(x.errorRate)} change={d.change.errorRate} trend="up-bad" sub={`${fmtCount(x.errors)} failed`} />
        <Num label="p50" value={fmtMs(x.p50)} change={d.change.p50} trend="up-bad" sub={`avg ${fmtMs(x.avgMs)}`} />
        <Num label="p95" value={fmtMs(x.p95)} change={d.change.p95} trend="up-bad" sub={`max ${fmtMs(x.maxMs)}`} warn={(x.p95 ?? 0) >= d.slowQueryMs} />
        <Num label="Avg result" value={fmtBytes(x.avgBytes)} change={d.change.avgBytes} trend="up-bad" />
        <Num label="Cache hits" value={fmtPct(x.cacheHitRatio, 0)} change={d.change.cacheHitRatio} trend="up-good" sub={`${fmtCount(x.cacheHits)} of ${fmtCount(x.cacheHits + x.cacheMisses)}`} />
        <Num label="Total time" value={fmtMs(x.totalMs)} sub={x.share != null ? `${fmtPct(x.share)} of all query time` : undefined} />
        <Num label="Who ran it" value={fmtCount(d.actors.length)} sub={d.actorKinds.map((k) => KIND_SHORT[k.actorKind] ?? k.actorKind).join(', ')} />
      </dl>

      <Recommendations items={d.recommendations} playground={playground} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Runs and errors" description={`Per ${unit}`}>
          <TimeChart label="Runs and errors over time" data={d.series} interval={d.range.interval} kind="bar" stacked height={190}
            series={[{ key: 'ok', label: 'Succeeded', color: C.blue }, { key: 'errors', label: 'Failed', color: C.critical }]} />
        </Panel>
        <Panel title="Latency" description={`p50 and p95 per ${unit}`}>
          <TimeChart label="Query latency over time" data={d.series} interval={d.range.interval} kind="line" height={190} yFormat={(v) => fmtMs(v)} axisFormat={msAxis}
            series={[{ key: 'p50', label: 'p50', color: C.aqua }, { key: 'p95', label: 'p95', color: C.orange }]} />
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Actors d={d} />
        <div className="space-y-4">
          <Breakdown title="Datasets" rows={d.datasets.map((r) => ({ key: r.dataset, label: r.dataset, ...r }))} />
          {d.projects && <Breakdown title="Projects" rows={d.projects.map((r) => ({ key: r.project || '-', label: r.name ?? r.project, ...r }))} />}
        </div>
      </div>
      {d.sources && <QuerySources sources={d.sources} />}

      <div className="grid gap-4 lg:grid-cols-2">
        <CacheBehaviour d={d} />
        <Panel title="Response sizes" description={d.sizes.sampled ? `${fmtCount(d.sizes.sampled)} successful runs in the request log · avg ${fmtBytes(d.sizes.avgBytes)}${d.sizes.maxBytes ? ` · largest ${fmtBytes(d.sizes.maxBytes)}` : ''}` : 'From the request log'}>
          {d.sizes.sampled ? <RankedBars rows={d.sizes.buckets.map((b) => ({ key: b.label, label: b.label, value: b.count, display: fmtCount(b.count) }))} />
            : <p className="text-sm text-muted-foreground">No successful runs of this query are in the request log for this range (it keeps the last days, sampled). The average is {fmtBytes(d.sizes.avgBytes)}.</p>}
        </Panel>
      </div>

      {d.errors.length > 0 && <Errors d={d} />}
      <RecentRuns d={d} requests={requests} />
    </div>
  )
}

const KIND_SHORT: Record<string, string> = { anonymous: 'websites', token: 'tokens', agent: 'agents', user: 'Studio' }

function Num({ label, value, sub, change, trend = 'neutral', warn }: { label: string; value: ReactNode; sub?: ReactNode; change?: number | null; trend?: Trend; warn?: boolean }) {
  return <div className={cn(warn && '[&>div]:border-amber-500/50')}><Kpi label={label} value={value} sub={sub} change={change} trend={trend} /></div>
}

// ------------------------------------------------------------------------------------------------ query text
function QueryText({ d }: { d: QueryDetail }) {
  const [view, setView] = useState<'formatted' | 'sent' | 'fingerprint'>('formatted')
  const x = d.query
  const text = view === 'formatted' ? x.formatted : view === 'sent' ? x.sample : x.formattedText
  return (
    <section className="min-w-0 overflow-hidden rounded-xl border bg-card" aria-label="Query text">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 py-1.5 pr-1.5 pl-3">
        <ToggleGroup type="single" size="sm" value={view} onValueChange={(v) => v && setView(v as typeof view)} aria-label="Query text view">
          <ToggleGroupItem value="formatted" className="px-2 text-xs">Formatted</ToggleGroupItem>
          <ToggleGroupItem value="sent" className="px-2 text-xs">As sent</ToggleGroupItem>
          <ToggleGroupItem value="fingerprint" className="px-2 text-xs" title="Literal values replaced by ?">Fingerprint</ToggleGroupItem>
        </ToggleGroup>
        <CopyButton text={view === 'fingerprint' ? x.text : view === 'sent' ? x.sample : x.formatted} size="xs" variant="ghost" label="Copy query" />
      </div>
      <GroqBlock text={text || x.text} className="max-h-[28rem]" label={`Query ${view}`} />
      {d.params.length > 0 && (
        <div className="border-t px-3 py-2.5">
          <h3 className="mb-1.5 text-xs font-medium text-muted-foreground">Parameters</h3>
          <ul className="space-y-1 text-xs">
            {d.params.map((v) => (
              <li key={v.name} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <code className="font-mono text-violet-700 dark:text-violet-400">${v.name}</code>
                {v.redacted && v.value === '[redacted]' ? <span className="rounded bg-muted px-1.5 font-mono text-muted-foreground">[redacted]</span>
                  : v.logged ? <code className="min-w-0 font-mono [overflow-wrap:anywhere]">{JSON.stringify(v.value)}</code>
                    : <span className="text-muted-foreground">value not logged</span>}
              </li>
            ))}
          </ul>
          {d.params.some((v) => !v.logged) && <p className="mt-1.5 text-[11px] text-muted-foreground">Parameter values are recorded only when the project turns on “Log GROQ parameter values” (Analytics settings). Values that look like secrets are never shown.</p>}
        </div>
      )}
    </section>
  )
}

// ------------------------------------------------------------------------------------------------ recommendations
const LEVEL: Record<Recommendation['level'], { icon: LucideIcon; cls: string; label: string }> = {
  critical: { icon: AlertOctagon, cls: 'text-red-700 dark:text-red-400', label: 'Critical' },
  warning: { icon: AlertTriangle, cls: 'text-amber-700 dark:text-amber-400', label: 'Warning' },
  info: { icon: Info, cls: 'text-sky-700 dark:text-sky-400', label: 'Suggestion' },
}

function Recommendations({ items, playground }: { items: Recommendation[]; playground: (q: string) => string | null }) {
  if (!items.length) {
    return (
      <div className="flex items-start gap-3 rounded-xl border bg-card p-4 text-sm">
        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
        <div><p className="font-medium">No recommendations</p><p className="text-muted-foreground">The query is filtered by type, bounded and projected, and its numbers look healthy for this range.</p></div>
      </div>
    )
  }
  return (
    <Panel title="Recommendations" description="From this query's numbers and its shape, most important first">
      <ul className="divide-y" aria-label="Recommendations">
        {items.map((r) => {
          const l = LEVEL[r.level]
          const run = r.example ? playground(r.example) : null
          return (
            <li key={r.code} className="flex gap-3 py-3 first:pt-0 last:pb-0" data-code={r.code}>
              <l.icon className={cn('mt-0.5 size-4 shrink-0', l.cls)} aria-label={l.label} />
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="text-sm font-medium">{r.title}</p>
                <p className="text-sm text-muted-foreground">{r.detail}</p>
                <p className="text-sm"><span className="font-medium">Fix: </span>{r.fix}</p>
                {r.example && (
                  <div className="overflow-hidden rounded-lg border bg-muted/30">
                    <GroqBlock text={r.example} className="max-h-40 py-2" label={`Example for ${r.title}`} />
                    <div className="flex flex-wrap gap-1.5 border-t px-2 py-1.5">
                      <CopyButton text={r.example} size="xs" variant="ghost" label="Copy example" />
                      {run && <Button variant="ghost" size="xs" asChild><Link to={run}><Play />Try it in the playground</Link></Button>}
                    </div>
                  </div>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

// ------------------------------------------------------------------------------------------------ actors, datasets
function Actors({ d }: { d: QueryDetail }) {
  return (
    <Panel title="Who ran it" description={d.actorsInRange ? 'Who ran this query in the range' : 'All time (the range has no data on who ran it from before 0.31)'}>
      {!d.actors.length ? <p className="text-sm text-muted-foreground">Nobody recorded.</p> : (
        <ul className="divide-y text-sm" aria-label="Who ran it">
          {d.actors.map((c) => (
            <li key={`${c.actorKind}:${c.actor ?? ''}`} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{c.label ?? (c.actorKind === 'anonymous' ? 'Anonymous (no token)' : c.actor)}</div>
                <div className="truncate text-xs text-muted-foreground">{ACTOR_KIND_LABEL[c.actorKind] ?? c.actorKind} · avg {fmtMs(c.avgMs)}{c.errors ? <span className="text-red-700 dark:text-red-400"> · {fmtCount(c.errors)} failed</span> : null} · <TimeAgo date={c.lastSeen} /></div>
              </div>
              <div className="w-24 shrink-0 text-right">
                <div className="font-medium tabular-nums">{fmtCount(c.count)}</div>
                <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted" aria-hidden><div className="h-full rounded-full bg-[#2a78d6] dark:bg-[#3987e5]" style={{ width: `${Math.max(2, (c.share ?? 0) * 100)}%` }} /></div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function Breakdown({ title, rows }: { title: string; rows: { key: string; label: string; count: number; errors: number; p95: number | null; cacheHitRatio: number | null }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.count))
  return (
    <Panel title={title}>
      {!rows.length ? <p className="text-sm text-muted-foreground">None in this range.</p> : (
        <RankedBars max={max} rows={rows.map((r) => ({ key: r.key, label: r.label, value: r.count, display: fmtCount(r.count),
          extra: <span className="ml-2 text-xs">p95 {fmtMs(r.p95)} · cache {fmtPct(r.cacheHitRatio, 0)}{r.errors ? <span className="text-red-700 dark:text-red-400"> · {fmtCount(r.errors)} failed</span> : null}</span> }))} />
      )}
    </Panel>
  )
}

const SOURCE_DIMS: { id: 'source' | 'origin' | 'client' | 'tag' | 'route'; label: string }[] = [
  { id: 'source', label: 'Source' }, { id: 'origin', label: 'Origin' }, { id: 'client', label: 'Client' }, { id: 'tag', label: 'Tag' }, { id: 'route', label: 'Endpoint' },
]
/** 0.32: where the runs came from; a value filters the analytics to it. */
function QuerySources({ sources }: { sources: NonNullable<QueryDetail['sources']> }) {
  const dims = SOURCE_DIMS.filter((d) => sources[d.id]?.length)
  const [by, setBy] = useState(dims[0]?.id ?? 'source')
  const { drill } = useFilters()
  const rows = sources[by] ?? []
  return (
    <Panel title="Where it runs from" description="Runs by source, site, client, request tag and endpoint; click a value to filter by it"
      actions={dims.length > 1 ? (
        <ToggleGroup type="single" size="sm" variant="outline" value={by} onValueChange={(v) => v && setBy(v as typeof by)} aria-label="Group runs by">
          {dims.map((d) => <ToggleGroupItem key={d.id} value={d.id} className="px-2 text-xs">{d.label}</ToggleGroupItem>)}
        </ToggleGroup>
      ) : undefined}>
      {!rows.length ? <p className="text-sm text-muted-foreground">Nothing recorded in this range.</p> : (
        <RankedBars label={`Runs by ${by}`} onSelect={(k, e) => drill(by as Dim, k, e.altKey)}
          rows={rows.slice(0, 12).map((r) => ({ key: r.value, label: <span className={cn(by !== 'source' && 'font-mono text-xs')}>{r.value === '' ? '(none)' : dimValueLabel(by as Dim, r.value)}</span>, value: r.count, display: fmtCount(r.count),
            extra: r.errors ? <span className="ml-2 text-xs text-red-700 dark:text-red-400">{fmtCount(r.errors)} failed</span> : r.share != null ? <span className="ml-2 text-xs">{fmtPct(r.share, 0)}</span> : null }))} />
      )}
    </Panel>
  )
}

// ------------------------------------------------------------------------------------------------ cache
function CacheBehaviour({ d }: { d: QueryDetail }) {
  const c = d.cache
  const parts = [
    { key: 'hits', label: 'Cache hits', value: c.hits, cls: 'bg-[#1baf7a] dark:bg-[#199e70]' },
    { key: 'misses', label: 'Misses (evaluated)', value: c.misses, cls: 'bg-[#2a78d6] dark:bg-[#3987e5]' },
    { key: 'uncached', label: 'Cache off (bypass)', value: c.uncached, cls: 'bg-muted-foreground/40' },
    { key: 'errors', label: 'Failed', value: c.errors, cls: 'bg-[#d03b3b]' },
  ]
  const total = parts.reduce((a, p) => a + p.value, 0) || 1
  return (
    <Panel title="Cache behaviour" description="The server's query cache; 304s are answers the website already had (ETag)">
      <div className="flex h-3 overflow-hidden rounded-full bg-muted" role="img" aria-label={parts.map((p) => `${p.label} ${fmtPct(p.value / total)}`).join(', ')}>
        {parts.map((p) => p.value > 0 && <div key={p.key} className={p.cls} style={{ width: `${(p.value / total) * 100}%` }} />)}
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        {parts.map((p) => (
          <div key={p.key} className="flex items-center justify-between gap-2">
            <dt className="flex min-w-0 items-center gap-1.5 text-muted-foreground"><span className={cn('size-2 shrink-0 rounded-[2px]', p.cls)} aria-hidden /><span className="truncate">{p.label}</span></dt>
            <dd className="font-medium tabular-nums">{fmtCount(p.value)}</dd>
          </div>
        ))}
        <div className="col-span-2 flex items-center justify-between gap-2 border-t pt-2">
          <dt className="text-muted-foreground">304 Not Modified</dt>
          <dd className="tabular-nums">{c.sampled ? <><span className="font-medium">{fmtCount(c.notModified)}</span> <span className="text-xs text-muted-foreground">of {fmtCount(c.sampled)} logged runs</span></> : '–'}</dd>
        </div>
      </dl>
    </Panel>
  )
}

// ------------------------------------------------------------------------------------------------ errors, recent runs
function Errors({ d }: { d: QueryDetail }) {
  return (
    <Panel title="Errors" description={`${fmtCount(d.query.errors)} failed runs in the range, by error code`}>
      <ul className="space-y-3" aria-label="Errors">
        {d.errors.map((e) => (
          <li key={e.code} className="rounded-lg border p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              {e.status && <StatusCode status={e.status} />}
              <code className="font-mono text-xs font-medium">{e.code}</code>
              <span className="text-xs text-muted-foreground">{fmtCount(e.count)}× · last <TimeAgo date={e.lastSeen} /></span>
            </div>
            {e.message && <p className="mt-1.5 [overflow-wrap:anywhere]">{e.message}</p>}
            {e.hint && <p className="mt-1 text-muted-foreground [overflow-wrap:anywhere]"><span className="font-medium text-foreground">Hint: </span>{e.hint}</p>}
          </li>
        ))}
      </ul>
    </Panel>
  )
}

function RecentRuns({ d, requests }: { d: QueryDetail; requests: string }) {
  const src = useAnalyticsSource()
  return (
    <Panel title="Recent runs" description="The latest requests that ran this query (the request log is sampled and kept for the last days)"
      actions={<Button variant="outline" size="xs" asChild><Link to={requests}>All runs</Link></Button>}>
      {!d.recent.length ? <p className="text-sm text-muted-foreground">None in the request log for this range.</p> : (
        <ul className="divide-y text-sm" aria-label="Recent runs">
          {d.recent.map((r) => (
            <li key={r.id}>
              {/* TES-357: each run opens its request page; newer / older there step through this query's runs. */}
              <Link to={`${src.path('requests', String(r.id))}${requests.slice(requests.indexOf('?'))}`} className="flex items-center gap-3 rounded-md px-1 py-2 hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none" aria-label={`Request ${r.id}: ${r.status}, ${fmtMs(r.ms)}, ${ago(r.time)}`}>
                <StatusCode status={r.status} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{r.actorLabel ?? ACTOR_KIND_LABEL[r.actorKind] ?? r.actorKind}</span>
                  <span className="block truncate text-xs text-muted-foreground"><TimeAgo date={r.time} /> · {r.dataset ?? '–'} · cache {r.cache ?? '–'}{r.error ? <span className="text-red-700 dark:text-red-400"> · {r.error}</span> : null}</span>
                </span>
                <span className="shrink-0 text-right text-xs tabular-nums">
                  <span className="block">{fmtMs(r.ms)}</span>
                  <span className="block text-muted-foreground">{fmtBytes(r.bytes)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
