// 0.37 (TES-374): AI usage over time (the top of Server admin › AI › Activity and Settings › AI › Activity): cost and tokens per day, and the
// totals by model, feature, person and project. The Analytics charts (TimeChart, Kpi, RankedBars, the reference palette):
// one axis per chart, thin marks, a legend only for two series or more, numbers in a table-like list beside the bars.
import type { ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Coins, Hash, ScrollText, Timer } from 'lucide-react'
import { aiKeys, aiLogApi, featureLabel, fmtRatio, fmtTokens, fmtUsd, PERIOD_NOUN, type AiAgentUsage, type AiScope, type AiTotals, type AiUsage } from '@/lib/ai-governance'
import { fmtMs } from '@/lib/analytics-filters'
import { EmptyState, ErrorState } from '@/components/app/common'
import { Skeleton } from '@/components/ui/skeleton'
import { TimeChart } from '@/screens/analytics/charts'
import { C, Kpi, Panel, RankedBars } from '@/screens/analytics/shared'
import { AiLogFilterBar, useAiLogFilters, useAiUsage } from './AiLog'
import { BudgetBar } from './parts'

const DAY = 86_400_000

/** One row per calendar day (UTC) of the period, zeros where nothing happened. */
function daily(u: AiUsage, days: number) {
  const by = new Map(u.byDay.map((d) => [d.day, d]))
  const end = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate())
  const first = u.byDay[0] ? Date.parse(`${u.byDay[0].day}T00:00:00Z`) : end
  const start = Math.min(first, end - (Math.max(1, days) - 1) * DAY)
  const rows: Record<string, number>[] = []
  for (let t = start; t <= end; t += DAY) {
    const d = by.get(new Date(t).toISOString().slice(0, 10))
    rows.push({ t, cost: d?.costUsd ?? 0, input: d?.tokensIn ?? 0, output: d?.tokensOut ?? 0, calls: d?.calls ?? 0 })
  }
  return rows
}

/**
 * The chart's axis has whole-number ticks, and AI costs are often fractions of a cent: plot in a unit (dollars, cents or
 * hundredths of a cent) that makes the largest day at least a few units, and label the ticks in dollars.
 */
function CostChart({ rows }: { rows: Record<string, number>[] }) {
  const max = Math.max(0, ...rows.map((r) => r.cost))
  const factor = max >= 4 || max === 0 ? 1 : max * 100 >= 4 ? 100 : 10_000
  const data = factor === 1 ? rows : rows.map((r) => ({ ...r, cost: r.cost * factor }))
  return <TimeChart label="Cost per day" data={data} interval={86400} kind="bar" series={[{ key: 'cost', label: 'Cost', color: C.blue }]} yFormat={(v) => fmtUsd(v / factor)} axisFormat={(v) => fmtUsd(v / factor)} />
}

function Ranked({ title, rows, empty, onPick }: { title: string; rows: { key: string; label: ReactNode; t: AiTotals }[]; empty: string; onPick?: (key: string) => void }) {
  const byCost = rows.some((r) => r.t.costUsd > 0)
  return (
    <Panel title={title} description={byCost ? 'By cost, with calls and tokens' : 'By calls, with tokens'}>
      {rows.length ? (
        <RankedBars label={title} onSelect={onPick ? (k) => onPick(k) : undefined}
          rows={rows.slice(0, 8).map((r) => ({ key: r.key, label: r.label, value: byCost ? r.t.costUsd : r.t.calls,
            display: byCost ? fmtUsd(r.t.costUsd) : `${r.t.calls.toLocaleString('en')} calls`,
            extra: <span className="ml-2 text-xs">{byCost ? `${r.t.calls.toLocaleString('en')} calls · ` : ''}{fmtTokens(r.t.tokensIn + r.t.tokensOut)} tokens</span> }))} />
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
  return (
    <Panel title="Prompt cache by agent" description="Cached ÷ input tokens, and the prompt prefix versions of the period (newest first)">
      <ul className="divide-y text-sm" data-testid="ai-usage-cache">
        {agents.slice(0, 12).map((a) => {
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

/** 0.38 (TES-383): the last 30 days of one project, small: totals and the cost per day (Server admin › AI › Projects › a project, Settings › AI). */
export function AiUsageMini({ scope }: { scope: AiScope }) {
  const q = useQuery({ queryKey: [...aiKeys.scope(scope), 'usage-mini'], queryFn: () => aiLogApi(scope).usage({ days: '30' }), retry: false, staleTime: 30_000 })
  const u = q.data
  if (q.error) return <p className="text-sm text-muted-foreground">Usage could not be loaded.</p>
  return (
    <div className="space-y-3" data-testid="ai-usage-mini">
      <h3 className="text-xs font-medium text-muted-foreground">Last 30 days</h3>
      <div className="grid grid-cols-3 gap-2 sm:gap-3">
        <Kpi label="Cost" icon={<Coins className="size-3.5" />} value={fmtUsd(u?.total.costUsd ?? null)} loading={!u} />
        <Kpi label="Calls" icon={<ScrollText className="size-3.5" />} value={u ? u.total.calls.toLocaleString('en') : '–'} loading={!u} />
        <Kpi label="Tokens" icon={<Hash className="size-3.5" />} value={u ? fmtTokens(u.total.tokensIn + u.total.tokensOut) : '–'} loading={!u} />
      </div>
      {!u ? <Skeleton className="h-40 rounded-lg" /> : u.total.calls > 0 ? <CostChart rows={daily(u, 30)} />
        : <EmptyState variant="card" size="compact" title="No AI calls in the last 30 days" />}
    </div>
  )
}

export function AiUsageView({ scope }: { scope: AiScope }) {
  const { f, set } = useAiLogFilters()
  const qc = useQueryClient()
  const q = useAiUsage(scope, f)
  const u = q.data
  const days = Number(f.days ?? 30)
  const b = u?.budget
  return (
    <div className="space-y-4" data-testid="ai-usage">
      <AiLogFilterBar scope={scope} usage={u} show={['feature', 'model', 'project']} onRefresh={() => { void q.refetch(); void qc.invalidateQueries({ queryKey: ['ai-usage-agents'] }) }} fetching={q.isFetching} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="Cost" icon={<Coins className="size-3.5" />} value={fmtUsd(u?.total.costUsd ?? null)} loading={!u} sub={u && u.total.calls > 0 && u.total.costUsd === 0 ? 'No prices known' : null} />
            <Kpi label="Calls" icon={<ScrollText className="size-3.5" />} value={u ? u.total.calls.toLocaleString('en') : '–'} loading={!u} sub={u && (u.total.errors || u.total.refused) ? `${u.total.errors} errors · ${u.total.refused} refused` : null} />
            <Kpi label="Tokens in / out" icon={<Hash className="size-3.5" />} value={u ? `${fmtTokens(u.total.tokensIn)} / ${fmtTokens(u.total.tokensOut)}` : '–'} loading={!u} sub={u?.total.tokensCached ? `${fmtTokens(u.total.tokensCached)} cached (${fmtRatio(u.cacheHitRatio)} of input)` : null} />
            <Kpi label="Average latency" icon={<Timer className="size-3.5" />} value={fmtMs(u?.total.avgLatencyMs ?? null)} loading={!u} />
          </div>
          {b && (
            <Panel title={`Budget, ${PERIOD_NOUN[b.period]} (UTC)`} description={b.limitUsd === null ? 'No limit: AI is not capped.' : `Spend against the limit per ${b.period}. At the limit, AI calls stop until the period resets.`}>
              <BudgetBar spent={b.spentUsd} limit={b.limitUsd} period={b.period} resetsAt={b.resetsAt} />
            </Panel>
          )}
          {!u ? <Skeleton className="h-64 rounded-xl" /> : u.total.calls === 0 ? (
            <EmptyState icon={Bot} title="No AI calls in this period" variant="card">Usage shows up as soon as someone uses an AI action, the assistant, AI translation, an automation's AI step or an AI plugin.</EmptyState>
          ) : (
            <>
              <div className="grid gap-3 xl:grid-cols-2">
                <Panel title="Cost per day" description="US dollars, as the provider reported or priced in Server admin › AI (UTC days)">
                  <CostChart rows={daily(u, days)} />
                </Panel>
                <Panel title="Tokens per day" description="Input and output tokens (UTC days)">
                  <TimeChart label="Tokens per day" data={daily(u, days)} interval={86400} kind="bar" stacked series={[{ key: 'input', label: 'Input', color: C.blue }, { key: 'output', label: 'Output', color: C.orange }]} yFormat={(v) => Math.round(v).toLocaleString('en')} />
                </Panel>
              </div>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                <Ranked title="By model" rows={u.byModel.map((m) => ({ key: m.model ?? '', label: m.model ? <span className="font-mono text-xs">{m.model}</span> : <span className="text-muted-foreground">No model (stopped before a call)</span>, t: m }))} empty="No models yet" onPick={(k) => k && set({ model: k })} />
                <Ranked title="By feature" rows={u.byFeature.map((x) => ({ key: x.feature, label: featureLabel(x.feature), t: x }))} empty="No features yet" onPick={(k) => set({ feature: k.startsWith('plugin:') ? 'plugin' : k })} />
                <Ranked title="By person or agent" rows={u.byUser.map((x) => ({ key: x.id ?? '', label: x.label ?? x.id ?? 'Unknown', t: x }))} empty="Nobody yet" />
                {u.byProject && <Ranked title="By project" rows={u.byProject.map((x) => ({ key: x.projectId, label: x.name ?? x.projectId, t: x }))} empty="No projects yet" onPick={(k) => set({ project: k })} />}
              </div>
              {/* A project shows its agents in AgentUsage (By agent) right below, prompt cache included. */}
              {scope.kind !== 'project' && !!u.byAgent?.length && <PromptCache agents={u.byAgent} />}
            </>
          )}
        </>
      )}
    </div>
  )
}
