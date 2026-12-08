// TES-530 (0.77): the log of mail that belongs to no project: Server admin › Email (account emails and server notices) and
// Organization settings › Email (the organization's own mail: invitations, test emails, quota and token notices). The
// filters (status, kind, search) and the page live in the address, so the email's own page links back to the same list.
// A row opens the email on its page (`detailBase`/<message-id>, ./EmailMessagePage). The list is the Studio's LogList,
// like a project's email log (./EmailLog).
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useLocation, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Inbox, Mail, RefreshCw } from 'lucide-react'
import { STATUS_META, SOURCE_LABEL, mailKindOf, type EmailMessage, type EmailStatus, type LogPage } from '@/lib/email'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState } from '@/components/app/common'
import { useTableState, type Column } from '@/components/app/data-table'
import { LogList } from '@/components/app/LogList'
import { Section } from '@/screens/identity/Shell'
import { detailHref } from '@/lib/detail-pages'
import { cn } from '@/lib/utils'
import { EmailStatusBadge } from './EmailLog'
import { TimeAgo } from '@/components/app/TimeAgo'
import { SearchField } from '@/components/app/SearchField'

const LOG_STATUSES: EmailStatus[] = ['sent', 'captured', 'failed', 'queued']

export interface MailLogProps {
  title: ReactNode
  description: ReactNode
  /** The sources the kind filter offers. */
  sources: string[]
  queryKey: (filter: Record<string, string>) => readonly unknown[]
  load: (filter: Record<string, string | undefined>) => Promise<LogPage>
  /** The address of the log: an email opens at <detailBase>/<id>. */
  detailBase: string
  empty: { title: string; text: string }
  /** data-testid of the section, the list and the status filter. */
  testIds: { root: string; list: string; status: string }
  searchLabel: string
}

export function MailLog(p: MailLogProps) {
  const [params, setParams] = useSearchParams()
  const { search } = useLocation()
  const status = params.get('status') ?? ''
  const source = params.get('source') ?? ''
  const term = params.get('q') ?? ''
  const [q, setQ] = useState(term)
  const set = (k: string, v: string) => setParams((cur) => { const n = new URLSearchParams(cur); if (v) n.set(k, v); else n.delete(k); return n }, { replace: true })
  useEffect(() => { const t = setTimeout(() => { if (q.trim() !== term) set('q', q.trim()) }, 300); return () => clearTimeout(t) }, [q]) // eslint-disable-line react-hooks/exhaustive-deps
  const filter = useMemo(() => ({ status, source, q: term }), [status, source, term])
  const t = useTableState({ defaultSort: 'time', defaultPageSize: 25, resetOn: filter })
  const list = useQuery({
    queryKey: [...p.queryKey(filter), t.page, t.pageSize],
    queryFn: () => p.load({ ...Object.fromEntries(Object.entries(filter).filter(([, x]) => x)), pageSize: String(t.pageSize), page: String(t.page) }),
    placeholderData: (prev) => prev,
    refetchInterval: 20_000,
  })
  const counts = list.data?.counts ?? {}
  const filtered = !!(status || source || term)
  const columns: Column<EmailMessage>[] = [
    { id: 'email', header: 'Email', primary: true, className: 'w-full max-w-0', cell: (m) => (
      <div className="min-w-0 space-y-0.5 py-0.5">
        <div className="flex min-w-0 items-center gap-2"><EmailStatusBadge status={m.status} className="h-5 text-[10px]" /><span className="truncate text-sm font-medium">{m.subject}</span></div>
        <div className="flex min-w-0 flex-wrap gap-x-2 text-xs text-muted-foreground"><span className="max-w-full truncate">to {m.to.join(', ')}</span><span aria-hidden>·</span><span>{mailKindOf(m)}</span></div>
        {m.error && <div className="truncate text-xs text-destructive">{m.error.message}</div>}
      </div>
    ) },
    { id: 'time', header: 'Sent', align: 'right', width: '7rem', className: 'whitespace-nowrap text-muted-foreground', cell: (m) => <TimeAgo date={m.createdAt} /> },
  ]
  return (
    <Section title={<span className="flex items-center gap-2"><Inbox className="size-4 text-muted-foreground" />{p.title}</span>} description={p.description}>
      <div data-testid={p.testIds.root}>
        <LogList testId={p.testIds.list} label={typeof p.title === 'string' ? p.title : 'Emails'} columns={columns} rows={list.data?.messages} total={list.data?.total} rowKey={(m) => m.id} state={t} itemLabel="emails" maxHeight={null} pageKeys
          loading={list.isLoading} fetching={list.isFetching && !list.isLoading} error={list.error} onRetry={() => list.refetch()}
          rowHref={(m) => detailHref(p.detailBase, m.id, search)} rowLabel={(m) => `${m.subject}, to ${m.to.join(', ')}, ${STATUS_META[m.status]?.label ?? m.status}`} rowProps={(m) => ({ 'data-email': m.id })}
          toolbar={<>
            <SearchField className="min-w-0 flex-1 basis-48" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search subject or recipient" aria-label={p.searchLabel} />
            <Select value={status || 'all'} onValueChange={(x) => set('status', x === 'all' ? '' : x)}>
              <SelectTrigger size="sm" className="w-[9.5rem]" aria-label="Status" data-testid={p.testIds.status}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                {LOG_STATUSES.map((x) => <SelectItem key={x} value={x}>{STATUS_META[x].label}{counts[x] ? ` (${counts[x]})` : ''}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={source || 'all'} onValueChange={(x) => set('source', x === 'all' ? '' : x)}>
              <SelectTrigger size="sm" className="w-[9.5rem]" aria-label="Kind"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All kinds</SelectItem>
                {p.sources.map((x) => <SelectItem key={x} value={x}>{SOURCE_LABEL[x] ?? x}</SelectItem>)}
              </SelectContent>
            </Select>
            <Button variant="ghost" size="sm" onClick={() => list.refetch()} aria-label="Refresh" disabled={list.isFetching}>
              <RefreshCw className={cn(list.isFetching && 'animate-spin')} /><span className="hidden sm:inline">Refresh</span>
            </Button>
          </>}
          empty={(
            <EmptyState icon={Mail} title={filtered ? 'No emails match these filters' : p.empty.title}>
              {filtered ? 'Clear a filter to see more.' : p.empty.text}
            </EmptyState>
          )} />
      </div>
    </Section>
  )
}
