// TES-517 (0.70): the Alerts section of a project's analytics settings (…/analytics/settings/alerts; it was the Alerts
// tab). What is firing now, the rules and their channels (project admins edit them), a test alert, and the history of
// fired and resolved alerts in a paged table. Server admin › Analytics shows every project's firing alerts on its Overview.
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BellRing, Loader2, Lock } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { analyticsKeys, fmtAlertValue, fmtDateTime, fmtFull, type AlertEvent, type AlertSettings } from '@/lib/analytics'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState, ErrorState } from '@/components/app/common'
import { DataTable, pageRows, useTableState, type Column } from '@/components/app/data-table'
import { cn } from '@/lib/utils'
import { useAnalyticsSource } from './source'
import { AlertRulesPanel, AlertsSummary } from './alerts'
import { toastError } from '@/lib/toast'

const HISTORY = [['7d', '7 days'], ['30d', '30 days'], ['90d', '90 days']] as const

export function AlertSettings() {
  const src = useAnalyticsSource()
  const [range, setRange] = useState<string>('30d')
  const report = useQuery({ queryKey: analyticsKeys.of(src.key, 'alerts', { range }), queryFn: () => src.api.alerts({ range, pageSize: 500 }), refetchInterval: 30_000, placeholderData: (prev) => prev })
  const t = useTableState({ key: 'history.', defaultSort: 'time', defaultPageSize: 25 })
  const events = pageRows(report.data?.items, t, (e, k) => (k === 'time' ? Date.parse(e.time) : (e as unknown as Record<string, unknown>)[k]))
  const cols: Column<AlertEvent>[] = [
    { id: 'time', header: 'Time', sortable: true, width: '9rem', cell: (e) => <span className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums" title={fmtFull(e.time)}>{fmtDateTime(e.time, false)}</span> },
    { id: 'kind', header: 'Event', sortable: true, firstOrder: 'asc', cell: (e) => <Badge variant="outline" className={cn('h-5 px-1.5 text-[11px]', e.kind === 'fired' ? 'border-red-500/40 text-red-700 dark:text-red-400' : 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400')}>{e.kind === 'fired' ? 'Fired' : 'Resolved'}</Badge> },
    { id: 'label', header: 'Rule', sortable: true, firstOrder: 'asc', cell: (e) => <span className="block max-w-[18rem] truncate">{e.label}</span> },
    { id: 'value', header: 'Value', align: 'right', sortable: true, cell: (e) => <span className="tabular-nums">{fmtAlertValue(e.metric, e.value)}</span> },
    { id: 'threshold', header: 'Threshold', align: 'right', showFrom: 'md', cell: (e) => <span className="tabular-nums text-muted-foreground">{fmtAlertValue(e.metric, e.threshold)} · {e.windowMinutes} min</span> },
    { id: 'notified', header: 'Notified', showFrom: 'xl', cell: (e) => <span className="text-xs text-muted-foreground">{notified(e.notified)}</span> },
  ]
  return (
    <div className="space-y-5" data-testid="analytics-alerts">
      {report.error ? <ErrorState error={report.error} onRetry={() => report.refetch()} /> : !report.data ? <Skeleton className="h-20" />
        : <AlertsSummary firing={report.data.firing} recent={[]} />}
      <ProjectRules />
      <section className="min-w-0 space-y-2" aria-labelledby="alert-history">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="alert-history" className="text-sm font-semibold">History</h2>
          <ToggleGroup type="single" size="sm" variant="outline" value={range} onValueChange={(v) => v && setRange(v)} aria-label="History period">
            {HISTORY.map(([k, l]) => <ToggleGroupItem key={k} value={k} className="px-2 text-xs">{l}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
        <DataTable label="Alert history" columns={cols} rows={events.rows} total={events.total} rowKey={(e) => String(e.id)} state={t} loading={report.isLoading} error={report.error} onRetry={() => report.refetch()}
          itemLabel="events" maxHeight={null}
          empty={<EmptyState icon={BellRing} title="No alert fired in this period">Add a rule above to be told when the error rate, latency or server errors cross a threshold.</EmptyState>} />
      </section>
    </div>
  )
}

/** What the server noted after sending (src/analytics/alerts.ts): counts, or why nothing was sent. */
const notified = (n: AlertEvent['notified']) => {
  if (n?.suppressed) return 'Not sent: cooldown'
  const count = (x: number | undefined, one: string) => (x ? [`${x} ${one}${x === 1 ? '' : 's'}`] : [])
  return [...count(n?.email, 'email'), ...count(n?.webhooks, 'webhook'), ...(n?.emailFailed ? [`${n.emailFailed} failed`] : [])].join(', ') || '–'
}

/** The project's rules and channels: edited here, saved with PATCH …/analytics/settings ({ alerts }). */
function ProjectRules() {
  const p = useProject()
  const src = useAnalyticsSource()
  const qc = useQueryClient()
  const settings = useQuery({ queryKey: analyticsKeys.of(p.pid, 'settings', null), queryFn: () => src.api.settings() })
  const status = useQuery({ queryKey: analyticsKeys.of(p.pid, 'alerts', null), queryFn: () => src.api.alerts(), refetchInterval: 30_000 })
  const [a, setA] = useState<AlertSettings | null>(null)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const stored = settings.data?.settings.alerts // not the whole answer: the storage figures change while a person edits
  useEffect(() => { if (stored) setA(stored) }, [stored])
  const canEdit = p.can('admin')
  if (settings.error) return <ErrorState error={settings.error} onRetry={() => settings.refetch()} />
  if (!settings.data || !a) return <Skeleton className="h-64" />
  const inst = settings.data.instance
  const dirty = JSON.stringify(a) !== JSON.stringify(settings.data.settings.alerts)
  const save = async () => {
    setBusy(true)
    try {
      const r = await src.api.saveSettings({ alerts: a })
      qc.setQueryData(analyticsKeys.of(p.pid, 'settings', null), r)
      qc.invalidateQueries({ queryKey: analyticsKeys.all(p.pid) })
      toast.success('Alert rules saved')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const test = async () => {
    setTesting(true)
    try {
      const r = await src.api.testAlert()
      const failed = r.email.filter((x) => !x.ok).length + r.webhooks.filter((x) => !x.queued).length
      const parts = [r.email.length && `${r.email.filter((x) => x.ok).length} of ${r.email.length} emails sent${r.emailDelivers ? (r.emailStatus?.mode === 'sandbox' ? ' (to the sandbox)' : '') : r.emailStatus?.mode === 'dev_inbox' ? ' (to the dev inbox)' : r.emailStatus?.mode === 'log' ? ' (to the server log)' : ' (not delivered)'}`, r.webhooks.length && `${r.webhooks.filter((x) => x.queued).length} webhook deliveries queued`].filter(Boolean)
      ;(failed ? toast.warning : toast.success)('Test alert sent', { description: parts.join(' · ') })
    } catch (e) { toastError(e) } finally { setTesting(false) }
  }
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); save() }}>
      {!canEdit && <p className="flex items-center gap-2 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground"><Lock className="size-4" />Only project admins can change the alert rules.</p>}
      <fieldset disabled={busy} className="min-w-0">
        <AlertRulesPanel value={a} onChange={setA} status={status.data?.rules ?? []} webhooks={settings.data.webhooks} datasets={p.datasets.map((d) => d.name)}
          canEdit={canEdit} emailDelivers={inst.emailDelivers} emailStatus={settings.data.emailStatus} emailSettingsHref={p.to('settings', 'email')} dirty={dirty} onTest={test} testing={testing} everyMs={inst.alertMs} />
      </fieldset>
      {canEdit && (dirty || busy) && (
        <div className="sticky bottom-0 z-10 flex items-center justify-end gap-2 border-t bg-background/95 py-3 backdrop-blur">
          <Button type="button" variant="ghost" onClick={() => setA(settings.data!.settings.alerts)} disabled={busy}>Discard</Button>
          <Button type="submit" disabled={!dirty || busy}>{busy && <Loader2 className="animate-spin" />}Save alert rules</Button>
        </div>
      )}
    </form>
  )
}
