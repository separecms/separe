// WS-N: project email settings: provider and credentials (write-only), sender, the log, the look of emails,
// delivery-event webhooks and the domain check; TES-962: sandbox, debug mode, the hourly limit and the DKIM selector
// under Advanced, with a banner while the sandbox is on. TES-692: the same split as
// Server admin › Email and Organization settings › Email: a Transport card for the transport in use (inherited from the
// organization or the server, or the project's own) with Send test email and, for an own transport, Check connection
// (TransportTest); the form below only edits and saves. A save that changes the project's own transport checks the
// connection first (verify: true): a failed check saves nothing and shows its steps.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, CircleAlert, CircleX, Globe, KeyRound, Loader2, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { fullDate } from '@/lib/time'
import { orgSettingsPath, useOrganizations } from '@/lib/organizations'
import { emailApi, emailKeys, useEmailSettings, PROVIDERS, providerLabel, type DomainCheck, type EmailSettings, type EmailSettingsView, type SecretState } from '@/lib/email'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CopyButton, ErrorState, SectionCard } from '@/components/app/common'
import { SettingRow, KeptFor } from '@/screens/settings/shared'
import { noAutofill } from '@/lib/autofill'
import { toastError } from '@/lib/toast'
import { clone } from '@/lib/schema'
import { Advanced } from '@/components/app/Advanced'
import { SaveBar } from '@/components/app/SaveBar'
import { Field, SecretInput } from './fields'
import { TransportTest } from './TransportTest'
import { TransportStatusCard } from './TransportStatusCard' // TES-823: the Transport card of all three email screens
import { OutcomePanel, type TransportOutcome } from './TransportForm'
import { checkTitle, verdictOf } from './CheckSteps'

export { Field, SecretInput } from './fields'

const EVENT_PROVIDERS = ['resend', 'postmark', 'ses', 'mailgun', 'sendgrid', 'brevo']
/** Providers with something to connect to: a save that changes them checks the connection first. */
const CONNECTS = (p: string) => p !== 'inherit' && p !== 'capture' && p !== 'log'
/** What makes up the project's own transport (a change to these, or to a credential below, is checked before it is saved). */
const TRANSPORT_FIELDS = ['provider', 'from', 'smtp', 'postmark', 'ses', 'mailgun'] as const
const TRANSPORT_SECRETS = ['smtp.pass', 'resend.apiKey', 'postmark.serverToken', 'ses.secretAccessKey', 'mailgun.apiKey', 'sendgrid.apiKey', 'brevo.apiKey']

/** WS-D 0.12: the shared SectionCard; rows inside are divided. */
function Section({ title, description, children, id }: { title: string; description?: ReactNode; children: ReactNode; id?: string }) {
  return <SectionCard id={id} title={title} description={description} bodyClassName="divide-y py-0 [&>*]:py-4">{children}</SectionCard>
}

type Outcome = TransportOutcome<EmailSettingsView>

export function EmailSettingsForm() {
  const p = useProject()
  const q = useEmailSettings(p.pid)
  // Kept here: saving remounts the form (a fresh draft from the saved settings) and the check's result stays visible.
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data) return <div className="space-y-3" aria-busy="true" aria-label="Loading the email settings"><Skeleton className="h-40 rounded-xl" /><Skeleton className="h-72 rounded-xl" /><Skeleton className="h-40 rounded-xl" /></div>
  return <Form view={q.data} key={q.data.updatedAt ?? 'new'} outcome={outcome} setOutcome={setOutcome} />
}

function Form({ view, outcome, setOutcome }: { view: EmailSettingsView; outcome: Outcome | null; setOutcome: (o: Outcome | null) => void }) {
  const p = useProject()
  const qc = useQueryClient()
  const canManage = p.can('email:manage')
  const [draft, setDraft] = useState<EmailSettings>(() => clone(view.settings))
  const [secrets, setSecrets] = useState<Record<string, string | null | undefined>>({})
  const [debugMinutes, setDebugMinutes] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const result = useRef<HTMLDivElement>(null)
  const set = <K extends keyof EmailSettings>(k: K, v: EmailSettings[K]) => setDraft((d) => ({ ...d, [k]: v }))
  const sub = <K extends 'smtp' | 'postmark' | 'ses' | 'mailgun' | 'sendgrid' | 'sandbox' | 'log' | 'branding' | 'domain'>(k: K, patch: Partial<EmailSettings[K]>) => setDraft((d) => ({ ...d, [k]: { ...d[k], ...patch } }))
  const secretChanges = Object.fromEntries(Object.entries(secrets).filter(([, v]) => v !== undefined)) as Record<string, string | null>
  const dirty = useMemo(() => JSON.stringify(stripDebug(draft)) !== JSON.stringify(stripDebug(view.settings)) || Object.keys(secretChanges).length > 0 || debugMinutes !== null, [draft, view.settings, secrets, debugMinutes]) // eslint-disable-line react-hooks/exhaustive-deps
  // TES-692: a change to the project's own transport is checked before it is saved.
  const transportChanged = TRANSPORT_FIELDS.some((k) => JSON.stringify(draft[k]) !== JSON.stringify(view.settings[k])) || Object.keys(secretChanges).some((k) => TRANSPORT_SECRETS.includes(k))
  const checks = transportChanged && CONNECTS(draft.provider)
  const patch = () => {
    const { debug: _d, ...rest } = draft
    // Only what the person changed; a stored name or logo address (TES-959) is removed with null.
    const changed = Object.fromEntries(Object.entries(rest).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(view.settings[k as keyof EmailSettings])))
    const branding = changed.branding ? { branding: { ...draft.branding, name: draft.branding.name ?? null, logoUrl: draft.branding.logoUrl ?? null } } : {}
    return { ...changed, ...branding, ...(Object.keys(secretChanges).length ? { secrets: secretChanges } : {}), ...(debugMinutes !== null ? { debug: { minutes: debugMinutes } } : {}) }
  }
  const save = async () => {
    setSaving(true)
    setOutcome(null)
    try {
      const next = await emailApi(p.pid).save({ ...patch(), ...(checks ? { verify: true } : {}) })
      const { verify, dryRun: _d, ...saved } = next
      qc.setQueryData(emailKeys.settings(p.pid), saved)
      if (verify) setOutcome({ type: 'saved', view: next })
      const warn = verdictOf(verify?.steps) === 'warn'
      toast[warn ? 'warning' : 'success']('Email settings saved', { description: warn ? checkTitle(verify?.steps) : next.ready ? `Sending through ${providerLabel(next.effective.provider)}` : `Not ready: ${[...next.missing, next.problem?.message].filter(Boolean).join(', ')}` })
    } catch (e) {
      // A failed connection check saves nothing: its steps show under the delivery settings.
      if (checks) { setOutcome({ type: 'error', error: e }); requestAnimationFrame(() => result.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })) }
      toastError(e)
    } finally { setSaving(false) }
  }
  const reset = () => { setDraft(clone(view.settings)); setSecrets({}); setDebugMinutes(null); setOutcome(null) }
  const sec = (k: string) => ({ name: k, state: view.secrets[k], value: secrets[k], onChange: (v: string | null | undefined) => setSecrets((s) => ({ ...s, [k]: v })), disabled: !canManage })
  const ro = !canManage
  const prov = draft.provider
  const inheritsLabel = view.inherits?.label ?? `Server default (${providerLabel(view.instance.transport)})`

  return (
    <div className="space-y-5 pb-20" data-testid="email-settings">
      {view.settings.sandbox.enabled && (
        <Alert variant="warn" data-testid="email-sandbox-banner">
          <AlertTriangle />
          <AlertTitle>The sandbox is on</AlertTitle>
          <AlertDescription className="break-words">Every email of this project goes to {view.settings.sandbox.to.join(', ')}, not to its recipients. Turn it off under Advanced.</AlertDescription>
        </Alert>
      )}
      <TransportCard view={view} canTest={canManage} />
      {!canManage && <Alert><ShieldCheck /><AlertTitle>Read-only</AlertTitle><AlertDescription>Changing email settings needs the email:manage permission (owners and admins have it).</AlertDescription></Alert>}

      <Section title="Delivery" description="How this project's emails leave the server. Credentials are encrypted and never shown again." id="email-delivery">
        <SettingRow label="Provider" description={prov === 'inherit' ? 'The project sends through the transport it inherits, shown in the Transport card. Choose a provider to send through an account of the project\'s own.' : PROVIDERS.find((x) => x.id === prov)?.description}>
          <Select value={prov} onValueChange={(v) => { set('provider', v as EmailSettings['provider']); setOutcome(null) }} disabled={ro}>
            <SelectTrigger className="w-full sm:w-72" aria-label="Provider" data-testid="email-provider"><SelectValue /></SelectTrigger>
            <SelectContent>{PROVIDERS.map((x) => <SelectItem key={x.id} value={x.id}>{x.label}</SelectItem>)}</SelectContent>
          </Select>
          {prov === 'inherit' && view.settings.provider !== 'inherit' && <p className="mt-2 text-sm text-muted-foreground" data-testid="email-inherit-pending">After saving, the project sends through {inheritsLabel}.</p>}
        </SettingRow>
        <SettingRow label="Sender" description={prov === 'inherit' ? 'Optional: a From and Reply-To of the project\'s own, sent through the inherited transport. Empty: the inherited sender.' : 'From and Reply-To. API providers only send from domains you verified with them.'}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="From"><Input value={draft.from ?? ''} onChange={(e) => set('from', e.target.value || null)} placeholder={view.inherits?.from ?? view.instance.from} disabled={ro} data-testid="email-from" /></Field>
            <Field label="Reply-To"><Input value={draft.replyTo ?? ''} onChange={(e) => set('replyTo', e.target.value || null)} placeholder="Optional" disabled={ro} /></Field>
          </div>
        </SettingRow>
        {prov === 'smtp' && (
          <SettingRow label="SMTP server" description={<>For Mailpit: host <code className="text-xs">localhost</code>, port <code className="text-xs">1025</code>, no user. Port 587 uses STARTTLS, 465 TLS from the start.</>}>
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem]">
              <Field label="Host"><Input value={draft.smtp.host ?? ''} onChange={(e) => sub('smtp', { host: e.target.value || null })} placeholder="smtp.example.com" disabled={ro} data-testid="smtp-host" /></Field>
              <Field label="Port"><Input type="number" min={1} max={65535} value={draft.smtp.port ?? ''} onChange={(e) => sub('smtp', { port: e.target.value ? Number(e.target.value) : null })} placeholder={draft.smtp.secure ? '465' : '587'} disabled={ro} data-testid="smtp-port" /></Field>
              <Field label="User"><Input value={draft.smtp.user ?? ''} onChange={(e) => sub('smtp', { user: e.target.value || null })} {...noAutofill(false)} placeholder="Optional" disabled={ro} data-testid="smtp-user" /></Field>
              <div className="sm:col-span-2"><SecretInput label="Password" {...sec('smtp.pass')} /></div>
              <Field label="Encryption">
                <Select value={draft.smtp.secure ? 'tls' : draft.smtp.requireTls === false ? 'none' : 'starttls'} onValueChange={(v) => sub('smtp', { secure: v === 'tls', requireTls: v === 'none' ? false : null })} disabled={ro}>
                  <SelectTrigger className="w-full" aria-label="Encryption" data-testid="smtp-encryption"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="starttls">STARTTLS (587)</SelectItem><SelectItem value="tls">TLS (465)</SelectItem><SelectItem value="none">None (local relay)</SelectItem></SelectContent>
                </Select>
              </Field>
              <Field label="Auth">
                <Select value={draft.smtp.authMethod ?? 'auto'} onValueChange={(v) => sub('smtp', { authMethod: v === 'auto' ? null : v as 'PLAIN' | 'LOGIN' })} disabled={ro}>
                  <SelectTrigger className="w-full" aria-label="Auth method"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="auto">Automatic</SelectItem><SelectItem value="PLAIN">PLAIN</SelectItem><SelectItem value="LOGIN">LOGIN</SelectItem></SelectContent>
                </Select>
              </Field>
            </div>
          </SettingRow>
        )}
        {prov === 'resend' && <SettingRow label="Resend"><SecretInput label="API key" hint="resend.com → API Keys (sending access is enough)" {...sec('resend.apiKey')} /></SettingRow>}
        {prov === 'postmark' && (
          <SettingRow label="Postmark"><div className="grid gap-3 sm:grid-cols-2">
            <SecretInput label="Server token" hint="The server token, not the account token" {...sec('postmark.serverToken')} />
            <Field label="Message stream"><Input value={draft.postmark.stream} onChange={(e) => sub('postmark', { stream: e.target.value || 'outbound' })} disabled={ro} /></Field>
          </div></SettingRow>
        )}
        {prov === 'ses' && (
          <SettingRow label="Amazon SES" description="An IAM user with ses:SendEmail and ses:GetAccount. Verify the sender domain in SES first.">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Region"><Input value={draft.ses.region} onChange={(e) => sub('ses', { region: e.target.value })} placeholder="eu-central-1" disabled={ro} /></Field>
              <Field label="Configuration set"><Input value={draft.ses.configurationSet ?? ''} onChange={(e) => sub('ses', { configurationSet: e.target.value || null })} placeholder="Optional (needed for events)" disabled={ro} /></Field>
              <Field label="Access key id"><Input value={draft.ses.accessKeyId ?? ''} onChange={(e) => sub('ses', { accessKeyId: e.target.value || null })} {...noAutofill(false)} disabled={ro} /></Field>
              <SecretInput label="Secret access key" {...sec('ses.secretAccessKey')} />
              <Field label="SNS topic ARN"><Input value={draft.ses.topicArn ?? ''} onChange={(e) => sub('ses', { topicArn: e.target.value || null })} placeholder="arn:aws:sns:…:separe-email-events (recommended for events)" {...noAutofill(false)} disabled={ro} /></Field>
            </div>
          </SettingRow>
        )}
        {prov === 'mailgun' && (
          <SettingRow label="Mailgun"><div className="grid gap-3 sm:grid-cols-2">
            <Field label="Sending domain"><Input value={draft.mailgun.domain ?? ''} onChange={(e) => sub('mailgun', { domain: e.target.value || null })} placeholder="mg.example.com" disabled={ro} /></Field>
            <Field label="Region">
              <Select value={draft.mailgun.region} onValueChange={(v) => sub('mailgun', { region: v as 'us' | 'eu' })} disabled={ro}>
                <SelectTrigger className="w-full" aria-label="Mailgun region"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="us">US (api.mailgun.net)</SelectItem><SelectItem value="eu">EU (api.eu.mailgun.net)</SelectItem></SelectContent>
              </Select>
            </Field>
            <div className="sm:col-span-2"><SecretInput label="API key" {...sec('mailgun.apiKey')} /></div>
          </div></SettingRow>
        )}
        {prov === 'sendgrid' && <SettingRow label="SendGrid"><SecretInput label="API key" hint="Settings → API Keys (Mail Send access)" {...sec('sendgrid.apiKey')} /></SettingRow>}
        {prov === 'brevo' && <SettingRow label="Brevo"><SecretInput label="API key" hint="SMTP & API → API Keys" {...sec('brevo.apiKey')} /></SettingRow>}
        {(prov === 'capture' || prov === 'log') && <div className="text-sm text-muted-foreground">{prov === 'capture' ? 'Emails are kept in the log with their bodies and shown in the Log tab. Nothing is delivered.' : 'Only the envelope (recipients count, subject, source) goes to the server log; the text is never printed, because form notifications contain personal data.'}</div>}
        {(checks || outcome) && (
          <div ref={result} className="space-y-3">
            {checks && <p className="text-xs text-muted-foreground" data-testid="email-save-checks">Saving connects to the mail server or provider first. When that check fails, nothing is saved. Then send a test email from the Transport card.</p>}
            {outcome && <OutcomePanel outcome={outcome} prefix="project" />}
          </div>
        )}
      </Section>

      <Section title="Log" description="The log keeps every email's envelope and status. Bodies may contain personal data: keep them only as long as you need." id="email-log-settings">
        <div className="flex items-center justify-between gap-4">
          <span className="text-sm"><span className="block">Keep message bodies</span><span className="block text-xs text-muted-foreground">Needed to preview and resend. The dev inbox always keeps them; account emails never.</span></span>
          <Switch checked={draft.log.storeBodies} onCheckedChange={(v) => sub('log', { storeBodies: v })} disabled={ro} aria-label="Keep message bodies" />
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-sm"><span className="block">Mask recipients</span><span className="block text-xs text-muted-foreground">Store j***@example.com once an email is sent.</span></span>
          <Switch checked={draft.log.maskRecipients} onCheckedChange={(v) => sub('log', { maskRecipients: v })} disabled={ro} aria-label="Mask recipients" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <KeptFor label="The log is kept for" kept={`${draft.log.retentionDays} days`} to={p.to('settings', 'retention')} />
          <Field label="Keep bodies (days)"><Input type="number" min={1} max={90} value={draft.log.bodyDays} onChange={(e) => sub('log', { bodyDays: Number(e.target.value) })} disabled={ro || !draft.log.storeBodies} /></Field>
        </div>
      </Section>

      <Section title="Look of emails" description={<>The name and logo in emails are the project's Brand, in <Link to={p.to('settings', 'general')} className="underline underline-offset-4 hover:text-foreground">Settings › General</Link>.</>} id="email-branding">
        {(['name', 'logoUrl'] as const).map((k) => draft.branding[k] && (
          <div key={k} className="flex items-center justify-between gap-4" data-testid={`email-stored-${k}`}>
            <span className="min-w-0 text-sm">
              <span className="block">{k === 'name' ? 'Name' : 'Logo address'}: <span className="font-medium break-all">{draft.branding[k]}</span></span>
              <span className="block text-xs text-muted-foreground">Set in an earlier version. Emails use it instead of the Brand until you remove it.</span>
            </span>
            <Button variant="outline" size="sm" onClick={() => sub('branding', { [k]: undefined })} disabled={ro} aria-label={k === 'name' ? 'Remove the name of emails' : 'Remove the logo address of emails'}>Remove</Button>
          </div>
        ))}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Accent colour">
            <div className="flex gap-2">
              <input type="color" aria-label="Pick the accent colour" value={draft.branding.accentColor ?? '#2b3fd8'} onChange={(e) => sub('branding', { accentColor: e.target.value })} disabled={ro} className="h-9 w-12 shrink-0 cursor-pointer rounded-md border bg-transparent p-1 disabled:cursor-not-allowed" />
              <Input value={draft.branding.accentColor ?? ''} onChange={(e) => sub('branding', { accentColor: e.target.value || null })} placeholder="#2B3FD8" disabled={ro} />
            </div>
          </Field>
          <Field label="Footer line"><Input value={draft.branding.footer ?? ''} onChange={(e) => sub('branding', { footer: e.target.value || null })} placeholder="Acme s.r.o., Main Street 1" disabled={ro} /></Field>
        </div>
      </Section>

      {prov !== 'inherit' && <EventsCard view={view} events={view.events} provider={prov} sec={sec} draft={draft} setSendgridKey={(v) => sub('sendgrid', { webhookPublicKey: v })} ro={ro} />}
      <DomainCard view={view} selector={draft.domain.dkimSelector} />

      <Advanced card testId="email-advanced" hint="Sandbox, debug mode, the hourly limit and the DKIM selector" inUse={usesAdvanced(view.settings)}>
        <div className="-my-6 divide-y">
          <SettingRow label="Sandbox" description="Send every email to test addresses instead of the real recipients, for example on a staging site. The email names the intended recipients.">
            <div className="space-y-3" id="email-sandbox">
              <div className="flex items-center justify-between gap-4">
                <span className="text-sm">Redirect all emails</span>
                <Switch checked={draft.sandbox.enabled} onCheckedChange={(v) => sub('sandbox', { enabled: v })} disabled={ro} aria-label="Sandbox" data-testid="email-sandbox-switch" />
              </div>
              <Field label="Test addresses (comma-separated, up to 10)"><Input value={draft.sandbox.to.join(', ')} onChange={(e) => sub('sandbox', { to: e.target.value.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean) })} placeholder="qa@example.com" disabled={ro} /></Field>
            </div>
          </SettingRow>
          <SettingRow label="Debug" description="Record the SMTP or API conversation of every email (credentials and message text are left out). Test emails always record it.">
            <div className="flex flex-wrap items-center justify-between gap-3" id="email-debug">
              <span className="text-sm">{view.settings.debug.active && debugMinutes === null ? <>On until {fullDate(view.settings.debug.until)}</> : debugMinutes ? `On for ${debugMinutes >= 60 ? `${debugMinutes / 60} h` : `${debugMinutes} min`} after saving` : 'Not recording'}</span>
              <Select value={debugMinutes === null ? 'keep' : String(debugMinutes)} onValueChange={(v) => setDebugMinutes(v === 'keep' ? null : Number(v))} disabled={ro}>
                <SelectTrigger className="w-48" aria-label="Debug mode"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="keep">{view.settings.debug.active ? 'Keep as is' : 'Off'}</SelectItem>
                  <SelectItem value="15">On for 15 minutes</SelectItem><SelectItem value="60">On for 1 hour</SelectItem><SelectItem value="1440">On for 24 hours</SelectItem>
                  {view.settings.debug.active && <SelectItem value="0">Turn off</SelectItem>}
                </SelectContent>
              </Select>
            </div>
          </SettingRow>
          <SettingRow label="At most per hour" htmlFor="email-rate-limit" description="More emails than this wait in the queue. Nothing is dropped.">
            <Input id="email-rate-limit" type="number" min={1} max={100000} value={draft.rateLimitPerHour} onChange={(e) => set('rateLimitPerHour', Number(e.target.value))} disabled={ro} className="w-40" />
          </SettingRow>
          <SettingRow label="DKIM selector" htmlFor="email-dkim-selector" description="The domain check finds it by itself for most providers. Enter it when the check does not see your DKIM record.">
            <Input id="email-dkim-selector" value={draft.domain.dkimSelector ?? ''} onChange={(e) => sub('domain', { dkimSelector: e.target.value || null })} placeholder="Automatic" disabled={ro} className="w-60" />
          </SettingRow>
        </div>
      </Advanced>

      {canManage && dirty && <SaveBar dirty saving={saving} onSave={save} onReset={reset} label={checks ? 'Check and save' : undefined} resetLabel="Discard" testId="email-save-bar" saveTestId="email-save" className="-mx-4 px-4 sm:mx-0 sm:rounded-xl sm:border" />}
    </div>
  )
}
/** A value under Advanced that differs from the default: the section starts open, so nothing in force is hidden. */
const usesAdvanced = (s: EmailSettings) => s.sandbox.enabled || s.sandbox.to.length > 0 || !!s.debug.active || s.rateLimitPerHour !== 500 || !!s.domain.dkimSelector
const stripDebug = (s: EmailSettings) => ({ ...s, debug: null })

/**
 * TES-692: the transport in use, like the Transport card of Server admin › Email and Organization settings › Email: the
 * project's own provider, or what it inherits (its organization's transport, else the server's) with a link to where
 * that is configured; the sender; what is wrong with it; then Send test email and, for an own transport, Check connection.
 */
function TransportCard({ view: v, canTest }: { view: EmailSettingsView; canTest: boolean }) {
  const p = useProject()
  const qc = useQueryClient()
  const isInstanceAdmin = !!useAuth().me?.user.isInstanceAdmin
  const orgs = useOrganizations()
  const e = v.effective
  const own = v.settings.provider !== 'inherit'
  const i = v.inherits ?? { level: 'server' as const, organization: null, label: `Server default (${providerLabel(v.instance.transport)})`, from: v.instance.from, delivers: v.instance.delivers, problem: null }
  const orgAdmin = !!i.organization && (isInstanceAdmin || orgs.orgs.find((o) => o.id === i.organization!.id)?.role === 'administrator')
  const failing = v.status?.mode === 'failing'
  // TES-823: each fact once. The description says whose transport it is; the status row appears only when it adds
  // something (a problem, mail kept on the server, or how the last email went).
  const status = v.status
  const statusText = !v.ready ? null
    : failing || !e.delivers ? status?.message ?? `${providerLabel(e.provider)}: emails are not delivered. Good for development; choose a provider before going live.`
    : status?.mode === 'delivers' ? lastNote(status.message)
    : null
  return (
    <TransportStatusCard id="email-transport" testId="email-status" dataAttrs={{ 'data-level': e.level ?? (own ? 'project' : i.level) }}
      description={own ? 'The project sends through its own provider.' : `The project inherits ${i.level === 'organization' ? 'its organization\'s transport' : 'the server\'s transport'}.`}
      inUse={own ? providerLabel(e.provider) : i.label} inUseTestId={own ? undefined : 'email-inherits'} delivers={e.delivers}
      configuredAt={!own && (i.level === 'organization' ? orgAdmin : isInstanceAdmin)
        ? i.level === 'organization'
          ? { to: orgSettingsPath(i.organization!.id, 'email'), label: 'Configure it in Organization settings › Email', testId: 'email-server-default', level: i.level }
          : { to: '/instance/email', label: 'Configure it in Server admin › Email', testId: 'email-server-default', level: i.level }
        : null}
      from={e.from} fromNote={!own && v.settings.from ? <span className="text-muted-foreground"> (the project's own)</span> : null} replyTo={e.replyTo}
      rows={[
        !!statusText && { label: 'Status', testId: 'email-status-text', className: 'flex min-w-0 items-start gap-1.5', value: <>
          {failing ? <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
            : !e.delivers ? <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
            : <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />}
          <span className="min-w-0 break-words">{statusText}</span></> },
      ]}
      problem={!v.ready ? { title: 'Emails cannot be sent with these settings', message: v.problem?.message ?? `Missing: ${v.missing.join(', ')}`, hint: v.problem?.hint, testId: 'email-problem' } : null}
      footnote={v.ready && failing && status?.hint && <p className="mt-3 text-xs text-muted-foreground" data-testid="email-problem">{status.hint}{status.failed24h > 1 ? ` ${status.failed24h} failures in the last 24 hours.` : ''}</p>}>
      {canTest && (
        <TransportTest prefix="project" send={(to) => emailApi(p.pid).test(to)}
          check={own ? () => emailApi(p.pid).check() : undefined}
          onDone={() => void qc.invalidateQueries({ queryKey: emailKeys.all(p.pid) })}
          note={own
            ? (e.delivers ? 'Both act on the project\'s saved provider, shown above; unsaved changes below are not used. Nothing is saved.' : `${providerLabel(e.provider)} delivers nothing: a test email is kept on this server. Choose a provider below to send for real.`)
            : `The test email goes out through ${i.label}, the transport this project inherits. Nothing is saved.`} />
      )}
    </TransportStatusCard>
  )
}

/** "Sending through X from Y; the last email was delivered" → "The last email was delivered" (the rest is on the card). */
const lastNote = (message: string) => {
  const rest = message.split('; ').slice(1).join('; ')
  return rest ? rest.charAt(0).toUpperCase() + rest.slice(1) + '.' : null
}

function EventsCard({ view, events, provider, sec, draft, setSendgridKey, ro }: { view: EmailSettingsView; events: NonNullable<EmailSettingsView['events']>; provider: string; sec: (k: string) => { name: string; state?: SecretState; value: string | null | undefined; onChange: (v: string | null | undefined) => void; disabled: boolean }; draft: EmailSettings; setSendgridKey: (v: string | null) => void; ro: boolean }) {
  const p = useProject()
  const qc = useQueryClient()
  const [token, setToken] = useState<{ token: string; urls: Record<string, string> } | null>(null)
  const [busy, setBusy] = useState(false)
  const active = EVENT_PROVIDERS.includes(provider) ? provider : null
  const rotate = async () => {
    setBusy(true)
    try { setToken(await emailApi(p.pid).rotateToken()); qc.invalidateQueries({ queryKey: emailKeys.settings(p.pid) }) } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const auth = active ? events.auth[active] : null
  return (
    <Section title="Delivery events" description="Let the provider tell Separe what happened: delivered, bounced, marked as spam. Bounces and complaints add the address to the suppression list." id="email-events">
      {!active ? <div className="text-sm text-muted-foreground">Delivery events come from Resend, Postmark, Amazon SES, Mailgun, SendGrid and Brevo. With {providerLabel(provider)} there are none.</div> : (
        <>
          <div className="space-y-1.5 text-sm">
            <span className="text-muted-foreground">Webhook URL for {providerLabel(active)}</span>
            <div className="flex min-w-0 gap-2"><code className="min-w-0 flex-1 truncate rounded-md border bg-muted/40 px-2 py-1.5 font-mono text-xs" title={events.urls[active]}>{events.urls[active]}{auth?.includes('token') ? '?token=…' : ''}</code><CopyButton text={events.urls[active]} /></div>
          </div>
          {active === 'resend' && <div><SecretInput label="Signing secret (whsec_…)" hint="Resend → Webhooks → your endpoint → Signing secret" {...sec('resend.webhookSecret')} /></div>}
          {active === 'mailgun' && <div><SecretInput label="Webhook signing key" hint="Mailgun → Sending → Webhooks → HTTP webhook signing key" {...sec('mailgun.webhookSigningKey')} /></div>}
          {active === 'sendgrid' && <div><Field label="Verification key (public)" hint="Mail Settings → Event Webhook → Signed Event Webhook → Verification Key"><Textarea rows={3} value={draft.sendgrid.webhookPublicKey ?? ''} onChange={(e) => setSendgridKey(e.target.value || null)} disabled={ro} className="font-mono text-xs" /></Field></div>}
          {auth?.includes('token') && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm"><span className="block">Events token {events.tokenSet ? <Badge variant="secondary" className="ml-1">set</Badge> : <Badge variant="outline" className="ml-1">not set</Badge>}</span><span className="block text-xs text-muted-foreground">{providerLabel(active)} {active === 'ses' ? 'signs with SNS, and the URL also carries this token' : 'does not sign webhooks; the URL carries this token instead'}. It is shown once.</span></span>
              <Button variant="outline" size="sm" onClick={rotate} disabled={ro || busy}>{busy ? <Loader2 className="animate-spin" /> : <KeyRound />}{events.tokenSet ? 'New token' : 'Create token'}</Button>
            </div>
          )}
        </>
      )}
      <Dialog open={!!token} onOpenChange={(o) => { if (!o) setToken(null) }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Events token</DialogTitle><DialogDescription>Copy the URL into the provider's webhook settings now. The token is not shown again; a new token replaces this one.</DialogDescription></DialogHeader>
          {token && active && (
            <div className="space-y-2">
              <code className="block rounded-md border bg-muted/40 p-2 font-mono text-xs break-all">{token.urls[active]}</code>
              <CopyButton text={token.urls[active]} label="Copy URL" />
            </div>
          )}
          <DialogFooter><Button onClick={() => setToken(null)}>Done</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  )
}

const MARK = { pass: <CheckCircle2 className="size-4 shrink-0 text-emerald-600" />, warn: <AlertTriangle className="size-4 shrink-0 text-amber-600" />, fail: <CircleX className="size-4 shrink-0 text-destructive" /> }
function DomainCard({ view, selector }: { view: EmailSettingsView; selector: string | null }) {
  const p = useProject()
  const fromDomain = /@([^>\s]+)>?\s*$/.exec(view.effective.from)?.[1] ?? ''
  const [domain, setDomain] = useState('')
  const [busy, setBusy] = useState(false)
  const [r, setR] = useState<DomainCheck | null>(null)
  useEffect(() => setR(null), [view.effective.from])
  const check = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try { setR(await emailApi(p.pid).domainCheck(domain.trim() || undefined, selector ?? undefined)) } catch (err) { toastError(err) } finally { setBusy(false) }
  }
  return (
    <Section title="Domain check" description="Receivers trust mail whose domain publishes SPF, DKIM and DMARC records. Gmail and Yahoo require them." id="email-domain">
      <form onSubmit={check} className="flex flex-wrap items-end gap-2">
        <Field label="Domain" className="flex-1 basis-48"><Input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder={fromDomain || 'example.com'} /></Field>
        <Button type="submit" variant="outline" disabled={busy || (!domain.trim() && !fromDomain)} data-testid="email-domain-check">{busy ? <Loader2 className="animate-spin" /> : <Globe />}Check</Button>
      </form>
      {r && (
        <ul className="space-y-2" data-testid="email-domain-result">
          {r.checks.map((c) => (
            <li key={c.id} className="flex gap-3 rounded-lg border px-3 py-2">
              {MARK[c.status]}
              <div className="min-w-0 space-y-1 text-sm">
                <div><span className="font-medium uppercase">{c.id}</span> <span className="text-muted-foreground">{c.summary}</span></div>
                {c.hint && <div className="text-xs break-words text-muted-foreground">{c.hint}</div>}
                {c.records.map((x, i) => <code key={i} className="block font-mono text-[11px] break-all text-muted-foreground">{x}</code>)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  )
}
