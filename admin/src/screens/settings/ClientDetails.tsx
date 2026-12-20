// TES-700: Settings › Client details, the project's client details settings (project admins). Within the server's cap
// and the organization's choices (TES-888: an area the server records can be turned off here; the IP address is the
// policy of every log); agents use update_settings { section: "clientDetails" }.
import { useProject } from '@/lib/project'
import { ClientDetailsSettings } from '@/components/client-details/ClientDetailsSettings'
import { SettingsHeader } from './shared'

export function ClientDetailsProjectSettings() {
  const p = useProject()
  return (
    <div className="space-y-6">
      <SettingsHeader title="Client details" description="What this project records about the browser or app behind a form submission, an activity entry or a token's use: browser, system, device type, country and a shortened or hashed IP address. The server's settings are the limit." />
      <ClientDetailsSettings path={`/v1/projects/${encodeURIComponent(p.pid)}/client-details`} retentionTo={p.to('settings', 'retention')} />
    </div>
  )
}
