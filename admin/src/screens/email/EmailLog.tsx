// WS-N: the email log and dev inbox: filters and a list that works at 375 px. 2026-11-16: a row opens the message on its
// own page (./EmailMessagePage, …/email/log/<message-id>); the filters and the page stay in the address. TES-779: the
// filters, the search and the sort are the one list header's (components/app/list-header).
import { useMemo, useState } from 'react'
import { useLocation } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Image as ImageIcon, Inbox, Mail, Send, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { emailApi, emailKeys, useEmailSettings, providerLabel, STATUS_META, SOURCE_LABEL, statusLabel, type EmailMessage, type EmailStatus } from '@/lib/email'
import { detailHref } from '@/lib/detail-pages'
import { clearListView } from '@/lib/list-view'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState } from '@/components/app/common'
import { useTableState, type Column } from '@/components/app/data-table'
import { LogList } from '@/components/app/LogList' // TES-517 (B14)
import { ListHeader, useListDensity, useListUrlState, type ListSort, type ListViewSpec } from '@/components/app/list-header' // TES-779
import { ADDRESS_DIM, TEMPLATE_DIM, templateFacets } from '@/lib/email'
import { cn } from '@/lib/utils'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge } from '@/components/app/ToneBadge'

export function EmailStatusBadge({ status, provider, className }: { status: EmailStatus; /** The message's transport: a kept message says where it was kept. */ provider?: string; className?: string }) {
  const m = STATUS_META[status] ?? { label: status, tone: 'violet' }
  return <ToneBadge tone={m.tone} className={cn('shrink-0 font-medium', className)}>{statusLabel({ status, provider })}</ToneBadge>
}

type Scope = 'project' | 'instance'

/** TES-779: the log's filters, in the URL: status and source (several of each; the API takes lists). */
const STATUS_VALUES = (Object.keys(STATUS_META) as EmailStatus[]).map((s) => ({ value: s, label: STATUS_META[s].label }))
const SOURCE_VALUES = Object.entries(SOURCE_LABEL).map(([value, label]) => ({ value, label }))
const LOG_SPEC = { dims: [
  { id: 'status', label: 'Status', hint: 'Sent, delivered, failed, bounced…', values: STATUS_VALUES },
  { id: 'source', label: 'Source', hint: 'What sent it: an automation, a form, an alert, a test', values: SOURCE_VALUES },
] } satisfies ListViewSpec
/** The log's sorts (the API's `sort`); by recipient only for those who may search recipients (TES-604). */
const SORTS: ListSort[] = [
  { id: 'time', label: 'Sent', kind: 'time' }, { id: 'subject', label: 'Subject', kind: 'text', firstOrder: 'asc' },
  { id: 'status', label: 'Status', kind: 'text', firstOrder: 'asc' }, { id: 'source', label: 'Source', kind: 'text', firstOrder: 'asc' },
]
const TO_SORT: ListSort = { id: 'to', label: 'Recipient', kind: 'text', firstOrder: 'asc' }

/** onConfigure: open the Delivery tab. */
export function EmailLog({ onConfigure }: { onConfigure?: () => void }) {
  const p = useProject()
  const { me } = useAuth()
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const isInstanceAdmin = !!me?.user.isInstanceAdmin
  const scope: Scope = isInstanceAdmin && params.get('scope') === 'instance' ? 'instance' : 'project'
  const recipients = scope === 'instance' || p.can('admin') // TES-604: searching and sorting by recipient is for admins
  // TES-799: the template filter for everyone, the address filter for those who may search recipients.
  const spec = useMemo(() => ({ dims: [...LOG_SPEC.dims, TEMPLATE_DIM, ...(recipients ? [ADDRESS_DIM] : [])] }) satisfies ListViewSpec, [recipients])
  const v = useListUrlState(spec)
  const setScope = (s: Scope) => setParams((cur) => { const n = new URLSearchParams(cur); if (s === 'instance') n.set('scope', s); else n.delete('scope'); n.delete('page'); return n }, { replace: true })
  const runId = params.get('runId') ?? '', documentId = params.get('documentId') ?? ''
  const filter = useMemo(() => ({ ...v.query, runId, documentId }), [v.query, runId, documentId])
  const settings = useEmailSettings(p.pid)
  // TES-364: server paging, page, page size and sort in the URL (newest first).
  const t = useTableState({ defaultSort: 'time', resetOn: [scope, filter] })
  const density = useListDensity('email-log')
  const list = useQuery({
    queryKey: [...emailKeys.log(p.pid, scope, filter), t.query],
    queryFn: () => emailApi(p.pid).log(scope, { ...Object.fromEntries(Object.entries(filter).filter(([, x]) => x)), page: String(t.page), pageSize: String(t.pageSize), sort: t.sort, order: t.order }),
    placeholderData: (prev) => prev,
    refetchInterval: 15_000,
  })
  const counts = list.data?.counts ?? {}
  const capture = settings.data?.effective.provider === 'capture'
  const filtered = v.count > 0 || !!(runId || documentId)
  const { search } = useLocation()
  const hrefOf = (id: string) => detailHref(p.to('email', 'log'), id, search)
  const showAll = () => setParams((cur) => { const n = new URLSearchParams(cur); n.delete('runId'); n.delete('documentId'); n.delete('page'); return n }, { replace: true })
  const clearAll = () => setParams((cur) => { const n = clearListView(cur, spec); n.delete('runId'); n.delete('documentId'); return n }, { replace: true })

  const columns: Column<EmailMessage>[] = [
    { id: 'email', header: 'Email', primary: true, className: 'w-full max-w-0', cell: (m) => (
      <div className="min-w-0 space-y-1 py-0.5">
        <div className="flex min-w-0 items-center gap-2"><EmailStatusBadge status={m.status} provider={m.provider} className="h-5 text-[10px]" /><span className="truncate text-sm font-medium">{m.subject}</span></div>
        <div className="max-w-full truncate text-xs text-muted-foreground">to {m.to.join(', ')}{m.originalTo ? ` (meant for ${m.originalTo.join(', ')})` : ''}</div>
        {m.error && m.status !== 'suppressed' && <div className="truncate text-xs text-destructive">{m.error.message}</div>}
      </div>
    ) },
    { id: 'source', header: 'Source', showFrom: 'lg', className: 'whitespace-nowrap text-muted-foreground', cell: (m) => SOURCE_LABEL[m.source] ?? m.source },
    { id: 'provider', header: 'Provider', showFrom: '2xl', className: 'whitespace-nowrap text-muted-foreground', cell: (m) => providerLabel(m.provider) },
    { id: 'time', header: 'Sent', sortable: true, align: 'right', width: '7rem', className: 'whitespace-nowrap text-muted-foreground', cell: (m) => <TimeAgo date={m.createdAt} /> },
  ]
  const days = settings.data?.settings.log.retentionDays
  return (
    <div className="space-y-4" data-testid="email-log">
      {capture && scope === 'project' && (
        <Alert className="border-violet-500/30 bg-violet-500/5">
          <Inbox className="text-violet-600 dark:text-violet-300" />
          <AlertTitle>Dev inbox</AlertTitle>
          <AlertDescription>Emails stay here and are not delivered. Open one to see it as the recipient would. {onConfigure ? <>Before going live, choose a provider in <button type="button" className="underline underline-offset-2" onClick={onConfigure}>Delivery</button>.</> : <>Before going live, an instance admin sets up the server's email.</>}</AlertDescription>
        </Alert>
      )}
      <LogList testId="email-list" label="Emails" columns={columns} rows={list.data?.messages} total={list.data?.total} rowKey={(m) => m.id} state={t} itemLabel="emails" maxHeight={null} pageKeys dense={density.value === 'compact'}
        loading={list.isLoading} fetching={list.isFetching && !list.isLoading} error={list.error} onRetry={() => list.refetch()}
        rowHref={(m) => hrefOf(m.id)} rowLabel={(m) => `${m.subject}, to ${m.to.join(', ')}, ${statusLabel(m)}`} rowProps={(m) => ({ 'data-email': m.id })}
        retention={scope === 'project' && days ? { kept: `${days} day${days === 1 ? '' : 's'}`, to: p.can('admin') ? p.to('settings', 'retention') : null } : undefined}
        header={(
          // TES-779: the list header: search, Filter (status, source) with chips, Display (sort, density), the menu.
          <ListHeader id="email-log" view={v} dims={spec.dims} density={density}
            facets={(dim) => (dim === 'status' ? STATUS_VALUES.map((x) => ({ ...x, count: counts[x.value] ?? 0 })) : dim === 'template' ? templateFacets(list.data) : undefined)}
            search={{ placeholder: recipients ? 'Search subject or recipient' : 'Search subject or tag', label: 'Search emails' }}
            sort={{ state: t, options: recipients ? [...SORTS, TO_SORT] : SORTS, defaultSort: 'time' }}
            leading={isInstanceAdmin && (
              <Select value={scope} onValueChange={(x) => setScope(x === 'instance' ? 'instance' : 'project')}>
                <SelectTrigger size="sm" className="w-[11.5rem]" aria-label="Scope"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="project">This project</SelectItem>
                  <SelectItem value="instance">Account emails (server)</SelectItem>
                </SelectContent>
              </Select>
            )}
            refresh={{ onRefresh: () => { void qc.invalidateQueries({ queryKey: emailKeys.all(p.pid) }) }, fetching: list.isFetching }}
            count={list.data?.total !== undefined ? `${list.data.total.toLocaleString()} ${list.data.total === 1 ? "email" : "emails"}` : undefined}
            chips={(runId || documentId) ? (
              <span role="listitem" className="inline-flex h-7 max-w-full items-center gap-1 rounded-md border bg-secondary pr-1 pl-2 text-xs" data-testid="email-log-scope">
                <span className="shrink-0 text-muted-foreground">{runId ? 'Automation run' : 'Submission'}</span><code className="min-w-0 truncate">{runId || documentId}</code>
                <button type="button" className="rounded-sm p-0.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" aria-label="Show every email" onClick={showAll}><X className="size-3" /></button>
              </span>
            ) : undefined} />
        )}
        empty={(
          <EmptyState icon={Mail} title={filtered ? 'No emails match these filters' : 'No emails yet'}
            action={filtered ? <Button variant="outline" size="sm" onClick={clearAll}>Clear filters</Button>
              : scope === 'project' && p.can('email:manage') && onConfigure && <Button onClick={onConfigure}><Send />Send a test email</Button>}>
            {filtered ? 'Clear a filter to see more.' : 'Emails from automations, forms and alerts appear here, with their status and delivery events.'}
          </EmptyState>
        )} />
    </div>
  )
}

/** HTML in a sandboxed iframe: no scripts, no forms, no navigation; remote images only on request (tracking pixels). */
export function Preview({ html }: { html: string }) {
  const [images, setImages] = useState(false)
  const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: ${images ? 'https:' : ''}; font-src data:">`
  const doc = /<head[^>]*>/i.test(html) ? html.replace(/<head([^>]*)>/i, `<head$1>${csp}`) : `${csp}${html}`
  return (
    <div className="space-y-2">
      <iframe title="Email preview" sandbox="" srcDoc={doc} className="h-[60vh] min-h-80 w-full rounded-lg border bg-white" data-testid="email-preview" />
      {!images && /<img[^>]+src=["']https?:/i.test(html) && (
        <Button variant="outline" size="sm" onClick={() => setImages(true)}><ImageIcon />Load remote images</Button>
      )}
    </div>
  )
}
