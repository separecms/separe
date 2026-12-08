// 0.19 (WS-Q): Server admin › Email. The server's email transport (account emails: invitations, password resets, security
// notices, and every project on "Server default"), configured here and stored in the database. Test connection (verify, never sends),
// Check and save, the tests of the transport in use in the Transport card (TransportTest.tsx); the account-email log with filters, the rendered dev-inbox body and Send again
// for failed emails. API: GET|PUT|DELETE /v1/instance/email, GET /v1/instance/email/messages[/:id], POST …/:id/resend.
// 2026-11-16: an account email opens on its own page, /instance/email/<message-id> (../email/EmailMessagePage); the log's
// status, kind and search are in the address, so the back link returns to the same list.
import { useState } from 'react'
import { useLocation, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { CircleX, Loader2, Mail } from 'lucide-react'
import { toast } from 'sonner'
import { fullDate } from '@/lib/time'
import {
  instanceEmailApi, instanceEmailKeys, useInstanceEmail, KIND_INFO, STATUS_META, providerLabel, mailKindOf,
  type InstanceEmailView, type InstanceKind, type EmailStatus,
} from '@/lib/email'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ErrorState, PageHeader } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { Section } from '@/screens/identity/Shell'
import { SettingRow } from '@/screens/settings/shared'
import { Switch } from '@/components/ui/switch'
import { EmailMessageView } from '@/screens/email/EmailMessagePage'
import { MailLog } from '@/screens/email/MailLog' // TES-530 (0.77): shared with Organization settings › Email
import { SMTP_PRESETS, TransportForm, type TransportOutcome } from '@/screens/email/TransportForm'
import { TransportTest } from '@/screens/email/TransportTest'
import { searchWithout } from '@/lib/detail-pages'
import { useStepUpRetry } from '@/components/identity/StepUp' // TES-537
import { toastError } from '@/lib/toast'

const sourceText = (v: InstanceEmailView) => v.source === 'stored' ? 'Server admin › Email' : 'Default'

export function InstanceEmailPanel() {
  const id = useParams()['*']?.split('/')[0]
  return id ? <AccountEmailPage key={id} id={decodeURIComponent(id)} /> : <InstanceEmailSettingsPanel />
}

/** Server admin › Email › <account email> (/instance/email/<message-id>): Send again for a failed email whose body is still kept. */
function AccountEmailPage({ id }: { id: string }) {
  const { search } = useLocation()
  return (
    <EmailMessageView id={id} listTo={`/instance/email${searchWithout(search)}`} listLabel="Email"
      query={{ queryKey: instanceEmailKeys.message(id), queryFn: () => instanceEmailApi.message(id) }} invalidate={['instance-email']} kindOf={mailKindOf}
      resend={(d) => (d.message.status === 'failed'
        ? { run: () => instanceEmailApi.resend(d.message.id), label: 'Send again', disabledReason: d.message.hasBody ? null : 'The body is kept for a day after a failure',
          confirm: <>It goes to {d.message.to.join(', ')} through the current transport. Links in it may have expired; the person can ask for a new one.</> }
        : null)}
      noBody={() => 'The body was not kept. The dev inbox keeps bodies; failed account emails keep theirs for a day so they can be sent again.'} />
  )
}

function InstanceEmailSettingsPanel() {
  const q = useInstanceEmail()
  const v = q.data
  // Kept here: saving remounts the form (fresh draft from the saved settings); the result stays visible.
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  return (
    <>
      <PageHeader title="Email" description="How this server sends email: account emails (invitations, password resets, security notices) and every project that keeps the server default. Projects can use their own provider in Settings › Email when the email module is on." />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !v ? <div className="space-y-4" aria-busy="true"><Skeleton className="h-40 rounded-xl" /><Skeleton className="h-96 rounded-xl" /></div>
        : (
          <>
            <StatusCard view={v} />
            <SettingsForm view={v} key={`${v.updatedAt ?? 'default'}-${v.source}`} outcome={outcome} setOutcome={setOutcome} />
            <OrganizationTransports view={v} />
          </>
        )}
      <AccountLog />
    </>
  )
}

function StatusCard({ view: v }: { view: InstanceEmailView }) {
  const qc = useQueryClient()
  return (
    <Section title={<span className="flex items-center gap-2"><Mail className="size-4 text-muted-foreground" />Transport</span>}>
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]" data-testid="instance-email-status">
        <dt className="text-muted-foreground">Transport</dt>
        <dd className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{KIND_INFO[v.effective.transport as InstanceKind]?.label ?? providerLabel(v.effective.transport)}</span>
          {v.effective.delivers ? <Badge variant="secondary">Delivers</Badge> : <Badge variant="outline">Does not deliver</Badge>}
          <Badge variant="outline" className="gap-1" data-testid="instance-email-source">{sourceText(v)}</Badge>
        </dd>
        <dt className="text-muted-foreground">Sender</dt>
        <dd className="break-all">{v.effective.from}</dd>
        {v.effective.replyTo && <><dt className="text-muted-foreground">Reply-To</dt><dd className="break-all">{v.effective.replyTo}</dd></>}
        <dt className="text-muted-foreground">Last 24 hours</dt>
        <dd className="tabular-nums">{Object.entries(v.log ?? {}).map(([k, n]) => `${n} ${STATUS_META[k as EmailStatus]?.label.toLowerCase() ?? k}`).join(' · ') || 'No emails'}</dd>
        {v.updatedAt && v.source === 'stored' && <><dt className="text-muted-foreground">Changed</dt><dd>{fullDate(v.updatedAt)}</dd></>}
      </dl>
      {v.problem && (
        <Alert variant="destructive" className="mt-4"><CircleX /><AlertTitle>The saved transport cannot send</AlertTitle><AlertDescription><p>{v.problem.message}</p>{v.problem.hint && <p className="text-muted-foreground">{v.problem.hint}</p>}</AlertDescription></Alert>
      )}
      <TransportTest prefix="instance" send={(to) => instanceEmailApi.test(to)}
        check={async () => (await instanceEmailApi.put({ dryRun: true, verify: true })).verify ?? null}
        onDone={() => { void qc.invalidateQueries({ queryKey: ['instance-email', 'log'] }); void qc.invalidateQueries({ queryKey: instanceEmailKeys.settings }) }}
        note={v.effective.delivers ? 'Both act on the transport in use, shown above. Nothing is saved.' : `${KIND_INFO[v.effective.transport as InstanceKind]?.label ?? 'This transport'} delivers nothing: a test email is kept on this server. Choose SMTP or a provider under Settings to send for real.`} />
    </Section>
  )
}

type Outcome = TransportOutcome<InstanceEmailView>

function SettingsForm({ view, outcome, setOutcome }: { view: InstanceEmailView; outcome: Outcome | null; setOutcome: (o: Outcome | null) => void }) {
  const qc = useQueryClient()
  const stepUp = useStepUpRetry() // TES-537
  // TES-537: saving the server's email needs "Confirm it's you" with the password or a code (never a link).
  const send = (body: Record<string, unknown>) => stepUp.run({ action: 'email', noLink: true, title: 'Change the server\'s email?', description: 'Sign-in and confirmation links go out through it. Every instance admin gets a notice first.', confirmLabel: 'Save' }, (proof) => instanceEmailApi.put({ ...body, ...proof }))
  const onSaved = (r: InstanceEmailView) => {
    const { dryRun: _d, verify: _v, test: _t, ...saved } = r
    qc.setQueryData(instanceEmailKeys.settings, saved)
    void qc.invalidateQueries({ queryKey: ['instance-email', 'log'] })
    void qc.invalidateQueries({ queryKey: ['instance-email-status'] })
    toast.success('Email settings saved', { description: `Sending with ${KIND_INFO[r.settings.kind]?.label ?? r.settings.kind} as ${r.effective.from}` })
  }
  const reset = async () => {
    if (!(await confirmDialog({ title: 'Go back to the default?', description: <>The saved settings and credentials are removed. The server then uses {KIND_INFO[view.defaultKind].label.toLowerCase()} and nothing is delivered.</>, confirmLabel: 'Reset', destructive: true }))) return false
    const r = await stepUp.run({ action: 'email', noLink: true, title: 'Go back to the default?', description: 'Sign-in and confirmation links stop going out. Every instance admin gets a notice first.', confirmLabel: 'Reset', destructive: true }, (proof) => instanceEmailApi.reset(proof))
    if (!r) return false
    qc.setQueryData(instanceEmailKeys.settings, r)
    toast.success('Back to the default')
    return true
  }
  return (
    <TransportForm view={view} prefix="instance" outcome={outcome} setOutcome={setOutcome} send={send} onSaved={onSaved} reset={{ label: 'Reset to default', run: reset }}
      guard presets={SMTP_PRESETS} className="divide-y [&>div:first-child]:pt-0"
      text={{ senderDescription: 'Who account emails come from. API providers only send from domains you verified with them.', fromName: 'Separe', fromAddress: 'no-reply@example.com', replyTo: 'Optional, e.g. support@example.com',
        smtpDescription: <>Port 587 uses STARTTLS, 465 TLS from the start. Relays on this server or your private network are allowed.</>, securityNone: 'None (trusted relay)' }}
      frame={(actions, form) => (
        <Section title="Settings" description="Change how this server sends email. Credentials are encrypted with SEPARE_SECRET_KEY and never shown again. A save applies at once, without a restart." actions={actions}>
          {form}
          {stepUp.dialog}
        </Section>
      )} />
  )
}

/** TES-655: may organizations send through their own transport (Organization settings › Email)? */
function OrganizationTransports({ view }: { view: InstanceEmailView }) {
  const qc = useQueryClient()
  const stepUp = useStepUpRetry()
  const [busy, setBusy] = useState(false)
  const change = async (allowed: boolean) => {
    setBusy(true)
    try {
      const r = await stepUp.run({ action: 'email', noLink: true, title: allowed ? 'Allow organization transports?' : 'Turn organization transports off?',
        description: allowed ? 'Organizations with their own transport send through it again.' : 'Every organization sends through the server\'s transport. Their own settings are kept. Every instance admin gets a notice first.', confirmLabel: allowed ? 'Allow' : 'Turn off' },
      (proof) => instanceEmailApi.put({ organizations: allowed, ...proof }))
      if (!r) return
      qc.setQueryData(instanceEmailKeys.settings, (old: InstanceEmailView | undefined) => (old ? { ...old, organizations: r.organizations } : old))
      toast.success(r.organizations ? 'Organizations may use their own transport' : 'Organizations use the server\'s transport')
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <Section title="Organizations">
      <SettingRow label="Own transports" description="Organization administrators may set their own provider in Organization settings › Email. Off: every organization sends through this transport, and their settings are kept but not used.">
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={view.organizations} onCheckedChange={change} disabled={busy} data-testid="instance-email-organizations" aria-label="Organizations may use their own transport" />
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}{view.organizations ? 'Allowed' : 'Off'}
        </label>
      </SettingRow>
      {stepUp.dialog}
    </Section>
  )
}

// ------------------------------------------------------------------------------------------------ account-email log
const LOG_SOURCES = ['account', 'invite', 'system', 'notification', 'test', 'resend'] // TES-530: system = server and organization notices; notification = daily digests

function AccountLog() {
  return (
    <MailLog title="Account emails" description="Invitations, password resets, security notices, server notices, daily digests and test emails sent by the server in the last 30 days. Invitations to a project are in that project's email log."
      sources={LOG_SOURCES} queryKey={instanceEmailKeys.log} load={instanceEmailApi.log} detailBase="/instance/email" searchLabel="Search account emails"
      empty={{ title: 'No account emails yet', text: 'Invitations, password resets and test emails appear here with their status.' }}
      testIds={{ root: 'instance-email-log', list: 'instance-email-list', status: 'instance-log-status' }} />
  )
}

