// The AI log (decision 4b): every LLM call of the instance or of one project, the Calls list of AI › Calls (./AiCalls;
// Server admin › AI › Calls and a project's Settings › AI › Calls). The filter bar of ./filters (period, search in the
// call's metadata, project, feature, model, provider, person or agent, status, cost and latency, the quick filters
// Failed, Slow and Expensive), sortable columns (time, tokens, cost, latency) and server paging, all in the URL. A row
// opens the call's own page (./AiCallPage, <calls>/<call-id>) with its request and response; the back link keeps the
// filters. Reading a body is recorded server-side (activity ai.log_viewed).
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'react-router'
import { ArrowRight, Bot, ScrollText, X } from 'lucide-react'
import { aiLogApi, aiKeys, featureLabel, fmtTokens, fmtUsd, STATUS_LABEL, type AiCall, type AiScope } from '@/lib/ai-governance'
import { fmtDateTime, fmtFull, fmtMs, displayTz } from '@/lib/analytics-filters'
import { detailHref } from '@/lib/detail-pages'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { EmptyState } from '@/components/app/common'
import { useTableState, type Column } from '@/components/app/data-table'
import { LogList } from '@/components/app/LogList' // TES-517 (B14): the shared log list
import { cn } from '@/lib/utils'
import { AiStatusBadge } from './parts'
import { activeAiFilters, AiFilterBar, CALL_DIMS, useAiFilters, useAiLabels } from './filters'
import { ToneBadge } from '@/components/app/ToneBadge'

/** Who made a call: a person, a token, an automation or a plugin. */
export const whoKind: Record<string, string> = { user: 'Person', token: 'API token', automation: 'Automation', plugin: 'Plugin', system: 'System', organization: 'Organization token' }
export const callWho = (c: AiCall) => c.principal.label ?? c.principal.id ?? whoKind[c.principal.kind] ?? c.principal.kind
/** The project of a call as people read it: its name, or Server for the server's own calls. */
export const callProject = (c: Pick<AiCall, 'projectId'>, name?: (id: string) => string | undefined) => (c.projectId ? name?.(c.projectId) ?? c.projectId : 'Server')

function ModelCell({ c }: { c: AiCall }) {
  const req = c.modelRequested
  const ans = c.modelAnswered
  if (!req && !ans) return <span className="text-muted-foreground">–</span>
  return (
    <div className="min-w-0 font-mono text-xs leading-5">
      {ans && req && ans !== req && !ans.startsWith(req)
        ? <span className="flex min-w-0 flex-wrap items-center gap-x-1"><span className="truncate text-muted-foreground" title="Requested">{req}</span><ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-label="answered by" /><span className="truncate" title="Answered">{ans}</span></span>
        : <span className="block truncate" title={ans ?? req ?? ''}>{ans ?? req}</span>}
      {c.fallback && <ToneBadge tone="warn" className="mt-0.5 h-4 px-1 font-sans text-[10px] font-normal">fallback</ToneBadge>}
    </div>
  )
}

function useColumns(scope: AiScope, projectName: (id: string) => string | undefined): Column<AiCall>[] {
  return useMemo(() => {
    const cols: (Column<AiCall> | false)[] = [
      { id: 'time', header: 'Time', sortable: true, width: '8.5rem', showFrom: 'sm', className: 'whitespace-nowrap text-muted-foreground', cell: (c) => <span title={fmtFull(c.ts)}>{fmtDateTime(c.ts, false)}</span> },
      scope.kind === 'instance' && { id: 'project', header: 'Project', showFrom: 'lg', width: '10rem', className: 'text-sm', cell: (c) => <span className={cn('block truncate', !c.projectId && 'text-muted-foreground')}>{callProject(c, projectName)}</span> },
      { id: 'what', header: 'Who and what', primary: true, cell: (c) => (
        <div className="min-w-0 space-y-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"><span className="truncate font-medium">{callWho(c)}</span><span className="text-xs text-muted-foreground">{featureLabel(c.feature)}</span></div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground @sm:hidden"><span>{fmtDateTime(c.ts, false)}</span><span className="tabular-nums">{fmtUsd(c.costUsd)}</span><span className="tabular-nums">{fmtMs(c.latencyMs)}</span><AiStatusBadge status={c.status} className="h-4 px-1 text-[10px]" /></div>
          <p className="truncate font-mono text-[11px] text-muted-foreground @md:hidden">{c.modelAnswered ?? c.modelRequested ?? ''}</p>
          {c.errorMessage && <p className="line-clamp-1 text-xs text-red-700 dark:text-red-400" title={c.errorMessage}>{c.errorCode ? `${c.errorCode}: ` : ''}{c.errorMessage}</p>}
          {scope.kind === 'instance' && <p className="truncate text-xs text-muted-foreground @lg:hidden">{callProject(c, projectName)}</p>}
        </div>
      ) },
      { id: 'model', header: 'Model', showFrom: 'md', width: '15rem', cell: (c) => <ModelCell c={c} /> },
      { id: 'tokens', header: 'Tokens in / out', sortable: true, title: 'Input tokens / output tokens (cached input tokens below)', showFrom: 'lg', width: '8.5rem', align: 'right', className: 'tabular-nums whitespace-nowrap', cell: (c) => (
        <span>{fmtTokens(c.tokens.input)} / {fmtTokens(c.tokens.output)}{c.tokens.cached > 0 && <span className="block text-xs text-muted-foreground">{fmtTokens(c.tokens.cached)} cached</span>}</span>
      ) },
      { id: 'cost', header: 'Cost', sortable: true, showFrom: 'sm', width: '6rem', align: 'right', className: 'tabular-nums', cell: (c) => fmtUsd(c.costUsd) },
      { id: 'latency', header: 'Latency', sortable: true, showFrom: 'xl', width: '6rem', align: 'right', className: 'tabular-nums text-muted-foreground', cell: (c) => fmtMs(c.latencyMs) },
      { id: 'status', header: 'Status', showFrom: 'sm', width: '7.5rem', cell: (c) => <AiStatusBadge status={c.status} /> },
    ]
    return cols.filter(Boolean) as Column<AiCall>[]
  }, [scope.kind, projectName])
}

/** The calls, filtered and sorted from the URL; a call opens at `<callsPath>/<call-id>`. */
export function AiLogView({ scope, callsPath }: { scope: AiScope; callsPath: string }) {
  const filters = useAiFilters(scope)
  const { f, query, params, set, clearAll } = filters
  const conversation = params.get('conversation')
  const run = params.get('run')
  const api = useMemo(() => ({ ...query, ...(conversation ? { conversation } : {}), ...(run ? { run } : {}) }), [query, conversation, run])
  const { search } = useLocation()
  const t = useTableState({ defaultSort: 'time', defaultOrder: 'desc', defaultPageSize: 50, resetOn: api })
  const page = { page: t.page, pageSize: t.pageSize, sort: t.sort ?? 'time', order: t.order }
  const list = useQuery({ queryKey: [...aiKeys.scope(scope), 'calls', api, page], queryFn: () => aiLogApi(scope).calls(api, page), placeholderData: (prev) => prev })
  const names = useAiLabels(scope, query)
  const projectName = useMemo(() => (id: string) => names.get(`project:${id}`), [names])
  const columns = useColumns(scope, projectName)
  const active = activeAiFilters(f, CALL_DIMS, true) + (conversation ? 1 : 0) + (run ? 1 : 0)
  const clear = () => clearAll({ conversation: null, run: null })
  const empty = active > 0
    ? <EmptyState icon={ScrollText} title="No calls match these filters" variant="card" action={<Button variant="outline" size="sm" onClick={clear}>Clear filters</Button>}>Try a longer period or remove a filter.</EmptyState>
    : <EmptyState icon={Bot} title="No AI calls in this period" variant="card">Every call to a language model shows up here: AI actions, the assistant, translation, automations and plugins, with tokens, cost and the prompt.</EmptyState>
  const scoped = (label: string, id: string, key: 'conversation' | 'run') => (
    <Badge variant="secondary" className="gap-1 font-normal">{label} <span className="font-mono text-xs">{id}</span>
      <button type="button" className="rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" aria-label={`Show calls of every ${label.toLowerCase()}`} onClick={() => set({ [key]: null })}><X className="size-3" /></button></Badge>
  )
  return (
    <div className="space-y-4" data-testid="ai-log">
      <AiFilterBar scope={scope} filters={filters} dims={CALL_DIMS} search quick fetching={list.isFetching} onRefresh={() => void list.refetch()} />
      <LogList label="AI calls" columns={columns} rows={list.data?.calls} total={list.data?.total} rowKey={(c) => c.id} state={t} itemLabel="calls" dense pageKeys maxHeight={null}
        notice={(conversation || run) && <div className="flex flex-wrap items-center gap-2 text-sm" role="status">{conversation && scoped('Conversation', conversation, 'conversation')}{run && scoped('Run', run, 'run')}</div>}
        loading={list.isLoading} fetching={list.isFetching && !list.isLoading} error={list.error} onRetry={() => list.refetch()}
        rowHref={(c) => detailHref(callsPath, c.id, search)} rowLabel={(c) => `${featureLabel(c.feature)} by ${callWho(c)}, ${fmtDateTime(c.ts)}, ${STATUS_LABEL[c.status]}`}
        rowProps={(c) => ({ 'data-testid': 'ai-call-row', 'data-id': c.id, 'data-status': c.status, className: cn(c.status !== 'ok' && 'bg-amber-500/[0.03]') })}
        empty={empty} />
      <p className="text-xs text-muted-foreground">Times in {displayTz()}. The search looks in each call’s model, caller, error and ids, not in prompts. Open a call for its prompt and response; opening one is recorded in the activity log.</p>
    </div>
  )
}
