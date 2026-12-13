// TES-530 (0.77): the log of mail that belongs to no project: Server admin › Email (account emails and server notices) and
// Organization settings › Email (the organization's own mail: invitations, test emails, quota and token notices). The
// filters (status, kind, search), the sort and the page live in the address, so the email's own page links back to the
// same list. A row opens the email on its page (`detailBase`/<message-id>, ./EmailMessagePage). The list is the Studio's
// LogList with the one list header (TES-779), like a project's email log (./EmailLog).
import { useMemo, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Inbox, Mail } from 'lucide-react'
import { ADDRESS_DIM, STATUS_META, statusLabel, SOURCE_LABEL, TEMPLATE_DIM, mailKindOf, templateFacets, type EmailMessage, type EmailStatus, type LogPage } from '@/lib/email'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/app/common'
import { useTableState, type Column } from '@/components/app/data-table'
import { LogList } from '@/components/app/LogList'
import { ListHeader, useListDensity, useListUrlState, type ListSort, type ListViewSpec } from '@/components/app/list-header'
import { Section } from '@/screens/identity/Shell'
import { detailHref } from '@/lib/detail-pages'
import { EmailStatusBadge } from './EmailLog'
import { TimeAgo } from '@/components/app/TimeAgo'

const LOG_STATUSES: EmailStatus[] = ['sent', 'captured', 'failed', 'queued']
const SORTS: ListSort[] = [
  { id: 'time', label: 'Sent', kind: 'time' }, { id: 'subject', label: 'Subject', kind: 'text', firstOrder: 'asc' },
  { id: 'status', label: 'Status', kind: 'text', firstOrder: 'asc' }, { id: 'to', label: 'Recipient', kind: 'text', firstOrder: 'asc' },
]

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
  /** data-testid of the section and the list; the list header's is `<list>-header`. */
  testIds: { root: string; list: string }
  searchLabel: string
}

export function MailLog(p: MailLogProps) {
  const { search } = useLocation()
  const spec = useMemo(() => ({ dims: [
    { id: 'status', label: 'Status', hint: 'Sent, kept in the dev inbox, failed or waiting', values: LOG_STATUSES.map((s) => ({ value: s, label: STATUS_META[s].label })) },
    { id: 'source', label: 'Kind', hint: 'What the email is: an invitation, a password reset, a notice…', values: p.sources.map((s) => ({ value: s, label: SOURCE_LABEL[s] ?? s })) },
    TEMPLATE_DIM, ADDRESS_DIM, // TES-799
  ] }) satisfies ListViewSpec, [p.sources])
  const v = useListUrlState(spec)
  const filter = v.query
  const t = useTableState({ defaultSort: 'time', defaultPageSize: 25, resetOn: filter })
  const density = useListDensity(p.testIds.list)
  const list = useQuery({
    queryKey: [...p.queryKey(filter), t.query],
    queryFn: () => p.load({ ...filter, pageSize: String(t.pageSize), page: String(t.page), sort: t.sort, order: t.order }),
    placeholderData: (prev) => prev,
    refetchInterval: 20_000,
  })
  const counts = list.data?.counts ?? {}
  const filtered = v.count > 0
  const columns: Column<EmailMessage>[] = [
    { id: 'email', header: 'Email', primary: true, className: 'w-full max-w-0', cell: (m) => (
      <div className="min-w-0 space-y-0.5 py-0.5">
        <div className="flex min-w-0 items-center gap-2"><EmailStatusBadge status={m.status} provider={m.provider} className="h-5 text-[10px]" /><span className="truncate text-sm font-medium">{m.subject}</span></div>
        <div className="flex min-w-0 flex-wrap gap-x-2 text-xs text-muted-foreground"><span className="max-w-full truncate">to {m.to.join(', ')}</span><span aria-hidden>·</span><span>{mailKindOf(m)}</span></div>
        {m.error && <div className="truncate text-xs text-destructive">{m.error.message}</div>}
      </div>
    ) },
    { id: 'time', header: 'Sent', sortable: true, align: 'right', width: '7rem', className: 'whitespace-nowrap text-muted-foreground', cell: (m) => <TimeAgo date={m.createdAt} /> },
  ]
  return (
    <Section title={<span className="flex items-center gap-2"><Inbox className="size-4 text-muted-foreground" />{p.title}</span>} description={p.description}>
      <div data-testid={p.testIds.root}>
        <LogList testId={p.testIds.list} label={typeof p.title === 'string' ? p.title : 'Emails'} columns={columns} rows={list.data?.messages} total={list.data?.total} rowKey={(m) => m.id} state={t} itemLabel="emails" maxHeight={null} pageKeys
          dense={density.value === 'compact'} loading={list.isLoading} fetching={list.isFetching && !list.isLoading} error={list.error} onRetry={() => list.refetch()}
          rowHref={(m) => detailHref(p.detailBase, m.id, search)} rowLabel={(m) => `${m.subject}, to ${m.to.join(', ')}, ${statusLabel(m)}`} rowProps={(m) => ({ 'data-email': m.id })}
          header={(
            <ListHeader id={p.testIds.list} view={v} dims={spec.dims} density={density} search={{ placeholder: 'Search subject or recipient', label: p.searchLabel }}
              facets={(dim) => (dim === 'status' ? LOG_STATUSES.map((s) => ({ value: s, label: STATUS_META[s].label, count: counts[s] ?? 0 })) : dim === 'template' ? templateFacets(list.data) : undefined)}
              sort={{ state: t, options: SORTS, defaultSort: 'time' }}
              refresh={{ onRefresh: () => { void list.refetch() }, fetching: list.isFetching }}
              count={list.data?.total !== undefined ? `${list.data.total.toLocaleString()} ${list.data.total === 1 ? "email" : "emails"}` : undefined} />
          )}
          empty={(
            <EmptyState icon={Mail} title={filtered ? 'No emails match these filters' : p.empty.title} action={filtered ? <Button variant="outline" size="sm" onClick={v.clearAll}>Clear filters</Button> : undefined}>
              {filtered ? 'Clear a filter to see more.' : p.empty.text}
            </EmptyState>
          )} />
      </div>
    </Section>
  )
}
