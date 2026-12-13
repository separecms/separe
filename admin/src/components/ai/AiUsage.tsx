// AI › Usage (Server admin › AI › Usage and a project's Settings › AI › Usage): what AI cost and did over a period, in
// numbers and charts; the calls themselves are AI › Calls (./AiCalls). One component for both levels (an AiScope says
// which routes it reads), with the filter bar of ./filters (period, project, feature, model, provider, person or agent).
//  - Tiles: cost, calls, tokens and the average latency, each against the period of the same length before.
//  - Charts: cost and tokens over time, hourly for 72 hours or less, weekly beyond four months; a long period starts at
//    its first call (at least a week shows), so a year with a fortnight of use is not a row of empty days.
//  - Breakdowns by model, feature, person or agent and project: the top rows, "Show all" for the rest; a row filters.
//  - The budget (a project), the prompt cache by agent (the server) or the usage by agent (a project, ./AgentUsage).
// The Analytics charts (TimeChart, Kpi, RankedBars, the reference palette): one axis per chart, thin marks, a legend only
// for two series or more, numbers beside the bars.
import { formatDate } from '@/lib/time'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Bot, Coins, Hash, ScrollText, Timer } from 'lucide-react'
import { aiKeys, aiLogApi, featureLabel, fmtRatio, fmtTokens, fmtUsd, PERIOD_NOUN, type AiAgentUsage, type AiQuery, type AiScope, type AiTotals, type AiUsage } from '@/lib/ai-governance'
import { fmtMs } from '@/lib/analytics-filters'
import { EmptyState, ErrorState } from '@/components/app/common'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { TimeChart } from '@/screens/analytics/charts'
import { C, Kpi, Panel, RankedBars, relChange } from '@/screens/analytics/shared'
import { AiFilterBar, NONE, periodBounds, previousLabel, useAiFilters, USAGE_DIMS, type AiDim, type AiFilters } from './filters'
import { AgentUsage } from './AgentUsage'
import { BudgetBar } from './parts'

const HOUR = 3_600_000
const DAY = 86_400_000
const WEEK = 7 * DAY

// ------------------------------------------------------------------------------------------------ the time series
type Row = { t: number; cost: number; input: number; output: number; calls: number }
export interface UsageSeries { rows: Row[]; interval: number; unit: 'hour' | 'day' | 'week'; trimmedFrom: number | null }

const utcDay = (t: number) => Math.floor(t / DAY) * DAY
/** Weeks start on Monday (UTC). */
const utcWeek = (t: number) => { const d = utcDay(t); return d - ((new Date(d).getUTCDay() + 6) % 7) * DAY }

/**
 * The buckets of the charts, zeros where nothing happened: by hour when the server sent `byHour` (72 hours or less), else
 * by day, by week beyond 120 days. A period longer than its data starts at the first call (`trimmedFrom`), but shows
 * at least seven days.
 */
export function usageSeries(u: AiUsage, bounds: { from: number | null; to: number | null }, now = Date.now()): UsageSeries {
  const end = bounds.to !== null ? bounds.to - 1 : now
  const zero = (t: number): Row => ({ t, cost: 0, input: 0, output: 0, calls: 0 })
  const add = (r: Row, x: AiTotals) => { r.cost += x.costUsd; r.input += x.tokensIn; r.output += x.tokensOut; r.calls += x.calls }
  if (u.byHour) {
    const start = Math.floor((bounds.from ?? (u.byHour[0] ? Date.parse(u.byHour[0].hour) : end - 23 * HOUR)) / HOUR) * HOUR
    const by = new Map(u.byHour.map((h) => [Date.parse(h.hour), h]))
    const rows: Row[] = []
    for (let t = start; t <= end; t += HOUR) { const r = zero(t); const h = by.get(t); if (h) add(r, h); rows.push(r) }
    return { rows, interval: 3600, unit: 'hour', trimmedFrom: null }
  }
  const last = utcDay(end)
  const periodStart = bounds.from !== null ? utcDay(bounds.from) : u.byDay[0] ? Date.parse(`${u.byDay[0].day}T00:00:00Z`) : last
  const firstData = u.byDay[0] ? Date.parse(`${u.byDay[0].day}T00:00:00Z`) : last
  let start = Math.max(periodStart, Math.min(firstData, last - 6 * DAY))
  if (last - start < 6 * DAY) start = Math.max(periodStart, last - 6 * DAY)
  const trimmedFrom = start > periodStart ? start : null
  const by = new Map(u.byDay.map((d) => [Date.parse(`${d.day}T00:00:00Z`), d]))
  if ((last - start) / DAY > 120) {
    const weeks = new Map<number, Row>()
    for (let t = utcWeek(start); t <= last; t += WEEK) weeks.set(t, zero(t))
    for (const [t, d] of by) { if (t < start) continue; const w = weeks.get(utcWeek(t)); if (w) add(w, d) }
    return { rows: [...weeks.values()], interval: 7 * 86400, unit: 'week', trimmedFrom }
  }
  const rows: Row[] = []
  for (let t = start; t <= last; t += DAY) { const r = zero(t); const d = by.get(t); if (d) add(r, d); rows.push(r) }
  return { rows, interval: 86400, unit: 'day', trimmedFrom }
}

const utcFmt = (o: Intl.DateTimeFormatOptions) => ({ format: (t: number) => formatDate(t, { ...o, timeZone: 'UTC' }) })
const dayFmt = utcFmt({ month: 'short', day: 'numeric' })
const dayLong = utcFmt({ weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })
/** Days and weeks are UTC buckets: their labels too (a browser west of UTC would show the day before). */
const timeFormat = (s: UsageSeries) => s.unit === 'hour' ? undefined
  : s.unit === 'week' ? (t: number, long: boolean) => `${long ? 'Week of ' : ''}${(long ? dayLong : dayFmt).format(t)}`
  : (t: number, long: boolean) => (long ? dayLong : dayFmt).format(t)
const UNIT_WORD: Record<UsageSeries['unit'], string> = { hour: 'hour', day: 'day', week: 'week' }

/**
 * The chart's axis has whole-number ticks, and AI costs are often fractions of a cent: plot in a unit (dollars, cents or
 * hundredths of a cent) that makes the largest bucket at least a few units, and label the ticks in dollars.
 */
function CostChart({ s, height }: { s: UsageSeries; height?: number }) {
  const max = Math.max(0, ...s.rows.map((r) => r.cost))
  const factor = max >= 4 || max === 0 ? 1 : max * 100 >= 4 ? 100 : 10_000
  const data = factor === 1 ? s.rows : s.rows.map((r) => ({ ...r, cost: r.cost * factor }))
  return <TimeChart label={`Cost per ${UNIT_WORD[s.unit]}`} data={data} interval={s.interval} kind="bar" height={height} timeFormat={timeFormat(s)}
    series={[{ key: 'cost', label: 'Cost', color: C.blue }]} yFormat={(v) => fmtUsd(v / factor)} axisFormat={(v) => fmtUsd(v / factor)} />
}

// ------------------------------------------------------------------------------------------------ breakdowns
const TOP = 6

/** One breakdown: the top rows by cost (or calls when no price is known), "Show all" for the rest; a row filters the page. */
function Ranked({ title, rows, empty, onPick, testId }: { title: string; rows: { key: string; label: ReactNode; t: AiTotals }[]; empty: string; onPick?: (key: string) => void; testId: string }) {
  const [all, setAll] = useState(false)
  const byCost = rows.some((r) => r.t.costUsd > 0)
  const shown = all ? rows : rows.slice(0, TOP)
  return (
    <Panel title={title} description={byCost ? 'By cost, with calls and tokens' : 'By calls, with tokens'}
      actions={rows.length > TOP && <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setAll((x) => !x)} aria-expanded={all} data-testid={`${testId}-all`}>{all ? 'Show fewer' : `Show all ${rows.length}`}</Button>}>
      {rows.length ? (
        <div className={cn('pr-1', all && 'max-h-96 overflow-y-auto')} data-testid={testId}>
          <RankedBars label={title} onSelect={onPick ? (k) => onPick(k) : undefined}
            rows={shown.map((r) => ({ key: r.key, label: r.label, value: byCost ? r.t.costUsd : r.t.calls, title: onPick ? 'Filter by this' : undefined,
              display: byCost ? fmtUsd(r.t.costUsd) : `${r.t.calls.toLocaleString('en')} calls`,
              extra: <span className="ml-2 text-xs">{byCost ? `${r.t.calls.toLocaleString('en')} calls · ` : ''}{fmtTokens(r.t.tokensIn + r.t.tokensOut)} tokens</span> }))} />
        </div>
      ) : <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>}
    </Panel>
  )
}

/**
 * TES-551 (M3): the prompt cache per agent: the share of input tokens the provider served from its cache, and the prefix
 * versions of the period (a hash of the stable prompt and the tools). A drop with a new prefix version means an
 * always-on instruction, the content model or a tool changed; providers that do not report cached tokens show 0%.
 */
function PromptCache({ agents }: { agents: AiAgentUsage[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? agents : agents.slice(0, TOP)
  return (
    <Panel title="Prompt cache by agent" description="Cached ÷ input tokens, and the prompt prefix versions of the period (newest first)"
      actions={agents.length > TOP && <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setAll((x) => !x)} aria-expanded={all}>{all ? 'Show fewer' : `Show all ${agents.length}`}</Button>}>
      <ul className="divide-y text-sm" data-testid="ai-usage-cache">
        {shown.map((a) => {
          const pct = Math.round((a.cacheHitRatio ?? 0) * 100)
          const v = a.prefixVersions[0]
          return (
            <li key={a.agentId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="min-w-0 flex-1 truncate font-medium">{a.name ?? a.slug ?? a.agentId}</span>
              <span className="flex w-32 items-center gap-2" aria-label={`Cache hits ${fmtRatio(a.cacheHitRatio)}`}>
                <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-primary" style={{ width: `${pct}%` }} /></span>
                <span className="w-9 text-right tabular-nums">{fmtRatio(a.cacheHitRatio)}</span>
              </span>
              <span className="w-full text-xs text-muted-foreground sm:w-auto">
                {a.calls.toLocaleString('en')} calls · {a.prefixVersions.length} prefix version{a.prefixVersions.length === 1 ? '' : 's'}
                {v && <> · newest <span className="font-mono">{v.prefixVersion.slice(0, 8)}</span> {fmtRatio(v.cacheHitRatio)}</>}
              </span>
            </li>
          )
        })}
      </ul>
    </Panel>
  )
}

// ------------------------------------------------------------------------------------------------ the page
/** The usage for a query, with the period before for the tiles. */
function useUsage(scope: AiScope, query: AiQuery) {
  return useQuery({ queryKey: [...aiKeys.scope(scope), 'usage', query], queryFn: () => aiLogApi(scope).usage({ ...query, compare: 'previous' }), placeholderData: (prev) => prev, retry: false })
}

/** 0.38 (TES-383): the last 30 days of one project, small: totals and the cost per day (Server admin › AI › Projects › a project, Settings › AI). */
export function AiUsageMini({ scope }: { scope: AiScope }) {
  const q = useQuery({ queryKey: [...aiKeys.scope(scope), 'usage-mini'], queryFn: () => aiLogApi(scope).usage({ range: '30d' }), retry: false, staleTime: 30_000 })
  const u = q.data
  if (q.error) return <ErrorState size="compact" title="Usage could not be loaded" error={q.error} onRetry={() => q.refetch()} />
  return (
    <div className="space-y-3" data-testid="ai-usage-mini">
      <h3 className="text-xs font-medium text-muted-foreground">Last 30 days</h3>
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Kpi label="Cost" icon={<Coins className="size-3.5" />} value={fmtUsd(u?.total.costUsd ?? null)} loading={!u} />
        <Kpi label="Calls" icon={<ScrollText className="size-3.5" />} value={u ? u.total.calls.toLocaleString('en') : '–'} loading={!u} />
        <Kpi label="Tokens" icon={<Hash className="size-3.5" />} value={u ? fmtTokens(u.total.tokensIn + u.total.tokensOut) : '–'} loading={!u} />
      </div>
      {!u ? <Skeleton className="h-40 rounded-lg" /> : u.total.calls > 0 ? <CostChart s={usageSeries(u, { from: Date.now() - 30 * DAY, to: null })} height={160} />
        : <EmptyState variant="card" size="compact" title="No AI calls in the last 30 days" />}
    </div>
  )
}

/** The calls page's address with the same filters (the period and the dimensions; not the Usage page's view). */
const callsHref = (callsPath: string, params: URLSearchParams) => {
  const q = new URLSearchParams(params)
  for (const k of ['show', 'page', 'pageSize', 'sort', 'order']) q.delete(k)
  const s = q.toString()
  return `${callsPath}${s ? `?${s}` : ''}`
}

export function AiUsageView({ scope, callsPath }: { scope: AiScope; /** AI › Calls, opened with the same filters */ callsPath: string }) {
  const filters = useAiFilters(scope)
  const { f, query, params } = filters
  const qc = useQueryClient()
  const q = useUsage(scope, query)
  const u = q.data
  const b = u?.budget
  const prev = u?.previous?.total
  const vs = `Compared with ${previousLabel(f)}`
  const refresh = () => { void q.refetch(); void qc.invalidateQueries({ queryKey: ['ai-usage-agents'] }) }
  return (
    <div className="space-y-4" data-testid="ai-usage" data-state={q.error ? 'error' : !u ? 'loading' : u.total.calls ? 'ok' : 'empty'}>
      <AiFilterBar scope={scope} filters={filters} dims={USAGE_DIMS} onRefresh={refresh} fetching={q.isFetching}
        actions={<Button size="sm" variant="outline" asChild><Link to={callsHref(callsPath, params)} data-testid="ai-usage-open-calls"><ScrollText />Calls<ArrowRight className="opacity-60" /></Link></Button>} />
      {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} /> : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="ai-usage-tiles">
            <Kpi label="Cost" icon={<Coins className="size-3.5" />} value={fmtUsd(u?.total.costUsd ?? null)} loading={!u} trend="up-bad" changeTitle={vs}
              change={prev && u.total.costUsd > 0 ? relChange(u.total.costUsd, prev.costUsd) : null} sub={u && u.total.calls > 0 && u.total.costUsd === 0 ? 'No prices known' : null} />
            <Kpi label="Calls" icon={<ScrollText className="size-3.5" />} value={u ? u.total.calls.toLocaleString('en') : '–'} loading={!u} changeTitle={vs}
              change={prev ? relChange(u.total.calls, prev.calls) : null} sub={u && (u.total.errors || u.total.refused) ? `${u.total.errors} failed · ${u.total.refused} refused` : null} />
            <Kpi label="Tokens in / out" icon={<Hash className="size-3.5" />} value={u ? `${fmtTokens(u.total.tokensIn)} / ${fmtTokens(u.total.tokensOut)}` : '–'} loading={!u} changeTitle={vs}
              change={prev ? relChange(u.total.tokensIn + u.total.tokensOut, prev.tokensIn + prev.tokensOut) : null}
              sub={u?.total.tokensCached ? `${fmtTokens(u.total.tokensCached)} cached (${fmtRatio(u.cacheHitRatio)})` : null} />
            <Kpi label="Average latency" icon={<Timer className="size-3.5" />} value={fmtMs(u?.total.avgLatencyMs ?? null)} loading={!u} trend="up-bad" changeTitle={vs}
              change={prev ? relChange(u.total.avgLatencyMs, prev.avgLatencyMs) : null} />
          </div>
          {b && (
            <Panel title={`Budget, ${PERIOD_NOUN[b.period]} (UTC)`} description={b.limitUsd === null ? 'No limit: AI is not capped.' : `Spend against the limit per ${b.period}. At the limit, AI calls stop until the period resets.`}>
              <BudgetBar spent={b.spentUsd} limit={b.limitUsd} period={b.period} resetsAt={b.resetsAt} />
            </Panel>
          )}
          {!u ? <div className="grid gap-3 xl:grid-cols-2" aria-busy="true"><Skeleton className="h-72 rounded-xl" /><Skeleton className="h-72 rounded-xl" /></div>
            : u.total.calls === 0 ? (
              <EmptyState icon={Bot} title="No AI calls in this period" variant="card" data-testid="ai-usage-empty"
                action={Object.keys(f.dims).length ? <Button size="sm" variant="outline" onClick={() => filters.clearAll()}>Clear filters</Button> : undefined}>
                {Object.keys(f.dims).length ? 'Nothing matches these filters. Try a longer period or remove a filter.'
                  : 'Usage shows up as soon as someone uses an AI action, the assistant, AI translation, an automation’s AI step or an AI plugin.'}
              </EmptyState>
            ) : <Loaded u={u} scope={scope} filters={filters} />}
        </>
      )}
      {scope.kind === 'project' && <AgentUsage pid={scope.pid} />}
    </div>
  )
}

function Loaded({ u, scope, filters }: { u: AiUsage; scope: AiScope; filters: AiFilters }) {
  const { f, setDim } = filters
  const s = usageSeries(u, periodBounds(f))
  const pick = (dim: AiDim) => (k: string) => setDim(dim, { in: [k || NONE], not: [] })
  const since = s.trimmedFrom !== null ? `, from the first call on ${dayFmt.format(s.trimmedFrom)}` : ''
  const unit = s.unit === 'hour' ? 'hours' : s.unit === 'week' ? 'weeks from Monday, UTC' : 'UTC days'
  return (
    <>
      <div className="grid gap-3 xl:grid-cols-2">
        <Panel title={`Cost per ${UNIT_WORD[s.unit]}`} description={`US dollars, as the provider reported or priced in Server admin › AI (${unit}${since})`}>
          <div data-testid="ai-usage-cost-chart" data-unit={s.unit} data-buckets={s.rows.length}><CostChart s={s} /></div>
        </Panel>
        <Panel title={`Tokens per ${UNIT_WORD[s.unit]}`} description={`Input and output tokens (${unit}${since})`}>
          <TimeChart label={`Tokens per ${UNIT_WORD[s.unit]}`} data={s.rows} interval={s.interval} kind="bar" stacked timeFormat={timeFormat(s)}
            series={[{ key: 'input', label: 'Input', color: C.blue }, { key: 'output', label: 'Output', color: C.orange }]} yFormat={(v) => Math.round(v).toLocaleString('en')} />
        </Panel>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        <Ranked title="By model" testId="ai-usage-by-model" rows={u.byModel.map((m) => ({ key: m.model ?? '', label: m.model ? <span className="font-mono text-xs">{m.model}</span> : <span className="text-muted-foreground">No model (stopped before a call)</span>, t: m }))} empty="No models yet" onPick={pick('model')} />
        <Ranked title="By feature" testId="ai-usage-by-feature" rows={u.byFeature.map((x) => ({ key: x.feature, label: featureLabel(x.feature), t: x }))} empty="No features yet" onPick={pick('feature')} />
        <Ranked title="By person or agent" testId="ai-usage-by-user" rows={u.byUser.map((x) => ({ key: x.id ?? '', label: x.label ?? x.id ?? 'Unknown', t: x }))} empty="Nobody yet" onPick={pick('user')} />
        {u.byProject && <Ranked title="By project" testId="ai-usage-by-project" rows={u.byProject.map((x) => ({ key: x.projectId ?? '', label: x.projectId ? x.name ?? x.projectId : 'Server', t: x }))} empty="No projects yet" onPick={pick('project')} />}
      </div>
      {/* A project shows its agents in AgentUsage (By agent) below, prompt cache included. */}
      {scope.kind !== 'project' && !!u.byAgent?.length && <PromptCache agents={u.byAgent} />}
    </>
  )
}
