// WS-W (TES-266): recent firewall events with per-rule counters, and the bans list.
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban as BanIcon, Globe, Loader2, MoreHorizontal, Pause, Play, RefreshCw, ShieldCheck, Unlock } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, ErrorState, CopyButton } from '@/components/app/common'
import { LogList } from '@/components/app/LogList'
import { pageRows, useTableState, type Column } from '@/components/app/data-table'
import { confirmDialog } from '@/components/app/confirm'
import { toastError } from '@/lib/toast'
import { ago, fullDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import { ACTION_LABEL, actionTone, duration, type Ban, type FirewallApi, type FwEvent } from './api'

const FILTERS = [{ id: 'all', label: 'All' }, { id: 'block', label: 'Blocks' }, { id: 'rate_limit', label: 'Rate limits' }, { id: 'log', label: 'Logged' }, { id: 'ban', label: 'Bans' }]

export function ActivityView({ fw, canWrite }: { fw: FirewallApi; canWrite: boolean }) {
  const qc = useQueryClient()
  const [filter, setFilter] = useState('all')
  const [live, setLive] = useState(true)
  const q = useQuery({ queryKey: ['firewall-events', fw.base], queryFn: () => fw.events({ limit: 300 }), refetchInterval: live ? 10_000 : false })
  const events = q.data ? q.data.events.filter((e) => filter === 'all' || e.action === filter) : undefined
  const t = useTableState({ local: true, defaultPageSize: 50, pageSizes: [25, 50, 100, 300], resetOn: filter })
  const page = pageRows(events, t)
  const counters = Object.entries(q.data?.counters ?? {}).map(([ruleId, c]) => ({ ruleId, c })).sort((a, b) => (b.c.lastAt ?? 0) - (a.c.lastAt ?? 0))
  const ban = async (e: FwEvent) => {
    if (!e.ip) return
    if (!(await confirmDialog({ title: `Ban ${e.ip} for 1 hour?`, description: 'Anonymous requests from this address are refused with 403 until the ban ends. Signed-in users and API tokens keep working.', confirmLabel: 'Ban address', destructive: true }))) return
    try { await fw.ban({ ip: e.ip, seconds: 3600, reason: `Banned from the activity log (${e.ruleId})` }); toast.success(`${e.ip} banned for 1 hour`); qc.invalidateQueries({ queryKey: ['firewall-bans', fw.base] }); q.refetch() } catch (err) { toastError(err) }
  }
  const columns: Column<FwEvent>[] = [
    { id: 'action', header: 'Action', width: '7.5rem', className: 'align-top', cell: (e) => <Badge variant="outline" className={cn('shrink-0', actionTone(e.action, e.monitor))}>{e.monitor ? 'Would ' + (e.action === 'rate_limit' ? 'limit' : e.action) : ACTION_LABEL[e.action] ?? e.action}</Badge> },
    { id: 'event', header: 'Event', className: 'max-w-0 align-top', cell: (e) => (
      <div className="min-w-0 space-y-0.5">
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          {e.layer === 'site' && <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><Globe className="size-3" />Website</span>}
          <span className="font-mono text-xs break-all">{e.ruleId}</span>
          {e.count ? <span className="text-xs text-muted-foreground">× {e.count.toLocaleString()}</span> : null}
        </p>
        {e.path && <p className="font-mono text-xs break-all text-muted-foreground">{e.method} {e.path}</p>}
        <p className="text-xs break-all text-muted-foreground">
          {e.action === 'ban' || e.layer === 'site' ? [e.ip, e.reason].filter(Boolean).join(' · ')
            : [e.ip, e.country, e.userAgent ? `“${e.userAgent}”` : e.ip ? 'no user agent' : null].filter(Boolean).join(' · ')}
        </p>
      </div>
    ) },
    { id: 'at', header: 'When', width: '6rem', align: 'right', className: 'align-top', cell: (e) => <Tooltip><TooltipTrigger asChild><time dateTime={e.at} className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{ago(e.at)}</time></TooltipTrigger><TooltipContent>{fullDate(e.at)}</TooltipContent></Tooltip> },
    ...(canWrite ? [{ id: 'actions', header: <span className="sr-only">Actions</span>, width: '3rem', className: 'align-top', cell: (e) => e.ip && e.action !== 'ban' && (
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`Actions for ${e.ip}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end"><DropdownMenuItem onSelect={() => ban(e)}><BanIcon />Ban {e.ip} for 1 hour</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
    ) } satisfies Column<FwEvent>] : []),
  ]
  return (
    <div className="space-y-6">
      {q.error || q.isLoading ? null : counters.length > 0 && (
        <section aria-labelledby="fw-counters" className="rounded-xl border">
          <h3 id="fw-counters" className="border-b px-4 py-2.5 text-sm font-semibold">Matches per rule <span className="font-normal text-muted-foreground">since the server started</span></h3>
          <ul className="divide-y">
            {counters.slice(0, 20).map(({ ruleId, c }) => {
              const n = (k: string) => c[k] ?? 0
              const parts = [
                ['Blocked', n('block')], ['Rate limited', n('rate_limit')], ['Would block', n('monitor:block') + n('monitor:rate_limit')], ['Logged', n('log')], ['Allowed', n('allow')],
                ['Website blocked', n('site:block') + n('site:rate_limit')], ['Website monitored', n('site:monitor:block') + n('site:monitor:rate_limit')],
              ].filter(([, v]) => (v as number) > 0) as [string, number][]
              return (
                <li key={ruleId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 text-sm">
                  <span className="min-w-0 font-mono text-xs break-all">{ruleId}</span>
                  <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                    {parts.map(([k, v]) => <span key={k}><span className="font-medium text-foreground tabular-nums">{v.toLocaleString()}</span> {k.toLowerCase()}</span>)}
                  </span>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      <section aria-labelledby="fw-recent" className="space-y-3">
        <h3 id="fw-recent" className="text-sm font-semibold">Recent events</h3>
        {/* TES-468: the shared log list (paged on the client: the server keeps the last 300 events in memory). */}
        <LogList testId="fw-events" label="Recent firewall events" columns={columns} rows={page.rows} total={page.total} rowKey={(e) => String(e.id)} state={t} itemLabel="events" maxHeight={null}
          loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()} rowProps={(e) => ({ 'data-event': e.id })}
          footer="The last 300 events, kept in memory until the server restarts."
          toolbar={<>
            <ToggleGroup type="single" variant="outline" size="sm" value={filter} onValueChange={(v) => v && setFilter(v)} aria-label="Filter events" className="flex-wrap" spacing={0}>
              {FILTERS.map((f) => <ToggleGroupItem key={f.id} value={f.id} className="h-8 px-2.5 text-xs">{f.label}</ToggleGroupItem>)}
            </ToggleGroup>
            <div className="ml-auto flex gap-2">
              <Button variant="outline" size="icon-sm" onClick={() => setLive((v) => !v)} aria-label={live ? 'Pause live updates' : 'Resume live updates'} title={live ? 'Pause live updates' : 'Resume live updates'}>{live ? <Pause /> : <Play />}</Button>
              <Button variant="outline" size="icon-sm" onClick={() => q.refetch()} aria-label="Refresh" disabled={q.isFetching}>{q.isFetching ? <Loader2 className="animate-spin" /> : <RefreshCw />}</Button>
            </div>
          </>}
          empty={<EmptyState icon={ShieldCheck} title={filter === 'all' ? 'No firewall events yet' : 'Nothing matches this filter'}>
            Blocks, rate limits, logged matches and bans appear here as they happen (the last 300, kept in memory). Website reports from withSepareFirewall show up as aggregated entries.
          </EmptyState>} />
      </section>
    </div>
  )
}

const DURATIONS = [{ s: 900, label: '15 minutes' }, { s: 3600, label: '1 hour' }, { s: 86400, label: '1 day' }, { s: 7 * 86400, label: '7 days' }, { s: 30 * 86400, label: '30 days' }]

export function BansView({ fw, canWrite }: { fw: FirewallApi; canWrite: boolean }) {
  const q = useQuery({ queryKey: ['firewall-bans', fw.base], queryFn: fw.bans, refetchInterval: 30_000 })
  const [ip, setIp] = useState('')
  const [secs, setSecs] = useState('3600')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const add = async () => {
    setBusy(true)
    try { const r = await fw.ban({ ip: ip.trim(), seconds: Number(secs), reason: reason.trim() || undefined }); toast.success(`${r.ban.ip} banned for ${duration(Number(secs))}`); setIp(''); setReason(''); q.refetch() } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const lift = async (b: Ban) => {
    try { await fw.unban(b.ip); toast.success(`${b.ip} unbanned`); q.refetch() } catch (e) { toastError(e) }
  }
  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">Bans refuse anonymous requests from an address (IPv6: its /64) with 403 until they expire. Signed-in users and API tokens are never banned. Auto-ban adds bans for repeated failed requests.</p>
      {canWrite && (
        <form onSubmit={(e) => { e.preventDefault(); if (ip.trim()) add() }} className="flex flex-wrap items-end gap-3 rounded-xl border p-4" aria-label="Ban an address">
          <div className="min-w-44 flex-1 space-y-1.5"><label htmlFor="fwb-ip" className="text-sm font-medium">Address</label><Input id="fwb-ip" value={ip} onChange={(e) => setIp(e.target.value)} placeholder="203.0.113.7" className="font-mono" /></div>
          <div className="w-36 space-y-1.5">
            <label htmlFor="fwb-dur" className="text-sm font-medium">For</label>
            <Select value={secs} onValueChange={setSecs}><SelectTrigger id="fwb-dur" className="w-full"><SelectValue /></SelectTrigger><SelectContent>{DURATIONS.map((d) => <SelectItem key={d.s} value={String(d.s)}>{d.label}</SelectItem>)}</SelectContent></Select>
          </div>
          <div className="min-w-44 flex-1 space-y-1.5"><label htmlFor="fwb-reason" className="text-sm font-medium">Reason</label><Input id="fwb-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Optional" maxLength={200} /></div>
          <Button disabled={busy || !ip.trim()}>{busy ? <Loader2 className="animate-spin" /> : <BanIcon />}Ban</Button>
        </form>
      )}
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-24 rounded-xl" /> : !q.data!.length ? (
        <EmptyState icon={Unlock} title="No active bans" variant="card">Turn on auto-ban under Protection, or ban an address from the activity log.</EmptyState>
      ) : (
        <ul className="divide-y rounded-xl border">
          {q.data!.map((b) => (
            <li key={b.ip} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="flex flex-wrap items-center gap-2"><span className="font-mono text-sm break-all">{b.ip}</span><Badge variant="outline">{b.auto ? 'Auto' : 'Manual'}</Badge><CopyButton text={b.ip} size="icon-sm" variant="ghost" label={`Copy ${b.ip}`} /></p>
                <p className="text-xs break-words text-muted-foreground">{b.reason}</p>
              </div>
              <span className="text-xs text-muted-foreground tabular-nums">ends in {duration(Math.max(1, Math.round((b.until - Date.now()) / 1000)))}</span>
              {canWrite && <Button variant="outline" size="sm" onClick={() => lift(b)} aria-label={`Unban ${b.ip}`}><Unlock />Unban</Button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
