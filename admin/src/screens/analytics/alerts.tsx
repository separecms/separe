// WS-A (TES-253): alerts in the Studio: the summary on the overview (firing now, fired / resolved recently) and the
// rule editor in the settings tab (rules, email and webhook channels, test notification).
import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { BellRing, CheckCircle2, Mail, Pencil, Plus, Send, Trash2, Webhook } from 'lucide-react'
import { fmtAlertValue, GROUP_LABEL, METRIC_LABEL, type AlertEmailStatus, type AlertEvent, type AlertMetric, type AlertRule, type AlertSettings, type AlertStatus } from '@/lib/analytics'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { Panel } from './shared'
import { EmptyState } from '@/components/app/common'
import { TimeAgo } from '@/components/app/TimeAgo'
import { ToneBadge, TONE_DOT, type Tone } from '@/components/app/ToneBadge'

const STATE: Record<AlertStatus['state'], { label: string; tone: Tone }> = {
  firing: { label: 'Firing', tone: 'bad' },
  ok: { label: 'OK', tone: 'ok' },
  disabled: { label: 'Off', tone: 'plain' },
  unknown: { label: 'Not checked yet', tone: 'plain' },
}
export function AlertStateBadge({ state }: { state: AlertStatus['state'] }) {
  const s = STATE[state]
  return <ToneBadge tone={s.tone} className="h-5 gap-1 px-1.5 text-[11px] font-medium">{state === 'firing' && <span className={cn('size-1.5 rounded-full', TONE_DOT.bad)} aria-hidden />}{s.label}</ToneBadge>
}

const isEmailLike = (v: string) => /^[^\s<>@",;]+@[^\s<>@",;]+\.[^\s<>@",;]+$/.test(v)

const ruleSummary = (r: Pick<AlertRule, 'metric' | 'threshold' | 'windowMinutes' | 'group' | 'dataset'>) =>
  `${METRIC_LABEL[r.metric]} ≥ ${fmtAlertValue(r.metric, r.threshold)} over ${minutes(r.windowMinutes ?? 5)}${r.group ? ` · ${GROUP_LABEL[r.group] ?? r.group}` : ''}${r.dataset ? ` · ${r.dataset}` : ''}`
const minutes = (m: number) => (m >= 60 && m % 60 === 0 ? `${m / 60} h` : `${m} min`)

/** Overview strip: alerts firing now and the latest events of the range. */
export function AlertsSummary({ firing, recent, instance, rulesPath }: { firing: AlertStatus[]; recent: AlertEvent[]; instance?: boolean; /** The project's alert settings (project pages). */ rulesPath?: string }) {
  return (
    <section aria-label="Alerts" className={cn('rounded-xl border p-3 sm:p-4', firing.length ? 'border-red-500/40 bg-red-500/5' : 'bg-card')}>
      <header className="flex flex-wrap items-center gap-2">
        <BellRing className={cn('size-4', firing.length ? 'text-red-600 dark:text-red-400' : 'text-muted-foreground')} aria-hidden />
        <h2 className="text-sm font-semibold">{firing.length ? `${firing.length} alert${firing.length === 1 ? '' : 's'} firing` : 'No alert is firing'}</h2>
        <div className="flex-1" />
        {rulesPath && <Button variant="ghost" size="xs" asChild><Link to={rulesPath}>Alert rules</Link></Button>}
      </header>
      {!!firing.length && (
        <ul className="mt-3 grid gap-2 md:grid-cols-2">
          {firing.map((a) => (
            <li key={(a.project ?? '') + a.id} className="flex min-w-0 items-start gap-3 rounded-lg border border-red-500/30 bg-background p-3 text-sm">
              <span className="mt-1.5 size-2 shrink-0 animate-pulse rounded-full bg-red-500 motion-reduce:animate-none" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="font-medium break-words">{a.label}{instance && a.projectName && <span className="font-normal text-muted-foreground"> · {a.project ? <Link className="underline-offset-4 hover:underline" to={`/p/${a.project}`}>{a.projectName}</Link> : a.projectName}</span>}</p>
                <p className="text-muted-foreground">Now {fmtAlertValue(a.metric, a.value)} (threshold {fmtAlertValue(a.metric, a.threshold)}, {minutes(a.windowMinutes)}) · since <TimeAgo date={a.since} /></p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {!!recent.length && (
        <ul className="mt-3 divide-y text-sm" aria-label="Recent alerts">
          {recent.slice(0, 5).map((e) => (
            <li key={e.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5">
              <Badge variant="outline" className={cn('h-5 px-1.5 text-[11px]', e.kind === 'fired' ? 'border-red-500/40 text-red-700 dark:text-red-400' : 'border-emerald-500/30 text-emerald-700 dark:text-emerald-400')}>{e.kind === 'fired' ? 'Fired' : 'Resolved'}</Badge>
              <span className="min-w-0 flex-1 truncate">{e.label}{instance && e.projectName && <span className="text-muted-foreground"> · {e.projectName}</span>}</span>
              <span className="text-xs text-muted-foreground tabular-nums">{fmtAlertValue(e.metric, e.value)}</span>
              <TimeAgo date={e.time} className="text-xs text-muted-foreground" />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** Settings: alert rules and channels (edits the form state; saved with the other analytics settings). */
export function AlertRulesPanel({ value, onChange, status, webhooks, datasets, canEdit, emailDelivers, emailStatus, emailSettingsHref, dirty, onTest, testing, everyMs }: {
  value: AlertSettings; onChange: (v: AlertSettings) => void; status: AlertStatus[]; webhooks: { id: string; name: string; enabled: boolean }[]; datasets: string[]
  canEdit: boolean; emailDelivers: boolean; emailStatus?: AlertEmailStatus; emailSettingsHref: string; dirty: boolean; onTest: () => void; testing: boolean; everyMs: number
}) {
  const [editing, setEditing] = useState<{ rule: AlertRule; index: number } | null>(null)
  const [email, setEmail] = useState('')
  const byId = new Map(status.map((x) => [x.id, x]))
  const rules = value.rules
  const setRules = (r: AlertRule[]) => onChange({ ...value, rules: r })
  const addEmail = () => {
    const e = email.trim()
    if (!isEmailLike(e) || value.email.includes(e)) return
    onChange({ ...value, email: [...value.email, e] })
    setEmail('')
  }
  const hasChannels = value.email.length > 0 || value.webhooks.length > 0
  return (
    <Panel title="Alerts" description={`Get an email or a webhook call when the error rate, the p95 latency or the number of server errors crosses a threshold. Rules are checked about every ${Math.round(everyMs / 1000)} s from the per-minute rollups.`}>
      <div className="space-y-5" id="alerts">
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Rules</h3>
            {canEdit && rules.length < 20 && <Button type="button" size="sm" variant="outline" onClick={() => setEditing({ rule: newRule(rules), index: -1 })}><Plus />Add rule</Button>}
          </div>
          {!rules.length ? (
            <EmptyState icon={BellRing} title="No alert rules yet" variant="card" size="compact">{canEdit && 'Add one, for example “5xx responses ≥ 5 in 5 minutes”.'}</EmptyState>
          ) : (
            <ul className="divide-y rounded-lg border" aria-label="Alert rules">
              {rules.map((r, i) => {
                const st = byId.get(r.id)
                return (
                  <li key={r.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                    <Switch checked={r.enabled !== false} disabled={!canEdit} onCheckedChange={(v) => setRules(rules.map((x, j) => (j === i ? { ...x, enabled: v } : x)))} aria-label={`Rule ${r.label || r.id} on`} />
                    <div className="min-w-0 flex-1 basis-48">
                      <div className="flex flex-wrap items-center gap-2"><span className="truncate text-sm font-medium">{r.label || `${METRIC_LABEL[r.metric]} ≥ ${fmtAlertValue(r.metric, r.threshold)}`}</span>{st && <AlertStateBadge state={r.enabled === false ? 'disabled' : st.state} />}</div>
                      <p className="text-xs text-muted-foreground">{ruleSummary(r)} · cooldown {minutes(r.cooldownMinutes ?? 60)}{st?.value != null && st.state !== 'disabled' ? ` · now ${fmtAlertValue(r.metric, st.value)}` : ''}</p>
                    </div>
                    {canEdit && (
                      <div className="flex shrink-0 gap-1">
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Edit rule ${r.label || r.id}`} onClick={() => setEditing({ rule: r, index: i })}><Pencil /></Button>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Delete rule ${r.label || r.id}`} onClick={() => setRules(rules.filter((_, j) => j !== i))}><Trash2 /></Button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <div className="grid gap-5 md:grid-cols-2">
          <div className="space-y-2">
            <h3 className="flex items-center gap-1.5 text-sm font-medium"><Mail className="size-4 text-muted-foreground" />Email</h3>
            {!!value.email.length && (
              <ul className="flex flex-wrap gap-1.5" aria-label="Alert email addresses">
                {value.email.map((e) => (
                  <li key={e}><Badge variant="secondary" className="h-6 max-w-full gap-1 pr-1 font-normal"><span className="truncate">{e}</span>
                    {canEdit && <button type="button" className="rounded-sm px-1 hover:bg-background/60 focus-visible:outline-2 focus-visible:outline-ring" aria-label={`Remove ${e}`} onClick={() => onChange({ ...value, email: value.email.filter((x) => x !== e) })}>✕</button>}
                  </Badge></li>
                ))}
              </ul>
            )}
            {canEdit && value.email.length < 10 && (
              <div className="flex gap-2">
                <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="ops@example.com" className="h-8" aria-label="Add an alert email address"
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addEmail() } }} />
                <Button type="button" size="sm" variant="outline" onClick={addEmail} disabled={!isEmailLike(email.trim())}>Add</Button>
              </div>
            )}
            {/* TES-298: alert emails use the project's email settings; say what happens to them and link there. */}
            {(!emailDelivers || emailStatus?.mode === 'sandbox') && (
              <p className="text-xs text-muted-foreground" data-testid="alert-email-hint">
                {emailStatus ? `${emailStatus.message}.` : 'Alert emails are not delivered: the project has no email provider.'}{' '}
                <Link to={emailSettingsHref} className="font-medium text-foreground underline underline-offset-2">Email settings</Link>
              </p>
            )}
          </div>
          <div className="space-y-2">
            <h3 className="flex items-center gap-1.5 text-sm font-medium"><Webhook className="size-4 text-muted-foreground" />Webhooks</h3>
            {!webhooks.length ? <p className="text-sm text-muted-foreground">No webhooks in this project. Create one under Settings › API › Webhooks; alerts arrive signed like document events (operation <code className="font-mono text-xs">alert.fired</code>).</p> : (
              <ul className="space-y-1.5">
                {webhooks.map((w) => {
                  const on = value.webhooks.includes(w.id)
                  return (
                    <li key={w.id}>
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox checked={on} disabled={!canEdit} onCheckedChange={(v) => onChange({ ...value, webhooks: v ? [...value.webhooks, w.id] : value.webhooks.filter((x) => x !== w.id) })} />
                        <span className="truncate">{w.name}</span>{!w.enabled && <Badge variant="outline" className="h-5 px-1.5 text-[10px] font-normal">disabled</Badge>}
                      </label>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2 border-t pt-4">
            <Button type="button" size="sm" variant="outline" onClick={onTest} disabled={testing || dirty || !hasChannels}><Send />Send a test alert</Button>
            <span className="text-xs text-muted-foreground">{dirty ? 'Save the settings first.' : !hasChannels ? 'Add an email address or a webhook first.' : 'Sends a test to every channel above.'}</span>
          </div>
        )}
      </div>
      <RuleDialog editing={editing} datasets={datasets} taken={rules.map((r) => r.id)} onClose={() => setEditing(null)}
        onSave={(r) => { setRules(editing!.index < 0 ? [...rules, r] : rules.map((x, j) => (j === editing!.index ? r : x))); setEditing(null) }} />
    </Panel>
  )
}

function newRule(rules: AlertRule[]): AlertRule {
  let n = rules.length + 1
  while (rules.some((r) => r.id === `rule-${n}`)) n++
  return { id: `rule-${n}`, metric: 'server_errors', threshold: 5, windowMinutes: 5, cooldownMinutes: 60, enabled: true }
}

const UNIT: Record<AlertMetric, { label: string; help: string; toInput: (v: number) => string; fromInput: (s: string) => number }> = {
  error_rate: { label: '%', help: 'Share of requests answered with 4xx or 5xx.', toInput: (v) => String(Math.round(v * 1000) / 10), fromInput: (s) => Number(s) / 100 },
  p95: { label: 'ms', help: '95% of requests are faster than this.', toInput: (v) => String(v), fromInput: Number },
  server_errors: { label: 'responses', help: 'Number of 5xx responses in the window.', toInput: (v) => String(v), fromInput: Number },
}
const WINDOWS = [1, 5, 15, 30, 60, 180, 360, 1440]
const COOLDOWNS = [0, 15, 60, 180, 360, 1440]

function RuleDialog({ editing, datasets, taken, onClose, onSave }: { editing: { rule: AlertRule; index: number } | null; datasets: string[]; taken: string[]; onClose: () => void; onSave: (r: AlertRule) => void }) {
  const [r, setR] = useState<AlertRule | null>(null)
  const [threshold, setThreshold] = useState('')
  // Kept after closing, so the closing animation still has its content.
  const [isNew, setIsNew] = useState(true)
  const [originalId, setOriginalId] = useState<string | null>(null)
  useEffect(() => { if (editing) { setR(editing.rule); setIsNew(editing.index < 0); setOriginalId(editing.rule.id); setThreshold(UNIT[editing.rule.metric].toInput(editing.rule.threshold)) } }, [editing])
  if (!r) return null
  const unit = UNIT[r.metric]
  const t = unit.fromInput(threshold)
  const tOk = threshold.trim() !== '' && Number.isFinite(t) && (r.metric === 'error_rate' ? t > 0 && t <= 1 : r.metric === 'p95' ? t >= 1 && t <= 600000 : Number.isInteger(t) && t >= 1)
  const idOk = /^[a-z0-9][a-z0-9_-]{0,39}$/.test(r.id) && !taken.filter((x) => isNew || x !== originalId).includes(r.id)
  // The dialog is portaled, but React events still bubble to the settings form: stop them here.
  const submit = (e: FormEvent) => { e.preventDefault(); e.stopPropagation(); if (tOk && idOk) onSave({ ...r, threshold: t, label: r.label?.trim() || undefined }) }
  const metric = (m: AlertMetric) => {
    const d = m === 'error_rate' ? 0.05 : m === 'p95' ? 1000 : 5
    setR({ ...r, metric: m, threshold: d, ...(m === 'server_errors' ? { minRequests: undefined } : {}) })
    setThreshold(UNIT[m].toInput(d))
  }
  return (
    <Dialog open={!!editing} onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <form className="space-y-5" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{isNew ? 'New alert rule' : 'Edit alert rule'}</DialogTitle>
            <DialogDescription>The rule fires when the value over the window is at or above the threshold, and resolves when it drops below.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="ar-metric">Watch</Label>
              <Select value={r.metric} onValueChange={(v) => metric(v as AlertMetric)}>
                <SelectTrigger id="ar-metric" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{(Object.keys(METRIC_LABEL) as AlertMetric[]).map((m) => <SelectItem key={m} value={m}>{METRIC_LABEL[m]}</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{unit.help}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ar-threshold">Threshold ({unit.label})</Label>
              <Input id="ar-threshold" inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} aria-invalid={!tOk} />
              {!tOk && <p className="text-xs text-destructive">{r.metric === 'error_rate' ? 'A percentage above 0 and at most 100.' : r.metric === 'p95' ? '1 to 600000 ms.' : 'A whole number of at least 1.'}</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ar-window">Over the last</Label>
              <Select value={String(r.windowMinutes ?? 5)} onValueChange={(v) => setR({ ...r, windowMinutes: Number(v) })}>
                <SelectTrigger id="ar-window" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{[...new Set([...WINDOWS, r.windowMinutes ?? 5])].sort((a, b) => a - b).map((m) => <SelectItem key={m} value={String(m)}>{minutes(m)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {r.metric !== 'server_errors' && (
              <div className="space-y-1.5">
                <Label htmlFor="ar-min">Ignore windows with fewer than</Label>
                <div className="flex items-center gap-2"><Input id="ar-min" type="number" min={0} value={r.minRequests ?? 20} onChange={(e) => setR({ ...r, minRequests: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /><span className="shrink-0 text-sm text-muted-foreground">requests</span></div>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="ar-cool">Notify again at most every</Label>
              <Select value={String(r.cooldownMinutes ?? 60)} onValueChange={(v) => setR({ ...r, cooldownMinutes: Number(v) })}>
                <SelectTrigger id="ar-cool" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{[...new Set([...COOLDOWNS, r.cooldownMinutes ?? 60])].sort((a, b) => a - b).map((m) => <SelectItem key={m} value={String(m)}>{m === 0 ? 'No cooldown' : minutes(m)}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ar-group">Requests</Label>
              <Select value={r.group ?? '*'} onValueChange={(v) => setR({ ...r, group: v === '*' ? undefined : v })}>
                <SelectTrigger id="ar-group" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="*">All route groups</SelectItem>{Object.entries(GROUP_LABEL).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            {datasets.length > 1 && (
              <div className="space-y-1.5">
                <Label htmlFor="ar-ds">Dataset</Label>
                <Select value={r.dataset ?? '*'} onValueChange={(v) => setR({ ...r, dataset: v === '*' ? undefined : v })}>
                  <SelectTrigger id="ar-ds" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="*">All datasets</SelectItem>{datasets.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="ar-label">Name (optional)</Label>
              <Input id="ar-label" maxLength={120} value={r.label ?? ''} onChange={(e) => setR({ ...r, label: e.target.value })} placeholder={`${METRIC_LABEL[r.metric]} ≥ ${threshold || '…'}${unit.label === '%' ? '%' : ''}`} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ar-id">Id</Label>
              <Input id="ar-id" className="font-mono" value={r.id} onChange={(e) => setR({ ...r, id: e.target.value.toLowerCase() })} aria-invalid={!idOk} />
              {!idOk && <p className="text-xs text-destructive">Unique, a–z, 0–9, _ and -.</p>}
            </div>
          </div>
          <p className="flex items-start gap-2 rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground"><CheckCircle2 className="mt-px size-3.5 shrink-0" />{ruleSummary({ ...r, threshold: tOk ? t : r.threshold })}</p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!tOk || !idOk}>{isNew ? 'Add rule' : 'Done'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
