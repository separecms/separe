// 0.37 (TES-374): the AI log (decision 4b): every LLM call of the instance or of one project, shown as the calls of
// Server admin › AI › Activity and Settings › AI › Activity (TES-626). Filters live in the URL (days, feature, status,
// model, user, project, conversation); on Activity the period, feature, model and project are the report's (the usage
// above the list), and the list adds status and who. 2026-11-16: a row opens the call's own page (./AiCallPage,
// …/ai/activity/<call-id>) with its request and response; the back link keeps the filters. Reading a body is recorded
// server-side (activity ai.log_viewed).
import { useMemo, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useSearchParams } from 'react-router'
import { ArrowRight, Bot, RefreshCw, ScrollText, X } from 'lucide-react'
import { aiLogApi, aiKeys, AI_LOG_FILTER_KEYS, featureLabel, FEATURES, fmtTokens, fmtUsd, STATUS_LABEL, type AiCall, type AiCallStatus, type AiLogFilters, type AiScope, type AiUsage } from '@/lib/ai-governance'
import { fmtDateTime, fmtFull, fmtMs, displayTz } from '@/lib/analytics-filters'
import { detailHref } from '@/lib/detail-pages'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState } from '@/components/app/common'
import { useTableState, type Column } from '@/components/app/data-table'
import { LogList } from '@/components/app/LogList' // TES-517 (B14): the shared log list
import { cn } from '@/lib/utils'
import { AiStatusBadge } from './parts'

export const PERIODS: { id: string; label: string }[] = [{ id: '1', label: 'Last 24 hours' }, { id: '7', label: 'Last 7 days' }, { id: '30', label: 'Last 30 days' }, { id: '90', label: 'Last 90 days' }, { id: '365', label: 'Last 12 months' }]
const ALL = '__all'

/** The log filters of the URL (`days` defaults to 30). */
export function useAiLogFilters() {
  const [params, setParams] = useSearchParams()
  const f = useMemo(() => {
    const out: AiLogFilters = {}
    for (const k of AI_LOG_FILTER_KEYS) { const v = params.get(k); if (v) out[k] = v }
    if (!out.days && !out.from && !out.to) out.days = '30'
    return out
  }, [params])
  const set = (patch: Partial<Record<keyof AiLogFilters, string | null>>) => setParams((p) => {
    const n = new URLSearchParams(p)
    for (const [k, v] of Object.entries(patch)) { if (v === null || v === undefined || v === '' || (k === 'days' && v === '30')) n.delete(k); else n.set(k, v) }
    return n
  }, { replace: true })
  const active = (['feature', 'status', 'model', 'user', 'project', 'conversation'] as const).filter((k) => f[k]).length
  return { f, params, set, active, clear: () => set({ feature: null, status: null, model: null, user: null, project: null, conversation: null }) }
}

/** The usage totals for the current filters (also the source of the model, user and project choices). */
export function useAiUsage(scope: AiScope, f: AiLogFilters) {
  return useQuery({ queryKey: [...aiKeys.scope(scope), 'usage', f], queryFn: () => aiLogApi(scope).usage(f), placeholderData: (prev) => prev, retry: false })
}

function FilterSelect({ label, value, onChange, options, all, testId, className }: { label: string; value: string | undefined; onChange: (v: string | null) => void; options: { id: string; label: ReactNode }[]; all: string; testId: string; className?: string }) {
  return (
    <Select value={value ?? ALL} onValueChange={(v) => onChange(v === ALL ? null : v)}>
      <SelectTrigger size="sm" className={cn('w-full min-w-0 sm:w-auto sm:max-w-56', className)} aria-label={label} data-testid={testId}><SelectValue /></SelectTrigger>
      <SelectContent position="popper">
        <SelectItem value={ALL}>{all}</SelectItem>
        {options.map((o) => <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

/** Period, feature, status, model, who (and project for the instance) as selects; all in the URL. */
export function AiLogFilterBar({ scope, usage, show = ['feature', 'status', 'model', 'user', 'project'], period = true, extra, onRefresh, fetching }: {
  scope: AiScope; usage?: AiUsage; show?: ('feature' | 'status' | 'model' | 'user' | 'project')[]; period?: boolean; extra?: ReactNode; onRefresh?: () => void; fetching?: boolean
}) {
  const { f, set } = useAiLogFilters()
  // "Clear filters" clears the filters this bar shows (Activity has two bars over the same URL).
  const keys = [...show.filter((k) => k !== 'project' || scope.kind === 'instance'), 'conversation'] as (keyof AiLogFilters)[]
  const active = keys.filter((k) => f[k]).length
  const clear = () => set(Object.fromEntries(keys.map((k) => [k, null])))
  const models = usage?.byModel.filter((m) => m.model).map((m) => ({ id: m.model!, label: <span className="font-mono text-xs">{m.model}</span> })) ?? []
  if (f.model && !models.some((m) => m.id === f.model)) models.unshift({ id: f.model, label: <span className="font-mono text-xs">{f.model}</span> })
  const users = usage?.byUser.filter((u) => u.id).map((u) => ({ id: u.id!, label: u.label ?? u.id! })) ?? []
  if (f.user && !users.some((u) => u.id === f.user)) users.unshift({ id: f.user, label: f.user })
  const projects = usage?.byProject?.map((p) => ({ id: p.projectId, label: p.name ?? p.projectId })) ?? []
  if (f.project && !projects.some((p) => p.id === f.project)) projects.unshift({ id: f.project, label: f.project })
  return (
    <div role="group" aria-label="Filters" className="space-y-2" data-testid="ai-log-filters">
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        {period && (
          // On a phone Refresh shares the period's row (alone on a row of its own it looked lost).
          <div className="col-span-2 flex min-w-0 items-center gap-2 sm:contents">
            <Select value={f.days ?? '30'} onValueChange={(v) => set({ days: v, from: null, to: null })}>
              <SelectTrigger size="sm" className="min-w-0 flex-1 sm:w-auto sm:flex-none" aria-label="Period" data-testid="ai-log-period"><SelectValue /></SelectTrigger>
              <SelectContent position="popper">{PERIODS.map((p) => <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>)}</SelectContent>
            </Select>
            {onRefresh && <Button size="sm" variant="ghost" className="shrink-0 sm:hidden" onClick={onRefresh} disabled={fetching} aria-label="Refresh" title="Refresh"><RefreshCw className={cn(fetching && 'animate-spin')} /></Button>}
          </div>
        )}
        {scope.kind === 'instance' && show.includes('project') && <FilterSelect label="Project" value={f.project} onChange={(v) => set({ project: v })} options={projects} all="All projects" testId="ai-log-project" />}
        {show.includes('feature') && <FilterSelect label="Feature" value={f.feature} onChange={(v) => set({ feature: v })} options={FEATURES.map((x) => ({ id: x, label: featureLabel(x) }))} all="All features" testId="ai-log-feature" />}
        {show.includes('status') && <FilterSelect label="Status" value={f.status} onChange={(v) => set({ status: v })} options={(Object.keys(STATUS_LABEL) as AiCallStatus[]).map((x) => ({ id: x, label: STATUS_LABEL[x] }))} all="Any status" testId="ai-log-status" />}
        {show.includes('model') && <FilterSelect label="Model" value={f.model} onChange={(v) => set({ model: v })} options={models} all="All models" testId="ai-log-model" />}
        {show.includes('user') && <FilterSelect label="Who" value={f.user} onChange={(v) => set({ user: v })} options={users} all="Everyone" testId="ai-log-user" />}
        <div className={cn('col-span-2 flex items-center gap-2 sm:ml-auto', period && !extra && !active && 'max-sm:hidden')}>
          {extra}
          {active > 0 && <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={clear} data-testid="ai-log-clear"><X />Clear filters</Button>}
          {onRefresh && <Button size="sm" variant="ghost" className={cn(period && 'max-sm:hidden')} onClick={onRefresh} disabled={fetching} aria-label="Refresh" title="Refresh"><RefreshCw className={cn(fetching && 'animate-spin')} /></Button>}
        </div>
      </div>
      {f.conversation && (
        <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
          <Badge variant="secondary" className="gap-1 font-normal">Conversation <span className="font-mono text-xs">{f.conversation}</span>
            <button type="button" className="rounded-sm hover:text-foreground" aria-label="Clear the conversation filter" onClick={() => set({ conversation: null })}><X className="size-3" /></button></Badge>
        </div>
      )}
    </div>
  )
}

const Totals = ({ usage, loading }: { usage?: AiUsage; loading: boolean }) => {
  const t = usage?.total
  const cell = (label: string, value: ReactNode, sub?: ReactNode) => (
    <div className="min-w-0 rounded-lg border bg-card px-3 py-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      {loading && !t ? <Skeleton className="mt-1 h-5 w-14" /> : <div className="truncate text-base font-semibold tabular-nums">{value}</div>}
      {sub && <div className="truncate text-xs text-muted-foreground tabular-nums">{sub}</div>}
    </div>
  )
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="ai-log-totals">
      {cell('Calls', t ? t.calls.toLocaleString('en') : '–', t && (t.errors || t.refused) ? `${t.errors} errors · ${t.refused} refused` : null)}
      {cell('Cost', fmtUsd(t?.costUsd ?? null))}
      {cell('Tokens in / out', t ? `${fmtTokens(t.tokensIn)} / ${fmtTokens(t.tokensOut)}` : '–', t?.tokensCached ? `${fmtTokens(t.tokensCached)} cached` : null)}
      {cell('Average latency', fmtMs(t?.avgLatencyMs ?? null))}
    </div>
  )
}

/** Who made a call: a person, a token, an automation or a plugin. */
export const whoKind: Record<string, string> = { user: 'Person', token: 'API token', automation: 'Automation', plugin: 'Plugin', system: 'System', organization: 'Organization token' }
export const callWho = (c: AiCall) => c.principal.label ?? c.principal.id ?? whoKind[c.principal.kind] ?? c.principal.kind

function ModelCell({ c }: { c: AiCall }) {
  const req = c.modelRequested
  const ans = c.modelAnswered
  if (!req && !ans) return <span className="text-muted-foreground">–</span>
  return (
    <div className="min-w-0 font-mono text-xs leading-5">
      {ans && req && ans !== req && !ans.startsWith(req)
        ? <span className="flex min-w-0 flex-wrap items-center gap-x-1"><span className="truncate text-muted-foreground" title="Requested">{req}</span><ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-label="answered by" /><span className="truncate" title="Answered">{ans}</span></span>
        : <span className="block truncate" title={ans ?? req ?? ''}>{ans ?? req}</span>}
      {c.fallback && <Badge variant="outline" className="mt-0.5 h-4 border-amber-500/40 px-1 font-sans text-[10px] font-normal text-amber-700 dark:text-amber-400">fallback</Badge>}
    </div>
  )
}

function useColumns(scope: AiScope, projectName?: (id: string) => string): Column<AiCall>[] {
  return useMemo(() => {
    const cols: (Column<AiCall> | false)[] = [
      { id: 'time', header: 'Time', width: '8.5rem', showFrom: 'sm', className: 'whitespace-nowrap text-muted-foreground', cell: (c) => <span title={fmtFull(c.ts)}>{fmtDateTime(c.ts, false)}</span> },
      scope.kind === 'instance' && { id: 'project', header: 'Project', showFrom: 'lg', width: '10rem', className: 'text-sm', cell: (c) => <span className="block truncate">{projectName?.(c.projectId) ?? c.projectId}</span> },
      { id: 'what', header: 'Who and what', primary: true, cell: (c) => (
        <div className="min-w-0 space-y-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"><span className="truncate font-medium">{callWho(c)}</span><span className="text-xs text-muted-foreground">{featureLabel(c.feature)}</span></div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground @sm:hidden"><span>{fmtDateTime(c.ts, false)}</span><span className="tabular-nums">{fmtUsd(c.costUsd)}</span><AiStatusBadge status={c.status} className="h-4 px-1 text-[10px]" /></div>
          {c.errorMessage && <p className="line-clamp-1 text-xs text-red-700 dark:text-red-400" title={c.errorMessage}>{c.errorCode ? `${c.errorCode}: ` : ''}{c.errorMessage}</p>}
          {scope.kind === 'instance' && <p className="truncate text-xs text-muted-foreground @lg:hidden">{projectName?.(c.projectId) ?? c.projectId}</p>}
        </div>
      ) },
      { id: 'model', header: 'Model', showFrom: 'md', width: '15rem', cell: (c) => <ModelCell c={c} /> },
      { id: 'tokens', header: 'Tokens in / out', title: 'Input tokens / output tokens (cached input tokens below)', showFrom: 'lg', width: '8rem', align: 'right', className: 'tabular-nums whitespace-nowrap', cell: (c) => (
        <span>{fmtTokens(c.tokens.input)} / {fmtTokens(c.tokens.output)}{c.tokens.cached > 0 && <span className="block text-xs text-muted-foreground">{fmtTokens(c.tokens.cached)} cached</span>}</span>
      ) },
      { id: 'cost', header: 'Cost', showFrom: 'sm', width: '5.5rem', align: 'right', className: 'tabular-nums', cell: (c) => fmtUsd(c.costUsd) },
      { id: 'latency', header: 'Latency', showFrom: 'xl', width: '5.5rem', align: 'right', className: 'tabular-nums text-muted-foreground', cell: (c) => fmtMs(c.latencyMs) },
      { id: 'status', header: 'Status', showFrom: 'sm', width: '7.5rem', cell: (c) => <AiStatusBadge status={c.status} /> },
    ]
    return cols.filter(Boolean) as Column<AiCall>[]
  }, [scope.kind, projectName])
}

/**
 * The AI log: totals, filters and the call list; a call opens at `<logPath>/<call-id>`. `inReport` (Activity): the
 * report above has the period, feature, model, project and the totals, so the list shows only status and who.
 */
export function AiLogView({ scope, projectName, logPath, inReport = false }: { scope: AiScope; projectName?: (id: string) => string; logPath: string; inReport?: boolean }) {
  const { f, active, clear } = useAiLogFilters()
  const { search } = useLocation()
  const t = useTableState({ defaultPageSize: 50, resetOn: f })
  const page = { page: t.page, pageSize: t.pageSize }
  const list = useQuery({ queryKey: [...aiKeys.scope(scope), 'calls', f, page], queryFn: () => aiLogApi(scope).calls(f, page), placeholderData: (prev) => prev })
  const usage = useAiUsage(scope, f)
  const byProject = usage.data?.byProject
  const nameOf = useMemo(() => (id: string) => projectName?.(id) ?? byProject?.find((p) => p.projectId === id)?.name ?? id, [projectName, byProject])
  const columns = useColumns(scope, nameOf)
  const empty = active > 0
    ? <EmptyState icon={ScrollText} title="No calls match these filters" variant="card" action={<Button variant="outline" size="sm" onClick={clear}>Clear filters</Button>}>Try a longer period or remove a filter.</EmptyState>
    : <EmptyState icon={Bot} title="No AI calls in this period" variant="card">Every call to a language model shows up here: AI actions, the assistant, translation, automations and plugins, with tokens, cost and the prompt.</EmptyState>
  return (
    <div className="space-y-4" data-testid="ai-log">
      <AiLogFilterBar scope={scope} usage={usage.data} fetching={list.isFetching} onRefresh={() => { void list.refetch(); void usage.refetch() }}
        {...(inReport ? { show: ['status', 'user'] as ('status' | 'user')[], period: false } : {})} />
      {!inReport && <Totals usage={usage.data} loading={usage.isLoading} />}
      <LogList label="AI calls" columns={columns} rows={list.data?.calls} total={list.data?.total} rowKey={(c) => c.id} state={t} itemLabel="calls" dense pageKeys maxHeight={null}
        loading={list.isLoading} fetching={list.isFetching && !list.isLoading} error={list.error} onRetry={() => list.refetch()}
        rowHref={(c) => detailHref(logPath, c.id, search)} rowLabel={(c) => `${featureLabel(c.feature)} by ${callWho(c)}, ${fmtDateTime(c.ts)}, ${STATUS_LABEL[c.status]}`}
        rowProps={(c) => ({ 'data-testid': 'ai-call-row', 'data-id': c.id, 'data-status': c.status, className: cn(c.status !== 'ok' && 'bg-amber-500/[0.03]') })}
        empty={empty} />
      <p className="text-xs text-muted-foreground">Times in {displayTz()}. Open a call for its prompt and response; opening one is recorded in the activity log.</p>
    </div>
  )
}
