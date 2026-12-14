// Organization settings › Notifications: the organization's rules and channels of the notifications module
// (administrators). Its rules see the activity of the organization and of its projects; each project has its own
// rules too. Agents use the notification tools with scope "organization".
import { SettingsHeader } from '@/screens/settings/shared'
import { NotificationsSettings } from '@/components/notifications/NotificationsSettings'
import { ModuleOff } from '@/components/app/ModuleOff'
import { useAuth } from '@/lib/auth'
import { useOrg } from './context'
import { useOrgModuleOn } from './OrgClientDetails'

export function OrgNotifications() {
  const { oid, org, inServerAdmin } = useOrg()
  const { me } = useAuth()
  const on = useOrgModuleOn(org.settings)
  if (on && !on('notifications')) return <ModuleOff module="notifications" />
  return (
    <div className="space-y-6" data-testid="org-notifications">
      <SettingsHeader title="Notifications to channels" description={<>Send chosen activity of {org.name} and its projects to Google Chat, Slack, Microsoft Teams, Discord, any webhook, email addresses or phones.</>} />
      <NotificationsSettings base={`/v1/organizations/${encodeURIComponent(oid)}`} level="organization" where={`${org.name} and its projects`}
        related={[{ label: 'each project' }, { label: 'the server', to: me?.user.isInstanceAdmin && !inServerAdmin ? '/instance/notifications' : undefined }]} />
    </div>
  )
}
