// WS-N: project email, in two places since TES-517 (A3):
// - Insights › Email log (/p/<pid>/<ds>/email): the log (which is also the dev inbox) and the suppression list, with one
//   email's page at …/email/log/<message-id>. A report, so it sits with Analytics and Activity; it is its own entry
//   and not a tab of Activity because it has its own permission (email:read).
// - Settings › Email (settings/email): the delivery settings only (provider, sender, log, look of emails,
//   delivery events, domain check, test email; sandbox and debug mode under Advanced).
// Delivery offers the server default, SMTP, the dev inbox and the API providers; delivery events show for an API
// provider.
import { Link, Navigate, useNavigate, useParams } from 'react-router'
import { BookOpen, MailSearch, MailX, Settings2 } from 'lucide-react'
import { useProject } from '@/lib/project'
import { docSlug } from '@/lib/docs'
import { useEmailSettings, providerLabel } from '@/lib/email'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { PageTabs } from '@/components/app/PageTabs' // TES-824
import { Page, PageHeader } from '@/components/app/common'
import { SettingsHeader } from '@/screens/settings/shared'
import { EmailLog } from './EmailLog'
import { EmailSettingsForm } from './EmailSettings'
import { ProjectEmailMessagePage } from './EmailMessagePage'
import { Suppressions } from './Suppressions'

/** How this project sends email, as a badge. */
function ProviderBadge() {
  const p = useProject()
  const eff = useEmailSettings(p.pid).data?.effective
  if (!eff) return null
  return <Badge variant="outline" className="font-normal" data-testid="email-provider-badge" title="How this project sends email">{providerLabel(eff.provider)}{eff.inherited ? (eff.level === 'organization' ? ' (organization)' : ' (server default)') : ''}</Badge>
}

function GuideLink() {
  const p = useProject()
  return <Button variant="ghost" size="sm" asChild><Link to={`${p.to('help')}/${docSlug('self-hosting/email.md')}`}><BookOpen />Guide</Link></Button>
}

/** Settings › Email: how the project sends email. */
export function EmailSettingsSection() {
  const p = useProject()
  return (
    <div className="space-y-5" data-testid="email-page">
      <SettingsHeader title="Email" description="How this project sends email: the provider, the sender, the look and the domain check. What was sent is in Insights › Email log."
        actions={<>
          <ProviderBadge />
          <Button variant="outline" size="sm" asChild><Link to={p.to('email')} data-testid="email-open-log"><MailSearch />Email log</Link></Button>
          <GuideLink />
        </>} />
      <EmailSettingsForm />
    </div>
  )
}

/**
 * Insights › Email log (/p/<pid>/<ds>/email[/suppressions] and …/email/log/<message-id>): the title above the tabs
 * (TES-824). The delivery settings have one home, Settings › Email (TES-823): the header links there.
 */
export function ProjectEmailLogPage() {
  const p = useProject()
  const navigate = useNavigate()
  const { tab, item } = useParams()
  if (tab === 'log' && item) return <Page><ProjectEmailMessagePage key={item} id={item} /></Page>
  if (tab && tab !== 'suppressions') return <Navigate to={p.to('email')} replace />
  const current = tab === 'suppressions' ? 'suppressions' : 'log'
  return (
    <Page>
      <div className="space-y-5" data-testid="email-page">
        <PageHeader title="Email log" description="Every email this project sends: automations, form notifications, alerts and tests, and what happened to each message."
          actions={<>
            <ProviderBadge />
            <Button variant="outline" size="sm" asChild><Link to={p.to('settings', 'email')} data-testid="email-open-settings"><Settings2 />Delivery settings</Link></Button>
            <GuideLink />
          </>} />
        <PageTabs label="Email log views" value={current} onChange={(v) => navigate(p.to('email', ...(v === 'log' ? [] : [v])))}
          tabs={[{ id: 'log', label: 'Log', icon: MailSearch, testId: 'email-tab-log' }, { id: 'suppressions', label: 'Suppressions', icon: MailX, testId: 'email-tab-suppressions' }]} />
        {current === 'log' ? <EmailLog onConfigure={() => navigate(p.to('settings', 'email'))} /> : <Suppressions />}
      </div>
    </Page>
  )
}
