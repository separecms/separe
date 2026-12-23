// Submissions › <form> › Form settings (submissions/<form>/settings): how the website sends submissions into the form and how they
// are protected, on a page of its own (it was the "Form settings" sheet). WS-I; WS-C (0.12): the
// endpoint and snippets come from the server (one source for the Studio, MCP and the API), with a write-only token and a
// test submission. 0.17: notifications, websites, retention and statuses are edited here and on the Schema screen (always
// editable); the fields follow the schema owner ("Edit fields" when the schema is live).
import { useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'
import { Check, Code2, Minus, Pencil, SearchX } from 'lucide-react'
import { useProject } from '@/lib/project'
import { label, type FormSummary } from '@/lib/forms'
import { Button } from '@/components/ui/button'
import { EmptyState, Page, SectionCard } from '@/components/app/common'
import { FormBuilderSheet, FormEmbed, TestSubmission } from './FormBuilder'
import { FormSettingsSheet, useFormDetail } from '@/screens/schema/FormCard'
import { LeadStorageNote } from './LeadStorageNote'
import { StatusPill } from './PrivacyBits'
import { BackLink } from '@/components/app/detail-page'

/** Back to the form's submissions, keeping the list's status filter and page. */
function BackToSubmissions({ type, title }: { type: string; title?: string }) {
  const p = useProject()
  const { search } = useLocation()
  return <BackLink to={`${p.to('submissions', type)}${search}`} testId="form-settings-back">{title ?? 'Submissions'}</BackLink>
}

/** A form type that does not exist (or is not a form): the not-found state. */
export function FormSettingsNotFound({ type }: { type: string }) {
  const p = useProject()
  return (
    <Page data-testid="form-settings-page" data-state="not-found">
      <BackToSubmissions type={type} />
      <EmptyState variant="card" icon={SearchX} title="Form not found" action={<Button variant="outline" asChild><Link to={p.to('submissions')}>Back to Submissions</Link></Button>}>
        This project has no form “{type}”, or you may not read its submissions.
      </EmptyState>
    </Page>
  )
}

function Row({ name, on, children }: { name: string; on: boolean; children?: ReactNode }) {
  return (
    <li className="flex items-start gap-3 px-4 py-3 sm:px-5">
      {on ? <Check className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="On" /> : <Minus className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Off" />}
      <span className="min-w-0 flex-1 text-sm"><span className="font-medium">{name}</span>{children && <span className="block text-sm [overflow-wrap:anywhere] text-muted-foreground">{children}</span>}</span>
    </li>
  )
}

export function FormSettingsPage({ form }: { form: FormSummary }) {
  const p = useProject()
  const [editing, setEditing] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const s = form.settings
  const endpoint = form.snippets ? { type: form.type, dataset: p.ds, url: form.endpoint, snippets: form.snippets } : null
  const canSchema = p.can('schema:write')
  const detail = useFormDetail(form.type, canSchema)
  return (
    <Page data-testid="form-settings-page" data-state="ready" data-form={form.type}>
      <header className="space-y-4">
        <BackToSubmissions type={form.type} title={form.title} />
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">Form settings · {form.title}</h1>
            <p className="text-sm text-muted-foreground">How your website sends submissions into this form, and how they are protected.</p>
          </div>
          {canSchema && (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {p.schemaOwner === 'live' && <Button variant="outline" size="sm" onClick={() => setEditing(true)} data-testid="edit-form-fields"><Pencil />Edit fields</Button>}
              <Button size="sm" onClick={() => setSettingsOpen(true)} disabled={!detail.data} data-testid="edit-form-settings"><Pencil />Edit settings</Button>
            </div>
          )}
        </div>
      </header>

      {p.schemaOwner === 'code' && (
        <div className="flex gap-3 rounded-xl border bg-muted/30 p-4 text-sm">
          <Code2 className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 space-y-1"><p className="font-medium">Fields defined in code</p><p className="text-muted-foreground">Change them in your site's <code>separe.config.ts</code> (<code>defineForm</code>) and run <code>separe schema deploy</code>. Notifications, websites and retention stay editable in the Studio: Edit settings.</p></div>
        </div>
      )}

      <div className="min-w-0" data-testid="form-endpoint">
        <SectionCard title="Endpoint and embed code" description="Post submissions to this address from your website, or from your server with a write-only token.">
          <div className="space-y-6">
            {endpoint ? <FormEmbed endpoint={endpoint} /> : <p className="font-mono text-sm break-all">{form.endpoint}</p>}
            <TestSubmission type={form.type} />
          </div>
        </SectionCard>
      </div>

      <div className="grid items-start gap-6 xl:grid-cols-2">
        <div className="min-w-0" data-testid="form-protection">
          <SectionCard title="Protection" description="What stops spam and abuse before a submission is stored." bodyClassName="p-0 sm:p-0">
            <ul className="divide-y">
              <Row name={s.requireToken ? 'Server-only (token required)' : 'Visitors may post from the browser'} on>{s.requireToken ? 'Only a write-only token can submit; browsers cannot post directly.' : 'Protected by the spam trap and rate limits below; add a captcha or submit from your server for more.'}</Row>
              <Row name="Captcha" on={!!s.captcha}>{s.captcha ? `${s.captcha}; the secret is read from the server environment` : 'Not configured (see the forms guide)'}</Row>
              <Row name="Spam trap (honeypot)" on={!!s.honeypot}>{s.honeypot ? `A hidden “${s.honeypot}” input: bots fill it in and are silently dropped` : 'Not configured'}</Row>
              <Row name="Rate limit" on>{`${s.rateLimit.perMinute ?? 5} per minute · ${s.rateLimit.perHour ?? 50} per hour, per visitor`}</Row>
              <Row name="Allowed websites" on>{s.origins?.join(', ') ?? 'The project’s allowed origins'}</Row>
              <Row name="Uploads" on>{`${s.maxFileMb} MB max · ${s.accept ?? 'images, PDF, text'} · stored privately, short-lived links only`}</Row>
            </ul>
          </SectionCard>
        </div>
        <div className="min-w-0 space-y-6">
          <div className="min-w-0" data-testid="form-retention">
            <SectionCard title="Retention and notifications" description="How long submissions are kept, and who hears about a new one." bodyClassName="p-0 sm:p-0" actions={canSchema && <Button variant="ghost" size="sm" onClick={() => setSettingsOpen(true)} disabled={!detail.data}>Change</Button>}>
              <ul className="divide-y">
                <Row name="Retention" on={!!s.retentionDays}>{s.retentionDays ? `Erased with their history after ${s.retentionDays} days` : 'Kept until deleted'}</Row>
                <Row name="Email notifications" on={s.notify.emails > 0}>{s.notify.emails > 0 ? `${s.notify.emails} recipient${s.notify.emails === 1 ? '' : 's'}, ${s.notify.includeData === false ? 'with a link only' : 'with the submitted values'}` : 'Nobody is emailed'}</Row>
                <Row name="Webhook event “submitted”" on={s.notify.webhook}>{s.notify.webhook ? 'Sent to the project’s webhooks' : 'Off'}</Row>
              </ul>
            </SectionCard>
          </div>
          <div className="min-w-0" data-testid="form-statuses">
            <SectionCard title="Statuses" description="The steps a submission moves through in Submissions; the first one marks it as new." bodyClassName="p-0 sm:p-0">
              <ul className="divide-y">
                {form.statuses.map((st) => (
                  <li key={st.value} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
                    <StatusPill status={st.value} statuses={form.statuses} locale={p.defaultLocale} />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{st.value}</span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums" title={`${label(st.title, p.defaultLocale, st.value)}: ${form.byStatus[st.value] ?? 0} submissions`}>{form.byStatus[st.value] ?? 0}</span>
                  </li>
                ))}
              </ul>
            </SectionCard>
          </div>
        </div>
      </div>

      <LeadStorageNote />
      {detail.data && settingsOpen && <FormSettingsSheet open onOpenChange={setSettingsOpen} detail={detail.data} />}
      <FormBuilderSheet open={editing} onOpenChange={setEditing} type={form.type} />
    </Page>
  )
}
