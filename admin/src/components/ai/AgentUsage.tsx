// TES-551 (M5): Settings › AI › Activity › By agent. The project's AI use per agent over the report's period (the
// period filter at the top of Activity, in the URL): calls, failed
// calls, tokens in and out, cost, the average cost of a run, and (only when a provider reported prompt-cache use in the
// period) the cached input tokens and the cache ratio. Calls without an agent (AI actions outside the actions agent,
// translation, plugins, the eval judge) are grouped by their feature. A table from md up, stacked cards on phones.
// API: GET /v1/projects/:pid/ai/usage/agents?days= (lib/ai-memory.ts agentUsageApi; src/ai/evals/usage.ts).
import { useQuery } from '@tanstack/react-query'
import { Bot, Puzzle } from 'lucide-react'
import { agentUsageApi, type AgentUsage as AgentUsageData, type AgentUsageRow } from '@/lib/ai-memory'
import { featureLabel, fmtTokens, fmtUsd } from '@/lib/ai-governance'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { EmptyState, ErrorState, SectionCard } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { pct } from '@/lib/format'
import { useAiLogFilters } from './AiLog'

const rowName = (r: AgentUsageRow) => (r.agent ? r.agent.name : featureLabel(r.feature ?? 'unknown'))
const kindLabel = (r: AgentUsageRow) => (!r.agent ? 'Without an agent' : r.agent.kind === 'custom' ? 'Custom agent' : r.agent.kind === 'assistant' ? 'Built-in assistant' : r.agent.kind === 'actions' ? 'AI actions' : 'Agent')

export function AgentUsage({ pid }: { pid: string }) {
  // The report's period (the filter bar above, whose Refresh also reloads this): one period for the whole page.
  const { f } = useAiLogFilters()
  const period = f.from || f.to ? { from: f.from, to: f.to } : { days: Number(f.days ?? 30) }
  const q = useQuery({ queryKey: ['ai-usage-agents', pid, period], queryFn: () => agentUsageApi(pid, period), retry: false, staleTime: 30_000, placeholderData: (prev) => prev })
  const u = q.data
  return (
    <SectionCard id="ai-usage-agents" title="By agent" description="Cost and prompt-cache use of each agent in the period above. Calls without an agent are grouped by feature.">
      <div data-testid="agent-usage" data-state={q.error ? 'error' : !u ? 'loading' : u.agents.length ? 'ok' : 'empty'} aria-busy={q.isFetching}>
        {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
          : !u ? <div className="space-y-2" aria-label="Loading usage by agent"><Skeleton className="h-8" /><Skeleton className="h-8" /><Skeleton className="h-8" /></div>
          : u.agents.length === 0 ? <EmptyState size="compact" icon={Bot} title="No AI calls in this period" data-testid="agent-usage-empty">Usage per agent shows up as soon as an agent, the assistant or an AI feature calls a model.</EmptyState>
          : <Loaded u={u} />}
      </div>
    </SectionCard>
  )
}

function Loaded({ u }: { u: AgentUsageData }) {
  const cache = u.cache.reported
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground" data-testid="agent-usage-totals">
        <span className="tabular-nums">{u.totals.calls.toLocaleString('en')}</span> calls, <span className="tabular-nums">{fmtUsd(u.totals.costUsd)}</span> in total.{' '}
        {cache ? <>Prompt cache: <span className="tabular-nums">{fmtTokens(u.totals.tokensCached)}</span> input tokens served from the cache ({pct(u.totals.cacheRatio)}).</>
          : <span data-testid="agent-usage-no-cache">No provider reported prompt-cache use in this period.</span>}
      </p>
      {/* md and up: a table; the cache columns only when a provider reported cache use. */}
      <div className="hidden md:block">
        <Table aria-label="Usage by agent">
          <TableHeader>
            <TableRow>
              <TableHead>Agent or feature</TableHead>
              <TableHead className="text-right">Calls</TableHead>
              <TableHead className="hidden text-right lg:table-cell">Failed</TableHead>
              <TableHead className="text-right">Tokens in / out</TableHead>
              {cache && <TableHead className="text-right">Cached</TableHead>}
              {cache && <TableHead className="text-right">Cache ratio</TableHead>}
              <TableHead className="text-right">Avg. per run</TableHead>
              <TableHead className="text-right">Cost</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {u.agents.map((r) => (
              <TableRow key={r.key} data-testid="agent-usage-row" data-key={r.key}>
                <TableCell className="max-w-64"><Name r={r} /></TableCell>
                <TableCell className="text-right tabular-nums">{r.calls.toLocaleString('en')}</TableCell>
                <TableCell className={cn('hidden text-right tabular-nums lg:table-cell', r.failed ? 'text-red-700 dark:text-red-400' : 'text-muted-foreground')}>{r.failed.toLocaleString('en')}</TableCell>
                <TableCell className="text-right whitespace-nowrap text-muted-foreground tabular-nums">{fmtTokens(r.tokensIn)} / {fmtTokens(r.tokensOut)}</TableCell>
                {cache && <TableCell className="text-right text-muted-foreground tabular-nums">{fmtTokens(r.tokensCached)}</TableCell>}
                {cache && <TableCell className="text-right tabular-nums" data-testid="agent-usage-cache-ratio">{pct(r.cacheRatio)}</TableCell>}
                <TableCell className="text-right text-muted-foreground tabular-nums" title={r.runs ? `${r.runs} run${r.runs === 1 ? '' : 's'}${r.dryRuns ? `, ${r.dryRuns} dry` : ''}` : undefined}>{r.avgRunUsd === null ? '–' : fmtUsd(r.avgRunUsd)}</TableCell>
                <TableCell className="text-right font-medium tabular-nums">{fmtUsd(r.costUsd)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {/* Phones: one card per row. */}
      <ul className="space-y-2 md:hidden" aria-label="Usage by agent">
        {u.agents.map((r) => (
          <li key={r.key} className="min-w-0 rounded-lg border px-3 py-2.5" data-testid="agent-usage-card" data-key={r.key}>
            <div className="flex min-w-0 items-start justify-between gap-3">
              <Name r={r} />
              <span className="shrink-0 text-sm font-medium tabular-nums">{fmtUsd(r.costUsd)}</span>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
              <Item label="Calls" value={`${r.calls.toLocaleString('en')}${r.failed ? ` (${r.failed} failed)` : ''}`} />
              <Item label="Tokens in / out" value={`${fmtTokens(r.tokensIn)} / ${fmtTokens(r.tokensOut)}`} />
              <Item label="Avg. per run" value={r.avgRunUsd === null ? '–' : fmtUsd(r.avgRunUsd)} />
              {cache && <Item label="Cached" value={`${fmtTokens(r.tokensCached)} (${pct(r.cacheRatio)})`} />}
            </dl>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Name({ r }: { r: AgentUsageRow }) {
  const Icon = r.agent ? Bot : Puzzle
  return (
    <span className="flex min-w-0 items-start gap-2">
      <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium" data-testid="agent-usage-name">{rowName(r)}</span>
        <span className="block truncate text-xs text-muted-foreground">{kindLabel(r)}{r.runs ? ` · ${r.runs} run${r.runs === 1 ? '' : 's'}` : ''}</span>
      </span>
    </span>
  )
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="truncate tabular-nums">{value}</dd>
    </div>
  )
}
