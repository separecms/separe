// TES-551 (M2, an M1 leftover): the project's AI runs (Settings › AI › Activity, TES-626): background runs of custom
// agents and the assistant's turns. People see the runs they started; project admins see every run. Filters live in the
// URL (agent, state, trigger, kind; "state" because "status" is the AI calls' filter on the same page); a row opens the
// run's page (settings/ai/activity/<id>). The list refreshes while a run is active. TES-551 (M6): a run another agent
// delegated to is marked and indented by its depth; ?tree=<run> shows one top-level run with every run below it.
import { useMemo, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useSearchParams } from 'react-router'
import { Bot, CornerDownRight, Hand, ListTree, RefreshCw, Workflow, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { fmtUsd, fmtTokens } from '@/lib/ai-governance'
import { fmtDateTime, fmtFull, displayTz } from '@/lib/analytics-filters'
import { detailHref } from '@/lib/detail-pages'
import { RUN_STATUS_LABEL, RUN_TRIGGER_LABEL, aiAgentKeys, aiRunsApi, fmtDuration, isActive, starterLabel, useAgentList, useRunEvents, type RunListItem, type RunQuery, type RunStatus, type RunTrigger } from '@/lib/ai-agents'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState } from '@/components/app/common'
import { useTableState, type Column } from '@/components/app/data-table'
import { LogList } from '@/components/app/LogList'
import { cn } from '@/lib/utils'
import { RunStatusBadge } from './parts'
import { useProjectMembers } from '@/lib/queries'

const ALL = '__all'
const KEYS = ['agent', 'state', 'trigger', 'kind', 'tree'] as const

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

function FilterSelect({ label, value, onChange, options, all, testId }: { label: string; value: string | undefined; onChange: (v: string | null) => void; options: { id: string; label: ReactNode }[]; all: string; testId: string }) {
  return (
    <Select value={value ?? ALL} onValueChange={(v) => onChange(v === ALL ? null : v)}>
      <SelectTrigger size="sm" className="w-full min-w-0 sm:w-auto sm:max-w-56" aria-label={label} data-testid={testId}><SelectValue /></SelectTrigger>
      <SelectContent position="popper">
        <SelectItem value={ALL}>{all}</SelectItem>
        {options.map((o) => <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

export function RunsView({ activityPath }: { activityPath: string }) {
  const p = useProject()
  const { search } = useLocation()
  const [params, setParams] = useSearchParams()
  const u = useMemo(() => Object.fromEntries(KEYS.map((k) => [k, params.get(k) ?? undefined]).filter(([, v]) => v)) as Partial<Record<(typeof KEYS)[number], string>>, [params])
  const f = useMemo<RunQuery>(() => Object.fromEntries(Object.entries({ agent: u.agent, status: u.state, trigger: u.trigger, kind: u.kind, tree: u.tree }).filter(([, v]) => v)) as RunQuery, [u])
  const set = (patch: Partial<Record<(typeof KEYS)[number], string | null>>) => setParams((cur) => {
    const n = new URLSearchParams(cur)
    for (const [k, v] of Object.entries(patch)) { if (!v) n.delete(k); else n.set(k, v) }
    n.delete('page')
    return n
  }, { replace: true })
  const active = KEYS.filter((k) => u[k]).length
  const agents = useAgentList(p.pid)
  const members = useMemberNames()
  const q = useQuery({
    queryKey: [...aiAgentKeys.runs(p.pid), f], queryFn: () => aiRunsApi(p.pid).list(f), placeholderData: (prev) => prev, retry: false,
  })
  // TES-551: active runs report their progress over SSE (at most 5 followed); the list refetches when one moves.
  useRunEvents(p.pid, (q.data ?? []).filter((r) => isActive(r.status)).map((r) => r.id), () => { void q.refetch() })
  const t = useTableState({ defaultPageSize: 50, resetOn: f })
  const rows = useMemo(() => (q.data ? treeOrder(q.data) : undefined), [q.data])
  const pageRows = rows?.slice((t.page - 1) * t.pageSize, t.page * t.pageSize)
  const agentsOn = !!agents.data?.module.agents
  const columns = useMemo<Column<RunListItem>[]>(() => [
    { id: 'time', header: 'Started', width: '8.5rem', showFrom: 'sm', className: 'whitespace-nowrap text-muted-foreground', cell: (r) => <span title={fmtFull(r.createdAt)}>{fmtDateTime(r.createdAt, false)}</span> },
    { id: 'what', header: 'Agent and trigger', primary: true, cell: (r) => (
      <div className={cn('min-w-0 space-y-0.5', (r.depth ?? 0) === 1 && 'pl-3', (r.depth ?? 0) >= 2 && 'pl-6')} data-depth={r.depth ?? 0}>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          {r.parentRunId && <CornerDownRight className="size-3.5 shrink-0 text-muted-foreground" aria-label="Delegated by another agent's run" />}
          <span className="truncate font-medium">{r.agent?.name ?? 'A deleted agent'}</span>
          {r.dryRun && <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal">Dry run</Badge>}
          {r.status === 'waiting' && (r.waiting?.kind === 'child_run'
            ? <Badge variant="outline" className="h-4 gap-0.5 px-1 text-[10px] font-normal" data-testid="run-waiting-child"><Workflow className="size-2.5" aria-hidden />Waits for an agent</Badge>
            : <Badge variant="outline" className="h-4 gap-0.5 border-amber-500/40 px-1 text-[10px] font-normal text-amber-700 dark:text-amber-400" data-testid="run-waiting-badge"><Hand className="size-2.5" aria-hidden />Needs a person</Badge>)}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>{RUN_TRIGGER_LABEL[r.trigger] ?? r.trigger}{r.background ? '' : ' · assistant'}</span>
          <span className="truncate">{starterLabel(r.starter, members)}</span>
          <span className="@sm:hidden">{fmtDateTime(r.createdAt, false)}</span>
          <span className="tabular-nums @sm:hidden">{fmtUsd(r.costUsd)}</span>
        </div>
        {r.error && <p className="line-clamp-1 text-xs text-red-700 dark:text-red-400" title={r.error.message}>{r.error.code}: {r.error.message}</p>}
      </div>
    ) },
    { id: 'work', header: 'Steps', title: 'Steps / tool calls', showFrom: 'lg', width: '6.5rem', align: 'right', className: 'tabular-nums whitespace-nowrap', cell: (r) => <span>{r.steps} / {r.toolCalls}</span> },
    { id: 'writes', header: 'Writes', showFrom: 'md', width: '4.5rem', align: 'right', className: 'tabular-nums', cell: (r) => r.writes },
    { id: 'tokens', header: 'Tokens in / out', showFrom: 'xl', width: '8rem', align: 'right', className: 'tabular-nums whitespace-nowrap text-muted-foreground', cell: (r) => `${fmtTokens(r.tokensIn)} / ${fmtTokens(r.tokensOut)}` },
    { id: 'cost', header: 'Cost', showFrom: 'sm', width: '5.5rem', align: 'right', className: 'tabular-nums', cell: (r) => fmtUsd(r.costUsd) },
    { id: 'time-spent', header: 'Took', showFrom: 'lg', width: '6rem', align: 'right', className: 'tabular-nums whitespace-nowrap text-muted-foreground', cell: (r) => (r.finishedAt && r.startedAt ? fmtDuration(new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime()) : r.activeMs ? fmtDuration(r.activeMs) : '–') },
    { id: 'status', header: 'Status', width: '7.5rem', cell: (r) => <RunStatusBadge status={r.status} /> },
  ], [members])
  const agentOptions = (agents.data?.agents ?? []).map((a) => ({ id: a.slug, label: a.name }))
  if (f.agent && !agentOptions.some((a) => a.id === f.agent)) agentOptions.unshift({ id: f.agent, label: f.agent })
  const empty = active > 0
    ? <EmptyState icon={ListTree} title="No runs match these filters" variant="card" action={<Button variant="outline" size="sm" onClick={() => set({ agent: null, state: null, trigger: null, kind: null, tree: null })}>Clear filters</Button>}>Remove a filter to see more.</EmptyState>
    : <EmptyState icon={Bot} title="No runs yet" variant="card" data-testid="runs-empty">
        {agentsOn ? 'Every run of an agent shows up here: the assistant’s answers and the background runs of custom agents, started in the Studio, over MCP, the API or an automation.' : 'Every answer of the assistant shows up here as a run, with its model and tool steps.'}
      </EmptyState>
  return (
    <div className="space-y-4" data-testid="runs-view">
      <div role="group" aria-label="Filters" className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center" data-testid="runs-filters">
        <FilterSelect label="Agent" value={f.agent} onChange={(v) => set({ agent: v })} options={agentOptions} all="All agents" testId="runs-agent" />
        <FilterSelect label="Status" value={f.status} onChange={(v) => set({ state: v })} options={(Object.keys(RUN_STATUS_LABEL) as RunStatus[]).map((s) => ({ id: s, label: RUN_STATUS_LABEL[s] }))} all="Any status" testId="runs-status" />
        <FilterSelect label="Trigger" value={f.trigger} onChange={(v) => set({ trigger: v })} options={(Object.keys(RUN_TRIGGER_LABEL) as RunTrigger[]).map((s) => ({ id: s, label: RUN_TRIGGER_LABEL[s] }))} all="Any trigger" testId="runs-trigger" />
        {agentsOn && <FilterSelect label="Kind" value={f.kind} onChange={(v) => set({ kind: v })} options={[{ id: 'background', label: 'Background runs' }, { id: 'assistant', label: 'Assistant turns' }]} all="Every kind" testId="runs-kind" />}
        {f.tree && <Badge variant="secondary" className="col-span-2 h-8 w-fit gap-1.5 font-normal" data-testid="runs-tree-filter"><Workflow className="size-3.5" aria-hidden />One run and the runs it delegated to<button type="button" className="-mr-1 rounded-sm p-0.5 hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" onClick={() => set({ tree: null })} aria-label="Show every run"><X className="size-3" aria-hidden /></button></Badge>}
        <div className="col-span-2 flex items-center gap-2 sm:ml-auto">
          {active > 0 && <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => set({ agent: null, state: null, trigger: null, kind: null, tree: null })}><X />Clear filters</Button>}
          <Button size="sm" variant="ghost" onClick={() => q.refetch()} disabled={q.isFetching} aria-label="Refresh" title="Refresh"><RefreshCw className={cn(q.isFetching && 'animate-spin')} /></Button>
        </div>
      </div>
      <LogList label="AI runs" columns={columns} rows={pageRows} total={rows?.length} rowKey={(r) => r.id} state={t} itemLabel="runs" dense pageKeys maxHeight={null}
        loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()}
        rowHref={(r) => detailHref(activityPath, r.id, search)} rowLabel={(r) => `${r.agent?.name ?? 'Agent'}, ${RUN_STATUS_LABEL[r.status]}, ${fmtDateTime(r.createdAt)}`}
        rowProps={(r) => ({ 'data-testid': 'run-row', 'data-id': r.id, 'data-status': r.status, 'data-agent': r.agent?.slug ?? '', className: cn(r.status === 'waiting' && r.waiting?.kind !== 'child_run' && 'bg-amber-500/[0.04]') })}
        empty={empty} />
      <p className="text-xs text-muted-foreground">Times in {displayTz()}. {p.can('admin') ? 'You see every run of the project.' : 'You see the runs you started.'} The newest 200 runs that match.</p>
    </div>
  )
}
