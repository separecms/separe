// The form card of the Schema screen: a website form's fields and rules, the endpoint and embed code, and its settings.
// 0.17: the settings (notify, origins, retention, captcha, statuses) are project settings: editable here at any time.
// The fields follow the schema owner: defineForm in code, or "Edit fields" while the schema is edited live.
import { useState } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Blocks, Code2, Inbox, Loader2, Pencil, Plus, Trash2 } from 'lucide-react'
import { useAuth } from '@/lib/auth'
import { useProject } from '@/lib/project'
import { api, ApiError } from '@/lib/api'
import { qk } from '@/lib/queries'
import { formsKey, label, statusesOf, statusTone, type FormDetail, type FormFieldSpec, type FormOptions, type FormStatus, type FormUpdateResult } from '@/lib/forms'
import type { TypeDef } from '@/lib/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { ActionError, EmptyState, ErrorState } from '@/components/app/common'
import { FormBuilderSheet, FormEmbed } from '@/components/forms/FormBuilder'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { ToneBadge } from '@/components/app/ToneBadge'

/** A private document type with form options: it belongs in the Forms section. */
export const isFormTypeDef = (t: TypeDef) => t.type === 'document' && t.visibility === 'private' && !!t.form

const TYPE_LABEL: Record<string, string> = {
  string: 'Short text', text: 'Long text', email: 'Email', phone: 'Phone', url: 'URL', number: 'Number', boolean: 'Checkbox', date: 'Date', select: 'Choice', file: 'File', reference: 'Linked document',
}
const SETTING_LABEL: Record<string, string> = {
  notify: 'Notifications', origins: 'Allowed websites', retentionDays: 'Retention', captcha: 'Captcha', statuses: 'Statuses',
  rateLimit: 'Rate limit', successRedirect: 'After sending', errorRedirect: 'On error',
}
const COLORS = ['blue', 'amber', 'green', 'violet', 'red', 'gray']
const list = (s: string) => s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean)

function rules(f: FormFieldSpec): string[] {
  const out: string[] = []
  if (f.consent) out.push('must be ticked')
  else if (f.required) out.push('required')
  // TES-566: a linked document names its types; with `multiple`, min / max count documents.
  if (f.type === 'reference') out.push(`→ ${(typeof f.to === 'string' ? [f.to] : f.to ?? []).join(' | ')}${f.multiple ? ', several' : ''}`)
  const unit = f.type === 'number' ? '' : f.type === 'reference' ? ' documents' : ' chars'
  if (f.min !== undefined && f.max !== undefined) out.push(`${f.min}–${f.max}${unit}`)
  else if (f.min !== undefined) out.push(`min ${f.min}${unit}`)
  else if (f.max !== undefined) out.push(`max ${f.max}${unit}`)
  if (f.pattern) out.push(`pattern ${f.pattern}`)
  if (f.options?.length) out.push(f.options.join(' · '))
  return out
}

/** The card for one form type. */
/** 0.54: while the forms module is off the type stays in the schema; the card says what that means instead. */
export function FormCard({ type }: { type: TypeDef }) {
  const p = useProject()
  if (p.moduleOn('forms')) return <FormCardOn type={type} />
  return (
    <Alert data-testid="forms-module-off">
      <Blocks />
      <AlertTitle>Forms and submissions is off</AlertTitle>
      <AlertDescription>
        <p>The form type <code className="font-mono">{type.name}</code> stays in the schema and its submissions stay readable in Content. The website's form gets 404 module_disabled, so it accepts no new submissions, and the Submissions screen and form settings are hidden.</p>
        {p.moduleSource('forms') === 'project' && p.can('admin')
          ? <p><Link className="underline underline-offset-2" to={`${p.to('settings', 'plugins')}#modules`}>Turn it on for this project</Link> in Settings › Modules & plugins.</p>
          : <p>An instance admin turns it on in Server admin › Modules & plugins.</p>}
      </AlertDescription>
    </Alert>
  )
}

/** A form with its fields and settings, for the Schema screen's card and the form's settings page. */
export function useFormDetail(type: string, enabled = true) {
  const p = useProject()
  return useQuery({ queryKey: ['form-detail', p.pid, p.ds, type], queryFn: () => api<FormDetail>(`${p.papi.inst}/forms/${type}`, { query: { dataset: p.ds } }), enabled })
}

function FormCardOn({ type }: { type: TypeDef }) {
  const p = useProject()
  const fromCode = p.schemaOwner === 'code'
  const saved = true
  const detail = useFormDetail(type.name)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [fieldsOpen, setFieldsOpen] = useState(false)
  const canWrite = p.can('schema:write')
  const d = detail.data

  return (
    <section aria-labelledby={`form-${type.name}`} className="space-y-5 rounded-xl border bg-card p-4 shadow-xs sm:p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Inbox className="size-4.5" /></div>
        <div className="min-w-0 flex-1 basis-48">
          <h2 id={`form-${type.name}`} className="text-base font-semibold break-words">{type.title || type.name}</h2>
          <p className="text-xs text-muted-foreground">Form <code className="font-mono">{type.name}</code> · private: submissions are only readable by your team</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {type.form?.enabled === false && <ToneBadge tone="warn">Closed</ToneBadge>}
        </div>
      </div>

      {fromCode && (
        <Alert>
          <Code2 />
          <AlertTitle>Fields defined in code</AlertTitle>
          <AlertDescription>
            <p>Change its fields in your site's <code>separe.config.ts</code> (<code>defineForm</code>) and run <code>separe schema deploy</code>. The settings below change here at any time.</p>
          </AlertDescription>
        </Alert>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Fields</h3>
          {!fromCode && canWrite && saved && <Button variant="outline" size="sm" onClick={() => setFieldsOpen(true)}><Pencil />Edit fields</Button>}
        </div>
        {saved && detail.isLoading ? <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10" />)}</div>
          : <FieldList fields={d?.fields} type={type} />}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-medium">Endpoint and embed code</h3>
        {!saved ? <p className="text-sm text-muted-foreground">Save the schema to get the form's address and embed code.</p>
          : detail.isError ? <ErrorState size="compact" error={detail.error} onRetry={() => detail.refetch()} />
          : !d ? <Skeleton className="h-24" />
          : <FormEmbed endpoint={d.endpoint} />}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Settings</h3>
          {canWrite && saved && <Button variant="outline" size="sm" onClick={() => setSettingsOpen(true)} disabled={!d}><Pencil />Edit settings</Button>}
        </div>
        <SettingsList form={{ ...type.form!, ...(d?.settings ?? {}) }} locale={p.defaultLocale} />
      </div>

      <div className="flex flex-wrap gap-2 border-t pt-4">
        <Button asChild variant="outline" size="sm"><Link to={p.to('submissions', type.name)}><Inbox />Open Submissions</Link></Button>
      </div>

      {d && <FormSettingsSheet open={settingsOpen} onOpenChange={setSettingsOpen} detail={d} />}
      {!fromCode && <FormBuilderSheet open={fieldsOpen} onOpenChange={setFieldsOpen} type={type.name} />}
    </section>
  )
}

function FieldList({ fields, type }: { fields?: FormFieldSpec[]; type: TypeDef }) {
  // Before the first save there is no detail: show the working copy's fields.
  const rows: FormFieldSpec[] = fields ?? type.fields.filter((f) => f.readOnly !== true && f.hidden !== true).map((f) => ({ name: f.name, title: f.title, type: (f.type as FormFieldSpec['type']) }))
  if (!rows.length) return <EmptyState variant="card" size="compact" title="No fields yet." />
  return (
    <ul className="divide-y rounded-lg border">
      {rows.map((f) => (
        <li key={f.name} className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-2">
          <div className="min-w-0 flex-1 basis-40">
            <div className="truncate text-sm">{f.title || f.name}</div>
            <code className="font-mono text-xs text-muted-foreground">{f.name}</code>
          </div>
          <Badge variant="outline" className="shrink-0 font-normal">{TYPE_LABEL[f.type] ?? f.type}</Badge>
          {rules(f).length > 0 && <div className="w-full min-w-0 text-xs break-words text-muted-foreground sm:w-auto sm:max-w-[50%]">{rules(f).join(' · ')}</div>}
        </li>
      ))}
    </ul>
  )
}

function SettingsList({ form, locale }: { form: FormOptions; locale: string }) {
  const statuses = statusesOf({ form } as TypeDef)
  const rows: [string, React.ReactNode][] = [
    ['notify', (
      <span key="n" className="block">
        {form.notify?.emails?.length ? form.notify.emails.join(', ') : 'Nobody is emailed'}
        <span className="block text-xs text-muted-foreground">
          {form.notify?.includeData === false ? 'Emails link to the submission without its values' : 'Emails include the submitted values'} · webhook event “submitted” {form.notify?.webhook === false ? 'off' : 'on'}
        </span>
      </span>
    )],
    ['origins', form.origins?.length ? form.origins.join(', ') : 'The project’s allowed origins'],
    ['retentionDays', form.retentionDays ? `Erased after ${form.retentionDays} days` : 'Kept until deleted'],
    ['captcha', form.captcha ? `${form.captcha.provider} (secret in ${form.captcha.secretEnv})` : 'None'],
    ['statuses', <span key="s" className="flex flex-wrap gap-1">{statuses.map((s) => <span key={s.value} className={cn('rounded px-1.5 py-0.5 text-xs', statusTone(s.color).badge)}>{label(s.title, locale, s.value)}</span>)}</span>],
  ]
  return (
    <dl className="divide-y rounded-lg border">
      {rows.map(([k, v]) => (
        <div key={k} className="grid gap-1 px-3 py-2 sm:grid-cols-[10rem_1fr] sm:gap-3">
          <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">{SETTING_LABEL[k]}</dt>
          <dd className="min-w-0 text-sm break-words">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Edit the form's settings (PATCH /v1/projects/:pid/forms/:type, dry run first); they never touch the schema. */
export function FormSettingsSheet({ open, onOpenChange, detail }: { open: boolean; onOpenChange: (o: boolean) => void; detail: FormDetail }) {
  const p = useProject()
  const qc = useQueryClient()
  const f = { ...detail.form, ...detail.settings }
  const [emails, setEmails] = useState((f.notify?.emails ?? []).join(', '))
  const [includeData, setIncludeData] = useState(f.notify?.includeData !== false)
  const [webhook, setWebhook] = useState(f.notify?.webhook !== false)
  const [origins, setOrigins] = useState((f.origins ?? []).join(', '))
  const [retention, setRetention] = useState(f.retentionDays ? String(f.retentionDays) : '')
  const [captcha, setCaptcha] = useState<string>(f.captcha?.provider ?? 'none')
  const [secretEnv, setSecretEnv] = useState(f.captcha?.secretEnv ?? '')
  const [statuses, setStatuses] = useState<FormStatus[]>(() => statusesOf({ form: f } as TypeDef).map((s) => ({ ...s, title: label(s.title, p.defaultLocale, s.value) })))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const namesSecret = !!useAuth().me?.user.isInstanceAdmin // TES-1027: the secret is a variable of the server

  const body = () => {
    const b: Record<string, unknown> = {}
    b.notify = list(emails)
    b.notifyIncludeData = includeData
    b.notifyWebhook = webhook
    b.origins = list(origins)
    b.retentionDays = retention ? Number(retention) : null
    b.captcha = captcha === 'none' ? null : { ...(f.captcha ?? {}), provider: captcha, secretEnv: secretEnv.trim() }
    {
      // Keep the localized titles of statuses whose title was not edited.
      const prev = statusesOf({ form: f } as TypeDef)
      b.statuses = statuses.map((s) => {
        const old = prev.find((x) => x.value === s.value)
        return { ...s, title: old && label(old.title, p.defaultLocale, old.value) === s.title ? old.title : s.title }
      })
    }
    return b
  }
  const save = async () => {
    setBusy(true); setError(null)
    try {
      const path = `${p.papi.inst}/forms/${detail.type}`
      const dry = await api<FormUpdateResult>(path, { method: 'PATCH', body: { ...body(), dataset: p.ds, dryRun: true } })
      if (dry.forceRequired) { setError('These settings would make stored submissions invalid (for example a removed status still in use).'); return }
      await api<FormUpdateResult>(path, { method: 'PATCH', body: { ...body(), dataset: p.ds } })
      await Promise.all([qc.invalidateQueries({ queryKey: qk.schema(p.pid) }), qc.invalidateQueries({ queryKey: formsKey(p.pid, p.ds) }), qc.invalidateQueries({ queryKey: ['form-detail', p.pid, p.ds, detail.type] })])
      toast.success('Form settings saved')
      onOpenChange(false)
    } catch (e) {
      if (e instanceof ApiError) setError(e) // the message, the first problems and the hint (ActionError)
      else toastError(e)
    } finally { setBusy(false) }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        <SheetHeader className="border-b">
          <SheetTitle>Form settings · {detail.title}</SheetTitle>
          <SheetDescription>Who is notified, which websites may post, and how long submissions are kept. Settings are not part of the schema: they never need a deploy.</SheetDescription>
        </SheetHeader>
        <div className="min-w-0 space-y-5 px-4 py-5">
          <div className="space-y-1.5">
            <Label htmlFor="fs-notify">Email notifications</Label>
            <Input id="fs-notify" value={emails} onChange={(e) => setEmails(e.target.value)} placeholder="office@example.com, sales@example.com" />
          </div>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <Label htmlFor="fs-include-data">Include the submission in emails</Label>
              <p id="fs-include-data-help" className="text-xs text-muted-foreground">Off: the email only links to the submission in Submissions, so personal data stays out of mailboxes.</p>
            </div>
            <Switch id="fs-include-data" aria-describedby="fs-include-data-help" checked={includeData} onCheckedChange={setIncludeData} />
          </div>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-0.5">
              <Label htmlFor="fs-webhook">Send the “submitted” webhook event</Label>
              <p id="fs-webhook-help" className="text-xs text-muted-foreground">Webhooks subscribed to “submitted” (Settings › API › Webhooks) get each new submission of this form.</p>
            </div>
            <Switch id="fs-webhook" aria-describedby="fs-webhook-help" checked={webhook} onCheckedChange={setWebhook} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fs-origins">Websites that may post from the browser</Label>
            <Input id="fs-origins" value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder="https://www.example.com" />
            <p className="text-xs text-muted-foreground">Empty: the project's allowed origins. Server-side submissions with a token need no origin.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fs-retention">Erase submissions after (days)</Label>
            <Input id="fs-retention" inputMode="numeric" value={retention} onChange={(e) => setRetention(e.target.value.replace(/\D/g, ''))} placeholder="Keep until deleted" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="fs-captcha">Captcha</Label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Select value={captcha} onValueChange={setCaptcha} disabled={!namesSecret && !f.captcha}>
                <SelectTrigger id="fs-captcha" className="sm:w-44"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  <SelectItem value="turnstile">Turnstile</SelectItem>
                  <SelectItem value="hcaptcha">hCaptcha</SelectItem>
                  <SelectItem value="recaptcha">reCAPTCHA</SelectItem>
                </SelectContent>
              </Select>
              {captcha !== 'none' && <Input aria-label="Environment variable with the captcha secret" disabled={!namesSecret} value={secretEnv} onChange={(e) => setSecretEnv(e.target.value.toUpperCase())} placeholder="TURNSTILE_SECRET" />}
            </div>
            {!namesSecret ? <p className="text-xs text-muted-foreground">{f.captcha ? 'An instance admin changes where the secret is kept.' : 'An instance admin sets up the captcha: its secret is kept on the server.'}</p>
              : captcha !== 'none' && <p className="text-xs text-muted-foreground">The name of the server's environment variable that holds the secret, never the secret itself.</p>}
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Statuses</legend>
            <p className="text-xs text-muted-foreground">New submissions get the first one.</p>
            {statuses.map((s, i) => (
              <div key={i} className="flex min-w-0 flex-wrap items-center gap-2 border-b pb-2 last-of-type:border-0 sm:flex-nowrap sm:border-0 sm:pb-0">
                <Input aria-label={`Status ${i + 1} value`} className="w-24 shrink-0 font-mono text-xs sm:w-28" value={s.value} onChange={(e) => setStatuses((l) => l.map((x, j) => (j === i ? { ...x, value: e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '') } : x)))} />
                <Input aria-label={`Status ${i + 1} title`} className="min-w-0 flex-1 basis-32" value={String(s.title ?? '')} onChange={(e) => setStatuses((l) => l.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
                <Select value={s.color ?? 'gray'} onValueChange={(c) => setStatuses((l) => l.map((x, j) => (j === i ? { ...x, color: c } : x)))}>
                  <SelectTrigger aria-label={`Status ${i + 1} colour`} className="w-28 shrink-0 sm:w-24"><SelectValue /></SelectTrigger>
                  <SelectContent>{COLORS.map((c) => <SelectItem key={c} value={c}><span className={cn('mr-1.5 inline-block size-2 rounded-full', statusTone(c).dot)} />{c}</SelectItem>)}</SelectContent>
                </Select>
                <Button type="button" variant="ghost" size="icon" aria-label={`Remove status ${s.value}`} disabled={statuses.length <= 1} onClick={() => setStatuses((l) => l.filter((_, j) => j !== i))}><Trash2 /></Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={() => setStatuses((l) => [...l, { value: `status${l.length + 1}`, title: 'New status', color: 'gray' }])}><Plus />Add a status</Button>
          </fieldset>
          {!!error && <ActionError title="Not saved" error={error} />}
        </div>
        <SheetFooter className="sticky bottom-0 flex-row justify-end gap-2 border-t bg-background">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={busy}>{busy && <Loader2 className="animate-spin" />}Save settings</Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  )
}

