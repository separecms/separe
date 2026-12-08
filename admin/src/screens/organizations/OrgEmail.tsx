// 0.22 (TES-333): Organization › Email (administrators). The organization's email transport, between the server's
// (Server admin › Email) and each project's (Settings › Email): projects on "Inherit" and the organization's invitations send
// through it. SMTP or an API provider; sender; Test connection (verify, never sends), Save, Save
// and send a test email; which projects use it and which override it. Credentials are write-only. SMTP hosts must be
// public mail servers (the SSRF rule of project transports). API: GET|PATCH|DELETE /v1/organizations/:oid/email.
// TES-530 (0.77): the organization's own mail (invitations, test emails, quota and token notices) in a log below, each
// email on its page (/organizations/:oid/settings/email/<message-id>). API: GET /v1/organizations/:oid/email/messages[/:id].
import { useState } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { CircleX, FolderKanban, Lock, Mail, Plus, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { fullDate } from '@/lib/time'
import { KIND_INFO, STATUS_META, orgEmailApi, orgEmailKeys, providerLabel, useOrgEmail, mailKindOf, type EmailStatus, type OrgEmailView } from '@/lib/email'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { ErrorState, SectionCard } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { SettingsHeader } from '@/screens/settings/shared'
import { MailLog } from '@/screens/email/MailLog'
import { SMTP_PRESETS, TransportForm, type TransportOutcome } from '@/screens/email/TransportForm'
import { TransportTest } from '@/screens/email/TransportTest'
import { Button } from '@/components/ui/button'
import { useAuth } from '@/lib/auth'
import { EmailMessageView } from '@/screens/email/EmailMessagePage'
import { searchWithout } from '@/lib/detail-pages'
import { cn } from '@/lib/utils'
import { useOrg } from './context'

/** Organizations send through public mail servers: no local relay. */
const ORG_PRESETS = SMTP_PRESETS.filter((x) => x.id !== 'relay')

export function OrgEmail() {
  const { sub } = useParams()
  return sub ? <OrgEmailMessage key={sub} id={decodeURIComponent(sub)} /> : <OrgEmailSettings />
}

/** One email of the organization's log on its own page; the back link keeps the log's filters. */
function OrgEmailMessage({ id }: { id: string }) {
  const { oid, settingsPath } = useOrg()
  const { search } = useLocation()
  return (
    <EmailMessageView id={id} listTo={`${settingsPath('email')}${searchWithout(search)}`} listLabel="Email"
      query={{ queryKey: orgEmailKeys.message(oid, id), queryFn: () => orgEmailApi(oid).message(id) }} invalidate={orgEmailKeys.settings(oid)} kindOf={mailKindOf}
      noBody={() => 'The body was not kept. Invitations carry sign-in links: their body is kept only while they are queued or failed.'} />
  )
}

const ORG_LOG_SOURCES = ['invite', 'system', 'test', 'resend']

function OrgEmailSettings() {
  const { oid, org, canManage, settingsPath } = useOrg()
  const q = useOrgEmail(oid)
  const v = q.data
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  // Without a transport of its own the organization uses the server's: the form opens only when someone asks for it.
  const [own, setOwn] = useState(false)
  return (
    <>
      <SettingsHeader title="Email" description={<>How the projects of {org.name} send email when they use <span className="font-medium text-foreground">Inherit</span> in Settings › Email, and how invitations to the organization are sent. A project with its own provider keeps it; without an organization transport, projects use the server's.</>} />
      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : !v ? <div className="space-y-4" aria-busy="true" aria-label="Loading the email settings"><Skeleton className="h-40 rounded-xl" /><Skeleton className="h-96 rounded-xl" /></div>
        : (
          <>
            <StatusCard view={v} canTest={canManage} />
            {v.locked ? <LockedNotice view={v} />
              : v.source !== 'stored' && !own ? <OwnTransportOffer view={v} canManage={canManage} onStart={() => setOwn(true)} />
              : <SettingsForm view={v} readOnly={!canManage} key={`${v.updatedAt ?? 'none'}-${v.source}`} outcome={outcome} setOutcome={setOutcome} onCancel={v.source !== 'stored' ? () => { setOwn(false); setOutcome(null) } : undefined} />}
            <ProjectsCard view={v} />
            <MailLog title="Organization emails" description={<>Invitations to {org.name}, test emails and notices about it (quotas, expiring organization tokens) from the last 30 days. Each project's own mail is in that project's email log.</>}
              sources={ORG_LOG_SOURCES} queryKey={(f) => orgEmailKeys.log(oid, f)} load={(f) => orgEmailApi(oid).log(f)} detailBase={settingsPath('email')}
              searchLabel="Search organization emails" empty={{ title: 'No organization emails yet', text: 'Invitations and notices of this organization appear here with their status.' }}
              testIds={{ root: 'org-email-log', list: 'org-email-list', status: 'org-log-status' }} />
          </>
        )}
    </>
  )
}

function StatusCard({ view: v, canTest }: { view: OrgEmailView; canTest: boolean }) {
  const { oid, org } = useOrg()
  const { me } = useAuth()
  const qc = useQueryClient()
  const api = orgEmailApi(oid)
  const log = Object.entries(v.log ?? {}).map(([k, n]) => `${n} ${STATUS_META[k as EmailStatus]?.label.toLowerCase() ?? k}`).join(' · ')
  const own = v.source === 'stored' && !v.locked
  return (
    <SectionCard title={<span className="flex items-center gap-2"><Mail className="size-4 text-muted-foreground" />Transport</span>}
      description={own ? `${org.name} sends through its own transport.` : `${org.name} has no transport of its own in use: its email goes out through the server's.`}>
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[10rem_minmax(0,1fr)]" data-testid="org-email-status">
        <dt className="text-muted-foreground">In use</dt>
        <dd className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 font-medium break-words" data-testid="org-email-effective">{v.effective.label}</span>
          {v.effective.delivers ? <Badge variant="secondary">Delivers</Badge> : <Badge variant="outline">Does not deliver</Badge>}
          {!own && me?.user.isInstanceAdmin && <Link to="/instance/email" className="text-xs underline underline-offset-4">Server admin › Email</Link>}
        </dd>
        <dt className="text-muted-foreground">Sender</dt>
        <dd className="break-all">{v.effective.from}</dd>
        {v.effective.replyTo && <><dt className="text-muted-foreground">Reply-To</dt><dd className="break-all">{v.effective.replyTo}</dd></>}
        <dt className="text-muted-foreground">Used for</dt>
        <dd data-testid="org-email-invitations">Projects on Inherit, and invitations to the organization ({v.invitations.level === 'organization' ? `sent through this transport, from ${v.effective.from}` : 'sent through the server transport'}). Password resets and other account emails always use the server transport.</dd>
        {v.source === 'stored' && <><dt className="text-muted-foreground">Last 24 hours</dt><dd className="tabular-nums">{log || 'No emails'}</dd></>}
        {v.updatedAt && <><dt className="text-muted-foreground">Changed</dt><dd>{fullDate(v.updatedAt)}</dd></>}
      </dl>
      {v.problem && (
        <Alert variant="destructive" className="mt-4" data-testid="org-email-problem"><CircleX /><AlertTitle>The saved transport cannot send</AlertTitle><AlertDescription><p>{v.problem.message}</p>{v.problem.hint && <p className="text-muted-foreground">{v.problem.hint}</p>}</AlertDescription></Alert>
      )}
      {canTest && !v.suspended && (
        <TransportTest prefix="org" send={(to) => api.test(to)}
          check={own ? async () => (await api.put({ dryRun: true, verify: true })).verify ?? null : undefined}
          onDone={() => void qc.invalidateQueries({ queryKey: ['email'] })}
          note={own ? 'Both act on the organization\'s transport, shown above. Nothing is saved.' : `The test email goes out through the server's transport (${v.server.label}), the one this organization uses now. Nothing is saved.`} />
      )}
    </SectionCard>
  )
}

/** No transport of its own: say what that means, and offer to set one up (the form opens on request, never empty by default). */
function OwnTransportOffer({ view: v, canManage, onStart }: { view: OrgEmailView; canManage: boolean; onStart: () => void }) {
  const { org } = useOrg()
  return (
    <SectionCard title="Own transport" description={`Optional. ${org.name} can send through its own mail server or provider, with its own sender address.`}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center" data-testid="org-email-own-offer">
        <div className="min-w-0 flex-1 space-y-1 text-sm">
          <p className="font-medium">Not set up: the server's transport is used</p>
          <p className="text-muted-foreground">Nothing needs to be done here while {v.server.label} is the right sender. Set up an own transport when this organization should send from its own domain or account.</p>
        </div>
        {canManage
          ? <Button variant="outline" onClick={onStart} data-testid="org-email-own-start"><Plus />Set up an own transport</Button>
          : <p className="text-xs text-muted-foreground sm:max-w-48">{v.suspended ? 'The organization is suspended.' : 'Only organization administrators set it up.'}</p>}
      </div>
    </SectionCard>
  )
}

function LockedNotice({ view: v }: { view: OrgEmailView }) {
  return (
    <Alert data-testid="org-email-locked">
      <Lock />
      <AlertTitle>Organization transports are turned off on this server</AlertTitle>
      <AlertDescription>
        <p>Projects use the server transport, or their own provider in Settings › Email.</p>
        {v.source === 'stored' && <p>A transport saved earlier is kept but not used.</p>}
      </AlertDescription>
    </Alert>
  )
}

type Outcome = TransportOutcome<OrgEmailView>

function SettingsForm({ view, readOnly, outcome, setOutcome, onCancel }: { view: OrgEmailView; readOnly: boolean; outcome: Outcome | null; setOutcome: (o: Outcome | null) => void; onCancel?: () => void }) {
  const { oid, org } = useOrg()
  const qc = useQueryClient()
  const api = orgEmailApi(oid)
  const onSaved = (r: OrgEmailView) => {
    const { dryRun: _d, verify: _v, test: _t, ...saved } = r
    qc.setQueryData(orgEmailKeys.settings(oid), saved)
    void qc.invalidateQueries({ queryKey: ['email'] })
    toast.success('Email settings saved', { description: `${org.name}'s projects on Inherit now send with ${KIND_INFO[r.settings.kind]?.label ?? r.settings.kind} as ${r.effective.from}` })
  }
  const reset = async () => {
    if (!(await confirmDialog({ title: 'Remove the organization transport?', description: <>The settings and credentials are removed. Projects on Inherit and invitations go back to the server transport ({view.server.label}).</>, confirmLabel: 'Remove', destructive: true }))) return false
    const r = await api.reset()
    qc.setQueryData(orgEmailKeys.settings(oid), r)
    void qc.invalidateQueries({ queryKey: ['email'] })
    toast.success('Back to the server transport')
    return true
  }
  return (
    <TransportForm view={view} readOnly={readOnly} prefix="org" outcome={outcome} setOutcome={setOutcome} send={(body) => api.put(body)} onSaved={onSaved} reset={{ label: 'Remove', run: reset }}
      presets={ORG_PRESETS} className="divide-y"
      text={{ senderDescription: 'Who the emails come from. Use an address of a domain your mail service may send for (SPF, DKIM).', fromName: org.name, fromAddress: 'web@example.com', replyTo: 'Optional, e.g. hello@example.com',
        smtpDescription: <>Port 587 uses STARTTLS, 465 TLS from the start. {view.privateNetwork ? 'This server also allows hosts on private networks.' : 'Use a public mail server: private and local addresses are refused.'}</>,
        smtpKind: 'Any public mail server: Gmail and Google Workspace, Microsoft 365, Mailgun, your host.', securityNone: 'None' }}
      frame={(actions, form) => (
        <SectionCard title={view.source === 'stored' ? 'Own transport' : 'Set up an own transport'} description={view.source === 'stored' ? 'Change the organization\'s transport. Credentials are encrypted and never shown again. A save applies at once.' : `Until you save, ${view.server.label} stays in use. Credentials are encrypted and never shown again.`}
          actions={onCancel ? <Button variant="ghost" size="sm" onClick={onCancel} data-testid="org-email-own-cancel">Cancel</Button> : actions} bodyClassName="py-0">
          {readOnly && <Alert className="mt-4"><ShieldCheck /><AlertTitle>Read-only</AlertTitle><AlertDescription>{view.suspended ? 'The organization is suspended: its settings cannot change and it sends no email.' : 'Only organization administrators change the email transport.'}</AlertDescription></Alert>}
          {form}
        </SectionCard>
      )} />
  )
}

const USES: Record<OrgEmailView['projects'][number]['uses'], { label: string; variant: 'secondary' | 'outline' }> = {
  organization: { label: 'Organization transport', variant: 'secondary' },
  project: { label: 'Own transport', variant: 'outline' },
  server: { label: 'Server transport', variant: 'outline' },
}

function ProjectsCard({ view: v }: { view: OrgEmailView }) {
  const inherit = v.projects.filter((p) => p.uses !== 'project').length
  return (
    <SectionCard title={<span className="flex items-center gap-2"><FolderKanban className="size-4 text-muted-foreground" />Projects</span>}
      description={v.projects.length ? `${inherit} of ${v.projects.length} ${v.projects.length === 1 ? 'project inherits' : 'projects inherit'}; the others use their own provider (Settings › Email in the project).` : undefined} bodyClassName="p-0 sm:p-0">
      {!v.projects.length ? <p className="px-4 py-6 text-center text-sm text-muted-foreground sm:px-5">The organization has no projects yet.</p> : (
        <ul className="divide-y" data-testid="org-email-projects">
          {v.projects.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 sm:px-5" data-project={p.id} data-uses={p.uses}>
              <Link to={`/p/${encodeURIComponent(p.id)}/settings/email`} className="min-w-0 flex-1 truncate text-sm font-medium hover:underline">{p.name}</Link>
              <span className="text-xs text-muted-foreground">{p.provider === 'inherit' ? 'Inherit' : providerLabel(p.provider)}</span>
              <Badge variant={USES[p.uses].variant} className={cn(p.uses === 'organization' && 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400')}>{USES[p.uses].label}</Badge>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  )
}
