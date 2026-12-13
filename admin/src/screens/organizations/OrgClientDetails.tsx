// TES-823: Organization settings › Client details, its own section (it was a part of Modules & plugins). The client
// details module's settings for the organization's projects, and the IP policy every log of the organization follows.
// Agents: get_settings / update_settings { section: "clientDetails", scope: "organization" }.
import { Link } from 'react-router'
import { Fingerprint } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/app/common'
import { SettingsHeader } from '@/screens/settings/shared'
import { ClientDetailsSettings } from '@/components/client-details/ClientDetailsSettings'
import { useInstanceModules } from '@/lib/modules'
import { orgModuleOn } from '@/lib/organizations'
import { useOrg } from './context'

/** Whether a module is on for this organization; undefined while the server's modules load. */
export function useOrgModuleOn(settings: Parameters<typeof orgModuleOn>[0]): ((name: string) => boolean) | undefined {
  const view = useInstanceModules()
  if (!view.data) return undefined
  return orgModuleOn(settings, (name) => !!view.data.modules.find((m) => m.name === name)?.enabled)
}

export function OrgClientDetails() {
  const { oid, org, settingsPath } = useOrg()
  const on = useOrgModuleOn(org.settings)
  return (
    <div className="space-y-6" data-testid="org-client-details">
      <SettingsHeader title="Client details" description={<>What the projects of {org.name} record about the client of submissions, activity and token use, and how every log keeps IP addresses, within the server's limits. A project can narrow it further.</>} />
      {on && !on('client_details') ? (
        <EmptyState icon={Fingerprint} variant="card" title="Client details is off for this organization"
          action={<Button variant="outline" size="sm" asChild><Link to={settingsPath('modules')}>Open Modules & plugins</Link></Button>}>
          Turn the module on to choose what is recorded. Addresses in the logs stay truncated meanwhile.
        </EmptyState>
      ) : <ClientDetailsSettings path={`/v1/organizations/${encodeURIComponent(oid)}/client-details`} />}
    </div>
  )
}
