// The email transport form of the server (Server admin › Email) and of an organization (Organization settings › Email):
// kind, sender, the provider's fields with write-only credentials, Save (it checks the connection first; a failed check
// saves nothing) with its outcome, and Reset. The tests of the transport in use are in the Transport card (TransportTest.tsx). Each screen brings its API call, its texts and the
// frame around the form; a project's Settings › Email has its own settings model (EmailSettings.tsx).
import { useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, CheckCircle2, CircleX, Loader2, RotateCcw, Save } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { KIND_INFO, type CheckStep, type InstanceEmailSettings, type InstanceKind, type SecretState, type VerifyResult } from '@/lib/email'
import { clone } from '@/lib/schema'
import { noAutofill } from '@/lib/autofill'
import { toastError } from '@/lib/toast'
import { useUnsavedChangesGuard } from '@/lib/unsaved-guard'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { SettingRow } from '@/screens/settings/shared'
import { Field, SecretInput } from './fields'
import { CheckSteps, Transcript, checkTitle, verdictOf } from './CheckSteps' // TES-692
export { Transcript } from './CheckSteps'

/** Where to find each provider's credential (the hint under the field). */
export const SECRET_HINT: Partial<Record<InstanceKind, string>> = {
  smtp: 'Gmail and Google Workspace: an app password',
  resend: 'resend.com → API Keys (sending access is enough)',
  postmark: 'The server token, not the account token',
  sendgrid: 'Settings → API Keys (Mail Send access)',
  brevo: 'SMTP & API → API Keys',
}
export interface SmtpPreset { id: string; label: string; host: string; port: number; security: InstanceEmailSettings['smtp']['security'] }
/** Quick fills for common SMTP services (host, port, security); credentials stay empty. */
export const SMTP_PRESETS: SmtpPreset[] = [
  { id: 'gmail', label: 'Gmail / Google Workspace', host: 'smtp.gmail.com', port: 587, security: 'starttls' },
  { id: 'm365', label: 'Microsoft 365', host: 'smtp.office365.com', port: 587, security: 'starttls' },
  { id: 'mailgun', label: 'Mailgun', host: 'smtp.mailgun.org', port: 587, security: 'starttls' },
  { id: 'relay', label: 'Local relay', host: 'localhost', port: 25, security: 'none' },
]

/** What the form needs of the server's or the organization's email view. */
export interface TransportView {
  source: string
  settings: InstanceEmailSettings
  secrets: Record<string, SecretState>
  kinds: { id: InstanceKind; label: string }[]
  verify?: VerifyResult | null
}
export type TransportOutcome<V> = { type: 'saved'; view: V } | { type: 'error'; error: unknown }

export interface TransportFormProps<V extends TransportView> {
  view: V
  readOnly?: boolean
  /** The data-testid prefix ("instance", "org"): <prefix>-email-form, <prefix>-smtp-host, … */
  prefix: string
  /** Kept by the screen: saving remounts the form (a fresh draft from the saved settings) and the result stays visible. */
  outcome: TransportOutcome<V> | null
  setOutcome: (o: TransportOutcome<V> | null) => void
  /** Saves the draft (the server checks the connection first); null when the person cancelled (a step-up dialog). */
  send: (body: Record<string, unknown>) => Promise<V | null | undefined>
  /** After a save: the cache and the toast. */
  onSaved: (view: V) => void
  /** Removes the stored settings (shown while there are some): confirms, calls the API, updates the cache; false when cancelled. */
  reset: { label: string; run: () => Promise<boolean> }
  /** The card around the form: its header gets `actions` (Reset). */
  frame: (actions: ReactNode, form: ReactNode) => ReactNode
  /** Asks before leaving with unsaved changes (TES-674: the server's form). */
  guard?: boolean
  presets: SmtpPreset[]
  text: {
    senderDescription: string; fromName: string; fromAddress: string; replyTo: string; smtpDescription: ReactNode
    /** The SMTP kind's description, when it differs from KIND_INFO. */ smtpKind?: string
    /** The label of "no encryption". */ securityNone: string
  }
  className?: string
}

export function TransportForm<V extends TransportView>({ view, readOnly = false, prefix, outcome, setOutcome, send, onSaved, reset, frame, guard = false, presets, text, className }: TransportFormProps<V>) {
  const [draft, setDraft] = useState<InstanceEmailSettings>(() => clone(view.settings))
  const [secrets, setSecrets] = useState<Record<string, string | null | undefined>>({})
  const [busy, setBusy] = useState<null | 'save' | 'reset'>(null)
  const set = <K extends keyof InstanceEmailSettings>(k: K, val: InstanceEmailSettings[K]) => setDraft((d) => ({ ...d, [k]: val }))
  const sub = <K extends 'smtp' | 'postmark' | 'ses' | 'mailgun'>(k: K, patch: Partial<InstanceEmailSettings[K]>) => setDraft((d) => ({ ...d, [k]: { ...d[k], ...patch } }))
  const secretChanges = Object.fromEntries(Object.entries(secrets).filter(([, x]) => x !== undefined)) as Record<string, string | null>
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(view.settings) || Object.keys(secretChanges).length > 0, [draft, view.settings, secrets]) // eslint-disable-line react-hooks/exhaustive-deps
  useUnsavedChangesGuard(guard && dirty && !readOnly) // TES-674
  const kind = draft.kind
  const sec = (k: string) => ({ name: k, state: view.secrets[k], value: secrets[k], onChange: (x: string | null | undefined) => setSecrets((s) => ({ ...s, [k]: x })), disabled: readOnly })
  const t = (id: string) => `${prefix}-${id}`

  const save = async () => {
    setBusy('save')
    setOutcome(null)
    try {
      const r = await send({ ...draft, ...(Object.keys(secretChanges).length ? { secrets: secretChanges } : {}), verify: true })
      if (!r) return
      onSaved(r)
      setOutcome({ type: 'saved', view: r })
    } catch (e) {
      setOutcome({ type: 'error', error: e })
    } finally { setBusy(null) }
  }
  const doReset = async () => {
    setBusy('reset')
    try { if (await reset.run()) setOutcome(null) } catch (e) { toastError(e) } finally { setBusy(null) }
  }

  const actions = view.source === 'stored' && !readOnly && (
    <Button variant="ghost" size="sm" onClick={doReset} disabled={!!busy} data-testid={t('email-reset')}>{busy === 'reset' ? <Loader2 className="animate-spin" /> : <RotateCcw />}{reset.label}</Button>
  )
  const form = (
    <form className={className} onSubmit={(e) => { e.preventDefault(); void save() }} data-testid={t('email-form')}>
      <SettingRow label="Kind" description={kind === 'smtp' && text.smtpKind ? text.smtpKind : KIND_INFO[kind]?.description}>
        <Select value={kind} onValueChange={(x) => { set('kind', x as InstanceKind); setOutcome(null) }} disabled={readOnly}>
          <SelectTrigger className="w-full sm:w-72" aria-label="Kind" data-testid={t('email-kind')}><SelectValue /></SelectTrigger>
          <SelectContent>
            {view.kinds.map((k) => <SelectItem key={k.id} value={k.id}>{KIND_INFO[k.id]?.label ?? k.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </SettingRow>
      <SettingRow label="Sender" description={text.senderDescription}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="From name"><Input value={draft.fromName ?? ''} onChange={(e) => set('fromName', e.target.value || null)} placeholder={text.fromName} disabled={readOnly} data-testid={t('email-from-name')} /></Field>
          <Field label="From address"><Input type="email" value={draft.fromAddress ?? ''} onChange={(e) => set('fromAddress', e.target.value || null)} placeholder={text.fromAddress} disabled={readOnly} data-testid={t('email-from-address')} /></Field>
          <Field label="Reply-To" className="sm:col-span-2"><Input type="email" value={draft.replyTo ?? ''} onChange={(e) => set('replyTo', e.target.value || null)} placeholder={text.replyTo} disabled={readOnly} /></Field>
        </div>
      </SettingRow>
      {kind === 'smtp' && (
        <SettingRow label="SMTP server" description={text.smtpDescription}>
          <div className="space-y-3">
            {!readOnly && (
              <div className="flex flex-wrap gap-1.5" aria-label="Presets">
                {presets.map((p) => (
                  <Button key={p.id} type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => sub('smtp', { host: p.host, port: p.port, security: p.security })} data-testid={`smtp-preset-${p.id}`}>{p.label}</Button>
                ))}
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem]">
              <Field label="Host"><Input value={draft.smtp.host ?? ''} onChange={(e) => sub('smtp', { host: e.target.value.trim() || null })} placeholder="smtp.example.com" {...noAutofill(false)} disabled={readOnly} data-testid={t('smtp-host')} /></Field>
              <Field label="Port"><Input type="number" inputMode="numeric" min={1} max={65535} value={draft.smtp.port ?? ''} onChange={(e) => sub('smtp', { port: e.target.value ? Number(e.target.value) : null })} placeholder={draft.smtp.security === 'tls' ? '465' : '587'} disabled={readOnly} data-testid={t('smtp-port')} /></Field>
              <Field label="Security">
                <Select value={draft.smtp.security} onValueChange={(x) => sub('smtp', { security: x as InstanceEmailSettings['smtp']['security'] })} disabled={readOnly}>
                  <SelectTrigger className="w-full" aria-label="Security" data-testid={t('smtp-security')}><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="starttls">STARTTLS (587)</SelectItem><SelectItem value="tls">TLS (465)</SelectItem><SelectItem value="none">{text.securityNone}</SelectItem></SelectContent>
                </Select>
              </Field>
              <Field label="Timeout (s)"><Input type="number" inputMode="numeric" min={1} max={120} value={draft.smtp.timeoutSeconds} onChange={(e) => sub('smtp', { timeoutSeconds: Math.max(1, Math.min(120, Number(e.target.value) || 15)) })} disabled={readOnly} /></Field>
              <Field label="Username"><Input value={draft.smtp.username ?? ''} onChange={(e) => sub('smtp', { username: e.target.value || null })} {...noAutofill(false)} placeholder="Optional" disabled={readOnly} data-testid={t('smtp-username')} /></Field>
              <Field label="Login">
                <Select value={draft.smtp.authMethod ?? 'auto'} onValueChange={(x) => sub('smtp', { authMethod: x === 'auto' ? null : x as 'PLAIN' | 'LOGIN' })} disabled={readOnly}>
                  <SelectTrigger className="w-full" aria-label="Login method"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="auto">Automatic</SelectItem><SelectItem value="PLAIN">PLAIN</SelectItem><SelectItem value="LOGIN">LOGIN</SelectItem></SelectContent>
                </Select>
              </Field>
              <div className="sm:col-span-2"><SecretInput label="Password" hint={SECRET_HINT.smtp} {...sec('smtp.password')} /></div>
            </div>
          </div>
        </SettingRow>
      )}
      {kind === 'postmark' && (
        <SettingRow label="Postmark"><div className="grid gap-3 sm:grid-cols-2">
          <SecretInput label="Server token" hint={SECRET_HINT.postmark} {...sec('postmark.serverToken')} />
          <Field label="Message stream"><Input value={draft.postmark.stream} onChange={(e) => sub('postmark', { stream: e.target.value || 'outbound' })} disabled={readOnly} /></Field>
        </div></SettingRow>
      )}
      {kind === 'ses' && (
        <SettingRow label="Amazon SES" description="An IAM user with ses:SendEmail and ses:GetAccount. Verify the sender domain in SES first.">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Region"><Input value={draft.ses.region} onChange={(e) => sub('ses', { region: e.target.value.trim() })} placeholder="eu-central-1" disabled={readOnly} /></Field>
            <Field label="Configuration set"><Input value={draft.ses.configurationSet ?? ''} onChange={(e) => sub('ses', { configurationSet: e.target.value || null })} placeholder="Optional" disabled={readOnly} /></Field>
            <Field label="Access key id"><Input value={draft.ses.accessKeyId ?? ''} onChange={(e) => sub('ses', { accessKeyId: e.target.value.trim() || null })} {...noAutofill(false)} disabled={readOnly} /></Field>
            <SecretInput label="Secret access key" {...sec('ses.secretAccessKey')} />
          </div>
        </SettingRow>
      )}
      {kind === 'mailgun' && (
        <SettingRow label="Mailgun"><div className="grid gap-3 sm:grid-cols-2">
          <Field label="Sending domain"><Input value={draft.mailgun.domain ?? ''} onChange={(e) => sub('mailgun', { domain: e.target.value.trim() || null })} placeholder="mg.example.com" disabled={readOnly} /></Field>
          <Field label="Region">
            <Select value={draft.mailgun.region} onValueChange={(x) => sub('mailgun', { region: x as 'us' | 'eu' })} disabled={readOnly}>
              <SelectTrigger className="w-full" aria-label="Mailgun region"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="us">US (api.mailgun.net)</SelectItem><SelectItem value="eu">EU (api.eu.mailgun.net)</SelectItem></SelectContent>
            </Select>
          </Field>
          <div className="sm:col-span-2"><SecretInput label="API key" {...sec('mailgun.apiKey')} /></div>
        </div></SettingRow>
      )}
      {(kind === 'resend' || kind === 'sendgrid' || kind === 'brevo') && (
        <SettingRow label={KIND_INFO[kind].label}><SecretInput label="API key" hint={SECRET_HINT[kind]} {...sec(`${kind}.apiKey`)} /></SettingRow>
      )}
      {(kind === 'capture' || kind === 'log') && (
        <SettingRow label={KIND_INFO[kind].label}>
          <p className="text-sm text-muted-foreground">{kind === 'capture' ? 'Emails stay on this server: open them in the log below. Invitation and reset links still work when you copy them. Choose SMTP or a provider before people rely on email.' : 'Emails are printed to the server log (with their text, so sign-in links appear there). Nothing is delivered.'}</p>
        </SettingRow>
      )}
      {!readOnly && (
        <div className="space-y-3 py-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <p className="text-xs text-muted-foreground sm:max-w-xl">Saving connects to the mail server or provider first. When that check fails, nothing is saved and the transport in use stays as it is. Then send a test email from the Transport card above.</p>
            <Button type="submit" className="sm:ml-auto" disabled={!!busy || (!dirty && view.source === 'stored')} data-testid={t('email-save')}>{busy === 'save' ? <Loader2 className="animate-spin" /> : <Save />}{dirty || view.source !== 'stored' ? 'Check and save' : 'Saved'}</Button>
          </div>
          {outcome && <OutcomePanel outcome={outcome} prefix={prefix} />}
        </div>
      )}
    </form>
  )
  return <>{frame(actions, form)}</>
}

/**
 * A refused save, a failed connection check or a test email that did not go out. TES-692: with steps (a failed check),
 * where it stopped and each step with its message and next step; otherwise the message and the hint. Then the server's
 * answer, the error code and the raw conversation under Technical details.
 */
export function TransportError({ error: e, prefix, title }: { error: unknown; prefix: string; title?: string }) {
  const d = e instanceof ApiError ? e.details as { stage?: string; response?: string; transcript?: string[]; steps?: CheckStep[] } | undefined : undefined
  const steps = Array.isArray(d?.steps) ? d.steps : []
  if (steps.length) return (
    <Alert variant="destructive" data-testid={`${prefix}-email-result`} data-result="error">
      <CircleX />
      <AlertTitle>{title ?? checkTitle(steps)}</AlertTitle>
      <AlertDescription>
        <CheckSteps steps={steps} prefix={prefix} />
        {d?.response && <p className="mt-1 font-mono text-xs break-all text-muted-foreground">Server: {d.response}</p>}
        {e instanceof ApiError && <p className="mt-1 font-mono text-[11px] text-muted-foreground">{e.code}</p>}
        <Transcript lines={d?.transcript ?? []} prefix={prefix} />
      </AlertDescription>
    </Alert>
  )
  return (
    <Alert variant="destructive" data-testid={`${prefix}-email-result`} data-result="error">
      <CircleX />
      <AlertTitle className="flex flex-wrap items-center gap-2">{title ?? (e as Error).message}{d?.stage && <Badge variant="outline" className="h-5 border-destructive/40 text-[10px] uppercase">{d.stage}</Badge>}</AlertTitle>
      <AlertDescription>
        {title && <p className="text-foreground">{(e as Error).message}</p>}
        {e instanceof ApiError && e.hint && <p className="text-foreground">{e.hint}</p>}
        {d?.response && <p className="mt-1 font-mono text-xs break-all text-muted-foreground">Server: {d.response}</p>}
        {e instanceof ApiError && <p className="mt-1 font-mono text-[11px] text-muted-foreground">{e.code}</p>}
        <Transcript lines={d?.transcript ?? []} prefix={prefix} />
      </AlertDescription>
    </Alert>
  )
}

/** The outcome of a save: the refused check (TransportError), or Saved with what the check found. Also used by a project's Settings › Email. */
export function OutcomePanel<V extends { verify?: VerifyResult | null }>({ outcome, prefix }: { outcome: TransportOutcome<V>; prefix: string }) {
  if (outcome.type === 'error') return <TransportError error={outcome.error} prefix={prefix} />
  const v = outcome.view
  // TES-692: a check that passed with a warning says what is limited (the steps), else its one-line summary.
  const warn = verdictOf(v.verify?.steps) === 'warn'
  return (
    <Alert className={warn ? 'border-amber-500/40 bg-amber-500/5' : 'border-emerald-500/30 bg-emerald-500/5'} data-testid={`${prefix}-email-result`} data-result="saved" data-verdict={warn ? 'warn' : 'ok'}>
      {warn ? <AlertTriangle className="text-amber-600" /> : <CheckCircle2 className="text-emerald-600" />}
      <AlertTitle>{warn ? `Saved. ${checkTitle(v.verify?.steps)}` : 'Saved'}</AlertTitle>
      <AlertDescription>
        {v.verify && (warn ? <CheckSteps steps={v.verify.steps ?? []} prefix={prefix} /> : <p>{v.verify.summary}</p>)}
        <p className="text-muted-foreground">The new transport is in use. Send a test email from the Transport card above to check delivery.</p>
        <Transcript lines={v.verify?.transcript ?? []} prefix={prefix} />
      </AlertDescription>
    </Alert>
  )
}
