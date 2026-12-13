// TES-823: Organization settings › Client details, its own section (it was a part of Modules & plugins). The client
// details module's settings for the organization's projects, and the IP policy every log of the organization follows.
// Agents: get_settings / update_settings { section: "clientDetails", scope: "organization" }. TES-838: shown while the
// module is off too, with the IP address alone (the policy of every log of the organization).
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
  return (
    <div className="space-y-6" data-testid="org-client-details">
      <SettingsHeader title="Client details" description={<>What the projects of {org.name} record about the client of submissions, activity and token use, and how every log keeps IP addresses, within the server's limits. A project can narrow it further.</>} />
      <ClientDetailsSettings path={`/v1/organizations/${encodeURIComponent(oid)}/client-details`} modulesTo={settingsPath('modules')} />
    </div>
  )
}
