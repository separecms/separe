// 0.37 (TES-374): the assistant's conversations for audit (decisions 4b and 9): every user's conversations of every
// project (Server admin › AI › Activity, instance admins) or of one project (Settings › AI › Activity, project admins;
// TES-626). Read-only: a list with filters in the URL (period, project, person, model, search; on Activity the period,
// model and project are the report's). 2026-11-16: a row opens the
// conversation's own page (./AiConversationPage, …/ai/activity/<id>) with the transcript, tool steps, proposals and
// each turn's tokens and cost; the back link keeps the filters. Each opened conversation is recorded server-side
// (ai.conversation_viewed). The API is the assistant's (A1); a server without it
// answers 404 and the page says so instead of failing.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useSearchParams } from 'react-router'
import { MessagesSquare, X } from 'lucide-react'
import { aiKeys, conversationsApi, fmtTokens, fmtUsd, isMissingRoute, type AiScope, type ConversationFilters, type ConversationRow } from '@/lib/ai-governance'
import { detailHref } from '@/lib/detail-pages'
import { fmtDateTime, fmtFull, displayTz } from '@/lib/analytics-filters'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { PERIODS, useAiUsage } from './AiLog'
import { SearchField } from '@/components/app/SearchField'

const ALL = '__all'
const KEYS = ['days', 'project', 'user', 'model', 'q'] as const

function useConversationFilters() {
  const [params, setParams] = useSearchParams()
  const f = useMemo(() => Object.fromEntries(KEYS.map((k) => [k, params.get(k) ?? undefined]).filter(([, v]) => v)) as Partial<Record<(typeof KEYS)[number], string>>, [params])
  const days = f.days ?? '30'
  const api: ConversationFilters = { project: f.project, user: f.user, model: f.model, q: f.q, from: new Date(Date.now() - Number(days) * 86_400_000).toISOString().slice(0, 10) }
  const set = (patch: Partial<Record<(typeof KEYS)[number], string | null>>) => setParams((p) => {
    const n = new URLSearchParams(p)
    for (const [k, v] of Object.entries(patch)) { if (!v || (k === 'days' && v === '30')) n.delete(k); else n.set(k, v) }
    return n
  }, { replace: true })
  const active = (['project', 'user', 'model', 'q'] as const).filter((k) => f[k]).length
  return { f, days, api, set, active }
}

export const who = (c: ConversationRow) => c.user?.name || c.user?.email || 'Unknown person'

/** The conversations list; a conversation opens at `<listPath>/<id>`. `inReport` (Activity): the period, model and project are the report's filters above. */
export function AiConversationsView({ scope, listPath, inReport = false }: { scope: AiScope; listPath: string; inReport?: boolean }) {
  const { f, days, api, set, active: anyActive } = useConversationFilters()
  const own = (inReport ? ['user', 'q'] : ['project', 'user', 'model', 'q']) as ('project' | 'user' | 'model' | 'q')[]
  const active = inReport ? own.filter((k) => f[k]).length : anyActive
  const clear = () => set(Object.fromEntries(own.map((k) => [k, null])))
  const { search } = useLocation()
  const t = useTableState({ defaultSort: 'updated', defaultPageSize: 50, resetOn: api })
  const list = useQuery({
    queryKey: [...aiKeys.scope(scope), 'conversations', api, t.page, t.pageSize, t.sort, t.order],
    queryFn: () => conversationsApi(scope).list(api, { page: t.page, pageSize: t.pageSize, sort: t.sort, order: t.order }),
    placeholderData: (prev) => prev, retry: false,
  })
  // People, models and projects to filter by: those with assistant calls in the period.
  const usage = useAiUsage(scope, { days, feature: 'assistant' })
  const missing = isMissingRoute(list.error)
  const columns = useMemo<Column<ConversationRow>[]>(() => {
    const cols: (Column<ConversationRow> | false)[] = [
      { id: 'updated', header: 'Last message', sortable: true, width: '8.5rem', showFrom: 'sm', className: 'whitespace-nowrap text-muted-foreground', cell: (c) => <span title={fmtFull(c.updatedAt)}>{fmtDateTime(c.updatedAt, false)}</span> },
      { id: 'title', header: 'Conversation', primary: true, cell: (c) => (
        <div className="min-w-0 space-y-0.5">
          <p className="truncate font-medium">{c.title || 'Untitled'}</p>
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="truncate">{who(c)}</span>
            {scope.kind === 'instance' && <span className="truncate">{c.projectName ?? c.projectId}</span>}
            <span className="@sm:hidden">{fmtDateTime(c.updatedAt, false)}</span>
          </p>
        </div>
      ) },
      { id: 'messages', header: 'Messages', sortable: true, showFrom: 'md', width: '6rem', align: 'right', className: 'tabular-nums', cell: (c) => c.messageCount },
      { id: 'model', header: 'Model', showFrom: 'lg', width: '13rem', cell: (c) => <span className="block truncate font-mono text-xs">{c.model ?? '–'}</span> },
      { id: 'tokens', header: 'Tokens', sortable: true, showFrom: 'lg', width: '7rem', align: 'right', className: 'tabular-nums', cell: (c) => fmtTokens(c.inputTokens + c.outputTokens) },
      { id: 'cost', header: 'Cost', sortable: true, showFrom: 'sm', width: '5.5rem', align: 'right', className: 'tabular-nums', cell: (c) => fmtUsd(c.costUsd) },
    ]
    return cols.filter(Boolean) as Column<ConversationRow>[]
  }, [scope.kind])

  if (missing) {
    return <EmptyState icon={MessagesSquare} title="No assistant on this server yet" variant="card">This server does not keep assistant conversations. They show up here once the AI assistant is available.</EmptyState>
  }
  const users = usage.data?.byUser.filter((u) => u.id && u.kind === 'user').map((u) => ({ id: u.id!, label: u.label ?? u.id! })) ?? []
  if (f.user && !users.some((u) => u.id === f.user)) users.unshift({ id: f.user, label: f.user })
  const models = usage.data?.byModel.filter((m) => m.model).map((m) => ({ id: m.model!, label: m.model! })) ?? []
  if (f.model && !models.some((m) => m.id === f.model)) models.unshift({ id: f.model, label: f.model })
  const projects = usage.data?.byProject?.map((p) => ({ id: p.projectId, label: p.name ?? p.projectId })) ?? []
  if (f.project && !projects.some((p) => p.id === f.project)) projects.unshift({ id: f.project, label: f.project })
  const pick = (label: string, value: string | undefined, key: 'project' | 'user' | 'model', options: { id: string; label: string }[], all: string) => (
    <Select value={value ?? ALL} onValueChange={(v) => set({ [key]: v === ALL ? null : v })}>
      <SelectTrigger size="sm" className="w-full min-w-0 sm:w-auto sm:max-w-56" aria-label={label} data-testid={`ai-conv-${key}`}><SelectValue /></SelectTrigger>
      <SelectContent position="popper"><SelectItem value={ALL}>{all}</SelectItem>{options.map((o) => <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>)}</SelectContent>
    </Select>
  )
  return (
    <div className="space-y-4" data-testid="ai-conversations">
      <div role="group" aria-label="Filters" className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        {!inReport && (
          <Select value={days} onValueChange={(v) => set({ days: v })}>
            <SelectTrigger size="sm" className="w-full sm:w-auto" aria-label="Period"><SelectValue /></SelectTrigger>
            <SelectContent position="popper">{PERIODS.map((p) => <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <SearchField className="col-span-2 sm:col-span-1 sm:w-56" value={f.q ?? ''} onChange={(e) => set({ q: e.target.value })} placeholder="Search titles" aria-label="Search conversations" inputClassName="h-8" />
        {scope.kind === 'instance' && !inReport && pick('Project', f.project, 'project', projects, 'All projects')}
        {pick('Person', f.user, 'user', users, 'Everyone')}
        {!inReport && pick('Model', f.model, 'model', models, 'All models')}
        {active > 0 && <Button size="sm" variant="ghost" className="text-muted-foreground sm:ml-auto" onClick={clear}><X />Clear filters</Button>}
      </div>
      <DataTable label="Assistant conversations" columns={columns} rows={list.data?.conversations} total={list.data?.total} rowKey={(c) => c.id} state={t} itemLabel="conversations" dense maxHeight={null}
        loading={list.isLoading} fetching={list.isFetching && !list.isLoading} error={list.error} onRetry={() => list.refetch()}
        rowHref={(c) => detailHref(listPath, c.id, search)} rowLabel={(c) => `${c.title}, ${who(c)}, ${fmtDateTime(c.updatedAt)}`}
        rowProps={(c) => ({ 'data-testid': 'ai-conversation-row', 'data-id': c.id })}
        empty={active > 0
          ? <EmptyState icon={MessagesSquare} title="No conversations match" variant="card" action={<Button size="sm" variant="outline" onClick={() => set({ project: null, user: null, model: null, q: null })}>Clear filters</Button>}>Try a longer period or remove a filter.</EmptyState>
          : <EmptyState icon={MessagesSquare} title="No conversations in this period" variant="card">Conversations with the assistant show up here, read-only. A conversation is deleted with the AI log retention (default 90 days) after its last message.</EmptyState>} />
      <p className="text-xs text-muted-foreground">Times in {displayTz()}. Read-only. Opening a conversation is recorded in the activity log.</p>
    </div>
  )
}
