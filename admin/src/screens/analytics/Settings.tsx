// WS-N: analytics settings: on/off, request log sampling and retention, IP privacy, parameter logging, slow threshold.
// 0.32: …/analytics/settings (the Settings button of a project's Analytics).
// TES-517 (0.70): two sections, Recording (this form) and Alerts (…/analytics/settings/alerts, ./AlertSettings): one
// place for every analytics setting. Only the open section is mounted, so there is one save bar at a time.
import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { BellRing, Database, Eraser, Loader2, Lock, SlidersHorizontal } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { analyticsKeys, fmtBytes, fmtCount, type EraseResult, type Settings } from '@/lib/analytics'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { TimeAgo } from '@/components/app/TimeAgo'
import { Button } from '@/components/ui/button'
import { Notice } from '@/components/app/Notice'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { IpPolicyNote } from '@/components/client-details/IpPolicyNote' // TES-823
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ActionError, ErrorState } from '@/components/app/common'
import { Panel } from './shared'
import { KeptFor } from '@/screens/settings/shared' // TES-517 (B14)
import { useAnalyticsSource } from './source'
import { AlertSettings } from './AlertSettings'
import { toastError } from '@/lib/toast'
import { Advanced } from '@/components/app/Advanced'
import { changedValues } from '@/lib/changed-values'

const SAMPLES = [[1, 'Every request (100%)'], [0.5, 'Half (50%)'], [0.25, 'A quarter (25%)'], [0.1, '10%'], [0.01, '1%'], [0, 'None (rollups only)']] as const

/** The values under Advanced that differ from their defaults (ANALYTICS_DEFAULTS in src/analytics/settings.ts). */
const usesAdvanced = (s: Settings) => s.sampleRate !== 1 || s.slowQueryMs !== 200 || s.logReads === false || s.logAgents === false

export type SettingsSection = 'recording' | 'alerts'

/** The analytics settings page of a project: its sections as tabs with their own addresses. */
export function SettingsTab({ section }: { section: SettingsSection }) {
  const src = useAnalyticsSource()
  return (
    <div className="space-y-4" data-testid="analytics-settings">
      <Tabs value={section}>
        <TabsList aria-label="Analytics settings">
          <TabsTrigger value="recording" asChild><Link to={src.path('settings')}><SlidersHorizontal className="size-4" />Recording</Link></TabsTrigger>
          <TabsTrigger value="alerts" asChild><Link to={src.path('settings', 'alerts')}><BellRing className="size-4" />Alerts</Link></TabsTrigger>
        </TabsList>
      </Tabs>
      {section === 'alerts' ? <AlertSettings /> : <RecordingSettings />}
    </div>
  )
}

function RecordingSettings() {
  const p = useProject()
  const src = useAnalyticsSource()
  const qc = useQueryClient()
  const api = src.api
  const q = useQuery({ queryKey: analyticsKeys.of(p.pid, 'settings', null), queryFn: () => api.settings(), refetchInterval: (x) => (x.state.data?.storage?.erasing ? 3000 : false) })
  const [s, setS] = useState<Settings | null>(null)
  const [busy, setBusy] = useState(false)
  const [erase, setErase] = useState(false)
  // The stored settings alone: a reload that only brings new storage figures keeps what the person is changing.
  const stored = q.data?.settings
  useEffect(() => { if (stored) setS(stored) }, [stored])
  const canEdit = p.can('admin')
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data || !s) return <div className="max-w-3xl space-y-3"><Skeleton className="h-32" /><Skeleton className="h-48" /></div>
  const dirty = JSON.stringify(s) !== JSON.stringify(q.data.settings)
  const patch = (x: Partial<Settings>) => setS({ ...s, ...x })
  const save = async () => {
    setBusy(true)
    try {
      const r = await api.saveSettings(changedValues({ ...s }, { ...q.data.settings })) // the Alerts section saves the rules
      qc.setQueryData(analyticsKeys.of(p.pid, 'settings', null), r)
      qc.invalidateQueries({ queryKey: analyticsKeys.all(p.pid) })
      toast.success('Analytics settings saved')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const inst = q.data.instance
  const st = q.data.storage
  const lim = q.data.limits // TES-485: the instance's logging limits
  return (
    <form className="max-w-3xl space-y-4" onSubmit={(e) => { e.preventDefault(); save() }}>
      {!canEdit && <p className="flex items-center gap-2 rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground"><Lock className="size-4" />Only project admins can change these settings.</p>}
      {!inst.enabled && <Notice>The analytics module is off. Nothing new is recorded.</Notice>}
      <fieldset disabled={!canEdit || busy} className="min-w-0 space-y-4">
        <Panel title="Recording">
          <div className="space-y-5">
            <label className="flex items-start justify-between gap-4 text-sm">
              <span><span className="font-medium">Record analytics for this project</span><span className="block text-muted-foreground">Off: nothing new is stored; existing data ages out.</span></span>
              <Switch checked={s.enabled} onCheckedChange={(v) => patch({ enabled: v })} aria-label="Record analytics" />
            </label>
            <div className="space-y-1.5">
              <KeptFor label="The request log is kept for" kept={`${s.retentionDays} day${s.retentionDays === 1 ? '' : 's'}`} to={canEdit ? p.to('settings', 'retention') : null} />
                <p className="text-xs text-muted-foreground">Rollups: {inst.minuteDays} days per minute, {Math.round(inst.hourDays / 30.4)} months per hour.{lim && lim.maxRetentionDays < 90 ? ` This server keeps the request log for at most ${lim.maxRetentionDays} days.` : ''}</p>
              </div>
          </div>
        </Panel>
        <Panel title="Privacy" description="Request bodies, headers, tokens and secrets are never stored.">
          <div className="space-y-5">
            {/* TES-823: one home for IP addresses, the project's client details policy. */}
            <IpPolicyNote mode={q.data.ip?.mode} to={p.to('settings', 'client-details')} what="The request log's rows" className="rounded-lg border p-3" />
            <label className="flex items-start justify-between gap-4 text-sm">
              <span><span className="font-medium">Log GROQ parameter values</span><span className="block text-muted-foreground">Stores $param values with the request log and query samples. Leave off when parameters can carry personal data (emails, search terms).</span></span>
              <Switch checked={s.logParams} disabled={lim ? !lim.logParams : false} onCheckedChange={(v) => patch({ logParams: v })} aria-label="Log parameter values" />
            </label>
          </div>
        </Panel>
        {/* TES-969: values that suit almost every project; one that differs from its default opens the section. */}
        <Advanced card testId="analytics-advanced" hint="Sampling, what the request log keeps, slow queries" inUse={usesAdvanced(q.data.settings)}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="an-sample">Request log sampling</Label>
              <Select value={String(s.sampleRate)} onValueChange={(v) => patch({ sampleRate: Number(v) })}>
                <SelectTrigger id="an-sample" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{SAMPLES.map(([v, l]) => <SelectItem key={v} value={String(v)}>{l}</SelectItem>)}{!SAMPLES.some(([v]) => v === s.sampleRate) && <SelectItem value={String(s.sampleRate)}>{Math.round(s.sampleRate * 1000) / 10}%</SelectItem>}</SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">Charts, routes and query statistics always count every request.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="an-slow">Slow query threshold (ms, p95)</Label>
              <Input id="an-slow" type="number" min={1} max={60000} value={s.slowQueryMs} onChange={(e) => patch({ slowQueryMs: Math.max(1, Number(e.target.value) || 1) })} />
            </div>
          </div>
          {/* TES-485: what the raw request log keeps (charts and statistics count every request either way). */}
          <div className="space-y-3 rounded-lg border p-3">
            <label className="flex items-start justify-between gap-4 text-sm">
              <span><span className="font-medium">Log reads</span><span className="block text-muted-foreground">GET requests and GROQ queries in the request log. Off: only writes are logged one by one.</span></span>
              <Switch checked={s.logReads !== false} onCheckedChange={(v) => patch({ logReads: v })} aria-label="Log reads" data-testid="analytics-log-reads" />
            </label>
            <label className="flex items-start justify-between gap-4 text-sm">
              <span><span className="font-medium">Log agents' requests</span><span className="block text-muted-foreground">MCP calls and agent credentials in the request log. The statistics count them either way.</span></span>
              <Switch checked={s.logAgents !== false} onCheckedChange={(v) => patch({ logAgents: v })} aria-label="Log agents' requests" data-testid="analytics-log-agents" />
            </label>
          </div>
        </Advanced>
      </fieldset>
      <Panel title="Storage" description={q.data.engine === 'postgres' ? 'In a Postgres database, apart from the content.' : 'A separate SQLite file next to the content database (analytics.db).'}>
        {!st ? <p className="text-sm text-muted-foreground" data-testid="analytics-storage-away">The analytics database does not answer. The content is not affected; an instance admin sees the reason in Server admin › Database &amp; storage.</p> : (
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <span className="flex items-center gap-1.5"><Database className="size-4 text-muted-foreground" /><span className="tabular-nums">{fmtCount(st.rows.requests)}</span> logged requests</span>
            {st.log && <span><span className="tabular-nums">{fmtBytes(st.log.bytes)}</span> request log</span>}
            <span><span className="tabular-nums">{fmtCount(st.rows.rollup_minute + st.rows.rollup_hour)}</span> rollup rows</span>
            <span><span className="tabular-nums">{fmtCount(st.rows.queries)}</span> query fingerprints</span>
            {st.oldestRequest && <span className="text-muted-foreground">oldest request <TimeAgo date={st.oldestRequest} /></span>}
            {st.erasing && <p className="flex basis-full items-center gap-1.5" role="status" data-testid="analytics-erasing"><Loader2 className="size-4 animate-spin text-muted-foreground" />Erasing. Requests are recorded again when it is done.</p>}
            {st.log?.limitedBy === 'size' && st.log.completeSince && (
              <p className="basis-full text-muted-foreground" data-testid="analytics-log-size">The request log is complete since <TimeAgo date={st.log.completeSince} />. Older requests were deleted because the logs of this server reached their size limit{lim?.maxLogGb ? ` (now ${lim.maxLogGb} GB)` : ''}. Charts still count them.</p>
            )}
          </div>
        )}
      </Panel>
      {canEdit && (
        <Panel title="Erase analytics data" description="Delete everything recorded for this project now: request log, charts, route and query statistics, agent usage and the alert history. Settings and alert rules stay." className="border-destructive/30">
          <Button type="button" variant="outline" className="text-destructive hover:text-destructive" onClick={() => setErase(true)}><Eraser />Erase analytics data…</Button>
        </Panel>
      )}
      <EraseDialog open={erase} onOpenChange={setErase} pid={p.pid} projectName={p.project.name} onDone={() => { qc.invalidateQueries({ queryKey: analyticsKeys.all(p.pid) }) }} />
      {canEdit && (
        <div className="sticky bottom-0 flex items-center justify-end gap-2 border-t bg-background/95 py-3 backdrop-blur">
          {dirty && <Button type="button" variant="ghost" onClick={() => setS(q.data!.settings)} disabled={busy}>Discard</Button>}
          <Button type="submit" disabled={!dirty || busy}>{busy && <Loader2 className="animate-spin" />}Save settings</Button>
        </div>
      )}
    </form>
  )
}

/** TES-252: typed confirmation (the project id), with the row counts of a dry run. */
function EraseDialog({ open, onOpenChange, pid, projectName, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; pid: string; projectName: string; onDone: () => void }) {
  const src = useAnalyticsSource()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const dry = useQuery({ queryKey: analyticsKeys.of(pid, 'erase-dry-run', null), queryFn: () => src.api.erase({ dryRun: true }), enabled: open, staleTime: 0, gcTime: 0 })
  const close = (o: boolean) => { if (!o) setTyped(''); onOpenChange(o) }
  const submit = async () => {
    setBusy(true)
    try {
      const r: EraseResult = await src.api.erase({ confirm: pid })
      if (r.erasing) toast.info('Erasing the analytics data', { description: 'It takes a while and goes on in the background. Storage on this page shows when it is done.' })
      else toast.success('Analytics data erased', { description: `${fmtCount(r.total)} rows deleted` })
      onDone(); close(false)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const rows = dry.data?.rows
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-md">
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); if (typed === pid) submit() }}>
          <DialogHeader>
            <DialogTitle>Erase the analytics of {projectName}?</DialogTitle>
            <DialogDescription>Every request, chart, query statistic and alert event recorded for this project is deleted now. This cannot be undone; new requests are recorded again right away.</DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border bg-muted/40 p-3 text-sm" aria-live="polite">
            {dry.error ? <ActionError error={dry.error} framed={false} /> : !rows ? <Skeleton className="h-10" /> : (
              <ul className="grid grid-cols-2 gap-x-4 gap-y-1 tabular-nums">
                <li>{fmtCount(rows.requests)} logged requests</li>
                <li>{fmtCount((rows.rollup_minute ?? 0) + (rows.rollup_hour ?? 0))} rollup rows</li>
                <li>{fmtCount(rows.queries)} query fingerprints</li>
                <li>{fmtCount(rows.alert_events ?? 0)} alert events</li>
              </ul>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="an-erase-confirm">Type <code className="rounded bg-muted px-1 font-mono">{pid}</code> to confirm</Label>
            <Input id="an-erase-confirm" className="font-mono" autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)}>Cancel</Button>
            <Button variant="destructive" disabled={busy || typed !== pid}>{busy && <Loader2 className="animate-spin" />}Erase analytics data</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
