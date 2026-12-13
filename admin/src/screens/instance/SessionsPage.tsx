// TES-429: Server admin › Sign-in methods › Sessions (TES-825: a part of that page), for instance admins. How long Studio sign-ins last: the idle timeout of a session without
// "Remember me", the Remember-me lifetime and the absolute maximum. TES-693: and how long "Don't ask again" in the
// "Confirm it's you" dialog lasts (stepUpMinutes, 0 = not offered). A longer one asks for a confirmation itself.
// Agents use get_settings / update_settings (scope instance, section sessions).
import { useEffect, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api'
import { durationWords } from '@/lib/session'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { ActionError, ErrorState } from '@/components/app/common'
import { PageHeader, SectionCard } from '@/components/app/layout'
import { useStepUpRetry } from '@/components/identity/StepUp' // TES-693

type Field = 'idleMinutes' | 'rememberDays' | 'maxDays' | 'stepUpMinutes'
interface SessionSettingsView {
  settings: Record<Field, number>
  source: Record<Field, 'stored' | 'default'>
  defaults: Record<Field, number>
  ranges: Record<Field, { min: number; max: number; unit: string }>
}
type TimeoutField = Exclude<Field, 'stepUpMinutes'>
const FIELDS: { id: TimeoutField; label: string; unit: string; help: (v: number) => string }[] = [
  { id: 'idleMinutes', label: 'Idle timeout', unit: 'minutes', help: (v) => `Without "Remember me", a session ends after ${durationWords(v)} without activity, and when the browser closes.` },
  { id: 'rememberDays', label: 'Remember me', unit: 'days', help: (v) => `With "Remember me", a session lasts ${durationWords(v * 1440)} without activity; each visit starts the period again.` },
  { id: 'maxDays', label: 'Maximum length', unit: 'days', help: (v) => `Every session ends ${durationWords(v * 1440)} after signing in, even when it is in use.` },
]
/** TES-693: besides 0 (off), the shortest "Don't ask again" (the server's STEP_UP_REMEMBER_MIN). */
const STEP_UP_MIN = 5
const KEY = ['instance-sessions'] as const
/** TES-820: the idle timeout is asked in hours when it is whole hours (720 minutes reads as 12 hours), else in minutes. */
type IdleUnit = 'minutes' | 'hours'
type Form = Record<TimeoutField, string> & { idleUnit: IdleUnit; stepUpOn: boolean; stepUpMinutes: string }

const formOf = (v: SessionSettingsView): Form => {
  const hours = v.settings.idleMinutes % 60 === 0
  return {
    ...Object.fromEntries(FIELDS.map((f) => [f.id, String(v.settings[f.id])])) as Record<TimeoutField, string>,
    idleMinutes: String(hours ? v.settings.idleMinutes / 60 : v.settings.idleMinutes), idleUnit: hours ? 'hours' : 'minutes',
    stepUpOn: v.settings.stepUpMinutes > 0, stepUpMinutes: String(v.settings.stepUpMinutes > 0 ? v.settings.stepUpMinutes : v.defaults.stepUpMinutes),
  }
}
/** A field's value as the API counts it (the idle timeout in minutes). */
const valueOf = (f: Form, id: TimeoutField) => (id === 'idleMinutes' && f.idleUnit === 'hours' ? Number(f[id]) * 60 : Number(f[id]))

export function SessionsPanel() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: KEY, queryFn: () => api<SessionSettingsView>('/v1/instance/sessions') })
  const [form, setForm] = useState<Form | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const stepUp = useStepUpRetry() // TES-693: a longer "Don't ask again" asks "Confirm it's you"
  const v = q.data
  useEffect(() => { if (v) setForm(formOf(v)) }, [v])
  const stepUpValue = (f: Form) => (f.stepUpOn ? Number(f.stepUpMinutes) : 0)
  const body = (f: Form, s: SessionSettingsView): Record<string, number> => ({
    ...Object.fromEntries(FIELDS.filter((x) => valueOf(f, x.id) !== s.settings[x.id]).map((x) => [x.id, valueOf(f, x.id)])),
    ...(stepUpValue(f) !== s.settings.stepUpMinutes ? { stepUpMinutes: stepUpValue(f) } : {}),
  })
  const changed = !!v && !!form && Object.keys(body(form, v)).length > 0
  const custom = !!v && (Object.keys(v.source) as Field[]).some((f) => v.source[f] === 'stored')
  const longer = (n: number) => !!v && n > v.settings.stepUpMinutes
  const confirmLonger = { action: 'sessions' as const, title: 'Ask less often?', confirmLabel: 'Save', always: true,
    description: '"Don\'t ask again" lets a signed-in person make sensitive changes without their password for longer, so a person confirms it.' }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!v || !form) return
    setBusy(true); setError(null)
    try {
      const b = body(form, v)
      const r = await stepUp.run(confirmLonger, (proof) => api<SessionSettingsView>('/v1/instance/sessions', { method: 'PATCH', body: { ...b, ...proof } }))
      if (!r) return
      qc.setQueryData(KEY, r)
      toast.success('Session settings saved', { description: 'They apply to every session now, including ones already signed in.' })
    } catch (err) { setError(err) } finally { setBusy(false) }
  }
  const reset = async () => {
    if (!v) return
    setBusy(true); setError(null)
    try {
      const r = await stepUp.run(confirmLonger, (proof) => api<SessionSettingsView>('/v1/instance/sessions', { method: 'DELETE', ...(longer(v.defaults.stepUpMinutes) ? { body: proof } : {}) }))
      if (!r) return
      qc.setQueryData(KEY, r)
      toast.success('Session settings reset to the defaults')
    } catch (err) { setError(err) } finally { setBusy(false) }
  }

  const stepUpN = form ? Number(form.stepUpMinutes) : 0
  const stepUpRange = v?.ranges.stepUpMinutes
  const stepUpValid = !!stepUpRange && Number.isInteger(stepUpN) && stepUpN >= STEP_UP_MIN && stepUpN <= stepUpRange.max
  return (
    <>
      <PageHeader title="Sessions" description="How long people stay signed in to the Studio. API tokens, OAuth grants and agent tokens are not sessions and never time out with inactivity." />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !v || !form ? (
          <div className="space-y-3" aria-busy="true" aria-label="Loading session settings"><Skeleton className="h-40" /><Skeleton className="h-24" /></div>
        ) : (
          <form onSubmit={save} className="space-y-6" data-testid="session-settings">
            <SectionCard title="Timeouts" description="Changes apply at once to every session, including ones already signed in. Someone whose session ends is warned two minutes before and keeps unsaved edits.">
              <div className="space-y-5">
                {FIELDS.map((f) => {
                  const r = v.ranges[f.id]
                  const hours = f.id === 'idleMinutes' && form.idleUnit === 'hours'
                  const n = valueOf(form, f.id)
                  const valid = Number.isInteger(n) && form[f.id].trim() !== '' && n >= r.min && n <= r.max
                  return (
                    <div key={f.id} className="grid gap-2 sm:grid-cols-[minmax(0,14rem)_1fr] sm:gap-6">
                      <div className="space-y-1">
                        <Label htmlFor={`session-${f.id}`} className="flex flex-wrap items-center gap-2">{f.label}
                          {v.source[f.id] === 'default' && <Badge variant="secondary" className="font-normal">Default</Badge>}
                        </Label>
                        <p className="text-xs text-muted-foreground">{valid ? f.help(n) : hours ? `From ${durationWords(r.min)} to ${durationWords(r.max)}: a whole number of hours, or choose minutes.` : `A whole number of ${r.unit} from ${r.min} to ${r.max}.`}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Input id={`session-${f.id}`} type="number" inputMode="numeric" min={hours ? 1 : r.min} max={hours ? Math.floor(r.max / 60) : r.max} step={1} required className="w-32" value={form[f.id]}
                          aria-invalid={!valid || undefined} onChange={(e) => setForm({ ...form, [f.id]: e.target.value })} />
                        {f.id === 'idleMinutes' ? (
                          <Select value={form.idleUnit} onValueChange={(u) => {
                            // Keep the length when the unit changes: 12 hours become 720 minutes and back.
                            const m = valueOf(form, 'idleMinutes')
                            const next = u as IdleUnit
                            setForm({ ...form, idleUnit: next, idleMinutes: Number.isFinite(m) && form.idleMinutes.trim() ? String(next === 'hours' ? Math.max(1, Math.round(m / 60)) : m) : form.idleMinutes })
                          }}>
                            <SelectTrigger className="w-28" aria-label="Unit of the idle timeout" data-testid="session-idle-unit"><SelectValue /></SelectTrigger>
                            <SelectContent><SelectItem value="minutes">minutes</SelectItem><SelectItem value="hours">hours</SelectItem></SelectContent>
                          </Select>
                        ) : <span className="text-sm text-muted-foreground">{f.unit}</span>}
                      </div>
                    </div>
                  )
                })}
              </div>
            </SectionCard>
            {/* TES-693 */}
            <SectionCard title="Confirm it's you" description={'Sensitive changes ask for the password or a two-factor code. "Don\'t ask again" lets a person skip that for a while in the session where they confirmed. Changes to passwords, two-factor authentication, email addresses, sign-in methods, instance admins, instance-wide tokens and the backup secret key always ask.'}>
              <div className="space-y-5" data-testid="session-step-up-settings">
                {/* The same two columns as the fields: the switch sits where the inputs do. */}
                <div className="grid gap-2 sm:grid-cols-[minmax(0,14rem)_1fr] sm:gap-6">
                  <div className="min-w-0 space-y-1">
                    <Label htmlFor="session-stepUpOn" className="flex flex-wrap items-center gap-2">Offer "Don't ask again"
                      {v.source.stepUpMinutes === 'default' && <Badge variant="secondary" className="font-normal">Default</Badge>}
                    </Label>
                    <p className="text-xs text-muted-foreground">{form.stepUpOn ? 'The dialog shows the choice, off until the person ticks it.' : 'Every sensitive change asks. Turning it off ends the ones running now.'}</p>
                  </div>
                  <div><Switch id="session-stepUpOn" checked={form.stepUpOn} onCheckedChange={(on) => setForm({ ...form, stepUpOn: on })} data-testid="session-step-up-on" /></div>
                </div>
                {form.stepUpOn && (
                  <div className="grid gap-2 sm:grid-cols-[minmax(0,14rem)_1fr] sm:gap-6">
                    <div className="space-y-1">
                      <Label htmlFor="session-stepUpMinutes">Don't ask again for</Label>
                      <p className="text-xs text-muted-foreground">{stepUpValid ? `After confirming, the person is not asked again for ${durationWords(stepUpN)}, until they sign out, or until their password or two-factor authentication changes.` : `A whole number of minutes from ${STEP_UP_MIN} to ${stepUpRange?.max}.`}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Input id="session-stepUpMinutes" type="number" inputMode="numeric" min={STEP_UP_MIN} max={stepUpRange?.max} step={1} required className="w-32" value={form.stepUpMinutes}
                        aria-invalid={!stepUpValid || undefined} onChange={(e) => setForm({ ...form, stepUpMinutes: e.target.value })} />
                      <span className="text-sm text-muted-foreground">minutes</span>
                    </div>
                  </div>
                )}
              </div>
            </SectionCard>
            {error ? <ActionError error={error} /> : null}
            {/* The defaults beside the actions that save or restore them, not under the form on their own. */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="max-w-xl text-sm text-muted-foreground">Defaults: {durationWords(v.defaults.idleMinutes)} idle, {durationWords(v.defaults.rememberDays * 1440)} with Remember me, {durationWords(v.defaults.maxDays * 1440)} at most, and "Don't ask again" for {durationWords(v.defaults.stepUpMinutes)}.</p>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                {custom && <Button type="button" variant="ghost" onClick={reset} disabled={busy}><RotateCcw />Reset to defaults</Button>}
                <Button type="submit" disabled={busy || !changed} data-testid="session-settings-save">{busy && <Loader2 className="animate-spin" />}Save</Button>
              </div>
            </div>
          </form>
        )}
      {stepUp.dialog}
    </>
  )
}
