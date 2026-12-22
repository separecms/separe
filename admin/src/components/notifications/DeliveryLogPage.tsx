// Notifications › Delivery log: every message to a channel of the level, with its attempts and the answer.
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { RefreshCw, Send } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { fullDate, inTime } from '@/lib/time'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/app/layout'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState } from '@/components/app/common'
import { useTableState, type Column } from '@/components/app/data-table'
import { LogList } from '@/components/app/LogList'
import { StatusChip, type StatusInfo } from '@/components/app/ToneBadge'
import { TimeAgo } from '@/components/app/TimeAgo'
import { useChannels, useRules, type Delivery } from './api'

const DELIVERY_STATUS: Record<string, StatusInfo> = { sent: { label: 'Sent', tone: 'ok' }, pending: { label: 'Waiting', tone: 'info' }, failed: { label: 'Failed', tone: 'bad' }, skipped: { label: 'Skipped', tone: 'muted' } }

export function DeliveryLogPage({ base }: { base: string }) {
  const channelsQ = useChannels(base), rulesQ = useRules(base)
  const channels = channelsQ.data?.channels ?? [], rules = rulesQ.data?.rules ?? []
  const canManage = channelsQ.data?.canManage ?? false
  const [channel, setChannel] = useState('all')
  const [status, setStatus] = useState('all')
  const t = useTableState({ local: true, defaultPageSize: 25, resetOn: `${channel}|${status}` })
  const q = useQuery({ queryKey: ['notifications', base, 'deliveries', channel, status, t.query], placeholderData: (prev) => prev,
    queryFn: () => api<{ deliveries: Delivery[]; total: number }>(`${base}/notification-deliveries`, { query: { channel: channel === 'all' ? undefined : channel, status: status === 'all' ? undefined : status, page: t.query.page, pageSize: t.query.pageSize } }) })
  const retry = async (d: Delivery) => { try { await api(`${base}/notification-deliveries/${d.id}/retry`, { method: 'POST' }); toast.success('Sending now'); setTimeout(() => q.refetch(), 1500) } catch (e) { toastError(e) } }
  const channelName = (id: string) => channels.find((c) => c.id === id)?.name ?? 'Deleted channel'
  const ruleName = (id: string | null) => (id ? rules.find((r) => r.id === id)?.name ?? 'Deleted rule' : null)
  const columns: Column<Delivery>[] = [
    { id: 'time', header: 'When', className: 'whitespace-nowrap text-muted-foreground', cell: (d) => <TimeAgo date={d.createdAt} /> },
    { id: 'channel', header: 'Channel', cell: (d) => <span className="text-sm">{channelName(d.channelId)}</span> },
    { id: 'message', header: 'Message', className: 'max-w-80', cell: (d) => <><span className="block truncate text-sm" title={d.message.title}>{d.message.title}</span>
      <span className="block truncate text-xs text-muted-foreground">{d.test ? 'Test' : ruleName(d.ruleId)}{d.eventCount > 1 ? ` · ${d.eventCount} entries` : ''}</span></> },
    { id: 'status', header: 'Status', cell: (d) => <><StatusChip status={d.status} map={DELIVERY_STATUS} />{d.lastStatus ? <span className="ml-1 text-xs text-muted-foreground">HTTP {d.lastStatus}</span> : null}
      {d.status === 'pending' && d.nextAttemptAt && Date.parse(d.nextAttemptAt) > Date.now() && <div className="mt-1 text-xs text-muted-foreground" title={fullDate(d.nextAttemptAt)}>sends {inTime(d.nextAttemptAt)}</div>}
      {d.lastError && <div className="mt-1 max-w-56 truncate text-xs text-destructive" title={d.lastError}>{d.lastError}</div>}</> },
    { id: 'attempts', header: 'Attempts', align: 'right', showFrom: 'md', className: 'tabular-nums text-muted-foreground', cell: (d) => d.attempts },
    { id: 'retry', header: <span className="sr-only">Retry</span>, width: '6rem', cell: (d) => canManage && (d.status === 'failed' ? <Button size="xs" variant="outline" onClick={() => void retry(d)}>Retry</Button>
      : d.status === 'pending' && d.nextAttemptAt && Date.parse(d.nextAttemptAt) > Date.now() ? <Button size="xs" variant="outline" onClick={() => void retry(d)}>Send now</Button> : null) },
  ]
  return (
    <div className="space-y-6" data-testid="notification-log-page">
    <PageHeader title="Delivery log" description="What rules, digests and automations sent to channels, and every test. A failed message is tried again for hours; a person's own notifications and emails are not here." />
    <LogList label="Notification deliveries" columns={columns} rows={q.data?.deliveries} total={q.data?.total} rowKey={(d) => d.id} state={t} itemLabel="deliveries" maxHeight={null} dense
      loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()} retention={{ kept: '30 days' }} testId="notification-deliveries"
      toolbar={<div className="flex flex-wrap items-center gap-2">
        <Select value={channel} onValueChange={setChannel}><SelectTrigger className="w-48" aria-label="Channel"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">Every channel</SelectItem>{channels.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}</SelectContent></Select>
        <Select value={status} onValueChange={setStatus}><SelectTrigger className="w-40" aria-label="Status"><SelectValue /></SelectTrigger>
          <SelectContent><SelectItem value="all">Every status</SelectItem><SelectItem value="sent">Sent</SelectItem><SelectItem value="pending">Waiting</SelectItem><SelectItem value="failed">Failed</SelectItem><SelectItem value="skipped">Skipped</SelectItem></SelectContent></Select>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => q.refetch()}><RefreshCw />Refresh</Button>
      </div>}
      empty={<EmptyState icon={Send} title="Nothing sent yet" size="compact">Messages show here when a rule matches activity, and after Send a test.</EmptyState>} />
    </div>
  )
}
