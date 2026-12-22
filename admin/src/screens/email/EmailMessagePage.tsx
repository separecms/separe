// 2026-11-16 (owner): one email on a page of its own, replacing the narrow message sheets of the project's email log
// (Insights › Email log, /p/<pid>/<ds>/email/log/<message-id>) and Server admin › Email's account emails
// (/instance/email/<message-id>). Headers (from, to, the sandbox's intended recipients, reply-to, subject, date,
// transport), the delivery status and a timeline (logged, sent or failed, each provider event, the next retry), the
// message as the recipient sees it (HTML in a sandboxed iframe without scripts or remote images, with a plain-text tab)
// and the SMTP transcript, and Resend where the log allows it. The back link keeps the log's filters and page.
// API: GET /v1/projects/:pid/email/messages/:id (…/resend), GET /v1/instance/email/messages/:id (…/resend).
import { useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Loader2, Mail, MailX, Send } from 'lucide-react'
import { toast } from 'sonner'
import { useProject } from '@/lib/project'
import { ApiError, describeError } from '@/lib/api'
import { ago, fullDate } from '@/lib/time'
import { emailApi, emailKeys, LEVEL_LABEL, providerLabel, SOURCE_LABEL, statusLabel, type EmailDetail, type EmailMessage } from '@/lib/email'
import { emailTimeline, searchWithout, type TimelineEntry } from '@/lib/detail-pages'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CopyButton, SectionCard } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { BackLink, DetailHeader, DetailMissing, DetailSkeleton, Fact, Facts, When } from '@/components/app/detail-page'
import { cn } from '@/lib/utils'
import { EmailStatusBadge, Preview } from './EmailLog'
import { TimeAgo } from '@/components/app/TimeAgo'

export interface EmailMessageViewProps {
  id: string
  /** The log's address with its search (the back link). */
  listTo: string
  listLabel: string
  query: { queryKey: readonly unknown[]; queryFn: () => Promise<EmailDetail> }
  /** "Invitation", "Automation": what kind of email it is. */
  kindOf?: (m: EmailMessage) => string
  /** Resend, when this log allows it for this message (null hides the button; a string is why it is off). */
  resend?: (d: EmailDetail) => { run: () => Promise<{ message: EmailMessage }>; confirm: ReactNode; label: string; disabledReason?: string | null } | null
  /** Links to where the email came from (the automation run, the form submission). */
  origin?: (m: EmailMessage) => { to: string; label: string } | null
  /** TES-941: more facts above the transport (the organization and the project of a message of the server's log). */
  facts?: (d: EmailDetail) => ReactNode
  /** Why there is no body, when the server does not say. */
  noBody: (d: EmailDetail) => string
  /** Query keys to refresh after a resend. */
  invalidate: readonly unknown[]
}

export function EmailMessageView(props: EmailMessageViewProps) {
  const { listTo, listLabel } = props
  const q = useQuery({ ...props.query, retry: false })
  const back = <BackLink to={listTo} testId="email-back">{listLabel}</BackLink>
  if (q.error) {
    const missing = q.error instanceof ApiError && q.error.status === 404
    return (
      <DetailMissing back={back} testId="email-message" missing={missing} icon={MailX} title="Email not found" heading="Email" backTo={listTo} backLabel={`Back to ${listLabel}`} error={q.error} onRetry={() => q.refetch()}>
        No email in this log has this ID. Old entries are removed after the log's retention period.
      </DetailMissing>
    )
  }
  if (!q.data) return <DetailSkeleton back={back} label="Loading the email" testId="email-message" cards={3} />
  return <Body d={q.data} back={back} {...props} />
}

function Body({ d, back, kindOf, resend, origin, facts, noBody, invalidate }: EmailMessageViewProps & { d: EmailDetail; back: ReactNode }) {
  const qc = useQueryClient()
  const loc = useLocation()
  const [busy, setBusy] = useState(false)
  const m = d.message
  const r = resend?.(d) ?? null
  const from = origin?.(m) ?? null
  const kind = kindOf?.(m) ?? SOURCE_LABEL[m.source] ?? m.source
  const share = `${window.location.origin}/admin${loc.pathname}${loc.search}`
  const doResend = async () => {
    if (!r || !(await confirmDialog({ title: 'Send this email again?', description: r.confirm, confirmLabel: r.label }))) return
    setBusy(true)
    try {
      const res = await r.run()
      toast.success(`${r.label === 'Resend' ? 'Resent' : 'Sent again'}: ${statusLabel(res.message)}`)
      void qc.invalidateQueries({ queryKey: invalidate })
    } catch (e) { const x = describeError(e); toast.error(x.title, { description: x.description }) } finally { setBusy(false) }
  }
  const timeline = emailTimeline({ ...m, provider: providerLabel(m.provider) }, d.events)
  const defaultTab = d.body?.html ? 'preview' : d.body ? 'text' : 'transcript'
  return (
    <div className="@container space-y-6" data-testid="email-message" data-state="ready" data-id={m.id}>
      <DetailHeader back={back}
        icon={Mail}
        title={m.subject || '(no subject)'}
        badges={<><EmailStatusBadge status={m.status} provider={m.provider} className="h-5 text-[11px]" /><Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">{kind}</Badge></>}
        subtitle={<>to {m.to.join(', ')} · <TimeAgo date={m.createdAt} /></>}
        actions={<>
          {from && <Button variant="outline" size="sm" asChild><Link to={from.to}>{from.label}</Link></Button>}
          {r && (
            <Button variant="outline" size="sm" onClick={doResend} disabled={busy || !!r.disabledReason} title={r.disabledReason ?? undefined} data-testid="email-resend">
              {busy ? <Loader2 className="animate-spin" /> : <Send />}{r.label}
            </Button>
          )}
          <CopyButton text={share} label="Copy link" size="sm" />
        </>} />

      {m.error && (
        <Alert variant={m.status === 'suppressed' || m.status === 'queued' ? 'default' : 'destructive'} data-testid="email-error">
          <AlertTriangle />
          <AlertTitle className="font-mono text-xs">{m.error.code}</AlertTitle>
          <AlertDescription><p className="break-words">{m.error.message}</p>{m.error.hint && <p className="mt-1 text-muted-foreground">{m.error.hint}</p>}</AlertDescription>
        </Alert>
      )}

      <div className="grid items-start gap-6 @4xl:grid-cols-2">
        <div className="min-w-0" data-testid="email-headers">
          <SectionCard title="Headers" description="Who sent it to whom, when, and through which transport.">
            <Facts>
              <Fact label="From">{m.from}</Fact>
              <Fact label="To">{m.to.join(', ')}</Fact>
              {m.originalTo && <Fact label="Meant for">{m.originalTo.join(', ')} <Badge variant="outline" className="ml-1 h-5 text-[10px]">sandbox</Badge></Fact>}
              {m.replyTo && <Fact label="Reply-To">{m.replyTo}</Fact>}
              <Fact label="Subject" wide>{m.subject || '(no subject)'}</Fact>
              <Fact label="Date"><When iso={m.createdAt} exact={fullDate(m.createdAt)} /></Fact>
              <Fact label="Sent">{m.sentAt ? <When iso={m.sentAt} exact={fullDate(m.sentAt)} /> : <span className="text-muted-foreground">Not yet</span>}</Fact>
              {facts?.(d)}
              <Fact label="Transport" testId="email-level">{m.level ? `${LEVEL_LABEL[m.level]} (${providerLabel(m.provider)})` : providerLabel(m.provider)}{m.organizationId && !facts && <span className="block font-mono text-xs text-muted-foreground">{m.organizationId}</span>}</Fact>
              <Fact label="Attempts"><span className="tabular-nums">{m.attempts}</span>{m.nextAttemptAt && <span className="block text-xs text-muted-foreground">next <TimeAgo date={m.nextAttemptAt} /></span>}</Fact>
              {m.providerMessageId && <Fact label="Provider message id" mono wide>{m.providerMessageId}</Fact>}
              <Fact label="Log id" mono wide>{m.id}</Fact>
            </Facts>
          </SectionCard>
        </div>
        <div className="min-w-0" data-testid="email-delivery">
          <SectionCard title="Delivery" description={d.events.length ? 'What happened to the message, oldest first.' : 'What happened to the message. Providers report delivered, bounced and complained through the delivery-event webhooks (Settings › Email › Delivery).'}
            actions={<EmailStatusBadge status={m.status} provider={m.provider} />}>
            <Timeline entries={timeline} />
          </SectionCard>
        </div>
      </div>

      <div data-testid="email-body">
        <SectionCard title="Message" description="As the recipient sees it. Scripts never run; remote images load only when you ask.">
          <Tabs defaultValue={defaultTab}>
            <div className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:px-0">
              <TabsList aria-label="Message views">
                <TabsTrigger value="preview" disabled={!d.body?.html}>HTML preview</TabsTrigger>
                <TabsTrigger value="text" disabled={!d.body}>Plain text</TabsTrigger>
                <TabsTrigger value="transcript">Transcript</TabsTrigger>
              </TabsList>
            </div>
            {!d.body && <p className="mt-3 rounded-lg bg-muted/50 px-3 py-2 text-sm text-muted-foreground" data-testid="email-no-body">{d.bodyHidden ?? noBody(d)}</p>}
            <TabsContent value="preview" className="mt-3">{d.body?.html && <Preview html={d.body.html} />}</TabsContent>
            <TabsContent value="text" className="mt-3">{d.body && <pre className="max-h-[70vh] overflow-auto rounded-lg border bg-muted/30 p-3 text-xs whitespace-pre-wrap" data-testid="email-text">{d.body.text}</pre>}</TabsContent>
            <TabsContent value="transcript" className="mt-3">
              {d.transcript.length ? <pre className="max-h-[70vh] overflow-auto rounded-lg border bg-muted/30 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap" data-testid="email-transcript">{d.transcript.join('\n')}</pre>
                : <p className="text-sm text-muted-foreground">No transcript. Test emails always record one; debug mode records them for every email for a while.</p>}
            </TabsContent>
          </Tabs>
        </SectionCard>
      </div>
    </div>
  )
}

const DOT: Record<TimelineEntry['tone'], string> = { ok: 'bg-emerald-500', bad: 'bg-red-500', warn: 'bg-amber-500', muted: 'bg-muted-foreground/50' }
/** What happened to a message, oldest first (an email, a channel message). */
export function Timeline({ entries }: { entries: TimelineEntry[] }) {
  return (
    <ol className="relative space-y-4 border-l pl-5" data-testid="email-timeline">
      {entries.map((e) => (
        <li key={e.id} className="relative min-w-0" data-kind={e.kind} data-testid="email-timeline-entry">
          <span className={cn('absolute top-1.5 -left-[1.6rem] size-2.5 rounded-full ring-4 ring-card', DOT[e.tone])} aria-hidden />
          <p className="flex flex-wrap items-baseline gap-x-2 text-sm"><span className="font-medium">{e.label}</span><time dateTime={e.at} className="text-xs text-muted-foreground" title={fullDate(e.at)}>{e.kind === 'retry' ? `due ${ago(e.at)}` : `${fullDate(e.at)} · ${ago(e.at)}`}</time></p>
          {e.detail && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{e.detail}</p>}
        </li>
      ))}
    </ol>
  )
}

// ------------------------------------------------------------------------------------------------ the project's log
/** Insights › Email log › <message> (/p/<pid>/<ds>/email/log/<message-id>); ?scope=instance: an account email (instance admins). */
export function ProjectEmailMessagePage({ id }: { id: string }) {
  const p = useProject()
  const { search } = useLocation()
  const scope = new URLSearchParams(search).get('scope') === 'instance' ? 'instance' : 'project'
  const listTo = `${p.to('email')}${searchWithout(search)}`
  return (
    <EmailMessageView key={id} id={id} listTo={listTo} listLabel="Email log"
      query={{ queryKey: emailKeys.message(p.pid, scope, id), queryFn: () => emailApi(p.pid).message(scope, id) }}
      invalidate={emailKeys.all(p.pid)}
      resend={(d) => (scope === 'project' && p.can('email:manage') && !d.message.sensitive && d.message.status !== 'queued' && d.body
        ? { run: () => emailApi(p.pid).resend(d.message.id), label: 'Resend', confirm: <>It goes to {(d.message.originalTo ?? d.message.to).join(', ')} through the current settings and gets a new entry in the log.</> }
        : null)}
      origin={(m) => {
        const ref = (m.ref ?? {}) as Record<string, string>
        if ((m.source === 'automation' || ref.automationId) && ref.automationId && ref.runId) return { to: p.to('automations', ref.automationId, 'runs', ref.runId), label: 'Open the automation run' }
        if (m.source === 'form' && ref.type && ref.documentId) return { to: `/p/${p.pid}/${ref.dataset ?? p.ds}/submissions/${encodeURIComponent(ref.type)}/${encodeURIComponent(ref.documentId)}`, label: 'Open the submission' }
        return null
      }}
      noBody={(d) => (d.bodyNotStored ? 'The body was not kept. Turn on “Keep message bodies” in Settings › Email, or use the dev inbox, to see bodies.' : 'No body.')} />
  )
}
