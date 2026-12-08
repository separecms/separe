// TES-485: Server admin › Activity › Limits. What projects and organizations may log at most (GET/PUT /v1/instance/logging):
// the most identifying IP mode, activity retention, categories nobody may turn off, whether agents' reads may be
// recorded and the log exported, and the request log's retention and parameter values. Lowering a limit applies at
// once: stored settings above it are read as the limit.
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Activity, Fingerprint, ListChecks } from 'lucide-react'
import { toast } from 'sonner'
import { ALL_CATEGORIES, CATEGORY_LABEL, loggingApi, type ActivityIp, type LoggingLimits } from '@/lib/activity'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { ErrorState } from '@/components/app/common'
import { toastError } from '@/lib/toast'
import { CATEGORY_HINT } from './SettingsPanel'
import { UnsavedChangesGuard } from '@/lib/unsaved-guard'

const IPS: { id: ActivityIp; label: string; desc: string }[] = [
  { id: 'full', label: 'Full address', desc: 'No limit: projects may store full addresses.' },
  { id: 'truncate', label: 'Truncated at most', desc: 'The network only (203.0.113.0), or less.' },
  { id: 'hash', label: 'Hashed at most', desc: 'A daily keyed hash, or nothing.' },
  { id: 'none', label: 'Never stored', desc: 'No IP addresses in activity or the request log.' },
]
const KEY = ['logging-limits']

export function LoggingLimitsPanel() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: KEY, queryFn: () => loggingApi.get() })
  const [s, setS] = useState<LoggingLimits | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (q.data) setS(q.data.limits) }, [q.data])
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data || !s) return <div className="max-w-3xl space-y-3" aria-busy="true"><Skeleton className="h-36" /><Skeleton className="h-44" /></div>
  const dirty = JSON.stringify(s) !== JSON.stringify(q.data.limits)
  const a = s.activity, n = s.analytics
  const invalid = !Number.isInteger(a.maxRetentionDays) || a.maxRetentionDays < 7 || a.maxRetentionDays > 3650 ? 'Activity retention is 7 to 3650 days.'
    : !Number.isInteger(n.maxRetentionDays) || n.maxRetentionDays < 1 || n.maxRetentionDays > 90 ? 'Request log retention is 1 to 90 days.' : null
  const save = async (next: LoggingLimits | null) => {
    setBusy(true)
    try {
      const r = await loggingApi.save(next)
      qc.setQueryData(KEY, r)
      qc.invalidateQueries({ queryKey: ['activity'] })
      toast.success(next ? 'Logging limits saved' : 'Logging limits reset')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const setA = (patch: Partial<LoggingLimits['activity']>) => setS({ ...s, activity: { ...a, ...patch } })
  const setN = (patch: Partial<LoggingLimits['analytics']>) => setS({ ...s, analytics: { ...n, ...patch } })
  const always = new Set(['security', 'access'])
  return (
    <form className="max-w-3xl space-y-4" onSubmit={(e) => { e.preventDefault(); if (!invalid) save(s) }} data-testid="logging-limits">
      <p className="text-sm text-muted-foreground">The most any project or organization may log. Their own settings stay below these limits; a stored setting above a limit you lower is read as the limit at once. The defaults limit nothing, and every project starts with privacy-friendly settings.</p>
      <fieldset disabled={busy} className="space-y-4">
        <section className="rounded-xl border bg-card p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><Fingerprint className="size-4 text-muted-foreground" />IP addresses</h2>
          <p className="mt-0.5 mb-3 text-xs text-muted-foreground">The most identifying form any project's activity and request log may keep (also caps this server's own events).</p>
          <RadioGroup value={s.maxIp} onValueChange={(v) => setS({ ...s, maxIp: v as ActivityIp })} aria-label="IP addresses at most" className="gap-2 sm:grid-cols-2">
            {IPS.map((o) => (
              <label key={o.id} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[[data-state=checked]]:border-foreground/30 has-[[data-state=checked]]:bg-muted/40">
                <RadioGroupItem value={o.id} className="mt-0.5" data-testid={`limit-ip-${o.id}`} />
                <span className="text-sm"><span className="font-medium">{o.label}</span><span className="block text-xs text-muted-foreground">{o.desc}</span></span>
              </label>
            ))}
          </RadioGroup>
        </section>
        <section className="rounded-xl border bg-card p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><ListChecks className="size-4 text-muted-foreground" />Activity log</h2>
          <div className="mt-3 grid gap-1.5">
            <Label htmlFor="lim-act-days">Keep events for at most</Label>
            <div className="flex items-center gap-2">
              <Input id="lim-act-days" type="number" inputMode="numeric" min={7} max={3650} className="w-28 tabular-nums" value={Number.isFinite(a.maxRetentionDays) ? a.maxRetentionDays : ''}
                onChange={(e) => setA({ maxRetentionDays: e.target.value === '' ? NaN : Math.round(Number(e.target.value)) })} />
              <span className="text-sm text-muted-foreground">days</span>
            </div>
          </div>
          <p className="mt-4 text-sm font-medium">Always recorded</p>
          <p className="text-xs text-muted-foreground">Areas no project or organization may turn off.</p>
          <ul className="mt-2 grid gap-2 sm:grid-cols-2">
            {ALL_CATEGORIES.map((c) => (
              <li key={c}>
                <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-[:disabled]:cursor-default">
                  <Checkbox className="mt-0.5" checked={always.has(c) || a.requiredCategories.includes(c)} disabled={always.has(c)} data-testid={`limit-category-${c}`}
                    onCheckedChange={(v) => setA({ requiredCategories: v ? [...new Set([...a.requiredCategories, c])] : a.requiredCategories.filter((x) => x !== c) })} />
                  <span className="min-w-0 text-sm"><span className="font-medium">{CATEGORY_LABEL[c] ?? c}</span><span className="block text-xs text-muted-foreground">{CATEGORY_HINT[c]}</span></span>
                </label>
              </li>
            ))}
          </ul>
          <div className="mt-3 space-y-2">
            <ToggleRow id="lim-agent-reads" label="Projects may record agents' reads" hint="Lets a project turn on mcp.read events (every MCP read tool call)." checked={a.agentReads} onChange={(v) => setA({ agentReads: v })} />
            <ToggleRow id="lim-exports" label="The activity log may be exported" hint="Exports and archive downloads of project and organization logs. Off: they answer 403 activity_export_disabled; this server's own log still exports." checked={a.exports} onChange={(v) => setA({ exports: v })} />
          </div>
        </section>
        <section className="rounded-xl border bg-card p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold"><Activity className="size-4 text-muted-foreground" />Analytics request log</h2>
          <div className="mt-3 grid gap-1.5">
            <Label htmlFor="lim-an-days">Keep requests for at most</Label>
            <div className="flex items-center gap-2">
              <Input id="lim-an-days" type="number" inputMode="numeric" min={1} max={90} className="w-28 tabular-nums" value={Number.isFinite(n.maxRetentionDays) ? n.maxRetentionDays : ''}
                onChange={(e) => setN({ maxRetentionDays: e.target.value === '' ? NaN : Math.round(Number(e.target.value)) })} />
              <span className="text-sm text-muted-foreground">days</span>
            </div>
            <p className="text-xs text-muted-foreground">Rollups (counts and latency, no personal data) keep their own fixed retention.</p>
          </div>
          <div className="mt-3"><ToggleRow id="lim-params" label="Projects may store GROQ parameter values" hint="Parameter values can hold personal data (an email in a query). Off: only parameter names." checked={n.logParams} onChange={(v) => setN({ logParams: v })} /></div>
        </section>
      </fieldset>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {invalid && <p className="mr-auto text-xs text-destructive" role="alert">{invalid}</p>}
        <UnsavedChangesGuard dirty={dirty} />
        <Button type="button" variant="ghost" disabled={busy || !Object.keys(q.data.stored).length} onClick={() => save(null)}>Reset to defaults</Button>
        <Button type="button" variant="ghost" disabled={!dirty || busy} onClick={() => setS(q.data!.limits)}>Undo</Button>
        <Button type="submit" disabled={!dirty || busy || !!invalid} data-testid="logging-limits-save">Save</Button>
      </div>
    </form>
  )
}

function ToggleRow({ id, label, hint, checked, onChange }: { id: string; label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
      <div className="grid gap-0.5">
        <Label htmlFor={id}>{label}</Label>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} aria-describedby={`${id}-hint`} />
    </div>
  )
}
