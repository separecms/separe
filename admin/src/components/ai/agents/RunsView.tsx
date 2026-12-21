// TES-551 (M2, an M1 leftover): the project's AI runs (Settings › AI › Calls › Runs): background runs of custom
// agents and the assistant's turns. People see the runs they started; project admins see every run. Filters live in the
// URL (agent, state, trigger, kind; "state" because "status" is the AI calls' filter on the same page); a row opens the
// run's page (settings/ai/calls/<id>). The list refreshes while a run is active. TES-551 (M6): a run another agent
// delegated to is marked and indented by its depth; ?tree=<run> shows one top-level run with every run below it.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { Bot, CornerDownRight, Hand, ListTree, Workflow, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { fmtUsd, fmtTokens } from '@/lib/ai-governance'
import { fmtDateTime, fmtFull, displayTz } from '@/lib/analytics-filters'
import { detailHref } from '@/lib/detail-pages'
import { RUN_STATUS_LABEL, RUN_TRIGGER_LABEL, aiAgentKeys, aiRunsApi, fmtDuration, isActive, starterLabel, useAgentList, useRunEvents, type RunListItem, type RunQuery, type RunStatus, type RunTrigger } from '@/lib/ai-agents'
import { Badge } from '@/components/ui/badge'
import { ListHeader, useListDensity, useListUrlState, type ListSort, type ListViewSpec } from '@/components/app/list-header' // TES-779
import { clearListView } from '@/lib/list-view'
import { LIST_RANGES, useListPeriod } from '@/lib/list-period' // TES-798
import { PeriodPicker } from '@/components/app/filter-bar'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/app/common'
import { useTableState, type Column } from '@/components/app/data-table'
import { LogList } from '@/components/app/LogList'
import { cn } from '@/lib/utils'
import { RunStatusBadge } from './parts'
import { useProjectMembers } from '@/lib/queries'
import { ToneBadge } from '@/components/app/ToneBadge'

/**
 * TES-779: the runs list's view in the URL (the list header): the search (run id, task, error), the agent, the status
 * ("state": "status" is the AI calls' filter on the same page), the trigger and the kind, one value each (the API takes
 * one); `tree` is a scope a link opens (a run's page), shown as a chip. The sort is newest first or by cost.
 */
const STATUS_VALUES = (Object.keys(RUN_STATUS_LABEL) as RunStatus[]).map((s) => ({ value: s, label: RUN_STATUS_LABEL[s] }))
const TRIGGER_VALUES = (Object.keys(RUN_TRIGGER_LABEL) as RunTrigger[]).map((s) => ({ value: s, label: RUN_TRIGGER_LABEL[s] }))
const KIND_VALUES = [{ value: 'background', label: 'Background runs' }, { value: 'assistant', label: 'Assistant turns' }]
const SORTS: ListSort[] = [{ id: 'time', label: 'Started', kind: 'time' }, { id: 'cost', label: 'Cost', kind: 'number' }]

export function useMemberNames() {
  const p = useProject()
  const q = useProjectMembers(p.pid)
  return useMemo(() => (q.data ? new Map(q.data.map((m) => [m.id, m.name || m.email])) : undefined), [q.data])
}

/**
 * The list comes newest first, so a delegated run (started after its parent) would sit above the run that started it.
 * Keep the top-level runs newest first and put each run's delegated runs right below it, oldest first, as a tree reads.
 */
function treeOrder(rows: RunListItem[]): RunListItem[] {
  const ids = new Set(rows.map((r) => r.id))
  const children = new Map<string, RunListItem[]>()
  for (const r of rows) if (r.parentRunId && ids.has(r.parentRunId)) children.set(r.parentRunId, [...(children.get(r.parentRunId) ?? []), r])
  const out: RunListItem[] = []
  const walk = (r: RunListItem) => { out.push(r); for (const c of [...(children.get(r.id) ?? [])].reverse()) walk(c) }
  for (const r of rows) if (!r.parentRunId || !ids.has(r.parentRunId)) walk(r)
  return out
}

export function RunsView({ listPath }: { listPath: string }) {
  const p = useProject()
  const { search } = useLocation()
  const [params, setParams] = useSearchParams()
  const agents = useAgentList(p.pid)
  const agentsOn = !!agents.data?.module.agents
  const agentValues = useMemo(() => (agents.data?.agents ?? []).map((a) => ({ value: a.slug, label: a.name })), [agents.data])
  const spec = useMemo(() => ({ dims: [
    { id: 'agent', label: 'Agent', hint: 'The assistant, an action or a custom agent', single: true, values: agentValues },
    { id: 'state', label: 'Status', hint: 'Running, waiting, succeeded, failed…', single: true, values: STATUS_VALUES },
    { id: 'trigger', label: 'Trigger', hint: 'Where it was started: the Studio, MCP, the API, an automation', single: true, values: TRIGGER_VALUES },
    ...(agentsOn ? [{ id: 'kind', label: 'Kind', hint: 'Background runs of custom agents, or turns of the assistant', single: true, values: KIND_VALUES }] : []),
  ] }) satisfies ListViewSpec, [agentValues, agentsOn])
  const v = useListUrlState(spec)
  const tree = params.get('tree') ?? undefined
  const period = useListPeriod() // TES-798: when the run started (Any time by default)
  const t = useTableState({ defaultSort: 'time', defaultPageSize: 50, resetOn: [v.query, tree, period.query] })
  const one = (id: string) => v.dims[id]?.in[0]
  const f = useMemo<RunQuery>(() => Object.fromEntries(Object.entries({ agent: one('agent'), status: one('state'), trigger: one('trigger'), kind: one('kind'), tree, q: v.q || undefined, sort: t.sort === 'time' ? undefined : t.sort, order: t.order === 'desc' ? undefined : t.order, ...period.query })
    .filter(([, x]) => x)) as RunQuery, [v.dims, v.q, tree, t.sort, t.order, period.query]) // eslint-disable-line react-hooks/exhaustive-deps
  const active = v.count + (tree ? 1 : 0) + (period.active ? 1 : 0)
  const clearAll = () => setParams((cur) => { const n = clearListView(cur, spec); for (const k of ['tree', 'range', 'from', 'to']) n.delete(k); return n }, { replace: true })
  const members = useMemberNames()
  const q = useQuery({
    queryKey: [...aiAgentKeys.runs(p.pid), f], queryFn: () => aiRunsApi(p.pid).list(f), placeholderData: (prev) => prev, retry: false,
  })
  // TES-551: active runs report their progress over SSE (at most 5 followed); the list refetches when one moves.
  useRunEvents(p.pid, (q.data ?? []).filter((r) => isActive(r.status)).map((r) => r.id), () => { void q.refetch() })
  const density = useListDensity('ai-runs', 'compact')
  // Newest first, a run's delegated runs sit under it (treeOrder); another sort shows the rows as the server sorted them.
  const rows = useMemo(() => (q.data ? (f.sort || f.order ? q.data : treeOrder(q.data)) : undefined), [q.data, f.sort, f.order])
  const pageRows = rows?.slice((t.page - 1) * t.pageSize, t.page * t.pageSize)
  const columns = useMemo<Column<RunListItem>[]>(() => [
    { id: 'time', header: 'Started', sortable: true, width: '8.5rem', showFrom: 'sm', className: 'whitespace-nowrap text-muted-foreground', cell: (r) => <span title={fmtFull(r.createdAt)}>{fmtDateTime(r.createdAt, false)}</span> },
    { id: 'what', header: 'Agent and trigger', primary: true, cell: (r) => (
      <div className={cn('min-w-0 space-y-0.5', (r.depth ?? 0) === 1 && 'pl-3', (r.depth ?? 0) >= 2 && 'pl-6')} data-depth={r.depth ?? 0}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          {r.parentRunId && <CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" aria-label="Delegated by another agent's run" />}
          <span className="truncate font-medium">{r.agent?.name ?? 'A deleted agent'}</span>
          {r.dryRun && <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">Dry run</Badge>}
          {r.status === 'waiting' && r.waiting?.kind !== 'paused' && (r.waiting?.kind === 'child_run'
            ? <Badge variant="outline" className="h-4 gap-0.5 px-1 text-[10px] font-normal" data-testid="run-waiting-child"><Workflow className="size-2.5" aria-hidden />Waits for an agent</Badge>
            : <ToneBadge tone="warn" className="h-4 gap-0.5 px-1 text-[10px] font-normal" data-testid="run-waiting-badge"><Hand className="size-2.5" aria-hidden />Needs a person</ToneBadge>)}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>{RUN_TRIGGER_LABEL[r.trigger] ?? r.trigger}{r.background ? '' : ' · assistant'}</span>
          <span className="truncate">{starterLabel(r.starter, members)}</span>
          <span className="@sm:hidden">{fmtDateTime(r.createdAt, false)}</span>
          <span className="tabular-nums @sm:hidden">{fmtUsd(r.costUsd)}</span>
        </div>
        {r.error && (r.stopped
          ? <p className="line-clamp-1 text-xs text-muted-foreground" title={r.error.message}>{r.stopped.left ? `Left to do: ${r.stopped.left}` : r.error.message}</p>
          : <p className="line-clamp-1 text-xs text-red-700 dark:text-red-400" title={r.error.message}>{r.error.code}: {r.error.message}</p>)}
      </div>
    ) },
    // TES-932: beside the agent, so how a run ended shows without scrolling the table.
    { id: 'status', header: 'Status', width: '10rem', cell: (r) => <RunStatusBadge status={r.status} stopped={r.stopped} waiting={r.waiting} /> },
    { id: 'work', header: 'Steps', title: 'Steps / tool calls', showFrom: 'lg', width: '6.5rem', align: 'right', className: 'tabular-nums whitespace-nowrap', cell: (r) => <span>{r.steps} / {r.toolCalls}</span> },
    { id: 'writes', header: 'Writes', showFrom: 'md', width: '4.5rem', align: 'right', className: 'tabular-nums', cell: (r) => r.writes },
    { id: 'tokens', header: 'Tokens in / out', showFrom: 'xl', width: '8rem', align: 'right', className: 'tabular-nums whitespace-nowrap text-muted-foreground', cell: (r) => `${fmtTokens(r.tokensIn)} / ${fmtTokens(r.tokensOut)}` },
    { id: 'cost', header: 'Cost', sortable: true, showFrom: 'sm', width: '5.5rem', align: 'right', className: 'tabular-nums', cell: (r) => fmtUsd(r.costUsd) },
    { id: 'time-spent', header: 'Took', showFrom: 'lg', width: '6rem', align: 'right', className: 'tabular-nums whitespace-nowrap text-muted-foreground', cell: (r) => (r.finishedAt && r.startedAt ? fmtDuration(new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime()) : r.activeMs ? fmtDuration(r.activeMs) : '–') },
  ], [members])
  const empty = active > 0
    ? <EmptyState icon={ListTree} title="No runs match these filters" variant="card" action={<Button variant="outline" size="sm" onClick={clearAll}>Clear filters</Button>}>Remove a filter to see more.</EmptyState>
    : <EmptyState icon={Bot} title="No runs yet" variant="card" data-testid="runs-empty">
        {agentsOn ? 'Every run of an agent shows up here: the assistant’s answers and the background runs of custom agents, started in the Studio, over MCP, the API or an automation.' : 'Every answer of the assistant shows up here as a run, with its model and tool steps.'}
      </EmptyState>
  return (
    <div className="space-y-4" data-testid="runs-view">
      {/* TES-779: the list header: search, Filter (agent, status, trigger, kind) with chips, Display (sort, density), the menu. */}
      <ListHeader id="runs" view={v} dims={spec.dims} density={density} search={{ placeholder: 'Search run id, task or error', label: 'Search runs' }}
        leading={<PeriodPicker value={period.value} ranges={LIST_RANGES} anyTime onChange={period.set} />}
        sort={{ state: t, options: SORTS, defaultSort: 'time' }}
        refresh={{ onRefresh: () => { void q.refetch() }, fetching: q.isFetching }}
        count={rows ? `${rows.length.toLocaleString()} ${rows.length === 1 ? 'run' : 'runs'}` : undefined}
        chips={tree && (
          <span role="listitem" className="inline-flex h-7 items-center gap-1.5 rounded-md border bg-secondary pr-1 pl-2 text-xs" data-testid="runs-tree-filter">
            <Workflow className="size-3.5 text-muted-foreground" aria-hidden />One run and the runs it delegated to
            <button type="button" className="rounded-sm p-0.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" onClick={() => setParams((cur) => { const n = new URLSearchParams(cur); n.delete('tree'); n.delete('page'); return n }, { replace: true })} aria-label="Show every run"><X className="size-3" aria-hidden /></button>
          </span>
        )} />
      <LogList label="AI runs" columns={columns} rows={pageRows} total={rows?.length} rowKey={(r) => r.id} state={t} itemLabel="runs" dense={density.value === 'compact'} pageKeys maxHeight={null}
        loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()}
        rowHref={(r) => detailHref(listPath, r.id, search)} rowLabel={(r) => `${r.agent?.name ?? 'Agent'}, ${RUN_STATUS_LABEL[r.status]}, ${fmtDateTime(r.createdAt)}`}
        rowProps={(r) => ({ 'data-testid': 'run-row', 'data-id': r.id, 'data-status': r.status, 'data-agent': r.agent?.slug ?? '', className: cn(r.status === 'waiting' && r.waiting?.kind !== 'child_run' && 'bg-amber-500/[0.04]') })}
        empty={empty} />
      <p className="text-xs text-muted-foreground">Times in {displayTz()}. {p.can('admin') ? 'You see every run of the project.' : 'You see the runs you started.'} {f.sort || f.order ? 'The first 200 runs that match, in this order.' : 'The newest 200 runs that match.'}</p>
    </div>
  )
}
