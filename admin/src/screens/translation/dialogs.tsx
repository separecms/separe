// WS-T (TES-246): translation dialogs: new bulk job (with an estimate) and provider settings (admins: the default
// provider, AI or an agent).
import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Loader2, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { SCOPE_LABEL, trKeys, translationApi, type JobPlan, type Overview, type Scope } from '@/lib/translation'
import { useAgentStatus } from '@/lib/agent'
import { REASON_LABEL } from '@/lib/ai-governance'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { pageColumn } from '@/components/app/layout'
import { toastError } from '@/lib/toast'
import { ErrorState, SectionCard } from '@/components/app/common'
import { LocaleLabel } from '@/components/i18n/LocalePicker'


function useTrApi() {
  const p = useProject()
  return useMemo(() => translationApi(p.papi, p.ds), [p.papi, p.ds])
}

/** A language by its name in the project's settings ("German"), else its code. */
export function useLanguageName() {
  const p = useProject()
  return (id: string) => p.locales.find((l) => l.id === id)?.title || id
}

function LocalePicker({ value, onChange, exclude, single }: { value: string[]; onChange: (v: string[]) => void; exclude?: string; single?: boolean }) {
  const p = useProject()
  const locales = p.locales.filter((l) => l.id !== exclude && p.canWriteLocale(l.id)) // TES-583
  if (single) return (
    <Select value={value[0] ?? ''} onValueChange={(v) => onChange([v])}>
      <SelectTrigger className="w-full" aria-label="Target language"><SelectValue placeholder="Choose a language" /></SelectTrigger>
      <SelectContent>{locales.map((l) => <SelectItem key={l.id} value={l.id}><LocaleLabel locale={l} /></SelectItem>)}</SelectContent>
    </Select>
  )
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Target languages">
      {locales.map((l) => {
        const on = value.includes(l.id)
        return (
          <label key={l.id} className={cn('flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm transition-colors', on ? 'border-primary/50 bg-primary/5' : 'hover:bg-accent')}>
            <Checkbox checked={on} onCheckedChange={(c) => onChange(c ? [...value, l.id] : value.filter((x) => x !== l.id))} />
            <LocaleLabel locale={l} />
          </label>
        )
      })}
    </div>
  )
}

function TypeSelect({ types, value, onChange }: { types: Overview['types']; value: string; onChange: (v: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-full" aria-label="Document type"><SelectValue placeholder="Choose a type" /></SelectTrigger>
      <SelectContent>
        {types.map((t) => (
          <SelectItem key={t.name} value={t.name}>{t.title} <span className="text-xs text-muted-foreground">{t.mode === 'document' ? '· one document per language' : '· localized fields'}</span></SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function ScopeSelect({ value, onChange, id }: { value: Scope; onChange: (v: Scope) => void; id?: string }) {
  return (
    <Select value={value} onValueChange={(v) => onChange(v as Scope)}>
      <SelectTrigger id={id} className="w-full" aria-label="What to translate"><SelectValue /></SelectTrigger>
      <SelectContent>{(Object.keys(SCOPE_LABEL) as Scope[]).map((s) => <SelectItem key={s} value={s}>{SCOPE_LABEL[s]}</SelectItem>)}</SelectContent>
    </Select>
  )
}

// ------------------------------------------------------------------------------------------------ new job

export function NewJobDialog({ open, onOpenChange, overview, onStarted }: { open: boolean; onOpenChange: (o: boolean) => void; overview?: Overview; onStarted: (id: string) => void }) {
  const p = useProject()
  const tr = useTrApi()
  const types = (overview?.types ?? []).filter((t) => p.canWriteType(t.name))
  // 0.37 (TES-374): the project's AI provider ("llm") as this person sees it: their role may not use AI here.
  const status = useAgentStatus(p.papi, p.pid)
  const aiOff = status.data && !status.data.enabled ? (status.data.reason ? REASON_LABEL[status.data.reason] : null) ?? 'AI is not available to you' : null
  const providers = (overview?.settings.providers ?? []).map((x) => (x.name === 'llm' && x.ready && aiOff ? { ...x, ready: false, reason: aiOff } : x))
  const [type, setType] = useState('')
  const [targets, setTargets] = useState<string[]>([])
  const [scope, setScope] = useState<Scope>('missing')
  const [provider, setProvider] = useState('')
  const [plan, setPlan] = useState<JobPlan | null>(null)
  const [busy, setBusy] = useState<'plan' | 'start' | null>(null)
  useEffect(() => {
    if (!open) return
    setType((t) => t || types[0]?.name || '')
    setTargets((t) => (t.length ? t : p.locales.filter((l) => l.id !== p.defaultLocale && p.canWriteLocale(l.id)).map((l) => l.id)))
    setProvider((x) => x || overview?.settings.defaultProvider || 'agent')
    setPlan(null)
  }, [open])
  useEffect(() => setPlan(null), [type, targets.join(), scope, provider])
  const body = { type, targetLocales: targets, scope, provider }
  const valid = !!type && targets.length > 0 && !!provider
  const estimate = async () => {
    setBusy('plan')
    try { setPlan(await tr.plan(body)) } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const start = async () => {
    setBusy('start')
    try {
      const job = await tr.start(body)
      toast.success(provider === 'agent' ? 'Job created: waiting for an agent' : 'Translation job started', { description: `${job.total} document translation(s)` })
      onOpenChange(false)
      onStarted(job.id)
    } catch (e) { toastError(e) } finally { setBusy(null) }
  }
  const prov = providers.find((x) => x.name === provider)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="new-job-dialog">
        <DialogHeader>
          <DialogTitle>Translate documents</DialogTitle>
          <DialogDescription>Results are saved as drafts and wait in the review queue. Nothing is published.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-1.5"><Label>Type</Label><TypeSelect types={types} value={type} onChange={setType} /></div>
          <div className="grid gap-1.5"><Label>Into</Label><LocalePicker value={targets} onChange={setTargets} exclude={p.defaultLocale} /></div>
          <div className="grid gap-1.5"><Label htmlFor="job-scope">What</Label><ScopeSelect id="job-scope" value={scope} onChange={setScope} /></div>
          <div className="grid gap-1.5">
            <Label>Provider</Label>
            <Select value={provider} onValueChange={setProvider}>
              <SelectTrigger className="w-full" aria-label="Provider"><SelectValue /></SelectTrigger>
              <SelectContent>{providers.map((x) => <SelectItem key={x.name} value={x.name} disabled={!x.ready}>{x.title}{!x.ready && <span className="text-xs text-muted-foreground"> · {x.name === 'llm' && x.reason ? x.reason.replace(/^./, (c) => c.toLowerCase()).replace(/ \(.*\)$/, '') : 'not set up'}</span>}</SelectItem>)}</SelectContent>
            </Select>
            {prov && <p className="text-xs text-muted-foreground">{prov.description}</p>}
          </div>
          {plan && (
            <div className="rounded-lg border bg-muted/40 p-3 text-sm" data-testid="job-estimate" aria-live="polite">
              {plan.items === 0 ? <p className="flex items-center gap-2"><CheckCircle2 className="size-4 text-emerald-600" />Nothing to translate: every document already has these translations.</p> : (
                <p><strong>{plan.items}</strong> document translation(s), about <strong>{plan.estimate.characters.toLocaleString()}</strong> characters to translate{plan.estimate.sampled < plan.items ? ' (estimated from a sample)' : ''}.</p>
              )}
              {plan.skipped.length > 0 && <p className="mt-1 text-xs text-muted-foreground">{plan.skipped.length} document translation(s) skipped{plan.skipped.some((s) => s.reason === 'out_of_scope') && ', some because your role limits what you can change'}.</p>}
            </div>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={estimate} disabled={!valid || !!busy}>{busy === 'plan' ? <Loader2 className="animate-spin" /> : null}Estimate</Button>
          <Button onClick={start} disabled={!valid || !!busy || plan?.items === 0}>{busy === 'start' ? <Loader2 className="animate-spin" /> : <Sparkles />}Start</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ------------------------------------------------------------------------------------------------ settings

/** TES-824: the Settings tab of Translations (the last tab, for admins): the default provider and each provider's state. */
export function TranslationSettings() {
  const p = useProject()
  const tr = useTrApi()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: [...trKeys.all(p.pid), 'settings'], queryFn: () => tr.settings() })
  const [provider, setProvider] = useState('')
  const [busy, setBusy] = useState(false)
  const preferred = q.data?.defaultProvider
  useEffect(() => { if (preferred !== undefined) setProvider(preferred) }, [preferred])
  const save = async () => {
    setBusy(true)
    try {
      await tr.saveSettings({ defaultProvider: provider })
      qc.invalidateQueries({ queryKey: trKeys.all(p.pid) })
      toast.success('Default provider saved')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const s = q.data
  return (
    <div className={cn('py-6', pageColumn('narrow'))} data-testid="translation-settings">{/* a form under the tool's tabs: from their left edge */}
    <SectionCard title="Default provider" description="Who translates a job when you do not choose: the server's AI or an agent connected over MCP." className="max-w-2xl">
      {q.isLoading ? <div className="flex justify-center p-6"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
        : q.error ? <ErrorState size="compact" error={q.error} onRetry={() => q.refetch()} />
        : s && (
        <div className="grid gap-5">
          <div className="flex gap-2">
            <Select value={provider} onValueChange={setProvider}>
              <SelectTrigger className="min-w-0 flex-1 sm:max-w-72" aria-label="Default provider"><SelectValue /></SelectTrigger>
              <SelectContent>{s.providers.map((x) => <SelectItem key={x.name} value={x.name}>{x.title}</SelectItem>)}</SelectContent>
            </Select>
            <Button variant="outline" disabled={busy || provider === s.defaultProvider} onClick={save}>{busy && <Loader2 className="animate-spin" />}Save</Button>
          </div>
          <ul className="grid gap-2" aria-label="Providers">
            {s.providers.map((x) => (
              <li key={x.name} className="rounded-md border px-3 py-2 text-sm" data-testid={`translation-provider-${x.name}`}>
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{x.title}</span>
                  <Badge variant={x.ready ? 'secondary' : 'outline'}>{x.ready ? 'Ready' : 'Not ready'}</Badge>
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{x.ready ? x.description : x.reason}</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">An instance admin chooses the model the AI provider uses in Server admin › AI › Use for.</p>
        </div>
      )}
    </SectionCard>
    </div>
  )
}
