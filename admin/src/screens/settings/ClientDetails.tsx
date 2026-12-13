// TES-700: Settings › Client details, the project's settings of the client_details module (project admins). Within the
// server's cap and the organization's choices; agents use update_settings { section: "clientDetails" }. TES-838: shown
// while the module is off too, with the IP address alone (the policy of every log).
import { useProject } from '@/lib/project'
import { ClientDetailsSettings } from '@/components/client-details/ClientDetailsSettings'
import { SettingsHeader } from './shared'

export function ClientDetailsProjectSettings() {
  const p = useProject()
  return (
    <div className="space-y-6">
      <SettingsHeader title="Client details" description="What this project records about the browser or app behind a form submission, an activity entry or a token's use: browser, system, device type, country and a shortened or hashed IP address. The server's settings are the limit." />
      <ClientDetailsSettings path={`/v1/projects/${encodeURIComponent(p.pid)}/client-details`} retentionTo={p.to('settings', 'retention')} modulesTo={p.to('settings', 'plugins')} />
    </div>
  )
}
