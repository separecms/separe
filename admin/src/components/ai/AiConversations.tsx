// 0.37 (TES-374): the assistant's conversations for audit (decisions 4b and 9): every user's conversations of every
// project (Server admin › AI › Calls › Conversations, instance admins) or of one project (Settings › AI › Calls ›
// Conversations, project admins). Read-only: a list with filters in the URL: the period of AI › Calls (./filters), a
// search in titles, and the project, person and model (one each: the conversations route takes one value). People,
// models and projects to pick from are those with assistant calls in the period. A row opens the conversation's own
// page (./AiConversationPage, <calls>/<id>) with the transcript, tool steps, proposals and each turn's tokens and cost;
// the back link keeps the filters. Each opened conversation is recorded server-side (ai.conversation_viewed). A server
// without the assistant answers 404 and the page says so instead of failing.
import { useMemo, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'react-router'
import { MessagesSquare, RefreshCw, X } from 'lucide-react'
import { aiKeys, aiLogApi, conversationsApi, fmtTokens, fmtUsd, isMissingRoute, type AiScope, type ConversationFilters, type ConversationRow } from '@/lib/ai-governance'
import { detailHref } from '@/lib/detail-pages'
import { fmtDateTime, fmtFull, displayTz } from '@/lib/analytics-filters'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { PeriodPicker, SearchInput } from '@/components/app/filter-bar'
import { cn } from '@/lib/utils'
import { AI_RANGES, NONE, periodQuery, useAiFilters, type AiDim } from './filters'

const ALL = '__all'

export const who = (c: ConversationRow) => c.user?.name || c.user?.email || 'Unknown person'
/** The project of a conversation: its name, or Server for a conversation of the server's own assistant. */
const whereOf = (c: ConversationRow) => (c.projectId ? c.projectName ?? c.projectId : 'Server')

/** The conversations list; a conversation opens at `<listPath>/<id>`. */
export function AiConversationsView({ scope, listPath }: { scope: AiScope; listPath: string }) {
  const filters = useAiFilters(scope)
  const { f, set, setDim } = filters
  const one = (d: AiDim) => f.dims[d]?.in[0]
  const project = scope.kind === 'instance' ? one('project') : undefined
  const user = one('user'), model = one('model')
  const period = periodQuery(f)
  const api: ConversationFilters = { ...period, ...(project ? { project } : {}), ...(user ? { user } : {}), ...(model ? { model } : {}), ...(f.q ? { q: f.q } : {}) }
  const { search } = useLocation()
  const t = useTableState({ defaultSort: 'updated', defaultPageSize: 50, resetOn: api })
  const list = useQuery({
    queryKey: [...aiKeys.scope(scope), 'conversations', api, t.page, t.pageSize, t.sort, t.order],
    queryFn: () => conversationsApi(scope).list(api, { page: t.page, pageSize: t.pageSize, sort: t.sort, order: t.order }),
    placeholderData: (prev) => prev, retry: false,
  })
  // People, models and projects to filter by: those with assistant calls in the period.
  const choiceDims = scope.kind === 'instance' ? ['project', 'user', 'model'] : ['user', 'model']
  const choices = useQuery({ queryKey: [...aiKeys.scope(scope), 'conversation-choices', period], queryFn: () => aiLogApi(scope).facets({ ...period, feature: 'assistant' }, choiceDims, 100), staleTime: 60_000, retry: false })
  const missing = isMissingRoute(list.error)
  const columns = useMemo<Column<ConversationRow>[]>(() => {
    const cols: (Column<ConversationRow> | false)[] = [
      { id: 'updated', header: 'Last message', sortable: true, width: '8.5rem', showFrom: 'sm', className: 'whitespace-nowrap text-muted-foreground', cell: (c) => <span title={fmtFull(c.updatedAt)}>{fmtDateTime(c.updatedAt, false)}</span> },
      { id: 'title', header: 'Conversation', primary: true, cell: (c) => (
        <div className="min-w-0 space-y-0.5">
          <p className="truncate font-medium">{c.title || 'Untitled'}</p>
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="truncate">{who(c)}</span>
            {scope.kind === 'instance' && <span className="truncate @lg:hidden">{whereOf(c)}</span>}
            <span className="@sm:hidden">{fmtDateTime(c.updatedAt, false)}</span>
            <span className="tabular-nums @sm:hidden">{fmtUsd(c.costUsd)}</span>
          </p>
        </div>
      ) },
      scope.kind === 'instance' && { id: 'project', header: 'Project', showFrom: 'lg', width: '10rem', cell: (c) => <span className={cn('block truncate', !c.projectId && 'text-muted-foreground')}>{whereOf(c)}</span> },
      { id: 'messages', header: 'Messages', sortable: true, showFrom: 'md', width: '6rem', align: 'right', className: 'tabular-nums', cell: (c) => c.messageCount },
      { id: 'model', header: 'Model', showFrom: 'xl', width: '13rem', cell: (c) => <span className="block truncate font-mono text-xs">{c.model ?? '–'}</span> },
      { id: 'tokens', header: 'Tokens', sortable: true, showFrom: 'lg', width: '7rem', align: 'right', className: 'tabular-nums', cell: (c) => fmtTokens(c.inputTokens + c.outputTokens) },
      { id: 'cost', header: 'Cost', sortable: true, showFrom: 'sm', width: '5.5rem', align: 'right', className: 'tabular-nums', cell: (c) => fmtUsd(c.costUsd) },
    ]
    return cols.filter(Boolean) as Column<ConversationRow>[]
  }, [scope.kind])

  if (missing) {
    return <EmptyState icon={MessagesSquare} title="No assistant on this server yet" variant="card">This server does not keep assistant conversations. They show up here once the AI assistant is available.</EmptyState>
  }
  const options = (dim: string, current: string | undefined, label: (v: { value: string; label: string | null; kind?: string | null }) => string) => {
    const list = (choices.data?.facets[dim] ?? []).filter((v) => v.value !== NONE && (dim !== 'user' || !v.kind || v.kind === 'user')).map((v) => ({ id: v.value, label: label(v) }))
    if (current && !list.some((o) => o.id === current)) list.unshift({ id: current, label: current })
    return list
  }
  const pick = (label: string, dim: AiDim, value: string | undefined, opts: { id: string; label: ReactNode }[], all: string) => (
    <Select value={value ?? ALL} onValueChange={(v) => setDim(dim, v === ALL ? null : { in: [v], not: [] })}>
      <SelectTrigger size="sm" className="w-full min-w-0 sm:w-auto sm:max-w-56" aria-label={label} data-testid={`ai-conv-${dim}`}><SelectValue /></SelectTrigger>
      <SelectContent position="popper"><SelectItem value={ALL}>{all}</SelectItem>{opts.map((o) => <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>)}</SelectContent>
    </Select>
  )
  const active = [project, user, model, f.q].filter(Boolean).length
  const clear = () => set({ project: null, 'not.project': null, user: null, 'not.user': null, model: null, 'not.model': null, q: null })
  return (
    <div className="space-y-4" data-testid="ai-conversations">
      <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2" data-testid="ai-conv-filters">
        <PeriodPicker value={f} ranges={AI_RANGES} onChange={(patch) => set(patch)} />
        <SearchInput value={f.q} onChange={(q) => set({ q })} placeholder="Search titles" label="Search conversations" />
        <div className="grid w-full grid-cols-2 gap-2 sm:contents">
          {scope.kind === 'instance' && pick('Project', 'project', project, options('project', project, (v) => v.label ?? v.value), 'All projects')}
          {pick('Person', 'user', user, options('user', user, (v) => v.label ?? v.value), 'Everyone')}
          {pick('Model', 'model', model, options('model', model, (v) => v.value), 'All models')}
        </div>
        <div className="flex items-center gap-2 sm:ml-auto">
          {active > 0 && <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={clear} data-testid="ai-conv-clear"><X />Clear filters</Button>}
          <Button variant="ghost" size="sm" onClick={() => void list.refetch()} disabled={list.isFetching} aria-label="Refresh" title="Refresh"><RefreshCw className={cn(list.isFetching && 'animate-spin')} /></Button>
        </div>
      </div>
      <DataTable label="Assistant conversations" columns={columns} rows={list.data?.conversations} total={list.data?.total} rowKey={(c) => c.id} state={t} itemLabel="conversations" dense maxHeight={null}
        loading={list.isLoading} fetching={list.isFetching && !list.isLoading} error={list.error} onRetry={() => list.refetch()}
        rowHref={(c) => detailHref(listPath, c.id, search)} rowLabel={(c) => `${c.title}, ${who(c)}, ${fmtDateTime(c.updatedAt)}`}
        rowProps={(c) => ({ 'data-testid': 'ai-conversation-row', 'data-id': c.id })}
        empty={active > 0
          ? <EmptyState icon={MessagesSquare} title="No conversations match" variant="card" action={<Button size="sm" variant="outline" onClick={clear}>Clear filters</Button>}>Try a longer period or remove a filter.</EmptyState>
          : <EmptyState icon={MessagesSquare} title="No conversations in this period" variant="card">Conversations with the assistant show up here, read-only. A conversation is deleted with the AI log retention (default 90 days) after its last message.</EmptyState>} />
      <p className="text-xs text-muted-foreground">Times in {displayTz()}. Read-only. Opening a conversation is recorded in the activity log.</p>
    </div>
  )
}
