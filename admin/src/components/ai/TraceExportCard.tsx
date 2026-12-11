// TES-551 (M5): Server admin › AI › Trace export (instance admins). The AI log as OpenTelemetry traces over OTLP/HTTP:
// on or off, the collector's traces URL, the service name and headers (a header's value is write-only: existing ones
// show as set, with Remove). Save checks with a dry run first, so a refused URL (a private address, credentials in it)
// shows its message and hint without changing anything. "Send a test span" sends one span now and shows the answer.
// The state: the last export, OK or the error, and how many spans went out or were dropped.
// API: GET|PUT /v1/instance/ai/telemetry, POST /v1/instance/ai/telemetry/test (lib/ai-memory.ts telemetryApi).
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleCheck, CircleX, Loader2, Plus, Radio, Save, Send, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, describeError } from '@/lib/api'
import { telemetryApi, type TelemetryInput, type TelemetryView } from '@/lib/ai-memory'
import { ago, fullDate } from '@/lib/time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ErrorState, SectionCard } from '@/components/app/common'
import { cn } from '@/lib/utils'

const KEY = ['ai-telemetry'] as const

export function TraceExportCard() {
  const q = useQuery({ queryKey: KEY, queryFn: telemetryApi.get, retry: false })
  return (
    <SectionCard id="ai-trace-export" title={<span className="flex items-center gap-2"><Radio className="size-4 text-muted-foreground" aria-hidden />Trace export</span>}
      description="Send the AI log to your observability tool as OpenTelemetry traces (GenAI conventions, OTLP/HTTP). Only metadata: models, tokens, cost and timing. No prompts or answers are sent. Off by default.">
      <div data-testid="trace-export">
        {q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
          : !q.data ? <div className="space-y-3" aria-busy="true"><Skeleton className="h-9" /><Skeleton className="h-9" /><Skeleton className="h-16" /></div>
          : <Form view={q.data} key={q.data.updatedAt ?? 'default'} />}
      </div>
    </SectionCard>
  )
}

interface NewHeader { id: number; name: string; value: string }
let hid = 0

function Form({ view: v }: { view: TelemetryView }) {
  const qc = useQueryClient()
  const s = v.settings
  const [enabled, setEnabled] = useState(s.enabled)
  const [endpoint, setEndpoint] = useState(s.endpoint ?? '')
  const [serviceName, setServiceName] = useState(s.serviceName)
  const [removed, setRemoved] = useState<string[]>([])
  const [added, setAdded] = useState<NewHeader[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [testing, setTesting] = useState(false)
  const [test, setTest] = useState<{ ok: boolean; status: number | null; error: string | null; ms: number } | null>(null)

  const headers: Record<string, string | null> = {}
  for (const n of removed) headers[n] = null
  for (const h of added) if (h.name.trim()) headers[h.name.trim()] = h.value
  const input: TelemetryInput = {
    enabled, endpoint: endpoint.trim() || null, serviceName: serviceName.trim(),
    ...(Object.keys(headers).length ? { headers } : {}),
  }
  const dirty = enabled !== s.enabled || (endpoint.trim() || null) !== s.endpoint || serviceName.trim() !== s.serviceName || Object.keys(headers).length > 0
  const incomplete = added.some((h) => !h.name.trim() !== !h.value)

  const save = async () => {
    setSaving(true); setError(null)
    try {
      await telemetryApi.update(input, true) // the dry run: a refusal changes nothing
      const next = await telemetryApi.update(input)
      qc.setQueryData(KEY, next)
      setAdded([]); setRemoved([])
      toast.success(next.settings.enabled ? 'Trace export is on' : 'Trace export saved', { description: next.settings.enabled ? 'New AI calls are sent every 15 seconds.' : undefined })
    } catch (e) { setError(e) } finally { setSaving(false) }
  }
  const sendTest = async () => {
    setTesting(true); setTest(null)
    try { setTest(await telemetryApi.test()); void qc.invalidateQueries({ queryKey: KEY }) } catch (e) { setTest({ ok: false, status: null, error: describeError(e).title, ms: 0 }) } finally { setTesting(false) }
  }
  const st = v.state
  const existing = s.headers.filter((h) => !removed.includes(h.name))
  return (
    <div className="grid gap-5">
      <label htmlFor="otel-enabled" className="flex cursor-pointer items-start gap-3">
        <Switch id="otel-enabled" checked={enabled} onCheckedChange={setEnabled} className="mt-0.5" data-testid="otel-enabled" />
        <span className="space-y-0.5"><span className="block text-sm font-medium">Export AI traces</span><span className="block text-xs text-muted-foreground">Each AI call becomes a span; the calls of one agent run share a trace. Turning it on starts now: older calls are not sent.</span></span>
      </label>
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_14rem]">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="otel-endpoint">Traces URL</Label>
          <Input id="otel-endpoint" type="url" inputMode="url" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="https://otel.example.com/v1/traces" className="font-mono text-xs" spellCheck={false} autoCapitalize="off" data-testid="otel-endpoint" />
          <p className="text-xs text-muted-foreground">The OTLP/HTTP traces receiver of your collector, usually ending in /v1/traces.</p>
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="otel-service">Service name</Label>
          <Input id="otel-service" value={serviceName} maxLength={100} onChange={(e) => setServiceName(e.target.value)} className="font-mono text-xs" spellCheck={false} data-testid="otel-service" />
        </div>
      </div>

      <div className="grid gap-2" data-testid="otel-headers">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">Headers</span>
          <Button variant="ghost" size="sm" onClick={() => setAdded((x) => [...x, { id: ++hid, name: '', value: '' }])} disabled={existing.length + added.length >= 10} data-testid="otel-header-add"><Plus />Add header</Button>
        </div>
        <p className="text-xs text-muted-foreground">For example the API key of your tool. Values are stored encrypted and never shown again.</p>
        {existing.length === 0 && added.length === 0 && <p className="text-xs text-muted-foreground italic">No headers.</p>}
        <ul className="grid gap-2">
          {existing.map((h) => (
            <li key={h.name} className="flex min-w-0 items-center gap-2 rounded-lg border px-3 py-1.5" data-testid="otel-header" data-name={h.name}>
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{h.name}</span>
              <Badge variant="secondary" className="font-normal">Set</Badge>
              <Button variant="ghost" size="icon-sm" aria-label={`Remove ${h.name}`} onClick={() => setRemoved((x) => [...x, h.name])} data-testid="otel-header-remove"><Trash2 /></Button>
            </li>
          ))}
          {added.map((h) => (
            <li key={h.id} className="grid min-w-0 gap-2 rounded-lg border px-3 py-2 sm:grid-cols-[12rem_minmax(0,1fr)_auto] sm:items-center" data-testid="otel-header-new">
              <Input value={h.name} onChange={(e) => setAdded((x) => x.map((y) => (y.id === h.id ? { ...y, name: e.target.value } : y)))} placeholder="Name, e.g. x-api-key" aria-label="Header name" className="font-mono text-xs" spellCheck={false} data-testid="otel-header-name" />
              <Input type="password" autoComplete="off" value={h.value} onChange={(e) => setAdded((x) => x.map((y) => (y.id === h.id ? { ...y, value: e.target.value } : y)))} placeholder="Value" aria-label="Header value" className="font-mono text-xs" data-testid="otel-header-value" />
              <Button variant="ghost" size="icon-sm" aria-label="Remove this header" onClick={() => setAdded((x) => x.filter((y) => y.id !== h.id))} className="justify-self-end"><Trash2 /></Button>
            </li>
          ))}
        </ul>
        {removed.length > 0 && <p className="text-xs text-muted-foreground">Removed on save: <span className="font-mono">{removed.join(', ')}</span> <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setRemoved([])}>Undo</button></p>}
      </div>

      {error != null && (
        <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm" data-testid="otel-error" data-code={error instanceof ApiError ? error.code : undefined}>
          <p className="font-medium text-destructive [overflow-wrap:anywhere]">{error instanceof ApiError ? error.message : describeError(error).title}</p>
          {error instanceof ApiError && error.hint && <p className="text-xs text-muted-foreground">{error.hint}</p>}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={save} disabled={saving || !dirty || incomplete} data-testid="otel-save">{saving ? <Loader2 className="animate-spin" /> : <Save />}Save</Button>
        <Button variant="outline" onClick={sendTest} disabled={testing || !s.endpoint || dirty} title={!s.endpoint ? 'Save a traces URL first' : dirty ? 'Save your changes first' : undefined} data-testid="otel-test">
          {testing ? <Loader2 className="animate-spin" /> : <Send />}Send a test span
        </Button>
        {test && (
          <span className={cn('flex items-center gap-1.5 text-xs', test.ok ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive')} role="status" data-testid="otel-test-result" data-ok={test.ok}>
            {test.ok ? <CircleCheck className="size-3.5" aria-hidden /> : <CircleX className="size-3.5" aria-hidden />}
            <span className="[overflow-wrap:anywhere]">{test.ok ? 'Accepted' : test.error ?? 'Failed'}{test.status !== null ? ` (HTTP ${test.status})` : ''}{test.ms ? `, ${test.ms} ms` : ''}</span>
          </span>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg border bg-muted/30 px-3 py-2.5 text-xs sm:grid-cols-4" data-testid="otel-state" data-ok={st.lastOk === null ? 'none' : String(st.lastOk)}>
        <div className="min-w-0">
          <dt className="text-muted-foreground">Last export</dt>
          <dd title={st.lastExportAt ? fullDate(st.lastExportAt) : undefined}>{st.lastExportAt ? ago(st.lastExportAt) : 'Never'}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground">Result</dt>
          <dd className={cn('[overflow-wrap:anywhere]', st.lastOk === false && 'text-destructive', st.lastOk && 'text-emerald-700 dark:text-emerald-400')}>
            {st.lastOk === null ? '–' : st.lastOk ? 'OK' : `${st.lastError ?? 'Failed'}${st.lastStatus ? ` (HTTP ${st.lastStatus})` : ''}${st.failures > 1 ? `, ${st.failures} failures in a row` : ''}`}
          </dd>
        </div>
        <div className="min-w-0"><dt className="text-muted-foreground">Spans sent</dt><dd className="tabular-nums" data-testid="otel-exported">{st.exported.toLocaleString('en')}</dd></div>
        <div className="min-w-0"><dt className="text-muted-foreground">Dropped</dt><dd className={cn('tabular-nums', st.dropped > 0 && 'text-amber-700 dark:text-amber-400')}>{st.dropped.toLocaleString('en')}</dd></div>
      </dl>
    </div>
  )
}
